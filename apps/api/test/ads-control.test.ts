import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { planChange, type LiveCampaign } from "../src/ads/control.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
let saJson: string;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  const sa = await generateKeyPair("RS256", { extractable: true });
  saJson = JSON.stringify({ type: "service_account", client_email: "mc@projekt.iam.gserviceaccount.com", private_key: await exportPKCS8(sa.privateKey), token_uri: "https://oauth2.googleapis.com/token" });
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

const sp = (s: string) => s.replace(/\s/g, " ");

interface Seen {
  url: string;
  init?: RequestInit;
}

/** Zustandsbehaftete Fake-Plattformen: Google-Kampagne 222 (gemeinsames Budget), Meta-Kampagne 888999. */
function fakePlatforms(seen: Seen[]) {
  const state = { gStatus: "ENABLED", gBudget: 20_000_000, mStatus: "ACTIVE", mBudget: 1500 };
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    seen.push({ url, init });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "g-token" });
    if (url.includes("/customers/9876543210/googleAds:search")) {
      const q = (JSON.parse(String(init?.body)) as { query: string }).query;
      expect(q).toContain("campaign.id = 222");
      return json({
        results: [
          {
            campaign: { resourceName: "customers/9876543210/campaigns/222", name: "PV Suche", status: state.gStatus, campaignBudget: "customers/9876543210/campaignBudgets/55" },
            campaignBudget: { resourceName: "customers/9876543210/campaignBudgets/55", amountMicros: String(state.gBudget), explicitlyShared: true, referenceCount: "2", period: "DAILY" },
          },
        ],
      });
    }
    if (url.includes("/customers/9876543210/campaigns:mutate") || url.includes("/customers/9876543210/campaignBudgets:mutate")) {
      const b = JSON.parse(String(init?.body)) as { operations: { update: { status?: string; amountMicros?: number }; updateMask: string }[]; validateOnly?: boolean };
      const op = b.operations[0]!;
      if (op.update.amountMicros !== undefined && op.update.amountMicros > 900_000_000)
        return json({ error: { status: "INVALID_ARGUMENT", message: "Request contains an invalid argument.", details: [{ errors: [{ message: "Budget zu hoch." }] }] } }, 400);
      if (!b.validateOnly) {
        if (op.updateMask === "status") state.gStatus = op.update.status!;
        if (op.updateMask === "amount_micros") state.gBudget = op.update.amountMicros!;
      }
      return json({ results: b.validateOnly ? [] : [{ resourceName: "x" }] });
    }
    if (url.startsWith("https://graph.facebook.com/v27.0/888999")) {
      if (!init?.method || init.method === "GET")
        return json({ id: "888999", name: "Wärmepumpe Leads", account_id: "555666777", status: state.mStatus, effective_status: state.mStatus, daily_budget: String(state.mBudget) });
      const form = new URLSearchParams(String(init.body));
      if (form.get("execution_options") === null) {
        if (form.get("status")) state.mStatus = form.get("status")!;
        if (form.get("daily_budget")) state.mBudget = Number(form.get("daily_budget"));
      }
      return json({ success: true });
    }
    return json({ error: { message: "unbekannt" } }, 404);
  };
  return { state, fetchFn };
}

describe("Werbe-Cockpit: Steuerung", () => {
  it("pausiert und ändert Budgets nur nach Prüfung und Bestätigung", async () => {
    const seen: Seen[] = [];
    const { state, fetchFn } = fakePlatforms(seen);
    const app = createApp({ accessKeys: () => keys, adsFetch: fetchFn });
    const e = { ...env, META_ADS_ACCESS_TOKEN: "m-token", GOOGLE_ADS_SERVICE_ACCOUNT: saJson } as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);

    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    for (const [id, platform, ext, cid] of [
      ["acc-g-ctl", "google_ads", "9876543210", "222"],
      ["acc-m-ctl", "meta", "555666777", "888999"],
    ] as const) {
      await env.DB.prepare(`INSERT INTO ad_accounts (id, platform, external_id, name, currency, active, created_at, updated_at) VALUES (?, ?, ?, ?, 'EUR', 1, ?, ?)`)
        .bind(id, platform, ext, `Konto ${platform}`, now, now)
        .run();
      await env.DB.prepare(
        `INSERT INTO ad_campaign_stats (id, ad_account_id, platform, campaign_id, campaign_name, campaign_status, date, fetched_at) VALUES (?, ?, ?, ?, 'K', 'aktiv', ?, ?)`,
      )
        .bind(`st-${id}`, id, platform, cid, today, now)
        .run();
    }

    // Live lesen
    const live = (await (await call("/ads/campaigns/google_ads/222")).json()) as { live: LiveCampaign };
    expect(live.live.status).toBe("active");
    expect(live.live.budget).toMatchObject({ kind: "daily", amount: 20, shared: true, sharedCount: 2 });
    expect((await call("/ads/campaigns/google_ads/12x")).status).toBe(400);
    expect((await call("/ads/campaigns/google_ads/333")).status).toBe(404);

    // Prüfen ändert nichts (validateOnly) und liefert Hinweise
    const pv = await call("/ads/campaigns/google_ads/222/preview", "POST", { action: "budget", dailyBudget: 35 });
    expect(pv.status).toBe(200);
    const preview = (await pv.json()) as { token: string; change: { from: string; to: string; warnings: string[] } };
    expect(sp(preview.change.from)).toBe("20,00 €");
    expect(sp(preview.change.to)).toBe("35,00 €");
    expect(preview.change.warnings.join(" ")).toContain("alle 2 Kampagnen");
    expect(preview.change.warnings.join(" ")).toContain("75 %");
    expect(state.gBudget).toBe(20_000_000);
    const mutateReq = seen.find((s) => s.url.endsWith("campaignBudgets:mutate"))!;
    expect(JSON.parse(String(mutateReq.init?.body))).toEqual({
      operations: [{ update: { resourceName: "customers/9876543210/campaignBudgets/55", amountMicros: 35_000_000 }, updateMask: "amount_micros" }],
      validateOnly: true,
    });

    // Ohne Bestätigung nichts; mit Bestätigung genau einmal
    expect((await call("/ads/changes/apply", "POST", { token: preview.token })).status).toBe(400);
    expect((await call("/ads/changes/apply", "POST", { token: `${preview.token}x`, confirm: true })).status).toBe(400);
    expect((await call("/ads/changes/apply", "POST", { token: preview.token, confirm: true })).status).toBe(200);
    expect(state.gBudget).toBe(35_000_000);
    expect((await call("/ads/changes/apply", "POST", { token: preview.token, confirm: true })).status).toBe(409);

    // Plattform lehnt ab → Fehlertext aus details
    const tooHigh = await call("/ads/campaigns/google_ads/222/preview", "POST", { action: "budget", dailyBudget: 950 });
    expect(tooHigh.status).toBe(400);
    expect(((await tooHigh.json()) as { message: string }).message).toContain("Budget zu hoch.");

    // Pausieren; zwischen Prüfen und Ausführen anderweitig geändert → Abbruch
    const p1 = (await (await call("/ads/campaigns/google_ads/222/preview", "POST", { action: "pause" })).json()) as { token: string };
    state.gStatus = "PAUSED";
    const stale = await call("/ads/changes/apply", "POST", { token: p1.token, confirm: true });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe("state_changed");
    expect((await call("/ads/campaigns/google_ads/222/preview", "POST", { action: "pause" })).status).toBe(409);
    const en = (await (await call("/ads/campaigns/google_ads/222/preview", "POST", { action: "enable" })).json()) as { token: string };
    expect((await call("/ads/changes/apply", "POST", { token: en.token, confirm: true })).status).toBe(200);
    expect(state.gStatus).toBe("ENABLED");
    const statusReq = seen.filter((s) => s.url.endsWith("campaigns:mutate")).pop()!;
    expect(JSON.parse(String(statusReq.init?.body))).toEqual({ operations: [{ update: { resourceName: "customers/9876543210/campaigns/222", status: "ENABLED" }, updateMask: "status" }] });

    // Meta: Budget in Cent, validate_only beim Prüfen
    const mp = (await (await call("/ads/campaigns/meta/888999/preview", "POST", { action: "budget", dailyBudget: 12.5 })).json()) as { token: string; change: { from: string } };
    expect(sp(mp.change.from)).toBe("15,00 €");
    const metaCheck = new URLSearchParams(String(seen.filter((s) => s.init?.method === "POST" && s.url.includes("888999")).pop()!.init!.body));
    expect(metaCheck.get("execution_options")).toBe('["validate_only"]');
    expect(metaCheck.get("daily_budget")).toBe("1250");
    expect(state.mBudget).toBe(1500);
    expect((await call("/ads/changes/apply", "POST", { token: mp.token, confirm: true })).status).toBe(200);
    expect(state.mBudget).toBe(1250);
    const mpause = (await (await call("/ads/campaigns/meta/888999/preview", "POST", { action: "pause" })).json()) as { token: string };
    expect((await call("/ads/changes/apply", "POST", { token: mpause.token, confirm: true })).status).toBe(200);
    expect(state.mStatus).toBe("PAUSED");

    // Protokoll
    const log = (await (await call("/ads/changes")).json()) as { items: { action: string; status: string; old_value: string; new_value: string; requested_by: string }[] };
    const done = log.items.filter((i) => i.status === "done");
    expect(done.length).toBeGreaterThanOrEqual(4);
    expect(done.some((i) => i.action === "budget" && sp(i.old_value) === "15,00 €" && sp(i.new_value) === "12,50 €" && i.requested_by === "team@example.test")).toBe(true);
    expect(log.items.some((i) => i.status === "failed")).toBe(true);
  });

  it("lehnt unpassende Budget-Änderungen ab", () => {
    const base: LiveCampaign = {
      platform: "meta",
      accountId: "a",
      campaignId: "1",
      name: "x",
      status: "active",
      statusLabel: "aktiv",
      currency: "EUR",
      budget: { kind: "adset", amount: null, resource: null, shared: false, sharedCount: 1 },
    };
    expect(() => planChange(base, "budget", 10)).toThrow(/Anzeigengruppen/);
    const daily = { ...base, budget: { ...base.budget, kind: "daily" as const, amount: 10 } };
    expect(() => planChange(daily, "budget", 0)).toThrow();
    expect(() => planChange(daily, "budget", 10.001)).toThrow(/bereits/);
    expect(() => planChange(daily, "enable")).toThrow(/nicht pausiert/);
    expect(planChange(daily, "budget", 10.555).newMicros).toBe(10_560_000);
  });
});
