-- Benutzer und Rollen des Cockpits (2026-12-25). Leere Tabelle = Einrichtungsmodus: alle, die Cloudflare Access
-- hereinlässt, haben wie bisher vollen Zugriff. Der erste gespeicherte Benutzer schaltet die Prüfung ein.
CREATE TABLE admin_users (
  email        TEXT PRIMARY KEY,               -- kleingeschrieben, wie im Access-Login
  name         TEXT,
  role         TEXT NOT NULL CHECK (role IN ('admin', 'marketing', 'sales', 'viewer')),
  active       INTEGER NOT NULL DEFAULT 1,     -- 0 = gesperrt
  created_at   TEXT NOT NULL,
  created_by   TEXT,
  updated_at   TEXT NOT NULL,
  updated_by   TEXT,
  last_seen_at TEXT                            -- letzte Nutzung, höchstens alle 10 min aktualisiert
);
