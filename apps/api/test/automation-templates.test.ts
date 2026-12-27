import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { AUTOMATION_TEMPLATES, flattenSteps, type AutomationDefinition } from "@pv/shared";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}
const e = env as unknown as Env;

describe("Automations-Vorlagen", () => {
  it("legt jede Vorlage als Entwurf mit eigenen Mails an", async () => {
    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    for (const tpl of AUTOMATION_TEMPLATES) {
      const r = await app.request("/api/admin/automations/from-template", { method: "POST", headers: h, body: JSON.stringify({ templateId: tpl.id }) }, e);
      expect(r.status, tpl.id).toBe(201);
      const { id } = (await r.json()) as { id: string };
      const row = await e.DB.prepare(`SELECT status, trigger_type, trigger_config, definition FROM automations WHERE id = ?`).bind(id).first<{
        status: string;
        trigger_type: string;
        trigger_config: string;
        definition: string;
      }>();
      expect(row?.status).toBe("draft");
      expect(row?.trigger_type).toBe(tpl.trigger);
      const def = JSON.parse(row!.definition) as AutomationDefinition;
      const all = flattenSteps(def.steps);
      expect(all).toHaveLength(tpl.steps.length);
      const mails = await e.DB.prepare(`SELECT id, subject FROM campaigns WHERE automation_id = ?`).bind(id).all<{ id: string; subject: string }>();
      expect(mails.results).toHaveLength(tpl.emails.length);
      const own = new Set(mails.results.map((m) => m.id));
      for (const s of all) if (s.type === "email") expect(own.has(s.campaignId)).toBe(true);
      if (tpl.id === "eeg_end") expect(JSON.parse(row!.trigger_config).date).toMatchObject({ source: "eeg_end", amount: 13, unit: "months", direction: "before" });
      if (tpl.id === "birthday") expect(JSON.parse(row!.trigger_config).date).toMatchObject({ source: "birth_date", amount: 0, repeat: "yearly" });
      // Detailansicht lädt ohne Fehler (zeigt offene Punkte vor dem Aktivieren).
      expect((await app.request(`/api/admin/automations/${id}`, { headers: h }, e)).status).toBe(200);
    }
    const bad = await app.request("/api/admin/automations/from-template", { method: "POST", headers: h, body: JSON.stringify({ templateId: "nope" }) }, e);
    expect(bad.status).toBe(400);
  });
});
