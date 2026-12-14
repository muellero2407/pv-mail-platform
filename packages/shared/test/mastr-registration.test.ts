import { describe, expect, it } from "vitest";
import { germanNumber, parseRegistration, type PdfTextItem } from "../src/mastr-registration.js";

// Positionen wie in einer echten Registrierungsbestätigung (Seite 2), Personendaten ersetzt.
const p = (x: number, y: number, str: string, page = 2): PdfTextItem => ({ page, x, y, str });
const STORAGE: PdfTextItem[] = [
  p(0, 800, "#!#METASTART#!#MANDANT#!#BNetzA#!#MAILING#!#MaStR-PaReg-Best#!#KUNDE#!#ABR900000000001#!#VSA#!#BR#!#METAEND#!#", 1),
  p(100, 600, "Betreff: Registrierungsbestätigung für den Batteriespeicher", 1),
  p(71, 705, "Registrierungsbestätigung für den Batteriespeicher:"),
  p(71, 677, "Folgende Daten sind zum 25.11.2026 im Marktstammdatenregister (MaStR) zu dieser Einheit"),
  p(71, 663, "erfasst:"),
  p(71, 351, "Beachten Sie, dass Registrierungen im MaStR gemäß § 8 Abs. 3 MaStRV keine feststellende"),
  p(71, 267, "Dieses Schreiben wurde maschinell erstellt und ist ohne Unterschrift gültig."),
  p(76, 636, "MaStR-Nr. des Batteriespeichers:"),
  p(287, 636, "SEE900000000002"),
  p(229, 620, "Betreiber:"),
  p(287, 620, "Natürliche Person Erika Muster"),
  p(287, 605, "(ABR900000000001)"),
  p(204, 589, "Betriebsstatus:"),
  p(287, 589, "In Betrieb"),
  p(232, 572, "Standort:"),
  p(287, 572, "Musterweg 3a"),
  p(287, 558, "97631 Bad Königshofen"),
  p(151, 541, "Anzeigename der Einheit:"),
  p(287, 541, "Speicher - Musterweg - 15,36 kWh"),
  p(137, 525, "Maximale Entladeleistung im"),
  p(132, 510, "Dauerbetrieb (Bruttoleistung):"),
  p(287, 525, "7,7 kW"),
  p(98, 494, "Zugeordnete Wechselrichterleistung:"),
  p(287, 494, "20 kW"),
  p(139, 477, "Nutzbare Speicherkapazität:"),
  p(287, 477, "15,36 kWh"),
  p(149, 461, "Inbetriebnahmedatum des"),
  p(188, 446, "Batteriespeichers:"),
  p(287, 461, "25.11.2026"),
  p(159, 430, "Anschlussnetzbetreiber:"),
  p(287, 430, "Bayernwerk Netz GmbH"),
  p(114, 410, "Registrierungsdatum im aktuellen"),
  p(204, 395, "Betriebsstatus:"),
  p(287, 410, "26.11.2026"),
];

describe("Registrierungsbestätigung MaStR", () => {
  it("liest alle Angaben eines Speichers", () => {
    expect(parseRegistration(STORAGE)).toEqual({
      see: "SEE900000000002",
      kind: "storage",
      abr: "ABR900000000001",
      operatorName: "Erika Muster",
      operatorType: "Natürliche Person",
      status: "In Betrieb",
      street: "Musterweg 3a",
      plz: "97631",
      city: "Bad Königshofen",
      displayName: "Speicher - Musterweg - 15,36 kWh",
      commissioned: "2026-11-25",
      registeredAt: "2026-11-26",
      kw: 7.7,
      kwh: 15.36,
      inverterKw: 20,
      gridOperator: "Bayernwerk Netz GmbH",
      extra: {},
    });
  });
  it("Reihenfolge der Textstücke spielt keine Rolle", () => {
    const r = parseRegistration([...STORAGE].reverse());
    expect(r).toMatchObject({ see: "SEE900000000002", plz: "97631", kwh: 15.36, commissioned: "2026-11-25" });
  });
  it("lehnt fremde Dokumente ab", () => {
    expect(parseRegistration([p(10, 10, "Rechnung Nr. 4711")])).toBeNull();
    expect(parseRegistration([p(10, 10, "Marktstammdatenregister ohne Nummer")])).toBeNull();
  });
  it("deutsche Zahlen", () => {
    expect(germanNumber("1.234,5 kWp")).toBe(1234.5);
    expect(germanNumber("9,99 kW")).toBe(9.99);
  });
});
