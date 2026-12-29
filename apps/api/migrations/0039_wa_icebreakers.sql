-- WhatsApp-Eisbrecher (2026-12-29): erkannte Eisbrecher je eingehender Nachricht und Thema am Gespräch.
-- Einstellungen in settings key `wa_icebreakers`, Lesemarke (rowid) in settings key `wa_auto_cursor`.
ALTER TABLE wa_messages ADD COLUMN icebreaker_id TEXT;
ALTER TABLE wa_threads ADD COLUMN topic TEXT;
