-- WhatsApp-Postfach: Zuständigkeit je Gespräch (E-Mail eines Teammitglieds aus admin_users).
ALTER TABLE wa_threads ADD COLUMN assigned_to TEXT;
ALTER TABLE wa_threads ADD COLUMN assigned_at TEXT;
ALTER TABLE wa_threads ADD COLUMN assigned_by TEXT;
CREATE INDEX IF NOT EXISTS idx_wa_threads_assigned ON wa_threads (assigned_to, last_message_at) WHERE assigned_to IS NOT NULL;
