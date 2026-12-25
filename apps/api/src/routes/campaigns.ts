import { Hono } from "hono";
import { AB_LIMITS, AUDIENCE_ID, isValidEmail, normalizeAbConfig, MAX_AUDIENCE_BLOCKS, normalizeEmail, normalizeSegment, PLACEHOLDER_KEYS, placeholderValue } from "@pv/shared";
import { loadBrandTemplates } from "../brand/settings.js";
import { newId } from "../lib/ids.js";
import { loadPersonalData, PERSONAL_COLUMNS, PERSONAL_JOIN, personalize, type PersonalData } from "../lib/personalize.js";
import { conditionWhere, countRecipients, loadSegmentContext, recipientsWhere, SegmentTooComplexError, type NewsletterPreferenceOptions } from "../segments/query.js";
import { loadTopics } from "../preferences/store.js";
import { loadCustomFields, placeholderValues } from "../custom-fields/store.js";
import { audiencesOf, forRecipient, visibleFor } from "../campaigns/audience.js";
import { parseDefinition } from "./segments.js";
import {
  ADDRESS_PLACEHOLDER,
  campaignProgress,
  cancelCampaign,
  MAX_SCHEDULE_DAYS,
  resumeCampaign,
  startCampaign,
  abResults,
  decideAbTest,
  parseAbConfig,
  parseAbState,
} from "../campaigns/sending.js";
import { createMailProvider } from "../mail/factory.js";
import { SendService, UNSUBSCRIBE_PLACEHOLDER } from "../mail/send-service.js";
import type { AppDeps, AppEnv } from "../types.js";
import { campaignStats } from "../tracking/stats.js";
import { loadInsights, loadSendTime } from "../tracking/insights.js";
import { markDealContactsStale } from "../enrichment/engine.js";
import { cleanAttribution, loadAttributionSettings, saveAttributionSettings } from "../tracking/attribution.js";
import { loadInterests } from "../tracking/interests.js";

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
  brand_id: string | null;
  project_types: string;
  recipients_total: number | null;
  scheduled_by: string | null;
  send_error: string | null;
  automation_id: string | null;
  ab_config: string | null;
  ab_state: string | null;
  include_customers: number;
  topic_id: string | null;
}

interface TemplateRow {
  id: string;
  html_b: string | null;
  design_json: string | null;
  mjml: string | null;
  html: string | null;
  text: string | null;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);

export const MAX_PROJECT_TYPES = 30;

/** Gespeicherte Projektart-Kennzeichnung (JSON-Text) → Liste von IDs; Unlesbares wird leer. */
export function parseProjectTypes(raw: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Photovate-Projektarten (aus dem Abgleich), alphabetisch. */
const projectTypeOptions = async (db: D1Database) =>
  (
    await db
      .prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'project_type' ORDER BY name COLLATE NOCASE`)
      .all<{ id: string; name: string }>()
  ).results;

/** Newsletter beachten die Einstellungen der Empfänger, Automations-Mails nicht. */
const preferenceOptions = (c: { id: string; automation_id: string | null; topic_id: string | null }): NewsletterPreferenceOptions | undefined =>
  c.automation_id ? undefined : { campaignId: c.id, topicId: c.topic_id };

export function campaignRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  const load = async (db: D1Database, id: string) => {
    const campaign = await db
      .prepare(
        `SELECT id, name, subject, status, scheduled_at, started_at, finished_at, created_at, updated_at, template_id, segment_id, brand_id, project_types,
                recipients_total, scheduled_by, send_error, automation_id, ab_config, ab_state, include_customers, topic_id
         FROM campaigns WHERE id = ? AND channel = 'email'`,
      )
      .bind(id)
      .first<CampaignRow>();
    if (!campaign) return null;
    const template = campaign.template_id
      ? await db.prepare(`SELECT id, design_json, mjml, html, text, html_b FROM templates WHERE id = ?`).bind(campaign.template_id).first<TemplateRow>()
      : null;
    return { campaign, template };
  };

  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT c.id, c.name, c.subject, c.status, c.scheduled_at, c.started_at, c.finished_at, c.created_at, c.updated_at,
              c.segment_id, (SELECT s.name FROM segments s WHERE s.id = c.segment_id) AS segment_name, c.brand_id, c.project_types, c.topic_id,
              (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign') AS messages,
              (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.status IN ('sent','delivered','complained')) AS reached,
              (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.opened_at IS NOT NULL) AS opened,
              (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.clicked_at IS NOT NULL) AS clicked
       FROM campaigns c WHERE c.channel = 'email' AND c.automation_id IS NULL ORDER BY c.updated_at DESC LIMIT 500`,
    ).all<Record<string, unknown> & { project_types: string }>();
    return c.json({
      items: rows.results.map((r) => ({ ...r, project_types: parseProjectTypes(r.project_types) })),
      projectTypes: await projectTypeOptions(c.env.DB),
      topics: await loadTopics(c.env.DB),
    });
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

  /** Auswertung über alle Newsletter (Vergleich, beste Versandzeit, Themen). */
  app.get("/insights", async (c) => c.json(await loadInsights(c.env.DB)));
  app.get("/send-time", async (c) => c.json(await loadSendTime(c.env.DB)));

  /** Einstellungen der Wirkungs-Zuordnung (welche Projektstatus gelten als Auftrag, Zeitfenster). */
  app.get("/attribution", async (c) => {
    const statuses = await c.env.DB.prepare(
      `SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'deal_status' ORDER BY name`,
    ).all<{ id: string; name: string }>();
    return c.json({ settings: await loadAttributionSettings(c.env.DB), statuses: statuses.results });
  });
  app.put("/attribution", async (c) => {
    const body = await c.req.json<unknown>().catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);
    const s = cleanAttribution(body);
    await saveAttributionSettings(c.env.DB, s, c.get("user").email, new Date().toISOString());
    // Auftragsstatus bestimmt die Phase „Kunde“ → Kontakte mit Projekt neu einstufen.
    await markDealContactsStale(c.env.DB).run();
    return c.json({ settings: s });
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
      campaign: {
        ...found.campaign,
        project_types: parseProjectTypes(found.campaign.project_types),
        ab_config: parseAbConfig(found.campaign.ab_config),
        ab_state: parseAbState(found.campaign.ab_state),
      },
      projectTypes: await projectTypeOptions(c.env.DB),
      progress: found.campaign.status === "draft" ? null : await campaignProgress(c.env.DB, found.campaign.id),
      queueConfigured: !!c.env.SEND_QUEUE,
      automation: found.campaign.automation_id
        ? await c.env.DB.prepare(`SELECT id, name, status FROM automations WHERE id = ?`).bind(found.campaign.automation_id).first()
        : null,
      interests: await loadInterests(c.env.DB),
      topics: await loadTopics(c.env.DB),
      design,
      html: found.template?.html ?? null,
      ...(await (async () => {
        const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
        const chosen = t.items.find((i) => i.id === found.campaign.brand_id) ?? t.items.find((i) => i.id === t.defaultId)!;
        return { brand: chosen.brand, brandTemplate: { id: chosen.id, name: chosen.name }, brandTemplates: t.items.map((i) => ({ id: i.id, name: i.name, isDefault: i.id === t.defaultId })) };
      })()),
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
      .json<{
        name?: unknown;
        subject?: unknown;
        segment_id?: unknown;
        brand_id?: unknown;
        design?: unknown;
        mjml?: unknown;
        html?: unknown;
        text?: unknown;
        ab?: unknown;
        html_b?: unknown;
      }>()
      .catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);

    const name = str(body.name, 200)?.trim() || found.campaign.name;
    const subject = str(body.subject, 300)?.trim() ?? found.campaign.subject;
    const design = body.design === undefined ? found.template?.design_json ?? null : JSON.stringify(body.design);
    const html = str(body.html, MAX_HTML + 1);
    const text = str(body.text, MAX_TEXT + 1);
    const mjml = str(body.mjml, MAX_HTML + 1);
    // A/B-Test: undefined = unverändert, null = aus. html_b = zweite Fassung mit Vorschautext B (null = wie A).
    const abConfig =
      body.ab === undefined ? found.campaign.ab_config : body.ab === null ? null : JSON.stringify(normalizeAbConfig(body.ab));
    const htmlB = body.html_b === undefined ? (found.template?.html_b ?? null) : str(body.html_b, MAX_HTML + 1);
    if ((htmlB?.length ?? 0) > MAX_HTML) return c.json({ error: "too_large" }, 413);
    if (htmlB !== null && !htmlB.includes(UNSUBSCRIBE_PLACEHOLDER)) return c.json({ error: "unsubscribe_link_missing" }, 400);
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

    // Markenvorlage: undefined = unverändert, null = Standard, sonst eine vorhandene Vorlage.
    let brandId = found.campaign.brand_id;
    if (body.brand_id === null) brandId = null;
    else if (typeof body.brand_id === "string") {
      const t = await loadBrandTemplates(db, c.env.PUBLIC_BASE_URL);
      if (!t.items.some((i) => i.id === body.brand_id)) return c.json({ error: "brand_not_found" }, 400);
      brandId = body.brand_id;
    }

    const now = new Date().toISOString();
    const stmts = [
      db
        .prepare(`UPDATE campaigns SET name = ?, subject = ?, segment_id = ?, brand_id = ?, ab_config = ?, updated_at = ? WHERE id = ?`)
        .bind(name, subject, segmentId, brandId, abConfig, now, found.campaign.id),
    ];
    if (found.template) {
      stmts.push(
        db
          .prepare(
            `UPDATE templates SET name = ?, subject = ?, design_json = ?, mjml = coalesce(?, mjml), html = coalesce(?, html), text = coalesce(?, text), html_b = ?,
               updated_at = ?
             WHERE id = ?`,
          )
          .bind(name, subject, design, mjml, html, text, htmlB, now, found.template.id),
      );
    }
    await db.batch(stmts);
    return c.json({ ok: true, updated_at: now });
  });

  /**
   * Kennzeichnung mit Photovate-Projektarten. Reine Einordnung, deshalb in jedem Status änderbar
   * (auch bei versendeten Newslettern). Body: { ids: string[] } – nur bekannte Projektarten.
   */
  app.put("/:id/project-types", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
    if (!body || !Array.isArray(body.ids) || !body.ids.every((x) => typeof x === "string")) return c.json({ error: "invalid_project_types" }, 400);
    const ids = [...new Set(body.ids as string[])];
    if (ids.length > MAX_PROJECT_TYPES) return c.json({ error: "too_many_project_types" }, 400);
    const known = new Set((await projectTypeOptions(db)).map((o) => o.id));
    if (ids.some((x) => !known.has(x))) return c.json({ error: "project_type_not_found" }, 400);
    ids.sort();
    await db.prepare(`UPDATE campaigns SET project_types = ? WHERE id = ?`).bind(JSON.stringify(ids), found.campaign.id).run();
    return c.json({ ok: true, project_types: ids });
  });

  /**
   * Newsletter auch an gekennzeichnete Bestandskunden (§ 7 Abs. 3 UWG). Nur bei Entwürfen, nicht bei Automations-Mails.
   * Body: { enabled: boolean }
   */
  app.put("/:id/include-customers", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    if (found.campaign.automation_id) return c.json({ error: "automation_mail" }, 409);
    if (found.campaign.status !== "draft") return c.json({ error: "not_editable" }, 409);
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
    if (!body || typeof body.enabled !== "boolean") return c.json({ error: "invalid_body" }, 400);
    await db
      .prepare(`UPDATE campaigns SET include_customers = ?, updated_at = ? WHERE id = ?`)
      .bind(body.enabled ? 1 : 0, new Date().toISOString(), found.campaign.id)
      .run();
    return c.json({ ok: true, includeCustomers: body.enabled });
  });

  /**
   * Thema des Newsletters (Themenwahl der Empfänger): Wer das Thema abgewählt hat, bekommt ihn nicht.
   * Nur bei Entwürfen, nicht bei Automations-Mails. Body: { topicId: string | null }
   */
  app.put("/:id/topic", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    if (found.campaign.automation_id) return c.json({ error: "automation_mail" }, 409);
    if (found.campaign.status !== "draft") return c.json({ error: "not_editable" }, 409);
    const body = await c.req.json<{ topicId?: unknown }>().catch(() => null);
    if (!body || (body.topicId !== null && typeof body.topicId !== "string")) return c.json({ error: "invalid_body" }, 400);
    if (typeof body.topicId === "string" && !(await loadTopics(db)).some((t) => t.id === body.topicId)) return c.json({ error: "topic_not_found" }, 400);
    await db.prepare(`UPDATE campaigns SET topic_id = ?, updated_at = ? WHERE id = ?`).bind(body.topicId, new Date().toISOString(), found.campaign.id).run();
    return c.json({ ok: true, topicId: body.topicId });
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
      const def = seg ? parseDefinition(seg.definition) : null;
      const customers = found.campaign.include_customers === 1;
      const newsletter = preferenceOptions(found.campaign);
      const subscribers = await countRecipients(db, def, { newsletter });
      const count = customers ? await countRecipients(db, def, { customers: true, newsletter }) : subscribers;
      // Wie viele wegen ihrer Einstellungen (Thema abgewählt, seltener, Pause) diesmal nicht dabei sind.
      const excludedByPreferences = newsletter ? (await countRecipients(db, def, { customers })) - count : 0;
      return c.json({ segment: seg ? { id: seg.id, name: seg.name } : null, count, subscribers, includeCustomers: customers, customers: count - subscribers, excludedByPreferences, topicId: found.campaign.topic_id, topics: newsletter ? await loadTopics(db) : [] });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
  });

  /**
   * Personenkreis für die Vorschau: Newsletter = aktuelle Zielgruppe, Automations-Mail = alle Kontakte mit E-Mail
   * (wer sie bekommt, entscheidet erst der Auslöser).
   */
  const previewScope = async (db: D1Database, campaign: CampaignRow) => {
    if (campaign.automation_id) return { sql: `c.email IS NOT NULL AND c.email <> ''`, params: [] as unknown[], scope: "contacts" as const };
    const seg = campaign.segment_id ? await db.prepare(`SELECT definition FROM segments WHERE id = ?`).bind(campaign.segment_id).first<{ definition: string }>() : null;
    return {
      ...(await recipientsWhere(db, seg ? parseDefinition(seg.definition) : null, { customers: campaign.include_customers === 1, newsletter: preferenceOptions(campaign) })),
      scope: "recipients" as const,
    };
  };

  /** Echte Kontakte für die Vorschau: Suche (Name, E-Mail, Firma) oder `random=1`; je höchstens 10. */
  app.get("/:id/preview-people", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    try {
      const w = await previewScope(db, found.campaign);
      const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 100);
      const random = c.req.query("random") === "1";
      const filter = q ? ` AND instr(lower(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'') || ' ' || c.email || ' ' || coalesce(c.company,'')), ?) > 0` : "";
      const order = random ? "random()" : "c.last_name COLLATE NOCASE, c.first_name COLLATE NOCASE, c.email";
      const rows = await db
        .prepare(`SELECT c.id, c.email, ${PERSONAL_COLUMNS} FROM contacts c ${PERSONAL_JOIN} WHERE ${w.sql}${filter} ORDER BY ${order} LIMIT ?`)
        .bind(...w.params, ...(q ? [q] : []), random ? 1 : 10)
        .all<PersonalData & { id: string }>();
      const own = await placeholderValues(db, rows.results.map((r) => r.id));
      return c.json({
        scope: w.scope,
        items: rows.results.map(({ id, ...data }) => ({
          id,
          name: [data.first_name, data.last_name].filter(Boolean).join(" ") || data.company || data.email,
          data: { ...data, custom: own.get(id) ?? {} },
        })),
      });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
  });

  /**
   * Bausteine „nur für bestimmte Empfänger“: wie viele Empfänger sehen jeden Baustein, und (mit contactId) sieht ihn dieser Kontakt?
   * Die Bedingungen kommen aus dem Editor (auch ungespeichert) und werden wie Zielgruppen geprüft.
   */
  app.post("/:id/audience-check", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ audiences?: unknown; contactId?: unknown }>().catch(() => ({}) as { audiences?: unknown; contactId?: unknown });
    const raw = body.audiences && typeof body.audiences === "object" ? Object.entries(body.audiences as Record<string, unknown>) : [];
    const defs = raw
      .filter(([id]) => AUDIENCE_ID.test(id))
      .map(([id, d]) => [id, normalizeSegment(d)] as const)
      .filter(([, d]) => d.rules.length > 0)
      .slice(0, MAX_AUDIENCE_BLOCKS);
    try {
      const scope = await previewScope(db, found.campaign);
      const total = (await db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${scope.sql}`).bind(...scope.params).first<{ n: number }>())?.n ?? 0;
      const counts: Record<string, number> = {};
      const visible: Record<string, boolean> = {};
      const contactId = typeof body.contactId === "string" ? body.contactId : null;
      for (const [id, def] of defs) {
        const w = conditionWhere(def, await loadSegmentContext(db, def));
        counts[id] =
          (await db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${scope.sql} AND (${w.sql})`).bind(...scope.params, ...w.params).first<{ n: number }>())?.n ?? 0;
        if (contactId)
          visible[id] = !!(await db.prepare(`SELECT 1 AS x FROM contacts c WHERE c.id = ? AND (${w.sql})`).bind(contactId, ...w.params).first());
      }
      return c.json({ scope: scope.scope, total, counts, ...(contactId ? { visible } : {}) });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
  });

  /** Wie viele Empfänger haben für die genannten Platzhalter keinen Wert (→ Ersatztext)? Höchstens 10.000 Empfänger. */
  app.get("/:id/placeholder-coverage", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const known = new Set(PLACEHOLDER_KEYS);
    const ownFields = new Map([...(await loadCustomFields(db)).values()].filter((f) => f.type !== "calc").map((f) => [f.key, f.id]));
    const requested = [...new Set((c.req.query("keys") ?? "").toLowerCase().split(",").map((k) => k.trim()))];
    const keys = requested.filter((k) => known.has(k)).slice(0, 30);
    const ownKeys = requested.filter((k) => !known.has(k) && ownFields.has(k)).slice(0, 10);
    try {
      const w = await previewScope(db, found.campaign);
      if (!keys.length && !ownKeys.length) return c.json({ scope: w.scope, total: 0, missing: {} });
      const rows = await db
        .prepare(`SELECT c.email, ${PERSONAL_COLUMNS} FROM contacts c ${PERSONAL_JOIN} WHERE ${w.sql} LIMIT 10000`)
        .bind(...w.params)
        .all<PersonalData>();
      const missing: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
      for (const r of rows.results) for (const k of keys) if (!placeholderValue(k, r)) missing[k]!++;
      // Eigene Felder: ohne gespeicherten Wert (gezählt in der Datenbank).
      for (const k of ownKeys) {
        const n = await db
          .prepare(
            `SELECT COUNT(*) AS n FROM (SELECT c.id FROM contacts c WHERE ${w.sql} LIMIT 10000) x
             WHERE NOT EXISTS (SELECT 1 FROM contact_field_values v WHERE v.contact_id = x.id AND v.field_id = ? AND v.value <> '')`,
          )
          .bind(...w.params, ownFields.get(k))
          .first<{ n: number }>();
        missing[k] = n?.n ?? 0;
      }
      return c.json({ scope: w.scope, total: rows.results.length, missing });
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
          `INSERT INTO templates (id, channel, name, subject, design_json, mjml, html, text, html_b, created_at, updated_at)
           VALUES (?, 'email', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          templateId,
          name,
          found.campaign.subject,
          found.template?.design_json ?? null,
          found.template?.mjml ?? null,
          found.template?.html ?? null,
          found.template?.text ?? null,
          found.template?.html_b ?? null,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO campaigns (id, channel, name, template_id, subject, segment_id, brand_id, project_types, ab_config, include_customers, topic_id, status, created_at, updated_at)
           VALUES (?, 'email', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
        )
        .bind(id, name, templateId, found.campaign.subject, found.campaign.segment_id, found.campaign.brand_id, found.campaign.project_types, found.campaign.ab_config, found.campaign.include_customers, found.campaign.topic_id, now, now),
    ]);
    return c.json({ id }, 201);
  });

  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    if (found.campaign.status !== "draft" || found.campaign.automation_id) return c.json({ error: "not_deletable" }, 409);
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
    const audiences = audiencesOf(found.template?.design_json);
    // A/B-Test: beide Fassungen schicken, damit beide Betreffzeilen im Posteingang geprüft werden können.
    const ab = parseAbConfig(found.campaign.ab_config);
    const variants = ab?.subjectB
      ? [
          { label: "[Test A] ", subject: found.campaign.subject, html },
          { label: "[Test B] ", subject: ab.subjectB, html: found.template?.html_b ?? html },
        ]
      : [{ label: "[Test] ", subject: found.campaign.subject, html }];
    const results = [];
    for (const to of recipients) {
      const address = normalizeEmail(to);
      const contact = await db
        .prepare(`SELECT id, first_name, last_name FROM contacts WHERE email = ? ORDER BY (photovate_id IS NOT NULL) DESC LIMIT 1`)
        .bind(address)
        .first<{ id: string; first_name: string | null; last_name: string | null }>();
      const data = await loadPersonalData(db, contact?.id, address);
      const seen = await visibleFor(db, audiences, contact?.id);
      for (const v of variants) {
        const outcome = await service.sendEmail({
          to: address,
          kind: "test",
          contactId: contact?.id ?? null,
          campaignId: found.campaign.id,
          subject: `${v.label}${personalize(v.subject, data, "text")}`.slice(0, 300),
          html: personalize(forRecipient(v.html, audiences, seen), data, "html"),
          text: personalize(forRecipient(text, audiences, seen), data, "text"),
          objectionNotice: found.campaign.include_customers === 1,
        });
        results.push({ to: address, status: outcome.status, ...(outcome.status === "failed" ? { error: outcome.error } : {}) });
      }
    }
    return c.json({ results });
  });

  // -------------------------------------------------------------------------
  // Versand (Phase 4c)
  // -------------------------------------------------------------------------

  /** Senden (sofort) oder planen. Body: { scheduledAt?: ISO-Zeitpunkt } – fehlt er oder liegt er in der Vergangenheit, wird sofort gestartet. */
  app.post("/:id/send", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const camp = found.campaign;
    if (camp.automation_id) return c.json({ error: "automation_mail" }, 409);
    if (camp.status !== "draft") return c.json({ error: "not_editable" }, 409);
    if (!c.env.SEND_QUEUE) return c.json({ error: "queue_not_configured" }, 503);
    if (!camp.subject?.trim()) return c.json({ error: "subject_missing" }, 400);
    const html = found.template?.html ?? "";
    const text = found.template?.text ?? "";
    if (!html || !text) return c.json({ error: "not_saved" }, 400);
    if (!html.includes(UNSUBSCRIBE_PLACEHOLDER) || !text.includes(UNSUBSCRIBE_PLACEHOLDER)) return c.json({ error: "unsubscribe_link_missing" }, 400);
    if (html.includes(ADDRESS_PLACEHOLDER) || text.includes(ADDRESS_PLACEHOLDER)) return c.json({ error: "address_missing" }, 400);

    const body = await c.req.json<{ scheduledAt?: unknown; ab?: unknown }>().catch(() => ({}) as { scheduledAt?: unknown; ab?: unknown });
    // A/B-Test: Testgruppe, Dauer und Kennzahl kommen aus dem Versand-Dialog, Betreff B aus dem Editor.
    const savedAb = parseAbConfig(camp.ab_config);
    const ab = savedAb && body.ab && typeof body.ab === "object" ? normalizeAbConfig({ ...(body.ab as object), subjectB: savedAb.subjectB, preheaderB: savedAb.preheaderB }) : savedAb;
    if (ab) {
      if (!ab.subjectB) return c.json({ error: "ab_subject_missing" }, 400);
      if (ab.subjectB.toLowerCase() === camp.subject.trim().toLowerCase()) return c.json({ error: "ab_same_subject" }, 400);
      const htmlB = found.template?.html_b;
      if (htmlB && (htmlB.includes(ADDRESS_PLACEHOLDER) || !htmlB.includes(UNSUBSCRIBE_PLACEHOLDER))) return c.json({ error: "address_missing" }, 400);
    }
    const now = new Date();
    let when = now;
    if (body.scheduledAt !== undefined && body.scheduledAt !== null) {
      const t = typeof body.scheduledAt === "string" ? new Date(body.scheduledAt) : null;
      if (!t || Number.isNaN(t.getTime())) return c.json({ error: "invalid_schedule" }, 400);
      if (t.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * 86_400_000) return c.json({ error: "schedule_too_far" }, 400);
      if (t.getTime() > now.getTime()) when = t;
    }

    const seg = camp.segment_id ? await db.prepare(`SELECT definition FROM segments WHERE id = ?`).bind(camp.segment_id).first<{ definition: string }>() : null;
    let count: number;
    try {
      count = await countRecipients(db, seg ? parseDefinition(seg.definition) : null, { customers: camp.include_customers === 1, newsletter: preferenceOptions(camp) });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
    if (count === 0) return c.json({ error: "no_recipients" }, 400);
    if (ab && count < AB_LIMITS.minRecipients) return c.json({ error: "ab_too_few", recipients: count, min: AB_LIMITS.minRecipients }, 400);

    const iso = new Date().toISOString();
    const r = await db
      .prepare(
        `UPDATE campaigns SET status = 'scheduled', scheduled_at = ?, scheduled_by = ?, send_error = NULL, ab_config = ?, ab_state = NULL, updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .bind(when.toISOString(), c.get("user").email, ab ? JSON.stringify(ab) : null, iso, camp.id)
      .run();
    if (!r.meta.changes) return c.json({ error: "not_editable" }, 409);

    if (when === now) {
      try {
        const started = await startCampaign(c.env, camp.id);
        return c.json({ status: "sending", recipients: started.recipients });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await db.prepare(`UPDATE campaigns SET send_error = ? WHERE id = ?`).bind(msg.slice(0, 300), camp.id).run();
        // Der Minuten-Takt versucht es erneut (geplant bzw. Wächter).
        return c.json({ status: "start_delayed", error: msg }, 202);
      }
    }
    return c.json({ status: "scheduled", scheduledAt: when.toISOString(), recipients: count });
  });

  /** Planung aufheben → wieder Entwurf. */
  app.post("/:id/unschedule", async (c) => {
    const r = await c.env.DB.prepare(
      `UPDATE campaigns SET status = 'draft', scheduled_at = NULL, scheduled_by = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'`,
    )
      .bind(new Date().toISOString(), c.req.param("id"))
      .run();
    if (!r.meta.changes) return c.json({ error: "not_scheduled" }, 409);
    return c.json({ ok: true });
  });

  app.post("/:id/pause", async (c) => {
    const r = await c.env.DB.prepare(`UPDATE campaigns SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'sending'`)
      .bind(new Date().toISOString(), c.req.param("id"))
      .run();
    if (!r.meta.changes) return c.json({ error: "not_sending" }, 409);
    return c.json({ ok: true });
  });

  app.post("/:id/resume", async (c) => {
    try {
      await resumeCampaign(c.env, c.req.param("id"));
      return c.json({ ok: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: msg }, msg === "queue_not_configured" ? 503 : 409);
    }
  });

  app.post("/:id/cancel", async (c) => {
    try {
      await cancelCampaign(c.env.DB, c.req.param("id"));
      return c.json({ ok: true });
    } catch {
      return c.json({ error: "not_cancellable" }, 409);
    }
  });

  app.get("/:id/stats", async (c) => {
    const found = await load(c.env.DB, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const ab = parseAbConfig(found.campaign.ab_config);
    const abState = parseAbState(found.campaign.ab_state);
    return c.json({
      stats: await campaignStats(c.env.DB, found.campaign.id),
      ab: ab && abState ? { config: ab, state: abState, subjectA: found.campaign.subject, live: await abResults(c.env.DB, found.campaign.id) } : null,
    });
  });

  /** A/B-Test vorzeitig von Hand entscheiden. Body: { winner: "a" | "b" }. */
  app.post("/:id/ab/decide", async (c) => {
    const body = await c.req.json<{ winner?: unknown }>().catch(() => ({}) as { winner?: unknown });
    if (body.winner !== "a" && body.winner !== "b") return c.json({ error: "invalid_winner" }, 400);
    try {
      const state = await decideAbTest(c.env, c.req.param("id"), new Date(), { winner: body.winner, by: c.get("user").email });
      return c.json({ ok: true, state });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: msg }, msg === "not_found" ? 404 : msg === "queue_not_configured" ? 503 : 409);
    }
  });

  /** Wer steckt hinter einer Kennzahl? filter = reached | opened | clicked | unsubscribed | bounced | link:<Nr>. Höchstens 2.000 Einträge. */
  app.get("/:id/people", async (c) => {
    const db = c.env.DB;
    const found = await load(db, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    const id = found.campaign.id;
    const filter = c.req.query("filter") ?? "reached";
    const HUMAN = "coalesce(json_extract(e.data, '$.auto'), 0) = 0";
    let where: string;
    const params: unknown[] = [id];
    if (filter === "reached") where = "m.status IN ('sent','delivered','complained')";
    else if (filter === "opened") where = "m.opened_at IS NOT NULL";
    else if (filter === "clicked") where = "m.clicked_at IS NOT NULL";
    else if (filter === "bounced") where = "m.status IN ('bounced','complained')";
    else if (filter === "unsubscribed") where = "EXISTS (SELECT 1 FROM events e WHERE e.campaign_id = m.campaign_id AND e.type = 'email.unsubscribed' AND (e.message_id = m.id OR (e.message_id IS NULL AND e.contact_id = m.contact_id)))";
    else if (/^link:\d{1,4}$/.test(filter)) {
      where = `EXISTS (SELECT 1 FROM events e WHERE e.message_id = m.id AND e.type = 'email.click' AND json_extract(e.data, '$.link') = ? AND ${HUMAN})`;
      params.push(Number(filter.slice(5)));
    } else return c.json({ error: "invalid_filter" }, 400);
    const LIMIT = 2000;
    const [rows, links] = await db.batch([
      db
        .prepare(
          `SELECT m.id AS message_id, m.contact_id, m.address AS email, m.status, m.sent_at, m.opened_at, m.clicked_at,
                  c.first_name, c.last_name, c.company, c.phone, c.postal_code, c.city, c.status AS contact_status
           FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id
           WHERE m.campaign_id = ? AND m.kind <> 'test' AND ${where}
           ORDER BY coalesce(m.clicked_at, m.opened_at, m.sent_at) DESC LIMIT ${LIMIT + 1}`,
        )
        .bind(...params),
      db
        .prepare(
          `SELECT e.message_id, json_extract(e.data, '$.link') AS link, COUNT(*) AS n FROM events e
           WHERE e.campaign_id = ? AND e.type = 'email.click' AND ${HUMAN} GROUP BY e.message_id, link`,
        )
        .bind(id),
    ]);
    const byMessage = new Map<string, number[]>();
    for (const l of links!.results as { message_id: string; link: number }[]) {
      const arr = byMessage.get(l.message_id) ?? [];
      arr.push(Number(l.link));
      byMessage.set(l.message_id, arr);
    }
    const all = rows!.results as { message_id: string }[];
    return c.json({
      truncated: all.length > LIMIT,
      items: all.slice(0, LIMIT).map((r) => ({ ...r, links: byMessage.get(r.message_id) ?? [] })),
    });
  });

  app.get("/:id/progress", async (c) => {
    const found = await load(c.env.DB, c.req.param("id"));
    if (!found) return c.json({ error: "not_found" }, 404);
    return c.json({
      campaign: { ...found.campaign, ab_config: parseAbConfig(found.campaign.ab_config), ab_state: parseAbState(found.campaign.ab_state) },
      progress: await campaignProgress(c.env.DB, found.campaign.id),
    });
  });

  return app;
}
