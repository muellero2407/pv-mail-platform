import { env } from "cloudflare:test";
import { afterAll, describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { runTeamNotifyTick } from "../src/notify/tick.js";
import { RecordingMailProvider, insertContact } from "./helpers.js";

const tEnv = { ...env, ADMIN_BASE_URL: "https://cockpit.example.test" } as Env;
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
// Dienstag, 5. Januar 2027, 10:00 Berliner Zeit
const TUE_10 = new Date("2027-01-05T09:00:00Z");

async function setPrefs(map: Record<string, unknown>) {
  await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('user_prefs', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(JSON.stringify(map), new Date().toISOString())
    .run();
}
async function addUser(email: string, name: string, role: string) {
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT OR REPLACE INTO admin_users (email, name, role, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`)
    .bind(email, name, role, now, now)
    .run();
}
async function addLead(opts: { source: string; plz: string; interest?: string }) {
  const contactId = `c${uid()}`;
  const leadId = `l${uid()}`;
  const now = new Date().toISOString();
  await insertContact(contactId, `${uid()}@kunde.test`, "none");
  await env.DB.prepare(`UPDATE contacts SET first_name = 'Max', last_name = 'Muster', postal_code = ?, city = 'Ort' WHERE id = ?`).bind(opts.plz, contactId).run();
  if (opts.interest) {
    const tagId = `t${uid()}`;
    await env.DB.prepare(`INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)`).bind(tagId, `Interesse: ${opts.interest} ${tagId}`, now).run();
    await env.DB.prepare(`INSERT INTO contact_tags (contact_id, tag_id, created_at) VALUES (?, ?, ?)`).bind(contactId, tagId, now).run();
  }
  await env.DB.prepare(
    `INSERT INTO leads (id, source, raw_payload, contact_id, received_at, updated_at, contact_data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(leadId, opts.source, JSON.stringify({ message: "Bitte um Rückruf" }), contactId, now, now, JSON.stringify({ postal_code: opts.plz }))
    .run();
  await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.received', ?, ?, ?, ?)`)
    .bind(`e${uid()}`, contactId, JSON.stringify({ leadId, source: opts.source, isTest: false }), now, now)
    .run();
  return { leadId, contactId };
}

afterAll(async () => {
  await env.DB.prepare(`DELETE FROM admin_users WHERE email LIKE '%@team-notify.test'`).run();
  await env.DB.prepare(`DELETE FROM sync_log WHERE started_at LIKE '2027-%'`).run();
  await env.DB.prepare(`DELETE FROM settings WHERE key IN ('user_prefs', 'team_notify_cursor', 'team_alert_state', 'team_digest_sent')`).run();
});

describe("Persönliche Benachrichtigungen", () => {
  it("Anfrage-Mail nur an Personen, deren Filter passt; Vertretung im Urlaub; Ruhezeit sammelt", async () => {
    const mails = new RecordingMailProvider();
    await addUser("anna@team-notify.test", "Anna A", "sales");
    await addUser("ben@team-notify.test", "Ben B", "admin");
    await addUser("carla@team-notify.test", "Carla C", "marketing");
    await setPrefs({
      "anna@team-notify.test": { leadMail: true, leadSources: ["meta_ads"] },
      "ben@team-notify.test": { leadMail: true, awayFrom: "2027-01-01", awayUntil: "2027-01-10", deputy: "carla@team-notify.test" },
      "carla@team-notify.test": { leadMail: false, quietEnabled: true, quietStart: "08:00", quietEnd: "12:00" },
    });
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'team_notify_cursor'`).run();
    await runTeamNotifyTick(tEnv, { provider: mails, now: TUE_10 }); // erster Lauf: nur Lesemarke
    expect(mails.sent).toHaveLength(0);

    const { leadId } = await addLead({ source: "landingpage", plz: "97631" });
    await runTeamNotifyTick(tEnv, { provider: mails, now: TUE_10 });
    // Anna: falsche Quelle → nichts. Ben: im Urlaub → Vertretung Carla, die hat Ruhezeit → gesammelt.
    expect(mails.sent).toHaveLength(0);
    const queued = await env.DB.prepare(`SELECT email, subject, link FROM user_notifications WHERE sent_at IS NULL`).all<{ email: string; subject: string; link: string }>();
    expect(queued.results).toHaveLength(1);
    expect(queued.results[0]).toMatchObject({ email: "carla@team-notify.test", link: `https://cockpit.example.test/#/leads?anfrage=${leadId}` });
    expect(queued.results[0]!.subject).toContain("[Vertretung für Ben B] Neue Anfrage: Max Muster");

    // Nach der Ruhezeit (12:30) kommt alles gesammelt in einer Mail.
    await runTeamNotifyTick(tEnv, { provider: mails, now: new Date("2027-01-05T11:30:00Z") });
    expect(mails.sent).toHaveLength(1);
    expect(mails.sent[0]!.to).toBe("carla@team-notify.test");
    expect(mails.sent[0]!.text).toContain("Ruhezeit");
    expect(mails.sent[0]!.text).toContain("Bitte um Rückruf");

    // Meta-Anfrage: Anna bekommt sie sofort, Ben ist zurück (nach dem Urlaub) und bekommt sie selbst.
    await addLead({ source: "meta_ads", plz: "97631" });
    await runTeamNotifyTick(tEnv, { provider: mails, now: new Date("2027-01-11T09:00:00Z") });
    expect(mails.sent.slice(1).map((m) => m.to).sort()).toEqual(["anna@team-notify.test", "ben@team-notify.test"]);
  });

  it("Interessen-Filter und Störungs-Mails nur mit Recht „Einstellungen“", async () => {
    const mails = new RecordingMailProvider();
    await setPrefs({
      "anna@team-notify.test": { leadMail: true, leadInterests: ["Wärmepumpe"], alertMail: true },
      "ben@team-notify.test": { alertMail: true },
    });
    await runTeamNotifyTick(tEnv, { provider: mails, now: TUE_10 }); // Ausgangsstand der Störungen merken
    await addLead({ source: "landingpage", plz: "97631", interest: "Stromspeicher" });
    await runTeamNotifyTick(tEnv, { provider: mails, now: TUE_10 });
    expect(mails.sent).toHaveLength(0);

    await env.DB.prepare(`INSERT INTO sync_log (id, system, direction, kind, status, started_at) VALUES (?, 'photovate', 'inbound', 'delta', 'failed', ?)`)
      .bind(`s${uid()}`, "2027-01-05T09:05:00.000Z")
      .run();
    await runTeamNotifyTick(tEnv, { provider: mails, now: new Date(TUE_10.getTime() + 11 * 60_000) });
    expect(mails.sent.map((m) => m.to)).toEqual(["ben@team-notify.test"]); // Anna (Vertrieb) nicht
    expect(mails.sent[0]!.subject).toContain("Photovate-Abgleich");
    // gleiche Störung → keine zweite Mail
    await runTeamNotifyTick(tEnv, { provider: mails, now: new Date(TUE_10.getTime() + 25 * 60_000) });
    expect(mails.sent).toHaveLength(1);
  });

  it("Tageszusammenfassung einmal am Tag zur gewählten Stunde", async () => {
    const mails = new RecordingMailProvider();
    await setPrefs({ "anna@team-notify.test": { digest: "weekdays", digestHour: 8 } });
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'team_digest_sent'`).run();
    const { leadId } = await addLead({ source: "landingpage", plz: "97631" });
    await env.DB.prepare(`UPDATE leads SET received_at = '2027-01-05T05:00:00.000Z' WHERE id = ?`).bind(leadId).run();
    const day = (iso: string) => runTeamNotifyTick(tEnv, { provider: mails, now: new Date(iso) });
    await day("2027-01-05T06:30:00Z"); // 7:30 → zu früh
    expect(mails.sent).toHaveLength(0);
    await day("2027-01-05T07:05:00Z"); // 8:05
    expect(mails.sent).toHaveLength(1);
    expect(mails.sent[0]!.subject).toMatch(/^Heute zu tun/);
    expect(mails.sent[0]!.text).toContain("neue Anfrage");
    await day("2027-01-05T08:05:00Z"); // gleicher Tag
    expect(mails.sent).toHaveLength(1);
    await day("2027-01-09T08:05:00Z"); // Samstag, nur werktags
    expect(mails.sent).toHaveLength(1);
  });
});
