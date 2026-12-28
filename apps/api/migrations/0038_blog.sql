-- Blog der Website (2026-12-28, Wunsch des Nutzers: selbst schreiben oder aus Stichworten, Bilder über Gemini).
-- Die Website holt beim Bauen nur live_json (Stand der letzten Veröffentlichung); Änderungen am Entwurf bleiben bis dahin unsichtbar.
CREATE TABLE blog_posts (
  id              TEXT PRIMARY KEY,
  slug            TEXT UNIQUE,                 -- steht ab der ersten Veröffentlichung fest
  title           TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL DEFAULT '',
  teaser          TEXT NOT NULL DEFAULT '',
  body            TEXT NOT NULL DEFAULT '',    -- einfaches Markdown, siehe packages/shared/src/blog.ts
  notes           TEXT NOT NULL DEFAULT '',    -- Stichworte für die KI
  image_url       TEXT NOT NULL DEFAULT '',
  image_alt       TEXT NOT NULL DEFAULT '',
  image_ai        INTEGER NOT NULL DEFAULT 0,  -- 1 = mit KI erzeugt, wird auf der Website gekennzeichnet
  image_prompt    TEXT NOT NULL DEFAULT '',
  seo_title       TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  social_text     TEXT NOT NULL DEFAULT '',
  live_json       TEXT,                        -- NULL = nicht auf der Website
  live_at         TEXT,
  published_at    TEXT,                        -- erste Veröffentlichung
  created_at      TEXT NOT NULL,
  created_by      TEXT,
  updated_at      TEXT NOT NULL,
  updated_by      TEXT
);

-- Kostenbremse: KI-Aufrufe je Tag
CREATE TABLE blog_ai_usage (
  day  TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image')),
  n    INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);
