import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { nextAddressBatch } from "../src/mastr/plants.js";
import { runCampaignTick } from "../src/campaigns/sending.js";
import { runAutomationTick } from "../src/automations/engine.js";
import { runAnniversaryTick } from "../src/automations/anniversaries.js";
import { runScoringTick } from "../src/scoring/engine.js";
import { runEnrichmentTick } from "../src/enrichment/engine.js";
import { runAdsTick } from "../src/ads/sync.js";
import { runConversionTick } from "../src/ads/conversions.js";
import { runCrmTick } from "../src/crm/run.js";
import { runCrmWriteTick } from "../src/crm/writes.js";
import type { Env } from "../src/env.js";

/**
 * D1-Free erlaubt 5 Mio. gelesene Zeilen pro Tag. Der Cron läuft jede Minute (1.440×/Tag),
 * ein Takt ohne Arbeit darf also nur wenige hundert Zeilen lesen – keine Vollscans über contacts/events.
 */
interface Stat {
  sql: string;
  rows: number;
  written: number;
}

function meteredDb(db: D1Database, log: Stat[]): D1Database {
  const note = (sql: string, meta: { rows_read?: number; rows_written?: number } | undefined) =>
    log.push({ sql: sql.replace(/\s+/g, " ").slice(0, 160), rows: meta?.rows_read ?? 0, written: meta?.rows_written ?? 0 });
  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") return (...args: unknown[]) => wrapStmt(target.bind(...args), sql);
        if (prop === "first")
          return async (col?: string) => {
            const r = await target.all();
            note(sql, r.meta);
            const row = r.results[0] as Record<string, unknown> | undefined;
            return row ? (col ? row[col] : row) : null;
          };
        if (prop === "all" || prop === "run")
          return async () => {
            const r = await (target[prop] as () => Promise<D1Result>)();
            note(sql, r.meta);
            return r;
          };
        if (prop === "raw")
          return async (opts?: { columnNames?: boolean }) => {
            const r = await target.all();
            note(sql, r.meta);
            const rows = r.results.map((x) => Object.values(x as object));
            return opts?.columnNames ? [Object.keys((r.results[0] as object) ?? {}), ...rows] : rows;
          };
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => Object.assign(wrapStmt(target.prepare(sql), sql), { __sql: sql });
      if (prop === "batch")
        return async (stmts: (D1PreparedStatement & { __sql?: string })[]) => {
          const res = await target.batch(stmts);
          res.forEach((r, i) => note(stmts[i]?.__sql ?? "batch", r.meta));
          return res;
        };
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

const TICKS: [string, (e: Env) => Promise<unknown>][] = [
  ["campaign", runCampaignTick],
  ["scoring", runScoringTick],
  ["enrichment", runEnrichmentTick],
  // Jahrestage: ab 9 Uhr einmal am Tag, danach nur noch eine Zeile (settings).
  ["anniversary", (e) => runAnniversaryTick(e, new Date("2027-06-01T10:00:00Z"))],
  ["automation", runAutomationTick],
  ["ads", runAdsTick],
  ["conversions", runConversionTick],
  ["crm", runCrmTick],
  // Schreiben nach Photovate: alle Bereiche an (schlimmster Fall), Netz gesperrt (im Leerlauf gibt es nichts zu tun).
  [
    "crm-write",
    (e) =>
      runCrmWriteTick({ ...e, PHOTOVATE_API_TOKEN: "test" }, {
        fetch: async () => {
          throw new Error("kein Netz im Test");
        },
      }),
  ],
];

describe("D1-Lesebudget der Minuten-Takte", () => {
  it("liest im Leerlauf bei 4.500 Kontakten nur wenige Zeilen je Takt", async () => {
    const e = env as unknown as Env;
    const db = e.DB;
    const now = new Date().toISOString();
    // 4.500 Kontakte, alle angereichert und abgeglichen (Zustand im Leerlauf).
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 4500; i++) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO contacts (id, email, postal_code, street, city, status, created_at, updated_at, enriched_at, score_updated_at, plant_checked_at)
             VALUES (?, ?, '97631', 'Hauptstraße 1', 'Bad Königshofen', ?, ?, ?, ?, ?, '9999-12-31')`,
          )
          .bind(`budget-${i}`, `budget-${i}@example.test`, i % 3 ? "subscribed" : "none", now, now, now, now),
      );
    }
    for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500));
    // Scoring eingeschaltet (schlimmster Fall).
    await db
      .prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('scoring', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify({ enabled: true, points: { lead: 30, subscribed: 10, click: 5, interest: 10, open: 1, unsubscribed: -20 }, windowDays: 90, warm: 15, hot: 40, skipWithDeal: true }), now)
      .run();

    await db
      .prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('crm_write', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify({ leads: { enabled: true }, newsletter: { enabled: true }, notes: { enabled: true }, tasks: { enabled: true } }), now)
      .run();

    const report: string[] = [];
    const totals: Record<string, number> = {};
    for (let round = 0; round < 25; round++) {
      for (const [name, fn] of TICKS) {
        const log: Stat[] = [];
        await fn({ ...e, DB: meteredDb(db, log) }).catch(() => undefined);
        const sum = log.reduce((s, x) => s + x.rows, 0);
        if (round === 24) {
          totals[name] = sum;
          for (const s of log.filter((x) => x.rows > 200)) report.push(`${name}: ${s.rows} ← ${s.sql}`);
        }
      }
    }
    console.log("Zeilen je Takt (Leerlauf):", totals, "\n" + report.join("\n"));
    const perTick = Object.values(totals).reduce((a, b) => a + b, 0);
    console.log("Summe je Minute:", perTick, "≈ pro Tag:", perTick * 1440);
    // Leerlauf: höchstens 100 Zeilen je Minute (≈ 144.000/Tag, 3 % des Free-Kontingents).
    expect(perTick).toBeLessThanOrEqual(100);

    // Neuberechnung aller Kontakte (z. B. nach neuen Registerdaten): unveränderte Werte kosten nur enriched_at.
    await db.prepare(`UPDATE contacts SET enriched_at = NULL WHERE id LIKE 'budget-%'`).run();
    const log: Stat[] = [];
    await runEnrichmentTick({ ...e, DB: meteredDb(db, log) });
    const written = log.reduce((s, x) => s + x.written, 0);
    const read = log.reduce((s, x) => s + x.rows, 0);
    console.log("Neuberechnung 200 Kontakte – gelesen:", read, "geschrieben:", written);
    for (let i = 0; i < 30; i++) await runEnrichmentTick(e); // Rest abarbeiten (erste Berechnung setzt Werte)
    await db.prepare(`UPDATE contacts SET enriched_at = NULL WHERE id LIKE 'budget-%'`).run();
    const log2: Stat[] = [];
    await runEnrichmentTick({ ...e, DB: meteredDb(db, log2) });
    const written2 = log2.reduce((s, x) => s + x.written, 0);
    console.log("Zweite Neuberechnung (unverändert) – geschrieben:", written2);
    expect(written2).toBeLessThanOrEqual(200 * 3);
  }, 120_000);
});

describe("D1-Lesebudget der Admin-Seiten", () => {
  it("misst die gelesenen Zeilen je Seitenaufruf", async () => {
    const pair = await generateKeyPair("RS256");
    const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
    const token = await new SignJWT({ email: "team@example.test" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject("user-1")
      .setIssuer("https://test-team.cloudflareaccess.com")
      .setAudience("test-aud")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(pair.privateKey);
    const app = createApp({ accessKeys: () => keys });
    const e = env as unknown as Env;
    const out: Record<string, number> = {};
    const heavy: string[] = [];
    for (const path of [
      "/overview",
      "/crm/contacts",
      "/crm/status",
      "/campaigns",
      "/segments",
      "/automations",
      "/leads",
      "/scoring",
      "/geo",
      "/grid",
      "/mastr",
      "/mastr/suggestions",
      "/tags",
      "/interests",
      "/suppressions",
    ]) {
      const log: Stat[] = [];
      const r = await app.request(`/api/admin${path}`, { headers: { "cf-access-jwt-assertion": token } }, { ...e, DB: meteredDb(e.DB, log) });
      out[`${path} (${r.status})`] = log.reduce((s, x) => s + x.rows, 0);
      for (const s of log.filter((x) => x.rows > 3000)) heavy.push(`${path}: ${s.rows} ← ${s.sql}`);
    }
    // Anschriften-Abgleich: ein Schritt mit 100 offenen Anschriften (Rest abgeglichen).
    await e.DB.prepare(`UPDATE contacts SET plant_checked_at = NULL WHERE id IN (SELECT id FROM contacts WHERE id LIKE 'budget-%' ORDER BY id LIMIT 100)`).run();
    const mlog: Stat[] = [];
    const batch = await nextAddressBatch(meteredDb(e.DB, mlog), "2026-12-13");
    out[`match-step (${batch?.contacts.length ?? 0} Kontakte)`] = mlog.reduce((s, x) => s + x.rows, 0);
    console.log("Zeilen je Seitenaufruf:", out, "\n" + heavy.join("\n"));
  }, 60_000);
});
