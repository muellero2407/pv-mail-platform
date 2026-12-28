import { describe, expect, it } from "vitest";
import { AI_MODELS, AI_RULES_MAX, isExpensive, normalizeAiSettings } from "../src/index.js";

describe("KI-Texte: Einstellungen", () => {
  it("warnt bei teuren Modellen, nie bei der Vorgabe", () => {
    expect(Object.values(AI_MODELS).flat().filter(isExpensive).map((m) => m.id)).toEqual(["gemini-4-neon", "gemini-4-carbon", "gpt-6.3-astra"]);
    for (const list of Object.values(AI_MODELS)) expect(isExpensive(list[0]!)).toBe(false);
  });

  it("füllt Vorgaben auf und verwirft Unbekanntes", () => {
    const def = normalizeAiSettings(null);
    expect(def).toEqual({ models: { gemini: "gemini-helium", chatgpt: "gpt-6.1-terra" }, style: { address: "sie", tone: "friendly", length: "normal", rules: "", sample: "" } });
    expect(normalizeAiSettings({ models: { gemini: "gpt-6-luna", chatgpt: 5 }, style: { address: "ihr", tone: "toString", length: null, rules: 1 } })).toEqual(def);
    const s = normalizeAiSettings({ models: { chatgpt: "gpt-6.2-sol" }, style: { address: "du", length: "short", rules: ` ${"x".repeat(5000)}` } });
    expect(s).toMatchObject({ models: { gemini: "gemini-helium", chatgpt: "gpt-6.2-sol" }, style: { address: "du", length: "short" } });
    expect(s.style.rules).toHaveLength(AI_RULES_MAX);
  });
});
