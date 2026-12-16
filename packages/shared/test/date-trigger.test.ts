import { describe, expect, it } from "vitest";
import {
  addMonths,
  describeDateTrigger,
  eegEndDate,
  monthDayKeys,
  nextTriggerDay,
  normalizeDateTrigger,
  normalizeTriggerConfig,
  sourceDatesFor,
  triggerDayFor,
} from "../src/index.js";

describe("Stichtag-Rechnung", () => {
  it("Monate kürzen aufs Monatsende", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-03-31", -1)).toBe("2024-02-29");
    expect(addMonths("2026-12-15", 12)).toBe("2027-12-15");
  });

  it("12 Monate vor EEG-Ende", () => {
    const cfg = { amount: 12, unit: "months" as const, direction: "before" as const };
    expect(triggerDayFor("2027-12-31", cfg)).toBe("2026-12-31");
    expect(sourceDatesFor("2026-12-31", cfg)).toEqual(["2027-12-31"]);
    expect(eegEndDate("2007-05-14")).toBe("2027-12-31");
  });

  it("findet alle Daten, die durch die Kürzung auf denselben Tag fallen", () => {
    // 1 Monat danach: 28.–31.01.2026 → 28.02.2026
    expect(sourceDatesFor("2026-02-28", { amount: 1, unit: "months", direction: "after" })).toEqual(["2026-01-28", "2026-01-29", "2026-01-30", "2026-01-31"]);
    expect(sourceDatesFor("2026-03-10", { amount: 2, unit: "weeks", direction: "before" })).toEqual(["2026-03-24"]);
    expect(sourceDatesFor("2026-03-10", { amount: 0, unit: "days", direction: "before" })).toEqual(["2026-03-10"]);
  });

  it("29.02. feiert in Nicht-Schaltjahren am 28.02.", () => {
    expect(monthDayKeys(["2026-02-28"]).sort()).toEqual(["02-28", "02-29"]);
    expect(monthDayKeys(["2028-02-28"])).toEqual(["02-28"]);
  });

  it("nächster Auslöse-Tag (Vorschau)", () => {
    const once = normalizeDateTrigger({ source: "eeg_end", amount: 12, unit: "months", direction: "before" });
    expect(nextTriggerDay("2027-12-31", once, "2026-12-15")).toEqual({ day: "2026-12-31", years: null });
    expect(nextTriggerDay("2025-12-31", once, "2026-12-15")).toBeNull();
    const yearly = normalizeDateTrigger({ source: "birth_date", amount: 1, unit: "weeks", direction: "before", repeat: "yearly" });
    expect(nextTriggerDay("1980-01-05", yearly, "2026-12-15")).toEqual({ day: "2026-12-29", years: 47 });
    // Jährlich frühestens ab dem ersten Jahrestag
    const plant = normalizeDateTrigger({ source: "plant_commissioned", amount: 0, unit: "days", repeat: "yearly" });
    expect(nextTriggerDay("2026-06-01", plant, "2026-01-01")).toEqual({ day: "2027-06-01", years: 1 });
  });

  it("Normalisierung und Beschreibung", () => {
    expect(normalizeDateTrigger({ source: "eeg_end", repeat: "yearly", amount: -3, unit: "x" })).toEqual({ source: "eeg_end", amount: 0, unit: "days", direction: "before", repeat: "once" });
    expect(normalizeDateTrigger({ source: "cf:bad" }).source).toBe("eeg_end");
    expect(describeDateTrigger({ source: "eeg_end", amount: 12, unit: "months", direction: "before", repeat: "once" })).toBe("12 Monate vor Ende der EEG-Vergütung (einmalig)");
    expect(describeDateTrigger({ source: "birth_date", amount: 0, unit: "days", direction: "before", repeat: "yearly" })).toBe("am Tag „Geburtstag“ (jedes Jahr)");
    const cfg = normalizeTriggerConfig("date.reached", { date: { source: "plant_commissioned", repeat: "yearly" }, years: [1, 5, "x"], allowReentry: true, segmentId: "01HZZZZZZZZZZZZZZZZZZZZZZZ" });
    expect(cfg).toMatchObject({ years: [1, 5], segmentId: "01HZZZZZZZZZZZZZZZZZZZZZZZ" });
    expect(cfg.allowReentry).toBeUndefined();
    expect(normalizeTriggerConfig("web.visit", { pages: [" /Waermepumpe ", ""], minVisits: 0 })).toMatchObject({ pages: ["/waermepumpe"], minVisits: 1, withinDays: 14 });
  });
});
