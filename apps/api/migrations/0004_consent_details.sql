-- Phase 2e: Nachweis-Details zur Einwilligung (z. B. HubSpot-Import: Record ID, Bestätigungsstatus,
-- Rechtsgrundlage, erste Conversion). JSON, damit jede Quelle ihre Belege ablegen kann.
ALTER TABLE consents ADD COLUMN details TEXT NOT NULL DEFAULT '{}';
CREATE INDEX idx_consents_source ON consents(source, contact_id);
