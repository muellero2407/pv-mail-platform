import { ALL_PERMISSIONS, ADMIN_ROLE, hasPermission, normalizeRoles, resolveRole, roleGrants, type Permission, type RoleDef } from "@pv/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types.js";
import { requiredPermission } from "./permissions.js";

export interface Account {
  email: string;
  name: string | null;
  /** Rollen-ID (admin oder eine angelegte Rolle). */
  role: string;
  roleName: string;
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
      `SELECT u.email, u.name, u.role, u.active, u.last_seen_at, (SELECT COUNT(*) FROM admin_users) AS total,
              (SELECT value FROM settings WHERE key = 'roles') AS roles
       FROM (SELECT 1) LEFT JOIN admin_users u ON u.email = ?`,
    )
    .bind(key)
    .first<{ email: string | null; name: string | null; role: string | null; active: number | null; last_seen_at: string | null; total: number; roles: string | null }>();
  if (!row || row.total === 0) {
    return { email: key, name: null, role: ADMIN_ROLE.id, roleName: ADMIN_ROLE.name, permissions: [...ALL_PERMISSIONS], setup: true };
  }
  if (!row.email || !row.active) return null;
  const role = resolveRole(row.role, parseRoles(row.roles));
  if (!role) return null; // Rolle gelöscht: kein Zugang, bis ein Administrator eine neue zuweist
  if (!row.last_seen_at || now.getTime() - Date.parse(row.last_seen_at) > SEEN_INTERVAL_MS) {
    await db.prepare(`UPDATE admin_users SET last_seen_at = ? WHERE email = ?`).bind(now.toISOString(), key).run();
  }
  return { email: key, name: row.name, role: role.id, roleName: role.name, permissions: roleGrants(role), setup: false };
}

export const ROLES_KEY = "roles";

export function parseRoles(value: string | null | undefined): RoleDef[] {
  if (!value) return normalizeRoles(null);
  try {
    return normalizeRoles(JSON.parse(value));
  } catch {
    return normalizeRoles(null);
  }
}

export async function loadRoles(db: D1Database): Promise<RoleDef[]> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(ROLES_KEY).first<{ value: string }>();
  return parseRoles(row?.value);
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
    if (!hasPermission(account.permissions, permission)) {
      return c.json({ error: "forbidden", permission, message: "Dafür fehlt die Berechtigung." }, 403);
    }
    return next();
  };
}
