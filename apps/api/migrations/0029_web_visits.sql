-- Website-Besuche bekannter Kontakte (nur mit Cookie-Einwilligung, siehe src/web/visits.ts).
-- Nur Domain, Pfad (ohne Abfrageteil), Seitentitel und Herkunfts-Domain – keine IP, kein Browser-Fingerabdruck.
CREATE TABLE web_visits (
  id            TEXT PRIMARY KEY,
  contact_id    TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  host          TEXT NOT NULL,
  path          TEXT NOT NULL,
  title         TEXT,
  referrer_host TEXT,
  session_start INTEGER NOT NULL DEFAULT 0, -- 1 = erster Seitenaufruf nach ≥ 30 min Pause
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_web_visits_contact ON web_visits (contact_id, created_at);
CREATE INDEX idx_web_visits_created ON web_visits (created_at);
