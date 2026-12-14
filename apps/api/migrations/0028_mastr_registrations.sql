-- Registrierungsbestätigungen des Marktstammdatenregisters (PDF: hochgeladen, per n8n/Bot oder aus den Photovate-Dokumenten).
-- Die PDF selbst wird nicht gespeichert, nur die ausgelesenen Angaben und das Ergebnis der Zuordnung.
CREATE TABLE mastr_registrations (
  see TEXT PRIMARY KEY,                         -- MaStR-Nummer der Einheit
  abr TEXT,                                     -- Betreibernummer
  kind TEXT,                                    -- pv | storage | NULL (unbekannt)
  operator_name TEXT,
  street TEXT,
  plz TEXT,
  city TEXT,
  data TEXT NOT NULL DEFAULT '{}',              -- übrige Angaben (Leistung, Kapazität, Datum, Netzbetreiber …)
  status TEXT NOT NULL,                         -- linked | review | none | ignored
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  match_reason TEXT,                            -- manual | photovate_order | plant | operator | name_address | confirmed
  candidates TEXT NOT NULL DEFAULT '[]',        -- Kontakt-IDs zur Prüfung (JSON)
  source TEXT NOT NULL,                         -- upload | contact | bot | photovate
  photovate_dms_id TEXT,                        -- Dokument in Photovate (Tabelle dms), wenn von dort geholt
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX idx_mastr_registrations_status ON mastr_registrations (status, updated_at);
CREATE INDEX idx_mastr_registrations_contact ON mastr_registrations (contact_id);
