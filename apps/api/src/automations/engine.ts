/**
 * Automationen (Phase 5) – Ablauf ohne Cloudflare Workflows (Entscheidung des Nutzers 2026-12-13).
 *
 * 1. Aufnahme: Der Minuten-Takt liest neue Ereignisse (lead.received, contact.subscribed aus dem Formular,
 *    crm.deal.status_changed/created aus dem Photovate-Abgleich, contact.interest aus echten Klicks) und legt für jede passende aktive Automation einen
 *    Durchlauf (automation_runs) an – je Kontakt (Photovate: je Projekt) standardmäßig nur einmal.
 * 2. Abarbeitung: fällige Durchläufe (next_run_at <= jetzt) werden reserviert und Schritt für Schritt ausgeführt.
 *    „Warten“ setzt next_run_at in die Zukunft. Gestoppt wird bei Abmeldung, Bounce, Beschwerde oder Sperrliste.
 * Free-Tarif (10 ms CPU): wenige Schritte je Takt, Rest im nächsten Takt.
 */
import { findTemplate as findWaTemplate, sendTemplateToThread as sendWaTemplate } from "../whatsapp/templates.js";
import { WhatsAppClient, loadWhatsAppSettings, whatsAppConfig } from "../whatsapp/client.js";
import { WA_AUTO_SENDER } from "../whatsapp/icebreakers.js";
import { audiencesOf, forRecipient, visibleFor } from "../campaigns/audience.js";
import {
  activationProblems,
  buildFlow,
  isDealTrigger,
  isOccasionTrigger,
  normalizeDefinition,
  normalizeTriggerConfig,
  nextBusinessTime,
  parseRecipientList,
  waitMinutes,
  type AutomationDefinition,
  type AutomationStep,
  type AutomationTrigger,
  type ConditionRule,
} from "@pv/shared";
import { segmentRuleSql, type SegmentContext } from "../segments/query.js";
import { loadCustomFields, prepareFieldWrites, setContactFields, stepFieldValue } from "../custom-fields/store.js";
import { formatFieldValue, NPS_CATEGORY_LABEL, npsCategory } from "@pv/shared";
import { linkIds, loadCampaign, registerLinks, trackingEnabled } from "../campaigns/sending.js";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { loadPersonalData, personalize } from "../lib/personalize.js";
import { createMailProvider } from "../mail/factory.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";
import { notifyRecipients } from "../leads/notify.js";
import { photovateConfigured } from "../crm/run.js";
import { dueDateAfterBusinessDays, enqueueCrmWrite, loadCrmWriteSettings } from "../crm/writes.js";
import { forMessage, INTEREST_PREFIX, prepareTrackedHtml, trackingToken } from "../tracking/links.js";
import { intakeWebVisits, runDateTriggerTick, runSegmentTriggerTick } from "./triggers.js";

const CURSOR_KEY = "automation_cursor";
/** Ereignisse werden mit etwas Überlappung gelesen (verschiedene Worker schreiben nahezu gleichzeitig); Doppeltes verhindert der Unique-Index. */
const LOOKBACK_MS = 60_000;
const INTAKE_LIMIT = 200;
/** Klick-Interessen werden erst nach dieser Zeit aufgenommen (Scanner-Serien werden binnen 2 s erkannt und zurückgenommen). */
const INTEREST_SETTLE_MS = 15_000;
/** Reservierung eines Durchlaufs während der Ausführung. */
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 6;
const STOP_STATUSES = new Set(["unsubscribed", "bounced", "complained"]);

export interface AutomationRow {
  id: string;
  name: string;
  trigger_type: AutomationTrigger;
  trigger_config: string;
  definition: string;
  status: "draft" | "active" | "paused" | "archived";
  activated_at: string | null;
}

export const parseAutomation = (a: AutomationRow) => ({
  trigger: normalizeTriggerConfig(a.trigger_type, safeJson(a.trigger_config)),
  definition: normalizeDefinition(safeJson(a.definition)),
});

function safeJson(s: string | null | undefined): unknown {
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}

export function stepsPerTick(env: Env): number {
  const n = Number.parseInt(env.AUTOMATION_STEPS_PER_TICK ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 50 ? n : 8;
}

export function problemsFor(env: Env, a: AutomationRow): string[] {
  const { definition, trigger } = parseAutomation(a);
  return activationProblems(a.trigger_type, definition, { defaultNotifyRecipients: notifyRecipients(env).length > 0, trigger });
}

// ---------------------------------------------------------------------------
// 1. Aufnahme neuer Ereignisse
// ---------------------------------------------------------------------------

interface TriggerEvent {
  id: string;
  type: string;
  contact_id: string | null;
  campaign_id: string | null;
  data: string;
  occurred_at: string;
  created_at: string;
}

/** Ereignis-Typ → Auslöser (Klick und Feld-Ereignis heißen anders als der Auslöser). */
const TRIGGER_OF_EVENT: Record<string, AutomationTrigger> = { "email.click": "email.clicked", "contact.fields_set": "contact.field_set" };

export async function intakeEvents(env: Env, now = new Date()): Promise<number> {
  const db = env.DB;
  const iso = now.toISOString();
  const cursorRow = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  // Erster Lauf: ab jetzt (alte Ereignisse lösen nichts aus).
  const cursor = cursorRow?.value ?? iso;
  const from = new Date(Date.parse(cursor) - LOOKBACK_MS).toISOString();

  const automations = await db
    .prepare(`SELECT * FROM automations WHERE status = 'active'`)
    .all<AutomationRow>();
  let created = 0;
  let newest = cursor;
  const settled = new Date(now.getTime() - INTEREST_SETTLE_MS).toISOString();
  if (automations.results.length) {
    const events = await db
      .prepare(
        `SELECT id, type, contact_id, campaign_id, data, occurred_at, created_at FROM events
         WHERE created_at >= ? AND contact_id IS NOT NULL
           AND ((type = 'lead.received' AND coalesce(json_extract(data, '$.isTest'), 0) = 0)
             OR (type = 'contact.subscribed' AND json_extract(data, '$.source') = 'form')
             OR type IN ('crm.deal.status_changed', 'crm.deal.created', 'contact.score_hot', 'contact.birthday', 'plant.anniversary',
                         'date.reached', 'segment.entered', 'contact.fields_set', 'survey.answered')
             -- Klicks erst nach kurzer Wartezeit: eine Scanner-Serie (2 s) nimmt sie ggf. wieder zurück.
             OR (type = 'contact.interest' AND occurred_at <= ?)
             OR (type = 'email.click' AND coalesce(json_extract(data, '$.auto'), 0) = 0 AND occurred_at <= ?))
         ORDER BY created_at, id LIMIT ?`,
      )
      .bind(from, settled, settled, INTAKE_LIMIT)
      .all<TriggerEvent>();
    for (const e of events.results) {
      if (e.created_at > newest) newest = e.created_at;
      const data = safeJson(e.data) as {
        source?: string;
        leadId?: string;
        dealId?: string;
        from?: string | null;
        to?: string | null;
        status?: string | null;
        interest?: string;
        link?: number;
        score?: number;
        year?: number;
        years?: number;
        commissioned?: string;
        automationId?: string;
        date?: string;
        occurrence?: string;
        label?: string;
        segmentId?: string;
        fields?: string[];
        by?: string;
        auto?: boolean;
        category?: string;
        responseId?: string;
      };
      const triggerType = TRIGGER_OF_EVENT[e.type] ?? e.type;
      const candidates = automations.results.filter(
        (a) =>
          a.trigger_type === triggerType &&
          a.activated_at &&
          e.occurred_at >= a.activated_at &&
          // Stichtag/Zielgruppe: Ereignis gilt nur für die Automation, die es gefunden hat.
          (e.type !== "date.reached" && e.type !== "segment.entered" ? true : data.automationId === a.id),
      );
      if (!candidates.length) continue;
      // Photovate-Projekt: aktuelle Projektart nachschlagen (steht nicht im Ereignis).
      let deal: { project_type_id: string | null } | null = null;
      if (isDealTrigger(e.type)) {
        if (!data.dealId) continue;
        deal = await db.prepare(`SELECT project_type_id FROM crm_deals WHERE id = ? AND crm_deleted_at IS NULL`).bind(data.dealId).first<{ project_type_id: string | null }>();
        if (!deal) continue;
      }
      const newStatus = e.type === "crm.deal.status_changed" ? (data.to ?? null) : (data.status ?? null);
      for (const a of candidates) {
        const { trigger, definition } = parseAutomation(a);
        if (!definition.steps.length) continue;
        if (e.type === "lead.received" && trigger.sources?.length && !trigger.sources.includes(data.source ?? "")) continue;
        if (deal) {
          if (trigger.statuses?.length && !trigger.statuses.includes(String(newStatus ?? ""))) continue;
          if (trigger.projectTypes?.length && !trigger.projectTypes.includes(String(deal.project_type_id ?? ""))) continue;
        }
        let context: Record<string, unknown>;
        let dedupe: StartOptions["dedupe"];
        if (deal) {
          context = { trigger: e.type, dealId: data.dealId, fromStatus: data.from ?? null, toStatus: newStatus };
          dedupe = { key: "dealId", value: data.dealId! };
        } else if (e.type === "contact.interest") {
          const interest = typeof data.interest === "string" ? data.interest : "";
          if (!interest) continue;
          if (trigger.interests?.length && !trigger.interests.some((i) => i.toLowerCase() === interest.toLowerCase())) continue;
          const msg = await db.prepare(`SELECT campaign_id FROM messages WHERE id = (SELECT message_id FROM events WHERE id = ?)`).bind(e.id).first<{ campaign_id: string | null }>();
          context = { trigger: e.type, interest, campaignId: msg?.campaign_id ?? null, link: data.link ?? null };
          // Je Kontakt und Interesse einmal (wer erst Wärmepumpe, später Speicher klickt, durchläuft zweimal).
          dedupe = { key: "interest", value: interest, perContact: true };
        } else if (e.type === "contact.birthday" || e.type === "plant.anniversary") {
          const year = typeof data.year === "number" ? data.year : Number(e.occurred_at.slice(0, 4));
          if (e.type === "plant.anniversary" && trigger.years?.length && !trigger.years.includes(Number(data.years))) continue;
          context = { trigger: e.type, occasion: `${e.type}:${year}`, years: typeof data.years === "number" ? data.years : null, commissioned: data.commissioned ?? null };
          // Je Kontakt einmal im Jahr (auch ohne „mehrfach durchlaufen“).
          dedupe = { key: "occasion", value: `${e.type}:${year}`, perContact: true };
        } else if (e.type === "date.reached") {
          const occ = typeof data.occurrence === "string" ? data.occurrence : (data.date ?? e.occurred_at.slice(0, 10));
          context = { trigger: e.type, occasion: `date:${occ}`, date: data.date ?? null, years: typeof data.years === "number" ? data.years : null, label: data.label ?? null };
          // Je Kontakt und Anlass genau einmal (neues Datum = neuer Anlass).
          dedupe = { key: "occasion", value: `date:${occ}`, perContact: true };
        } else if (e.type === "segment.entered") {
          const seg = data.segmentId ? await db.prepare(`SELECT name FROM segments WHERE id = ?`).bind(data.segmentId).first<{ name: string }>() : null;
          context = { trigger: e.type, segmentId: data.segmentId ?? null, segmentName: seg?.name ?? null };
        } else if (e.type === "email.click") {
          if (data.auto) continue;
          if (!e.campaign_id) continue;
          if (trigger.campaignIds?.length && !trigger.campaignIds.includes(e.campaign_id)) continue;
          context = { trigger: "email.clicked", campaignId: e.campaign_id, link: data.link ?? null };
          // Je Kontakt und E-Mail einmal (mit „mehrfach“: bei jedem Klick).
          dedupe = { key: "campaignId", value: e.campaign_id, perContact: true };
        } else if (e.type === "contact.fields_set") {
          const fieldId = trigger.fieldId;
          if (!fieldId || !Array.isArray(data.fields) || !data.fields.includes(fieldId)) continue;
          // Eigene Änderungen dieser Automation lösen sie nicht erneut aus (sonst Endlosschleife).
          if (data.by === `automation:${a.id}`) continue;
          const cur = await db
            .prepare(`SELECT value FROM contact_field_values WHERE contact_id = ? AND field_id = ?`)
            .bind(e.contact_id, fieldId)
            .first<{ value: string | null }>();
          const value = cur?.value ?? null;
          if (trigger.fieldValues?.length && !trigger.fieldValues.some((v) => v.toLowerCase() === (value ?? "").toLowerCase())) continue;
          context = { trigger: "contact.field_set", fieldId, value };
        } else if (e.type === "survey.answered") {
          const cat = typeof data.category === "string" ? data.category : "";
          if (trigger.npsCategories?.length && !(trigger.npsCategories as string[]).includes(cat)) continue;
          context = {
            trigger: e.type,
            npsScore: typeof data.score === "number" ? data.score : null,
            npsCategory: cat,
            responseId: data.responseId ?? null,
            campaignId: e.campaign_id,
            ...(typeof data.dealId === "string" ? { dealId: data.dealId } : {}),
          };
          // Standard: einmal je Kontakt; mit „mehrfach“ je Antwort (ein Ereignis je Antwort).
        } else if (e.type === "contact.score_hot") {
          // Standard: einmal je Kontakt; mit Mehrfach-Durchlauf jedes Mal, wenn er erneut heiß wird.
          context = { trigger: e.type, score: typeof data.score === "number" ? data.score : null };
        } else {
          context = { trigger: e.type, leadId: data.leadId ?? null, source: data.source ?? null };
        }
        // Jährliche Anlässe/Stichtage immer einmal je Kontakt und Anlass – unabhängig von „mehrfach durchlaufen“.
        const reentry = !!trigger.allowReentry && !isOccasionTrigger(e.type);
        if (await startRun(db, a, definition, e.contact_id!, { eventId: e.id, context, allowReentry: reentry, dedupe, now })) created++;
      }
    }
    if (events.results.length === INTAKE_LIMIT) newest = events.results[events.results.length - 1]!.created_at;
  } else {
    newest = iso; // keine aktive Automation: nichts nachholen
  }
  if (newest !== cursorRow?.value) {
    await db
      .prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(CURSOR_KEY, newest, iso)
      .run();
  }
  return created;
}

export interface StartOptions {
  eventId: string;
  context: Record<string, unknown>;
  allowReentry: boolean;
  now: Date;
  test?: boolean;
  /** Statt „einmal je Kontakt“: einmal je Wert von context[key] (optional zusätzlich je Kontakt). */
  dedupe?: { key: "dealId" | "interest" | "occasion" | "campaignId"; value: string; perContact?: boolean };
}

/** Legt einen Durchlauf an. false, wenn schon vorhanden (gleiches Ereignis bzw. Kontakt ohne Mehrfach-Durchlauf). */
export async function startRun(
  db: D1Database,
  a: Pick<AutomationRow, "id">,
  definition: AutomationDefinition,
  contactId: string,
  opts: StartOptions,
): Promise<string | null> {
  const iso = opts.now.toISOString();
  if (!opts.allowReentry && !opts.test) {
    // Standard: einmal je Kontakt. Photovate: einmal je Projekt. Interesse: einmal je Kontakt und Interesse.
    const d = opts.dedupe;
    const prev = d
      ? await db
          .prepare(
            `SELECT 1 FROM automation_runs WHERE automation_id = ? AND is_test = 0 AND json_extract(context, '$.' || ?) = ?
               ${d.perContact ? "AND contact_id = ?" : ""} LIMIT 1`,
          )
          .bind(a.id, d.key, d.value, ...(d.perContact ? [contactId] : []))
          .first()
      : await db
          .prepare(`SELECT 1 FROM automation_runs WHERE automation_id = ? AND contact_id = ? AND is_test = 0 LIMIT 1`)
          .bind(a.id, contactId)
          .first();
    if (prev) return null;
  }
  const id = newId();
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO automation_runs (id, automation_id, contact_id, status, current_step, context, started_at, updated_at, next_run_at, trigger_event_id, is_test)
       VALUES (?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, a.id, contactId, definition.steps[0]?.id ?? null, JSON.stringify(opts.context), iso, iso, iso, opts.eventId, opts.test ? 1 : 0)
    .run();
  if (!r.meta.changes) return null;
  await insertEventStmt(db, { type: "automation.started", contactId, data: { automationId: a.id, runId: id, test: !!opts.test }, occurredAt: iso }).run();
  return id;
}

// ---------------------------------------------------------------------------
// 2. Abarbeitung fälliger Durchläufe
// ---------------------------------------------------------------------------

interface RunRow {
  id: string;
  automation_id: string;
  contact_id: string | null;
  status: string;
  current_step: string | null;
  context: string;
  next_run_at: string;
  is_test: number;
  attempts: number;
  started_at: string;
}

export interface ContactRow {
  id: string;
  email: string | null;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  status: string;
}

type StepResult =
  | { kind: "next"; note: string } // weiter mit dem nächsten Schritt
  | { kind: "wait"; until: Date; note: string } // nächster Schritt erst später
  | { kind: "retry"; note: string } // vorübergehender Fehler, denselben Schritt später erneut
  | { kind: "stop"; note: string } // Durchlauf abbrechen (z. B. abgemeldet)
  | { kind: "fail"; note: string } // Fehler, Durchlauf als fehlgeschlagen beenden
  | { kind: "branch"; yes: boolean; note: string } // Bedingung: Ja- oder Nein-Zweig
  | { kind: "end"; note: string }; // „Automation beenden“

export async function processDueRuns(env: Env, provider?: MailProvider, now = () => new Date(), budget = stepsPerTick(env)): Promise<number> {
  const db = env.DB;
  const iso = now().toISOString();
  const due = await db
    .prepare(
      `SELECT r.id, r.automation_id, r.contact_id, r.status, r.current_step, r.context, r.next_run_at, r.is_test, r.attempts, r.started_at
       FROM automation_runs r JOIN automations a ON a.id = r.automation_id
       WHERE r.status IN ('waiting', 'running') AND r.next_run_at <= ? AND (a.status = 'active' OR r.is_test = 1)
       ORDER BY r.next_run_at LIMIT ?`,
    )
    .bind(iso, budget)
    .all<RunRow>();
  if (!due.results.length) return 0;
  let mail: MailProvider | null = provider ?? null;
  const getProvider = () => (mail ??= createMailProvider(env));
  let used = 0;
  const automations = new Map<string, AutomationRow>();
  for (const run of due.results) {
    if (used >= budget) break;
    // Reservieren (verhindert Doppelausführung bei überlappenden Takten).
    const lease = new Date(now().getTime() + LEASE_MS).toISOString();
    const claim = await db
      .prepare(`UPDATE automation_runs SET status = 'running', next_run_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND next_run_at = ? AND status IN ('waiting','running')`)
      .bind(lease, iso, run.id, run.next_run_at)
      .run();
    if (!claim.meta.changes) continue;
    let a = automations.get(run.automation_id);
    if (!a) {
      a = (await db.prepare(`SELECT * FROM automations WHERE id = ?`).bind(run.automation_id).first<AutomationRow>()) ?? undefined;
      if (a) automations.set(a.id, a);
    }
    if (!a) continue;
    used += await advanceRun(env, a, run, getProvider, now, budget - used);
  }
  return used;
}

/** Führt Schritte eines Durchlaufs aus, bis gewartet werden muss, er endet oder das Budget aufgebraucht ist. */
async function advanceRun(env: Env, a: AutomationRow, run: RunRow, provider: () => MailProvider, now: () => Date, budget: number): Promise<number> {
  const db = env.DB;
  const { definition } = parseAutomation(a);
  const flow = buildFlow(definition.steps);
  const context = safeJson(run.context) as Record<string, unknown>;
  let stepId = run.current_step;
  let used = 0;
  while (true) {
    const node = stepId ? flow.get(stepId) : undefined;
    if (!node) return (await finish(db, run, "completed", stepId ? "Schritt nicht mehr vorhanden – beendet" : null, now())), used;
    if (used >= Math.max(1, budget)) {
      await setRun(db, run.id, { status: "waiting", current_step: stepId, next_run_at: now().toISOString(), attempts: run.attempts }, now());
      return used;
    }
    const step = node.step;
    const contact = run.contact_id
      ? await db
          .prepare(`SELECT id, email, phone, first_name, last_name, company, street, postal_code, city, status FROM contacts WHERE id = ?`)
          .bind(run.contact_id)
          .first<ContactRow>()
      : null;
    let res: StepResult;
    if (!contact) res = { kind: "stop", note: "Kontakt gelöscht" };
    else if (STOP_STATUSES.has(contact.status)) res = { kind: "stop", note: `Kontakt ${contact.status === "unsubscribed" ? "abgemeldet" : contact.status === "bounced" ? "unzustellbar" : "hat sich beschwert"}` };
    else if (contact.email && (await db.prepare(`SELECT 1 FROM suppressions WHERE channel = 'email' AND address = ?`).bind(contact.email.toLowerCase()).first()) && step.type === "email")
      res = { kind: "stop", note: "Adresse auf der Sperrliste" };
    else {
      try {
        res = await executeStep(env, a, step, contact, run, context, provider, now());
      } catch (e) {
        res = { kind: "retry", note: e instanceof Error ? e.message.slice(0, 200) : "Fehler" };
      }
    }
    used++;
    await insertEventStmt(db, {
      type: "automation.step",
      contactId: run.contact_id,
      data: { automationId: a.id, runId: run.id, stepId: step.id, stepType: step.type, result: res.kind, note: res.note },
      occurredAt: now().toISOString(),
    }).run();

    const nextId = node.next;
    switch (res.kind) {
      case "branch":
        stepId = (res.yes ? node.yes : node.no) ?? null;
        run.attempts = 0;
        if (!stepId) return (await finish(db, run, "completed", null, now())), used;
        continue;
      case "end":
        return (await finish(db, run, "completed", res.note, now())), used;
      case "next":
        stepId = nextId;
        run.attempts = 0;
        if (!stepId) return (await finish(db, run, "completed", null, now())), used;
        continue;
      case "wait":
        await setRun(db, run.id, { status: "waiting", current_step: nextId, next_run_at: res.until.toISOString(), attempts: 0 }, now());
        if (!nextId) await finish(db, run, "completed", null, now());
        return used;
      case "retry": {
        const attempts = run.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) return (await finish(db, run, "failed", res.note, now())), used;
        const later = new Date(now().getTime() + Math.min(60, 2 ** attempts) * 60_000);
        await db
          .prepare(`UPDATE automation_runs SET status = 'waiting', current_step = ?, next_run_at = ?, error = ?, updated_at = ? WHERE id = ?`)
          .bind(step.id, later.toISOString(), res.note, now().toISOString(), run.id)
          .run();
        return used;
      }
      case "stop":
        return (await finish(db, run, "cancelled", res.note, now())), used;
      case "fail":
        return (await finish(db, run, "failed", res.note, now())), used;
    }
  }
}

async function setRun(db: D1Database, id: string, v: { status: string; current_step: string | null; next_run_at: string; attempts: number }, now: Date) {
  await db
    .prepare(`UPDATE automation_runs SET status = ?, current_step = ?, next_run_at = ?, attempts = ?, error = NULL, updated_at = ? WHERE id = ?`)
    .bind(v.status, v.current_step, v.next_run_at, v.attempts, now.toISOString(), id)
    .run();
}

async function finish(db: D1Database, run: RunRow, status: "completed" | "cancelled" | "failed", note: string | null, now: Date) {
  const iso = now.toISOString();
  await db.batch([
    db
      .prepare(`UPDATE automation_runs SET status = ?, next_run_at = NULL, error = ?, finished_at = ?, updated_at = ? WHERE id = ?`)
      .bind(status, note, iso, iso, run.id),
    insertEventStmt(db, { type: `automation.${status}`, contactId: run.contact_id, data: { automationId: run.automation_id, runId: run.id, note }, occurredAt: iso }),
  ]);
}

async function executeStep(
  env: Env,
  a: AutomationRow,
  step: AutomationStep,
  contact: ContactRow,
  run: RunRow,
  context: Record<string, unknown>,
  provider: () => MailProvider,
  now: Date,
): Promise<StepResult> {
  switch (step.type) {
    case "wait": {
      if (run.is_test) return { kind: "wait", until: now, note: "Testlauf: Wartezeit übersprungen" };
      let until = new Date(now.getTime() + waitMinutes(step) * 60_000);
      if (step.businessHours) until = nextBusinessTime(until);
      return { kind: "wait", until, note: `bis ${until.toISOString()}` };
    }
    case "tag":
      return applyTag(env.DB, contact.id, step.action, step.tag, now);
    case "set_field":
      return setFieldStep(env.DB, a, step, contact.id, run, now);
    case "end":
      return { kind: "end", note: "Automation an dieser Stelle beendet" };
    case "condition": {
      const yes = await evaluateCondition(env.DB, step.match, step.rules, contact.id, run.started_at);
      return { kind: "branch", yes, note: yes ? "Bedingung erfüllt → Ja-Zweig" : "Bedingung nicht erfüllt → Nein-Zweig" };
    }
    case "notify":
      return notify(env, step, contact, context, provider());
    case "email":
      return sendStepEmail(env, a, step, contact, run, provider(), now);
    case "crm_note":
    case "crm_task":
      return crmStep(env, a, step, contact, run, context, now);
    case "whatsapp_template":
      return whatsappStep(env, step, contact, run, now);
  }
}

/**
 * WhatsApp-Vorlage senden: nur an Kontakte mit WhatsApp-Einwilligung und nicht gesperrter Nummer.
 * Testläufe senden nie (kostet Geld). Ohne Einwilligung → Schritt übersprungen, Automation läuft weiter.
 */
async function whatsappStep(env: Env, step: Extract<AutomationStep, { type: "whatsapp_template" }>, c: ContactRow, run: RunRow, now: Date): Promise<StepResult> {
  const db = env.DB;
  const template = await findWaTemplate(db, { name: step.templateName });
  if (!template) return { kind: "next", note: "WhatsApp-Vorlage nicht mehr vorhanden – übersprungen" };
  const thread = await db
    .prepare(`SELECT id FROM wa_threads INDEXED BY idx_wa_threads_consent WHERE contact_id = ? AND consent_status = 'granted' ORDER BY updated_at DESC LIMIT 1`)
    .bind(c.id)
    .first<{ id: string }>();
  if (!thread) return { kind: "next", note: "Keine WhatsApp-Einwilligung – WhatsApp übersprungen" };
  if (run.is_test) return { kind: "next", note: `Testlauf: WhatsApp „${template.name}“ wird NICHT gesendet` };
  const cfg = whatsAppConfig(env);
  if (!cfg) return { kind: "next", note: "WhatsApp nicht eingerichtet – übersprungen" };
  const wa = new WhatsAppClient({ ...cfg, messagingAccountId: (await loadWhatsAppSettings(db)).messagingAccountId });
  const person = await loadPersonalData(db, c.id, c.email);
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(step.values)) values[k] = personalize(v, person, "text");
  const r = await sendWaTemplate(db, wa, { threadId: thread.id, template, values, by: WA_AUTO_SENDER, kind: "automation", requireConsent: true, person, now: now.toISOString() });
  if (r.ok) return { kind: "next", note: `WhatsApp „${template.name}“ gesendet` };
  if (r.error === "whatsapp_error") return r.retryable ? { kind: "retry", note: r.message } : { kind: "next", note: `WhatsApp nicht gesendet: ${r.message}` };
  const why: Record<string, string> = {
    suppressed: "Nummer gesperrt",
    no_consent: "keine Einwilligung",
    template_unavailable: "Vorlage nicht freigegeben",
    missing_values: `Wert fehlt (${(r.missing ?? []).join(", ")})`,
    no_phone: "keine Nummer",
    not_found: "Gespräch fehlt",
  };
  return { kind: "next", note: `WhatsApp übersprungen: ${why[r.error] ?? r.error}` };
}

/** Eigenes Feld setzen/leeren. Testläufe ändern nichts. Feld gelöscht oder Wert ungültig → übersprungen. */
async function setFieldStep(
  db: D1Database,
  a: AutomationRow,
  step: Extract<AutomationStep, { type: "set_field" }>,
  contactId: string,
  run: RunRow,
  now: Date,
): Promise<StepResult> {
  const fields = await loadCustomFields(db);
  const f = fields.get(step.fieldId);
  if (!f) return { kind: "next", note: "Feld nicht mehr vorhanden – übersprungen" };
  if (run.is_test) return { kind: "next", note: `Testlauf: Feld „${f.label}“ wird NICHT geändert` };
  const { writes, errors } = prepareFieldWrites(fields, { [f.id]: stepFieldValue(f, step.value, now) });
  if (errors.length) return { kind: "next", note: `Wert für „${f.label}“ ungültig – übersprungen` };
  await setContactFields(db, contactId, writes, `automation:${a.id}`, "automation", now.toISOString());
  return { kind: "next", note: step.value === null ? `Feld „${f.label}“ geleert` : `Feld „${f.label}“ gesetzt` };
}

/**
 * Notiz/Aufgabe in Photovate: wird in die Schreib-Warteschlange gestellt (crm/writes.ts), der Takt überträgt sie.
 * Testläufe schreiben nie nach Photovate. Ausgeschalteter Bereich → Schritt übersprungen, Automation läuft weiter.
 */
async function crmStep(
  env: Env,
  a: AutomationRow,
  step: Extract<AutomationStep, { type: "crm_note" | "crm_task" }>,
  c: ContactRow,
  run: RunRow,
  context: Record<string, unknown>,
  now: Date,
): Promise<StepResult> {
  const label = step.type === "crm_note" ? "Notiz" : "Aufgabe";
  if (run.is_test) return { kind: "next", note: `Testlauf: ${label} wird NICHT nach Photovate übertragen` };
  if (!photovateConfigured(env)) return { kind: "next", note: `Photovate nicht verbunden – ${label} übersprungen` };
  const settings = await loadCrmWriteSettings(env.DB);
  if (step.type === "crm_note" ? !settings.notes.enabled : !settings.tasks.enabled)
    return { kind: "next", note: `Photovate-${label}n sind ausgeschaltet (Einstellungen → Photovate) – übersprungen` };
  const person = await loadPersonalData(env.DB, c.id, c.email);
  const details = step.details ? (await contextDetails(env, c, context)).map(([k, v]) => `${k}: ${v}`).join("\n") : "";
  const footer = `– Automation „${a.name}“ (Marketing Cockpit)`;
  let payload: Record<string, unknown>;
  if (step.type === "crm_note") {
    payload = { text: [personalize(step.text, person, "text").trim(), details, footer].filter(Boolean).join("\n\n") };
  } else {
    const deal =
      typeof context.dealId === "string"
        ? await env.DB.prepare(`SELECT photovate_id FROM crm_deals WHERE id = ?`).bind(context.dealId).first<{ photovate_id: string }>()
        : null;
    payload = {
      title: personalize(step.title, person, "text").slice(0, 200),
      description: [personalize(step.description, person, "text").trim(), details, footer].filter(Boolean).join("\n\n"),
      dueDate: dueDateAfterBusinessDays(step.dueDays, now),
      priority: step.priority,
      assignedTo: step.assignedTo || null,
      dealId: deal?.photovate_id ?? null,
    };
  }
  const kind = step.type === "crm_note" ? "note" : "task";
  await enqueueCrmWrite(env.DB, { kind, contactId: c.id, runId: run.id, payload, dedupeKey: `run:${run.id}:${step.id}`, createdBy: "auto" }, now);
  return { kind: "next", note: `${label} für Photovate vorgemerkt (Übertragung im nächsten Takt)` };
}

async function applyTag(db: D1Database, contactId: string, action: "add" | "remove", name: string, now: Date): Promise<StepResult> {
  const iso = now.toISOString();
  if (action === "add") {
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)`).bind(newId(), name, iso),
      db.prepare(`INSERT OR IGNORE INTO contact_tags (contact_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE name = ?`).bind(contactId, iso, name),
    ]);
    return { kind: "next", note: `Merkmal „${name}“ gesetzt` };
  }
  await db
    .prepare(`DELETE FROM contact_tags WHERE contact_id = ? AND tag_id IN (SELECT id FROM tags WHERE name = ?)`)
    .bind(contactId, name)
    .run();
  return { kind: "next", note: `Merkmal „${name}“ entfernt` };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const SOURCE_LABEL: Record<string, string> = { google_ads: "Google Ads", landingpage: "Website", meta_ads: "Meta" };

async function notify(env: Env, step: Extract<AutomationStep, { type: "notify" }>, c: ContactRow, context: Record<string, unknown>, provider: MailProvider): Promise<StepResult> {
  const to = parseRecipientList(step.to);
  const recipients = to.length ? to : notifyRecipients(env);
  if (!recipients.length) return { kind: "fail", note: "Kein Empfänger für die Benachrichtigung" };
  const person = await loadPersonalData(env.DB, c.id, c.email);
  const filled = await contextDetails(env, c, context);

  const subject = personalize(step.subject, person, "text").slice(0, 200);
  const message = personalize(step.message, person, "text");
  const text = [message, "", ...filled.map(([k, v]) => `${k}: ${v}`)].join("\n").trim();
  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
${message ? `<p style="white-space:pre-wrap;font-size:15px">${esc(message)}</p>` : ""}
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${filled.map(([k, v]) => `<tr><td style="color:#5b6475;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="white-space:pre-wrap">${esc(v)}</td></tr>`).join("\n")}
</table>
<p style="font-size:12px;color:#5b6475">Automatische Benachrichtigung aus dem Marketing Cockpit (MC).</p>
</body></html>`;
  const service = new SendService(env, provider);
  let sent = 0;
  for (const address of recipients) {
    const r = await service.sendEmail({ to: address, subject, text, html, kind: "transactional", contactId: null, automationRunId: null });
    if (r.status === "sent") sent++;
    else if (r.status === "failed" && r.retryable) return { kind: "retry", note: r.error };
  }
  return sent ? { kind: "next", note: `Benachrichtigung an ${sent} Empfänger` } : { kind: "fail", note: "Benachrichtigung nicht zugestellt" };
}

/** Angaben zu Kontakt und Auslöser (Anfrage, Projekt, Interesse, Lead-Score) – für Benachrichtigung und Photovate-Notiz/-Aufgabe. */
export async function contextDetails(env: Env, c: ContactRow, context: Record<string, unknown>): Promise<[string, string][]> {
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || "(ohne Namen)";
  const rows: [string, string | null][] = [
    ["Name", name],
    ["Firma", c.company],
    ["E-Mail", c.email],
    ["Telefon", c.phone],
    ["Adresse", [c.street, [c.postal_code, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null],
  ];
  if (typeof context.leadId === "string") {
    const lead = await env.DB.prepare(`SELECT source, form_name, raw_payload FROM leads WHERE id = ?`)
      .bind(context.leadId)
      .first<{ source: string; form_name: string | null; raw_payload: string }>();
    if (lead) {
      const raw = safeJson(lead.raw_payload) as Record<string, unknown>;
      rows.push(["Anfrage über", `${SOURCE_LABEL[lead.source] ?? lead.source}${lead.form_name ? ` – ${lead.form_name}` : ""}`]);
      if (typeof raw.message === "string") rows.push(["Nachricht", raw.message.slice(0, 2000)]);
      if (Array.isArray(raw.interests)) rows.push(["Interesse", raw.interests.filter((x) => typeof x === "string").join(", ")]);
    }
  }
  if (typeof context.dealId === "string") {
    const d = await env.DB.prepare(
      `SELECT d.deal_number, d.amount,
         (SELECT name FROM crm_lookups WHERE system = 'photovate' AND kind = 'project_type' AND external_id = d.project_type_id) AS project_type,
         (SELECT name FROM crm_lookups WHERE system = 'photovate' AND kind = 'deal_status' AND external_id = d.status_id) AS status,
         (SELECT name FROM crm_lookups WHERE system = 'photovate' AND kind = 'deal_status' AND external_id = ?) AS from_status
       FROM crm_deals d WHERE d.id = ?`,
    )
      .bind(typeof context.fromStatus === "string" ? context.fromStatus : "", context.dealId)
      .first<{ deal_number: string | null; amount: number | null; project_type: string | null; status: string | null; from_status: string | null }>();
    if (d) {
      rows.push(["Projekt", [d.deal_number ? `Nr. ${d.deal_number}` : null, d.project_type].filter(Boolean).join(" – ") || null]);
      rows.push(["Projektstatus", d.from_status && d.status ? `${d.from_status} → ${d.status}` : d.status]);
      if (d.amount) rows.push(["Summe", `${d.amount.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`]);
    }
  }
  if (typeof context.interest === "string") {
    rows.push(["Interesse", context.interest]);
    if (typeof context.campaignId === "string") {
      const camp = await env.DB.prepare(`SELECT name, subject FROM campaigns WHERE id = ?`).bind(context.campaignId).first<{ name: string | null; subject: string | null }>();
      if (camp) rows.push(["Geklickt in", camp.subject || camp.name]);
    }
  }
  if (context.trigger === "contact.birthday") rows.push(["Anlass", "Geburtstag"]);
  if (context.trigger === "date.reached") {
    const d = typeof context.date === "string" ? ` – Datum ${context.date.split("-").reverse().join(".")}` : "";
    rows.push(["Anlass", `${typeof context.label === "string" && context.label ? `Stichtag: ${context.label}` : "Stichtag erreicht"}${d}`]);
  }
  if (context.trigger === "segment.entered") rows.push(["Anlass", `Neu in Zielgruppe${typeof context.segmentName === "string" ? ` „${context.segmentName}“` : ""}`]);
  if (context.trigger === "email.clicked" && typeof context.campaignId === "string") {
    const camp = await env.DB.prepare(`SELECT name, subject FROM campaigns WHERE id = ?`).bind(context.campaignId).first<{ name: string | null; subject: string | null }>();
    if (camp) rows.push(["Geklickt in", camp.subject || camp.name]);
  }
  if (context.trigger === "web.visit" && typeof context.path === "string") {
    const n = typeof context.visits === "number" && context.visits > 1 ? ` (${context.visits} Aufrufe in ${String(context.withinDays ?? "")} Tagen)` : "";
    rows.push(["Website-Besuch", `${typeof context.host === "string" ? context.host : ""}${context.path}${n}`]);
  }
  if (context.trigger === "contact.field_set" && typeof context.fieldId === "string") {
    const f = (await loadCustomFields(env.DB)).get(context.fieldId);
    if (f) rows.push([`Feld „${f.label}“`, context.value === null || context.value === undefined ? "(geleert)" : formatFieldValue(f, String(context.value))]);
  }
  if (context.trigger === "plant.anniversary") {
    const since = typeof context.commissioned === "string" ? ` (Inbetriebnahme ${context.commissioned.split("-").reverse().join(".")})` : "";
    rows.push(["Anlass", typeof context.years === "number" ? `PV-Anlage seit ${context.years} ${context.years === 1 ? "Jahr" : "Jahren"} in Betrieb${since}` : "Jahrestag der PV-Anlage"]);
  }
  if (context.trigger === "survey.answered" && typeof context.npsScore === "number") {
    const r = typeof context.responseId === "string"
      ? await env.DB.prepare(`SELECT comment FROM survey_responses WHERE id = ?`).bind(context.responseId).first<{ comment: string | null }>()
      : null;
    rows.push(["Zufriedenheit", `${context.npsScore} von 10 (${NPS_CATEGORY_LABEL[npsCategory(context.npsScore)]})`]);
    if (r?.comment) rows.push(["Kommentar", r.comment]);
    if (typeof context.campaignId === "string") {
      const camp = await env.DB.prepare(`SELECT name, subject FROM campaigns WHERE id = ?`).bind(context.campaignId).first<{ name: string | null; subject: string | null }>();
      if (camp) rows.push(["Aus der Mail", camp.subject || camp.name]);
    }
  }
  if (typeof context.score === "number" || context.trigger === "contact.score_hot") {
    const cur = await env.DB.prepare(`SELECT score FROM contacts WHERE id = ?`).bind(c.id).first<{ score: number }>();
    if (cur) rows.push(["Lead-Score", `${cur.score} Punkte`]);
  }
  return rows.filter(([, v]) => v) as [string, string][];
}

async function sendStepEmail(
  env: Env,
  a: AutomationRow,
  step: Extract<AutomationStep, { type: "email" }>,
  contact: ContactRow,
  run: RunRow,
  provider: MailProvider,
  now: Date,
): Promise<StepResult> {
  const db = env.DB;
  const leadReply = step.mode === "lead_reply";
  if (leadReply && a.trigger_type !== "lead.received") return { kind: "fail", note: "Antwort auf Anfrage nur beim Auslöser „Neue Anfrage“" };
  if (!contact.email) return { kind: "next", note: "Übersprungen: keine E-Mail-Adresse" };
  // Bestandskunden (§ 7 Abs. 3 UWG): nur wenn am Schritt erlaubt und der Kontakt gekennzeichnet ist; dann ohne Messung.
  let asCustomer = false;
  if (!leadReply && contact.status !== "subscribed") {
    if (step.customers && (contact.status === "none" || contact.status === "pending")) {
      const b = await db.prepare(`SELECT marketing_basis FROM contacts WHERE id = ?`).bind(contact.id).first<{ marketing_basis: string | null }>();
      asCustomer = b?.marketing_basis === "existing_customer";
    }
    if (!asCustomer)
      return { kind: "next", note: step.customers ? "Übersprungen: weder Abonnent noch gekennzeichneter Bestandskunde" : "Übersprungen: keine Newsletter-Einwilligung" };
  }
  const c = await loadCampaign(db, step.campaignId);
  if (!c?.html || !c.text || !c.subject) return { kind: "fail", note: "E-Mail ist noch nicht fertig gestaltet (Betreff/Inhalt fehlt)" };

  const iso = now.toISOString();
  const messageId = newId();
  const kind = leadReply ? "transactional" : "automation";
  await db
    .prepare(
      `INSERT INTO messages (id, channel, kind, contact_id, campaign_id, automation_run_id, address, subject, status, provider, created_at, updated_at)
       VALUES (?, 'email', ?, ?, ?, ?, ?, ?, 'queued', 'ses', ?, ?)`,
    )
    .bind(messageId, kind, contact.id, c.id, run.id, contact.email, c.subject, iso, iso)
    .run();

  let html = c.html;
  // Messung nur bei Werbe-Mails an Abonnenten (Einwilligung umfasst die Messung); Antworten auf Anfragen nie.
  if (!leadReply && !asCustomer && trackingEnabled(env)) {
    await registerLinks(db, c, iso);
    html = forMessage(prepareTrackedHtml(c.html, env.PUBLIC_BASE_URL, await linkIds(db, c.id)), await trackingToken(env.UNSUBSCRIBE_SECRET!, messageId));
  }
  const person = await loadPersonalData(db, contact.id, contact.email);
  const audiences = audiencesOf(c.design_json);
  const seen = (await visibleFor(db, audiences, contact.id)) ?? new Set<string>();
  const r = await new SendService(env, provider).sendEmail({
    to: contact.email,
    subject: personalize(c.subject, person, "text"),
    html: personalize(forRecipient(html, audiences, seen), person, "html"),
    text: personalize(forRecipient(c.text, audiences, seen), person, "text"),
    kind,
    contactId: contact.id,
    campaignId: c.id,
    automationRunId: run.id,
    existingMessageId: messageId,
    allowExistingCustomer: asCustomer,
  });
  switch (r.status) {
    case "sent":
      return { kind: "next", note: `E-Mail „${c.subject}“ verschickt${asCustomer ? " (Bestandskunde, mit Widerspruchshinweis)" : ""}` };
    case "not_subscribed":
      return { kind: "next", note: "Übersprungen: keine Newsletter-Einwilligung" };
    case "suppressed":
      return { kind: "stop", note: "Adresse auf der Sperrliste" };
    case "failed":
      return r.retryable ? { kind: "retry", note: r.error } : { kind: "fail", note: r.error };
  }
}

/** Testlauf sofort ausführen (Wartezeiten werden übersprungen). */
export async function runTestNow(env: Env, runId: string, provider?: MailProvider, now = () => new Date()): Promise<void> {
  const db = env.DB;
  let mail: MailProvider | null = provider ?? null;
  const getProvider = () => (mail ??= createMailProvider(env));
  for (let i = 0; i < 40; i++) {
    const run = await db
      .prepare(`SELECT id, automation_id, contact_id, status, current_step, context, next_run_at, is_test, attempts, started_at FROM automation_runs WHERE id = ? AND is_test = 1`)
      .bind(runId)
      .first<RunRow>();
    if (!run || (run.status !== "waiting" && run.status !== "running") || !run.next_run_at || run.next_run_at > now().toISOString()) return;
    const a = await db.prepare(`SELECT * FROM automations WHERE id = ?`).bind(run.automation_id).first<AutomationRow>();
    if (!a) return;
    await advanceRun(env, a, run, getProvider, now, 40);
  }
}

/** Minuten-Takt (nur Admin-Worker). */
export async function runAutomationTick(env: Env, now = new Date()): Promise<{ started: number; steps: number }> {
  if (env.WORKER_ROLE === "public") return { started: 0, steps: 0 };
  // Selbst suchende Auslöser legen Ereignisse an (Stichtag, Zielgruppe) bzw. starten direkt (Website-Besuch).
  const log = (what: string) => (e: unknown) => console.error(`${what} fehlgeschlagen:`, e instanceof Error ? e.message : String(e));
  await runDateTriggerTick(env, now).catch(log("Stichtag-Prüfung"));
  await runSegmentTriggerTick(env, now).catch(log("Zielgruppen-Prüfung"));
  const web = await intakeWebVisits(env, now).catch((e: unknown) => (log("Website-Besuche")(e), 0));
  const started = web + (await intakeEvents(env, now));
  const steps = await processDueRuns(env, undefined, () => new Date());
  return { started, steps };
}

// ---------------------------------------------------------------------------
// Bedingungen
// ---------------------------------------------------------------------------

const qs = (n: number) => Array.from({ length: n }, () => "?").join(", ");

function conditionRuleSql(r: ConditionRule, runStartedAt: string, ctx: SegmentContext): { sql: string; params: unknown[] } {
  const neg = r.op === "none" || r.op === "no";
  const wrap = (exists: string) => (neg ? `NOT EXISTS (${exists})` : `EXISTS (${exists})`);
  switch (r.field) {
    case "subscribed":
      return { sql: neg ? `c.status <> 'subscribed'` : `c.status = 'subscribed'`, params: [] };
    case "interest":
      return {
        sql: wrap(`SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id AND t.name IN (${qs(r.values.length)})`),
        params: r.values.map((v) => `${INTEREST_PREFIX}${v}`),
      };
    case "email_opened":
    case "email_clicked": {
      // Mails dieser oder anderer Automationen zählen erst ab Beginn des Durchlaufs, Newsletter immer.
      const col = r.field === "email_opened" ? "opened_at" : "clicked_at";
      return {
        sql: wrap(
          `SELECT 1 FROM messages m JOIN campaigns k ON k.id = m.campaign_id
           WHERE m.contact_id = c.id AND m.kind <> 'test' AND m.campaign_id IN (${qs(r.values.length)}) AND m.${col} IS NOT NULL
             AND (k.automation_id IS NULL OR m.created_at >= ?)`,
        ),
        params: [...r.values, runStartedAt],
      };
    }
    default:
      return segmentRuleSql({ field: r.field, op: r.op, values: r.values }, ctx);
  }
}

/** Prüft die Regeln einer Bedingung für einen Kontakt (ohne Regeln: nicht erfüllt). */
export async function evaluateCondition(db: D1Database, match: "all" | "any", rules: ConditionRule[], contactId: string, runStartedAt: string): Promise<boolean> {
  if (!rules.length) return false;
  // Eigene Felder: Definitionen nur laden, wenn die Bedingung sie nutzt (berechnete Felder brauchen sie).
  const ctx: SegmentContext = rules.some((r) => r.field.startsWith("cf:")) ? { fields: await loadCustomFields(db) } : {};
  const parts = rules.map((r) => conditionRuleSql(r, runStartedAt, ctx));
  const sql = parts.map((p) => `(${p.sql})`).join(match === "any" ? " OR " : " AND ");
  const row = await db
    .prepare(`SELECT 1 AS ok FROM contacts c WHERE c.id = ? AND (${sql})`)
    .bind(contactId, ...parts.flatMap((p) => p.params))
    .first();
  return !!row;
}
