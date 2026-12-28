import { normalizeAiSettings, type AiProvider, type AiSettings, type AiStyle } from "@pv/shared";
import type { Env } from "../env.js";
import type { AppDeps } from "../types.js";
import { askGemini } from "./gemini.js";
import { askOpenAi } from "./openai.js";
import { DAILY_LIMIT, type AiAnswer, type AiJob } from "./text.js";

/** Zählt den Aufruf und lehnt ab, wenn das Tageslimit erreicht ist (Kostenbremse, gemeinsam für Blog und Newsletter). */
export async function countUse(db: D1Database, kind: "text" | "image"): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO blog_ai_usage (day, kind, n) VALUES (?, ?, 1)
       ON CONFLICT(day, kind) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
    )
    .bind(new Date().toISOString().slice(0, 10), kind, DAILY_LIMIT[kind])
    .first<{ n: number }>();
  return !!row;
}

export async function loadAiSettings(db: D1Database): Promise<AiSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'ai_text'`).first<{ value: string }>();
  try {
    return normalizeAiSettings(row ? JSON.parse(row.value) : null);
  } catch {
    return normalizeAiSettings(null);
  }
}
export async function saveAiSettings(db: D1Database, s: AiSettings, by: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('ai_text', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(s), new Date().toISOString(), by)
    .run();
}

export const providerOf = (v: unknown): AiProvider => (v === "chatgpt" ? "chatgpt" : "gemini");
export const hasKey = (env: Env, p: AiProvider) => !!(p === "chatgpt" ? env.OPENAI_API_KEY : env.GEMINI_API_KEY);

/** Fragt den Anbieter mit eingestelltem Modell und Schreibstil. */
export async function askAi(env: Env, deps: AppDeps, provider: AiProvider, build: (style: AiStyle) => AiJob): Promise<AiAnswer> {
  const { models, style } = await loadAiSettings(env.DB);
  const job = build(style);
  const model = models[provider];
  const direct = (i: string, init?: RequestInit) => fetch(i, init);
  return provider === "chatgpt" ? askOpenAi(env, deps.openaiFetch ?? direct, job, model) : askGemini(env, deps.geminiFetch ?? direct, job, model);
}
