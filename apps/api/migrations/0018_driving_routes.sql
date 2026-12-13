-- Fahrstrecke/Fahrzeit vom Firmensitz zu jeder PLZ (OpenRouteService, PLZ-Mittelpunkt zu PLZ-Mittelpunkt).
-- Übertragen werden nur Koordinaten der PLZ-Mittelpunkte, keine Kontaktdaten.
CREATE TABLE postal_routes (
  origin_plz   TEXT NOT NULL,
  plz          TEXT NOT NULL,
  drive_km     REAL,              -- NULL = nicht erreichbar/kein Ergebnis
  drive_min    REAL,
  computed_at  TEXT NOT NULL,
  PRIMARY KEY (origin_plz, plz)
);

ALTER TABLE contacts ADD COLUMN drive_km REAL;
ALTER TABLE contacts ADD COLUMN drive_min REAL;
CREATE INDEX idx_contacts_drive_min ON contacts(drive_min);
