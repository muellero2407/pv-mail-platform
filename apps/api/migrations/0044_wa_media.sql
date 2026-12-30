-- Dateien aus WhatsApp (2026-12-30): Bilder, Videos, Sprachnachrichten und Dokumente werden vom Admin-Worker
-- bei Meta abgeholt (Medien-IDs aus Webhooks gelten 7 Tage) und im nicht öffentlichen R2-Bucket pv-mail-whatsapp
-- (EU) gespeichert. Auslieferung nur über den Admin-Worker (Cloudflare Access).
ALTER TABLE wa_messages ADD COLUMN media_id TEXT;            -- Medien-ID bei Meta
ALTER TABLE wa_messages ADD COLUMN media_mime TEXT;
ALTER TABLE wa_messages ADD COLUMN media_sha256 TEXT;        -- laut Webhook (Base64)
ALTER TABLE wa_messages ADD COLUMN media_filename TEXT;      -- nur bei Dokumenten
ALTER TABLE wa_messages ADD COLUMN media_size INTEGER;
ALTER TABLE wa_messages ADD COLUMN media_key TEXT;           -- Schlüssel im Bucket
ALTER TABLE wa_messages ADD COLUMN media_status TEXT;        -- pending|stored|too_large|unsupported|failed|expired|purge|deleted
ALTER TABLE wa_messages ADD COLUMN media_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE wa_messages ADD COLUMN media_next_at TEXT;       -- nächster Versuch
ALTER TABLE wa_messages ADD COLUMN media_error TEXT;
ALTER TABLE wa_messages ADD COLUMN media_stored_at TEXT;
CREATE INDEX IF NOT EXISTS idx_wa_messages_media_due ON wa_messages (media_next_at) WHERE media_status IN ('pending', 'purge');
CREATE INDEX IF NOT EXISTS idx_wa_messages_media_stored ON wa_messages (media_stored_at) WHERE media_status = 'stored';
