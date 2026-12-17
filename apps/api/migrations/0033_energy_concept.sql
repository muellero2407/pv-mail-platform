-- Energiekonzept-Konfigurator (2026-12-17): interner Beratungstyp am Kontakt (nur im Cockpit sichtbar).
-- A Macher / B Netzwerker / C Beständige / D Analytiker – eigenes Modell, kein validiertes Persönlichkeitsverfahren.
ALTER TABLE contacts ADD COLUMN energy_type TEXT;            -- Haupttyp A|B|C|D, NULL = keine Zuordnung
ALTER TABLE contacts ADD COLUMN energy_type_secondary TEXT;  -- Nebentyp oder NULL
ALTER TABLE contacts ADD COLUMN energy_data TEXT;            -- JSON: Werte, Sicherheit, Status, Anfrage-ID
ALTER TABLE contacts ADD COLUMN energy_at TEXT;              -- Zeitpunkt der letzten Auswertung
