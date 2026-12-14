/**
 * Registrierungsbestätigungen aus Photovate holen: Dokumente (Tabelle dms), deren Dateiname mit „SEE“ beginnt und die
 * PDFs sind (das Team legt sie unter Dokumente → EVU ab). Nur lesend. Hängt das Dokument an einem Auftrag bzw. Projekt,
 * ist der Kunde dadurch eindeutig (orders.contact_id / deals.contact_id → unser Kontakt per photovate_id); sonst gilt die
 * normale Zuordnung (Betreibernummer, Name + Anschrift).
 *
 * Standard AUS. Eingeschaltet: einmal am Tag ab 3 Uhr nachts (deutsche Zeit) neue Dokumente; solange ein Rückstand besteht
 * (erster Lauf holt alle vorhandenen), jede Minute weiter. Je Takt höchstens 5 PDFs (CPU).
 */
import { parseRegistration } from "@pv/shared";
import type { Env } from "../env.js";
import { createPhotovateAdapter, PhotovateApiError, type PhotovateAdapter } from "../crm/photovate.js";
import { MAX_PDF_BYTES, pdfTextItems, processRegistration } from "./registration.js";
import { berlinParts } from "../automations/anniversaries.js";

const SETTINGS_KEY = "mastr_photovate";
/** Tägliche Abholung ab dieser Stunde (deutsche Zeit). */
export const PULL_HOUR = 3;
const PAUSE_AFTER_ERROR_MS = 60 * 60_000;
export const PULL_PER_TICK = 5;
const BY = "Photovate-Dokumente";

export interface PhotovatePullState {
  enabled: boolean;
  /** Lesemarke: zuletzt verarbeitetes Dokument */
  cursor: { createdAt: string; id: string } | null;
  /** Rückstand: letzter Schritt war voll → nächster Takt sofort */
  backlog: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  pausedUntil: string | null;
  processed: number;
  linked: number;
  review: number;
  skipped: number;
}

const DEFAULT_STATE: PhotovatePullState = {
  enabled: false,
  cursor: null,
  backlog: false,
  lastRunAt: null,
  lastError: null,
  pausedUntil: null,
  processed: 0,
  linked: 0,
  review: 0,
  skipped: 0,
};

export async function loadPullState(db: D1Database): Promise<PhotovatePullState> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  if (!row) return { ...DEFAULT_STATE };
  try {
    return { ...DEFAULT_STATE, ...(JSON.parse(row.value) as Partial<PhotovatePullState>) };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export async function savePullState(db: D1Database, state: PhotovatePullState, now: string): Promise<void> {
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(SETTINGS_KEY, JSON.stringify(state), now)
    .run();
}

export function photovateConfigured(env: Env): boolean {
  return !!(env.PHOTOVATE_REST_URL && env.PHOTOVATE_ANON_KEY && env.PHOTOVATE_API_TOKEN);
}

/** Unser Kontakt zum Auftrag/Projekt des Dokuments (nur wenn verknüpft und bei uns vorhanden). */
async function ownerContact(db: D1Database, adapter: PhotovateAdapter, doc: { orderId: string | null; dealId: string | null }): Promise<string | null> {
  const pvContact = doc.orderId ? await adapter.ownerContactId("orders", doc.orderId) : doc.dealId ? await adapter.ownerContactId("deals", doc.dealId) : null;
  if (!pvContact) return null;
  const c = await db.prepare(`SELECT id FROM contacts WHERE photovate_id = ?`).bind(pvContact).first<{ id: string }>();
  return c?.id ?? null;
}

/**
 * Ein Schritt: bis zu `max` neue Dokumente holen, auslesen, zuordnen. Bei vorübergehenden Fehlern bleibt die Lesemarke
 * vor dem Dokument stehen (nächster Versuch nach der Pause); nicht lesbare/fremde PDFs werden übersprungen.
 */
export async function pullRegistrationStep(
  env: Env,
  opts: { max?: number; now?: Date; fetch?: typeof fetch } = {},
): Promise<{ processed: number; linked: number; review: number; skipped: number; done: boolean; error: string | null }> {
  const db = env.DB;
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  const state = await loadPullState(db);
  const adapter = createPhotovateAdapter(env, opts.fetch);
  const out = { processed: 0, linked: 0, review: 0, skipped: 0, done: false, error: null as string | null };
  let docs;
  try {
    docs = await adapter.listRegistrationDocuments(state.cursor, opts.max ?? PULL_PER_TICK);
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
    await savePullState(db, { ...state, lastRunAt: iso, lastError: out.error, pausedUntil: new Date(now.getTime() + PAUSE_AFTER_ERROR_MS).toISOString() }, iso);
    return out;
  }
  for (const doc of docs) {
    try {
      if (!doc.fileUrl || (doc.fileSize ?? 0) > MAX_PDF_BYTES) throw new SkipError();
      const bytes = await adapter.downloadDocument(doc.fileUrl, MAX_PDF_BYTES);
      let reg;
      try {
        reg = parseRegistration(await pdfTextItems(bytes));
      } catch {
        reg = null;
      }
      if (!reg) throw new SkipError();
      const contactId = await ownerContact(db, adapter, doc);
      const r = await processRegistration(
        db,
        env.ASSETS,
        reg,
        { by: BY, source: "photovate", photovateDmsId: doc.id, ...(contactId ? { contactId, reason: "photovate_order" } : {}) },
        iso,
      );
      out.processed++;
      if (r.status === "linked") out.linked++;
      else if (r.status === "review") out.review++;
    } catch (e) {
      if (e instanceof SkipError || (e instanceof PhotovateApiError && !e.retryable)) {
        out.skipped++;
      } else {
        // Netz/Photovate gestört: hier anhalten, später ab diesem Dokument weiter.
        out.error = e instanceof Error ? e.message : String(e);
        break;
      }
    }
    state.cursor = { createdAt: doc.createdAt, id: doc.id };
  }
  out.done = !out.error && docs.length < (opts.max ?? PULL_PER_TICK);
  await savePullState(
    db,
    {
      ...state,
      backlog: !out.done && !out.error,
      lastRunAt: iso,
      lastError: out.error,
      pausedUntil: out.error ? new Date(now.getTime() + PAUSE_AFTER_ERROR_MS).toISOString() : null,
      processed: state.processed + out.processed,
      linked: state.linked + out.linked,
      review: state.review + out.review,
      skipped: state.skipped + out.skipped,
    },
    iso,
  );
  return out;
}

class SkipError extends Error {}

/** Fällig? Rückstand sofort, sonst einmal je Kalendertag (deutsche Zeit) ab PULL_HOUR. */
export function pullDue(state: Pick<PhotovatePullState, "backlog" | "lastRunAt">, now: Date): boolean {
  if (state.backlog) return true;
  const today = berlinParts(now);
  if (today.hour < PULL_HOUR) return false;
  return !state.lastRunAt || berlinParts(new Date(state.lastRunAt)).date !== today.date;
}

/** Minuten-Takt (nur Admin-Worker): eingeschaltet einmal am Tag ab 3 Uhr, bei Rückstand jede Minute. */
export async function runRegistrationPullTick(env: Env, now = new Date()): Promise<boolean> {
  if (env.WORKER_ROLE === "public" || !photovateConfigured(env)) return false;
  const state = await loadPullState(env.DB);
  if (!state.enabled) return false;
  if (state.pausedUntil && state.pausedUntil > now.toISOString()) return false;
  if (!pullDue(state, now)) return false;
  await pullRegistrationStep(env, { now });
  return true;
}
