import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("Migration 0002 (Photovate)", () => {
  it("neue Kontakte haben standardmäßig den Status none, unbekannte Status werden abgewiesen", async () => {
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO contacts (id, email, created_at, updated_at) VALUES ('01JTESTMIGRATIONDEFAULT000', 'mig@example.test', ?, ?)`)
      .bind(now, now)
      .run();
    const row = await env.DB.prepare(`SELECT status, crm_newsletter_flag, crm_archived FROM contacts WHERE id = '01JTESTMIGRATIONDEFAULT000'`).first();
    expect(row).toEqual({ status: "none", crm_newsletter_flag: 0, crm_archived: 0 });
    await expect(env.DB.prepare(`UPDATE contacts SET status = 'quatsch' WHERE id = '01JTESTMIGRATIONDEFAULT000'`).run()).rejects.toThrow(/CHECK/);
  });

  it("legt crm_deals und crm_lookups an", async () => {
    const tables = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('crm_deals', 'crm_lookups') ORDER BY name`).all<{ name: string }>();
    expect(tables.results.map((t) => t.name)).toEqual(["crm_deals", "crm_lookups"]);
  });
});
