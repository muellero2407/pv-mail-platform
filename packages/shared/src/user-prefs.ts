/**
 * Persönliche Einstellungen je Teammitglied (settings key `user_prefs`, Schlüssel = E-Mail kleingeschrieben).
 * Jede Person entscheidet selbst; ohne Eintrag gelten die Standardwerte.
 */
export interface UserPrefs {
  /** E-Mail, wenn mir ein WhatsApp-Gespräch zugewiesen wird. */
  waAssignedMail: boolean;
  /** E-Mail, wenn in einem mir zugewiesenen WhatsApp-Gespräch eine neue Nachricht ankommt. */
  waMessageMail: boolean;
}

export const DEFAULT_USER_PREFS: UserPrefs = { waAssignedMail: true, waMessageMail: true };

/** Höchstens eine Mail je Gespräch in diesem Abstand (Minuten), damit ein laufender Chat nicht zur Mailflut wird. */
export const WA_MESSAGE_MAIL_GAP_MIN = 30;

export function normalizeUserPrefs(input: unknown): UserPrefs {
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  return {
    waAssignedMail: typeof o.waAssignedMail === "boolean" ? o.waAssignedMail : DEFAULT_USER_PREFS.waAssignedMail,
    waMessageMail: typeof o.waMessageMail === "boolean" ? o.waMessageMail : DEFAULT_USER_PREFS.waMessageMail,
  };
}
