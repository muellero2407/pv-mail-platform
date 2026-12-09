-- Phase 2b: Photovate-Abgleich
-- Entscheidungen des Nutzers vom 2026-12-09:
--   * neuer Kontakt-Status 'none' = keine Newsletter-Einwilligung (Standard für CRM-Kontakte)
--   * Geburtsdatum wird aus Photovate übernommen

-- ---------------------------------------------------------------------------
-- contacts.status um 'none' erweitern.
-- WICHTIG: Die Tabelle NICHT neu anlegen/löschen – DROP TABLE löst die
-- Fremdschlüssel-Aktionen aus (consents/contact_tags würden per CASCADE gelöscht,
-- messages/events/leads.contact_id auf NULL gesetzt). Stattdessen nur die Spalte tauschen.
-- ---------------------------------------------------------------------------
ALTER TABLE contacts ADD COLUMN status_new TEXT NOT NULL DEFAULT 'none'
  CHECK (status_new IN ('none','pending','subscribed','unsubscribed','bounced','complained'));
UPDATE contacts SET status_new = status;
DROP INDEX idx_contacts_status;
ALTER TABLE contacts DROP COLUMN status;
ALTER TABLE contacts RENAME COLUMN status_new TO status;
CREATE INDEX idx_contacts_status ON contacts(status);

-- Zusätzliche Kontaktfelder aus dem CRM
ALTER TABLE contacts ADD COLUMN birth_date TEXT;                                  -- YYYY-MM-DD
ALTER TABLE contacts ADD COLUMN crm_newsletter_flag INTEGER NOT NULL DEFAULT 0;   -- Haken in Photovate (KEINE Einwilligung)
ALTER TABLE contacts ADD COLUMN crm_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts ADD COLUMN crm_deleted_at TEXT;                              -- in Photovate nicht mehr vorhanden
ALTER TABLE contacts ADD COLUMN crm_updated_at TEXT;                              -- updated_at laut Photovate (UTC)
CREATE INDEX idx_contacts_crm_deleted ON contacts(crm_deleted_at);

-- ---------------------------------------------------------------------------
-- Projekte (Photovate „deals“) – Grundlage für Automationen (Phase 5) und
-- Conversion-Rückmeldung (Phase 6)
-- ---------------------------------------------------------------------------
CREATE TABLE crm_deals (
  id                    TEXT PRIMARY KEY,                -- ULID
  photovate_id          TEXT NOT NULL UNIQUE,
  photovate_contact_id  TEXT NOT NULL,
  contact_id            TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  deal_number           TEXT,
  status_id             TEXT,
  previous_status_id    TEXT,
  status_changed_at     TEXT,                            -- wann wir einen Statuswechsel erkannt haben
  project_type_id       TEXT,
  source_id             TEXT,
  archived              INTEGER NOT NULL DEFAULT 0,
  amount                REAL,
  crm_created_at        TEXT,
  crm_updated_at        TEXT,
  crm_deleted_at        TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX idx_crm_deals_contact ON crm_deals(contact_id);
CREATE INDEX idx_crm_deals_pv_contact ON crm_deals(photovate_contact_id);
CREATE INDEX idx_crm_deals_status ON crm_deals(status_id, status_changed_at);

-- Nachschlagelisten aus dem CRM (Projektstatus, Quellen, Tags, Projektarten)
CREATE TABLE crm_lookups (
  system          TEXT NOT NULL,                         -- photovate
  kind            TEXT NOT NULL CHECK (kind IN ('deal_status','source','tag','project_type')),
  external_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  meta            TEXT NOT NULL DEFAULT '{}',
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (system, kind, external_id)
);
