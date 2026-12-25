import { isRole, ROLE_PERMISSIONS, roleCan, type Permission, type Role } from "@pv/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types.js";
import { requiredPermission } from "./permissions.js";

export interface Account {
  email: string;
  name: string | null;
  role: Role;
  permissions: Permission[];
  /** true = noch keine Benutzer angelegt: alle Access-Nutzer haben vollen Zugriff. */
  setup: boolean;
}

export interface AdminUserRow {
  email: string;
  name: string | null;
  role: string;
  active: number;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  updated_by: string | null;
  last_seen_at: string | null;
}

const SEEN_INTERVAL_MS = 10 * 60 * 1000;

/** Ermittelt Rolle und Rechte. null = kein Zugang (nicht eingetragen oder gesperrt). */
export async function loadAccount(db: D1Database, email: string, now = new Date()): Promise<Account | null> {
  const key = email.trim().toLowerCase();
  const row = await db
    .prepare(
      `SELECT u.email, u.name, u.role, u.active, u.last_seen_at, (SELECT COUNT(*) FROM admin_users) AS total
       FROM (SELECT 1) LEFT JOIN admin_users u ON u.email = ?`,
    )
    .bind(key)
    .first<{ email: string | null; name: string | null; role: string | null; active: number | null; last_seen_at: string | null; total: number }>();
  if (!row || row.total === 0) {
    return { email: key, name: null, role: "admin", permissions: [...ROLE_PERMISSIONS.admin], setup: true };
  }
  if (!row.email || !row.active || !isRole(row.role)) return null;
  if (!row.last_seen_at || now.getTime() - Date.parse(row.last_seen_at) > SEEN_INTERVAL_MS) {
    await db.prepare(`UPDATE admin_users SET last_seen_at = ? WHERE email = ?`).bind(now.toISOString(), key).run();
  }
  return { email: key, name: row.name, role: row.role, permissions: [...ROLE_PERMISSIONS[row.role]], setup: false };
}

/** Prüft nach dem Access-Login, ob die Person eingetragen ist und die Aktion darf. */
export function requireRole(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const account = await loadAccount(c.env.DB, c.get("user").email);
    if (!account) return c.json({ error: "no_access", message: "Diese Adresse ist im Marketing Cockpit nicht freigeschaltet." }, 403);
    c.set("account", account);
    const path = new URL(c.req.url).pathname.replace(/^\/api\/admin/, "") || "/";
    // Die eigene Anmeldung darf jede/r abfragen.
    if (path === "/me") return next();
    const permission = requiredPermission(c.req.method, path);
    if (!roleCan(account.role, permission)) {
      return c.json({ error: "forbidden", permission, message: "Dafür fehlt die Berechtigung." }, 403);
    }
    return next();
  };
}
