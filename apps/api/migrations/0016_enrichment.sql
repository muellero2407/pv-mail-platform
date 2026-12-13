-- Anreicherung aus eigenen Daten (siehe apps/api/src/enrichment/engine.ts).
ALTER TABLE contacts ADD COLUMN lifecycle_stage TEXT NOT NULL DEFAULT 'contact'; -- customer | opportunity | lead | subscriber | contact
ALTER TABLE contacts ADD COLUMN first_channel TEXT;                               -- google_ads | meta_ads | website | newsletter_form | hubspot | photovate | other
ALTER TABLE contacts ADD COLUMN first_seen_at TEXT;
ALTER TABLE contacts ADD COLUMN last_activity_at TEXT;
ALTER TABLE contacts ADD COLUMN email_type TEXT;                                  -- private | business | role
ALTER TABLE contacts ADD COLUMN phone_type TEXT;                                  -- mobile | landline | foreign
ALTER TABLE contacts ADD COLUMN enrichment TEXT NOT NULL DEFAULT '{}';            -- JSON: Hinweise (Tippfehler, abweichende Angaben aus Anfragen)
ALTER TABLE contacts ADD COLUMN enriched_at TEXT;
CREATE INDEX idx_contacts_lifecycle ON contacts(lifecycle_stage);
CREATE INDEX idx_contacts_last_activity ON contacts(last_activity_at);

-- Angaben einer Anfrage in einheitlicher Form (für Hinweise bei Photovate-Kontakten, die nicht überschrieben werden).
ALTER TABLE leads ADD COLUMN contact_data TEXT;
