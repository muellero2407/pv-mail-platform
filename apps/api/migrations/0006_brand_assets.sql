-- Phase 4a: Markenvorlage (CI) und hochgeladene Bilder (Dateien liegen in R2, Bucket pv-mail-images, EU)
CREATE TABLE settings (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL,               -- JSON
  updated_at      TEXT NOT NULL,
  updated_by      TEXT
);

CREATE TABLE assets (
  id              TEXT PRIMARY KEY,            -- ULID
  object_key      TEXT NOT NULL UNIQUE,        -- Schlüssel in R2, z. B. img/<ulid>.jpg
  content_type    TEXT NOT NULL,
  size            INTEGER NOT NULL,
  width           INTEGER,
  height          INTEGER,
  name            TEXT,                        -- ursprünglicher Dateiname / Beschreibung
  kind            TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('image','video_thumbnail','logo')),
  created_at      TEXT NOT NULL,
  created_by      TEXT
);
CREATE INDEX idx_assets_created ON assets(created_at);
