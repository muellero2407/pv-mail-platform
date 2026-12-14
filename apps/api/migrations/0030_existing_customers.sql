-- Bestandskunden-Werbung (§ 7 Abs. 3 UWG): Kennzeichnung je Kontakt, KEINE Einwilligung (Status bleibt none).
ALTER TABLE contacts ADD COLUMN marketing_basis TEXT;      -- 'existing_customer' oder NULL
ALTER TABLE contacts ADD COLUMN marketing_basis_at TEXT;
ALTER TABLE contacts ADD COLUMN marketing_basis_by TEXT;
CREATE INDEX idx_contacts_marketing_basis ON contacts(marketing_basis) WHERE marketing_basis IS NOT NULL;

-- Newsletter: auch an gekennzeichnete Bestandskunden senden (Standard: nein, nur Abonnenten).
ALTER TABLE campaigns ADD COLUMN include_customers INTEGER NOT NULL DEFAULT 0;
