import type { CrmAdapter } from "@pv/shared";
import type { Env } from "../env.js";
import { createPhotovateAdapter } from "./photovate.js";
import { CrmSync, type TickResult } from "./sync.js";

/** Ist der Photovate-Abgleich auf diesem Worker eingerichtet? */
export function photovateConfigured(env: Env): boolean {
  return env.WORKER_ROLE !== "public" && !!env.PHOTOVATE_REST_URL && !!env.PHOTOVATE_ANON_KEY && !!env.PHOTOVATE_API_TOKEN;
}

export function createPhotovateSync(env: Env, adapter?: CrmAdapter): CrmSync {
  return new CrmSync(env.DB, adapter ?? createPhotovateAdapter(env), {
    pageSize: positiveInt(env.SYNC_PAGE_SIZE, 250),
    maxSteps: positiveInt(env.SYNC_STEPS_PER_TICK, 1),
  });
}

/** Cron: eine Etappe des Photovate-Abgleichs. */
export async function runCrmTick(env: Env): Promise<TickResult | null> {
  if (!photovateConfigured(env)) return null;
  const result = await createPhotovateSync(env).tick("cron");
  if (result.action !== "idle") console.log("Photovate-Abgleich:", JSON.stringify(result));
  return result;
}

function positiveInt(v: string | undefined, fallback: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
