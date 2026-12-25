import { Hono } from "hono";
import { isRole, normalizeUserEmail, normalizeUserName, PERMISSION_LABELS, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_PERMISSIONS, ROLES } from "@pv/shared";
import type { AdminUserRow } from "../auth/users.js";
import { insertEventStmt } from "../lib/events.js";
import { nowIso } from "../lib/time.js";
import type { AppEnv } from "../types.js";

/** Benutzerverwaltung (nur Administratoren, siehe auth/permissions.ts). */
export function userRoutes() {
  const app = new Hono<AppEnv>();

  const list = (db: D1Database) =>
    db.prepare(`SELECT * FROM admin_users ORDER BY active DESC, lower(coalesce(name, email))`).all<AdminUserRow>().then((r) => r.results);

  const activeAdmins = async (db: D1Database, without?: string) =>
    (
      await db
        .prepare(`SELECT COUNT(*) AS n FROM admin_users WHERE role = 'admin' AND active = 1 AND email != ?`)
        .bind(without ?? "")
        .first<{ n: number }>()
    )?.n ?? 0;

  app.get("/", async (c) => {
    const items = await list(c.env.DB);
    return c.json({
      items: items.map((u) => ({ ...u, active: !!u.active })),
      setup: items.length === 0,
      me: c.get("account").email,
      roles: ROLES.map((id) => ({ id, label: ROLE_LABELS[id], description: ROLE_DESCRIPTIONS[id], permissions: ROLE_PERMISSIONS[id] })),
      permissions: PERMISSION_LABELS,
    });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ email?: unknown; name?: unknown; role?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const email = normalizeUserEmail(body.email);
    if (!email) return c.json({ error: "invalid_email" }, 400);
    if (!isRole(body.role)) return c.json({ error: "invalid_role" }, 400);
    const name = normalizeUserName(body.name);
    const db = c.env.DB;
    const by = c.get("account").email;
    const now = nowIso();

    if (await db.prepare(`SELECT 1 FROM admin_users WHERE email = ?`).bind(email).first()) return c.json({ error: "user_exists" }, 409);

    const stmts: D1PreparedStatement[] = [];
    // Erster Eintrag: wer ihn anlegt, wird zuerst Administrator – sonst sperrt man sich selbst aus.
    const empty = ((await db.prepare(`SELECT COUNT(*) AS n FROM admin_users`).first<{ n: number }>())?.n ?? 0) === 0;
    if (empty && email !== by) {
      stmts.push(
        db
          .prepare(`INSERT INTO admin_users (email, name, role, active, created_at, created_by, updated_at, updated_by, last_seen_at) VALUES (?, NULL, 'admin', 1, ?, ?, ?, ?, ?)`)
          .bind(by, now, by, now, by, now),
        insertEventStmt(db, { type: "user.created", data: { email: by, role: "admin", by, setup: true } }),
      );
    }
    const role = empty && email === by ? "admin" : body.role;
    stmts.push(
      db
        .prepare(`INSERT INTO admin_users (email, name, role, active, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`)
        .bind(email, name, role, now, by, now, by),
      insertEventStmt(db, { type: "user.created", data: { email, role, by } }),
    );
    await db.batch(stmts);
    return c.json({ ok: true, items: (await list(db)).map((u) => ({ ...u, active: !!u.active })) }, 201);
  });

  app.put("/:email", async (c) => {
    const email = normalizeUserEmail(decodeURIComponent(c.req.param("email")));
    if (!email) return c.json({ error: "invalid_email" }, 400);
    const body = await c.req.json<{ name?: unknown; role?: unknown; active?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const db = c.env.DB;
    const user = await db.prepare(`SELECT * FROM admin_users WHERE email = ?`).bind(email).first<AdminUserRow>();
    if (!user) return c.json({ error: "not_found" }, 404);

    const role = body.role === undefined ? user.role : body.role;
    if (!isRole(role)) return c.json({ error: "invalid_role" }, 400);
    const active = body.active === undefined ? !!user.active : body.active === true;
    const name = body.name === undefined ? user.name : normalizeUserName(body.name);
    if ((role !== "admin" || !active) && user.role === "admin" && user.active && (await activeAdmins(db, email)) === 0) {
      return c.json({ error: "last_admin", message: "Es muss mindestens ein aktiver Administrator bleiben." }, 409);
    }
    const by = c.get("account").email;
    await db.batch([
      db
        .prepare(`UPDATE admin_users SET name = ?, role = ?, active = ?, updated_at = ?, updated_by = ? WHERE email = ?`)
        .bind(name, role, active ? 1 : 0, nowIso(), by, email),
      insertEventStmt(db, {
        type: "user.updated",
        data: { email, by, ...(role !== user.role ? { role: { from: user.role, to: role } } : {}), ...(active !== !!user.active ? { active } : {}) },
      }),
    ]);
    return c.json({ ok: true });
  });

  app.delete("/:email", async (c) => {
    const email = normalizeUserEmail(decodeURIComponent(c.req.param("email")));
    if (!email) return c.json({ error: "invalid_email" }, 400);
    const db = c.env.DB;
    const user = await db.prepare(`SELECT * FROM admin_users WHERE email = ?`).bind(email).first<AdminUserRow>();
    if (!user) return c.json({ error: "not_found" }, 404);
    if (user.role === "admin" && user.active && (await activeAdmins(db, email)) === 0) {
      return c.json({ error: "last_admin", message: "Es muss mindestens ein aktiver Administrator bleiben." }, 409);
    }
    await db.batch([
      db.prepare(`DELETE FROM admin_users WHERE email = ?`).bind(email),
      insertEventStmt(db, { type: "user.deleted", data: { email, role: user.role, by: c.get("account").email } }),
    ]);
    return c.json({ ok: true });
  });

  return app;
}
