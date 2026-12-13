-- Kennzeichnung eines Newsletters mit Photovate-Projektarten (JSON-Array von crm_lookups.external_id, kind project_type).
-- Reine Einordnung (z. B. für Statistik/Interessen); beeinflusst die Empfänger nicht.
ALTER TABLE campaigns ADD COLUMN project_types TEXT NOT NULL DEFAULT '[]';
