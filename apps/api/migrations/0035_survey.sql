-- Zufriedenheitsumfrage (NPS 0–10), 2026-12-25. Je Nachricht höchstens eine Antwort (änderbar).
CREATE TABLE survey_responses (
  id          TEXT PRIMARY KEY,
  message_id  TEXT NOT NULL UNIQUE,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  campaign_id TEXT,
  deal_id     TEXT,                 -- Photovate-Projekt, wenn die Mail aus einer Projekt-Automation kam
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
  category    TEXT NOT NULL CHECK (category IN ('promoter','passive','detractor')),
  comment     TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_survey_created ON survey_responses(created_at);
CREATE INDEX idx_survey_contact ON survey_responses(contact_id, created_at);
CREATE INDEX idx_survey_campaign ON survey_responses(campaign_id);

-- Letzte Antwort am Kontakt (für Zielgruppen und Bedingungen).
ALTER TABLE contacts ADD COLUMN nps_score INTEGER;
ALTER TABLE contacts ADD COLUMN nps_category TEXT;
ALTER TABLE contacts ADD COLUMN nps_at TEXT;
