/**
 * Anlagenbetreiber aus dem eigenen MaStR-Zugang (CSV, im Browser gelesen) → Zuordnung zu Kontakten.
 * Abgleich nur über Name + PLZ des Standorts (die Liste enthält keine Anschrift); eindeutige Treffer sind Vorschläge,
 * das Team übernimmt sie (einzeln oder „alle eindeutigen“). Beim Zuordnen werden alle Anlagen des Betreibers verknüpft.
 */
import { operatorNameMatch, type MastrOperatorRow, OPERATOR_NR_RE } from "@pv/shared";
import { linkOperatorPlants, updatePlantSummary } from "./plants.js";

export type OperatorStatus = "suggested" | "review" | "none" | "linked" | "ignored";
export const OPERATOR_STATUSES: OperatorStatus[] = ["suggested", "review", "none", "linked", "ignored"];

interface CandidateContact {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  postal_code: string | null;
}

const MAX_CANDIDATES = 5;

/** Kontakte der PLZ (Index idx_contacts_postal), ohne in Photovate gelöschte. */
async function contactsByPostal(db: D1Database, plzs: string[]): Promise<Map<string, CandidateContact[]>> {
  const out = new Map<string, CandidateContact[]>();
  for (let i = 0; i < plzs.length; i += 90) {
    const chunk = plzs.slice(i, i + 90);
    const rows = await db
      .prepare(
        `SELECT id, first_name, last_name, company, postal_code FROM contacts
         WHERE postal_code IN (${chunk.map(() => "?").join(",")}) AND crm_deleted_at IS NULL`,
      )
      .bind(...chunk)
      .all<CandidateContact>();
    for (const c of rows.results) {
      const key = (c.postal_code ?? "").trim();
      const list = out.get(key) ?? [];
      list.push(c);
      out.set(key, list);
    }
  }
  return out;
}

export function matchOperator(name: string, candidates: CandidateContact[]): { status: OperatorStatus; quality: string | null; contactId: string | null; candidates: string[] } {
  const full: string[] = [];
  const last: string[] = [];
  for (const c of candidates) {
    const m = operatorNameMatch(name, c);
    if (m === "full") full.push(c.id);
    else if (m === "lastname") last.push(c.id);
  }
  if (full.length === 1) return { status: "suggested", quality: "full", contactId: full[0]!, candidates: full };
  if (full.length > 1) return { status: "review", quality: "multiple", contactId: null, candidates: full.slice(0, MAX_CANDIDATES) };
  if (last.length) return { status: "review", quality: "lastname", contactId: null, candidates: last.slice(0, MAX_CANDIDATES) };
  return { status: "none", quality: null, contactId: null, candidates: [] };
}

/**
 * Block einer Importdatei einspielen (max. 200 Zeilen). Bestehende Entscheidungen (zugeordnet, ignoriert) bleiben;
 * offene Zeilen werden neu abgeglichen.
 */
export async function importOperators(db: D1Database, rows: MastrOperatorRow[], by: string, now = new Date().toISOString()) {
  const valid = rows.filter((r) => OPERATOR_NR_RE.test(r.nr) && r.name);
  const counts: Record<OperatorStatus, number> = { suggested: 0, review: 0, none: 0, linked: 0, ignored: 0 };
  if (!valid.length) return counts;
  const existing = new Map<string, { match_status: OperatorStatus; contact_id: string | null }>();
  for (let i = 0; i < valid.length; i += 90) {
    const chunk = valid.slice(i, i + 90).map((r) => r.nr);
    const res = await db
      .prepare(`SELECT abr, match_status, contact_id FROM mastr_operators WHERE abr IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ abr: string; match_status: OperatorStatus; contact_id: string | null }>();
    for (const r of res.results) existing.set(r.abr, r);
  }
  const plzs = [...new Set(valid.map((r) => r.plz).filter((p): p is string => !!p))];
  const byPlz = await contactsByPostal(db, plzs);
  const stmts: D1PreparedStatement[] = [];
  for (const r of valid) {
    const prev = existing.get(r.nr);
    const keep = prev && (prev.match_status === "ignored" || (prev.match_status === "linked" && prev.contact_id));
    if (keep) {
      counts[prev.match_status]++;
      stmts.push(
        db
          .prepare(`UPDATE mastr_operators SET name = ?, plz = ?, city = ?, register_status = ?, imported_at = ? WHERE abr = ?`)
          .bind(r.name, r.plz, r.city, r.status, now, r.nr),
      );
      continue;
    }
    const m = matchOperator(r.name, r.plz ? (byPlz.get(r.plz) ?? []) : []);
    counts[m.status]++;
    stmts.push(
      db
        .prepare(
          `INSERT INTO mastr_operators (abr, name, plz, city, register_status, contact_id, match_status, match_quality, candidates, imported_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (abr) DO UPDATE SET name = excluded.name, plz = excluded.plz, city = excluded.city, register_status = excluded.register_status,
             contact_id = excluded.contact_id, match_status = excluded.match_status, match_quality = excluded.match_quality,
             candidates = excluded.candidates, imported_at = excluded.imported_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(r.nr, r.name, r.plz, r.city, r.status, m.contactId, m.status, m.quality, JSON.stringify(m.candidates), now, now, by),
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return counts;
}

/** Betreiber einem Kontakt zuordnen und alle seine Anlagen verknüpfen. */
export async function linkOperator(
  db: D1Database,
  assets: Fetcher | undefined,
  abr: string,
  contactId: string,
  by: string,
  now = new Date().toISOString(),
): Promise<{ result: "ok" | "not_found" | "contact_not_found"; units: number; plants: "ok" | "not_in_data" | "not_found" | "too_many" }> {
  const op = await db.prepare(`SELECT abr FROM mastr_operators WHERE abr = ?`).bind(abr).first();
  if (!op) return { result: "not_found", units: 0, plants: "not_found" };
  const contact = await db.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(contactId).first();
  if (!contact) return { result: "contact_not_found", units: 0, plants: "not_found" };
  const r = await linkOperatorPlants(db, assets, contactId, abr, by, "linked", now);
  await db
    .prepare(
      `UPDATE mastr_operators SET contact_id = ?, match_status = 'linked', candidates = '[]', plants_linked = ?, updated_at = ?, updated_by = ? WHERE abr = ?`,
    )
    .bind(contactId, r.units, now, by, abr)
    .run();
  return { result: "ok", units: r.units, plants: r.result };
}

/** Zuordnung lösen: Anlagen dieses Betreibers vom Kontakt entfernen, Zeile wieder zur Prüfung (bisheriger Kontakt als Kandidat). */
export async function unlinkOperator(db: D1Database, abr: string, by: string, now = new Date().toISOString()): Promise<boolean> {
  const op = await db.prepare(`SELECT contact_id FROM mastr_operators WHERE abr = ?`).bind(abr).first<{ contact_id: string | null }>();
  if (!op) return false;
  if (op.contact_id) {
    await db
      .prepare(`DELETE FROM contact_plants WHERE contact_id = ? AND source = 'operator' AND json_extract(data, '$.b') = ?`)
      .bind(op.contact_id, abr)
      .run();
    await updatePlantSummary(db, op.contact_id);
  }
  await db
    .prepare(
      `UPDATE mastr_operators SET contact_id = NULL, match_status = 'review', match_quality = NULL, candidates = ?, plants_linked = NULL, updated_at = ?, updated_by = ? WHERE abr = ?`,
    )
    .bind(JSON.stringify(op.contact_id ? [op.contact_id] : []), now, by, abr)
    .run();
  return true;
}

/** Ignorieren bzw. wieder abgleichen (aus „ignoriert“ oder nach Kontaktänderungen). */
export async function setOperatorIgnored(db: D1Database, abr: string, ignored: boolean, by: string, now = new Date().toISOString()): Promise<boolean> {
  const op = await db
    .prepare(`SELECT abr, name, plz, match_status FROM mastr_operators WHERE abr = ?`)
    .bind(abr)
    .first<{ abr: string; name: string; plz: string | null; match_status: OperatorStatus }>();
  if (!op || op.match_status === "linked") return false;
  if (ignored) {
    await db.prepare(`UPDATE mastr_operators SET match_status = 'ignored', contact_id = NULL, updated_at = ?, updated_by = ? WHERE abr = ?`).bind(now, by, abr).run();
    return true;
  }
  const byPlz = op.plz ? await contactsByPostal(db, [op.plz]) : new Map<string, CandidateContact[]>();
  const m = matchOperator(op.name, op.plz ? (byPlz.get(op.plz) ?? []) : []);
  await db
    .prepare(`UPDATE mastr_operators SET match_status = ?, match_quality = ?, contact_id = ?, candidates = ?, updated_at = ?, updated_by = ? WHERE abr = ?`)
    .bind(m.status, m.quality, m.contactId, JSON.stringify(m.candidates), now, by, abr)
    .run();
  return true;
}

/** „Alle eindeutigen übernehmen“: je Aufruf wenige Vorschläge (CPU-Grenze), der Browser ruft wiederholt auf. */
export async function linkSuggestedStep(db: D1Database, assets: Fetcher | undefined, by: string, limit = 2) {
  const rows = await db
    .prepare(`SELECT abr, contact_id FROM mastr_operators WHERE match_status = 'suggested' ORDER BY abr LIMIT ?`)
    .bind(limit)
    .all<{ abr: string; contact_id: string | null }>();
  let linked = 0;
  let units = 0;
  for (const r of rows.results) {
    const res = r.contact_id ? await linkOperator(db, assets, r.abr, r.contact_id, by) : null;
    if (res?.result === "ok") {
      linked++;
      units += res.units;
    } else {
      // Kontakt inzwischen gelöscht → wieder abgleichen statt endlos zu versuchen.
      await setOperatorIgnored(db, r.abr, false, by);
    }
  }
  return { linked, units, done: rows.results.length < limit };
}
