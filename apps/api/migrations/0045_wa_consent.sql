-- WhatsApp: Einwilligung je Gespräch (Telefonnummer), Bestätigungsanfragen und Vorlagen (2026-12-30).
-- Die Einwilligung gehört zur WhatsApp-Nummer → am Gespräch (wa_threads); Verlauf zusätzlich in consents (channel whatsapp), wenn ein Kontakt zugeordnet ist.
ALTER TABLE wa_threads ADD COLUMN consent_status TEXT;      -- requested | granted | declined | revoked
ALTER TABLE wa_threads ADD COLUMN consent_at TEXT;
ALTER TABLE wa_threads ADD COLUMN consent_method TEXT;      -- whatsapp_button, chat_button, link, phone, …
ALTER TABLE wa_threads ADD COLUMN consent_source TEXT;      -- Formular bzw. Notiz
ALTER TABLE wa_threads ADD COLUMN consent_by TEXT;          -- Team-E-Mail bei Vermerk von Hand
CREATE INDEX idx_wa_threads_consent ON wa_threads(contact_id) WHERE consent_status = 'granted';

-- Antworten auf Knöpfe: wamid der Nachricht mit dem Knopf (context.id) bzw. Knopf-Kennung (interaktive Knöpfe).
ALTER TABLE wa_messages ADD COLUMN reply_to TEXT;
ALTER TABLE wa_messages ADD COLUMN reply_id TEXT;
ALTER TABLE wa_messages ADD COLUMN template_name TEXT;

-- Bitten um Bestätigung (nach Formular-Häkchen, im Chat) und deren Ergebnis; Zeile je Anfrage = Nachweis.
CREATE TABLE wa_consent_requests (
  id            TEXT PRIMARY KEY,
  contact_id    TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  thread_id     TEXT REFERENCES wa_threads(id) ON DELETE SET NULL,
  phone         TEXT,
  kind          TEXT NOT NULL,                 -- form | chat | template | link | stop | manual
  source        TEXT,                          -- Formularname bzw. Notiz
  lead_id       TEXT,
  consent_text  TEXT,
  status        TEXT NOT NULL,                 -- pending | sent | granted | declined | revoked | failed | skipped
  wamid         TEXT,                          -- gesendete Bestätigungsnachricht
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_at       TEXT,
  error         TEXT,
  created_at    TEXT NOT NULL,
  sent_at       TEXT,
  answered_at   TEXT,
  reply_at      TEXT                           -- Dank/Bestätigung an den Kunden verschickt (oder bewusst nicht)
);
CREATE INDEX idx_wa_consent_due ON wa_consent_requests(next_at) WHERE status = 'pending';
CREATE INDEX idx_wa_consent_wamid ON wa_consent_requests(wamid);
CREATE INDEX idx_wa_consent_reply ON wa_consent_requests(answered_at) WHERE reply_at IS NULL AND answered_at IS NOT NULL;
CREATE INDEX idx_wa_consent_contact ON wa_consent_requests(contact_id, created_at);
CREATE INDEX idx_wa_consent_phone ON wa_consent_requests(phone, created_at);

-- Vorlagen (Abgleich mit Meta) + eigene Angaben (Ersatztexte).
CREATE TABLE wa_templates (
  id               TEXT PRIMARY KEY,           -- ULID
  meta_id          TEXT,
  name             TEXT NOT NULL,
  language         TEXT NOT NULL,
  category         TEXT,
  status           TEXT NOT NULL,
  param_format     TEXT NOT NULL DEFAULT 'NAMED',
  body             TEXT NOT NULL DEFAULT '',
  footer           TEXT,
  buttons          TEXT NOT NULL DEFAULT '[]', -- Schnellantworten (Texte)
  variables        TEXT NOT NULL DEFAULT '[]',
  fallbacks        TEXT NOT NULL DEFAULT '{}',
  sendable         INTEGER NOT NULL DEFAULT 1, -- 0 = Kopfzeile mit Bild/Variable, Link-Knopf mit Variable o. Ä. (nicht im Cockpit sendbar)
  rejected_reason  TEXT,
  created_by       TEXT,
  created_at       TEXT NOT NULL,
  synced_at        TEXT,
  UNIQUE (name, language)
);
