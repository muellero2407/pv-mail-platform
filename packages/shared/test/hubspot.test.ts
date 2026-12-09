import { describe, expect, it } from "vitest";
import { parseBool, parseCsv, parseDate, parseHubspotCsv } from "../src/hubspot.js";

const HEADER =
  '"Record ID","First Name","Email","Additional email addresses","Marketing email confirmation status","Unsubscribed from all email","Opted out of email: Marketing Information","Email hard bounce reason","Date of birth","Legal basis for processing contact\'s data"';

describe("HubSpot-CSV", () => {
  it("liest Anführungszeichen, Kommas und Zeilenumbrüche in Feldern", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","z ""q""\nneu"\n')).toEqual([["a", "b"], ["x, y", 'z "q"\nneu']]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("wandelt Datum und Ja/Nein", () => {
    expect(parseDate("22.10.1955")).toBe("1955-10-22");
    expect(parseDate("1955-10-22")).toBe("1955-10-22");
    expect(parseDate("31.02.1990")).toBeNull();
    expect(parseDate("unbekannt")).toBeNull();
    expect(parseBool("true")).toBe(true);
    expect(parseBool("Yes")).toBe(true);
    expect(parseBool("false")).toBe(false);
    expect(parseBool(null)).toBe(false);
  });

  it("übernimmt nur benötigte Felder, normalisiert E-Mails und erkennt Dubletten", () => {
    const csv = [
      HEADER,
      '"1","Erika","Erika@Example.TEST","alt@example.test; erika@example.test","User clicked confirmation","false","","","22.10.1955","Freely given consent from contact"',
      '"2","Max","max@example.test","","Customer marked confirmed","true","","","",""',
      '"3","Ohne","","","User clicked confirmation","","","","",""',
      '"4","Kaputt","kein-at-zeichen","","","","","","",""',
      '"5","Doppelt","erika@example.test","","User clicked confirmation","","","","",""',
      '"6","Bounce","b@example.test","","User clicked confirmation","","","Mailbox does not exist","",""',
      "",
    ].join("\n");
    const r = parseHubspotCsv(csv);
    expect(r.missingColumns).toEqual([]);
    expect(r.total).toBe(6);
    expect(r.invalid).toEqual([{ line: 3, reason: "no_email" }, { line: 4, reason: "invalid_email" }]);
    expect(r.duplicates).toEqual([{ line: 5, email: "erika@example.test" }]);
    expect(r.rows.map((x) => x.email)).toEqual(["erika@example.test", "max@example.test", "b@example.test"]);
    expect(r.rows[0]).toMatchObject({
      hubspotId: "1",
      additionalEmails: ["alt@example.test"],
      birthDate: "1955-10-22",
      confirmationStatus: "User clicked confirmation",
      unsubscribedAll: false,
      legalBasis: "Freely given consent from contact",
    });
    expect(r.rows[1]).toMatchObject({ unsubscribedAll: true, confirmationStatus: "Customer marked confirmed" });
    expect(r.rows[2]).toMatchObject({ hardBounce: true });
  });

  it("meldet fehlende Pflichtspalten", () => {
    const r = parseHubspotCsv('"Email","First Name"\n"a@example.test","A"');
    expect(r.missingColumns).toContain("Marketing email confirmation status");
    expect(r.rows).toEqual([]);
  });
});
