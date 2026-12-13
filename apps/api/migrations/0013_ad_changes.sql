-- Phase 6b Werbe-Cockpit: Änderungen an Kampagnen (nur nach Bestätigung) mit Protokoll.
CREATE TABLE ad_changes (
  id              TEXT PRIMARY KEY,
  ad_account_id   TEXT REFERENCES ad_accounts(id) ON DELETE SET NULL,
  platform        TEXT NOT NULL CHECK (platform IN ('google_ads','meta')),
  campaign_id     TEXT NOT NULL,
  campaign_name   TEXT,
  action          TEXT NOT NULL CHECK (action IN ('pause','enable','budget')),
  old_value       TEXT,                       -- Status bzw. Tagesbudget (Kontowährung)
  new_value       TEXT,
  status          TEXT NOT NULL CHECK (status IN ('pending','done','failed')),
  error           TEXT,
  token_hash      TEXT NOT NULL UNIQUE,       -- jede Bestätigung nur einmal ausführbar
  requested_by    TEXT,
  created_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX idx_ad_changes_created ON ad_changes(created_at);
