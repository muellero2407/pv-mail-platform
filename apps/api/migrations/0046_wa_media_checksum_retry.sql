-- Dateien, die nur wegen des falschen Prüfsummen-Vergleichs (Hex vs. Base64) gescheitert sind,
-- noch einmal holen. Meta hält Medien 7 Tage bereit; ältere werden vom Takt als „abgelaufen“ markiert.
UPDATE wa_messages
SET media_status = 'pending', media_attempts = 0, media_error = NULL, media_next_at = created_at
WHERE media_status = 'failed' AND media_error = 'Prüfsumme stimmt nicht';
