-- Jährliche Automationen (Geburtstag, Jahrestag der PV-Anlage): täglich die Kontakte mit heutigem Tag/Monat finden,
-- ohne alle Kontakte zu lesen. Die Abfrage muss genau diese Ausdrücke verwenden (substr(…, 6, 5)).
CREATE INDEX IF NOT EXISTS idx_contacts_birthday_md ON contacts(substr(birth_date, 6, 5)) WHERE birth_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_plant_md ON contacts(substr(plant_commissioned, 6, 5)) WHERE plant_commissioned IS NOT NULL;
