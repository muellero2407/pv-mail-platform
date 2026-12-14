/**
 * Kundenstimmen (Einstellungen → Kundenstimmen): z. B. Google-Rezensionen, die das Team von Hand übernimmt.
 * Im Newsletter-Baustein „Kundenstimme“ auswählbar; der Inhalt wird beim Auswählen in den Baustein kopiert
 * (spätere Änderungen an der Liste verändern bereits gestaltete oder versendete Mails nicht).
 */
export type TestimonialSource = "google" | "other";

export interface Testimonial {
  id: string;
  /** Name wie im Newsletter gezeigt (empfohlen verkürzt, z. B. „Michael S.“). */
  name: string;
  text: string;
  /** 1–5 Sterne oder null. */
  rating: number | null;
  /** JJJJ-MM-TT oder null. */
  date: string | null;
  source: TestimonialSource;
  /** Zusatz, z. B. „PV-Anlage mit Speicher“. */
  info: string;
  /** Einverständnis der Person liegt vor (nur Hinweis für das Team). */
  consent: boolean;
}

export const MAX_TESTIMONIALS = 100;
export const TESTIMONIAL_SOURCE_LABEL: Record<TestimonialSource, string> = { google: "Google-Bewertung", other: "Kundenstimme" };

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[ \t]+/g, " ").replace(/\r\n/g, "\n").trim().slice(0, max) : "");

/** „Michael Schmidt“ → „Michael S.“; einzelne Namen und Firmennamen mit Rechtsform bleiben. */
export function shortenName(name: string): string {
  const n = name.replace(/\s+/g, " ").trim();
  if (/\b(GmbH|AG|KG|UG|e\.\s?V\.|GbR|OHG|mbH|Co\.)\b/i.test(n)) return n;
  const parts = n.split(" ");
  if (parts.length < 2) return n;
  const last = parts[parts.length - 1]!;
  if (/^[A-ZÄÖÜ]\.$/.test(last)) return n;
  return `${parts.slice(0, -1).join(" ")} ${last.charAt(0).toUpperCase()}.`;
}

/** Prüft die ganze Liste; Fehlercode oder bereinigte Liste. */
export function cleanTestimonials(raw: unknown): { list: Testimonial[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "invalid" };
  if (raw.length > MAX_TESTIMONIALS) return { error: "too_many" };
  const out: Testimonial[] = [];
  const ids = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== "object") return { error: "invalid" };
    const o = r as Record<string, unknown>;
    const id = typeof o.id === "string" && /^[A-Za-z0-9_-]{4,40}$/.test(o.id) ? o.id : null;
    if (!id || ids.has(id)) return { error: "invalid" };
    ids.add(id);
    const text = clean(o.text, 1500);
    const name = clean(o.name, 80);
    if (!text) return { error: "text_missing" };
    if (!name) return { error: "name_missing" };
    const rating = typeof o.rating === "number" && Number.isInteger(o.rating) && o.rating >= 1 && o.rating <= 5 ? o.rating : null;
    const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
    out.push({ id, name, text, rating, date, source: o.source === "google" ? "google" : "other", info: clean(o.info, 100), consent: o.consent === true });
  }
  return { list: out };
}
