-- Netzbetreiber je PLZ (Marktstammdatenregister) + Zuordnung je Kontakt.
-- Daten kommen aus einer eigenen, erzeugten Migration (siehe apps/api/scripts/build_grid_operators.py).

CREATE TABLE grid_operators (
  mastr_id TEXT PRIMARY KEY,           -- MaStR-Nummer des Netzbetreibers (SNB…)
  name TEXT NOT NULL,
  street TEXT,
  postal_code TEXT,
  city TEXT,
  phone TEXT,
  email TEXT,
  website TEXT,
  portal_url TEXT,                     -- „Webportal des Netzbetreibers“ laut MaStR
  solar_units INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  data_as_of TEXT
);

-- Anteil der PV-Anlagen je PLZ (place_key '' = ganze PLZ; sonst Gemeinde/Ort innerhalb gemischter PLZ).
CREATE TABLE postal_grid_operators (
  plz TEXT NOT NULL,
  place_key TEXT NOT NULL DEFAULT '',
  mastr_id TEXT NOT NULL,
  units INTEGER NOT NULL,
  share REAL NOT NULL,                 -- Prozent
  PRIMARY KEY (plz, place_key, mastr_id)
);
CREATE INDEX idx_postal_grid_operators_op ON postal_grid_operators (mastr_id);

-- Eigene Angaben des Teams je Netzbetreiber (bleiben bei Datenaktualisierungen erhalten).
CREATE TABLE grid_operator_notes (
  mastr_id TEXT PRIMARY KEY,
  contact_name TEXT,
  email TEXT,
  phone TEXT,
  portal_url TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

ALTER TABLE contacts ADD COLUMN grid_operator_id TEXT;
ALTER TABLE contacts ADD COLUMN grid_operator_share REAL;         -- Prozent der PV-Anlagen; NULL bei Handzuordnung
ALTER TABLE contacts ADD COLUMN grid_operator_manual INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_contacts_grid_operator ON contacts (grid_operator_id);
