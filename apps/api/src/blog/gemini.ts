import type { Env } from "../env.js";
import { AiError, blogPrompt, blogSchema, parseBlogText, SYSTEM, type AiFetch, type TextInput, type TextResult } from "./text.js";

/**
 * Google Gemini, Interactions API (geprüft 2026-12-28 gegen aistudio.google.com/docs/interactions-overview,
 * /docs/image-generation, /docs/structured-output und /docs/pricing).
 * store: false = Google bewahrt Anfrage und Antwort nicht zum späteren Abruf auf.
 */
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const TEXT_MODEL = "gemini-helium";
export const IMAGE_MODEL = "gemini-nano-banana-3";

async function call(env: Env, fetchFn: AiFetch, body: Record<string, unknown>, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(ENDPOINT, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "", "api-revision": "2026-05-20" },
      body: JSON.stringify({ ...body, store: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AiError("ai_failed", err instanceof Error ? err.message : "Keine Verbindung");
  }
  if (res.ok) return res;
  const detail = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
  const message = detail.slice(0, 300);
  if (res.status === 401 || res.status === 403 || /api key/i.test(message)) throw new AiError("ai_key", message);
  if (res.status === 402 || res.status === 429) throw new AiError("ai_quota", message);
  throw new AiError("ai_failed", message);
}

interface Interaction {
  status?: string;
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
}

export async function writeWithGemini(env: Env, fetchFn: AiFetch, input: TextInput): Promise<TextResult> {
  const res = await call(
    env,
    fetchFn,
    {
      model: env.GEMINI_TEXT_MODEL || TEXT_MODEL,
      system_instruction: SYSTEM,
      input: blogPrompt(input),
      response_format: { type: "text", mime_type: "application/json", schema: blogSchema(input.mode) },
      generation_config: { thinking_level: "low", max_output_tokens: 8000 },
    },
    90_000,
  );
  const data = (await res.json().catch(() => null)) as Interaction | null;
  const text = (data?.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .map((c) => (c.type === "text" ? (c.text ?? "") : ""))
    .join("");
  return parseBlogText(input.mode, text, data?.status);
}

/** Ein Bild. Die Antwort (mehrere MB Base64) wird unverändert an den Browser durchgereicht: spart Rechenzeit im Worker. */
export function createBlogImage(env: Env, fetchFn: AiFetch, prompt: string): Promise<Response> {
  return call(
    env,
    fetchFn,
    {
      model: env.GEMINI_IMAGE_MODEL || IMAGE_MODEL,
      input: `Erstellen Sie ein realistisches, hochwertiges Foto im Querformat für den Blog eines deutschen Fachbetriebs für Photovoltaik und Haustechnik.
Motiv: ${prompt}
Vorgaben: natürliches Tageslicht, ruhiger Bildaufbau, typische Bauweise in Deutschland, technisch glaubwürdige Montage. Keine Menschen, keine Schrift, keine Logos oder Markennamen, keine Collage.`,
      response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "16:9", image_size: "1K" },
    },
    120_000,
  );
}
