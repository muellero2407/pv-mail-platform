-- Lead-Scoring: je gezählter Aktion eine Zeile (Punkte werden mit den aktuellen Einstellungen berechnet,
-- daher wirken geänderte Punktwerte sofort auch rückwirkend). dedupe_key verhindert Doppelzählung.
CREATE TABLE score_points (
  id           TEXT PRIMARY KEY,
  contact_id   TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  rule         TEXT NOT NULL,                -- lead | subscribed | click | interest | open | unsubscribed
  dedupe_key   TEXT NOT NULL UNIQUE,         -- z. B. click:<messageId>, lead:<leadId>
  event_id     TEXT,
  campaign_id  TEXT,
  occurred_at  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_score_points_contact ON score_points(contact_id, occurred_at);
CREATE INDEX idx_score_points_occurred ON score_points(occurred_at);

ALTER TABLE contacts ADD COLUMN score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts ADD COLUMN score_level TEXT NOT NULL DEFAULT 'cold';
ALTER TABLE contacts ADD COLUMN score_updated_at TEXT;
ALTER TABLE contacts ADD COLUMN score_hot_at TEXT;
CREATE INDEX idx_contacts_score ON contacts(score);
