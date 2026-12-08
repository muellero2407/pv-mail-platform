import { describe, expect, it } from "vitest";
import { FakeCrmAdapter, FakeLeadSource, normalizeAddress } from "../src/index.js";

const req = (headers: Record<string, string>, body: unknown) => ({
  method: "POST",
  url: "https://example.test/hook",
  headers: new Headers(headers),
  rawBody: JSON.stringify(body),
});

describe("FakeCrmAdapter", () => {
  it("blättert Kontakte seitenweise", async () => {
    const crm = new FakeCrmAdapter(
      Array.from({ length: 5 }, (_, i) => ({ externalId: `pv-${i}`, attributes: {} })),
    );
    const first = await crm.listContacts({ limit: 3 });
    expect(first.contacts).toHaveLength(3);
    const second = await crm.listContacts({ limit: 3, cursor: first.nextCursor });
    expect(second.contacts.map((c) => c.externalId)).toEqual(["pv-3", "pv-4"]);
    expect(second.nextCursor).toBeNull();
  });

  it("lehnt Webhooks ohne gültiges Geheimnis ab", async () => {
    const crm = new FakeCrmAdapter();
    expect(await crm.verifyWebhook(req({}, { type: "x" }))).toBeNull();
    const ev = await crm.verifyWebhook(req({ "x-fake-secret": "fake-secret" }, { type: "contact.updated", externalId: "pv-1" }));
    expect(ev?.externalId).toBe("pv-1");
  });
});

describe("FakeLeadSource", () => {
  it("prüft Schlüssel und liefert Leads ohne implizite Einwilligung", async () => {
    const src = new FakeLeadSource("landingpage");
    expect((await src.verifyRequest(req({}, {}))).ok).toBe(false);
    const leads = await src.parseLead(req({ "x-fake-key": "fake-key" }, { externalLeadId: "l1", contact: { email: "a@b.de" } }));
    expect(leads[0]?.externalLeadId).toBe("l1");
    expect(leads[0]?.marketingConsent).toBeNull();
  });
});

describe("normalizeAddress", () => {
  it("normalisiert E-Mail und Telefon", () => {
    expect(normalizeAddress("email", "  Max@Example.DE ")).toBe("max@example.de");
    expect(normalizeAddress("whatsapp", "+49 (171) 123-45")).toBe("+4917112345");
  });
});
