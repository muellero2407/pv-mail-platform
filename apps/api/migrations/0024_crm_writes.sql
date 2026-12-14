-- Schreiben nach Photovate (Anfragen als Lead, Newsletter-Haken, Notizen, Aufgaben).
-- Alles läuft über eine Warteschlange mit Protokoll; jeder Bereich ist einzeln abschaltbar (settings `crm_write`, Standard AUS).

CREATE TABLE crm_writes (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('lead', 'newsletter_flag', 'note', 'task')),
  contact_id       TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  lead_id          TEXT REFERENCES leads(id) ON DELETE SET NULL,
  automation_run_id TEXT,
  payload          TEXT NOT NULL DEFAULT '{}',   -- was geschrieben werden soll (JSON)
  result           TEXT NOT NULL DEFAULT '{}',   -- Photovate-IDs der angelegten Datensätze (Zwischenstand bei mehreren Schritten)
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'skipped', 'cancelled')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT,
  last_error       TEXT,
  dedupe_key       TEXT UNIQUE,
  created_by       TEXT,                         -- E-Mail aus Access bzw. 'auto'
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  done_at          TEXT
);
CREATE INDEX idx_crm_writes_due ON crm_writes(next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_crm_writes_created ON crm_writes(created_at);
CREATE INDEX idx_crm_writes_contact ON crm_writes(contact_id, created_at);
CREATE INDEX idx_crm_writes_lead ON crm_writes(lead_id);

-- Photovate-Lead, der aus dieser Anfrage angelegt wurde.
ALTER TABLE leads ADD COLUMN crm_lead_id TEXT;

-- Newsletter-Haken: letzter Übertragungsversuch (nach Fehler erst später erneut).
ALTER TABLE contacts ADD COLUMN crm_flag_attempt_at TEXT;

-- Kontakte, deren Haken in Photovate vom Status bei uns abweicht (klein → Minuten-Takt ohne Vollscan).
CREATE INDEX idx_contacts_flag_due ON contacts(id)
  WHERE photovate_id IS NOT NULL AND crm_deleted_at IS NULL AND writeback_excluded_at IS NULL
    AND ((status = 'subscribed' AND crm_newsletter_flag = 0)
      OR (status IN ('unsubscribed', 'bounced', 'complained') AND crm_newsletter_flag = 1));
