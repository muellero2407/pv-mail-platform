import { Hono } from "hono";
import { isValidEmail, normalizeEmail } from "@pv/shared";
import { loadBrand } from "../brand/settings.js";
import { newId } from "../lib/ids.js";
import { personalize } from "../lib/personalize.js";
import { countRecipients, SegmentTooComplexError } from "../segments/query.js";
import { parseDefinition } from "./segments.js";
import { createMailProvider } from "../mail/factory.js";
import { SendService, UNSUBSCRIBE_PLACEHOLDER } from "../mail/send-service.js";
import type { AppDeps, AppEnv } from "../types.js";

/** Größenlimits (D1-Zeilen höchstens 2 MB). */
const MAX_HTML = 400_000;
const MAX_DESIGN = 200_000;
const MAX_TEXT = 100_000;
const MAX_TEST_RECIPIENTS = 5;

interface CampaignRow {
  id: string;
  name: string;
  subject: string | null;
  status: string;
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  template_id: string | null;
  segment_id: string | null;
}

interface TemplateRow {
  id: string;
  design_json: string | null;
  mjml: string | null;
  html: string | null;
  text: string | null;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);

export function campaignRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  const load = async (db: D1Database, id: string) => {
    const campaign = await db
      .prepare(
        `SELECT id, name, subject, status, scheduled_at, started_at, finished_at, created_at, updated_at, template_id, segment_id
         FROM campaigns WHERE id = ? AND channel = 'email'`,
      )
      .bind(id)
      .first<CampaignRow>();
    if (!campaign) return null;
    const template = campaign.template_id
      ? await db.prepare(`SELECT id, design_json, mjml, html, text FROM templates WHERE id = ?`).bind(campaign.template_id).first<TemplateRow>()
      : null;
    return { campaign, template };
  };

  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT c.id, c.name, c.subject, c.status, c.scheduled_at, c.started_at, c.finished_at, c.created_at, c.updated_at,
              c.segment_id, (SELECT s.name FROM segments s WHERE s.id = c.segment_id) AS segment_name,
              (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign') AS messages
       FROM campaigns c WHERE c.channel = 'email' ORDER BY c.updated_at DESC LIMIT 200`,
    ).all();
    return c.json({ items: rows.results });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
    const name = str(body.name, 200)?.trim() || "Neuer Newsletter";
    const now = new Date().toISOString();
    const templateId = newId();
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO templates (id, channel, name, created_at, updated_at) VALUES (?, 'email', ?, ?, ?)`).bind(templateId, name, now, now),
      c.env.DB.prepare(
        `INSERT INTO campaigns (id, channel, name, template_id, status, created_at, updated_at) VALUES (?, 'email', ?, ?, 'draft', ?, ?)`,
      ).bind(id, name, templateId, now, now),
    ]);
    return c.json({ id }, 201);
  });

  app.get("/:id", async (c) => {
    const found = await load(c.env.DB, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    let design: unknown = null;
    try {
      design = found.template?.design_json ? JSON.parse(found.template.design_json) : null;
    } catch {
      design = null;
    }
    return c.json({
      campaign: found.campaign,
      design,
      html: found.template?.html ?? null,
      brand: await loadBrand(c.env.DB, c.env.PUBLIC_BASE_URL),
      builtinLogoUrl: base ? `${base}/f/logo.png` : null,
      companyName: c.env.MAIL_FROM_NAME ?? "",
      imagesConfigured: !!c.env.IMAGES,
    });
  });

  app.put("/:id", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    if (found.campaign.status !== "draft") return c.json({ error: "not_editable" }, 409);
    const body = await c.req
      .json<{ name?: unknown; subject?: unknown; segment_id?: unknown; design?: unknown; mjml?: unknown; html?: unknown; text?: unknown }>()
      .catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);

    const name = str(body.name, 200)?.trim() || found.campaign.name;
    const subject = str(body.subject, 300)?.trim() ?? found.campaign.subject;
    const design = body.design === undefined ? found.template?.design_json ?? null : JSON.stringify(body.design);
    const html = str(body.html, MAX_HTML + 1);
    const text = str(body.text, MAX_TEXT + 1);
    const mjml = str(body.mjml, MAX_HTML + 1);
    if ((design?.length ?? 0) > MAX_DESIGN || (html?.length ?? 0) > MAX_HTML || (text?.length ?? 0) > MAX_TEXT || (mjml?.length ?? 0) > MAX_HTML) {
      return c.json({ error: "too_large" }, 413);
    }
    // Jeder Newsletter braucht den Abmeldelink (Pflicht-Fußzeile des Editors).
    if ((html !== null && !html.includes(UNSUBSCRIBE_PLACEHOLDER)) || (text !== null && !text.includes(UNSUBSCRIBE_PLACEHOLDER))) {
      return c.json({ error: "unsubscribe_link_missing" }, 400);
    }

    // Empfänger: undefined = unverändert, null = alle Abonnenten, sonst eine vorhandene Zielgruppe.
    let segmentId = found.campaign.segment_id;
    if (body.segment_id === null) segmentId = null;
    else if (typeof body.segment_id === "string") {
      const seg = await db.prepare(`SELECT id FROM segments WHERE id = ?`).bind(body.segment_id).first<{ id: string }>();
      if (!seg) return c.json({ error: "segment_not_found" }, 400);
      segmentId = seg.id;
    }

    const now = new Date().toISOString();
    const stmts = [
      db
        .prepare(`UPDATE campaigns SET name = ?, subject = ?, segment_id = ?, updated_at = ? WHERE id = ?`)
        .bind(name, subject, segmentId, now, found.campaign.id),
    ];
    if (found.template) {
      stmts.push(
        db
          .prepare(
            `UPDATE templates SET name = ?, subject = ?, design_json = ?, mjml = coalesce(?, mjml), html = coalesce(?, html), text = coalesce(?, text), updated_at = ?
             WHERE id = ?`,
          )
          .bind(name, subject, design, mjml, html, text, now, found.template.id),
      );
    }
    await db.batch(stmts);
    return c.json({ ok: true, updated_at: now });
  });

  /** Anzahl der Empfänger (Zielgruppe zum jetzigen Zeitpunkt; beim Versand wird neu ermittelt). */
  app.get("/:id/recipients", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const seg = found.campaign.segment_id
      ? await db.prepare(`SELECT id, name, definition FROM segments WHERE id = ?`).bind(found.campaign.segment_id).first<{ id: string; name: string; definition: string }>()
      : null;
    try {
      const count = await countRecipients(db, seg ? parseDefinition(seg.definition) : null);
      return c.json({ segment: seg ? { id: seg.id, name: seg.name } : null, count });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
  });

  app.post("/:id/duplicate", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const now = new Date().toISOString();
    const templateId = newId();
    const id = newId();
    const name = `${found.campaign.name} (Kopie)`.slice(0, 200);
    await db.batch([
      db
        .prepare(
          `INSERT INTO templates (id, channel, name, subject, design_json, mjml, html, text, created_at, updated_at)
           VALUES (?, 'email', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(templateId, name, found.campaign.subject, found.template?.design_json ?? null, found.template?.mjml ?? null, found.template?.html ?? null, found.template?.text ?? null, now, now),
      db
        .prepare(`INSERT INTO campaigns (id, channel, name, template_id, subject, segment_id, status, created_at, updated_at) VALUES (?, 'email', ?, ?, ?, ?, 'draft', ?, ?)`)
        .bind(id, name, templateId, found.campaign.subject, found.campaign.segment_id, now, now),
    ]);
    return c.json({ id }, 201);
  });

  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    if (found.campaign.status !== "draft") return c.json({ error: "not_deletable" }, 409);
    const sent = await db.prepare(`SELECT 1 AS x FROM messages WHERE campaign_id = ? AND kind = 'campaign' LIMIT 1`).bind(found.campaign.id).first();
    if (sent) return c.json({ error: "not_deletable" }, 409);
    // Testmails behalten ihr Protokoll, verlieren nur den Bezug (ON DELETE SET NULL).
    const stmts = [db.prepare(`DELETE FROM campaigns WHERE id = ?`).bind(found.campaign.id)];
    if (found.template) stmts.push(db.prepare(`DELETE FROM templates WHERE id = ?`).bind(found.template.id));
    await db.batch(stmts);
    return c.json({ ok: true });
  });

  /** Testversand an bis zu 5 Adressen (Standard: eigene Adresse). Personalisierung mit den Kontaktdaten der Adresse, falls bekannt. */
  app.post("/:id/test", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const html = found.template?.html;
    const text = found.template?.text;
    if (!html || !text) return c.json({ error: "not_saved" }, 400);
    if (!found.campaign.subject?.trim()) return c.json({ error: "subject_missing" }, 400);

    const body = await c.req.json<{ to?: unknown }>().catch(() => ({}) as { to?: unknown });
    const list = Array.isArray(body.to) ? body.to : typeof body.to === "string" ? body.to.split(/[,;\s]+/) : [];
    const recipients = [...new Set(list.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()))];
    if (!recipients.length) recipients.push(c.get("user").email);
    if (recipients.length > MAX_TEST_RECIPIENTS) return c.json({ error: "too_many_recipients" }, 400);
    if (recipients.some((r) => !isValidEmail(r))) return c.json({ error: "invalid_email" }, 400);

    const service = new SendService(c.env, (deps.mailProvider ?? createMailProvider)(c.env));
    const results = [];
    for (const to of recipients) {
      const address = normalizeEmail(to);
      const contact = await db
        .prepare(`SELECT id, first_name, last_name FROM contacts WHERE email = ? ORDER BY (photovate_id IS NOT NULL) DESC LIMIT 1`)
        .bind(address)
        .first<{ id: string; first_name: string | null; last_name: string | null }>();
      const data = { firstName: contact?.first_name, lastName: contact?.last_name, email: address };
      const outcome = await service.sendEmail({
        to: address,
        kind: "test",
        contactId: contact?.id ?? null,
        campaignId: found.campaign.id,
        subject: `[Test] ${personalize(found.campaign.subject, data, "text")}`.slice(0, 300),
        html: personalize(html, data, "html"),
        text: personalize(text, data, "text"),
      });
      results.push({ to: address, status: outcome.status, ...(outcome.status === "failed" ? { error: outcome.error } : {}) });
    }
    return c.json({ results });
  });

  return app;
}
