-- A/B-Test für den Betreff (optional mit eigenem Vorschautext): Einstellungen und Zustand am Newsletter,
-- Variante je Nachricht (a/b = Testgruppe, NULL = Rest bzw. ohne Test), zweite HTML-Fassung für Vorschautext B.
ALTER TABLE campaigns ADD COLUMN ab_config TEXT;
ALTER TABLE campaigns ADD COLUMN ab_state TEXT;
ALTER TABLE messages ADD COLUMN variant TEXT;
ALTER TABLE templates ADD COLUMN html_b TEXT;
