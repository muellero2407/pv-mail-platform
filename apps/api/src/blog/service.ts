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

export type AiProvider = "gemini" | "chatgpt";
export const providerOf = (v: unknown): AiProvider => (v === "chatgpt" ? "chatgpt" : "gemini");
export const hasKey = (env: Env, p: AiProvider) => !!(p === "chatgpt" ? env.OPENAI_API_KEY : env.GEMINI_API_KEY);

export function askAi(env: Env, deps: AppDeps, provider: AiProvider, job: AiJob): Promise<AiAnswer> {
  const direct = (i: string, init?: RequestInit) => fetch(i, init);
  return provider === "chatgpt" ? askOpenAi(env, deps.openaiFetch ?? direct, job) : askGemini(env, deps.geminiFetch ?? direct, job);
}
