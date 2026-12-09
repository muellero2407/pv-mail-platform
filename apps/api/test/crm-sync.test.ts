import { env } from "cloudflare:test";
import { crmContact, FakeCrmAdapter, type CrmDeal, type CrmLookups } from "@pv/shared";
import { describe, expect, it } from "vitest";
import { berlinHourOf, CrmSync } from "../src/crm/sync.js";
import { countRows, insertContact } from "./helpers.js";

const uid = () => crypto.randomUUID();
const lookups: CrmLookups = {
  dealStatuses: [{ id: "st-new", name: "New", meta: { internalId: 1 } }, { id: "st-won", name: "Won", meta: { internalId: 2 } }],
  sources: [{ id: "src-1", name: "Newsletter Hubspot" }],
  tags: [{ id: "tag-1", name: "Kunde" }],
  projectTypes: [{ id: "pt-1", name: "Wallbox" }],
};

function deal(partial: Partial<CrmDeal> & { externalId: string; contactExternalId: string }): CrmDeal {
  return { dealNumber: null, statusId: "st-new", projectTypeId: null, sourceId: null, archived: false, amount: null, createdAt: null, updatedAt: null, ...partial };
}

/** Lässt einen Lauf vollständig durchlaufen (im Test viele Etappen je Aufruf). */
async function runToEnd(sync: CrmSync) {
  for (let i = 0; i < 50; i++) {
    const r = await sync.tick("test");
    if (r.status !== "running") return r;
  }
  throw new Error("Abgleich endet nicht");
}

const contactRow = (pvId: string) =>
  env.DB.prepare(`SELECT * FROM contacts WHERE photovate_id = ?`).bind(pvId).first<Record<string, unknown>>();

describe("Photovate-Abgleich (CrmSync)", () => {
  it("importiert Kontakte, Projekte und Listen; Status immer none; verknüpft per E-Mail", async () => {
    const system = `t-${uid()}`;
    const [a, b, c] = [uid(), uid(), uid()];
    // Bereits vorhandener, noch nicht verknüpfter Kontakt (z. B. aus HubSpot) mit Einwilligung
    const linkedEmail = `link-${uid()}@example.test`;
    await insertContact(`01JLINK${uid().replace(/-/g, "").slice(0, 19).toUpperCase()}`, linkedEmail, "subscribed");

    const crm = new FakeCrmAdapter(
      [
        crmContact({ externalId: a, email: `a-${a}@example.test`, emails: [`a-${a}@example.test`], firstName: "Erika", birthDate: "1971-05-03", newsletterFlag: true, tags: ["Kunde"] }),
        crmContact({ externalId: b, email: linkedEmail, emails: [linkedEmail], lastName: "Verknüpft" }),
        crmContact({ externalId: c, phone: "+49 (170) 123-4567", archived: true }),
      ],
      [deal({ externalId: uid(), contactExternalId: a, amount: 18500 })],
      lookups,
    );
    const result = await runToEnd(new CrmSync(env.DB, crm, { system, pageSize: 2, maxSteps: 10 }));
    expect(result.status).toBe("success");

    const ra = await contactRow(a);
    expect(ra).toMatchObject({ status: "none", first_name: "Erika", birth_date: "1971-05-03", crm_newsletter_flag: 1, source: "photovate" });
    expect(JSON.parse(String(ra!.attributes))).toMatchObject({ crm: { tags: ["Kunde"] } });

    // Verknüpfung per eindeutiger E-Mail: Einwilligung bleibt erhalten
    const rb = await contactRow(b);
    expect(rb).toMatchObject({ email: linkedEmail, status: "subscribed", last_name: "Verknüpft" });
    expect(await countRows("contacts", "email = ?", linkedEmail)).toBe(1);

    expect(await contactRow(c)).toMatchObject({ phone: "+491701234567", crm_archived: 1, email: null });

    const d = await env.DB.prepare(`SELECT * FROM crm_deals WHERE photovate_contact_id = ?`).bind(a).first<Record<string, unknown>>();
    expect(d).toMatchObject({ contact_id: ra!.id, status_id: "st-new", amount: 18500 });
    expect(await countRows("crm_lookups", "system = ?", system)).toBe(5);

    const log = await env.DB.prepare(`SELECT kind, records_total, records_ok, records_failed FROM sync_log WHERE system = ?`).bind(system).first();
    expect(log).toEqual({ kind: "full", records_total: 4, records_ok: 4, records_failed: 0 });
  });

  it("überschreibt nie den Einwilligungs-Status und schreibt Unverändertes nicht neu", async () => {
    const system = `t-${uid()}`;
    const id = uid();
    const crm = new FakeCrmAdapter([crmContact({ externalId: id, email: `s-${id}@example.test`, firstName: "Alt" })], [], lookups);
    const t0 = new Date("2026-12-10T10:00:00.000Z");
    let now = t0;
    const sync = new CrmSync(env.DB, crm, { system, maxSteps: 10, now: () => now });
    await runToEnd(sync);

    await env.DB.prepare(`UPDATE contacts SET status = 'subscribed' WHERE photovate_id = ?`).bind(id).run();
    const before = await contactRow(id);

    // Unverändert → kein Neuschreiben (updated_at bleibt)
    now = new Date(t0.getTime() + 16 * 60_000);
    expect((await runToEnd(sync)).kind).toBe("incremental");
    expect((await contactRow(id))!.updated_at).toBe(before!.updated_at);

    // Änderung im CRM → Felder aktualisiert, Status bleibt subscribed
    crm.contacts[0] = { ...crm.contacts[0]!, firstName: "Neu", updatedAt: new Date(now.getTime() + 60_000).toISOString() };
    now = new Date(t0.getTime() + 32 * 60_000);
    await runToEnd(sync);
    expect(await contactRow(id)).toMatchObject({ first_name: "Neu", status: "subscribed" });
  });

  it("meldet Statuswechsel und neue Projekte als Ereignis (nicht beim Erstimport)", async () => {
    const system = `t-${uid()}`;
    const [cid, d1, d2] = [uid(), uid(), uid()];
    const crm = new FakeCrmAdapter([crmContact({ externalId: cid })], [deal({ externalId: d1, contactExternalId: cid })], lookups);
    let now = new Date("2026-12-10T12:00:00.000Z");
    const sync = new CrmSync(env.DB, crm, { system, maxSteps: 10, now: () => now });

    // Erstimport nur dann „initial“, wenn crm_deals leer ist – andere Tests haben schon Projekte angelegt.
    await env.DB.prepare(`DELETE FROM crm_deals`).run();
    await runToEnd(sync);
    expect(await countRows("events", "type = 'crm.deal.created' AND data LIKE ?", `%${d1}%`)).toBe(0);

    crm.deals[0] = { ...crm.deals[0]!, statusId: "st-won", updatedAt: "2026-12-10T12:10:00.000Z" };
    crm.deals.push(deal({ externalId: d2, contactExternalId: cid, updatedAt: "2026-12-10T12:10:00.000Z" }));
    now = new Date("2026-12-10T12:20:00.000Z");
    await runToEnd(sync);

    const changed = await env.DB.prepare(`SELECT data FROM events WHERE type = 'crm.deal.status_changed' AND data LIKE ?`).bind(`%${d1}%`).first<{ data: string }>();
    expect(JSON.parse(changed!.data)).toMatchObject({ from: "st-new", to: "st-won" });
    expect(await countRows("events", "type = 'crm.deal.created' AND data LIKE ?", `%${d2}%`)).toBe(1);
    const row = await env.DB.prepare(`SELECT status_id, previous_status_id, status_changed_at FROM crm_deals WHERE photovate_id = ?`).bind(d1).first();
    expect(row).toEqual({ status_id: "st-won", previous_status_id: "st-new", status_changed_at: now.toISOString() });
  });

  it("markiert im CRM gelöschte Kontakte nur nach fehlerfreiem Vollabgleich", async () => {
    const system = `t-${uid()}`;
    const [keep, gone] = [uid(), uid()];
    const crm = new FakeCrmAdapter([crmContact({ externalId: keep }), crmContact({ externalId: gone })], [], lookups);
    let now = new Date("2026-12-11T10:00:00.000Z");
    const sync = new CrmSync(env.DB, crm, { system, maxSteps: 10, now: () => now });
    await runToEnd(sync);

    crm.contacts.splice(1, 1);
    now = new Date("2026-12-13T01:30:00.000Z"); // nachts (02:30 deutscher Zeit), > 20 h nach dem letzten Vollabgleich
    const r = await runToEnd(sync);
    expect(r.kind).toBe("full");
    expect((await contactRow(gone))!.crm_deleted_at).toBe(now.toISOString());
    expect((await contactRow(keep))!.crm_deleted_at).toBeNull();
  });

  it("wiederholt bei Abruffehlern und bricht nach 5 Fehlversuchen ab", async () => {
    const system = `t-${uid()}`;
    const crm = new FakeCrmAdapter([], [], lookups);
    crm.listContacts = async () => {
      throw new Error("HTTP 503");
    };
    const sync = new CrmSync(env.DB, crm, { system, maxSteps: 10 });
    const first = await sync.tick("test"); // lookups ok, contacts schlägt fehl → pausiert
    expect(first.status).toBe("paused");
    for (let i = 0; i < 4; i++) await sync.tick("test");
    const log = await env.DB.prepare(`SELECT status, error FROM sync_log WHERE system = ?`).bind(system).first();
    expect(log).toEqual({ status: "failed", error: "HTTP 503" });
  });

  it("berlinHourOf rechnet Sommer- und Winterzeit richtig", () => {
    expect(berlinHourOf(new Date("2026-12-13T01:30:00.000Z"))).toBe(2); // MEZ
    expect(berlinHourOf(new Date("2026-07-01T01:30:00.000Z"))).toBe(3); // MESZ
    expect(berlinHourOf(new Date("2026-12-13T23:30:00.000Z"))).toBe(0);
  });

  it("verhindert parallele Etappen (Sperre) und ist ohne Fälligkeit untätig", async () => {
    const system = `t-${uid()}`;
    const crm = new FakeCrmAdapter([crmContact({ externalId: uid() })], [], lookups);
    let now = new Date("2026-12-10T15:00:00.000Z");
    const sync = new CrmSync(env.DB, crm, { system, maxSteps: 1, now: () => now });
    const jobId = await sync.startJob("full", "admin:test@example.test");
    await env.DB.prepare(`UPDATE sync_log SET locked_until = ? WHERE id = ?`).bind("2026-12-10T15:01:00.000Z", jobId).run();
    expect((await sync.tick("test")).action).toBe("locked");

    await env.DB.prepare(`UPDATE sync_log SET locked_until = NULL WHERE id = ?`).bind(jobId).run();
    await runToEnd(sync);
    expect(await env.DB.prepare(`SELECT triggered_by FROM sync_log WHERE id = ?`).bind(jobId).first()).toEqual({ triggered_by: "admin:test@example.test" });

    now = new Date("2026-12-10T15:05:00.000Z"); // < 15 min, tagsüber
    expect((await sync.tick("test")).action).toBe("idle");
  });
});
