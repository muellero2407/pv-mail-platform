-- Phase 5: Automationen ohne Cloudflare Workflows (Entscheidung des Nutzers 2026-12-13):
-- Wartezeiten liegen in automation_runs.next_run_at, der Minuten-Takt arbeitet fällige Schritte ab.
ALTER TABLE automations ADD COLUMN activated_at TEXT;      -- nur Ereignisse ab hier lösen aus
ALTER TABLE automations ADD COLUMN updated_by TEXT;

ALTER TABLE automation_runs ADD COLUMN next_run_at TEXT;    -- fällig ab (UTC); NULL = beendet
ALTER TABLE automation_runs ADD COLUMN trigger_event_id TEXT;
ALTER TABLE automation_runs ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX idx_automation_runs_event ON automation_runs(automation_id, trigger_event_id);
CREATE INDEX idx_automation_runs_due ON automation_runs(status, next_run_at);
CREATE INDEX idx_automation_runs_contact_auto ON automation_runs(automation_id, contact_id);

-- E-Mails einer Automation sind Newsletter-Entwürfe mit Verweis auf die Automation (gleicher Editor, gleiche Statistik).
ALTER TABLE campaigns ADD COLUMN automation_id TEXT;
CREATE INDEX idx_campaigns_automation ON campaigns(automation_id);
