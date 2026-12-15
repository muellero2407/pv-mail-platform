-- Eigene Felder (vom Team angelegt): gepflegte Felder (Werte je Kontakt) und berechnete Felder (Stufen, nichts gespeichert).
CREATE TABLE custom_fields (
  id          TEXT PRIMARY KEY,            -- ULID; in Zielgruppen/Bedingungen als "cf:<id>"
  key         TEXT NOT NULL UNIQUE,        -- Platzhalter-Name {{key}}, fest ab Anlage
  label       TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('select', 'boolean', 'number', 'date', 'text', 'calc')),
  config      TEXT NOT NULL DEFAULT '{}',  -- JSON: options, unit, hint, calc {source, bands}
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  created_by  TEXT,
  updated_at  TEXT NOT NULL
);

CREATE TABLE contact_field_values (
  contact_id  TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  field_id    TEXT NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value       TEXT NOT NULL,               -- Auswahl/Text wie eingegeben, Ja/Nein "1"/"0", Datum JJJJ-MM-TT, Zahl als Text
  num         REAL,                        -- Zahl (nur Zahl- und Ja/Nein-Felder) für Vergleiche
  updated_at  TEXT NOT NULL,
  updated_by  TEXT,
  PRIMARY KEY (contact_id, field_id)
);
CREATE INDEX idx_cfv_field_value ON contact_field_values(field_id, value);
CREATE INDEX idx_cfv_field_num ON contact_field_values(field_id, num);
