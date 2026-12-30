import { findTemplate as findWaTemplate } from "../whatsapp/templates.js";
import { Hono } from "hono";
import { AUTOMATION_TRIGGERS, buildFlow, findAutomationTemplate, isDealTrigger, flattenSteps, isValidEmail, normalizeDefinition, normalizeEmail, normalizeTriggerConfig, waIsContactVariable, type AutomationTrigger } from "@pv/shared";
import { problemsFor, runTestNow, startRun, type AutomationRow } from "../automations/engine.js";
import { resetTriggerStateStmts, triggerPreview } from "../automations/triggers.js";
import { loadWebVisitSettings } from "../web/visits.js";
import { ADDRESS_PLACEHOLDER } from "../campaigns/sending.js";
import { newId } from "../lib/ids.js";
import { loadCustomFields, prepareFieldWrites, stepFieldValue } from "../custom-fields/store.js";
import { loadInterests } from "../tracking/interests.js";
import { loadScoringSettings } from "../scoring/engine.js";
import { INTEREST_PREFIX } from "../tracking/links.js";
import { notifyRecipients } from "../leads/notify.js";
import { UNSUBSCRIBE_PLACEHOLDER } from "../mail/send-service.js";
import type { AppDeps, AppEnv } from "../types.js";

const isTrigger = (t: unknown): t is AutomationTrigger => typeof t === "string" && (AUTOMATION_TRIGGERS as readonly string[]).includes(t);

function parse(a: AutomationRow) {
  let trigger: unknown = {};
  let definition: unknown = {};
  try {
    trigger = JSON.parse(a.trigger_config);
  } catch {
    /* leer */
  }
  try {
    definition = JSON.parse(a.definition);
  } catch {
    /* leer */
  }
  return { triggerConfig: normalizeTriggerConfig(a.trigger_type, trigger), definition: normalizeDefinition(definition) };
}

/** Automationen (Phase 5): Verwaltung, Aktivierung, Testlauf, Durchläufe. */
export function automationRoutes(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const load = (db: D1Database, id: string) => db.prepare(`SELECT * FROM automations WHERE id = ?`).bind(id).first<AutomationRow & { created_at: string; updated_at: string; updated_by: string | null }>();

  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT a.id, a.name, a.trigger_type, a.status, a.activated_at, a.updated_at,
              (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.is_test = 0 AND r.status IN ('waiting','running')) AS active_runs,
              (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.is_test = 0) AS total_runs
       FROM automations a WHERE a.status <> 'archived' ORDER BY a.updated_at DESC LIMIT 200`,
    ).all();
    return c.json({ items: rows.results });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ name?: unknown; trigger_type?: unknown }>().catch(() => ({}) as { name?: unknown; trigger_type?: unknown });
    const trigger = isTrigger(body.trigger_type) ? body.trigger_type : "lead.received";
    const name = (typeof body.name === "string" && body.name.trim().slice(0, 120)) || "Neue Automation";
    const now = new Date().toISOString();
    const id = newId();
    await c.env.DB.prepare(
      `INSERT INTO automations (id, name, trigger_type, trigger_config, definition, status, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, '{}', '{"steps":[]}', 'draft', ?, ?, ?)`,
    )
      .bind(id, name, trigger, now, now, c.get("user").email)
      .run();
    return c.json({ id }, 201);
  });

  /** Fertige Vorlage als Entwurf anlegen: Auslöser, Schritte und leere Mails mit Betreff. */
  app.post("/from-template", async (c) => {
    const body = await c.req.json<{ templateId?: unknown }>().catch(() => ({}) as { templateId?: unknown });
    const tpl = findAutomationTemplate(body.templateId);
    if (!tpl) return c.json({ error: "unknown_template" }, 400);
    const db = c.env.DB;
    const now = new Date().toISOString();
    const by = c.get("user").email;
    const id = newId();
    const mailIds = new Map<string, string>();
    const stmts: D1PreparedStatement[] = [];
    for (const m of tpl.emails) {
      const templateId = newId();
      const cid = newId();
      mailIds.set(m.key, cid);
      const name = `${tpl.name} – ${m.name}`.slice(0, 200);
      stmts.push(
        db.prepare(`INSERT INTO templates (id, channel, name, subject, created_at, updated_at) VALUES (?, 'email', ?, ?, ?, ?)`).bind(templateId, name, m.subject, now, now),
        db
          .prepare(
            `INSERT INTO campaigns (id, channel, name, subject, template_id, status, automation_id, created_at, updated_at) VALUES (?, 'email', ?, ?, ?, 'draft', ?, ?, ?)`,
          )
          .bind(cid, name, m.subject, templateId, id, now, now),
      );
    }
    const steps = tpl.steps.map((s, i) =>
      s.type === "email"
        ? { id: `t${i}`, type: "email", campaignId: mailIds.get(s.email) ?? "", mode: s.mode, ...(s.customers ? { customers: true } : {}) }
        : { id: `t${i}`, ...s },
    );
    const def = normalizeDefinition({ steps });
    const cfg = normalizeTriggerConfig(tpl.trigger, tpl.triggerConfig);
    await db.batch([
      db
        .prepare(
          `INSERT INTO automations (id, name, trigger_type, trigger_config, definition, status, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
        )
        .bind(id, tpl.name, tpl.trigger, JSON.stringify(cfg), JSON.stringify(def), now, now, by),
      ...stmts,
    ]);
    return c.json({ id }, 201);
  });

  /** Vorschau eines Auslösers (noch nicht gespeichert): wie viele Kontakte passen, Stichtage je Monat. */
  app.post("/trigger-preview", async (c) => {
    const body = await c.req.json<{ type?: unknown; config?: unknown }>().catch(() => null);
    if (!body || !isTrigger(body.type)) return c.json({ error: "invalid_trigger" }, 400);
    const cfg = normalizeTriggerConfig(body.type, body.config);
    return c.json({ preview: await triggerPreview(c.env.DB, body.type, cfg) });
  });

  app.get("/:id", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    const { triggerConfig, definition } = parse(a);
    const [emails, counts, stepCounts] = await db.batch([
      db.prepare(
        `SELECT c.id, c.name, c.subject, (t.html IS NOT NULL AND t.html <> '') AS has_content,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind <> 'test' AND m.status IN ('sent','delivered','complained')) AS reached,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind <> 'test' AND m.opened_at IS NOT NULL) AS opened,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind <> 'test' AND m.clicked_at IS NOT NULL) AS clicked
         FROM campaigns c LEFT JOIN templates t ON t.id = c.template_id WHERE c.automation_id = ?`,
      ).bind(a.id),
      db.prepare(`SELECT status, COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND is_test = 0 GROUP BY status`).bind(a.id),
      db
        .prepare(
          `SELECT current_step AS step, COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND is_test = 0 AND status IN ('waiting','running') GROUP BY current_step`,
        )
        .bind(a.id),
    ]);
    return c.json({
      automation: { id: a.id, name: a.name, trigger_type: a.trigger_type, status: a.status, activated_at: a.activated_at, updated_at: a.updated_at, updated_by: a.updated_by },
      triggerConfig,
      definition,
      emails: emails!.results,
      runCounts: Object.fromEntries((counts!.results as { status: string; n: number }[]).map((r) => [r.status, r.n])),
      waitingAt: Object.fromEntries((stepCounts!.results as { step: string; n: number }[]).map((r) => [r.step, r.n])),
      problems: await activationIssues(c.env, a),
      defaultNotify: notifyRecipients(c.env),
    });
  });

  app.put("/:id", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    if (a.status === "active") return c.json({ error: "pause_first" }, 409);
    const body = await c.req.json<{ name?: unknown; trigger_type?: unknown; trigger_config?: unknown; definition?: unknown }>().catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);
    let trigger = a.trigger_type;
    if (body.trigger_type !== undefined && body.trigger_type !== a.trigger_type) {
      if (!isTrigger(body.trigger_type)) return c.json({ error: "invalid_trigger" }, 400);
      const hasRuns = await db.prepare(`SELECT 1 FROM automation_runs WHERE automation_id = ? AND is_test = 0 LIMIT 1`).bind(a.id).first();
      if (hasRuns) return c.json({ error: "trigger_locked" }, 409);
      trigger = body.trigger_type;
    }
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : a.name;
    const cfg = body.trigger_config === undefined ? parse(a).triggerConfig : normalizeTriggerConfig(trigger, body.trigger_config);
    const def = body.definition === undefined ? parse(a).definition : normalizeDefinition(body.definition);
    // E-Mail-Schritte dürfen nur auf Mails dieser Automation zeigen.
    const own = await db.prepare(`SELECT id FROM campaigns WHERE automation_id = ?`).bind(a.id).all<{ id: string }>();
    const ownIds = new Set(own.results.map((r) => r.id));
    for (const s of flattenSteps(def.steps)) if (s.type === "email" && s.campaignId && !ownIds.has(s.campaignId)) return c.json({ error: "foreign_email" }, 400);
    const now = new Date().toISOString();
    await db
      .prepare(`UPDATE automations SET name = ?, trigger_type = ?, trigger_config = ?, definition = ?, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(name, trigger, JSON.stringify(cfg), JSON.stringify(def), now, c.get("user").email, a.id)
      .run();
    // Auslöser geändert: Stichtag/Zielgruppe beginnen ihre Prüfung neu (sonst falscher Ausgangsstand).
    if (trigger !== a.trigger_type || JSON.stringify(cfg) !== JSON.stringify(parse(a).triggerConfig)) await db.batch(resetTriggerStateStmts(db, a.id));
    // Nicht mehr verwendete, nie verschickte Mails dieser Automation aufräumen.
    const used = new Set(flattenSteps(def.steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : [])));
    for (const id of ownIds) {
      if (used.has(id)) continue;
      const sent = await db.prepare(`SELECT 1 FROM messages WHERE campaign_id = ? LIMIT 1`).bind(id).first();
      if (!sent) await deleteCampaign(db, id);
    }
    return c.json({ ok: true, updated_at: now });
  });

  /** Neue E-Mail für einen Schritt (Newsletter-Entwurf mit Verweis auf die Automation). */
  app.post("/:id/emails", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
    const name = (typeof body.name === "string" && body.name.trim().slice(0, 200)) || `${a.name} – E-Mail`;
    const now = new Date().toISOString();
    const templateId = newId();
    const id = newId();
    await db.batch([
      db.prepare(`INSERT INTO templates (id, channel, name, created_at, updated_at) VALUES (?, 'email', ?, ?, ?)`).bind(templateId, name, now, now),
      db
        .prepare(`INSERT INTO campaigns (id, channel, name, template_id, status, automation_id, created_at, updated_at) VALUES (?, 'email', ?, ?, 'draft', ?, ?, ?)`)
        .bind(id, name, templateId, a.id, now, now),
    ]);
    return c.json({ id }, 201);
  });

  /** Inhalt eines vorhandenen Newsletters (Betreff, Gestaltung, Markenvorlage) in die E-Mail eines Schritts übernehmen. */
  app.post("/:id/emails/:cid/copy-from", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    if (a.status === "active") return c.json({ error: "active" }, 409);
    const body = await c.req.json<{ sourceId?: unknown }>().catch(() => ({}) as { sourceId?: unknown });
    if (typeof body.sourceId !== "string") return c.json({ error: "invalid" }, 400);
    const target = await db
      .prepare(`SELECT id, template_id FROM campaigns WHERE id = ? AND automation_id = ?`)
      .bind(c.req.param("cid"), a.id)
      .first<{ id: string; template_id: string | null }>();
    if (!target?.template_id) return c.json({ error: "not_found" }, 404);
    const src = await db
      .prepare(
        `SELECT c.subject, c.brand_id, t.design_json, t.mjml, t.html, t.text FROM campaigns c JOIN templates t ON t.id = c.template_id
         WHERE c.id = ? AND c.id <> ?`,
      )
      .bind(body.sourceId, target.id)
      .first<{ subject: string | null; brand_id: string | null; design_json: string | null; mjml: string | null; html: string | null; text: string | null }>();
    if (!src) return c.json({ error: "source_not_found" }, 404);
    if (!src.html || !src.design_json) return c.json({ error: "source_empty" }, 400);
    const now = new Date().toISOString();
    await db.batch([
      db
        .prepare(`UPDATE templates SET subject = ?, design_json = ?, mjml = ?, html = ?, text = ?, updated_at = ? WHERE id = ?`)
        .bind(src.subject, src.design_json, src.mjml, src.html, src.text, now, target.template_id),
      db.prepare(`UPDATE campaigns SET subject = ?, brand_id = ?, updated_at = ? WHERE id = ?`).bind(src.subject, src.brand_id, now, target.id),
    ]);
    return c.json({ ok: true });
  });

  app.post("/:id/activate", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    if (a.status === "active") return c.json({ ok: true });
    const problems = await activationIssues(c.env, a);
    if (problems.length) return c.json({ error: "not_ready", problems }, 400);
    const now = new Date().toISOString();
    await db.prepare(`UPDATE automations SET status = 'active', activated_at = ?, updated_at = ?, updated_by = ? WHERE id = ?`).bind(now, now, c.get("user").email, a.id).run();
    return c.json({ ok: true });
  });

  app.post("/:id/pause", async (c) => {
    const now = new Date().toISOString();
    const r = await c.env.DB.prepare(`UPDATE automations SET status = 'paused', updated_at = ?, updated_by = ? WHERE id = ? AND status = 'active'`)
      .bind(now, c.get("user").email, c.req.param("id"))
      .run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_active" }, 409);
  });

  /** Löschen nur ohne echte Durchläufe; sonst archivieren (Protokoll bleibt erhalten). */
  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    if (a.status === "active") return c.json({ error: "pause_first" }, 409);
    const now = new Date().toISOString();
    const hasRuns = await db.prepare(`SELECT 1 FROM automation_runs WHERE automation_id = ? AND is_test = 0 LIMIT 1`).bind(a.id).first();
    // Nur echte Versände zählen (Testläufe und Testmails nicht).
    const sent = await db
      .prepare(
        `SELECT 1 FROM messages m JOIN campaigns c ON c.id = m.campaign_id
         LEFT JOIN automation_runs r ON r.id = m.automation_run_id
         WHERE c.automation_id = ? AND m.kind <> 'test' AND coalesce(r.is_test, 0) = 0 LIMIT 1`,
      )
      .bind(a.id)
      .first();
    if (hasRuns || sent) {
      await db.batch([
        db.prepare(`UPDATE automations SET status = 'archived', updated_at = ? WHERE id = ?`).bind(now, a.id),
        db.prepare(`UPDATE automation_runs SET status = 'cancelled', next_run_at = NULL, error = 'Automation archiviert', finished_at = ?, updated_at = ? WHERE automation_id = ? AND status IN ('waiting','running')`).bind(now, now, a.id),
      ]);
      return c.json({ ok: true, archived: true });
    }
    const own = await db.prepare(`SELECT id FROM campaigns WHERE automation_id = ?`).bind(a.id).all<{ id: string }>();
    for (const r of own.results) await deleteCampaign(db, r.id);
    await db.prepare(`DELETE FROM automations WHERE id = ?`).bind(a.id).run();
    return c.json({ ok: true, archived: false });
  });

  app.get("/:id/runs", async (c) => {
    const status = c.req.query("status");
    const allowed = ["waiting", "running", "completed", "cancelled", "failed"];
    const rows = await c.env.DB.prepare(
      `SELECT r.id, r.status, r.current_step, r.next_run_at, r.started_at, r.finished_at, r.error, r.is_test,
              k.id AS contact_id, k.first_name, k.last_name, k.email
       FROM automation_runs r LEFT JOIN contacts k ON k.id = r.contact_id
       WHERE r.automation_id = ? ${status && allowed.includes(status) ? "AND r.status = ?" : ""}
       ORDER BY r.started_at DESC LIMIT 200`,
    )
      .bind(...[c.req.param("id"), ...(status && allowed.includes(status) ? [status] : [])])
      .all();
    return c.json({ items: rows.results });
  });

  app.get("/:id/runs/:runId/log", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT type, data, occurred_at FROM events
       WHERE type LIKE 'automation.%' AND json_extract(data, '$.runId') = ? ORDER BY occurred_at, id LIMIT 200`,
    )
      .bind(c.req.param("runId"))
      .all<{ type: string; data: string; occurred_at: string }>();
    return c.json({ items: rows.results.map((r) => ({ ...r, data: JSON.parse(r.data) as unknown })) });
  });

  app.post("/:id/runs/:runId/cancel", async (c) => {
    const now = new Date().toISOString();
    const r = await c.env.DB.prepare(
      `UPDATE automation_runs SET status = 'cancelled', next_run_at = NULL, error = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND automation_id = ? AND status IN ('waiting','running')`,
    )
      .bind(`Manuell beendet (${c.get("user").email})`, now, now, c.req.param("runId"), c.req.param("id"))
      .run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_running" }, 409);
  });

  /** Testlauf mit einem vorhandenen Kontakt: Wartezeiten werden übersprungen, Regeln (Einwilligung, Sperrliste) gelten. */
  app.post("/:id/test", async (c) => {
    const db = c.env.DB;
    const a = await load(db, c.req.param("id"));
    if (!a) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ email?: unknown }>().catch(() => ({}) as { email?: unknown });
    if (typeof body.email !== "string" || !isValidEmail(body.email)) return c.json({ error: "invalid_email" }, 400);
    const contact = await db.prepare(`SELECT id FROM contacts WHERE email = ?`).bind(normalizeEmail(body.email)).first<{ id: string }>();
    if (!contact) return c.json({ error: "contact_not_found" }, 404);
    const { definition } = parse(a);
    if (!definition.steps.length) return c.json({ error: "no_steps" }, 400);
    const problems = await activationIssues(c.env, a);
    if (problems.length) return c.json({ error: "not_ready", problems }, 400);
    const lead =
      a.trigger_type === "lead.received"
        ? await db.prepare(`SELECT id, source FROM leads WHERE contact_id = ? ORDER BY received_at DESC LIMIT 1`).bind(contact.id).first<{ id: string; source: string }>()
        : null;
    const deal = isDealTrigger(a.trigger_type)
      ? await db
          .prepare(`SELECT id, status_id, previous_status_id FROM crm_deals WHERE contact_id = ? AND crm_deleted_at IS NULL ORDER BY coalesce(status_changed_at, crm_updated_at, created_at) DESC LIMIT 1`)
          .bind(contact.id)
          .first<{ id: string; status_id: string | null; previous_status_id: string | null }>()
      : null;
    const runId = await startRun(db, a, definition, contact.id, {
      eventId: `test-${newId()}`,
      context: a.trigger_type === "contact.interest"
        ? { trigger: a.trigger_type, interest: parse(a).triggerConfig.interests?.[0] ?? "Test-Interesse", campaignId: null, test: true }
        : a.trigger_type === "contact.score_hot"
        ? { trigger: a.trigger_type, score: null, test: true }
        : a.trigger_type === "contact.birthday"
        ? { trigger: a.trigger_type, occasion: "test", years: null, test: true }
        : a.trigger_type === "plant.anniversary"
        ? await plantTestContext(db, contact.id)
        : a.trigger_type === "date.reached"
        ? { trigger: a.trigger_type, occasion: "test", date: null, years: null, label: "Testlauf", test: true }
        : a.trigger_type === "segment.entered"
        ? { trigger: a.trigger_type, segmentId: parse(a).triggerConfig.segmentId ?? null, segmentName: null, test: true }
        : a.trigger_type === "email.clicked"
        ? { trigger: a.trigger_type, campaignId: parse(a).triggerConfig.campaignIds?.[0] ?? null, link: null, test: true }
        : a.trigger_type === "web.visit"
        ? { trigger: a.trigger_type, host: "", path: parse(a).triggerConfig.pages?.[0] ?? "/", visits: null, test: true }
        : a.trigger_type === "contact.field_set"
        ? { trigger: a.trigger_type, fieldId: parse(a).triggerConfig.fieldId ?? null, value: null, test: true }
        : a.trigger_type === "survey.answered"
        ? await surveyTestContext(db, contact.id, parse(a).triggerConfig.npsCategories?.[0] ?? null)
        : deal
        ? { trigger: a.trigger_type, dealId: deal.id, fromStatus: deal.previous_status_id, toStatus: deal.status_id, test: true }
        : { trigger: a.trigger_type, leadId: lead?.id ?? null, source: lead?.source ?? null, test: true },
      allowReentry: true,
      now: new Date(),
      test: true,
    });
    if (!runId) return c.json({ error: "not_started" }, 409);
    await runTestNow(c.env, runId, deps.mailProvider?.(c.env));
    const log = await db
      .prepare(`SELECT type, data, occurred_at FROM events WHERE type LIKE 'automation.%' AND json_extract(data, '$.runId') = ? ORDER BY occurred_at, id`)
      .bind(runId)
      .all<{ type: string; data: string; occurred_at: string }>();
    const run = await db.prepare(`SELECT status, error FROM automation_runs WHERE id = ?`).bind(runId).first<{ status: string; error: string | null }>();
    return c.json({ runId, status: run?.status, error: run?.error ?? null, log: log.results.map((r) => ({ ...r, data: JSON.parse(r.data) as unknown })) });
  });

  return app;
}

/** Testlauf „Jahrestag der PV-Anlage“: Jahre aus der zugeordneten Anlage des Kontakts (sonst leer). */
async function plantTestContext(db: D1Database, contactId: string): Promise<Record<string, unknown>> {
  const r = await db.prepare(`SELECT plant_commissioned FROM contacts WHERE id = ?`).bind(contactId).first<{ plant_commissioned: string | null }>();
  const commissioned = r?.plant_commissioned?.slice(0, 10) ?? null;
  const years = commissioned ? new Date().getUTCFullYear() - Number(commissioned.slice(0, 4)) : null;
  return { trigger: "plant.anniversary", occasion: "test", years, commissioned, test: true };
}

async function deleteCampaign(db: D1Database, id: string) {
  const t = await db.prepare(`SELECT template_id FROM campaigns WHERE id = ?`).bind(id).first<{ template_id: string | null }>();
  await db.prepare(`DELETE FROM campaign_links WHERE campaign_id = ?`).bind(id).run();
  await db.prepare(`DELETE FROM campaigns WHERE id = ?`).bind(id).run();
  if (t?.template_id) await db.prepare(`DELETE FROM templates WHERE id = ?`).bind(t.template_id).run();
}

/** Alle Gründe, warum die Automation (noch) nicht aktiviert werden kann. */
async function activationIssues(env: AppEnv["Bindings"], a: AutomationRow): Promise<string[]> {
  const problems = problemsFor(env, a);
  const { definition } = parse(a);
  const db = env.DB;
  const flow = buildFlow(definition.steps);
  const tagNames = new Set((await db.prepare(`SELECT name FROM tags`).all<{ name: string }>()).results.map((r) => r.name));
  const interestList = await loadInterests(db);
  for (const i of interestList) tagNames.add(`${INTEREST_PREFIX}${i}`);
  if (a.trigger_type === "contact.score_hot" && !(await loadScoringSettings(db)).enabled)
    problems.push("Auslöser: Lead-Scoring ist ausgeschaltet (Einstellungen → Lead-Scoring).");
  if (a.trigger_type === "contact.interest") {
    for (const i of parse(a).triggerConfig.interests ?? [])
      if (!interestList.includes(i)) problems.push(`Auslöser: Interesse „${i}“ steht nicht mehr in der Interessen-Liste (Einstellungen → Interessen).`);
  }
  for (const s of flattenSteps(definition.steps)) {
    if (s.type !== "whatsapp_template" || !s.templateName) continue;
    const n = `Schritt ${flow.get(s.id)?.label ?? "?"}`;
    const t = await findWaTemplate(db, { name: s.templateName });
    if (!t) problems.push(`${n}: Die WhatsApp-Vorlage „${s.templateName}“ gibt es nicht (mehr) – Einstellungen → WhatsApp → Vorlagen abgleichen.`);
    else if (t.status !== "APPROVED") problems.push(`${n}: Die WhatsApp-Vorlage „${t.name}“ ist noch nicht von Meta freigegeben.`);
    else if (!t.sendable) problems.push(`${n}: Die WhatsApp-Vorlage „${t.name}“ kann das Cockpit nicht senden (Bild oder Variable in Kopfzeile/Knopf).`);
    else {
      const free = t.variables.filter((v) => !waIsContactVariable(v) && !s.values[v] && !t.fallbacks[v]);
      if (free.length) problems.push(`${n}: Bitte Werte für ${free.map((v) => `{{${v}}}`).join(", ")} eintragen.`);
    }
  }
  const fields = await loadCustomFields(db);
  const tc = parse(a).triggerConfig;
  if (tc.segmentId) {
    const seg = await db.prepare(`SELECT 1 FROM segments WHERE id = ?`).bind(tc.segmentId).first();
    if (!seg) problems.push("Auslöser: Die gewählte Zielgruppe gibt es nicht mehr.");
  }
  if (a.trigger_type === "date.reached" && tc.date?.source.startsWith("cf:")) {
    const f = fields.get(tc.date.source.slice(3));
    if (!f || f.type !== "date") problems.push("Auslöser: Das gewählte Datumsfeld gibt es nicht mehr (Einstellungen → Eigene Felder).");
  }
  if (a.trigger_type === "contact.field_set" && tc.fieldId) {
    const f = fields.get(tc.fieldId);
    if (!f) problems.push("Auslöser: Das gewählte Feld gibt es nicht mehr (Einstellungen → Eigene Felder).");
    else if (f.type === "calc") problems.push("Auslöser: Berechnete Felder ändern sich nicht von selbst – bitte „Kommt neu in Zielgruppe“ verwenden.");
  }
  if (a.trigger_type === "web.visit" && !(await loadWebVisitSettings(db)).enabled)
    problems.push("Auslöser: Website-Besuche sind ausgeschaltet (Einstellungen → Website-Besuche).");
  if (a.trigger_type === "email.clicked") {
    for (const id of tc.campaignIds ?? []) {
      const camp = await db.prepare(`SELECT 1 FROM campaigns WHERE id = ?`).bind(id).first();
      if (!camp) problems.push("Auslöser: Eine der gewählten E-Mails gibt es nicht mehr.");
    }
  }
  for (const s of flattenSteps(definition.steps)) {
    if (s.type === "set_field" && s.fieldId) {
      const f = fields.get(s.fieldId);
      const n = `Schritt ${flow.get(s.id)?.label ?? "?"}`;
      if (!f) problems.push(`${n}: Das eigene Feld gibt es nicht mehr (Einstellungen → Eigene Felder).`);
      else if (f.type === "calc") problems.push(`${n}: „${f.label}“ ist ein berechnetes Feld und kann nicht gesetzt werden.`);
      else if (prepareFieldWrites(fields, { [f.id]: stepFieldValue(f, s.value, new Date()) }).errors.length) problems.push(`${n}: Der Wert passt nicht zum Feld „${f.label}“.`);
    }
    if (s.type === "tag" && s.tag && !tagNames.has(s.tag))
      problems.push(`Schritt ${flow.get(s.id)?.label ?? "?"}: Merkmal „${s.tag}“ steht nicht in der Merkmal-Liste (Einstellungen → Merkmale).`);
    if (s.type !== "email" || !s.campaignId) continue;
    const c = await db
      .prepare(`SELECT c.subject, t.html, t.text FROM campaigns c LEFT JOIN templates t ON t.id = c.template_id WHERE c.id = ? AND c.automation_id = ?`)
      .bind(s.campaignId, a.id)
      .first<{ subject: string | null; html: string | null; text: string | null }>();
    const n = `Schritt ${flow.get(s.id)?.label ?? "?"}`;
    if (!c) problems.push(`${n}: E-Mail nicht gefunden.`);
    else if (!c.html || !c.text) problems.push(`${n}: E-Mail ist noch nicht gestaltet und gespeichert.`);
    else {
      if (!c.subject?.trim()) problems.push(`${n}: Betreff der E-Mail fehlt.`);
      if (!c.html.includes(UNSUBSCRIBE_PLACEHOLDER)) problems.push(`${n}: Abmeldelink fehlt.`);
      if (c.html.includes(ADDRESS_PLACEHOLDER) || c.text.includes(ADDRESS_PLACEHOLDER)) problems.push(`${n}: Anschrift in der Fußzeile fehlt (Markenvorlage).`);
    }
  }
  return problems;
}

/** Testlauf „Umfrage beantwortet“: letzte echte Antwort des Kontakts, sonst eine Beispielantwort der gewählten Gruppe. */
async function surveyTestContext(db: D1Database, contactId: string, category: string | null) {
  const r = await db
    .prepare(`SELECT id, score, category, campaign_id, deal_id FROM survey_responses WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1`)
    .bind(contactId)
    .first<{ id: string; score: number; category: string; campaign_id: string | null; deal_id: string | null }>();
  if (r) return { trigger: "survey.answered", npsScore: r.score, npsCategory: r.category, responseId: r.id, campaignId: r.campaign_id, ...(r.deal_id ? { dealId: r.deal_id } : {}), test: true };
  const score = category === "detractor" ? 4 : category === "passive" ? 7 : 10;
  return { trigger: "survey.answered", npsScore: score, npsCategory: category ?? "promoter", responseId: null, campaignId: null, test: true };
}
