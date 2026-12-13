-- Phase 6c Werbe-Cockpit: Anfragen, Projekte und Aufträge als Conversions an Google Ads / Meta zurückmelden.
-- Nur Klick-Kennungen (gclid/gbraid/wbraid/fbclid) bzw. Meta-Lead-ID, Zeitpunkt und Wert – KEINE Namen, E-Mails, Telefonnummern.
CREATE TABLE ad_conversions (
  id              TEXT PRIMARY KEY,
  platform        TEXT NOT NULL CHECK (platform IN ('google_ads','meta')),
  stage           TEXT NOT NULL CHECK (stage IN ('lead','project','order')),
  dedupe_key      TEXT NOT NULL UNIQUE,         -- <platform>:<stage>:<deal oder lead>; auch transactionId/event_id
  lead_id         TEXT REFERENCES leads(id) ON DELETE SET NULL,
  deal_id         TEXT,
  identifier_type TEXT NOT NULL,                -- gclid, gbraid, wbraid, fbclid, meta_lead_id
  identifier      TEXT NOT NULL,
  event_time      TEXT NOT NULL,
  value           REAL,
  currency        TEXT,
  status          TEXT NOT NULL CHECK (status IN ('pending','sent','failed','skipped')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error      TEXT,
  created_at      TEXT NOT NULL,
  sent_at         TEXT
);
CREATE INDEX idx_ad_conversions_pending ON ad_conversions(status, next_attempt_at);
CREATE INDEX idx_ad_conversions_created ON ad_conversions(created_at);
