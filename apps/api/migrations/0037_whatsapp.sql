-- WhatsApp (Phase 7, Etappe 1): Chat-Postfach über die WhatsApp Cloud API (2026-12-25).
-- Ein Gesprächsverlauf je WhatsApp-Nutzer (BSUID user_id, sonst Telefonnummer), Nachrichten in beide Richtungen.
-- Nachrichteninhalte liegen nur hier (D1, EU); bei Meta zusätzlich mit „Local storage“ DE (Einrichtung).
CREATE TABLE wa_threads (
  id                TEXT PRIMARY KEY,                 -- ULID
  wa_user_id        TEXT UNIQUE,                      -- BSUID (contacts[].user_id), immer geliefert
  wa_phone          TEXT,                             -- E.164 (+49…), fehlt bei Nutzern nur mit Benutzernamen
  profile_name      TEXT,
  contact_id        TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  contact_manual    INTEGER NOT NULL DEFAULT 0,       -- 1 = Kontakt von Hand zugeordnet (nicht automatisch ändern)
  last_inbound_at   TEXT,                             -- letzte Kundennachricht → 24-Stunden-Fenster
  last_message_at   TEXT,
  last_preview      TEXT,
  unread            INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_wa_threads_phone ON wa_threads(wa_phone);
CREATE INDEX idx_wa_threads_contact ON wa_threads(contact_id);
CREATE INDEX idx_wa_threads_last ON wa_threads(last_message_at);

CREATE TABLE wa_messages (
  id            TEXT PRIMARY KEY,                     -- ULID
  thread_id     TEXT NOT NULL REFERENCES wa_threads(id) ON DELETE CASCADE,
  direction     TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  wamid         TEXT UNIQUE,                          -- Kennung bei WhatsApp (Doppelzustellungen erkennen)
  type          TEXT NOT NULL,                        -- text, image, template, …
  body          TEXT,
  status        TEXT NOT NULL,                        -- in: received/read · out: accepted/sent/delivered/read/failed
  error_code    INTEGER,
  error_title   TEXT,
  sent_by       TEXT,                                 -- Team-E-Mail bei ausgehenden Nachrichten
  created_at    TEXT NOT NULL,
  status_at     TEXT
);
CREATE INDEX idx_wa_messages_thread ON wa_messages(thread_id, created_at);
