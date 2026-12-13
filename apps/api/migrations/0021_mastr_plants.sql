-- PV-Anlagen und Speicher aus dem Marktstammdatenregister.
-- Anlagen je PLZ liegen als Dateien in den Admin-Assets (/data/mastr/<plz>.json.gz, nur mit Login);
-- in D1 nur Marktzahlen je PLZ und die Verknüpfung Kontakt ↔ Anlage.

CREATE TABLE mastr_postal_stats (
  plz TEXT PRIMARY KEY,
  pv_units INTEGER NOT NULL DEFAULT 0,          -- PV-Einheiten in Betrieb
  pv_kwp REAL NOT NULL DEFAULT 0,
  pv_with_storage INTEGER NOT NULL DEFAULT 0,   -- davon mit Speicher am gleichen Ort
  pv_eeg_ended INTEGER NOT NULL DEFAULT 0,      -- EEG-Vergütung bereits ausgelaufen (> 20 Jahre)
  pv_eeg_ending INTEGER NOT NULL DEFAULT 0,     -- läuft in diesem oder den nächsten 2 Jahren aus
  pv_new_12m INTEGER NOT NULL DEFAULT 0,        -- in den letzten 12 Monaten in Betrieb genommen
  sp_units INTEGER NOT NULL DEFAULT 0,          -- Batteriespeicher in Betrieb
  sp_kwh REAL NOT NULL DEFAULT 0
);

-- Anlage eines Kontakts: von Hand (MaStR-Nummer) oder als Vorschlag aus dem Adressabgleich.
CREATE TABLE contact_plants (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  mastr_nr TEXT NOT NULL,                       -- SEE… (Einheit)
  kind TEXT NOT NULL,                           -- pv | storage
  plz TEXT NOT NULL,                            -- PLZ der Anlage (Datei)
  status TEXT NOT NULL,                         -- linked | suggested | rejected
  source TEXT NOT NULL,                         -- manual | address
  data TEXT NOT NULL DEFAULT '{}',              -- letzter Stand aus dem Register (JSON)
  data_as_of TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (contact_id, mastr_nr)
);
CREATE INDEX idx_contact_plants_status ON contact_plants (status);

-- Zusammenfassung der bestätigten Anlagen (für Zielgruppen/Bedingungen).
ALTER TABLE contacts ADD COLUMN plant_kwp REAL;
ALTER TABLE contacts ADD COLUMN plant_storage_kwh REAL;
ALTER TABLE contacts ADD COLUMN plant_has_storage INTEGER;
ALTER TABLE contacts ADD COLUMN plant_commissioned TEXT;    -- früheste Inbetriebnahme (YYYY-MM-DD)
ALTER TABLE contacts ADD COLUMN plant_checked_at TEXT;      -- Adressabgleich zuletzt (Datenstand)
