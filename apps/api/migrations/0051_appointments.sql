-- Terminbestätigungen aus dem Photovate-Kalender (2026-12-31). Photovate wird nur gelesen.
-- crm_appointments: Spiegel der Termine der eingeschalteten Terminarten (ohne Titel/Beschreibung/Notizen).
CREATE TABLE crm_appointments (
  id TEXT PRIMARY KEY,                 -- Photovate appointments.id
  type_id TEXT,
  type_name TEXT,
  planned INTEGER NOT NULL DEFAULT 0,  -- Status „Planned“
  start_at TEXT NOT NULL,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  deal_id TEXT,
  order_id TEXT,
  number TEXT,                         -- Projekt- bzw. Auftragsnummer
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  crm_updated_at TEXT,
  confirmed_start_at TEXT,             -- Zeit, die der Kunde zuletzt mitgeteilt bekam (bzw. beim Einschalten schon kannte)
  deleted_at TEXT,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_crm_appointments_start ON crm_appointments (start_at);

-- Vorschläge zur Freigabe: nichts geht automatisch raus.
CREATE TABLE appointment_notices (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new', 'move', 'cancel', 'remind')),
  contact_id TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  start_at TEXT NOT NULL,              -- Terminzeit, für die die Nachricht gilt
  prev_start_at TEXT,                  -- bei Verschiebung: bisher mitgeteilte Zeit
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'expired')),
  channel TEXT,                        -- email | whatsapp
  subject TEXT,                        -- gesendeter (bzw. angepasster) Betreff
  body TEXT,                           -- gesendeter (bzw. angepasster) Text
  note TEXT,
  error TEXT,                          -- letzter Sendefehler (Vorschlag bleibt offen)
  message_id TEXT,                     -- messages.id bzw. wa_messages.id
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_appointment_notices_status ON appointment_notices (status, start_at);
CREATE INDEX idx_appointment_notices_appt ON appointment_notices (appointment_id);
CREATE INDEX idx_appointment_notices_contact ON appointment_notices (contact_id);
CREATE UNIQUE INDEX uq_appointment_notices_remind ON appointment_notices (appointment_id, start_at) WHERE kind = 'remind';
