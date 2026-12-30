import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONSENT_TEMPLATE,
  EXAMPLE_PERSON,
  SUGGESTED_WA_TEMPLATES,
  isWaStopWord,
  normalizeWaConsentSettings,
  normalizeWaTemplateDraft,
  waChatLink,
  waFillTemplate,
  waIsContactVariable,
  waLikelyMobile,
  waResolveValues,
  waTemplateNameFrom,
  waTemplateVariables,
  waTextKey,
} from "../src/index.js";

describe("WhatsApp-Einwilligung", () => {
  it("Einstellungen: Standard aus, Knopftexte begrenzt, Nummer geprüft", () => {
    const d = normalizeWaConsentSettings({});
    expect(d.enabled).toBe(false);
    expect(d.templateName).toBe("mc_einwilligung");
    const x = normalizeWaConsentSettings({ enabled: true, yesLabel: "Ja, sehr gerne und sofort bitte", businessPhone: "+49 9761 779960", templateName: "Böse Vorlage" });
    expect(x.enabled).toBe(true);
    expect(x.yesLabel.length).toBeLessThanOrEqual(20);
    expect(x.businessPhone).toBe("+499761779960");
    expect(x.templateName).toBe("mc_einwilligung");
  });
  it("Stopp-Wörter nur als ganze Nachricht", () => {
    expect(isWaStopWord(" STOPP! ")).toBe(true);
    expect(isWaStopWord("Stop.")).toBe(true);
    expect(isWaStopWord("Stopp, falsche Adresse")).toBe(false);
    expect(waTextKey("„Ja, gerne“")).toBe(waTextKey("ja, gerne!"));
  });
  it("Mobilnummern und Link", () => {
    expect(waLikelyMobile("+491701234567")).toBe(true);
    expect(waLikelyMobile("+499761779960")).toBe(false);
    expect(waLikelyMobile("+436641234567")).toBe(true);
    expect(waChatLink("+499761779960", "Hallo & tschüss")).toBe("https://wa.me/499761779960?text=Hallo%20%26%20tsch%C3%BCss");
  });
});

describe("WhatsApp-Vorlagen", () => {
  it("prüft Name, Variablen, Fußzeile, Knöpfe", () => {
    expect(normalizeWaTemplateDraft(DEFAULT_CONSENT_TEMPLATE).errors).toEqual([]);
    for (const t of SUGGESTED_WA_TEMPLATES) expect(normalizeWaTemplateDraft(t).errors).toEqual([]);
    const r = normalizeWaTemplateDraft({ name: "Termin", body: "{{Vorname}} kommt {{termin|bald}}", footer: "x {{a}}", buttons: ["a", "A", "b", "c"] });
    const fields = r.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(["name", "body", "footer", "buttons"]));
    expect(waTemplateNameFrom("Fotos für Ihr Angebot!")).toBe("fotos_fuer_ihr_angebot");
  });
  it("füllt Variablen aus Kontakt, Eingabe oder Ersatz", () => {
    expect(waTemplateVariables("Hallo {{name}}, {{termin}} und {{name}} {{1}}")).toEqual(["name", "termin", "1"]);
    expect(waIsContactVariable("vorname")).toBe(true);
    expect(waIsContactVariable("termin")).toBe(false);
    const r = waResolveValues(["name", "termin", "text"], { ...EXAMPLE_PERSON, first_name: "", last_name: "" }, { termin: "Mo 10 Uhr" }, { name: "liebe Kundin, lieber Kunde" });
    expect(r.values).toEqual({ name: "liebe Kundin, lieber Kunde", termin: "Mo 10 Uhr" });
    expect(r.missing).toEqual(["text"]);
    expect(waFillTemplate("Hallo {{name}}: {{termin}}", r.values)).toBe("Hallo liebe Kundin, lieber Kunde: Mo 10 Uhr");
    expect(waResolveValues(["name"], EXAMPLE_PERSON, {}, {}).values.name).toBe("Erika Musterfrau");
  });
});
