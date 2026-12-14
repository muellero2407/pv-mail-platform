import { Hono } from "hono";
import { DEFAULT_CUSTOMER_EVIDENCE, EXISTING_CUSTOMER_BASIS, normalizeEvidence, OBJECTION_NOTICE, type ExistingCustomerSettings } from "@pv/shared";
import type { AppEnv } from "../types.js";
import { insertEventStmt } from "../lib/events.js";

/**
 * Bestandskunden (§ 7 Abs. 3 UWG) – /api/admin/existing-customers
 *   GET            Einstellungen + Zählungen
 *   POST /mark     { evidence, confirm: true } – alle passenden Photovate-Kunden kennzeichnen
 *   POST /unmark   { confirm: true } – Kennzeichnung bei allen entfernen
 * Kennzeichnung ist KEINE Einwilligung: Status bleibt none/pending, es entsteht kein Consent.
 */
const SETTINGS_KEY = "existing_customers";

/** Photovate-Kunden mit E-Mail, ohne Abmeldung/Bounce/Beschwerde, nicht auf der Sperrliste, in Photovate vorhanden. */
const ELIGIBLE = `json_extract(c.attributes, '$.crm.contactType') = 'customer'
  AND c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL
  AND c.email IS NOT NULL AND c.email <> ''
  AND c.status IN ('none', 'pending')
  AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`;

async function loadSettings(db: D1Database): Promise<ExistingCustomerSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  try {
    const v = row ? (JSON.parse(row.value) as Partial<ExistingCustomerSettings>) : {};
    return {
      evidence: normalizeEvidence(v.evidence) ?? DEFAULT_CUSTOMER_EVIDENCE,
      markedAt: typeof v.markedAt === "string" ? v.markedAt : null,
      markedBy: typeof v.markedBy === "string" ? v.markedBy : null,
    };
  } catch {
    return { evidence: DEFAULT_CUSTOMER_EVIDENCE, markedAt: null, markedBy: null };
  }
}

async function counts(db: D1Database) {
  const n = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  const [marked, markedActive, toMark, subscribedCustomers] = await Promise.all([
    n(`SELECT COUNT(*) AS n FROM contacts c WHERE c.marketing_basis = '${EXISTING_CUSTOMER_BASIS}'`),
    n(`SELECT COUNT(*) AS n FROM contacts c WHERE c.marketing_basis = '${EXISTING_CUSTOMER_BASIS}' AND ${ELIGIBLE}`),
    n(`SELECT COUNT(*) AS n FROM contacts c WHERE c.marketing_basis IS NULL AND ${ELIGIBLE}`),
    n(`SELECT COUNT(*) AS n FROM contacts c WHERE json_extract(c.attributes, '$.crm.contactType') = 'customer' AND c.status = 'subscribed'`),
  ]);
  return { marked, markedActive, toMark, subscribedCustomers };
}

export function existingCustomerRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    return c.json({ settings: await loadSettings(db), counts: await counts(db), notice: OBJECTION_NOTICE });
  });

  app.post("/mark", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json<{ evidence?: unknown; confirm?: unknown }>().catch(() => null);
    if (!body || body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const evidence = normalizeEvidence(body.evidence);
    if (!evidence) return c.json({ error: "evidence_required" }, 400);
    const by = c.get("user").email;
    const now = new Date().toISOString();
    const r = await db
      .prepare(
        `UPDATE contacts SET marketing_basis = ?, marketing_basis_at = ?, marketing_basis_by = ?
         WHERE id IN (SELECT c.id FROM contacts c WHERE c.marketing_basis IS NULL AND ${ELIGIBLE})`,
      )
      .bind(EXISTING_CUSTOMER_BASIS, now, by)
      .run();
    const marked = r.meta.changes ?? 0;
    const settings: ExistingCustomerSettings = { evidence, markedAt: now, markedBy: by };
    await db.batch([
      db
        .prepare(
          `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(SETTINGS_KEY, JSON.stringify(settings), now, by),
      insertEventStmt(db, { type: "contacts.existing_customers_marked", data: { count: marked, evidence, by } }),
    ]);
    return c.json({ ok: true, marked, settings, counts: await counts(db) });
  });

  app.post("/unmark", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json<{ confirm?: unknown }>().catch(() => null);
    if (!body || body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const r = await db
      .prepare(`UPDATE contacts SET marketing_basis = NULL, marketing_basis_at = NULL, marketing_basis_by = NULL WHERE marketing_basis IS NOT NULL`)
      .run();
    const removed = r.meta.changes ?? 0;
    await insertEventStmt(db, { type: "contacts.existing_customers_unmarked", data: { count: removed, by: c.get("user").email } }).run();
    return c.json({ ok: true, removed, counts: await counts(db) });
  });

  return app;
}
