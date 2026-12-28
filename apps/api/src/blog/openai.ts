import type { Env } from "../env.js";
import { AiError, type AiAnswer, type AiFetch, type AiJob } from "./text.js";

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

/** strict: true verlangt additionalProperties: false in jedem Objekt des Schemas. */
function strictSchema(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strictSchema);
  if (!v || typeof v !== "object") return v;
  const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strictSchema(x)]));
  return o.type === "object" ? { ...o, additionalProperties: false } : o;
}

export async function askOpenAi(env: Env, fetchFn: AiFetch, job: AiJob): Promise<AiAnswer> {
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
          { role: "system", content: job.system },
          { role: "user", content: job.prompt },
        ],
        reasoning: { effort: "low" },
        max_output_tokens: 8000,
        text: { format: { type: "json_schema", name: "entwurf", strict: true, schema: strictSchema(job.schema) } },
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
  return { text, status: data?.status };
}
