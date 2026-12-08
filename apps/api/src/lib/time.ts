/** Aktueller Zeitpunkt in UTC als ISO-8601. */
export function nowIso(): string {
  return new Date().toISOString();
}
