import { Hono } from "hono";
import {
  ADMIN_ROLE_ID,
  AREA_HINTS,
  AREA_LABELS,
  AREAS,
  EXTRA_LABELS,
  EXTRAS,
  LEVEL_LABELS,
  MAX_ROLES,
  allRoles,
  normalizeRoleDef,
  normalizeUserEmail,
  normalizeUserName,
  resolveRole,
  roleIdFromName,
  type RoleDef,
} from "@pv/shared";
import { loadRoles, ROLES_KEY, type AdminUserRow } from "../auth/users.js";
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

  const saveRoles = (db: D1Database, roles: RoleDef[], by: string) =>
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(ROLES_KEY, JSON.stringify({ items: roles }), nowIso(), by);

  const rolesView = async (db: D1Database) => {
    const roles = await loadRoles(db);
    const counts = await db.prepare(`SELECT role, COUNT(*) AS n FROM admin_users GROUP BY role`).all<{ role: string; n: number }>();
    const n = new Map(counts.results.map((r) => [r.role, r.n]));
    return allRoles(roles).map((r) => ({ ...r, fixed: r.id === ADMIN_ROLE_ID, users: n.get(r.id) ?? 0 }));
  };

  app.get("/", async (c) => {
    const items = await list(c.env.DB);
    return c.json({
      items: items.map((u) => ({ ...u, active: !!u.active })),
      setup: items.length === 0,
      me: c.get("account").email,
      roles: await rolesView(c.env.DB),
      areas: AREAS.map((id) => ({ id, label: AREA_LABELS[id], hint: AREA_HINTS[id] })),
      extras: EXTRAS.map((id) => ({ id, label: EXTRA_LABELS[id] })),
      levels: LEVEL_LABELS,
      maxRoles: MAX_ROLES,
    });
  });

  // ---------------------------------------------------------------- Rollen
  app.post("/roles", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const db = c.env.DB;
    const roles = await loadRoles(db);
    if (roles.length >= MAX_ROLES) return c.json({ error: "too_many_roles", message: `Höchstens ${MAX_ROLES} Rollen.` }, 409);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ error: "name_required" }, 400);
    if (allRoles(roles).some((r) => r.name.toLowerCase() === name.toLowerCase())) return c.json({ error: "role_name_taken" }, 409);
    // Vorlage: eine bestehende Rolle kopieren, sonst alles unsichtbar.
    const from = typeof body.from === "string" ? resolveRole(body.from, roles) : null;
    const id = roleIdFromName(name, roles.map((r) => r.id));
    const role = normalizeRoleDef({ ...(from ?? {}), ...body, id, name, description: body.description ?? from?.description ?? "" }, id);
    if (!role) return c.json({ error: "invalid_role" }, 400);
    const by = c.get("account").email;
    await db.batch([saveRoles(db, [...roles, role], by), insertEventStmt(db, { type: "role.created", data: { id, name: role.name, by } })]);
    return c.json({ ok: true, role, roles: await rolesView(db) }, 201);
  });

  app.put("/roles/:id", async (c) => {
    const id = c.req.param("id");
    if (id === ADMIN_ROLE_ID) return c.json({ error: "role_fixed", message: "Die Rolle Administrator lässt sich nicht ändern." }, 409);
    const db = c.env.DB;
    const roles = await loadRoles(db);
    const old = roles.find((r) => r.id === id);
    if (!old) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const role = normalizeRoleDef({ ...old, ...body, id }, id);
    if (!role) return c.json({ error: "invalid_role" }, 400);
    if (allRoles(roles).some((r) => r.id !== id && r.name.toLowerCase() === role.name.toLowerCase())) return c.json({ error: "role_name_taken" }, 409);
    const by = c.get("account").email;
    await db.batch([
      saveRoles(db, roles.map((r) => (r.id === id ? role : r)), by),
      insertEventStmt(db, { type: "role.updated", data: { id, name: role.name, by } }),
    ]);
    return c.json({ ok: true, role, roles: await rolesView(db) });
  });

  app.delete("/roles/:id", async (c) => {
    const id = c.req.param("id");
    if (id === ADMIN_ROLE_ID) return c.json({ error: "role_fixed" }, 409);
    const db = c.env.DB;
    const roles = await loadRoles(db);
    const role = roles.find((r) => r.id === id);
    if (!role) return c.json({ error: "not_found" }, 404);
    const used = (await db.prepare(`SELECT COUNT(*) AS n FROM admin_users WHERE role = ?`).bind(id).first<{ n: number }>())?.n ?? 0;
    if (used) return c.json({ error: "role_in_use", message: `Die Rolle ist noch ${used} Benutzer(n) zugewiesen.`, users: used }, 409);
    const by = c.get("account").email;
    await db.batch([
      saveRoles(db, roles.filter((r) => r.id !== id), by),
      insertEventStmt(db, { type: "role.deleted", data: { id, name: role.name, by } }),
    ]);
    return c.json({ ok: true, roles: await rolesView(db) });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ email?: unknown; name?: unknown; role?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const email = normalizeUserEmail(body.email);
    if (!email) return c.json({ error: "invalid_email" }, 400);
    const db = c.env.DB;
    if (typeof body.role !== "string" || !resolveRole(body.role, await loadRoles(db))) return c.json({ error: "invalid_role" }, 400);
    const name = normalizeUserName(body.name);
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
    if (typeof role !== "string" || (role !== user.role && !resolveRole(role, await loadRoles(db)))) return c.json({ error: "invalid_role" }, 400);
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
