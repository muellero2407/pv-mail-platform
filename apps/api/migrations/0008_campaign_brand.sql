-- Markenvorlage je Newsletter (NULL = Standard-Vorlage). Vorlagen liegen in settings 'brand_templates'.
ALTER TABLE campaigns ADD COLUMN brand_id TEXT;
