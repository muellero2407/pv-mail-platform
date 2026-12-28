import type { AiStyle } from "@pv/shared";
import { AiError, parseAnswer, parseCheck, str, systemFor, type AiAnswer, type AiJob } from "./text.js";

/** KI-Entwürfe für Newsletter. Nur Stichworte bzw. Newsletter-Text gehen hinaus, nie Kontaktdaten. */
export interface SubjectIdea {
  subject: string;
  preheader: string;
}
export interface MailDraft extends SubjectIdea {
  headline: string;
  intro: string;
  sections: { heading: string; text: string }[];
  closing: string;
  button: string;
  check: string[];
}

const SUBJECT = str("Betreff, höchstens 50 Zeichen, konkret und ehrlich, ohne Großschrift und ohne Ausrufezeichen");
const PREHEADER = str("Vorschautext neben dem Betreff, höchstens 90 Zeichen, ergänzt den Betreff statt ihn zu wiederholen");
const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties) });

const COMMON = `Keine Platzhalter und keine geschweiften Klammern. Keine Links oder Internetadressen im Text.`;
const MEDIUM = "den E-Mail-Newsletter";
const WORDS: Record<AiStyle["length"], string> = { short: "70 bis 120", normal: "120 bis 220", long: "220 bis 350" };

const draft = (style: AiStyle) => `Schreiben Sie daraus einen Newsletter mit zusammen ${WORDS[style.length]} Wörtern.
Die Anrede steht schon da: Beginnen Sie direkt mit dem ersten Satz, ohne „Hallo“ oder „Guten Tag“. Keine Grußformel am Ende.
1 bis 3 Abschnitte. Texte als einfaches Markdown: Absätze, bei Bedarf eine kurze Liste oder **fett**, keine Überschriften im Text.
Der Newsletter hat genau einen Knopf. closing führt mit einem Satz darauf hin.
${COMMON}`;
const FROM_POST = `Die Vorlage ist ein Beitrag aus unserem Blog. Der Knopf führt zum ganzen Beitrag: Machen Sie neugierig und nennen Sie die zwei bis drei wichtigsten Punkte, statt alles zu wiederholen.`;

export function draftJob(source: string, fromPost: boolean, style: AiStyle): AiJob {
  return {
    system: systemFor(MEDIUM, style),
    prompt: `${draft(style)}${fromPost ? `\n${FROM_POST}` : ""}\n\n<vorlage>\n${source}\n</vorlage>`,
    schema: object({
      subject: SUBJECT,
      preheader: PREHEADER,
      headline: str("Überschrift im Newsletter, höchstens 60 Zeichen"),
      intro: str("Einstieg, zwei bis drei Sätze"),
      sections: { type: "array", description: "1 bis 3 Abschnitte", items: object({ heading: str("Zwischenüberschrift, höchstens 50 Zeichen"), text: str("Text des Abschnitts") }) },
      closing: str("Ein Satz, der zum Knopf hinführt"),
      button: str("Beschriftung des Knopfs, höchstens 25 Zeichen"),
      check: { type: "array", items: { type: "string" }, description: "Fachliche Aussagen, Zahlen und Zusagen, die der Betrieb vor dem Versand prüfen sollte, höchstens 5" },
    }),
  };
}

export function subjectsJob(text: string, current: string, style: AiStyle): AiJob {
  return {
    system: systemFor(MEDIUM, style),
    prompt: `Der Newsletter ist fertig. Schlagen Sie drei deutlich verschiedene Betreffzeilen vor, jeweils mit passendem Vorschautext: eine sachliche, eine als Frage, eine mit dem Nutzen für den Leser. Versprechen Sie nichts, was nicht im Text steht.
${COMMON}

<vorlage>
${current ? `Bisheriger Betreff: ${current}\n\n` : ""}${text}
</vorlage>`,
    schema: object({ ideas: { type: "array", description: "Genau 3 Vorschläge", items: object({ subject: SUBJECT, preheader: PREHEADER }) } }),
  };
}

export interface ImageIdeas {
  ideas: { motif: string; alt: string }[];
  products: string[];
}
/** Bildideen zum Newsletter und die darin genannten Produkte (für die Suche nach Herstellerbildern). */
export function imageIdeasJob(text: string, style: AiStyle): AiJob {
  return {
    system: systemFor(MEDIUM, style),
    prompt: `Der Newsletter ist fertig, es fehlt ein Bild. Schlagen Sie drei deutlich verschiedene Fotomotive vor, die zum Inhalt passen: echte, alltägliche Situationen an Haus, Dach oder Technikraum. Keine Menschen, keine Schrift, keine Marken, keine Collagen oder Symbolgrafiken.
Nennen Sie außerdem die Produkte und Hersteller, die ausdrücklich im Text stehen.

<vorlage>
${text}
</vorlage>`,
    schema: object({
      ideas: { type: "array", description: "Genau 3 Motive", items: object({ motif: str("Was auf dem Foto zu sehen ist, ein bis zwei Sätze"), alt: str("Bildbeschreibung für Blinde, höchstens 100 Zeichen") }) },
      products: { type: "array", items: { type: "string" }, description: "Hersteller und Produkt wie im Text, z. B. „my-PV AC ELWA 2“. Höchstens 5, keine allgemeinen Begriffe wie Heizstab. Leer, wenn keines genannt ist" },
    }),
  };
}

export const REWRITE = {
  shorter: "Kürzen Sie den Text auf etwa die Hälfte. Behalten Sie die wichtigste Aussage und alle konkreten Angaben.",
  simpler: "Schreiben Sie den Text einfacher: kurze Sätze, geläufige Wörter, Fachbegriffe vermeiden oder kurz erklären. Der Umfang bleibt ähnlich.",
  rephrase: "Formulieren Sie den Text deutlich anders, mit neuem Einstieg. Inhalt, Ton und Umfang bleiben gleich.",
} as const;
export type RewriteStyle = keyof typeof REWRITE;

export function rewriteJob(source: string, how: RewriteStyle, style: AiStyle): AiJob {
  return {
    system: systemFor(MEDIUM, style, true),
    prompt: `${REWRITE[how]}
Fügen Sie keine neuen Aussagen, Zahlen oder Versprechen hinzu. Behalten Sie die Anredeform der Vorlage (Sie oder du) bei.
Einfaches Markdown: Absätze, Listen und **fett** wie in der Vorlage, keine Überschriften.
Zeichen wie ⟦1⟧ sind Platzhalter und [Text](link-1) sind Links: Übernehmen Sie jeden genau einmal an passender Stelle, die Nummern unverändert.

<vorlage>
${source}
</vorlage>`,
    schema: object({ text: str("Der überarbeitete Text") }),
  };
}

export function parseRewrite(answer: AiAnswer): string {
  const v = parseAnswer(answer).text;
  const out = (typeof v === "string" ? v : "").replace(/[{}]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, 8000);
  if (!out) throw new AiError("ai_failed", "Antwort ohne Text");
  return out;
}

/** Platzhalter und Links aus der Antwort entfernen: beides setzt nur der Betrieb selbst. */
const text = (v: unknown, max: number) =>
  (typeof v === "string" ? v : "")
    .replace(/\{\{[^}]*\}\}|[{}]/g, "")
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, max);
const line = (v: unknown, max: number) => text(v, 1000).replace(/\s+/g, " ").slice(0, max).trim();
const items = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);

export function parseDraft(answer: AiAnswer): MailDraft {
  const p = parseAnswer(answer);
  const draft: MailDraft = {
    subject: line(p.subject, 120),
    preheader: line(p.preheader, 200),
    headline: line(p.headline, 120),
    intro: text(p.intro, 2000),
    sections: items(p.sections)
      .slice(0, 4)
      .map((s) => ({ heading: line(s.heading, 120), text: text(s.text, 3000) }))
      .filter((s) => s.text),
    closing: text(p.closing, 500),
    button: line(p.button, 40),
    check: parseCheck(p.check),
  };
  if (!draft.intro && !draft.sections.length) throw new AiError("ai_failed", "Antwort ohne Text");
  return draft;
}

export function parseImageIdeas(answer: AiAnswer): ImageIdeas {
  const p = parseAnswer(answer);
  const ideas = items(p.ideas)
    .map((x) => ({ motif: line(x.motif, 400), alt: line(x.alt, 150) }))
    .filter((x) => x.motif.length >= 10)
    .slice(0, 3);
  const products = [...new Set((Array.isArray(p.products) ? p.products : []).map((x) => line(x, 80)).filter(Boolean))].slice(0, 5);
  if (!ideas.length) throw new AiError("ai_failed", "Antwort ohne Bildideen");
  return { ideas, products };
}

export function parseSubjects(answer: AiAnswer): SubjectIdea[] {
  const ideas = items(parseAnswer(answer).ideas)
    .map((x) => ({ subject: line(x.subject, 120), preheader: line(x.preheader, 200) }))
    .filter((x) => x.subject)
    .slice(0, 3);
  if (!ideas.length) throw new AiError("ai_failed", "Antwort ohne Vorschläge");
  return ideas;
}
