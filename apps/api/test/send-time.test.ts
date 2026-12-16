import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { loadSendTime } from "../src/tracking/insights.js";
import { newId } from "../src/lib/ids.js";

describe("Versandzeit-Empfehlung (API)", () => {
  it("wertet Klicks je Wochentag/Stunde in deutscher Zeit aus und ignoriert automatische", async () => {
    const db = env.DB;
    const now = new Date("2026-12-16T12:00:00Z");
    const stmts = [];
    for (const started of ["2026-12-01T08:00:00Z", "2026-12-03T17:00:00Z", "2026-12-08T09:00:00Z"]) {
      stmts.push(
        db.prepare(`INSERT INTO campaigns (id, channel, name, status, started_at, created_at, updated_at) VALUES (?, 'email', 'Versandzeit-Test', 'sent', ?, ?, ?)`).bind(newId(), started, started, started),
      );
    }
    // Donnerstag 10.12.2026, 17:xx UTC = 18 Uhr deutscher Zeit: 300 echte Klicks …
    for (let i = 0; i < 300; i++) {
      stmts.push(
        db
          .prepare(`INSERT INTO events (id, type, channel, data, occurred_at, created_at) VALUES (?, 'email.click', 'email', '{"auto":false}', ?, ?)`)
          .bind(newId(), "2026-12-10T17:20:00.000Z", "2026-12-10T17:20:00.000Z"),
      );
    }
    // … und 20 automatische Klicks am Montag, die nicht zählen.
    for (let i = 0; i < 20; i++) {
      stmts.push(
        db
          .prepare(`INSERT INTO events (id, type, channel, data, occurred_at, created_at) VALUES (?, 'email.click', 'email', '{"auto":true}', ?, ?)`)
          .bind(newId(), "2026-12-14T08:00:00.000Z", "2026-12-14T08:00:00.000Z"),
      );
    }
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));

    const r = await loadSendTime(db, now);
    expect(r.basis).toBe("own");
    expect(r.campaigns).toBeGreaterThanOrEqual(3);
    expect(r.slots[0]!.weekday).toBe(3);
    expect([16, 17, 18]).toContain(r.slots[0]!.hour);
  });
});
