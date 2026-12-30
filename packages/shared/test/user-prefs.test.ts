import { describe, expect, it } from "vitest";
import { isAway, isQuiet, normalizeUserPrefs, withWaSignature } from "../src/user-prefs.js";

describe("persönliche Einstellungen", () => {
  it("normalisiert und setzt Standardwerte", () => {
    const p = normalizeUserPrefs({ leadMail: true, leadSources: ["meta_ads", "x"], leadMaxKm: 49.6, awayFrom: "2027-01-10", awayUntil: "2027-01-03", deputy: " Kollege@Firma.de ", digestHour: 3, waQuickReplies: ["a", "a", " b "] });
    expect(p.leadMail).toBe(true);
    expect(p.leadSources).toEqual(["meta_ads"]);
    expect(p.leadMaxKm).toBe(50);
    expect([p.awayFrom, p.awayUntil]).toEqual(["2027-01-03", "2027-01-10"]);
    expect(p.deputy).toBe("kollege@firma.de");
    expect(p.digestHour).toBe(5);
    expect(p.waQuickReplies).toEqual(["a", "b"]);
    expect(p.hotMail).toBe(false);
    expect(p.waMessageMail).toBe(true);
  });

  it("erkennt Abwesenheit und Ruhezeit in Berliner Zeit", () => {
    const p = normalizeUserPrefs({ awayFrom: "2027-01-04", awayUntil: "2027-01-08", quietEnabled: true, quietStart: "18:00", quietEnd: "07:00", quietWeekends: true });
    expect(isAway(p, new Date("2027-01-08T22:30:00Z"))).toBe(true); // 23:30 Berlin, noch am 8.
    expect(isAway(p, new Date("2027-01-08T23:30:00Z"))).toBe(false); // 00:30 am 9.
    expect(isQuiet(p, new Date("2027-01-05T17:30:00Z"))).toBe(true); // Di 18:30
    expect(isQuiet(p, new Date("2027-01-05T06:30:00Z"))).toBe(false); // Di 07:30
    expect(isQuiet(p, new Date("2027-01-09T11:00:00Z"))).toBe(true); // Samstag
    expect(isQuiet(normalizeUserPrefs({}), new Date("2027-01-09T11:00:00Z"))).toBe(false); // ohne Ruhezeit nie
  });

  it("hängt die Unterschrift einmal an", () => {
    expect(withWaSignature("Hallo", "Sabine")).toBe("Hallo\n\n– Sabine");
    expect(withWaSignature("Hallo\n\n– Sabine", "Sabine")).toBe("Hallo\n\n– Sabine");
  });
});
