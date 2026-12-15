/**
 * Bausteine „nur für bestimmte Empfänger“ beim Versand auswerten (Logik der Markierungen: packages/shared/src/audience.ts).
 */
import { applyAudience, blockAudiences, MAX_AUDIENCE_BLOCKS, type SegmentDefinition } from "@pv/shared";
import { conditionWhere, loadSegmentContext } from "../segments/query.js";

export type Audiences = Map<string, SegmentDefinition>;

export function audiencesOf(designJson: string | null | undefined): Audiences {
  const all = blockAudiences(designJson ?? null);
  return new Map([...all].slice(0, MAX_AUDIENCE_BLOCKS));
}

/** Für jede Kontakt-ID: Bausteine, deren Bedingung erfüllt ist (eine Abfrage je Bedingung). */
export async function visibleBlocks(db: D1Database, audiences: Audiences, contactIds: string[]): Promise<Map<string, Set<string>>> {
  const ids = [...new Set(contactIds.filter(Boolean))];
  const out = new Map(ids.map((id) => [id, new Set<string>()]));
  if (!ids.length || !audiences.size) return out;
  for (const [blockId, def] of audiences) {
    const w = conditionWhere(def, await loadSegmentContext(db, def));
    const rows = await db
      .prepare(`SELECT c.id FROM contacts c WHERE c.id IN (${ids.map(() => "?").join(",")}) AND (${w.sql})`)
      .bind(...ids, ...w.params)
      .all<{ id: string }>();
    for (const r of rows.results) out.get(r.id)?.add(blockId);
  }
  return out;
}

/**
 * HTML/Text für einen Empfänger zuschneiden. Ohne Kontakt (z. B. Testmail an eine fremde Adresse) bleiben alle Teile stehen,
 * damit das Team den ganzen Inhalt prüfen kann.
 */
export function forRecipient(content: string, audiences: Audiences, visible: Set<string> | null): string {
  if (!audiences.size) return applyAudience(content, () => true);
  if (!visible) return applyAudience(content, null);
  // Bausteine ohne (gültige) Bedingung sind immer sichtbar.
  return applyAudience(content, (id) => !audiences.has(id) || visible.has(id));
}

/** Ein Kontakt: sichtbare Bausteine (null = kein Kontakt bekannt). */
export async function visibleFor(db: D1Database, audiences: Audiences, contactId: string | null | undefined): Promise<Set<string> | null> {
  if (!contactId) return null;
  return (await visibleBlocks(db, audiences, [contactId])).get(contactId) ?? new Set();
}
