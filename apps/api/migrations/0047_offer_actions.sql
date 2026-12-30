-- Offene Angebote: Nachfass-Schritte aus dem Cockpit (Mail mit WhatsApp-Link, Photovate-Aufgabe, Vorlage, Vermerk).
CREATE TABLE offer_actions (
  id          TEXT PRIMARY KEY,                              -- ULID
  deal_id     TEXT REFERENCES crm_deals(id) ON DELETE CASCADE,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,                                 -- mail | task | template | record
  detail      TEXT,                                          -- z. B. messages.id bzw. crm_writes.id
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_offer_actions_deal ON offer_actions(deal_id, created_at);
CREATE INDEX idx_offer_actions_contact ON offer_actions(contact_id, kind, created_at);
