import { HUBSPOT_DOI_CONFIRMED, isValidEmail, normalizeAddress, normalizeEmail, type HubspotRow } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { addSuppressionStmt } from "../suppressions/repo.js";

/**
 * HubSpot-Import (Schritt 2e). Regeln:
 *   - Abgemeldet/Opt-out in HubSpot → Sperrliste „unsubscribe“ (hat Vorrang vor allem anderen).
 *   - Hardbounce/Quarantäne/ungültig → Sperrliste „hard_bounce“.
 *   - Nur „User clicked confirmation“ (echter Double-Opt-in) → angemeldet, mit Einwilligungs-Protokoll.
 *     „Customer marked confirmed“ oder leer ist KEIN Nachweis – außer der Nutzer gibt beim Import einen Nachweis
 *     außerhalb von HubSpot an (externalEvidence, Entscheidung des Nutzers 2026-12-09: dann alle übrigen
 *     Kontakte der Datei); dieser wird zu jeder Einwilligung gespeichert.
 *   - Bereits abgemeldete/gesperrte Kontakte bleiben gesperrt (unsere Daten sind neuer).
 *   - Verknüpfung nur über die Haupt-E-Mail. Stammdaten aus Photovate werden nicht überschrieben.
 *   - Ohne Nachweis: neue Kontakte nur, wenn ausdrücklich gewünscht (Status „none“).
 * Jeder Aufruf plant neu – Wiederholungen derselben Zeilen sind dadurch unschädlich.
 */

export const IMPORT_ACTIONS = [
  "subscribe_new",
  "subscribe_existing",
  "already_subscribed",
  "blocked",
  "unsubscribe",
  "bounce",
  "no_consent_new",
  "no_consent_existing",
  "no_consent_skipped",
] as const;
export type ImportAction = (typeof IMPORT_ACTIONS)[number];

export interface PlannedRow {
  row: HubspotRow;
  action: ImportAction;
  /** Betroffene vorhandene Kontakte (gleiche Haupt-E-Mail). */
  contactIds: string[];
  note?: string;
  /** Grundlage der Anmeldung (nur bei subscribe_*). */
  evidence?: "hubspot_doi" | "external";
}

export interface ImportOptions {
  /** Kontakte ohne DOI-Nachweis trotzdem anlegen (Status „none“). */
  includeNoConsent: boolean;
  /**
   * Beschreibung eines Nachweises außerhalb von HubSpot (z. B. Formular mit Newsletter-Häkchen).
   * Gesetzt → alle Kontakte ohne HubSpot-DOI werden ebenfalls angemeldet (Sperren haben Vorrang).
   */
  externalEvidence?: string | null;
}

export const EVIDENCE_MIN = 10;
export const EVIDENCE_MAX = 500;

/** Prüft die Nachweis-Beschreibung; null = keine/ungültige Angabe. */
export function sanitizeEvidence(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\s+/g, " ");
  return s.length >= EVIDENCE_MIN ? s.slice(0, EVIDENCE_MAX) : null;
}

export const MAX_ROWS_PER_REQUEST = 200;
const IN_CHUNK = 90;
const MAX_STR = 300;

interface ContactMatch {
  id: string;
  email: string;
  status: string;
}

/** Prüft und kürzt die vom Browser gesendeten Datensätze. Ungültige Zeilen werden verworfen. */
export function sanitizeRows(input: unknown): HubspotRow[] | null {
  if (!Array.isArray(input) || input.length > MAX_ROWS_PER_REQUEST) return null;
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_STR) : null);
  const bool = (v: unknown) => v === true;
  const rows: HubspotRow[] = [];
  for (const r of input as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const email = str(r.email);
    if (!email || !isValidEmail(email)) continue;
    const birth = str(r.birthDate);
    rows.push({
      line: typeof r.line === "number" && Number.isInteger(r.line) ? r.line : 0,
      hubspotId: str(r.hubspotId),
      email: normalizeEmail(email),
      additionalEmails: Array.isArray(r.additionalEmails)
        ? r.additionalEmails.filter((e): e is string => typeof e === "string" && isValidEmail(e)).slice(0, 10).map(normalizeEmail)
        : [],
      firstName: str(r.firstName),
      lastName: str(r.lastName),
      company: str(r.company),
      phone: str(r.phone),
      mobile: str(r.mobile),
      street: str(r.street),
      postalCode: str(r.postalCode),
      city: str(r.city),
      birthDate: birth && /^\d{4}-\d{2}-\d{2}$/.test(birth) ? birth : null,
      confirmationStatus: str(r.confirmationStatus),
      unsubscribedAll: bool(r.unsubscribedAll),
      optedOutMarketing: bool(r.optedOutMarketing),
      hardBounce: bool(r.hardBounce),
      quarantined: bool(r.quarantined),
      invalidEmail: bool(r.invalidEmail),
      legalBasis: str(r.legalBasis),
      firstConversion: str(r.firstConversion),
      firstConversionDate: str(r.firstConversionDate),
      createDate: str(r.createDate),
      recordSource: str(r.recordSource),
    });
  }
  return rows;
}

export async function planRows(db: D1Database, rows: HubspotRow[], opts: ImportOptions): Promise<PlannedRow[]> {
  const emails = [...new Set(rows.map((r) => r.email!))];
  const matches = new Map<string, ContactMatch[]>();
  const suppressed = new Map<string, string>();
  const hubspotConsent = new Set<string>();

  for (const part of chunk(emails, IN_CHUNK)) {
    const marks = part.map(() => "?").join(",");
    const [c, s] = await db.batch([
      db.prepare(`SELECT id, email, status FROM contacts WHERE email IN (${marks})`).bind(...part),
      db.prepare(`SELECT address, reason FROM suppressions WHERE channel = 'email' AND address IN (${marks})`).bind(...part),
    ]);
    for (const m of (c!.results ?? []) as ContactMatch[]) {
      const list = matches.get(m.email) ?? [];
      list.push(m);
      matches.set(m.email, list);
    }
    for (const x of (s!.results ?? []) as { address: string; reason: string }[]) suppressed.set(x.address, x.reason);
  }

  const ids = [...matches.values()].flat().map((m) => m.id);
  for (const part of chunk(ids, IN_CHUNK)) {
    const res = await db
      .prepare(
        `SELECT DISTINCT contact_id FROM consents
         WHERE source = 'hubspot' AND channel = 'email' AND purpose = 'newsletter' AND action = 'confirmed'
           AND contact_id IN (${part.map(() => "?").join(",")})`,
      )
      .bind(...part)
      .all<{ contact_id: string }>();
    for (const r of res.results) hubspotConsent.add(r.contact_id);
  }

  return rows.map((row) => {
    const found = matches.get(row.email!) ?? [];
    const contactIds = found.map((m) => m.id);
    if (row.unsubscribedAll || row.optedOutMarketing) return { row, action: "unsubscribe", contactIds };
    if (row.hardBounce || row.quarantined || row.invalidEmail) return { row, action: "bounce", contactIds };

    const evidence =
      row.confirmationStatus === HUBSPOT_DOI_CONFIRMED
        ? ("hubspot_doi" as const)
        : opts.externalEvidence
          ? ("external" as const)
          : null;
    if (evidence) {
      const supp = suppressed.get(row.email!);
      if (supp) return { row, action: "blocked", contactIds, note: `Sperrliste: ${supp}` };
      const locked = found.find((m) => ["unsubscribed", "bounced", "complained"].includes(m.status));
      if (locked) return { row, action: "blocked", contactIds, note: `Status: ${locked.status}` };
      if (!found.length) return { row, action: "subscribe_new", contactIds, evidence };
      const done = found.every((m) => m.status === "subscribed" && hubspotConsent.has(m.id));
      return { row, action: done ? "already_subscribed" : "subscribe_existing", contactIds, evidence };
    }

    if (found.length) return { row, action: "no_consent_existing", contactIds };
    return { row, action: opts.includeNoConsent ? "no_consent_new" : "no_consent_skipped", contactIds };
  });
}

export interface ApplyContext {
  importId: string;
  externalEvidence?: string | null;
  by: string;
  now: string;
}

/** Führt die geplanten Änderungen aus. Liefert die Zahl der nicht gespeicherten Zeilen. */
export async function applyPlan(db: D1Database, plan: PlannedRow[], ctx: ApplyContext): Promise<number> {
  const groups = plan.map((p) => statementsFor(db, p, ctx)).filter((g) => g.length > 0);
  let failed = 0;
  for (const block of chunk(groups, 25)) {
    try {
      await db.batch(block.flat());
    } catch {
      for (const g of block) {
        try {
          await db.batch(g);
        } catch (e) {
          failed++;
          console.warn("HubSpot-Import: Zeile nicht gespeichert:", e instanceof Error ? e.message : String(e));
        }
      }
    }
  }
  return failed;
}

function statementsFor(db: D1Database, p: PlannedRow, ctx: ApplyContext): D1PreparedStatement[] {
  const r = p.row;
  const email = r.email!;
  const attrs = JSON.stringify({ hubspot: hubspotAttributes(r, ctx) });
  const stmts: D1PreparedStatement[] = [];

  switch (p.action) {
    case "unsubscribe":
    case "bounce": {
      const unsub = p.action === "unsubscribe";
      stmts.push(
        addSuppressionStmt(db, {
          channel: "email",
          address: email,
          reason: unsub ? "unsubscribe" : "hard_bounce",
          source: "hubspot_import",
          details: { importId: ctx.importId, hubspotId: r.hubspotId, by: ctx.by, hardBounce: r.hardBounce, quarantined: r.quarantined, invalidEmail: r.invalidEmail },
        }),
        db
          .prepare(`UPDATE contacts SET status = ?, attributes = json_patch(attributes, ?), updated_at = ? WHERE email = ? AND status IN ('none','pending')`)
          .bind(unsub ? "unsubscribed" : "bounced", attrs, ctx.now, email),
        insertEventStmt(db, {
          type: "suppression.added",
          channel: "email",
          data: { address: email, reason: unsub ? "unsubscribe" : "hard_bounce", source: "hubspot_import", importId: ctx.importId },
          occurredAt: ctx.now,
        }),
      );
      break;
    }
    case "subscribe_new":
    case "no_consent_new": {
      const id = newId();
      const subscribe = p.action === "subscribe_new";
      const phone = r.mobile ?? r.phone;
      stmts.push(
        db
          .prepare(
            `INSERT INTO contacts (id, email, phone, first_name, last_name, company, street, postal_code, city, birth_date,
               status, attributes, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hubspot', ?, ?)`,
          )
          .bind(id, email, phone ? normalizeAddress("sms", phone) || null : null, r.firstName, r.lastName, r.company, r.street,
            r.postalCode, r.city, r.birthDate, subscribe ? "subscribed" : "none", attrs, ctx.now, ctx.now),
      );
      if (subscribe) stmts.push(...consentStatements(db, id, r, ctx, p.evidence ?? "hubspot_doi"));
      else stmts.push(insertEventStmt(db, { type: "contact.imported", contactId: id, data: { source: "hubspot", importId: ctx.importId }, occurredAt: ctx.now }));
      break;
    }
    case "subscribe_existing":
      for (const id of p.contactIds) {
        stmts.push(
          db
            .prepare(
              `UPDATE contacts SET status = 'subscribed', attributes = json_patch(attributes, ?), birth_date = COALESCE(birth_date, ?), updated_at = ?
               WHERE id = ? AND status IN ('none','pending','subscribed')`,
            )
            .bind(attrs, r.birthDate, ctx.now, id),
          ...consentStatements(db, id, r, ctx, p.evidence ?? "hubspot_doi"),
        );
      }
      break;
    case "no_consent_existing":
      for (const id of p.contactIds) {
        stmts.push(db.prepare(`UPDATE contacts SET attributes = json_patch(attributes, ?), updated_at = ? WHERE id = ?`).bind(attrs, ctx.now, id));
      }
      break;
    case "already_subscribed":
    case "blocked":
    case "no_consent_skipped":
      break;
  }
  return stmts;
}

/** Einwilligungs-Protokoll (nur einmal je Kontakt) + Ereignis. */
function consentStatements(
  db: D1Database,
  contactId: string,
  r: HubspotRow,
  ctx: ApplyContext,
  evidence: "hubspot_doi" | "external",
): D1PreparedStatement[] {
  const details = {
    evidence,
    ...(evidence === "external" ? { externalEvidence: ctx.externalEvidence ?? null } : {}),
    importId: ctx.importId,
    importedBy: ctx.by,
    hubspotId: r.hubspotId,
    email: r.email,
    confirmationStatus: r.confirmationStatus,
    legalBasis: r.legalBasis,
    recordSource: r.recordSource,
    firstConversion: r.firstConversion,
    firstConversionDate: r.firstConversionDate,
    hubspotCreateDate: r.createDate,
    note:
      evidence === "hubspot_doi"
        ? "Double-Opt-in in HubSpot bestätigt („User clicked confirmation“); der Zeitpunkt der Bestätigung ist im Export nicht enthalten."
        : "Kein Double-Opt-in in HubSpot (Status siehe confirmationStatus); Einwilligung laut Nutzer durch Nachweis außerhalb von HubSpot belegt (siehe externalEvidence).",
  };
  return [
    db
      .prepare(
        `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, details, occurred_at)
         SELECT ?, ?, 'email', 'newsletter', 'confirmed', 'import', 'hubspot', ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM consents WHERE contact_id = ? AND source = 'hubspot' AND channel = 'email'
                             AND purpose = 'newsletter' AND action = 'confirmed')`,
      )
      .bind(newId(), contactId, JSON.stringify(details), ctx.now, contactId),
    insertEventStmt(db, {
      type: "contact.subscribed",
      channel: "email",
      contactId,
      data: { source: "hubspot_import", importId: ctx.importId, evidence },
      occurredAt: ctx.now,
    }),
  ];
}

function hubspotAttributes(r: HubspotRow, ctx: ApplyContext) {
  return {
    id: r.hubspotId,
    additionalEmails: r.additionalEmails,
    confirmationStatus: r.confirmationStatus,
    legalBasis: r.legalBasis,
    recordSource: r.recordSource,
    firstConversion: r.firstConversion,
    firstConversionDate: r.firstConversionDate,
    createDate: r.createDate,
    importId: ctx.importId,
    importedAt: ctx.now,
  };
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
