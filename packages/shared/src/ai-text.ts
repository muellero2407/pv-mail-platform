/** KI-Texte für Blog und Newsletter: wählbare Modelle und Schreibstil (Einstellungen → KI-Texte). */
export type AiProvider = "gemini" | "chatgpt";
export interface AiModel {
  id: string;
  label: string;
  hint: string;
  /** Geschätzte US-Cent je Text (rund 1.500 Token hinein, 3.000 heraus). */
  cents: number;
}

/** Erstes Modell = Vorgabe. Preise und Kennungen geprüft 2026-12-28 (aistudio.google.com/docs/pricing, developers.openai.com/api/docs/pricing). */
export const AI_MODELS: Record<AiProvider, AiModel[]> = {
  gemini: [
    { id: "gemini-helium", label: "Gemini Helium", hint: "schnell und günstig, empfohlen", cents: 2.5 },
    { id: "gemini-4-neon", label: "Gemini Neon", hint: "stärker, für anspruchsvolle Themen", cents: 5 },
    { id: "gemini-4-carbon", label: "Gemini Carbon", hint: "Googles stärkstes Modell", cents: 7 },
  ],
  chatgpt: [
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", hint: "klares, natürliches Schreiben, empfohlen", cents: 2 },
    { id: "gpt-6-luna", label: "GPT-6 Luna", hint: "am günstigsten, für einfache Texte", cents: 0.2 },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", hint: "stärker, für anspruchsvolle Themen", cents: 3.5 },
    { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", hint: "OpenAIs stärkstes Modell, am teuersten", cents: 13 },
  ],
};

/** Ab hier warnt die Einstellungsseite deutlich vor den Kosten. */
export const isExpensive = (m: AiModel) => m.cents >= 5;
/** Höchstzahl KI-Texte je Tag, Blog und Newsletter zusammen (Kostenbremse). */
export const AI_TEXTS_PER_DAY = 60;

export const AI_ADDRESS = { sie: "Sie", du: "Du" } as const;
export const AI_TONE = { factual: "Sachlich", friendly: "Freundlich", casual: "Locker" } as const;
export const AI_LENGTH = { short: "Kurz", normal: "Normal", long: "Ausführlich" } as const;
export const AI_RULES_MAX = 1500;
export const AI_SAMPLE_MAX = 4000;

export interface AiStyle {
  address: keyof typeof AI_ADDRESS;
  tone: keyof typeof AI_TONE;
  length: keyof typeof AI_LENGTH;
  /** Eigene Vorgaben zu Wortwahl und Stil. */
  rules: string;
  /** Beispieltext, an dessen Klang sich die KI orientiert. */
  sample: string;
}
export interface AiSettings {
  models: Record<AiProvider, string>;
  style: AiStyle;
}

const pick = <T extends string>(v: unknown, allowed: Record<T, unknown>, def: T): T => (typeof v === "string" && Object.hasOwn(allowed, v) ? (v as T) : def);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");
const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;

/** Unbekanntes (z. B. ein nicht mehr angebotenes Modell) fällt auf die Vorgabe zurück. */
export function normalizeAiSettings(raw: unknown): AiSettings {
  const { models, style } = obj(raw);
  const m = obj(models);
  const s = obj(style);
  const model = (p: AiProvider) => (AI_MODELS[p].find((x) => x.id === m[p]) ?? AI_MODELS[p][0]!).id;
  return {
    models: { gemini: model("gemini"), chatgpt: model("chatgpt") },
    style: {
      address: pick(s.address, AI_ADDRESS, "sie"),
      tone: pick(s.tone, AI_TONE, "friendly"),
      length: pick(s.length, AI_LENGTH, "normal"),
      rules: text(s.rules, AI_RULES_MAX),
      sample: text(s.sample, AI_SAMPLE_MAX),
    },
  };
}
