/**
 * WhatsApp (Phase 7): gemeinsame Regeln für Worker und Oberfläche.
 * Freie Nachrichten (ohne Vorlage) sind nur im 24-Stunden-Kundenservice-Fenster erlaubt,
 * das mit jeder Nachricht des Kunden neu beginnt (Meta, Pricing/Customer service window).
 */
export const WA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const WA_TEXT_MAX = 4096;

/** Endet das Fenster? null = keine Kundennachricht → nur Vorlagen. */
export function waWindowEndsAt(lastInboundAt: string | null | undefined): string | null {
  if (!lastInboundAt) return null;
  const t = Date.parse(lastInboundAt);
  return Number.isNaN(t) ? null : new Date(t + WA_WINDOW_MS).toISOString();
}

export function waWindowOpen(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  const end = waWindowEndsAt(lastInboundAt);
  return !!end && Date.parse(end) > now;
}

/** Fortschritt ausgehender Nachrichten: nie zurückstufen, „failed“ bleibt (Meta: Status-Webhooks). */
const RANK: Record<string, number> = { accepted: 0, sent: 1, delivered: 2, read: 3, played: 4 };
export function waNextStatus(current: string, incoming: string): string {
  if (current === "failed") return current;
  if (incoming === "failed") return current === "read" || current === "delivered" ? current : "failed";
  const a = RANK[current] ?? -1;
  const b = RANK[incoming];
  return b === undefined || b <= a ? current : incoming;
}

/** Schreibweisen derselben deutschen Nummer, wie sie in Photovate/Formularen vorkommen (Suche nach Kontakt). */
export function waPhoneCandidates(e164: string): string[] {
  const out = new Set<string>([e164]);
  if (e164.startsWith("+49")) {
    const rest = e164.slice(3);
    out.add(`0${rest}`);
    out.add(`0049${rest}`);
    out.add(`49${rest}`);
  } else if (e164.startsWith("+")) {
    out.add(`00${e164.slice(1)}`);
  }
  return [...out];
}

/** Kurztext für Nachrichten ohne Text (Liste, Verlauf). */
export const WA_TYPE_LABEL: Record<string, string> = {
  image: "📷 Bild",
  video: "🎬 Video",
  audio: "🎤 Sprachnachricht",
  voice: "🎤 Sprachnachricht",
  document: "📄 Dokument",
  sticker: "Sticker",
  location: "📍 Standort",
  contacts: "👤 Kontakt",
  reaction: "Reaktion",
  button: "Antwort-Knopf",
  interactive: "Auswahl",
  template: "Vorlage",
  unsupported: "Nachricht (nicht unterstützt)",
};

/** Fehlercodes der Cloud API, die das Team verstehen sollte (Meta, Error codes). */
export const WA_ERROR_HINT: Record<number, string> = {
  131047: "Mehr als 24 Stunden seit der letzten Kundennachricht – nur noch Vorlagen möglich.",
  131049: "Von WhatsApp zurückgehalten (zu viele Werbenachrichten an diese Person). Frühestens nach 24 Stunden erneut.",
  131050: "Die Person hat Werbenachrichten von uns in WhatsApp abbestellt.",
  131026: "Nicht zustellbar (keine WhatsApp-Nummer oder veraltete App).",
  130403: "Die Person hat uns in WhatsApp blockiert.",
  131009: "Ungültige Angabe in der Nachricht.",
};
