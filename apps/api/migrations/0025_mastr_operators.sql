-- Anlagenbetreiber (ABR…) aus dem eigenen Zugang zum Marktstammdatenregister (CSV-Import).
-- Zuordnung zum Kontakt über Name + PLZ als Vorschlag, das Team bestätigt; danach werden alle Anlagen
-- des Betreibers aus den Registerdaten verknüpft (contact_plants, source 'operator').
CREATE TABLE mastr_operators (
  abr TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plz TEXT,
  city TEXT,
  register_status TEXT,                         -- Status im Register (Aktiviert, Deaktiviert, …)
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  match_status TEXT NOT NULL,                   -- suggested | review | none | linked | ignored
  match_quality TEXT,                           -- full | multiple | lastname
  candidates TEXT NOT NULL DEFAULT '[]',        -- Kontakt-IDs zur Prüfung (JSON)
  plants_linked INTEGER,                        -- verknüpfte Einheiten beim Zuordnen
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX idx_mastr_operators_status ON mastr_operators (match_status, abr);
CREATE INDEX idx_mastr_operators_contact ON mastr_operators (contact_id);
