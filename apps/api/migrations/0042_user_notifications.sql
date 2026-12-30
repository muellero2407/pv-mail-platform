-- Persönliche Benachrichtigungen, die während einer Ruhezeit anfallen: werden danach gesammelt in einer Mail verschickt.
CREATE TABLE user_notifications (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,           -- Empfänger (kleingeschrieben)
  kind        TEXT NOT NULL,           -- lead | hot | nps | newsletter | alert | wa_message | wa_assigned
  subject     TEXT NOT NULL,
  body_text   TEXT NOT NULL,
  link        TEXT,
  created_at  TEXT NOT NULL,
  sent_at     TEXT
);
CREATE INDEX idx_user_notifications_pending ON user_notifications (email, created_at) WHERE sent_at IS NULL;
