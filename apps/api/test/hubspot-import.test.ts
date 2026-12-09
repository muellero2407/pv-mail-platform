import { env } from "cloudflare:test";
import type { HubspotRow } from "@pv/shared";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { addSuppression } from "../src/suppressions/repo.js";
import { countRows, insertContact } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});

const app = () => createApp({ accessKeys: () => keys });

async function post(path: string, body: unknown) {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return app().request(
    `/api/admin/import/hubspot/${path}`,
    { method: "POST", headers: { "cf-access-jwt-assertion": t, "content-type": "application/json" }, body: JSON.stringify(body) },
    env,
  );
}

const uid = () => crypto.randomUUID().slice(0, 8);
const DOI = "User clicked confirmation";

function row(line: number, email: string, partial: Partial<HubspotRow> = {}): HubspotRow {
  return {
    line, hubspotId: `hs-${line}`, email, additionalEmails: [], firstName: "Vorname", lastName: `Nachname${line}`, company: null,
    phone: null, mobile: "+49 170 1234567", street: null, postalCode: null, city: null, birthDate: null,
    confirmationStatus: DOI, unsubscribedAll: false, optedOutMarketing: false, hardBounce: false, quarantined: false,
    invalidEmail: false, legalBasis: "Freely given consent from contact", firstConversion: "Form: Messeformular",
    firstConversionDate: "2026-01-19 08:21", createDate: "2026-01-19 08:21", recordSource: "Forms", ...partial,
  };
}

const contactBy = (email: string) =>
  env.DB.prepare(`SELECT * FROM contacts WHERE email = ?`).bind(email).first<Record<string, unknown>>();

async function runImport(rows: HubspotRow[], includeNoConsent = false, externalEvidence?: string) {
  const start = await post("start", { fileName: "test.csv", total: rows.length, includeNoConsent, externalEvidence });
  expect(start.status).toBe(201);
  const { importId } = (await start.json()) as { importId: string };
  const commit = (await (await post("commit", { importId, rows })).json()) as { results: { line: number; action: string; note?: string }[]; failed: number };
  const finish = (await (await post("finish", { importId })).json()) as { status: string };
  return { importId, ...commit, finishStatus: finish.status };
}

describe("HubSpot-Import", () => {
  it("Vorschau ordnet zu und schreibt nichts", async () => {
    const e = (n: string) => `${n}-${uid()}@example.test`;
    const rows = [
      row(1, e("neu")),
      row(2, e("markiert"), { confirmationStatus: "Customer marked confirmed" }),
      row(3, e("abgemeldet"), { unsubscribedAll: true }),
      row(4, e("optout"), { optedOutMarketing: true, hardBounce: true }),
      row(5, e("bounce"), { quarantined: true }),
    ];
    const res = await post("preview", { rows });
    const body = (await res.json()) as { results: { action: string }[]; counts: Record<string, number> };
    expect(body.results.map((r) => r.action)).toEqual(["subscribe_new", "no_consent_skipped", "unsubscribe", "unsubscribe", "bounce"]);
    expect(body.counts).toMatchObject({ subscribe_new: 1, unsubscribe: 2, bounce: 1, no_consent_skipped: 1 });
    for (const r of rows) {
      expect(await contactBy(r.email!)).toBeNull();
      expect(await countRows("suppressions", "address = ?", r.email)).toBe(0);
    }
  });

  it("importiert: Anmeldung nur mit DOI, Sperrliste für Opt-outs/Bounces, verknüpft vorhandene Kontakte", async () => {
    const neu = `neu-${uid()}@example.test`;
    const vorhanden = `pv-${uid()}@example.test`;
    const markiert = `markiert-${uid()}@example.test`;
    const abgemeldet = `abgemeldet-${uid()}@example.test`;
    const bounce = `bounce-${uid()}@example.test`;
    const gesperrt = `gesperrt-${uid()}@example.test`;
    const unsereAbmeldung = `unsub-${uid()}@example.test`;

    // Aus Photovate: vorhanden, ohne Einwilligung; mit Geburtsdatum aus Photovate
    await insertContact(`01JPV${uid().toUpperCase()}AAAAAAAAAAAAA`, vorhanden, "none");
    await env.DB.prepare(`UPDATE contacts SET birth_date = '1960-01-01', last_name = 'AusPhotovate' WHERE email = ?`).bind(vorhanden).run();
    await insertContact(`01JPV${uid().toUpperCase()}BBBBBBBBBBBBB`, abgemeldet, "none");
    await insertContact(`01JPV${uid().toUpperCase()}CCCCCCCCCCCCC`, unsereAbmeldung, "unsubscribed");
    await addSuppression(env.DB, { channel: "email", address: gesperrt, reason: "complaint", source: "ses_sns" });

    const rows = [
      row(1, neu, { birthDate: "1955-10-22" }),
      row(2, vorhanden, { birthDate: "1999-09-09", lastName: "AusHubspot" }),
      row(3, markiert, { confirmationStatus: "Customer marked confirmed" }),
      row(4, abgemeldet, { unsubscribedAll: true }),
      row(5, bounce, { hardBounce: true }),
      row(6, gesperrt),
      row(7, unsereAbmeldung),
    ];
    const r = await runImport(rows);
    expect(r.failed).toBe(0);
    expect(r.finishStatus).toBe("success");
    expect(r.results.map((x) => x.action)).toEqual([
      "subscribe_new", "subscribe_existing", "no_consent_skipped", "unsubscribe", "bounce", "blocked", "blocked",
    ]);

    // Neu: angemeldet, mit Nachweis
    const cn = await contactBy(neu);
    expect(cn).toMatchObject({ status: "subscribed", source: "hubspot", birth_date: "1955-10-22", phone: "+491701234567", photovate_id: null });
    const consent = await env.DB.prepare(`SELECT * FROM consents WHERE contact_id = ?`).bind(cn!.id).first<Record<string, unknown>>();
    expect(consent).toMatchObject({ channel: "email", purpose: "newsletter", action: "confirmed", method: "import", source: "hubspot" });
    expect(JSON.parse(String(consent!.details))).toMatchObject({ evidence: "hubspot_doi", importId: r.importId, hubspotId: "hs-1", confirmationStatus: DOI, importedBy: "team@example.test" });

    // Vorhanden: angemeldet, Photovate-Stammdaten bleiben
    expect(await contactBy(vorhanden)).toMatchObject({ status: "subscribed", last_name: "AusPhotovate", birth_date: "1960-01-01" });
    expect(JSON.parse(String((await contactBy(vorhanden))!.attributes))).toMatchObject({ hubspot: { id: "hs-2", confirmationStatus: DOI } });

    // Ohne DOI-Nachweis: nicht angelegt
    expect(await contactBy(markiert)).toBeNull();

    // Opt-out / Bounce → Sperrliste
    expect(await contactBy(abgemeldet)).toMatchObject({ status: "unsubscribed" });
    expect(await countRows("suppressions", "address = ? AND reason = 'unsubscribe' AND source = 'hubspot_import'", abgemeldet)).toBe(1);
    expect(await countRows("suppressions", "address = ? AND reason = 'hard_bounce'", bounce)).toBe(1);
    expect(await contactBy(bounce)).toBeNull();

    // Gesperrt bzw. bei uns abgemeldet: bleibt so
    expect(await contactBy(gesperrt)).toBeNull();
    expect(await contactBy(unsereAbmeldung)).toMatchObject({ status: "unsubscribed" });
    expect(r.results[5]!.note).toBe("Sperrliste: complaint");

    // Wiederholung derselben Datei: nichts doppelt
    const again = await runImport(rows);
    expect(again.results.slice(0, 2).map((x) => x.action)).toEqual(["already_subscribed", "already_subscribed"]);
    expect(await countRows("contacts", "email = ?", neu)).toBe(1);
    expect(await countRows("consents", "contact_id = ?", cn!.id)).toBe(1);
  });

  it("legt Kontakte ohne Nachweis nur auf Wunsch an – ohne Einwilligung", async () => {
    const markiert = `markiert2-${uid()}@example.test`;
    const r = await runImport([row(1, markiert, { confirmationStatus: "Customer marked confirmed" })], true);
    expect(r.results[0]!.action).toBe("no_consent_new");
    const c = await contactBy(markiert);
    expect(c).toMatchObject({ status: "none", source: "hubspot" });
    expect(await countRows("consents", "contact_id = ?", c!.id)).toBe(0);
  });

  it("meldet Kontakte ohne HubSpot-DOI nur mit dokumentiertem externen Nachweis an – Sperren haben Vorrang", async () => {
    const markiert = `extern-${uid()}@example.test`;
    const leer = `leer-${uid()}@example.test`;
    const optout = `extern-optout-${uid()}@example.test`;
    const rows = [
      row(1, markiert, { confirmationStatus: "Customer marked confirmed" }),
      row(2, leer, { confirmationStatus: null }),
      row(3, optout, { confirmationStatus: "Customer marked confirmed", optedOutMarketing: true }),
    ];
    // Zu kurzer Nachweis wird abgelehnt
    expect((await post("start", { fileName: "x.csv", externalEvidence: "kurz" })).status).toBe(400);
    expect((await post("preview", { rows, externalEvidence: "kurz" })).status).toBe(400);

    const evidence = "Newsletter-Formular Website 2023 mit Häkchen, Einträge in HubSpot-Formularen";
    const r = await runImport(rows, false, evidence);
    expect(r.results.map((x) => x.action)).toEqual(["subscribe_new", "subscribe_new", "unsubscribe"]);

    const c = await contactBy(markiert);
    expect(c).toMatchObject({ status: "subscribed" });
    const consent = await env.DB.prepare(`SELECT details FROM consents WHERE contact_id = ?`).bind(c!.id).first<{ details: string }>();
    expect(JSON.parse(consent!.details)).toMatchObject({ evidence: "external", externalEvidence: evidence, confirmationStatus: "Customer marked confirmed" });
    expect(await contactBy(leer)).toMatchObject({ status: "subscribed" });
    expect(await contactBy(optout)).toBeNull();
    expect(await countRows("suppressions", "address = ? AND reason = 'unsubscribe'", optout)).toBe(1);

    // Ohne Nachweis-Angabe bleibt es beim alten Verhalten
    const ohne = `extern-ohne-${uid()}@example.test`;
    const r2 = await runImport([row(1, ohne, { confirmationStatus: "Customer marked confirmed" })]);
    expect(r2.results[0]!.action).toBe("no_consent_skipped");
  });

  it("erlaubt nur einen laufenden Import und prüft die Eingaben", async () => {
    const start = (await (await post("start", { fileName: "a.csv" })).json()) as { importId: string };
    expect((await post("start", { fileName: "b.csv" })).status).toBe(409);
    expect((await post("commit", { importId: "falsch", rows: [] })).status).toBe(409);
    expect((await post("commit", { importId: start.importId, rows: "kaputt" })).status).toBe(400);
    expect((await post("preview", { rows: Array.from({ length: 201 }, (_, i) => row(i, `x${i}@example.test`)) })).status).toBe(400);
    const fin = (await (await post("finish", { importId: start.importId, aborted: true })).json()) as { status: string };
    expect(fin.status).toBe("failed");
  });
});
