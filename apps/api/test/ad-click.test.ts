import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { adClickAt, parseLandingLead } from "../src/leads/landingpage.js";
import { adClickReceiverScript, adClickScript } from "../src/web/ad-click.js";

const SITE = "https://www.example.test";
const pubEnv = { ...env, WORKER_ROLE: "public", FORM_ALLOWED_ORIGINS: SITE, TURNSTILE_SITE_KEY: "site-key-test" };

describe("Werbe-Klick merken", () => {
  it("liefert das Website-Skript und baut es in die Formular-Seiten ein", async () => {
    const res = await createApp().request("/f/a.js", {}, pubEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    const js = await res.text();
    expect(js).toContain("hasConsent");
    expect(js).toContain('"mc-werbung"');
    // Skripte sind gültiges JavaScript
    expect(() => new Function(adClickScript())).not.toThrow();
    expect(() => new Function(adClickReceiverScript([SITE]))).not.toThrow();

    const page = await (await createApp().request("/f/anfrage?embed=1", {}, pubEnv)).text();
    expect(page).toContain("mc-ad-request");
    expect(page).toContain("mcAdMerge(cfg.tracking)");
    const energy = await (await createApp().request("/f/energiekonzept?embed=1", {}, pubEnv)).text();
    expect(energy).toContain("mc-ad-request");
  });

  it("übernimmt den gemerkten Klick aus dem Formular, die Adresse der Seite hat Vorrang", () => {
    const now = Date.now();
    const clickAt = String(now - 5 * 86_400_000);
    // Eingebettetes Formular: tracking mit stored/clickAt
    const a = parseLandingLead({ email: "a@example.test", tracking: { gclid: "Cj0abc_123", utm_source: "google", stored: "1", clickAt } }, { leadId: "L1" });
    expect(a.ok && a.lead.clickId).toBe("Cj0abc_123");
    expect(a.ok && a.lead.rawPayload).toMatchObject({ trackingStored: true, adClickAt: new Date(Number(clickAt)).toISOString() });

    // WordPress: Feld mc_ad, nur ohne eigene Kennung
    const wp = parseLandingLead({ email: "b@example.test", mc_ad: JSON.stringify({ fbclid: "IwAR1xyz", clickAt, stored: "1" }) }, { leadId: "L2" });
    expect(wp.ok && wp.lead.clickIdType).toBe("fbclid");
    expect(wp.ok && wp.lead.rawPayload).toMatchObject({ trackingStored: true });
    const own = parseLandingLead({ email: "c@example.test", gclid: "Cj0neu", mc_ad: JSON.stringify({ fbclid: "IwAR1xyz", stored: "1" }) }, { leadId: "L3" });
    expect(own.ok && own.lead.clickId).toBe("Cj0neu");
    expect(own.ok && (own.lead.rawPayload as Record<string, unknown>).trackingStored).toBeUndefined();

    // Kaputtes Feld wird ignoriert
    const bad = parseLandingLead({ email: "d@example.test", mc_ad: "{kaputt" }, { leadId: "L4" });
    expect(bad.ok && bad.lead.clickId).toBeNull();
  });

  it("prüft den Klick-Zeitpunkt", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(adClickAt(String(now - 86_400_000), now)).toBe("2026-12-26T12:00:00.000Z");
    expect(adClickAt(String(now + 3_600_000), now)).toBeNull();
    expect(adClickAt(String(now - 100 * 86_400_000), now)).toBeNull();
    expect(adClickAt("abc", now)).toBeNull();
  });
});
