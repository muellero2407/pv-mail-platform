import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadBackupState, runBackupTick, saveBackupState, DEFAULT_BACKUP_STATE } from "../src/backup/auto.js";
import type { Env } from "../src/env.js";
import { newId } from "../src/lib/ids.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}

const e = env as unknown as Env;

describe("automatische Datensicherung", () => {
  it("sichert nachts alle Tabellen in Teilen, lädt sie wieder und räumt alte Sicherungen auf", async () => {
    const bucket = e.BACKUPS!;
    expect(bucket).toBeTruthy();
    await saveBackupState(e.DB, { ...DEFAULT_BACKUP_STATE });

    // 2.100 Kontakte → contacts braucht zwei Teile (2.000 je Teil).
    const now = new Date().toISOString();
    const stmts = [];
    for (let i = 0; i < 2100; i++) {
      const id = newId();
      stmts.push(e.DB.prepare(`INSERT INTO contacts (id, email, status, created_at, updated_at) VALUES (?, ?, 'none', ?, ?)`).bind(id, `bk-${id.toLowerCase()}@example.test`, now, now));
    }
    for (let i = 0; i < stmts.length; i += 100) await e.DB.batch(stmts.slice(i, i + 100));
    const contactsTotal = (await e.DB.prepare(`SELECT COUNT(*) AS n FROM contacts`).first<{ n: number }>())!.n;

    // Alte Sicherung (40 Tage) und ein unvollständiger Rest (5 Tage) im Bucket.
    await bucket.put("backups/2026-11-01-0200/manifest.json", JSON.stringify({ format: "mc-marketing-cockpit-backup-parts" }));
    await bucket.put("backups/2026-11-01-0200/contacts/00000.json.gz", "x");
    await bucket.put("backups/2026-12-06-0200/contacts/00000.json.gz", "x");

    // Vor 2 Uhr deutscher Zeit: nichts.
    expect(await runBackupTick(e, new Date("2026-12-10T00:30:00Z"))).toBe("idle");

    // Ab 2 Uhr (01:00 UTC im Winter): Start, dann Etappen bis fertig.
    let t = new Date("2026-12-11T01:05:00Z");
    const results: string[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await runBackupTick(e, t);
      results.push(r);
      if (r === "finished") break;
      t = new Date(t.getTime() + 60_000);
    }
    expect(results[0]).toBe("started");
    expect(results).toContain("finished");
    expect(results).not.toContain("failed");

    const state = await loadBackupState(e.DB);
    expect(state.run).toBeNull();
    expect(state.last?.id).toBe("2026-12-11-0205");
    expect(state.nightlyDate).toBe("2026-12-11");
    // Am selben Tag nicht noch einmal.
    expect(await runBackupTick(e, new Date("2026-12-11T10:00:00Z"))).toBe("idle");

    // Alte Sicherung (> 30 Tage) und unvollständiger Rest gelöscht, neue vorhanden.
    expect(await bucket.head("backups/2026-11-01-0200/manifest.json")).toBeNull();
    expect(await bucket.head("backups/2026-12-06-0200/contacts/00000.json.gz")).toBeNull();

    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    const overview = (await (await app.request("/api/admin/backup/auto", { headers: h }, e)).json()) as {
      available: boolean;
      backups: { id: string; complete: boolean; rows: number }[];
    };
    expect(overview.available).toBe(true);
    expect(overview.backups.map((b) => b.id)).toEqual(["2026-12-11-0205"]);

    const manifest = (await (await app.request("/api/admin/backup/auto/2026-12-11-0205/manifest?start=1", { headers: h }, e)).json()) as {
      tables: { name: string; rows: number; parts: number }[];
    };
    const contacts = manifest.tables.find((x) => x.name === "contacts")!;
    expect(contacts.rows).toBe(contactsTotal);
    expect(contacts.parts).toBe(Math.ceil(contactsTotal / 2000));
    expect(manifest.tables.some((x) => x.name === "d1_migrations" || x.name.startsWith("sqlite_"))).toBe(false);

    let rows = 0;
    for (let p = 0; p < contacts.parts; p++) {
      const r = (await (await app.request(`/api/admin/backup/auto/2026-12-11-0205/part?table=contacts&part=${p}`, { headers: h }, e)).json()) as { rows: { email: string }[] };
      rows += r.rows.length;
    }
    expect(rows).toBe(contactsTotal);

    // Ungültige Angaben
    expect((await app.request("/api/admin/backup/auto/../manifest", { headers: h }, e)).status).toBe(404);
    expect((await app.request("/api/admin/backup/auto", { method: "PUT", headers: h, body: JSON.stringify({ retentionDays: 3 }) }, e)).status).toBe(400);

    // Von Hand: starten, Seite treibt voran, zweiter Start abgelehnt.
    expect((await app.request("/api/admin/backup/auto/run", { method: "POST", headers: h }, e)).status).toBe(200);
    expect((await app.request("/api/admin/backup/auto/run", { method: "POST", headers: h }, e)).status).toBe(409);
    let step = "";
    for (let i = 0; i < 40 && step !== "finished"; i++) {
      step = ((await (await app.request("/api/admin/backup/auto/step", { method: "POST", headers: h }, e)).json()) as { result: string }).result;
    }
    expect(step).toBe("finished");
    const after = await loadBackupState(e.DB);
    expect(after.last?.id).not.toBe("2026-12-11-0205");

    // Löschen
    const del = await app.request(`/api/admin/backup/auto/${after.last!.id}`, { method: "DELETE", headers: h }, e);
    expect(del.status).toBe(200);
    expect((await loadBackupState(e.DB)).last).toBeNull();
  });

  it("dauerhaft behaltene Sicherungen werden nie aufgeräumt und nicht gelöscht", async () => {
    const bucket = e.BACKUPS!;
    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    const manifest = JSON.stringify({ format: "mc-marketing-cockpit-backup-parts", trigger: "nightly", finishedAt: "2026-10-01T01:10:00.000Z", rows: 1, bytes: 1, tables: [] });
    await bucket.put("backups/2026-10-01-0200/manifest.json", manifest);
    await bucket.put("backups/2026-10-02-0200/manifest.json", manifest);
    await bucket.put("backups/2026-10-03-0200/contacts/00000.json.gz", "x");

    const pin = (id: string, body: unknown) => app.request(`/api/admin/backup/auto/${id}/pin`, { method: "PUT", headers: h, body: JSON.stringify(body) }, e);
    expect((await pin("2026-10-01-0200", { pinned: true, note: "  Stand vor\n Umstellung " })).status).toBe(200);
    // Unvollständige Sicherung lässt sich nicht behalten.
    expect((await pin("2026-10-03-0200", { pinned: true })).status).toBe(409);
    expect((await pin("2026-10-01-0200", {})).status).toBe(400);

    const overview = (await (await app.request("/api/admin/backup/auto", { headers: h }, e)).json()) as {
      pinnedCount: number;
      backups: { id: string; pinned: { note: string; by: string } | null }[];
    };
    const item = overview.backups.find((b) => b.id === "2026-10-01-0200")!;
    expect(item.pinned?.note).toBe("Stand vor Umstellung");
    expect(item.pinned?.by).toBe("team@example.test");
    expect(overview.pinnedCount).toBe(1);

    // Löschen gesperrt
    expect((await app.request("/api/admin/backup/auto/2026-10-01-0200", { method: "DELETE", headers: h }, e)).status).toBe(409);

    // Aufräumen: markierte bleibt, alte unmarkierte und Rest weg.
    const { pruneBackups, loadBackupPins } = await import("../src/backup/auto.js");
    const removed = await pruneBackups(bucket, { ...DEFAULT_BACKUP_STATE }, new Date("2026-12-20T03:00:00Z"), await loadBackupPins(e.DB));
    expect(removed).toContain("2026-10-02-0200");
    expect(removed).toContain("2026-10-03-0200");
    expect(removed).not.toContain("2026-10-01-0200");
    expect(await bucket.head("backups/2026-10-01-0200/manifest.json")).not.toBeNull();

    // Markierung entfernen → löschbar
    expect((await pin("2026-10-01-0200", { pinned: false })).status).toBe(200);
    expect((await app.request("/api/admin/backup/auto/2026-10-01-0200", { method: "DELETE", headers: h }, e)).status).toBe(200);
    expect(await bucket.head("backups/2026-10-01-0200/manifest.json")).toBeNull();
  });

  it("Public-Worker und ausgeschaltete Sicherung tun nichts", async () => {
    expect(await runBackupTick({ ...e, WORKER_ROLE: "public" } as Env, new Date("2026-12-12T03:00:00Z"))).toBe("no_bucket");
    expect(await runBackupTick({ ...e, BACKUPS: undefined } as Env, new Date("2026-12-12T03:00:00Z"))).toBe("no_bucket");
    await saveBackupState(e.DB, { ...DEFAULT_BACKUP_STATE, enabled: false });
    expect(await runBackupTick(e, new Date("2026-12-12T03:00:00Z"))).toBe("idle");
    await saveBackupState(e.DB, { ...DEFAULT_BACKUP_STATE });
  });
});
