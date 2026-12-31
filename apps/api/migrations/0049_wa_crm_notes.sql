-- WhatsApp-Nachrichten, die von Hand als Notiz nach Photovate übertragen wurden (Vorgang in crm_writes).
ALTER TABLE wa_messages ADD COLUMN crm_write_id TEXT;
CREATE INDEX idx_wa_messages_crm_write ON wa_messages (crm_write_id) WHERE crm_write_id IS NOT NULL;
