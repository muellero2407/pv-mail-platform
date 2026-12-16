-- Neue Automations-Auslöser (2026-12-15): Stichtag, Kommt neu in Zielgruppe, Klick in E-Mail, Website-Besuch, Eigenes Feld geändert.

-- Letzte Prüfung eines Auslösers, der selbst sucht (Stichtag: Tag JJJJ-MM-TT; Zielgruppe: Zeitpunkt). NULL = noch nie.
ALTER TABLE automations ADD COLUMN trigger_checked_at TEXT;

-- „Kommt neu in Zielgruppe“: wer bei der letzten Prüfung drin war (neu = jetzt drin, aber nicht hier).
CREATE TABLE automation_segment_members (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  contact_id    TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  entered_at    TEXT NOT NULL,
  PRIMARY KEY (automation_id, contact_id)
);

-- Stichtag „Ende der EEG-Vergütung“: Kontakte nach Inbetriebnahmejahr finden.
CREATE INDEX IF NOT EXISTS idx_contacts_plant_commissioned ON contacts(plant_commissioned) WHERE plant_commissioned IS NOT NULL;

-- Auslöser „Klick in E-Mail“ / „Eigenes Feld geändert“ werden wie die übrigen über events(type, occurred_at) gelesen.
