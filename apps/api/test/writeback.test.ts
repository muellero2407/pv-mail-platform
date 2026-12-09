import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { removeContacts, sanitizeIds, setWritebackExcluded, writebackCounts, writebackList, type WritebackCategory } from "../src/crm/writeback.js";
import { countRows } from "./helpers.js";
import { addSuppression } from "../src/suppressions/repo.js";

const uid = () => crypto.randomUUID().slice(0, 8);

async function contact(c: {
  email: string | null;
  status: string;
  pv?: boolean;
  flag?: 0 | 1;
  crmEmails?: string[];
}): Promise<string> {
  const id = `01W${uid().toUpperCase()}${uid().toUpperCase()}AAAAAAA`;
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO contacts (id, photovate_id, email, status, crm_newsletter_flag, attributes, last_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'Test', ?, ?)`,
  )
    .bind(id, c.pv ? crypto.randomUUID() : null, c.email, c.status, c.flag ?? 0, JSON.stringify({ crm: { emails: c.crmEmails ?? [] } }), now, now)
    .run();
  return id;
}

async function emailsIn(category: WritebackCategory): Promise<string[]> {
  const res = await writebackList(env.DB, category, 100, 0);
  const all = [...res.items];
  for (let o = 100; o < res.total; o += 100) all.push(...(await writebackList(env.DB, category, 100, o)).items);
  return all.map((i) => i.email ?? "");
}

describe("Rückübertragung nach Photovate – Probelauf", () => {
  it("ordnet Kontakte richtig zu und schreibt nichts", async () => {
    const e = (n: string) => `wb-${n}-${uid()}@example.test`;
    const setFlag = e("setflag");
    const hasFlag = e("hatflag");
    const unsubFlag = e("abgemeldet");
    const suppFlag = e("gesperrt");
    const create = e("neu");
    const dup = e("doppelt");
    const noConsentFlag = e("nurhaken");
    const hubspotNone = e("ohne");

    await contact({ email: setFlag, status: "subscribed", pv: true });
    await contact({ email: hasFlag, status: "subscribed", pv: true, flag: 1 });
    await contact({ email: unsubFlag, status: "unsubscribed", pv: true, flag: 1 });
    await contact({ email: suppFlag, status: "subscribed", pv: true, flag: 1 });
    await addSuppression(env.DB, { channel: "email", address: suppFlag, reason: "unsubscribe", source: "test" });
    await contact({ email: create, status: "subscribed" });
    await contact({ email: dup, status: "subscribed" });
    await contact({ email: e("pvkontakt"), status: "none", pv: true, crmEmails: [e("haupt"), dup.toUpperCase()] });
    await contact({ email: noConsentFlag, status: "none", pv: true, flag: 1 });
    await contact({ email: hubspotNone, status: "none" });

    const before = await writebackCounts(env.DB);

    expect(await emailsIn("set_flag")).toContain(setFlag);
    expect(await emailsIn("set_flag")).not.toContain(hasFlag);
    const clear = await emailsIn("clear_flag");
    expect(clear).toEqual(expect.arrayContaining([unsubFlag, suppFlag]));
    const createList = await emailsIn("create");
    expect(createList).toContain(create);
    expect(createList).not.toContain(dup);
    expect(createList).not.toContain(hubspotNone);

    const review = await writebackList(env.DB, "review", 100, 0);
    const r = review.items.find((i) => i.email === dup);
    expect(r?.matches).toHaveLength(1);
    expect(await emailsIn("flag_no_consent")).toContain(noConsentFlag);

    // Nur lesend: nichts verändert
    expect(await writebackCounts(env.DB)).toEqual(before);
    const row = await env.DB.prepare(`SELECT crm_newsletter_flag FROM contacts WHERE email = ?`).bind(setFlag).first<{ crm_newsletter_flag: number }>();
    expect(row?.crm_newsletter_flag).toBe(0);
  });

  it("schließt Kontakte aus, nimmt sie wieder auf und löscht nur Kontakte ohne Photovate-ID", async () => {
    const now = new Date().toISOString();
    const lokal = `wb-lokal-${uid()}@example.test`;
    const lokal2 = `wb-lokal2-${uid()}@example.test`;
    const pv = `wb-pv-${uid()}@example.test`;
    const idLokal = await contact({ email: lokal, status: "subscribed" });
    const idLokal2 = await contact({ email: lokal2, status: "subscribed" });
    const idPv = await contact({ email: pv, status: "subscribed", pv: true });
    await env.DB.prepare(
      `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, occurred_at) VALUES (?, ?, 'email', 'newsletter', 'confirmed', 'import', 'hubspot', ?)`,
    )
      .bind(`01C${uid().toUpperCase()}${uid().toUpperCase()}BBBBBBB`, idLokal2, now)
      .run();

    // Suche
    const found = await writebackList(env.DB, "create", 50, 0, lokal.toUpperCase());
    expect(found.items.map((i) => i.email)).toEqual([lokal]);

    // Ausschließen → nicht mehr unter „anlegen“, sondern unter „ausgeschlossen“
    expect(await setWritebackExcluded(env.DB, [idLokal, idPv], true, "team@example.test", now)).toBe(2);
    expect(await emailsIn("create")).not.toContain(lokal);
    expect(await emailsIn("set_flag")).not.toContain(pv);
    const excl = await writebackList(env.DB, "excluded", 50, 0, lokal);
    expect(excl.items[0]).toMatchObject({ email: lokal, writeback_excluded_by: "team@example.test" });

    // Wieder aufnehmen
    expect(await setWritebackExcluded(env.DB, [idLokal], false, "team@example.test", now)).toBe(1);
    expect(await emailsIn("create")).toContain(lokal);

    // Löschen: ohne Photovate-ID wirklich löschen; beim Photovate-Kontakt nur Einwilligung entfernen, keine Sperre
    const res = await removeContacts(env.DB, [idLokal2, idPv], "team@example.test", now);
    expect(res).toEqual({ deleted: 1, consentRemoved: 1, skipped: 0 });
    const pvRow = await env.DB.prepare(`SELECT status FROM contacts WHERE id = ?`).bind(idPv).first<{ status: string }>();
    expect(pvRow?.status).toBe("none");
    expect(await countRows("suppressions", "address = ?", pv)).toBe(0);
    expect(await countRows("consents", "contact_id = ? AND action = 'revoked' AND method = 'admin'", idPv)).toBe(1);
    expect(await countRows("contacts", "id = ?", idLokal2)).toBe(0);
    expect(await countRows("consents", "contact_id = ?", idLokal2)).toBe(0);
    expect(await countRows("contacts", "id = ?", idPv)).toBe(1);
    const ev = await env.DB.prepare(`SELECT data FROM events WHERE type = 'contact.deleted' AND instr(data, ?) > 0`).bind(idLokal2).first<{ data: string }>();
    expect(JSON.parse(ev!.data)).toMatchObject({ contactId: idLokal2, by: "team@example.test" });
    expect(ev!.data).not.toContain(lokal2);
  });

  it("prüft die übergebenen IDs", () => {
    expect(sanitizeIds([])).toBeNull();
    expect(sanitizeIds("x")).toBeNull();
    expect(sanitizeIds(["01ABCDEFGHJK", "x'; DROP"])).toBeNull();
    expect(sanitizeIds(Array.from({ length: 201 }, (_, i) => `01ABCDEFGH${i}`))).toBeNull();
    expect(sanitizeIds(["01ABCDEFGHJK", "01ABCDEFGHJK"])).toEqual(["01ABCDEFGHJK"]);
  });
});
