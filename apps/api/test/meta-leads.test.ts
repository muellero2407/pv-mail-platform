import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hmacSha256Hex, parseLeadgenNotification, toParsedMetaLead } from "../src/leads/meta-ads.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

const SECRET = "meta-app-secret-123";
const TOKEN = "page-token-abc";
const metaEnv = {
  ...env,
  META_APP_SECRET: `altes-geheimnis,${SECRET}`,
  META_VERIFY_TOKEN: "mein-pruefwort",
  META_PAGE_ACCESS_TOKEN: TOKEN,
  META_GRAPH_VERSION: "v27.0",
  META_PAGE_IDS: "",
  LEAD_NOTIFY_EMAIL: "vertrieb@example.test",
};
let n = 0;
// 17-stellige IDs (> 2^53) – dürfen nicht gerundet werden.
const bigId = () => `9${String(Date.now()).padStart(13, "0")}${String(n++).padStart(3, "0")}`;

function notification(leadgenId: string, pageId = "1531253811330") {
  return `{"object":"page","entry":[{"id":${pageId},"time":1438292065,"changes":[{"field":"leadgen","value":{"leadgen_id":${leadgenId},"page_id":${pageId},"form_id":12312312312,"adgroup_id":55555555555,"ad_id":66666666666,"created_time":1440120384}}]}]}`;
}

function graphLead(id: string, email: string, extra: { name: string; values: string[] }[] = []) {
  return {
    id,
    created_time: "2026-12-12T08:49:14+0000",
    ad_id: "66666666666",
    campaign_id: "77777777777",
    form_id: "12312312312",
    field_data: [
      { name: "full_name", values: ["Erika Musterfrau"] },
      { name: "email", values: [email] },
      { name: "phone_number", values: ["+491701234567"] },
      { name: "zip_code", values: ["97631"] },
      { name: "wofür_interessieren_sie_sich?", values: ["Wärmepumpe"] },
      ...extra,
    ],
  };
}

function setup(leads: Record<string, unknown>, status = 200) {
  const calls: string[] = [];
  const provider = new RecordingMailProvider();
  const app = createApp({
    mailProvider: () => provider,
    metaFetch: async (url) => {
      calls.push(url);
      const id = new URL(url).pathname.split("/").pop()!;
      const body = leads[id];
      return body ? new Response(JSON.stringify(body), { status }) : new Response(JSON.stringify({ error: { type: "GraphMethodException", code: 100 } }), { status: 400 });
    },
  });
  return { app, calls, provider };
}

async function post(app: ReturnType<typeof createApp>, raw: string, secret = SECRET, e: object = metaEnv) {
  const sig = await hmacSha256Hex(secret, new TextEncoder().encode(raw));
  return app.request(
    "/webhooks/meta/leads",
    { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw },
    e as unknown as typeof env,
  );
}

describe("Meta-Lead-Ads-Webhook", () => {
  it("beantwortet die Prüfanfrage nur mit richtigem Prüfwort", async () => {
    const app = createApp();
    const q = (token: string) => `/webhooks/meta/leads?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`;
    const ok = await app.request(q("mein-pruefwort"), {}, metaEnv as unknown as typeof env);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("1158201444");
    expect((await app.request(q("falsch"), {}, metaEnv as unknown as typeof env)).status).toBe(403);
    expect((await app.request(q("mein-pruefwort"), {}, env)).status).toBe(503);
  });

  it("liest große IDs verlustfrei", () => {
    const id = "12345678901234567";
    const [change] = parseLeadgenNotification(notification(id))!;
    expect(change).toMatchObject({ leadgenId: id, pageId: "1531253811330", formId: "12312312312", adId: "66666666666" });
    expect(parseLeadgenNotification('{"object":"user","entry":[]}')).toBeNull();
    expect(parseLeadgenNotification("{kaputt")).toBeNull();
  });

  it("lehnt ohne Konfiguration und mit falscher Signatur ab", async () => {
    const { app, calls } = setup({});
    const raw = notification(bigId());
    expect((await post(app, raw, SECRET, env)).status).toBe(503);
    expect((await post(app, raw, "falsches-geheimnis")).status).toBe(403);
    const noSig = await app.request("/webhooks/meta/leads", { method: "POST", body: raw }, metaEnv as unknown as typeof env);
    expect(noSig.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("ruft den Lead ab, speichert ihn ohne Einwilligung, benachrichtigt das Team und erkennt Wiederholungen", async () => {
    const id = bigId();
    const email = `meta-${id}@example.test`;
    const { app, calls, provider } = setup({ [id]: graphLead(id, email.toUpperCase()) });
    const res = await post(app, notification(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stored: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`https://graph.facebook.com/v27.0/${id}?fields=`);

    const lead = await env.DB.prepare(`SELECT * FROM leads WHERE source = 'meta_ads' AND external_lead_id = ?`)
      .bind(id)
      .first<Record<string, string | number | null>>();
    expect(lead).toMatchObject({ form_id: "12312312312", campaign_id: "77777777777", ad_id: "66666666666", ad_group_id: "55555555555", is_test: 0 });
    expect(String(lead!.raw_payload)).not.toContain(TOKEN);

    const contact = await env.DB.prepare(`SELECT * FROM contacts WHERE email = ?`).bind(email).first<Record<string, string | null>>();
    expect(contact).toMatchObject({ status: "none", first_name: "Erika", last_name: "Musterfrau", phone: "+491701234567", postal_code: "97631", source: "meta_ads" });
    expect(await countRows("consents", "contact_id = ?", contact!.id)).toBe(0);

    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.subject).toContain("Meta");
    expect(provider.sent[0]!.html).toContain("Wärmepumpe");

    // Wiederholte Zustellung: kein zweiter Abruf, keine zweite Mail.
    expect((await post(app, notification(id))).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(provider.sent).toHaveLength(1);
  });

  it("verknüpft bestehende Kontakte, ohne den Status zu ändern", async () => {
    const id = bigId();
    const email = `meta-bestand-${id}@example.test`;
    const contactId = `c-meta-${id}`;
    await insertContact(contactId, email, "subscribed");
    const { app } = setup({ [id]: graphLead(id, email) });
    expect((await post(app, notification(id))).status).toBe(200);
    const lead = await env.DB.prepare(`SELECT contact_id FROM leads WHERE external_lead_id = ?`).bind(id).first<{ contact_id: string }>();
    expect(lead?.contact_id).toBe(contactId);
    const c = await env.DB.prepare(`SELECT status FROM contacts WHERE id = ?`).bind(contactId).first<{ status: string }>();
    expect(c?.status).toBe("subscribed");
  });

  it("antwortet 500 (Meta wiederholt), wenn der Abruf scheitert", async () => {
    const id = bigId();
    const { app } = setup({});
    const res = await post(app, notification(id));
    expect(res.status).toBe(500);
    expect(await countRows("leads", "external_lead_id = ?", id)).toBe(0);
  });

  it("erkennt Testtool-Leads und ignoriert fremde Seiten", async () => {
    const id = bigId();
    const testLead = graphLead(id, "x@example.test");
    testLead.field_data = [{ name: "email", values: ["<test lead: dummy data for email>"] }];
    const parsed = toParsedMetaLead(parseLeadgenNotification(notification(id))![0]!, testLead);
    expect(parsed.isTest).toBe(true);
    expect(parsed.contact.email).toBeNull();

    const other = bigId();
    const { app, calls } = setup({ [other]: graphLead(other, `o-${other}@example.test`) });
    const res = await post(app, notification(other, "999"), SECRET, { ...metaEnv, META_PAGE_IDS: "1531253811330" });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});
