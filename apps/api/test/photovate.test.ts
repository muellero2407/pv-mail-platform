import { describe, expect, it } from "vitest";
import { CONTACT_COLUMNS, PhotovateAdapter, PhotovateApiError, toBerlinDate, toUtcIso } from "../src/crm/photovate.js";

// Erfundene Testdaten im Aufbau der echten Photovate-Antwort (enhanced_contacts / deals).
const contactRow = {
  id: "11111111-1111-4111-8111-111111111111",
  type: "customer",
  first_name: " Erika ",
  last_name: "Musterfrau",
  company_name: null,
  primary_email: "Erika.Musterfrau@Example.TEST",
  all_emails: "erika.musterfrau@example.test, buero@example.test, kein-at",
  primary_phone: "+49 170 1234567",
  street: "Sonnenweg 1",
  postal_code: "12345",
  city: "Solarstadt",
  country_code: "de",
  tags: "Kunde, Ansprechpartner",
  archive: null,
  newsletter: true,
  date_of_birth: "1971-05-02T23:00:00+00:00",
  salutation: "female",
  title: "",
  updated_at: "2026-11-11T07:55:31",
};

const dealRow = {
  id: "22222222-2222-4222-8222-222222222222",
  contact_id: contactRow.id,
  deal_number: "P-1001",
  status_id: "33333333-3333-4333-8333-333333333333",
  project_type_id: null,
  source_id: "44444444-4444-4444-8444-444444444444",
  is_archived: false,
  order_amount: "18500.50",
  created_at: "2026-08-17T05:31:44+00:00",
  updated_at: "2026-09-07T14:57:33+00:00",
};

interface Call {
  url: URL;
  headers: Headers;
}

function fakeFetch(responses: Array<Response | Error | ((url: URL) => Response)>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init?.headers) });
    const next = responses.shift();
    if (!next) throw new Error(`Unerwarteter Aufruf: ${url}`);
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url) : next;
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function adapter(fetchImpl: typeof fetch, sleeps: number[] = []) {
  return new PhotovateAdapter({
    restUrl: "https://pv.example.test/rest/v1/",
    anonKey: "anon-test",
    apiToken: "token-test",
    fetch: fetchImpl,
    sleep: async (ms) => void sleeps.push(ms),
  });
}

describe("Photovate-Adapter", () => {
  it("fragt Kontakte mit Schlüssel-Headern und nur den freigegebenen Spalten ab", async () => {
    const { impl, calls } = fakeFetch([json([contactRow])]);
    const res = await adapter(impl).listContacts({ limit: 10 });

    const call = calls[0]!;
    expect(call.url.origin + call.url.pathname).toBe("https://pv.example.test/rest/v1/enhanced_contacts");
    expect(call.headers.get("apikey")).toBe("anon-test");
    expect(call.headers.get("authorization")).toBe("Bearer token-test");
    const select = call.url.searchParams.get("select")!.split(",");
    expect(select).toEqual([...CONTACT_COLUMNS]);
    // Datensparsamkeit: sensible Felder werden nie abgefragt.
    for (const forbidden of ["person_iban", "company_iban", "person_tax_number", "company_tax_number", "notes", "latitude"]) {
      expect(select).not.toContain(forbidden);
    }
    expect(call.url.searchParams.get("order")).toBe("id.asc");
    expect(call.url.searchParams.get("limit")).toBe("10");
    expect(res.nextCursor).toBeNull();
  });

  it("bildet Kontakte korrekt ab (E-Mails normalisiert, Tags, Zeitzone, Newsletter-Haken)", async () => {
    const { impl } = fakeFetch([json([contactRow])]);
    const [c] = (await adapter(impl).listContacts()).items;
    expect(c).toEqual({
      externalId: contactRow.id,
      email: "erika.musterfrau@example.test",
      emails: ["erika.musterfrau@example.test", "buero@example.test"],
      phone: "+49 170 1234567",
      firstName: "Erika",
      lastName: "Musterfrau",
      company: null,
      street: "Sonnenweg 1",
      postalCode: "12345",
      city: "Solarstadt",
      country: "DE",
      tags: ["Kunde", "Ansprechpartner"],
      contactType: "customer",
      birthDate: "1971-05-03",
      salutation: "female",
      title: null,
      archived: false,
      newsletterFlag: true,
      updatedAt: "2026-11-11T07:55:31.000Z",
    });
  });

  it("blättert per Cursor und filtert nach Änderungsdatum", async () => {
    const page = Array.from({ length: 2 }, (_, i) => ({ ...contactRow, id: `00000000-0000-4000-8000-00000000000${i}` }));
    const { impl, calls } = fakeFetch([json(page), json([])]);
    const pv = adapter(impl);

    const first = await pv.listContacts({ limit: 2, updatedSince: "2026-12-01T10:00:00.000Z" });
    expect(first.nextCursor).toBe(page[1]!.id);
    // enhanced_contacts.updated_at hat keine Zeitzone → Vergleich ohne „Z“.
    expect(calls[0]!.url.searchParams.get("updated_at")).toBe("gte.2026-12-01T10:00:00.000");

    const second = await pv.listContacts({ limit: 2, cursor: first.nextCursor, updatedSince: "2026-12-01T10:00:00.000Z" });
    expect(calls[1]!.url.searchParams.get("id")).toBe(`gt.${page[1]!.id}`);
    expect(second).toEqual({ items: [], nextCursor: null });

    await expect(pv.listContacts({ cursor: "1,id.gt.0" })).rejects.toThrow("Ungültiger Cursor");
  });

  it("liest Projekte (Deals) und behält bei deals die Zeitzone im Filter", async () => {
    const { impl, calls } = fakeFetch([json([dealRow])]);
    const res = await adapter(impl).listDeals({ updatedSince: "2026-12-01T10:00:00.000Z" });
    expect(calls[0]!.url.pathname).toBe("/rest/v1/deals");
    expect(calls[0]!.url.searchParams.get("updated_at")).toBe("gte.2026-12-01T10:00:00.000Z");
    expect(res.items[0]).toEqual({
      externalId: dealRow.id,
      contactExternalId: contactRow.id,
      dealNumber: "P-1001",
      statusId: dealRow.status_id,
      projectTypeId: null,
      sourceId: dealRow.source_id,
      archived: false,
      amount: 18500.5,
      createdAt: "2026-08-17T05:31:44.000Z",
      updatedAt: "2026-09-07T14:57:33.000Z",
    });
  });

  it("lädt Status, Quellen, Tags und Projektarten", async () => {
    const byTable: Record<string, unknown[]> = {
      deal_statuses: [{ id: "s1", status: "Won", internal_id: 2, sort_order: 998, is_template: true }],
      sources: [{ id: "q1", name: "Newsletter Hubspot", is_deleted: false, is_system: false }],
      tags: [{ id: "t1", name: "Kunde" }],
      project_types: [{ id: "p1", name: "Wallbox", is_deleted: false }],
    };
    const route = (url: URL) => json(byTable[url.pathname.split("/").at(-1)!]);
    const { impl } = fakeFetch([route, route, route, route]);
    const l = await adapter(impl).getLookups();
    expect(l.dealStatuses).toEqual([{ id: "s1", name: "Won", meta: { internalId: 2, sortOrder: 998, isTemplate: true } }]);
    expect(l.sources[0]).toMatchObject({ name: "Newsletter Hubspot" });
    expect(l.tags).toEqual([{ id: "t1", name: "Kunde" }]);
    expect(l.projectTypes[0]).toMatchObject({ name: "Wallbox", meta: { deleted: false } });
  });

  it("getContact prüft die ID und liefert null, wenn nichts gefunden wird", async () => {
    const { impl, calls } = fakeFetch([json([])]);
    const pv = adapter(impl);
    expect(await pv.getContact("kein-uuid")).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await pv.getContact(contactRow.id)).toBeNull();
    expect(calls[0]!.url.searchParams.get("id")).toBe(`eq.${contactRow.id}`);
  });

  it("wiederholt bei 503/Netzwerkfehler, aber nicht bei 401", async () => {
    const sleeps: number[] = [];
    const { impl } = fakeFetch([json({ message: "busy" }, 503), new Error("connection reset"), json([contactRow])]);
    const res = await adapter(impl, sleeps).listContacts();
    expect(res.items).toHaveLength(1);
    expect(sleeps).toEqual([500, 2000]);

    const denied = fakeFetch([json({ code: "PGRST301", message: "JWT invalid" }, 401)]);
    const err = await adapter(denied.impl).listContacts().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PhotovateApiError);
    expect(err).toMatchObject({ status: 401, retryable: false });
    expect((err as Error).message).toContain("PGRST301");

    const down = fakeFetch([json({}, 502), json({}, 502), json({}, 502)]);
    await expect(adapter(down.impl).listContacts()).rejects.toMatchObject({ status: 502 });
  });

  it("verweigert unvollständige Konfiguration", () => {
    expect(() => new PhotovateAdapter({ restUrl: "https://x.test", anonKey: "a", apiToken: "" })).toThrow();
    expect(() => new PhotovateAdapter({ restUrl: "http://x.test", anonKey: "a", apiToken: "b" })).toThrow();
  });

  it("toBerlinDate bildet das Kalenderdatum in deutscher Zeit", () => {
    expect(toBerlinDate("1971-05-02T23:00:00+00:00")).toBe("1971-05-03"); // Mitternacht MEZ
    expect(toBerlinDate("1980-07-14T22:00:00+00:00")).toBe("1980-07-15"); // Mitternacht MESZ
    expect(toBerlinDate("1965-01-20T00:00:00+00:00")).toBe("1965-01-20");
    expect(toBerlinDate(null)).toBeNull();
  });

  it("toUtcIso liest Zeitstempel ohne Zone als UTC", () => {
    expect(toUtcIso("2026-11-11T07:55:31")).toBe("2026-11-11T07:55:31.000Z");
    expect(toUtcIso("2026-08-17T05:31:44+02:00")).toBe("2026-08-17T03:31:44.000Z");
    expect(toUtcIso("2026-11-11T07:55:31.123456")).toBe("2026-11-11T07:55:31.123Z");
    expect(toUtcIso(null)).toBeNull();
    expect(toUtcIso("quatsch")).toBeNull();
  });
});
