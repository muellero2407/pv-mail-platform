import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { runAppointmentTick, saveAppointmentSettings } from "../src/appointments/sync.js";
import { DEFAULT_APPT_SETTINGS } from "@pv/shared";
import { RecordingMailProvider } from "./helpers.js";

const TYPE_B = crypto.randomUUID();
const TYPE_X = crypto.randomUUID();
const PLANNED = crypto.randomUUID();
const PRELIM = crypto.randomUUID();

interface Appt {
  id: string;
  type_id: string;
  status_id: string;
  start_date: string;
  end_date: string | null;
  is_all_day: boolean;
  deal_contact_id: string | null;
  order_contact_id: string | null;
  deal_number: string | null;
  order_number: string | null;
  updated_at: string;
  location: string | null;
}

/** Nachgebauter Photovate-Kalender (nur GET, wie die echte Abfrage). */
class FakeCalendar {
  appts: Appt[] = [];
  writes = 0;
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if ((init?.method ?? "GET") !== "GET") {
      this.writes++;
      return new Response("nur lesen", { status: 405 });
    }
    const url = new URL(input);
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const q = url.searchParams;
    if (path === "appointment_types")
      return Response.json([
        { id: TYPE_B, name: "Besichtigungstermin ", is_deleted: false },
        { id: TYPE_X, name: "Dach", is_deleted: false },
      ]);
    if (path === "appointment_statuses") return Response.json([{ id: PLANNED, status: "Planned" }, { id: PRELIM, status: "Preliminary" }]);
    if (path === "enhanced_appointments") {
      const types = (q.get("type_id") ?? "").replace(/^in\.\(|\)$/g, "").split(",");
      const and = (q.get("and") ?? "").replace(/^\(|\)$/g, "").split(",").filter(Boolean);
      const rows = this.appts.filter((a) => {
        if (!types.includes(a.type_id)) return false;
        for (const cond of and) {
          const [field, , value] = cond.split(/\.(gte)\./);
          const v = field === "updated_at" ? a.updated_at : a.start_date;
          if (v < value!) return false;
        }
        return true;
      });
      rows.sort((x, y) => x.updated_at.localeCompare(y.updated_at));
      return Response.json(rows.map(({ location: _l, ...r }) => ({ ...r, appointment_type: "x" })));
    }
    if (path === "appointments") {
      const ids = (q.get("id") ?? "").replace(/^in\.\(|\)$/g, "").split(",");
      const rows = this.appts.filter((a) => ids.includes(a.id));
      return Response.json(q.get("select") === "id" ? rows.map((a) => ({ id: a.id })) : rows.map((a) => ({ id: a.id, location: a.location })));
    }
    return Response.json([]);
  };
  add(o: Partial<Appt> & { start: Date; contact: string }): Appt {
    const a: Appt = {
      id: crypto.randomUUID(),
      type_id: TYPE_B,
      status_id: PLANNED,
      start_date: o.start.toISOString(),
      end_date: new Date(o.start.getTime() + 3_600_000).toISOString(),
      is_all_day: false,
      deal_contact_id: o.contact,
      order_contact_id: null,
      deal_number: "P-2027-0142",
      order_number: null,
      updated_at: new Date().toISOString(),
      location: "Musterstraße 4\n97631 Bad Königshofen",
      ...o,
    };
    delete (a as Partial<Appt> & { start?: Date; contact?: string }).start;
    delete (a as Partial<Appt> & { contact?: string }).contact;
    this.appts.push(a);
    return a;
  }
  touch(a: Appt, change: Partial<Appt>) {
    Object.assign(a, change, { updated_at: new Date().toISOString() });
  }
}

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "vertrieb@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}

const cal = new FakeCalendar();
const provider = new RecordingMailProvider();
const app = createApp({ accessKeys: () => keys, mailProvider: () => provider, crmFetch: cal.fetch });
const e = () => ({ ...(env as unknown as Env), PHOTOVATE_API_TOKEN: "test-token" }) as Env;
const api = async (path: string, method = "GET", body?: unknown) =>
  app.request(`/api/admin/appointments${path}`, { method, headers: await auth(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, e());
const tick = (now = new Date()) => runAppointmentTick(e(), { fetch: cal.fetch as typeof fetch, now, force: true });
const ulid = () => `01J${crypto.randomUUID().replace(/-/g, "").toUpperCase().replace(/[ILOU]/g, "A").slice(0, 23)}`;
const inDays = (n: number, h = 10) => {
  const d = new Date(Date.now() + n * 86_400_000);
  d.setUTCHours(h, 0, 0, 0);
  return d;
};

async function contact(): Promise<{ id: string; pv: string; email: string }> {
  const id = ulid();
  const pv = crypto.randomUUID();
  const email = `ap-${id.toLowerCase()}@example.test`;
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO contacts (id, photovate_id, email, first_name, last_name, status, created_at, updated_at) VALUES (?, ?, ?, 'Erika', 'Muster', 'none', ?, ?)`,
  )
    .bind(id, pv, email, now, now)
    .run();
  return { id, pv, email };
}

type Item = { id: string; kind: string; status: string; contact: { id: string } | null; prevStartAt: string | null; suggested: string | null };
const pending = async (contactId: string) =>
  ((await (await api("?status=pending")).json()) as { items: Item[] }).items.filter((i) => i.contact?.id === contactId);

describe("Terminbestätigungen", () => {
  it("macht ohne Einschalten nichts", async () => {
    const r = await tick();
    expect(r.ran).toBe(false);
  });

  it("Ausgangsstand ohne Bestätigung, neue Termine zur Freigabe, Senden, Verschieben, Absage – Photovate nur gelesen", async () => {
    const known = await contact();
    const fresh = await contact();
    const other = await contact();
    const kA = cal.add({ start: inDays(5), contact: known.pv });
    cal.add({ start: inDays(5), contact: other.pv, type_id: TYPE_X }); // Art nicht eingeschaltet

    await saveAppointmentSettings(env.DB, { ...DEFAULT_APPT_SETTINGS, enabled: true, typeIds: [TYPE_B] }, new Date().toISOString());
    const r0 = await tick();
    expect(r0.ran).toBe(true);
    expect(r0.error).toBeUndefined();
    expect(await pending(known.id)).toEqual([]); // schon bekannter Termin: keine Bestätigung

    // neuer Termin (vorläufig → erst bei „geplant“)
    const nA = cal.add({ start: inDays(7, 9), contact: fresh.pv, status_id: PRELIM });
    await tick();
    expect(await pending(fresh.id)).toEqual([]);
    cal.touch(nA, { status_id: PLANNED });
    await tick();
    const [n] = await pending(fresh.id);
    expect(n).toMatchObject({ kind: "new", suggested: "email" });
    expect(await pending(other.id)).toEqual([]);

    // Nachricht ansehen: Termin-Platzhalter ausgefüllt, Ort mit Komma
    const detail = (await (await api(`/notices/${n!.id}`)).json()) as { mail: { subject: string; text: string }; channels: { whatsapp: { available: boolean; reason: string } } };
    expect(detail.mail.subject).toContain("Besichtigungstermin");
    expect(detail.mail.text).toContain("Musterstraße 4, 97631 Bad Königshofen");
    expect(detail.mail.text).not.toContain("{{");
    expect(detail.channels.whatsapp.available).toBe(false);

    // ohne Bestätigung kein Versand
    expect((await api(`/notices/${n!.id}/send`, "POST", { channel: "email" })).status).toBe(400);
    const before = provider.sent.length;
    const sent = await api(`/notices/${n!.id}/send`, "POST", { channel: "email", body: "Guten Tag,\n\nTermin am {{termin_datum}} um {{termin_zeit}}.", confirm: true });
    expect(sent.status).toBe(200);
    expect(provider.sent.length).toBe(before + 1);
    const mail = provider.sent.at(-1)!;
    expect(mail.to).toBe(fresh.email);
    expect(mail.text).toMatch(/Termin am \d{2}\.\d{2}\.\d{4} um \d{2}:\d{2} Uhr/);
    expect(await pending(fresh.id)).toEqual([]);
    expect((await api(`/notices/${n!.id}/send`, "POST", { channel: "email", confirm: true })).status).toBe(409);

    // verschoben → Hinweis mit alter Zeit
    cal.touch(nA, { start_date: inDays(8, 13).toISOString() });
    await tick();
    const [m] = await pending(fresh.id);
    expect(m).toMatchObject({ kind: "move" });
    expect(m!.prevStartAt).toBe(inDays(7, 9).toISOString());
    // „Nicht senden“ → gilt als bekannt
    expect((await api(`/notices/${m!.id}/skip`, "POST", { note: "telefonisch" })).status).toBe(200);
    expect(await pending(fresh.id)).toEqual([]);

    // gelöscht → Absage für den bekannten Termin
    cal.appts = cal.appts.filter((a) => a.id !== kA.id);
    await tick();
    const [c] = await pending(known.id);
    expect(c).toMatchObject({ kind: "cancel" });

    expect(cal.writes).toBe(0);
  });

  it("Erinnerung am Vortag ab 8 Uhr, einmal je Termin", async () => {
    const p = await contact();
    // morgen 10 Uhr deutscher Zeit (Winter: 09:00 UTC)
    const tomorrow = inDays(1, 9);
    cal.add({ start: tomorrow, contact: p.pv });
    const now = new Date(tomorrow.getTime() - 86_400_000 - 60 * 60_000); // heute 9 Uhr dt. Zeit
    await tick(now); // neu → Bestätigung
    await env.DB.prepare(`UPDATE settings SET value = json_set(value, '$.remindDate', NULL) WHERE key = 'appointment_sync'`).run();
    await tick(now);
    await tick(now);
    const kinds = (await pending(p.id)).map((i) => i.kind).sort();
    expect(kinds).toEqual(["new", "remind"]);
  });

  it("vorbei = verfallen", async () => {
    const p = await contact();
    cal.add({ start: inDays(2), contact: p.pv });
    await tick();
    expect((await pending(p.id)).length).toBe(1);
    await tick(inDays(3));
    expect(await pending(p.id)).toEqual([]);
  });
});
