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

// ---- Dateien aus WhatsApp (2026-12-30) -----------------------------------------------------------------------------
// Meta (Media reference, geprüft 2026-12-30): Medien-IDs aus Webhooks sind 7 Tage abrufbar, die Download-Adresse
// 5 Minuten; Höchstgrößen Bild 5 MB, Video/Audio 16 MB, Dokument 100 MB. Wir speichern bis WA_MEDIA_MAX_BYTES.

export const WA_MEDIA_MAX_BYTES = 25 * 1024 * 1024;
/** Medien-IDs aus Webhooks laufen nach 7 Tagen ab. */
export const WA_MEDIA_FETCH_DAYS = 7;
export const WA_MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"] as const;
export type WaMediaKind = "image" | "video" | "audio" | "document";

/** Erlaubte Dateiarten (Liste aus Metas Doku) → Anzeigeart und Dateiendung. Alles andere wird nicht gespeichert. */
export const WA_MEDIA_MIME: Record<string, { kind: WaMediaKind; ext: string }> = {
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/png": { kind: "image", ext: "png" },
  "image/webp": { kind: "image", ext: "webp" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/3gpp": { kind: "video", ext: "3gp" },
  "audio/aac": { kind: "audio", ext: "aac" },
  "audio/amr": { kind: "audio", ext: "amr" },
  "audio/mpeg": { kind: "audio", ext: "mp3" },
  "audio/mp4": { kind: "audio", ext: "m4a" },
  "audio/ogg": { kind: "audio", ext: "ogg" },
  "application/pdf": { kind: "document", ext: "pdf" },
  "text/plain": { kind: "document", ext: "txt" },
  "application/msword": { kind: "document", ext: "doc" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "document", ext: "docx" },
  "application/vnd.ms-excel": { kind: "document", ext: "xls" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "document", ext: "xlsx" },
  "application/vnd.ms-powerpoint": { kind: "document", ext: "ppt" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "document", ext: "pptx" },
};

/** Grundtyp ohne Zusätze wie „; codecs=opus“, klein geschrieben. */
export function waBaseMime(mime: unknown): string {
  return typeof mime === "string" ? (mime.split(";")[0] ?? "").trim().toLowerCase() : "";
}
export function waMediaInfo(mime: unknown): { kind: WaMediaKind; ext: string } | null {
  return WA_MEDIA_MIME[waBaseMime(mime)] ?? null;
}

/** Status einer Datei: pending = wird abgeholt, stored = gespeichert, sonst Grund, warum nicht. */
export type WaMediaStatus = "pending" | "stored" | "too_large" | "unsupported" | "failed" | "expired" | "purge" | "deleted";
export const WA_MEDIA_STATUS_LABEL: Record<WaMediaStatus, string> = {
  pending: "Datei wird abgeholt …",
  stored: "gespeichert",
  too_large: "Datei zu groß zum Speichern (über 25 MB) – bitte direkt in WhatsApp ansehen",
  unsupported: "Dateiart wird nicht gespeichert",
  failed: "Datei konnte nicht abgeholt werden",
  expired: "Datei nicht mehr abrufbar (älter als 7 Tage)",
  purge: "Datei wird gelöscht",
  deleted: "Datei gelöscht (Aufbewahrungsfrist abgelaufen)",
};

export interface WaMediaSettings {
  /** Tage, die Dateien gespeichert bleiben (30–3650). */
  retentionDays: number;
}
export const DEFAULT_WA_MEDIA_SETTINGS: WaMediaSettings = { retentionDays: 365 };
export function normalizeWaMediaSettings(v: unknown): WaMediaSettings {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const n = Math.round(Number(o.retentionDays));
  return { retentionDays: Number.isFinite(n) ? Math.min(3650, Math.max(30, n)) : DEFAULT_WA_MEDIA_SETTINGS.retentionDays };
}


const KIND_FILE_LABEL: Record<WaMediaKind, string> = { image: "Bild", video: "Video", audio: "Sprachnachricht", document: "Dokument" };

function fileSafe(v: string, max: number): string {
  return v
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9+._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max);
}

/**
 * Dateiname für den Download (Wunsch des Nutzers 2026-12-30, Weiterverarbeitung in Photovate):
 * „<Name oder Telefon>_<JJJJ-MM-TT_HH-MM Eingang, dt. Zeit>_<Originalname bzw. Art>.<Endung>“, nur ASCII.
 */
export function waDownloadName(o: { name?: string | null; phone?: string | null; at: string; kind: WaMediaKind; ext: string; originalName?: string | null }): string {
  const who = fileSafe(o.name ?? "", 60) || fileSafe(o.phone ?? "", 20) || "WhatsApp";
  const d = new Date(o.at);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(Number.isNaN(d.getTime()) ? new Date() : d)
      .map((p) => [p.type, p.value]),
  );
  const when = `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}`;
  const orig = (o.originalName ?? "").replace(/\.[A-Za-z0-9]{2,5}$/, "");
  const what = fileSafe(orig, 60) || KIND_FILE_LABEL[o.kind];
  return `${who}_${when}_${what}.${o.ext}`;
}
