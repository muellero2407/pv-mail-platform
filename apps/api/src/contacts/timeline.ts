/**
 * Gemeinsamer Verlauf eines Kontakts (Idee 3 der HubSpot-Ideenliste, Wunsch des Nutzers 2026-12-25).
 *
 * Führt die vorhandenen Daten zu einer Zeitleiste zusammen – nichts wird neu gespeichert:
 * Anfragen, E-Mails (Versand inkl. Unzustellbarkeit, echte Öffnungen/Klicks, Interessen, Abmeldung),
 * Einwilligungen, Website-Besuche (je Besuch mit Seiten), Photovate-Projekte und Statuswechsel,
 * Zufriedenheitsumfrage, Automationen, Einträge nach Photovate und Hinweise wie „Kontakt wird heiß“.
 *
 * Jede Quelle liest höchstens `limit + 1` Zeilen vor `before` über einen Index je Kontakt
 * (keine Vollscans); die Seite enthält die jüngsten `limit` Einträge, `nextBefore` blättert weiter.
 */
import { NPS_CATEGORY_LABEL, isNpsCategory } from "@pv/shared";

export type TimelineGroup = "lead" | "email" | "chat" | "web" | "crm" | "consent" | "other";

export interface TimelineItem {
  at: string;
  group: TimelineGroup;
  /** Feinere Art für Symbol und Filter, z. B. email.click */
  kind: string;
  title: string;
  detail?: string;
  /** Verweis zum Öffnen in der Oberfläche */
  ref?: { type: "lead" | "campaign" | "automation"; id: string };
  /** Hervorheben (z. B. Interesse, Auftrag, heiß) */
  highlight?: boolean;
}

export interface TimelinePage {
  items: TimelineItem[];
  nextBefore: string | null;
}

export const TIMELINE_DEFAULT_LIMIT = 50;
export const TIMELINE_MAX_LIMIT = 200;

const LEAD_SOURCE: Record<string, string> = {
  landingpage: "Website-Formular",
  website: "Website",
  google_ads: "Google Ads",
  meta_ads: "Meta Lead Ads",
  whatsapp: "WhatsApp",
  manual: "von Hand",
};
const CONTACT_SOURCE: Record<string, string> = {
  photovate: "aus Photovate",
  hubspot: "aus dem HubSpot-Import",
  landingpage: "über ein Website-Formular",
  website: "über die Website",
  newsletter_form: "über das Newsletter-Formular",
  google_ads: "über Google Ads",
  meta_ads: "über Meta Lead Ads",
  whatsapp: "über WhatsApp",
  manual: "von Hand",
};
const MAIL_KIND: Record<string, string> = { campaign: "Newsletter", automation: "Automations-Mail", transactional: "System-Mail" };
const MAIL_PROBLEM: Record<string, string> = {
  suppressed: "nicht gesendet (Sperrliste)",
  bounced: "unzustellbar",
  failed: "Versand fehlgeschlagen",
  complained: "als Spam gemeldet",
  skipped: "übersprungen",
};
const UNSUB_REASON: Record<string, string> = {
  too_many: "zu viele E-Mails",
  not_relevant: "Inhalte passen nicht",
  never_signed_up: "nie angemeldet",
  other: "anderer Grund",
};
const CONSENT_METHOD: Record<string, string> = {
  form: "Formular",
  doi_link: "Bestätigungslink",
  one_click: "Ein-Klick-Abmeldung",
  unsubscribe_page: "Abmeldeseite",
  admin: "von Hand",
  import: "Import",
};
const CONSENT_SOURCE: Record<string, string> = { form: "Anmeldeformular", hubspot: "HubSpot", admin: "Team" };
const FREQUENCY: Record<string, string> = { monthly: "höchstens monatlich", quarterly: "quartalsweise" };

const EVENT_TYPES = [
  "email.open",
  "email.click",
  "contact.interest",
  "email.unsubscribed",
  "crm.deal.status_changed",
  "contact.preferences_updated",
  "contact.score_hot",
  "contact.fields_set",
  "web.visit",
] as const;

type Json = Record<string, unknown>;

function parse(s: unknown): Json {
  if (typeof s !== "string" || !s) return {};
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
  } catch {
    return {};
  }
}

/** Zeitstempel einheitlich als ISO-UTC (Photovate liefert teils andere Schreibweisen). */
function iso(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function quote(s: string | null | undefined): string {
  return s ? `„${s}“` : "";
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname;
    return (u.hostname.replace(/^www\./, "") + path).slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
}

export async function loadTimeline(db: D1Database, contactId: string, opts: { before?: string | null; limit?: number } = {}): Promise<TimelinePage | null> {
  const contact = await db
    .prepare(`SELECT id, source, created_at FROM contacts WHERE id = ?`)
    .bind(contactId)
    .first<{ id: string; source: string | null; created_at: string }>();
  if (!contact) return null;

  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? TIMELINE_DEFAULT_LIMIT) || TIMELINE_DEFAULT_LIMIT, 1), TIMELINE_MAX_LIMIT);
  // Obergrenze: ein Zeitpunkt knapp in der Zukunft, wenn nicht geblättert wird (Uhrzeit-Abweichungen).
  const before = iso(opts.before ?? null) ?? new Date(Date.now() + 86_400_000).toISOString();
  const n = limit + 1;
  const placeholders = EVENT_TYPES.map(() => "?").join(",");

  const [leads, messages, events, consents, deals, surveys, runs, writes, chats] = await db.batch([
    db
      .prepare(
        `SELECT id, source, form_name, campaign_name, click_id_type, is_test, status, crm_lead_id, received_at AS at
         FROM leads WHERE contact_id = ? AND received_at < ? ORDER BY received_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT m.id, m.kind, m.status, m.subject, m.campaign_id, m.error, m.created_at AS at,
                c.name AS campaign_name, c.automation_id
         FROM messages m LEFT JOIN campaigns c ON c.id = m.campaign_id
         WHERE m.contact_id = ? AND m.kind <> 'test' AND m.created_at < ?
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT e.type, e.data, e.campaign_id, e.occurred_at AS at, c.name AS campaign_name, c.subject AS campaign_subject, c.automation_id
         FROM events e LEFT JOIN campaigns c ON c.id = e.campaign_id
         WHERE e.contact_id = ? AND e.occurred_at < ? AND e.type IN (${placeholders})
           AND NOT (e.type IN ('email.open', 'email.click') AND coalesce(json_extract(e.data, '$.auto'), 0) = 1)
         ORDER BY e.occurred_at DESC LIMIT ?`,
      )
      .bind(contactId, before, ...EVENT_TYPES, n),
    db
      .prepare(
        `SELECT action, method, source, occurred_at AS at FROM consents
         WHERE contact_id = ? AND channel = 'email' AND occurred_at < ? ORDER BY occurred_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT d.id, d.deal_number, d.amount, coalesce(d.crm_created_at, d.created_at) AS at,
                (SELECT name FROM crm_lookups l WHERE l.kind = 'project_type' AND l.external_id = d.project_type_id) AS project_type
         FROM crm_deals d WHERE d.contact_id = ? AND d.crm_deleted_at IS NULL AND coalesce(d.crm_created_at, d.created_at) < ?
         ORDER BY coalesce(d.crm_created_at, d.created_at) DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT s.score, s.category, s.comment, s.campaign_id, s.created_at AS at, c.name AS campaign_name
         FROM survey_responses s LEFT JOIN campaigns c ON c.id = s.campaign_id
         WHERE s.contact_id = ? AND s.created_at < ? ORDER BY s.created_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT r.automation_id, r.status, r.started_at AS at, a.name
         FROM automation_runs r JOIN automations a ON a.id = r.automation_id
         WHERE r.contact_id = ? AND r.is_test = 0 AND r.started_at < ? ORDER BY r.started_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT kind, payload, created_by, created_at AS at FROM crm_writes
         WHERE contact_id = ? AND status = 'done' AND kind IN ('note', 'task', 'lead') AND created_at < ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
    db
      .prepare(
        `SELECT m.direction, m.type, m.body, m.status, m.sent_by, m.created_at AS at FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id
         WHERE t.contact_id = ? AND m.created_at < ? ORDER BY m.created_at DESC LIMIT ?`,
      )
      .bind(contactId, before, n),
  ]);

  const items: TimelineItem[] = [];
  const push = (it: Omit<TimelineItem, "at"> & { at: string | null }) => {
    if (it.at) items.push(it as TimelineItem);
  };

  // Kontakt angelegt (nur wenn er in diese Seite fällt)
  if (contact.created_at < before) {
    push({
      at: iso(contact.created_at),
      group: "other",
      kind: "contact.created",
      title: `Kontakt angelegt${contact.source && CONTACT_SOURCE[contact.source] ? ` ${CONTACT_SOURCE[contact.source]}` : ""}`,
    });
  }

  for (const l of leads!.results as {
    id: string;
    source: string;
    form_name: string | null;
    campaign_name: string | null;
    click_id_type: string | null;
    is_test: number;
    crm_lead_id: string | null;
    at: string;
  }[]) {
    const bits = [l.form_name, l.campaign_name ? `Kampagne ${l.campaign_name}` : null, l.click_id_type ? `über Anzeige (${l.click_id_type})` : null, l.crm_lead_id ? "nach Photovate übertragen" : null];
    push({
      at: iso(l.at),
      group: "lead",
      kind: "lead",
      title: `${l.is_test ? "Test-Anfrage" : "Anfrage"} über ${LEAD_SOURCE[l.source] ?? l.source}`,
      detail: bits.filter(Boolean).join(" · ") || undefined,
      ref: { type: "lead", id: l.id },
      highlight: !l.is_test,
    });
  }

  for (const m of messages!.results as {
    kind: string;
    status: string;
    subject: string | null;
    campaign_id: string | null;
    campaign_name: string | null;
    automation_id: string | null;
    at: string;
  }[]) {
    const problem = MAIL_PROBLEM[m.status];
    const label = MAIL_KIND[m.kind] ?? "E-Mail";
    push({
      at: iso(m.at),
      group: "email",
      kind: problem ? "email.problem" : "email.sent",
      title: `${label} ${problem ? problem : m.status === "queued" ? "wartet auf Versand" : "erhalten"}: ${quote(m.subject ?? m.campaign_name ?? "")}`,
      detail: m.kind === "campaign" && m.campaign_name && m.campaign_name !== m.subject ? m.campaign_name : undefined,
      ref: m.campaign_id ? (m.automation_id ? { type: "automation", id: m.automation_id } : { type: "campaign", id: m.campaign_id }) : undefined,
    });
  }

  // Website-Besuche: Ereignis = Beginn eines Besuchs; die Seiten werden darunter zusammengefasst.
  const visitStarts: { at: string; item: TimelineItem }[] = [];
  // Linkbeschriftungen der geklickten Mails nachladen
  const clickRefs = new Map<string, Set<number>>();
  const eventRows = events!.results as {
    type: string;
    data: string;
    campaign_id: string | null;
    campaign_name: string | null;
    campaign_subject: string | null;
    automation_id: string | null;
    at: string;
  }[];
  for (const e of eventRows) {
    if (e.type === "email.click" && e.campaign_id) {
      const idx = Number(parse(e.data).link);
      if (Number.isInteger(idx)) {
        const set = clickRefs.get(e.campaign_id) ?? new Set<number>();
        set.add(idx);
        clickRefs.set(e.campaign_id, set);
      }
    }
  }
  const linkLabels = new Map<string, { url: string; label: string | null }>();
  if (clickRefs.size) {
    const stmts = [...clickRefs].map(([cid, set]) =>
      db
        .prepare(`SELECT campaign_id, idx, url, label FROM campaign_links WHERE campaign_id = ? AND idx IN (${[...set].map(() => "?").join(",")})`)
        .bind(cid, ...set),
    );
    for (const r of await db.batch(stmts)) {
      for (const l of r.results as { campaign_id: string; idx: number; url: string; label: string | null }[]) {
        linkLabels.set(`${l.campaign_id}:${l.idx}`, { url: l.url, label: l.label });
      }
    }
  }

  // Projektstatus-Namen
  const statusIds = new Set<string>();
  for (const e of eventRows) {
    if (e.type !== "crm.deal.status_changed") continue;
    const d = parse(e.data);
    if (typeof d.from === "string") statusIds.add(d.from);
    if (typeof d.to === "string") statusIds.add(d.to);
  }
  const statusNames = new Map<string, string>();
  const dealIds = new Set<string>();
  for (const e of eventRows) {
    if (e.type === "crm.deal.status_changed") {
      const id = parse(e.data).dealId;
      if (typeof id === "string") dealIds.add(id);
    }
  }
  const dealInfo = new Map<string, { deal_number: string | null; project_type: string | null }>();
  if (statusIds.size || dealIds.size) {
    const stmts: D1PreparedStatement[] = [];
    if (statusIds.size)
      stmts.push(
        db
          .prepare(`SELECT external_id, name FROM crm_lookups WHERE kind = 'deal_status' AND external_id IN (${[...statusIds].map(() => "?").join(",")})`)
          .bind(...statusIds),
      );
    if (dealIds.size)
      stmts.push(
        db
          .prepare(
            `SELECT d.id, d.deal_number, (SELECT name FROM crm_lookups l WHERE l.kind = 'project_type' AND l.external_id = d.project_type_id) AS project_type
             FROM crm_deals d WHERE d.id IN (${[...dealIds].map(() => "?").join(",")})`,
          )
          .bind(...dealIds),
      );
    const res = await db.batch(stmts);
    let i = 0;
    if (statusIds.size) for (const r of res[i++]!.results as { external_id: string; name: string }[]) statusNames.set(r.external_id, r.name);
    if (dealIds.size)
      for (const r of res[i++]!.results as { id: string; deal_number: string | null; project_type: string | null }[])
        dealInfo.set(r.id, { deal_number: r.deal_number, project_type: r.project_type });
  }

  // Eigene Felder: Namen nachschlagen
  const fieldIds = new Set<string>();
  for (const e of eventRows) {
    if (e.type !== "contact.fields_set") continue;
    const f = parse(e.data).fields;
    if (Array.isArray(f)) for (const id of f) if (typeof id === "string") fieldIds.add(id);
  }
  const fieldNames = new Map<string, string>();
  if (fieldIds.size) {
    const r = await db
      .prepare(`SELECT id, label FROM custom_fields WHERE id IN (${[...fieldIds].map(() => "?").join(",")})`)
      .bind(...fieldIds)
      .all<{ id: string; label: string }>();
    for (const f of r.results) fieldNames.set(f.id, f.label);
  }

  for (const e of eventRows) {
    const d = parse(e.data);
    const mail = quote(e.campaign_subject ?? e.campaign_name ?? "");
    const ref = e.campaign_id ? (e.automation_id ? { type: "automation" as const, id: e.automation_id } : { type: "campaign" as const, id: e.campaign_id }) : undefined;
    switch (e.type) {
      case "email.open":
        push({ at: iso(e.at), group: "email", kind: "email.open", title: `E-Mail geöffnet: ${mail}`, ref });
        break;
      case "email.click": {
        const link = e.campaign_id ? linkLabels.get(`${e.campaign_id}:${Number(d.link)}`) : undefined;
        push({
          at: iso(e.at),
          group: "email",
          kind: "email.click",
          title: `Klick in E-Mail: ${mail}`,
          detail: link ? (link.label ? `${link.label} → ${shortUrl(link.url)}` : shortUrl(link.url)) : undefined,
          ref,
        });
        break;
      }
      case "contact.interest":
        push({
          at: iso(e.at),
          group: "email",
          kind: "contact.interest",
          title: `Interesse gezeigt: ${typeof d.interest === "string" ? d.interest : "?"}`,
          detail: mail ? `per Klick in ${mail}` : undefined,
          ref,
          highlight: true,
        });
        break;
      case "email.unsubscribed":
        push({
          at: iso(e.at),
          group: "consent",
          kind: "email.unsubscribed",
          title: "Vom Newsletter abgemeldet",
          detail: [typeof d.reason === "string" ? `Grund: ${UNSUB_REASON[d.reason] ?? d.reason}` : null, mail ? `aus ${mail}` : null].filter(Boolean).join(" · ") || undefined,
        });
        break;
      case "crm.deal.status_changed": {
        const info = typeof d.dealId === "string" ? dealInfo.get(d.dealId) : undefined;
        const from = typeof d.from === "string" ? statusNames.get(d.from) ?? "?" : "–";
        const to = typeof d.to === "string" ? statusNames.get(d.to) ?? "?" : "?";
        push({
          at: iso(e.at),
          group: "crm",
          kind: "crm.deal.status",
          title: `Projektstatus: ${from} → ${to}`,
          detail: [info?.deal_number ? `Projekt ${info.deal_number}` : null, info?.project_type].filter(Boolean).join(" · ") || undefined,
        });
        break;
      }
      case "contact.preferences_updated": {
        const off = Array.isArray(d.topicsOff) ? d.topicsOff.length : 0;
        const bits = [
          off ? `${off} Thema/Themen abgewählt` : null,
          typeof d.frequency === "string" && FREQUENCY[d.frequency] ? FREQUENCY[d.frequency] : null,
          d.paused ? "3 Monate Pause" : null,
        ].filter(Boolean);
        push({
          at: iso(e.at),
          group: "consent",
          kind: "contact.preferences",
          title: d.by === "recipient" ? "Newsletter-Einstellungen geändert" : "Newsletter-Einstellungen vom Team geändert",
          detail: bits.join(" · ") || "alles wieder Standard",
        });
        break;
      }
      case "contact.score_hot":
        push({
          at: iso(e.at),
          group: "other",
          kind: "contact.score_hot",
          title: "Lead-Score: Kontakt ist heiß geworden",
          detail: typeof d.score === "number" ? `${d.score} Punkte` : undefined,
          highlight: true,
        });
        break;
      case "contact.fields_set": {
        const names = Array.isArray(d.fields) ? d.fields.map((id) => (typeof id === "string" ? fieldNames.get(id) : undefined)).filter(Boolean) : [];
        push({
          at: iso(e.at),
          group: "other",
          kind: "contact.fields",
          title: "Eigene Felder geändert",
          detail: [names.join(", "), d.source === "automation" ? "durch Automation" : d.source === "import" ? "durch Import" : null].filter(Boolean).join(" · ") || undefined,
        });
        break;
      }
      case "web.visit": {
        const item: TimelineItem = {
          at: iso(e.at) ?? e.at,
          group: "web",
          kind: "web.visit",
          title: `Website besucht: ${typeof d.host === "string" ? d.host.replace(/^www\./, "") : "Website"}`,
        };
        items.push(item);
        visitStarts.push({ at: item.at, item });
        break;
      }
    }
  }

  // Seiten je Besuch: alle Aufrufe zwischen ältestem Besuchsbeginn dieser Seite und `before`
  if (visitStarts.length) {
    visitStarts.sort((a, b) => (a.at < b.at ? -1 : 1));
    const visits = await db
      .prepare(
        `SELECT path, title, created_at FROM web_visits WHERE contact_id = ? AND created_at >= ? AND created_at < ?
         ORDER BY created_at LIMIT 1000`,
      )
      .bind(contactId, visitStarts[0]!.at, before)
      .all<{ path: string; title: string | null; created_at: string }>();
    const pages = new Map<TimelineItem, { n: number; names: string[] }>();
    let k = 0;
    for (const v of visits.results) {
      while (k + 1 < visitStarts.length && visitStarts[k + 1]!.at <= v.created_at) k++;
      const s = visitStarts[k]!;
      if (v.created_at < s.at) continue;
      const p = pages.get(s.item) ?? { n: 0, names: [] };
      p.n++;
      const name = (v.title?.trim() || v.path).slice(0, 60);
      if (!p.names.includes(name)) p.names.push(name);
      pages.set(s.item, p);
    }
    for (const [item, p] of pages) {
      item.detail = `${p.n} ${p.n === 1 ? "Seite" : "Seiten"}: ${p.names.slice(0, 5).join(", ")}${p.names.length > 5 ? ` und ${p.names.length - 5} weitere` : ""}`;
    }
  }

  for (const c of consents!.results as { action: string; method: string | null; source: string | null; at: string }[]) {
    // Abmeldung über den Link steht schon als Ereignis (mit Grund) im Verlauf.
    if (c.action === "revoked" && (c.method === "one_click" || c.method === "unsubscribe_page")) continue;
    const how = c.method ? CONSENT_METHOD[c.method] ?? c.method : null;
    const title =
      c.action === "confirmed" ? "Newsletter-Anmeldung bestätigt" : c.action === "requested" ? "Newsletter angefordert (Bestätigung ausstehend)" : "Newsletter-Einwilligung beendet";
    push({
      at: iso(c.at),
      group: "consent",
      kind: `consent.${c.action}`,
      title,
      detail: [how, c.source ? CONSENT_SOURCE[c.source] ?? c.source : null].filter(Boolean).join(" · ") || undefined,
      highlight: c.action === "confirmed",
    });
  }

  for (const d of deals!.results as { id: string; deal_number: string | null; amount: number | null; project_type: string | null; at: string }[]) {
    push({
      at: iso(d.at),
      group: "crm",
      kind: "crm.deal.created",
      title: `Projekt angelegt${d.project_type ? `: ${d.project_type}` : ""}`,
      detail:
        [
          d.deal_number ? `Nr. ${d.deal_number}` : null,
          typeof d.amount === "number" && d.amount > 0 ? d.amount.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }) : null,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      highlight: true,
    });
  }

  for (const s of surveys!.results as { score: number; category: string; comment: string | null; campaign_id: string | null; campaign_name: string | null; at: string }[]) {
    const cat = isNpsCategory(s.category) ? NPS_CATEGORY_LABEL[s.category] : s.category;
    push({
      at: iso(s.at),
      group: "other",
      kind: "survey",
      title: `Zufriedenheit: ${s.score} von 10 (${cat})`,
      detail: s.comment ? `„${s.comment.length > 160 ? `${s.comment.slice(0, 160)} …` : s.comment}“` : undefined,
      highlight: s.category === "detractor",
    });
  }

  for (const r of runs!.results as { automation_id: string; status: string; name: string; at: string }[]) {
    push({
      at: iso(r.at),
      group: "other",
      kind: "automation",
      title: `Automation gestartet: ${quote(r.name)}`,
      detail: r.status === "cancelled" ? "abgebrochen" : r.status === "failed" ? "mit Fehler beendet" : undefined,
      ref: { type: "automation", id: r.automation_id },
    });
  }

  for (const w of writes!.results as { kind: string; payload: string; created_by: string | null; at: string }[]) {
    const p = parse(w.payload);
    const by = w.created_by === "auto" ? "automatisch" : w.created_by ? `von ${w.created_by}` : null;
    if (w.kind === "lead") {
      push({ at: iso(w.at), group: "crm", kind: "crm.write", title: "Anfrage als Lead nach Photovate übertragen", detail: by ?? undefined });
    } else if (w.kind === "note") {
      const text = typeof p.text === "string" ? p.text.trim().split("\n")[0]!.slice(0, 120) : "";
      push({ at: iso(w.at), group: "crm", kind: "crm.write", title: "Notiz in Photovate angelegt", detail: [text ? quote(text) : null, by].filter(Boolean).join(" · ") || undefined });
    } else {
      push({
        at: iso(w.at),
        group: "crm",
        kind: "crm.write",
        title: `Aufgabe in Photovate angelegt${typeof p.title === "string" ? `: ${quote(p.title.slice(0, 120))}` : ""}`,
        detail: by ?? undefined,
      });
    }
  }

  for (const m of chats!.results as { direction: string; body: string | null; status: string; sent_by: string | null; at: string }[]) {
    const text = (m.body ?? "").replace(/\s+/g, " ").trim();
    push({
      at: iso(m.at),
      group: "chat",
      kind: m.direction === "in" ? "whatsapp.in" : "whatsapp.out",
      title: m.direction === "in" ? "WhatsApp-Nachricht erhalten" : `WhatsApp-Nachricht gesendet${m.status === "failed" ? " (fehlgeschlagen)" : ""}`,
      detail: [text ? `„${text.length > 160 ? `${text.slice(0, 160)} …` : text}“` : null, m.direction === "out" && m.sent_by ? `von ${m.sent_by}` : null].filter(Boolean).join(" · ") || undefined,
    });
  }

  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const page = items.slice(0, limit);
  return { items: page, nextBefore: items.length > limit ? page[page.length - 1]!.at : null };
}
