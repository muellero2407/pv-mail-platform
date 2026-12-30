-- Frei anlegbare Rollen (2026-12-30): Die Rollen stehen jetzt in settings key 'roles',
-- admin_users.role darf deshalb jede Rollen-ID enthalten. SQLite kann eine CHECK-Bedingung nicht entfernen →
-- Tabelle neu aufbauen (keine Fremdschlüssel verweisen auf admin_users).
CREATE TABLE admin_users_new (
  email        TEXT PRIMARY KEY,
  name         TEXT,
  role         TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  created_by   TEXT,
  updated_at   TEXT NOT NULL,
  updated_by   TEXT,
  last_seen_at TEXT
);
INSERT INTO admin_users_new (email, name, role, active, created_at, created_by, updated_at, updated_by, last_seen_at)
  SELECT email, name, role, active, created_at, created_by, updated_at, updated_by, last_seen_at FROM admin_users;
DROP TABLE admin_users;
ALTER TABLE admin_users_new RENAME TO admin_users;
