-- Startseite: neueste Anfragen ohne Vollscan.
CREATE INDEX IF NOT EXISTS idx_leads_received ON leads (received_at);
