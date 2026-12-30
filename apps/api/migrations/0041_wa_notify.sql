-- WhatsApp-Postfach: Zeitpunkt der letzten Mail „neue Nachricht“ an die zuständige Person (Drosselung je Gespräch).
ALTER TABLE wa_threads ADD COLUMN notified_at TEXT;
