/**
 * Newsletter-Versand (Phase 4c) über die Cloudflare Queue „pv-mail-send“.
 *
 * Ablauf:
 * 1. Start (sofort oder per Cron zur geplanten Zeit): Empfänger der Zielgruppe werden einmalig als
 *    messages (kind campaign, status queued) angelegt – idempotent, je Kontakt höchstens einmal.
 * 2. Die Nachrichten-IDs gehen in Päckchen (SEND_BATCH_SIZE, Standard 10) in die Queue. Keine Adressen in der Queue.
 * 3. Der Consumer reserviert jede Nachricht (claimed_at) – so wird auch bei doppelter Zustellung nichts doppelt gesendet –
 *    und verschickt sie über den SendService (Sperrliste + Einwilligung werden dort zum Versandzeitpunkt erneut geprüft).
 * 4. Sind keine wartenden Nachrichten mehr übrig, ist der Newsletter „versendet“.
 * Ein Wächter im Minuten-Takt stellt hängengebliebene Nachrichten erneut in die Queue.
 */
import { AB_LIMITS, abGroupSize, decideAbWinner, normalizeAbConfig, type AbConfig, type AbState, type AbVariantResult } from "@pv/shared";
import { audiencesOf, forRecipient, visibleBlocks } from "./audience.js";
import type { Env, SendJob } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { PERSONAL_COLUMNS, PERSONAL_JOIN, personalize, type PersonalData } from "../lib/personalize.js";
import { createMailProvider } from "../mail/factory.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";
import { parseDefinition } from "../routes/segments.js";
import { recipientsWhere } from "../segments/query.js";
import { placeholderValues } from "../custom-fields/store.js";
import { extractLinks, forMessage, interestsFromDesign, prepareTrackedHtml, sameUrl, trackingToken } from "../tracking/links.js";

/** Nach dieser Zeit gilt eine Reservierung als verwaist (Consumer abgebrochen). */
const CLAIM_TIMEOUT_MS = 10 * 60_000;
/** Nach dieser Zeit ohne Bearbeitung wird eine wartende Nachricht erneut eingereiht. */
const REQUEUE_AFTER_MS = 30 * 60_000;
/** Höchstens so viele Nachrichten stellt der Wächter je Durchlauf neu ein. */
const REQUEUE_LIMIT = 500;
/** Höchstens 100 Nachrichten je sendBatch. */
const QUEUE_BATCH = 100;
/** Längste Planung im Voraus. */
export const MAX_SCHEDULE_DAYS = 60;
/** Steht dieser Platzhalter noch in der Fußzeile, fehlt die Pflichtangabe Anschrift. */
export const ADDRESS_PLACEHOLDER = "[Anschrift ergänzen]";

export function batchSize(env: Env): number {
  const n = Number.parseInt(env.SEND_BATCH_SIZE ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 40 ? n : 10;
}

const chunk = <T>(arr: T[], size: number): T[][] => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

export interface CampaignForSend {
  id: string;
  status: string;
  subject: string | null;
  segment_id: string | null;
  scheduled_at: string | null;
  html: string | null;
  text: string | null;
  design_json: string | null;
  html_b: string | null;
  ab_config: string | null;
  ab_state: string | null;
  include_customers: number;
  topic_id: string | null;
}

export function parseAbState(raw: string | null | undefined): AbState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as AbState;
    return v && (v.phase === "testing" || v.phase === "decided") ? v : null;
  } catch {
    return null;
  }
}

export function parseAbConfig(raw: string | null | undefined): AbConfig | null {
  if (!raw) return null;
  try {
    return normalizeAbConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Betreff bzw. HTML-Fassung, die eine Nachricht bekommt: Testgruppe nach Variante, Rest nach Gewinner. */
export function usesVariantB(variant: string | null, state: AbState | null): boolean {
  if (variant === "b") return true;
  if (variant === "a") return false;
  return state?.phase === "decided" && state.winner === "b";
}

export async function loadCampaign(db: D1Database, id: string): Promise<CampaignForSend | null> {
  return db
    .prepare(
      `SELECT c.id, c.status, c.subject, c.segment_id, c.scheduled_at, c.ab_config, c.ab_state, c.include_customers, c.topic_id, t.html, t.text, t.design_json, t.html_b
       FROM campaigns c LEFT JOIN templates t ON t.id = c.template_id WHERE c.id = ? AND c.channel = 'email'`,
    )
    .bind(id)
    .first<CampaignForSend>();
}

/** Stellt Nachrichten-IDs in Päckchen in die Queue und vermerkt den Zeitpunkt. */
async function enqueue(env: Env, campaignId: string, ids: string[], now: string): Promise<void> {
  if (!ids.length) return;
  const queue = env.SEND_QUEUE;
  if (!queue) throw new Error("queue_not_configured");
  const jobs = chunk(ids, batchSize(env)).map((messageIds) => ({ body: { campaignId, messageIds } satisfies SendJob }));
  for (const part of chunk(jobs, QUEUE_BATCH)) await queue.sendBatch(part);
  for (const part of chunk(ids, 90)) {
    await env.DB.prepare(`UPDATE messages SET enqueued_at = ? WHERE id IN (${part.map(() => "?").join(",")})`)
      .bind(now, ...part)
      .run();
  }
}

/**
 * Startet den Versand: Empfänger anlegen und einreihen. Idempotent – ein erneuter Aufruf legt niemanden doppelt an
 * und reiht nur noch nicht eingereihte Nachrichten ein.
 */
export async function startCampaign(env: Env, campaignId: string, now = new Date()): Promise<{ recipients: number }> {
  const db = env.DB;
  const iso = now.toISOString();
  const c = await loadCampaign(db, campaignId);
  if (!c) throw new Error("not_found");
  if (c.status !== "scheduled" && c.status !== "sending") throw new Error("not_startable");
  if (!env.SEND_QUEUE) throw new Error("queue_not_configured");

  // Zustand zuerst umstellen, damit ein paralleler Cron-Lauf den Start nicht doppelt anstößt.
  if (c.status === "scheduled") {
    const r = await db
      .prepare(`UPDATE campaigns SET status = 'sending', started_at = ?, send_error = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'`)
      .bind(iso, iso, campaignId)
      .run();
    if (!r.meta.changes) return { recipients: 0 };
  }

  await registerLinks(db, c, iso);

  const ab = parseAbConfig(c.ab_config);
  let state = parseAbState(c.ab_state);
  if (ab && ab.subjectB && !state) {
    // A/B-Test: Zustand zuerst festhalten (nur einmal), dann die Testgruppen anlegen.
    const eligible = await countEligible(db, c, campaignId);
    state =
      eligible >= AB_LIMITS.minRecipients
        ? { phase: "testing", decideAt: new Date(now.getTime() + ab.hours * 3_600_000).toISOString() }
        : { phase: "decided", decideAt: iso, winner: "a", decidedAt: iso, decidedBy: "system", reason: `nur ${eligible} Empfänger – Versand ohne Test mit Betreff A` };
    const r = await db.prepare(`UPDATE campaigns SET ab_state = ?, updated_at = ? WHERE id = ? AND ab_state IS NULL`).bind(JSON.stringify(state), iso, campaignId).run();
    if (!r.meta.changes) state = parseAbState((await loadCampaign(db, campaignId))?.ab_state);
  }
  if (ab && state?.phase === "testing") {
    const has = await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND kind = 'campaign'`).bind(campaignId).first<{ n: number }>();
    if (!has?.n) {
      const size = abGroupSize(await countEligible(db, c, campaignId), ab.percent);
      await insertRecipients(db, c, { subject: c.subject, variant: "a", limit: size }, iso);
      await insertRecipients(db, c, { subject: ab.subjectB, variant: "b", limit: size }, iso);
    }
    const eligibleRest = await countEligible(db, c, campaignId);
    const sent = await enqueueRecipients(env, campaignId, iso, eligibleRest);
    return { recipients: sent };
  }
  const subject = usesVariantB(null, state) && ab ? ab.subjectB : c.subject;
  await insertRecipients(db, c, { subject, variant: null }, iso);
  const total = await enqueueRecipients(env, campaignId, iso, 0);
  await finishIfDone(db, campaignId, iso);
  return { recipients: total };
}

async function segmentWhereOf(db: D1Database, c: CampaignForSend) {
  const seg = c.segment_id ? await db.prepare(`SELECT definition FROM segments WHERE id = ?`).bind(c.segment_id).first<{ definition: string }>() : null;
  return recipientsWhere(db, seg ? parseDefinition(seg.definition) : null, {
    customers: c.include_customers === 1,
    newsletter: { campaignId: c.id, topicId: c.topic_id },
  });
}

/** Empfänger der Zielgruppe, die noch keine Nachricht dieses Newsletters haben. */
async function countEligible(db: D1Database, c: CampaignForSend, campaignId: string): Promise<number> {
  const where = await segmentWhereOf(db, c);
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM contacts c WHERE ${where.sql}
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.campaign_id = ? AND m.kind = 'campaign' AND m.contact_id = c.id)`,
    )
    .bind(...where.params, campaignId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** Legt Empfänger als wartende Nachrichten an – idempotent, je Kontakt höchstens einmal; mit limit zufällig ausgewählt. */
async function insertRecipients(
  db: D1Database,
  c: CampaignForSend,
  opts: { subject: string | null; variant: "a" | "b" | null; limit?: number },
  iso: string,
): Promise<void> {
  const where = await segmentWhereOf(db, c);
  // IDs: 26 Zeichen Großbuchstaben-Hex (gültig für signierte Links, siehe lib/signed-id.ts).
  await db
    .prepare(
      `INSERT INTO messages (id, channel, kind, contact_id, campaign_id, address, subject, variant, status, provider, created_at, updated_at)
       SELECT upper(hex(randomblob(13))), 'email', 'campaign', c.id, ?, c.email, ?, ?, 'queued', 'ses', ?, ?
       FROM contacts c
       WHERE ${where.sql}
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.campaign_id = ? AND m.kind = 'campaign' AND m.contact_id = c.id)
       ${opts.limit ? "ORDER BY random() LIMIT ?" : ""}`,
    )
    .bind(c.id, opts.subject, opts.variant, iso, iso, ...where.params, c.id, ...(opts.limit ? [opts.limit] : []))
    .run();
}

/** Zählt die Empfänger (plus noch ausstehende) und reiht noch nicht eingereihte Nachrichten ein. */
async function enqueueRecipients(env: Env, campaignId: string, iso: string, outstanding: number): Promise<number> {
  const db = env.DB;
  const total = await db
    .prepare(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND kind = 'campaign'`)
    .bind(campaignId)
    .first<{ n: number }>();
  const n = (total?.n ?? 0) + outstanding;
  await db.prepare(`UPDATE campaigns SET recipients_total = ?, updated_at = ? WHERE id = ?`).bind(n, iso, campaignId).run();
  const pending = await db
    .prepare(`SELECT id FROM messages WHERE campaign_id = ? AND kind = 'campaign' AND status = 'queued' AND enqueued_at IS NULL ORDER BY id`)
    .bind(campaignId)
    .all<{ id: string }>();
  await enqueue(env, campaignId, pending.results.map((r) => r.id), iso);
  return n;
}

/** Ergebnis der beiden Testgruppen. */
export async function abResults(db: D1Database, campaignId: string): Promise<{ a: AbVariantResult; b: AbVariantResult }> {
  const rows = await db
    .prepare(
      `SELECT variant, COUNT(*) AS sent,
              SUM(CASE WHEN status IN ('sent','delivered','complained') THEN 1 ELSE 0 END) AS reached,
              SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
              SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked
       FROM messages WHERE campaign_id = ? AND kind = 'campaign' AND variant IN ('a', 'b') GROUP BY variant`,
    )
    .bind(campaignId)
    .all<AbVariantResult & { variant: "a" | "b" }>();
  const empty = (): AbVariantResult => ({ sent: 0, reached: 0, opened: 0, clicked: 0 });
  const out = { a: empty(), b: empty() };
  for (const r of rows.results) out[r.variant] = { sent: r.sent, reached: r.reached ?? 0, opened: r.opened ?? 0, clicked: r.clicked ?? 0 };
  return out;
}

/**
 * Beendet den A/B-Test: Gewinner festlegen (automatisch nach Kennzahl oder von Hand) und alle übrigen Empfänger
 * mit dem Gewinner-Betreff einreihen. Nur einmal wirksam.
 */
export async function decideAbTest(
  env: Env,
  campaignId: string,
  now = new Date(),
  manual?: { winner: "a" | "b"; by: string },
): Promise<AbState> {
  const db = env.DB;
  const iso = now.toISOString();
  const c = await loadCampaign(db, campaignId);
  if (!c) throw new Error("not_found");
  const ab = parseAbConfig(c.ab_config);
  const state = parseAbState(c.ab_state);
  if (!ab || state?.phase !== "testing") throw new Error("not_testing");
  if (c.status !== "sending") throw new Error("not_sending");
  if (!env.SEND_QUEUE) throw new Error("queue_not_configured");
  const result = await abResults(db, campaignId);
  const auto = decideAbWinner(result.a, result.b, ab.metric);
  const next: AbState = {
    ...state,
    phase: "decided",
    winner: manual?.winner ?? auto.winner,
    decidedAt: iso,
    decidedBy: manual?.by ?? "system",
    result,
    reason: manual ? `von Hand gewählt (${auto.reason})` : auto.reason,
  };
  const r = await db
    .prepare(`UPDATE campaigns SET ab_state = ?, updated_at = ? WHERE id = ? AND json_extract(ab_state, '$.phase') = 'testing'`)
    .bind(JSON.stringify(next), iso, campaignId)
    .run();
  if (!r.meta.changes) throw new Error("not_testing");
  await insertRecipients(db, c, { subject: next.winner === "b" ? ab.subjectB : c.subject, variant: null }, iso);
  await enqueueRecipients(env, campaignId, iso, 0);
  await insertEventStmt(db, { type: "campaign.ab_decided", channel: "email", campaignId, data: { winner: next.winner, by: next.decidedBy } }).run();
  await finishIfDone(db, campaignId, iso);
  return next;
}

/**
 * Erfasst die Links eines Newsletters bzw. einer Automations-Mail für die Klickmessung. Jede Ziel-URL bekommt
 * einmalig eine feste Nummer; spätere Änderungen am Inhalt (Automations-Mails bleiben bearbeitbar) hängen nur neue
 * Nummern an – bereits verschickte Links behalten so ihr Ziel. Interessen kommen aus den Buttons/Bildern des Editors.
 */
export async function registerLinks(
  db: D1Database,
  c: Pick<CampaignForSend, "id" | "html" | "design_json">,
  iso: string,
): Promise<Map<string, number>> {
  const existing = await db
    .prepare(`SELECT idx, url, interest FROM campaign_links WHERE campaign_id = ?`)
    .bind(c.id)
    .all<{ idx: number; url: string; interest: string | null }>();
  const map = new Map<string, number>(existing.results.map((r) => [r.url, r.idx]));
  if (!c.html) return map;
  const interests = interestsFromDesign(c.design_json);
  const interestOf = (url: string) => interests.find((x) => sameUrl(x.href, url))?.interest ?? null;
  let next = existing.results.reduce((m, r) => Math.max(m, r.idx + 1), 0);
  const stmts: D1PreparedStatement[] = [];
  for (const l of extractLinks(c.html)) {
    const known = existing.results.find((r) => r.url === l.url);
    if (known) {
      if ((known.interest ?? null) !== interestOf(l.url)) {
        known.interest = interestOf(l.url);
        stmts.push(db.prepare(`UPDATE campaign_links SET interest = ? WHERE campaign_id = ? AND idx = ?`).bind(known.interest, c.id, known.idx));
      }
      continue;
    }
    if (map.has(l.url) || next >= 1000) continue;
    map.set(l.url, next);
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO campaign_links (campaign_id, idx, url, label, interest, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(c.id, next, l.url, l.label, interestOf(l.url), iso),
    );
    next++;
  }
  for (const part of chunk(stmts, 50)) await db.batch(part);
  return map;
}

/** Feste Linknummern eines Newsletters (für den Versand). */
export async function linkIds(db: D1Database, campaignId: string): Promise<Map<string, number>> {
  const rows = await db.prepare(`SELECT idx, url FROM campaign_links WHERE campaign_id = ?`).bind(campaignId).all<{ idx: number; url: string }>();
  return new Map(rows.results.map((r) => [r.url, r.idx]));
}

/** Messung nur, wenn Schlüssel und öffentliche Adresse vorhanden sind (sonst Versand ohne Messung). */
export function trackingEnabled(env: Env): env is Env & { UNSUBSCRIBE_SECRET: string } {
  return !!env.UNSUBSCRIBE_SECRET && env.UNSUBSCRIBE_SECRET.length >= 32 && /^https:\/\//.test(env.PUBLIC_BASE_URL ?? "") && env.TRACKING !== "off";
}

/** Setzt den Newsletter auf „versendet“, sobald keine Nachricht mehr wartet. */
export async function finishIfDone(db: D1Database, campaignId: string, iso: string): Promise<boolean> {
  const left = await db
    .prepare(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND kind = 'campaign' AND status = 'queued'`)
    .bind(campaignId)
    .first<{ n: number }>();
  if ((left?.n ?? 0) > 0) return false;
  const r = await db
    .prepare(
      `UPDATE campaigns SET status = 'sent', finished_at = ?, updated_at = ?
       WHERE id = ? AND status = 'sending' AND (ab_state IS NULL OR json_extract(ab_state, '$.phase') <> 'testing')`,
    )
    .bind(iso, iso, campaignId)
    .run();
  if (r.meta.changes) {
    await insertEventStmt(db, { type: "campaign.sent", channel: "email", campaignId, data: {} }).run();
  }
  return r.meta.changes > 0;
}

export type JobResult = { action: "ack" } | { action: "retry"; delaySeconds: number };

/** Verarbeitet ein Queue-Päckchen. */
export async function processSendJob(env: Env, job: SendJob, provider?: MailProvider, now = () => new Date()): Promise<JobResult> {
  const db = env.DB;
  const ids = (job.messageIds ?? []).filter((x) => typeof x === "string").slice(0, 50);
  if (!ids.length) return { action: "ack" };
  const c = await loadCampaign(db, job.campaignId);
  // Pausiert/abgebrochen/gelöscht: Päckchen verwerfen. Beim Fortsetzen werden wartende Nachrichten neu eingereiht.
  if (!c || c.status !== "sending" || !c.html || !c.text) return { action: "ack" };

  const service = new SendService(env, provider ?? createMailProvider(env));
  const tracked = trackingEnabled(env);
  // Links und Pixel einmal je Päckchen umschreiben; je Mail wird nur noch die signierte Kennung eingesetzt.
  const links = tracked ? await linkIds(db, c.id) : null;
  const prepared = (html: string) => (links ? prepareTrackedHtml(html, env.PUBLIC_BASE_URL, links) : html);
  const preparedHtml = prepared(c.html);
  // A/B-Test: Betreff B und ggf. eigene HTML-Fassung (Vorschautext B) für Variante B bzw. Gewinner B.
  const ab = parseAbConfig(c.ab_config);
  const abState = parseAbState(c.ab_state);
  const preparedHtmlB = ab && c.html_b ? prepared(c.html_b) : preparedHtml;
  const rows = await db
    .prepare(
      `SELECT m.id, m.contact_id, m.address, m.variant, c.email, ${PERSONAL_COLUMNS}
       FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id ${PERSONAL_JOIN}
       WHERE m.id IN (${ids.map(() => "?").join(",")}) AND m.campaign_id = ? AND m.status = 'queued'`,
    )
    .bind(...ids, job.campaignId)
    .all<PersonalData & { id: string; contact_id: string | null; address: string; variant: string | null; email: string | null }>();

  // Bausteine „nur für bestimmte Empfänger“: einmal je Päckchen für alle Empfänger prüfen.
  const audiences = audiencesOf(c.design_json);
  const visible = await visibleBlocks(db, audiences, rows.results.map((r) => r.contact_id ?? ""));
  // Eigene Felder als Platzhalter (eine Abfrage je Päckchen).
  const own = await placeholderValues(db, rows.results.map((r) => r.contact_id ?? ""));

  for (const m of rows.results) {
    const iso = now().toISOString();
    const stale = new Date(now().getTime() - CLAIM_TIMEOUT_MS).toISOString();
    const claim = await db
      .prepare(`UPDATE messages SET claimed_at = ? WHERE id = ? AND status = 'queued' AND (claimed_at IS NULL OR claimed_at < ?)`)
      .bind(iso, m.id, stale)
      .run();
    if (!claim.meta.changes) continue; // gerade von einem anderen Durchlauf in Arbeit oder schon erledigt

    const person: PersonalData = { ...m, email: m.email ?? m.address, custom: own.get(m.contact_id ?? "") ?? {} };
    let outcome;
    try {
      const useB = !!ab && usesVariantB(m.variant, abState);
      const base = useB ? preparedHtmlB : preparedHtml;
      const html = tracked ? forMessage(base, await trackingToken(env.UNSUBSCRIBE_SECRET!, m.id)) : base;
      // Empfänger ohne Kontakt (sollte bei Newslettern nicht vorkommen): bedingte Bausteine weglassen.
      const seen = m.contact_id ? (visible.get(m.contact_id) ?? new Set<string>()) : new Set<string>();
      outcome = await service.sendEmail({
        to: m.email ?? m.address,
        subject: personalize((useB ? ab.subjectB : c.subject) ?? "", person, "text"),
        html: personalize(forRecipient(html, audiences, seen), person, "html"),
        text: personalize(forRecipient(c.text, audiences, seen), person, "text"),
        kind: "campaign",
        contactId: m.contact_id,
        campaignId: c.id,
        existingMessageId: m.id,
        allowExistingCustomer: c.include_customers === 1,
      });
    } catch (e) {
      // z. B. ungültige Adresse: diese Nachricht als fehlgeschlagen markieren, mit den übrigen weitermachen.
      await db
        .prepare(`UPDATE messages SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`)
        .bind(e instanceof Error ? e.message.slice(0, 500) : "error", iso, m.id)
        .run();
      continue;
    }
    if (outcome.status === "failed" && outcome.retryable) {
      // Drosselung/vorübergehender Fehler: Nachricht wieder freigeben und das Päckchen später erneut zustellen.
      await db
        .prepare(`UPDATE messages SET status = 'queued', claimed_at = NULL, error = ?, updated_at = ? WHERE id = ?`)
        .bind(outcome.error.slice(0, 500), iso, m.id)
        .run();
      return { action: "retry", delaySeconds: 30 };
    }
  }
  await finishIfDone(db, c.id, now().toISOString());
  return { action: "ack" };
}

/** Minuten-Takt: geplante Newsletter starten, hängende Nachrichten neu einreihen, fertige abschließen. */
export async function runCampaignTick(env: Env, now = new Date()): Promise<{ started: string[]; requeued: number }> {
  if (env.WORKER_ROLE === "public" || !env.SEND_QUEUE) return { started: [], requeued: 0 };
  const db = env.DB;
  const iso = now.toISOString();
  const started: string[] = [];

  const due = await db
    .prepare(`SELECT id FROM campaigns WHERE channel = 'email' AND status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 3`)
    .bind(iso)
    .all<{ id: string }>();
  for (const d of due.results) {
    try {
      await startCampaign(env, d.id, now);
      started.push(d.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db.prepare(`UPDATE campaigns SET send_error = ?, updated_at = ? WHERE id = ?`).bind(msg.slice(0, 300), iso, d.id).run();
      console.error("Newsletter-Start fehlgeschlagen:", d.id, msg);
    }
  }

  // A/B-Tests, deren Testdauer abgelaufen ist: Gewinner festlegen und Rest einreihen.
  const abDue = await db
    .prepare(
      `SELECT id FROM campaigns WHERE channel = 'email' AND status = 'sending' AND ab_state IS NOT NULL
         AND json_extract(ab_state, '$.phase') = 'testing' AND json_extract(ab_state, '$.decideAt') <= ? LIMIT 3`,
    )
    .bind(iso)
    .all<{ id: string }>();
  for (const d of abDue.results) {
    try {
      await decideAbTest(env, d.id, now);
    } catch (e) {
      console.error("A/B-Entscheidung fehlgeschlagen:", d.id, e instanceof Error ? e.message : e);
    }
  }

  // Wächter: wartende Nachrichten laufender Newsletter, die lange nicht bearbeitet wurden.
  let requeued = 0;
  const sending = await db.prepare(`SELECT id FROM campaigns WHERE channel = 'email' AND status = 'sending'`).all<{ id: string }>();
  const old = new Date(now.getTime() - REQUEUE_AFTER_MS).toISOString();
  const staleClaim = new Date(now.getTime() - CLAIM_TIMEOUT_MS).toISOString();
  for (const s of sending.results) {
    const stuck = await db
      .prepare(
        `SELECT id FROM messages WHERE campaign_id = ? AND kind = 'campaign' AND status = 'queued'
           AND (enqueued_at IS NULL OR enqueued_at < ?) AND (claimed_at IS NULL OR claimed_at < ?)
         ORDER BY id LIMIT ?`,
      )
      .bind(s.id, old, staleClaim, REQUEUE_LIMIT)
      .all<{ id: string }>();
    if (stuck.results.length) {
      await enqueue(env, s.id, stuck.results.map((r) => r.id), iso);
      requeued += stuck.results.length;
    } else {
      await finishIfDone(db, s.id, iso);
    }
  }
  return { started, requeued };
}

export interface CampaignProgress {
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  suppressed: number;
  bounced: number;
  complained: number;
  failed: number;
}

export async function campaignProgress(db: D1Database, campaignId: string): Promise<CampaignProgress> {
  const rows = await db
    .prepare(`SELECT status, COUNT(*) AS n FROM messages WHERE campaign_id = ? AND kind = 'campaign' GROUP BY status`)
    .bind(campaignId)
    .all<{ status: keyof CampaignProgress; n: number }>();
  const p: CampaignProgress = { total: 0, queued: 0, sent: 0, delivered: 0, suppressed: 0, bounced: 0, complained: 0, failed: 0 };
  for (const r of rows.results) {
    if (r.status in p) p[r.status] = r.n;
    p.total += r.n;
  }
  return p;
}

/** Pausierten Newsletter fortsetzen: wartende Nachrichten neu einreihen. */
export async function resumeCampaign(env: Env, campaignId: string, now = new Date()): Promise<void> {
  const db = env.DB;
  const iso = now.toISOString();
  if (!env.SEND_QUEUE) throw new Error("queue_not_configured");
  const r = await db
    .prepare(`UPDATE campaigns SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'paused'`)
    .bind(iso, campaignId)
    .run();
  if (!r.meta.changes) throw new Error("not_paused");
  const pending = await db
    .prepare(`SELECT id FROM messages WHERE campaign_id = ? AND kind = 'campaign' AND status = 'queued' ORDER BY id`)
    .bind(campaignId)
    .all<{ id: string }>();
  await enqueue(env, campaignId, pending.results.map((x) => x.id), iso);
  await finishIfDone(db, campaignId, iso);
}

/** Abbrechen: wartende Nachrichten werden nicht mehr verschickt. */
export async function cancelCampaign(db: D1Database, campaignId: string, now = new Date()): Promise<void> {
  const iso = now.toISOString();
  const r = await db
    .prepare(`UPDATE campaigns SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('sending', 'paused')`)
    .bind(iso, iso, campaignId)
    .run();
  if (!r.meta.changes) throw new Error("not_cancellable");
  await db
    .prepare(`UPDATE messages SET status = 'failed', error = 'cancelled', updated_at = ? WHERE campaign_id = ? AND kind = 'campaign' AND status = 'queued'`)
    .bind(iso, campaignId)
    .run();
}
