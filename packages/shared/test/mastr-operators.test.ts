import { describe, expect, it } from "vitest";
import { nameTokens, operatorNameMatch, parseMastrOperatorsCsv } from "../src/mastr-operators.js";

describe("MaStR-Marktakteure", () => {
  it("liest den Export (BOM, Semikolon, CRLF) und nimmt nur Anlagenbetreiber", () => {
    const csv =
      "﻿MaStR-Nr.;Marktakteur;Marktfunktion;Marktrollen;Marktakteursvertreter;Standort;Status\r\n" +
      "SOM969872117622;Beispiel GmbH;Sonstiger Marktakteur;Dienstleister;Vertreter;97633 Herbstadt;Aktiviert\r\n" +
      "ABR900000000001;Erika Muster;Anlagenbetreiber;;Vertreter;97705 Burkardroth;Aktiviert\r\n" +
      "abr900000000001;Erika Muster;Anlagenbetreiber;;Vertreter;97705 Burkardroth;Aktiviert\r\n" +
      ";Ohne Nummer;Anlagenbetreiber;;Vertreter;;Unvollständig\r\n" +
      'ABR900000000002;"Müller; Hans";Anlagenbetreiber;;Vertreter;;In Übertragung\r\n';
    const r = parseMastrOperatorsCsv(csv);
    expect(r.error).toBeNull();
    expect(r.skipped).toBe(2);
    expect(r.duplicates).toBe(1);
    expect(r.rows).toEqual([
      { nr: "ABR900000000001", name: "Erika Muster", plz: "97705", city: "Burkardroth", status: "Aktiviert" },
      { nr: "ABR900000000002", name: "Müller; Hans", plz: null, city: null, status: "In Übertragung" },
    ]);
    expect(parseMastrOperatorsCsv("a;b\n1;2").error).toBe("missing_columns");
  });

  it("vergleicht Namen robust", () => {
    expect(nameTokens("Jürgen  Weiß-Müller")).toEqual(["juergen", "weiss", "mueller"]);
    const c = (first_name: string | null, last_name: string | null, company: string | null = null) => ({ first_name, last_name, company });
    expect(operatorNameMatch("Weiß, Jürgen", c("Jürgen", "Weiss"))).toBe("full");
    expect(operatorNameMatch("Eheleute Anna und Jürgen Weiß", c("Jürgen", "Weiß"))).toBe("full");
    expect(operatorNameMatch("Anna Weiß", c("Jürgen", "Weiß"))).toBe("lastname");
    expect(operatorNameMatch("Solar Weiß GbR", c(null, null, "Solar Weiß GbR"))).toBe("full");
    expect(operatorNameMatch("Solar Weiß GbR", c(null, null, "Solar Weiß"))).toBeNull();
    expect(operatorNameMatch("Anna Weiß", c("Anna", null))).toBeNull();
    expect(operatorNameMatch("Hans Huber", c("Anna", "Weiß"))).toBeNull();
  });
});
