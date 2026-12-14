import { describe, expect, it } from "vitest";
import { abGroupSize, decideAbWinner, normalizeAbConfig } from "../src/abtest.js";

describe("A/B-Test", () => {
  it("bereinigt Einstellungen und begrenzt Werte", () => {
    expect(normalizeAbConfig(null)).toBeNull();
    expect(normalizeAbConfig({ subjectB: "  Neu  ", percent: 90, hours: 0, metric: "x" })).toEqual({ subjectB: "Neu", preheaderB: "", percent: 50, hours: 1, metric: "clicks" });
  });
  it("Testgruppen: Hälfte des Anteils je Variante", () => {
    expect(abGroupSize(2104, 20)).toBe(210);
    expect(abGroupSize(3, 10)).toBe(1);
  });
  it("B gewinnt nur mit Vorsprung, sonst A", () => {
    const v = (reached: number, clicked: number) => ({ sent: reached, reached, opened: 0, clicked });
    expect(decideAbWinner(v(200, 10), v(200, 14), "clicks").winner).toBe("b"); // 5 % vs 7 %
    expect(decideAbWinner(v(200, 10), v(200, 11), "clicks").winner).toBe("a"); // 0,5 Punkte → zu knapp
    expect(decideAbWinner(v(200, 12), v(200, 10), "clicks").winner).toBe("a");
    expect(decideAbWinner(v(0, 0), v(0, 0), "clicks").reason).toMatch(/zu knapp/);
  });
});
