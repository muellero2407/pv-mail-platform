/**
 * Netzbetreiber je Kontakt aus der PLZ (Marktstammdatenregister, Tabelle postal_grid_operators).
 * Eine PLZ kann mehrere Netzgebiete haben → bei gemischten PLZ entscheidet der Ort, sonst der größte Anteil.
 * Handzuordnungen (grid_operator_manual = 1) werden nie automatisch geändert.
 */

export interface PostalGridRow {
  plz: string;
  place_key: string;
  mastr_id: string;
  units: number;
  share: number;
}

export interface GridChoice {
  id: string;
  share: number;
  /** true = über den Ort des Kontakts (gemischte PLZ) bestimmt */
  byPlace: boolean;
}

/** Gleiche Normalisierung wie place_key() in apps/api/scripts/build_grid_operators.py. */
export function placeKey(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

/** Wählt den Netzbetreiber für PLZ + Ort aus den Zeilen dieser PLZ. */
export function chooseGridOperator(rows: PostalGridRow[], city: string | null | undefined): GridChoice | null {
  const whole = rows.filter((r) => r.place_key === "").sort((a, b) => b.share - a.share);
  if (!whole.length) return null;
  const key = placeKey(city);
  if (key.length >= 3) {
    const places = [...new Set(rows.map((r) => r.place_key).filter(Boolean))];
    // Genauer Treffer, sonst Anfang (z. B. „Bad Königshofen“ ↔ „Bad Königshofen i. Grabfeld“).
    const hit =
      places.find((p) => p === key) ??
      places.filter((p) => key.length >= 4 && p.length >= 4 && (p.startsWith(key) || key.startsWith(p))).sort((a, b) => b.length - a.length)[0];
    if (hit) {
      const best = rows.filter((r) => r.place_key === hit).sort((a, b) => b.share - a.share)[0];
      if (best) return { id: best.mastr_id, share: best.share, byPlace: true };
    }
  }
  return { id: whole[0]!.mastr_id, share: whole[0]!.share, byPlace: false };
}

/** Zeilen für mehrere PLZ, gruppiert. */
export async function loadPostalGrid(db: D1Database, plzs: string[]): Promise<Map<string, PostalGridRow[]>> {
  const out = new Map<string, PostalGridRow[]>();
  for (let i = 0; i < plzs.length; i += 80) {
    const part = plzs.slice(i, i + 80);
    const r = await db
      .prepare(`SELECT plz, place_key, mastr_id, units, share FROM postal_grid_operators WHERE plz IN (${part.map(() => "?").join(", ")})`)
      .bind(...part)
      .all<PostalGridRow>();
    for (const x of r.results) out.set(x.plz, [...(out.get(x.plz) ?? []), x]);
  }
  return out;
}

export interface GridOperatorInfo {
  mastr_id: string;
  name: string;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  portal_url: string | null;
  active: number;
  /** Eigene Angaben des Teams */
  notes: { contact_name: string | null; email: string | null; phone: string | null; portal_url: string | null; notes: string | null } | null;
}

export async function loadGridOperators(db: D1Database, ids: string[]): Promise<Map<string, GridOperatorInfo>> {
  const out = new Map<string, GridOperatorInfo>();
  const uniq = [...new Set(ids)].slice(0, 80);
  if (!uniq.length) return out;
  const r = await db
    .prepare(
      `SELECT g.mastr_id, g.name, g.street, g.postal_code, g.city, g.phone, g.email, g.website, g.portal_url, g.active,
              n.contact_name AS n_contact_name, n.email AS n_email, n.phone AS n_phone, n.portal_url AS n_portal_url, n.notes AS n_notes, n.mastr_id AS n_id
       FROM grid_operators g LEFT JOIN grid_operator_notes n ON n.mastr_id = g.mastr_id WHERE g.mastr_id IN (${uniq.map(() => "?").join(", ")})`,
    )
    .bind(...uniq)
    .all<Record<string, string | number | null>>();
  for (const x of r.results) {
    out.set(String(x.mastr_id), {
      mastr_id: String(x.mastr_id),
      name: String(x.name),
      street: x.street as string | null,
      postal_code: x.postal_code as string | null,
      city: x.city as string | null,
      phone: x.phone as string | null,
      email: x.email as string | null,
      website: x.website as string | null,
      portal_url: x.portal_url as string | null,
      active: Number(x.active ?? 1),
      notes: x.n_id
        ? {
            contact_name: x.n_contact_name as string | null,
            email: x.n_email as string | null,
            phone: x.n_phone as string | null,
            portal_url: x.n_portal_url as string | null,
            notes: x.n_notes as string | null,
          }
        : null,
    });
  }
  return out;
}

/** Netzbetreiber-Angaben für das Kontaktfenster: Zuordnung + weitere Netzbetreiber in dieser PLZ. */
export async function contactGridInfo(
  db: D1Database,
  contact: { grid_operator_id: string | null; grid_operator_share: number | null; grid_operator_manual: number; plz: string | null; city: string | null },
) {
  const rows = contact.plz ? ((await loadPostalGrid(db, [contact.plz])).get(contact.plz) ?? []) : [];
  const whole = rows.filter((r) => r.place_key === "").sort((a, b) => b.share - a.share);
  const choice = chooseGridOperator(rows, contact.city);
  const ops = await loadGridOperators(db, [...(contact.grid_operator_id ? [contact.grid_operator_id] : []), ...whole.map((r) => r.mastr_id)]);
  return {
    operator: contact.grid_operator_id ? (ops.get(contact.grid_operator_id) ?? null) : null,
    share: contact.grid_operator_share,
    manual: contact.grid_operator_manual === 1,
    byPlace: !contact.grid_operator_manual && !!choice?.byPlace && choice.id === contact.grid_operator_id,
    inPostalCode: whole.map((r) => ({ mastr_id: r.mastr_id, name: ops.get(r.mastr_id)?.name ?? r.mastr_id, share: r.share, units: r.units })),
  };
}
