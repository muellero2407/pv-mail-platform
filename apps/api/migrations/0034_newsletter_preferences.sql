-- Themenwahl statt Abmeldung (2026-12-25): Empfänger wählen Themen ab, bekommen seltener Post oder pausieren.
-- Gilt nur für Newsletter (campaigns ohne automation_id). Themenliste in settings key "newsletter_topics".
ALTER TABLE contacts ADD COLUMN newsletter_frequency TEXT;      -- NULL = jeder Newsletter, 'monthly', 'quarterly'
ALTER TABLE contacts ADD COLUMN newsletter_paused_until TEXT;   -- ISO-Zeit; bis dahin keine Newsletter
ALTER TABLE contacts ADD COLUMN preferences_updated_at TEXT;    -- letzte Änderung durch den Empfänger

CREATE TABLE contact_topic_optouts (
  contact_id  TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  topic_id    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (contact_id, topic_id)
);
CREATE INDEX idx_topic_optouts_topic ON contact_topic_optouts(topic_id);

ALTER TABLE campaigns ADD COLUMN topic_id TEXT;                 -- NULL = allgemein (an alle, die nicht pausieren)
