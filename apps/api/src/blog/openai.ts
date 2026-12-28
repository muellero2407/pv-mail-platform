import type { Env } from "../env.js";
import { AiError, blogPrompt, blogSchema, parseBlogText, SYSTEM, type AiFetch, type TextInput, type TextResult } from "./text.js";

/**
 * OpenAI Responses API für die zweite Textvariante (geprüft 2026-12-28 gegen developers.openai.com/api/docs:
 * guides/structured-outputs, guides/error-codes, guides/your-data, models/gpt-6.1-terra).
 * store: false = Antwort wird nicht zum Abruf gespeichert; Missbrauchsprüfung bei OpenAI bis 30 Tage, kein Training.
 */
const ENDPOINT = "https://api.openai.com/v1/responses";
export const OPENAI_TEXT_MODEL = "gpt-6.1-terra";

interface Answer {
  status?: string;
  output?: { type?: string; content?: { type?: string; text?: string }[] }[];
}

export async function writeWithOpenAi(env: Env, fetchFn: AiFetch, input: TextInput): Promise<TextResult> {
  let res: Response;
  try {
    res = await fetchFn(ENDPOINT, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENAI_API_KEY ?? ""}` },
      body: JSON.stringify({
        model: env.OPENAI_TEXT_MODEL || OPENAI_TEXT_MODEL,
        store: false,
        input: [
          { role: "system", content: SYSTEM },
          { role: "user", content: blogPrompt(input) },
        ],
        reasoning: { effort: "low" },
        max_output_tokens: 8000,
        text: { format: { type: "json_schema", name: "blogbeitrag", strict: true, schema: { ...blogSchema(input.mode), additionalProperties: false } } },
      }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (err) {
    throw new AiError("ai_failed", err instanceof Error ? err.message : "Keine Verbindung");
  }
  if (!res.ok) {
    // Meldungen zum Schlüssel enthalten Teile davon: nicht weitergeben.
    if (res.status === 401 || res.status === 403) throw new AiError("ai_key", `HTTP ${res.status}`);
    const detail = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    throw new AiError(res.status === 429 || res.status === 402 ? "ai_quota" : "ai_failed", detail.slice(0, 300));
  }
  const data = (await res.json().catch(() => null)) as Answer | null;
  const text = (data?.output ?? [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .map((c) => (c.type === "output_text" ? (c.text ?? "") : ""))
    .join("");
  return parseBlogText(input.mode, text, data?.status);
}
