-- Phase 4d: Öffnungs- und Klickmessung je Newsletter.
-- Links eines Newsletters (beim Versandstart erfasst; Position = Reihenfolge im HTML).
CREATE TABLE campaign_links (
  campaign_id  TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,
  url          TEXT NOT NULL,
  label        TEXT,                    -- Linktext bzw. Alt-Text (für die Statistik)
  interest     TEXT,                    -- Merkmal „Interesse: …“ bei echtem Klick (optional)
  created_at   TEXT NOT NULL,
  PRIMARY KEY (campaign_id, idx)
);

-- Erste echte Öffnung/erster echter Klick je Nachricht; automatische Abrufe (Apple Mail Privacy Protection,
-- Link-Scanner) getrennt, damit Quoten nicht verfälscht werden.
ALTER TABLE messages ADD COLUMN opened_at TEXT;
ALTER TABLE messages ADD COLUMN clicked_at TEXT;
ALTER TABLE messages ADD COLUMN auto_opened_at TEXT;
ALTER TABLE messages ADD COLUMN auto_clicked_at TEXT;

CREATE INDEX idx_events_campaign ON events(campaign_id, type);
