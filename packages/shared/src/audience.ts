/**
 * Inhalte nur für bestimmte Empfänger: Ein Baustein im Newsletter kann eine Bedingung tragen (gleiche Regeln
 * wie Zielgruppen). Der Editor umschließt seinen HTML-/Text-Teil mit <!--pv-if:ID--> … <!--/pv-if:ID-->;
 * beim Versand bleibt der Teil nur stehen, wenn der Empfänger die Bedingung erfüllt.
 */
import { normalizeSegment, type SegmentDefinition } from "./segments.js";

export const AUDIENCE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const BLOCK_RE = /<!--pv-if:([A-Za-z0-9_-]{1,40})-->([\s\S]*?)<!--\/pv-if:\1-->/g;
const MARKER_RE = /<!--\/?pv-if:[A-Za-z0-9_-]{1,40}-->/g;

export const audienceStart = (id: string) => `<!--pv-if:${id}-->`;
export const audienceEnd = (id: string) => `<!--/pv-if:${id}-->`;

/**
 * Lässt nur sichtbare Teile stehen und entfernt alle Markierungen.
 * `visible` = null: alle Teile zeigen (z. B. Testmail an eine unbekannte Adresse, Vorschau mit Beispieldaten).
 */
export function applyAudience(content: string, visible: ((id: string) => boolean) | null): string {
  const out = content.replace(BLOCK_RE, (_all, id: string, inner: string) => (visible === null || visible(id) ? inner : ""));
  return out.replace(MARKER_RE, "").replace(/\n{3,}/g, "\n\n");
}

/** Bedingungen der Bausteine aus design_json (nur Bausteine mit mindestens einer Regel). */
export function blockAudiences(design: unknown): Map<string, SegmentDefinition> {
  const out = new Map<string, SegmentDefinition>();
  let d = design;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return out;
    }
  }
  const blocks = d && typeof d === "object" && Array.isArray((d as { blocks?: unknown }).blocks) ? (d as { blocks: unknown[] }).blocks : [];
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    const { id, audience } = b as { id?: unknown; audience?: unknown };
    if (typeof id !== "string" || !AUDIENCE_ID.test(id) || !audience) continue;
    const def = normalizeSegment(audience);
    if (def.rules.length) out.set(id, def);
  }
  return out;
}

/** Höchstzahl Bausteine mit Bedingung je Mail (jede Bedingung = eine Abfrage je Versandpäckchen). */
export const MAX_AUDIENCE_BLOCKS = 10;
