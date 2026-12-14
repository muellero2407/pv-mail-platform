import { CRM_TASK_PRIORITY_LABEL, LEAD_SOURCE_LABEL } from "@pv/shared";
import { Hono } from "hono";
import { createPhotovateWriter } from "../crm/photovate-write.js";
import { photovateConfigured } from "../crm/run.js";
import {
  cancelCrmWrite,
  dueDateAfterBusinessDays,
  enqueueCrmWrite,
  flagDueCount,
  flagTarget,
  FLAG_DUE,
  loadCrmWriteSettings,
  processCrmWrite,
  retryCrmWrite,
  saveCrmWriteSettings,
  type CrmWriteRow,
} from "../crm/writes.js";
import type { Env } from "../env.js";
import type { AppDeps, AppEnv } from "../types.js";

/**
 * Schreiben nach Photovate – Einstellungen, Protokoll und Einzelübertragungen.
 * Einzelübertragungen (Anfrage, Haken, Notiz, Aufgabe) brauchen `confirm: true` und laufen sofort.
 */
export function crmWriteRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const configured = (env: Env) => !!deps.crmFetch || photovateConfigured(env);
  const writer = (env: Env) => createPhotovateWriter(env, deps.crmFetch);

  app.get("/", async (c) => {
    const db = c.env.DB;
    const since = new Date(Date.now() - 30 * 86400_000).toISOString();
    const [settings, sources, counts, flagDue, openLeads, flagSample, log] = await Promise.all([
      loadCrmWriteSettings(db),
      db
        .prepare(`SELECT external_id AS id, name, meta FROM crm_lookups WHERE system = 'photovate' AND kind = 'source' ORDER BY name`)
        .all<{ id: string; name: string; meta: string }>(),
      db
        .prepare(`SELECT kind, status, COUNT(*) AS n FROM crm_writes WHERE created_at >= ? GROUP BY kind, status`)
        .bind(since)
        .all<{ kind: string; status: string; n: number }>(),
      flagDueCount(db),
      db
        .prepare(
          `SELECT l.id, l.source, l.form_name, l.received_at, c.id AS contact_id, c.first_name, c.last_name, c.company, c.email, c.photovate_id,
                  (SELECT w.status FROM crm_writes w WHERE w.lead_id = l.id ORDER BY w.created_at DESC LIMIT 1) AS write_status
           FROM leads l JOIN contacts c ON c.id = l.contact_id
           WHERE l.received_at >= ? AND l.is_test = 0 AND l.crm_lead_id IS NULL AND l.status <> 'synced'
           ORDER BY l.received_at DESC LIMIT 20`,
        )
        .bind(since)
        .all(),
      db
        .prepare(
          `SELECT id, first_name, last_name, company, email, status, crm_newsletter_flag FROM contacts INDEXED BY idx_contacts_flag_due WHERE ${FLAG_DUE}
           ORDER BY id LIMIT 10`,
        )
        .all(),
      db
        .prepare(
          `SELECT w.id, w.kind, w.status, w.attempts, w.last_error, w.result, w.created_by, w.created_at, w.done_at, w.contact_id, w.lead_id,
                  c.first_name, c.last_name, c.company, c.email
           FROM crm_writes w LEFT JOIN contacts c ON c.id = w.contact_id
           ORDER BY w.created_at DESC LIMIT 50`,
        )
        .all(),
    ]);
    return c.json({
      configured: configured(c.env),
      settings,
      sources: sources.results.map((s) => ({ id: s.id, name: s.name, deleted: JSON.parse(s.meta || "{}").deleted === true })),
      leadSourceLabels: LEAD_SOURCE_LABEL,
      counts: counts.results,
      flagDue,
      openLeads: openLeads.results,
      flagSample: flagSample.results,
      log: log.results,
    });
  });

  app.put("/settings", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const settings = await saveCrmWriteSettings(c.env.DB, body, c.get("user").email);
    return c.json({ settings });
  });

  /** Photovate-Mitarbeiter (für „Aufgabe zuweisen an“) – live gelesen. */
  app.get("/employees", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 503);
    try {
      return c.json({ employees: await writer(c.env).listEmployees() });
    } catch (e) {
      return c.json({ error: "photovate_error", message: e instanceof Error ? e.message : String(e) }, 502);
    }
  });

  /** Vorgänge eines Kontakts + ob er in Photovate erreichbar ist (Kontakt oder Lead). */
  app.get("/contacts/:id", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const contact = await db.prepare(`SELECT id, photovate_id, status, crm_newsletter_flag FROM contacts WHERE id = ?`).bind(id).first<{
      id: string;
      photovate_id: string | null;
      status: string;
      crm_newsletter_flag: number;
    }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const lead = await db
      .prepare(`SELECT crm_lead_id FROM leads WHERE contact_id = ? AND crm_lead_id IS NOT NULL ORDER BY received_at DESC LIMIT 1`)
      .bind(id)
      .first<{ crm_lead_id: string }>();
    const writes = await db
      .prepare(`SELECT id, kind, status, last_error, result, created_by, created_at, done_at FROM crm_writes WHERE contact_id = ? ORDER BY created_at DESC LIMIT 20`)
      .bind(id)
      .all();
    return c.json({
      configured: configured(c.env),
      target: contact.photovate_id ? "contact" : lead ? "lead" : null,
      flag: { current: contact.crm_newsletter_flag === 1, target: contact.photovate_id ? flagTarget(contact.status) : null },
      writes: writes.results,
    });
  });

  const needConfirm = async (c: { req: { json: () => Promise<unknown> } }) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return { body, ok: body.confirm === true };
  };

  const runNow = async (env: Env, id: string): Promise<CrmWriteRow | null> => {
    await retryCrmWrite(env.DB, id); // vorhandener, fehlgeschlagener Vorgang → neu
    return processCrmWrite(env, writer(env), id);
  };

  /** Anfrage sofort als Photovate-Lead übertragen. */
  app.post("/leads/:id", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 503);
    const { ok } = await needConfirm(c);
    if (!ok) return c.json({ error: "confirm_required" }, 400);
    const lead = await c.env.DB.prepare(`SELECT id, contact_id, is_test FROM leads WHERE id = ?`).bind(c.req.param("id")).first<{ id: string; contact_id: string | null; is_test: number }>();
    if (!lead) return c.json({ error: "not_found" }, 404);
    if (lead.is_test) return c.json({ error: "test_lead" }, 400);
    if (!lead.contact_id) return c.json({ error: "no_contact" }, 400);
    const { id } = await enqueueCrmWrite(c.env.DB, { kind: "lead", contactId: lead.contact_id, leadId: lead.id, dedupeKey: `lead:${lead.id}`, createdBy: c.get("user").email });
    return c.json({ write: await runNow(c.env, id) });
  });

  /** Newsletter-Haken eines Kontakts sofort angleichen. */
  app.post("/contacts/:id/newsletter", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 503);
    const { ok } = await needConfirm(c);
    if (!ok) return c.json({ error: "confirm_required" }, 400);
    const contact = await c.env.DB.prepare(`SELECT id, photovate_id, status FROM contacts WHERE id = ?`).bind(c.req.param("id")).first<{ id: string; photovate_id: string | null; status: string }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    if (!contact.photovate_id) return c.json({ error: "not_in_crm" }, 400);
    if (flagTarget(contact.status) === null) return c.json({ error: "no_target" }, 400);
    const iso = new Date().toISOString();
    await c.env.DB.prepare(`UPDATE contacts SET crm_flag_attempt_at = ? WHERE id = ?`).bind(iso, contact.id).run();
    const { id } = await enqueueCrmWrite(c.env.DB, { kind: "newsletter_flag", contactId: contact.id, dedupeKey: `flag:${contact.id}:${iso}`, createdBy: c.get("user").email });
    return c.json({ write: await runNow(c.env, id) });
  });

  app.post("/contacts/:id/note", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 503);
    const { body, ok } = await needConfirm(c);
    if (!ok) return c.json({ error: "confirm_required" }, 400);
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 6000) : "";
    if (!text) return c.json({ error: "text_required" }, 400);
    const contact = await c.env.DB.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(c.req.param("id")).first<{ id: string }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const by = c.get("user").email;
    const { id } = await enqueueCrmWrite(c.env.DB, { kind: "note", contactId: contact.id, payload: { text: `${text}\n\n– ${by} (Marketing Cockpit)` }, createdBy: by });
    return c.json({ write: await runNow(c.env, id) });
  });

  app.post("/contacts/:id/task", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 503);
    const { body, ok } = await needConfirm(c);
    if (!ok) return c.json({ error: "confirm_required" }, 400);
    const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (!title) return c.json({ error: "title_required" }, 400);
    const contact = await c.env.DB.prepare(`SELECT id, first_name, last_name, company, email, phone FROM contacts WHERE id = ?`).bind(c.req.param("id")).first<{
      id: string;
      first_name: string | null;
      last_name: string | null;
      company: string | null;
      email: string | null;
      phone: string | null;
    }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const priority = typeof body.priority === "string" && body.priority in CRM_TASK_PRIORITY_LABEL ? body.priority : "medium";
    const dueDays = Number.isFinite(Number(body.dueDays)) ? Number(body.dueDays) : 1;
    const by = c.get("user").email;
    // Aufgaben in Photovate hängen nicht am Kontakt → Kontaktangaben in die Beschreibung.
    const who = [
      [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.company,
      contact.company && (contact.first_name || contact.last_name) ? contact.company : null,
      contact.email,
      contact.phone,
    ].filter(Boolean);
    const description = [typeof body.description === "string" ? body.description.trim().slice(0, 4000) : "", who.length ? `Kontakt: ${who.join(" · ")}` : "", `– ${by} (Marketing Cockpit)`]
      .filter(Boolean)
      .join("\n\n");
    const assignedTo = typeof body.assignedTo === "string" && /^[0-9a-f-]{36}$/i.test(body.assignedTo) ? body.assignedTo : null;
    const { id } = await enqueueCrmWrite(c.env.DB, {
      kind: "task",
      contactId: contact.id,
      payload: { title, description, dueDate: dueDateAfterBusinessDays(dueDays), priority, assignedTo, dealId: null },
      createdBy: by,
    });
    return c.json({ write: await runNow(c.env, id) });
  });

  app.post("/writes/:id/retry", async (c) => {
    const id = c.req.param("id");
    if (!(await retryCrmWrite(c.env.DB, id))) return c.json({ error: "not_retryable" }, 400);
    if (!configured(c.env)) return c.json({ ok: true });
    return c.json({ write: await processCrmWrite(c.env, writer(c.env), id) });
  });

  app.post("/writes/:id/cancel", async (c) => {
    if (!(await cancelCrmWrite(c.env.DB, c.req.param("id")))) return c.json({ error: "not_cancellable" }, 400);
    return c.json({ ok: true });
  });

  return app;
}
