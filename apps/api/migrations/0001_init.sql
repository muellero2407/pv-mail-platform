-- Migration 0001: Grundschema der Plattform
-- IDs: ULID (TEXT). Zeitstempel: UTC als ISO-8601-Text.
-- Kanalneutral: channel in ('email','whatsapp','sms'), address normalisiert.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Kontakte
-- ---------------------------------------------------------------------------
CREATE TABLE contacts (
  id              TEXT PRIMARY KEY,
  photovate_id    TEXT UNIQUE,                 -- fachlicher Schlüssel; NULL bis zur Übertragung nach Photovate
  email           TEXT,                        -- normalisiert (lowercase, trim)
  phone           TEXT,                        -- E.164
  first_name      TEXT,
  last_name       TEXT,
  company         TEXT,
  street          TEXT,
  postal_code     TEXT,
  city            TEXT,
  country         TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','subscribed','unsubscribed','bounced','complained')),
  attributes      TEXT NOT NULL DEFAULT '{}',  -- JSON: zusätzliche CRM-Felder
  source          TEXT,                        -- Herkunft (photovate, landingpage, google_ads, meta_ads, manual …)
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  crm_synced_at   TEXT
);
CREATE INDEX idx_contacts_email  ON contacts(email);
CREATE INDEX idx_contacts_phone  ON contacts(phone);
CREATE INDEX idx_contacts_status ON contacts(status);

-- Einwilligungen mit Protokoll (Double-Opt-in, Widerruf). Append-only.
CREATE TABLE consents (
  id              TEXT PRIMARY KEY,
  contact_id      TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL CHECK (channel IN ('email','whatsapp','sms')),
  purpose         TEXT NOT NULL,               -- z. B. 'newsletter'
  action          TEXT NOT NULL CHECK (action IN ('requested','confirmed','revoked')),
  method          TEXT,                        -- form, doi_link, one_click, admin, import …
  source          TEXT,                        -- Formular/Landingpage/Quelle
  consent_text    TEXT,                        -- Wortlaut der Einwilligung zum Zeitpunkt
  ip_address      TEXT,
  user_agent      TEXT,
  occurred_at     TEXT NOT NULL
);
CREATE INDEX idx_consents_contact ON consents(contact_id, channel, purpose, occurred_at);

CREATE TABLE tags (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL
);

CREATE TABLE contact_tags (
  contact_id      TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag_id          TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (contact_id, tag_id)
);
CREATE INDEX idx_contact_tags_tag ON contact_tags(tag_id);

CREATE TABLE segments (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  definition      TEXT NOT NULL DEFAULT '{}',  -- JSON-Filterbaum
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Inhalte und Versand
-- ---------------------------------------------------------------------------
CREATE TABLE templates (
  id              TEXT PRIMARY KEY,
  channel         TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email','whatsapp','sms')),
  name            TEXT NOT NULL,
  subject         TEXT,
  design_json     TEXT,                        -- Editor-Zustand
  mjml            TEXT,
  html            TEXT,
  text            TEXT,
  external_template_name TEXT,                 -- z. B. freigegebenes WhatsApp-Template
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE campaigns (
  id              TEXT PRIMARY KEY,
  channel         TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email','whatsapp','sms')),
  name            TEXT NOT NULL,
  template_id     TEXT REFERENCES templates(id),
  segment_id      TEXT REFERENCES segments(id),
  subject         TEXT,
  from_name       TEXT,
  from_address    TEXT,
  reply_to        TEXT,
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft','scheduled','sending','sent','paused','cancelled')),
  scheduled_at    TEXT,
  started_at      TEXT,
  finished_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_campaigns_status ON campaigns(status, scheduled_at);

-- Einzelne ausgehende Nachricht (je Empfänger, Kanal, Anlass)
CREATE TABLE messages (
  id              TEXT PRIMARY KEY,
  channel         TEXT NOT NULL CHECK (channel IN ('email','whatsapp','sms')),
  kind            TEXT NOT NULL CHECK (kind IN ('campaign','automation','transactional','test')),
  contact_id      TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  campaign_id     TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
  automation_run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  address         TEXT NOT NULL,
  subject         TEXT,
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','suppressed','sent','delivered','bounced','complained','failed')),
  provider        TEXT,                        -- ses, whatsapp_cloud …
  provider_message_id TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL,
  sent_at         TEXT,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_messages_contact  ON messages(contact_id, created_at);
CREATE INDEX idx_messages_campaign ON messages(campaign_id, status);
CREATE UNIQUE INDEX idx_messages_provider_id ON messages(provider, provider_message_id);

-- Ereignisse (Zustellung, Öffnung, Klick, Bounce, Abmeldung, Lead, CRM …)
CREATE TABLE events (
  id              TEXT PRIMARY KEY,
  type            TEXT NOT NULL,               -- z. B. email.bounce, email.complaint, contact.unsubscribed
  channel         TEXT,
  contact_id      TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  message_id      TEXT REFERENCES messages(id) ON DELETE SET NULL,
  campaign_id     TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
  data            TEXT NOT NULL DEFAULT '{}',  -- JSON
  occurred_at     TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_events_contact  ON events(contact_id, occurred_at);
CREATE INDEX idx_events_message  ON events(message_id);
CREATE INDEX idx_events_type     ON events(type, occurred_at);

-- ---------------------------------------------------------------------------
-- Automationen
-- ---------------------------------------------------------------------------
CREATE TABLE automations (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  trigger_type    TEXT NOT NULL,               -- lead.created, crm.project_status_changed, tag.added …
  trigger_config  TEXT NOT NULL DEFAULT '{}',
  definition      TEXT NOT NULL DEFAULT '{}',  -- Schritte (warten, bedingung, aktion)
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','archived')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE automation_runs (
  id              TEXT PRIMARY KEY,
  automation_id   TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  contact_id      TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  workflow_instance_id TEXT,                   -- Cloudflare-Workflows-Instanz
  status          TEXT NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running','waiting','completed','failed','cancelled')),
  current_step    TEXT,
  context         TEXT NOT NULL DEFAULT '{}',
  error           TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_automation_runs_automation ON automation_runs(automation_id, status);
CREATE INDEX idx_automation_runs_contact    ON automation_runs(contact_id);

-- ---------------------------------------------------------------------------
-- Sperrliste (kanalneutral). Wird vor jedem Versand geprüft.
-- ---------------------------------------------------------------------------
CREATE TABLE suppressions (
  id              TEXT PRIMARY KEY,
  channel         TEXT NOT NULL CHECK (channel IN ('email','whatsapp','sms')),
  address         TEXT NOT NULL,               -- normalisiert
  reason          TEXT NOT NULL CHECK (reason IN ('hard_bounce','complaint','unsubscribe','manual')),
  source          TEXT,                        -- ses_sns, unsubscribe_link, one_click, admin …
  details         TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  UNIQUE (channel, address)
);

-- ---------------------------------------------------------------------------
-- CRM-Synchronisation
-- ---------------------------------------------------------------------------
CREATE TABLE sync_log (
  id              TEXT PRIMARY KEY,
  system          TEXT NOT NULL,               -- photovate
  direction       TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  kind            TEXT NOT NULL,               -- full_import, nightly, webhook, write_contact, write_activity
  status          TEXT NOT NULL CHECK (status IN ('running','success','partial','failed')),
  records_total   INTEGER NOT NULL DEFAULT 0,
  records_ok      INTEGER NOT NULL DEFAULT 0,
  records_failed  INTEGER NOT NULL DEFAULT 0,
  cursor          TEXT,
  error           TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX idx_sync_log_system ON sync_log(system, started_at);

-- ---------------------------------------------------------------------------
-- Leads (quellenneutral). Ein Lead ist KEINE Newsletter-Einwilligung.
-- ---------------------------------------------------------------------------
CREATE TABLE leads (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL,               -- google_ads, meta_ads, landingpage …
  external_lead_id TEXT,                       -- Google lead_id, Meta leadgen_id …
  form_id         TEXT,
  form_name       TEXT,
  campaign_id     TEXT,                        -- externe Kampagnen-ID
  campaign_name   TEXT,
  ad_group_id     TEXT,
  ad_id           TEXT,
  click_id        TEXT,
  click_id_type   TEXT,                        -- gclid, gbraid, wbraid, fbclid …
  utm             TEXT NOT NULL DEFAULT '{}',  -- JSON utm_*
  is_test         INTEGER NOT NULL DEFAULT 0,
  raw_payload     TEXT NOT NULL,               -- JSON Rohdaten
  contact_id      TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'received'
                  CHECK (status IN ('received','processed','synced','duplicate','rejected','failed')),
  error           TEXT,
  received_at     TEXT NOT NULL,
  processed_at    TEXT,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_leads_source_external ON leads(source, external_lead_id);
CREATE INDEX idx_leads_contact ON leads(contact_id);
CREATE INDEX idx_leads_status  ON leads(status, received_at);

-- ---------------------------------------------------------------------------
-- Werbe-Cockpit
-- ---------------------------------------------------------------------------
CREATE TABLE ad_accounts (
  id              TEXT PRIMARY KEY,
  platform        TEXT NOT NULL CHECK (platform IN ('google_ads','meta')),
  external_id     TEXT NOT NULL,               -- Customer-ID bzw. act_…
  name            TEXT,
  currency        TEXT,
  timezone        TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (platform, external_id)
);

-- Tageswerte je Plattform und Kampagne
CREATE TABLE ad_campaign_stats (
  id              TEXT PRIMARY KEY,
  ad_account_id   TEXT NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
  platform        TEXT NOT NULL CHECK (platform IN ('google_ads','meta')),
  campaign_id     TEXT NOT NULL,
  campaign_name   TEXT,
  date            TEXT NOT NULL,               -- YYYY-MM-DD (Kontozeitzone der Plattform)
  impressions     INTEGER NOT NULL DEFAULT 0,
  clicks          INTEGER NOT NULL DEFAULT 0,
  cost_micros     INTEGER NOT NULL DEFAULT 0,  -- Kosten in Mikro-Einheiten der Kontowährung
  conversions     REAL NOT NULL DEFAULT 0,
  leads           INTEGER NOT NULL DEFAULT 0,
  raw             TEXT NOT NULL DEFAULT '{}',
  fetched_at      TEXT NOT NULL,
  UNIQUE (platform, campaign_id, date)
);
CREATE INDEX idx_ad_stats_date ON ad_campaign_stats(date);
