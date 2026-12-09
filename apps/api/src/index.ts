import { createApp } from "./app.js";
import { runCrmTick } from "./crm/run.js";
import type { Env } from "./env.js";

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runCrmTick(env).catch((e: unknown) => {
        console.error("Photovate-Abgleich fehlgeschlagen:", e instanceof Error ? e.message : String(e));
      }),
    );
  },
} satisfies ExportedHandler<Env>;
