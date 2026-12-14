-- Minuten-Takte ohne Vollscans (D1-Free: 5 Mio. gelesene Zeilen pro Tag).
-- Anreicherung: neue/zurückgesetzte Kontakte (enriched_at NULL) und geänderte Kontakte per Lesemarke über updated_at.
CREATE INDEX idx_contacts_enrich_due ON contacts(id) WHERE enriched_at IS NULL;
CREATE INDEX idx_contacts_updated ON contacts(updated_at, id);

-- Lead-Scoring: '' = Neuberechnung angefordert (z. B. nach Änderung der Punktwerte); aktive Punktzahlen für den Verfall.
UPDATE contacts SET score_updated_at = '' WHERE score_updated_at IS NULL AND id IN (SELECT contact_id FROM score_points);
CREATE INDEX idx_contacts_score_marked ON contacts(id) WHERE score_updated_at = '';
CREATE INDEX idx_contacts_score_active ON contacts(score_updated_at) WHERE score <> 0 OR score_level <> 'cold';

-- Anschriften-Abgleich (PV-Anlagen): nächste nicht abgeglichene Anschrift und Kontakte je PLZ ohne Vollscan.
CREATE INDEX idx_contacts_plant_due ON contacts(plant_checked_at) WHERE street IS NOT NULL AND street <> '';
CREATE INDEX idx_contacts_postal ON contacts(postal_code);

-- Kontaktliste: Sortierung nach Name über einen Index (sonst liest jeder Aufruf die ganze Tabelle).
CREATE INDEX idx_contacts_sort_name ON contacts(coalesce(last_name, company, email, '') COLLATE NOCASE, id);
