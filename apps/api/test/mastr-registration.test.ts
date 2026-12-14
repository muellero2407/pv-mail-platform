import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function token(): Promise<string> {
  return new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

/** Kleine echte PDF (Helvetica, WinAnsi) mit Text an festen Positionen – nachgebaut wie die Registrierungsbestätigung. */
function makePdf(lines: [number, number, string][]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`);
  const content = lines.map(([x, y, t]) => `BT /F1 10 Tf ${x} ${y} Td (${esc(t)}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /Length ${latin1(content).length} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(latin1(out).length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = latin1(out).length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return latin1(out);
}
function latin1(s: string): Uint8Array {
  return Uint8Array.from([...s].map((ch) => ch.charCodeAt(0) & 0xff));
}

function registrationPdf(o: { see: string; abr: string; name: string; street: string; plz: string; city: string }) {
  return makePdf([
    [71, 705, "Registrierungsbestätigung für den Batteriespeicher:"],
    [71, 677, "Folgende Daten sind zum 25.11.2026 im Marktstammdatenregister (MaStR) zu dieser Einheit"],
    [76, 636, "MaStR-Nr. des Batteriespeichers:"],
    [287, 636, o.see],
    [229, 620, "Betreiber:"],
    [287, 620, `Natürliche Person ${o.name}`],
    [287, 605, `(${o.abr})`],
    [204, 589, "Betriebsstatus:"],
    [287, 589, "In Betrieb"],
    [232, 572, "Standort:"],
    [287, 572, o.street],
    [287, 558, `${o.plz} ${o.city}`],
    [139, 477, "Nutzbare Speicherkapazität:"],
    [287, 477, "15,36 kWh"],
    [149, 461, "Inbetriebnahmedatum des"],
    [188, 446, "Batteriespeichers:"],
    [287, 461, "25.11.2026"],
    [71, 351, "Beachten Sie, dass Registrierungen im MaStR keine feststellende Wirkung haben."],
  ]);
}

describe("MaStR-Registrierungsbestätigung (PDF)", () => {
  it("liest die PDF, ordnet per Name + Anschrift zu, sonst zur Prüfung; fester Kontakt im Kontaktfenster", async () => {
    const app = createApp({ accessKeys: () => keys });
    const e = env as Env; // ohne Registerdaten → Anlage aus den Angaben der PDF
    const db = env.DB;
    const n = String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
    const plz = String(10000 + Math.floor(Math.random() * 89999));
    const now = new Date().toISOString();
    const ids = { hit: `reg-${n}-a`, other: `reg-${n}-b`, twin: `reg-${n}-c` };
    await db.batch([
      db.prepare(`INSERT INTO contacts (id, first_name, last_name, street, postal_code, status, created_at, updated_at) VALUES (?, 'Erika', 'Muster', 'Musterweg 3 a', ?, 'none', ?, ?)`).bind(ids.hit, plz, now, now),
      db.prepare(`INSERT INTO contacts (id, first_name, last_name, street, postal_code, status, created_at, updated_at) VALUES (?, 'Hans', 'Muster', 'Andere Str. 1', ?, 'none', ?, ?)`).bind(ids.other, plz, now, now),
      db.prepare(`INSERT INTO contacts (id, first_name, last_name, street, postal_code, status, created_at, updated_at) VALUES (?, 'Max', 'Beispiel', 'Weg 1', ?, 'none', ?, ?)`).bind(ids.twin, plz, now, now),
    ]);
    const upload = async (pdf: Uint8Array, query = "", headers: Record<string, string> = {}) =>
      app.request(
        `/api/admin/mastr/registrations${query}`,
        { method: "POST", headers: { "cf-access-jwt-assertion": await token(), "content-type": "application/pdf", "x-pv-upload": "1", ...headers }, body: pdf },
        e,
      );

    // Ohne eigenen Header: CSRF-Schutz
    const bad = await app.request(`/api/admin/mastr/registrations`, { method: "POST", headers: { "cf-access-jwt-assertion": await token(), "content-type": "application/pdf" }, body: latin1("%PDF-") }, e);
    expect(bad.status).toBe(415);
    expect(await (await upload(latin1("kein pdf"))).json()).toEqual({ error: "not_pdf" });
    expect(await (await upload(makePdf([[50, 50, "Rechnung"]]))).json()).toEqual({ error: "not_registration" });

    // 1) Voller Name + gleiche Anschrift → automatisch
    const see1 = `SEE9${n}01`;
    const abr = `ABR9${n}09`;
    const r1 = (await (await upload(registrationPdf({ see: see1, abr, name: "Erika Muster", street: "Musterweg 3a", plz, city: "Musterstadt" }))).json()) as {
      status: string;
      contactId: string;
      reason: string;
      plant: string;
      registration: { kwh: number; commissioned: string; kind: string };
    };
    expect(r1).toMatchObject({ status: "linked", contactId: ids.hit, reason: "name_address", plant: "document", registration: { kwh: 15.36, commissioned: "2026-11-25", kind: "storage" } });
    const plant = await db.prepare(`SELECT kind, status, source, data FROM contact_plants WHERE contact_id = ? AND mastr_nr = ?`).bind(ids.hit, see1).first<{ data: string }>();
    expect(plant).toMatchObject({ kind: "storage", status: "linked", source: "registration" });
    expect(JSON.parse(plant!.data)).toMatchObject({ n: see1, kwh: 15.36, d: "2026-11-25", b: abr });
    expect(await db.prepare(`SELECT plant_storage_kwh FROM contacts WHERE id = ?`).bind(ids.hit).first()).toEqual({ plant_storage_kwh: 15.4 });

    // 2) Weitere Einheit desselben Betreibers, andere Anschrift → über die Betreibernummer
    const see2 = `SEE9${n}02`;
    const r2 = (await (await upload(registrationPdf({ see: see2, abr, name: "Erika Muster", street: "Feldweg 9", plz, city: "Musterstadt" }))).json()) as { reason: string; contactId: string };
    expect(r2).toMatchObject({ contactId: ids.hit, reason: "operator" });

    // 3) Nur Nachname passt → zur Prüfung, dann von Hand zuordnen
    const see3 = `SEE9${n}03`;
    const r3 = (await (await upload(registrationPdf({ see: see3, abr: `ABR9${n}08`, name: "Petra Muster", street: "Neuweg 2", plz, city: "Musterstadt" }))).json()) as {
      status: string;
      candidates: string[];
    };
    expect(r3.status).toBe("review");
    expect(r3.candidates.sort()).toEqual([ids.hit, ids.other].sort());
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: { "cf-access-jwt-assertion": await token(), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, e);
    const list = (await (await call(`/mastr/registrations?status=review`)).json()) as { items: { see: string; candidates: { id: string; name: string }[] }[]; counts: Record<string, number> };
    const item = list.items.find((i) => i.see === see3)!;
    expect(item.candidates.map((c) => c.name).sort()).toEqual(["Erika Muster", "Hans Muster"]);
    expect((await call(`/mastr/registrations/${see3}/link`, "POST", { contactId: ids.other })).status).toBe(200);
    expect(await db.prepare(`SELECT status, contact_id, match_reason FROM mastr_registrations WHERE see = ?`).bind(see3).first()).toEqual({
      status: "linked",
      contact_id: ids.other,
      match_reason: "confirmed",
    });

    // 4) Niemand passt → „ohne Treffer“; ignorieren und erneutes Hochladen bleibt ignoriert
    const see4 = `SEE9${n}04`;
    const pdf4 = registrationPdf({ see: see4, abr: `ABR9${n}07`, name: "Fremd Person", street: "X 1", plz, city: "Y" });
    expect(((await (await upload(pdf4)).json()) as { status: string }).status).toBe("none");
    expect((await call(`/mastr/registrations/${see4}/ignored`, "PUT", { ignored: true })).status).toBe(200);
    expect(((await (await upload(pdf4)).json()) as { status: string; known: boolean })).toMatchObject({ status: "ignored", known: true });

    // 5) Upload im Kontaktfenster: fester Kontakt, auch wenn der Name nicht passt
    const r5 = (await (await upload(pdf4, `?contact=${ids.twin}`)).json()) as { status: string; contactId: string; reason: string };
    expect(r5).toMatchObject({ status: "linked", contactId: ids.twin, reason: "manual" });
  });
});
