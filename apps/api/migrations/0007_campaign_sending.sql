-- Phase 4c: Newsletter-Versand über die Queue „pv-mail-send“.
-- Empfänger werden beim Start als messages (status queued) angelegt; die Queue trägt nur Nachrichten-IDs.

-- Reservierung gegen Doppelversand (Queue liefert mindestens einmal) und Wächter für hängende Päckchen.
ALTER TABLE messages ADD COLUMN claimed_at TEXT;
ALTER TABLE messages ADD COLUMN enqueued_at TEXT;
CREATE INDEX idx_messages_campaign_queue ON messages(campaign_id, status, enqueued_at);

ALTER TABLE campaigns ADD COLUMN recipients_total INTEGER;   -- beim Start ermittelte Empfänger
ALTER TABLE campaigns ADD COLUMN scheduled_by TEXT;          -- wer den Versand ausgelöst/geplant hat
ALTER TABLE campaigns ADD COLUMN send_error TEXT;            -- letzter Fehler beim Start (für die Anzeige)
