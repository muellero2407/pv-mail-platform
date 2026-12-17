import { describe, expect, it } from "vitest";
import {
  computeEnergyPersona,
  energyAnswerLabels,
  energyInterests,
  evaluateEnergyConcept,
  MAX_TIER1,
  normalizeEnergyAnswers,
  visibleEnergyScreens,
} from "../src/energy-concept.js";

const full = {
  building_type: "single_family", current_situation: "first_pv", q_autarky: 5, q_backup: 4, backup_scope: "important_appliances",
  q_roof: 4, sizing_strategy: "future_demand", q_economy: 4, q_storage: 5, storage_functions: ["night_use", "backup_reserve"],
  q_innovation: 3, manufacturers: ["no_preference"], q_ems: 4, q_dynamic: 3, q_monitoring: 4, q_sustainability: 3, q_quality: 5,
  q_future: 4, q_comfort: 4, investment_strategy: "quality_security", annual_consumption: "5000_10000",
  technologies: { ev: "planned", wallbox: "planned", heat_pump: "present", air_conditioning: "none" },
  timeframe: "6m", pref_focus: "understandable_security", pref_decision: "guarantees_partner", pref_report: "personal_meeting",
};

describe("Energiekonzept", () => {
  it("prüft Antworten: Unbekanntes fällt weg, Folgefragen nur mit erfüllter Bedingung, exklusive Auswahl", () => {
    const a = normalizeEnergyAnswers({
      q_autarky: 7, q_backup: 2, backup_scope: "whole_house", building_type: "castle", pref_focus: "unknown", q_economy: "unknown",
      q_innovation: 4, manufacturers: ["sma", "no_preference", "x"], technologies: { ev: "planned", foo: "present", wallbox: "maybe" }, extra: 1,
    });
    expect(a).toEqual({ q_backup: 2, q_innovation: 4, manufacturers: ["no_preference"], technologies: { ev: "planned" }, pref_focus: "unknown", q_economy: "unknown" });
    expect(visibleEnergyScreens({ q_backup: 5 }).some((s) => s.id === "backup_scope")).toBe(true);
    expect(visibleEnergyScreens({ q_backup: 3 }).some((s) => s.id === "backup_scope")).toBe(false);
  });

  it("Ergebnis: Profil, höchstens fünf besonders wichtige Empfehlungen, Zusammenfassung ohne Zahlenversprechen", () => {
    const a = normalizeEnergyAnswers(full);
    const r = evaluateEnergyConcept(a);
    expect(r.profile.autarky).toBe(100);
    expect(r.recommendations.filter((x) => x.tier === 1).length).toBe(MAX_TIER1);
    expect(r.recommendations.map((x) => x.id)).toContain("pv_surplus_charging");
    const words = r.summary.split(/\s+/).length;
    expect(words).toBeGreaterThan(60);
    expect(words).toBeLessThan(170);
    expect(r.summary).not.toMatch(/\d+\s*(€|Euro|kWp|%)/);
    expect(energyInterests(a, r.recommendations)).toEqual(["Photovoltaik", "Stromspeicher", "Wallbox", "Wärmepumpe", "Notstrom"]);
    const labels = Object.fromEntries(energyAnswerLabels(a));
    expect(labels["Unabhängigkeit"]).toBe("Sehr wichtig");
    expect(labels["Vorhanden/geplant"]).toBe("Elektrofahrzeug (geplant), Wallbox (geplant), Wärmepumpe (vorhanden)");
  });

  it("Beratungstyp: 60/40-Gewichtung, Mischtyp und keine Zuordnung bei zu wenig Angaben", () => {
    const p = computeEnergyPersona(normalizeEnergyAnswers(full));
    expect(p.primary).toBe("C");
    expect(p.confidence).toBe(1);
    expect(p.preference).toMatchObject({ A: 0, B: 33, C: 67, D: 0 });

    const analytic = computeEnergyPersona(normalizeEnergyAnswers({ ...full, pref_focus: "technical_facts", pref_decision: "calculations", pref_report: "detailed_docs", q_monitoring: 5 }));
    expect(analytic.primary).toBe("D");

    const few = computeEnergyPersona(normalizeEnergyAnswers({ q_autarky: 5, pref_focus: "unknown" }));
    expect(few.status).toBe("insufficient");
    expect(few.primary).toBeNull();
    // „Weiß ich noch nicht“ wird nicht bestraft: verändert die Werte nicht
    const withUnknown = computeEnergyPersona(normalizeEnergyAnswers({ ...full, q_economy: "unknown" }));
    const without = computeEnergyPersona(normalizeEnergyAnswers({ ...full, q_economy: undefined }));
    expect(withUnknown.scores).toEqual(without.scores);
  });
});
