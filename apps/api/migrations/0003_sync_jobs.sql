-- Phase 2c: Abgleich in Etappen (Workers-Free: ca. 10 ms CPU je Aufruf)
-- sync_log-Zeile = Abgleich-Lauf; Fortschritt (Stufe + Cursor) als JSON in sync_log.cursor.
ALTER TABLE sync_log ADD COLUMN locked_until TEXT;      -- Sperre gegen parallele Etappen
ALTER TABLE sync_log ADD COLUMN triggered_by TEXT;      -- cron | admin:<email>
CREATE INDEX idx_sync_log_status ON sync_log(system, status, started_at);

-- Prüfwert der CRM-Felder: unveränderte Datensätze werden nicht neu geschrieben
ALTER TABLE contacts ADD COLUMN crm_hash TEXT;
ALTER TABLE crm_deals ADD COLUMN crm_hash TEXT;
ALTER TABLE crm_deals ADD COLUMN crm_synced_at TEXT;   -- zuletzt im CRM gesehen (Löscherkennung)
