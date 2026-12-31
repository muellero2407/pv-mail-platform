-- WhatsApp-Dateien → Photovate-Dokumente am Projekt (2026-12-31): je Nachricht die angelegte Dokument-ID (dms.id,
-- vorher vergeben → Wiederholung überschreibt dieselbe Datei statt eine zweite anzulegen), Stand und Ziel-Projekt.
ALTER TABLE wa_messages ADD COLUMN crm_doc_id TEXT;          -- dms.id in Photovate
ALTER TABLE wa_messages ADD COLUMN crm_doc_status TEXT;      -- pending|done|failed
ALTER TABLE wa_messages ADD COLUMN crm_doc_deal_id TEXT;     -- Photovate-Projekt (deals.id)
ALTER TABLE wa_messages ADD COLUMN crm_doc_at TEXT;
ALTER TABLE wa_messages ADD COLUMN crm_doc_error TEXT;
