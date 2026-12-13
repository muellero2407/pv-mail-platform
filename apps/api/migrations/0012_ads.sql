-- Phase 6a Werbe-Cockpit: tägliche Kennzahlen aus Google Ads und Meta.
ALTER TABLE ad_accounts ADD COLUMN login_customer_id TEXT;   -- Google: Verwaltungskonto (ohne Bindestriche), optional
ALTER TABLE ad_accounts ADD COLUMN account_status TEXT;
ALTER TABLE ad_accounts ADD COLUMN last_sync_at TEXT;        -- letzter erfolgreicher Abruf
ALTER TABLE ad_accounts ADD COLUMN last_attempt_at TEXT;
ALTER TABLE ad_accounts ADD COLUMN last_error TEXT;
ALTER TABLE ad_accounts ADD COLUMN locked_until TEXT;

ALTER TABLE ad_campaign_stats ADD COLUMN campaign_status TEXT;
ALTER TABLE ad_campaign_stats ADD COLUMN conversions_value REAL NOT NULL DEFAULT 0;
ALTER TABLE ad_campaign_stats ADD COLUMN reach INTEGER;
CREATE INDEX idx_ad_stats_account_date ON ad_campaign_stats(ad_account_id, date);
