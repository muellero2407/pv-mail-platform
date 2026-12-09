import { Hono } from "hono";
import { isValidEmail, normalizeAddress } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { addSuppressionStmt, findSuppression } from "../suppressions/repo.js";
import type { AppEnv } from "../types.js";

/**
 * Nur diese Gründe dürfen im Admin wieder freigegeben werden.
 * Abmeldungen und Beschwerden sind Willensäußerungen der Empfänger (DSGVO/UWG)
 * und lassen sich nur durch eine neue Einwilligung aufheben – nie per Klick im Admin.
 */
export const RELEASABLE_REASONS = ["hard_bounce", "manual"] as const;

/**
 * Darf der angemeldete Nutzer diesen Eintrag freigeben?
 * Hardbounce/manuell: ja. Abmeldung/Beschwerde: nur die eigene Adresse – dann ist die
 * Reaktivierung die eigene, per Cloudflare Access nachgewiesene Willensäußerung.
 */
function canRelease(row: { reason: string; address: string }, userEmail: string): boolean {
  return (RELEASABLE_REASONS as readonly string[]).includes(row.reason) || isOwnAddress(row.address, userEmail);
}

function isOwnAddress(address: string, userEmail: string): boolean {
  return !!userEmail && address === normalizeAddress("email", userEmail);
}

const REASONS = ["hard_bounce", "complaint", "unsubscribe", "manual"] as const;
const MAX_LIMIT = 200;

interface SuppressionRow {
  id: string;
  channel: string;
  address: string;
  reason: string;
  source: string | null;
  details: string;
  created_at: string;
}

export function suppressionRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const reason = c.req.query("reason") ?? "";
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "100", 10) || 100, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);

    const where: string[] = [];
    const binds: unknown[] = [];
    if (q) {
      // LIKE-Sonderzeichen maskieren, damit „_“ in Adressen nicht als Platzhalter wirkt.
      where.push(`address LIKE ? ESCAPE '\\'`);
      binds.push(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    }
    if (reason) {
      if (!(REASONS as readonly string[]).includes(reason)) return c.json({ error: "invalid_reason" }, 400);
      where.push(`reason = ?`);
      binds.push(reason);
    }
    const user = c.get("user").email;
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [rows, total] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, channel, address, reason, source, details, created_at FROM suppressions
         ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
        .bind(...binds, limit, offset)
        .all<SuppressionRow>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM suppressions ${whereSql}`)
        .bind(...binds)
        .first<{ n: number }>(),
    ]);

    return c.json({
      items: rows.results.map((r) => ({
        ...r,
        details: safeJson(r.details),
        releasable: canRelease(r, user),
        own: isOwnAddress(r.address, user),
      })),
      total: total?.n ?? 0,
      limit,
      offset,
    });
  });

  /** Adresse manuell sperren (z. B. auf Wunsch per Telefon oder Mail). */
  app.post("/", async (c) => {
    const body = await c.req.json<{ address?: string; note?: string }>().catch(() => null);
    const address = body?.address?.trim() ?? "";
    if (!isValidEmail(address)) return c.json({ error: "invalid_email" }, 400);
    const note = (body?.note ?? "").trim().slice(0, 500);
    const user = c.get("user").email;

    const existing = await findSuppression(c.env.DB, "email", address);
    if (existing) return c.json({ error: "already_suppressed", reason: existing.reason }, 409);

    const normalized = normalizeAddress("email", address);
    await c.env.DB.batch([
      addSuppressionStmt(c.env.DB, {
        channel: "email",
        address: normalized,
        reason: "manual",
        source: "admin",
        details: { by: user, note: note || undefined },
      }),
      insertEventStmt(c.env.DB, {
        type: "suppression.added",
        channel: "email",
        data: { address: normalized, reason: "manual", by: user, note: note || undefined },
      }),
    ]);
    const created = await findSuppression(c.env.DB, "email", normalized);
    return c.json({ item: created }, 201);
  });

  /**
   * Eintrag freigeben – Hardbounce und manuelle Sperre; Abmeldung/Beschwerde nur bei der eigenen Adresse.
   * Der Kontakt-Status wird bewusst NICHT geändert: Ein Newsletter geht weiterhin nur an „subscribed“.
   */
  app.delete("/:id", async (c) => {
    const row = await c.env.DB.prepare(
      `SELECT id, channel, address, reason, source, details, created_at FROM suppressions WHERE id = ?`,
    )
      .bind(c.req.param("id"))
      .first<SuppressionRow>();
    if (!row) return c.json({ error: "not_found" }, 404);
    const user = c.get("user").email;
    if (!canRelease(row, user)) {
      return c.json({ error: "not_releasable", reason: row.reason }, 403);
    }

    await c.env.DB.batch([
      c.env.DB.prepare(`DELETE FROM suppressions WHERE id = ?`).bind(row.id),
      insertEventStmt(c.env.DB, {
        type: "suppression.removed",
        channel: row.channel,
        data: {
          address: row.address,
          reason: row.reason,
          source: row.source,
          details: safeJson(row.details),
          suppressedAt: row.created_at,
          by: user,
          self: isOwnAddress(row.address, user),
        },
      }),
    ]);
    return c.json({ ok: true });
  });

  return app;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
