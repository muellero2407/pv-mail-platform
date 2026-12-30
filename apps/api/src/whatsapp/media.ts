/**
 * Dateien aus WhatsApp (2026-12-30): Der Webhook (öffentlicher Worker) speichert nur die Medien-ID; der Admin-Worker
 * holt die Datei im Minuten-Takt bei Meta ab und legt sie im nicht öffentlichen Bucket pv-mail-whatsapp (EU) ab.
 * Meta (Media reference): Medien-IDs aus Webhooks 7 Tage gültig, Download-Adresse 5 Minuten, Download nur mit Token.
 * Aufbewahrung: settings `whatsapp_media` {retentionDays}; danach wird die Datei gelöscht (Nachricht bleibt mit Hinweis).
 */
import { WA_MEDIA_FETCH_DAYS, WA_MEDIA_MAX_BYTES, normalizeWaMediaSettings, waMediaInfo, type WaMediaSettings } from "@pv/shared";
import type { Env } from "../env.js";
import { WhatsAppClient, WhatsAppError, whatsAppConfig, loadWhatsAppSettings } from "./client.js";

const PER_TICK = 3;
const MAX_ATTEMPTS = 6;
const CLEANUP_PER_TICK = 20;
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function loadWaMediaSettings(db: D1Database): Promise<WaMediaSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'whatsapp_media'`).first<{ value: string }>();
  try {
    return normalizeWaMediaSettings(row ? JSON.parse(row.value) : {});
  } catch {
    return normalizeWaMediaSettings({});
  }
}
export async function saveWaMediaSettings(db: D1Database, s: WaMediaSettings, now: string): Promise<void> {
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('whatsapp_media', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(JSON.stringify(normalizeWaMediaSettings(s)), now)
    .run();
}

/**
 * Prüfsumme in beiden Schreibweisen, die Meta verwendet: Webhook-Objekte liefern Base64,
 * der Abruf `GET /<MEDIA_ID>` liefert Hex.
 */
async function sha256Forms(bytes: Uint8Array): Promise<{ hex: string; b64: string }> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let bin = "";
  let hex = "";
  for (const b of d) {
    bin += String.fromCharCode(b);
    hex += b.toString(16).padStart(2, "0");
  }
  return { hex, b64: btoa(bin).replace(/=+$/, "") };
}

/** Passt die Datei zu einer der angegebenen Prüfsummen (Hex oder Base64)? Ohne Angabe: ja. */
export function sha256Matches(forms: { hex: string; b64: string }, expected: (string | null | undefined)[]): boolean {
  const given = expected.map((e) => (e ?? "").trim()).filter(Boolean);
  if (!given.length) return true;
  return given.some((e) => (/^[0-9a-f]{64}$/i.test(e) ? e.toLowerCase() === forms.hex : e.replace(/=+$/, "") === forms.b64));
}

interface DueRow {
  id: string;
  thread_id: string;
  media_id: string | null;
  media_mime: string | null;
  media_sha256: string | null;
  media_status: string;
  media_key: string | null;
  media_attempts: number;
  created_at: string;
}

/**
 * Minuten-Takt (nur Admin-Worker): fällige Dateien abholen, zum Löschen markierte entfernen, abgelaufene löschen.
 * Leerlauf: zwei Abfragen über Teilindizes (keine Zeile gelesen, wenn nichts ansteht).
 */
export async function runWhatsAppMediaTick(env: Env, opts: { now?: Date; fetchFn?: FetchLike } = {}): Promise<{ stored: number; failed: number; deleted: number }> {
  const out = { stored: 0, failed: 0, deleted: 0 };
  const bucket = env.WA_MEDIA;
  if (!bucket) return out;
  const db = env.DB;
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  const due = await db
    .prepare(
      `SELECT id, thread_id, media_id, media_mime, media_sha256, media_status, media_key, media_attempts, created_at
       FROM wa_messages INDEXED BY idx_wa_messages_media_due
       WHERE media_status IN ('pending', 'purge') AND media_next_at <= ? ORDER BY media_next_at LIMIT ?`,
    )
    .bind(nowIso, PER_TICK + CLEANUP_PER_TICK)
    .all<DueRow>();

  let client: WhatsAppClient | null = null;
  let fetched = 0;
  for (const r of due.results) {
    if (r.media_status === "purge") {
      if (r.media_key) await bucket.delete(r.media_key);
      await db.prepare(`UPDATE wa_messages SET media_status = 'deleted', media_key = NULL, media_next_at = NULL WHERE id = ?`).bind(r.id).run();
      out.deleted++;
      continue;
    }
    if (fetched >= PER_TICK) continue;
    fetched++;
    // Medien-IDs aus Webhooks gelten 7 Tage.
    if (!r.media_id || Date.parse(r.created_at) < now.getTime() - WA_MEDIA_FETCH_DAYS * 86_400_000) {
      await db.prepare(`UPDATE wa_messages SET media_status = 'expired', media_next_at = NULL WHERE id = ?`).bind(r.id).run();
      out.failed++;
      continue;
    }
    if (!client) {
      const cfg = whatsAppConfig(env);
      if (!cfg) return out;
      const settings = await loadWhatsAppSettings(db);
      client = new WhatsAppClient({ ...cfg, messagingAccountId: settings.messagingAccountId }, opts.fetchFn);
    }
    try {
      const meta = await client.getMedia(r.media_id);
      const info = waMediaInfo(meta.mime ?? r.media_mime);
      if (!info) {
        await db.prepare(`UPDATE wa_messages SET media_status = 'unsupported', media_next_at = NULL, media_mime = coalesce(?, media_mime) WHERE id = ?`).bind(meta.mime, r.id).run();
        out.failed++;
        continue;
      }
      if (meta.size !== null && meta.size > WA_MEDIA_MAX_BYTES) {
        await db.prepare(`UPDATE wa_messages SET media_status = 'too_large', media_size = ?, media_next_at = NULL WHERE id = ?`).bind(meta.size, r.id).run();
        out.failed++;
        continue;
      }
      const dl = await client.downloadMedia(meta.url, WA_MEDIA_MAX_BYTES);
      if ("tooLarge" in dl) {
        await db.prepare(`UPDATE wa_messages SET media_status = 'too_large', media_next_at = NULL WHERE id = ?`).bind(r.id).run();
        out.failed++;
        continue;
      }
      if (!sha256Matches(await sha256Forms(dl.bytes), [meta.sha256, r.media_sha256])) {
        throw new WhatsAppError("Prüfsumme stimmt nicht", null, 502);
      }
      const mime = (meta.mime ?? r.media_mime ?? "").split(";")[0]!.trim().toLowerCase();
      const key = `wa/${r.thread_id}/${r.id}.${info.ext}`;
      await bucket.put(key, dl.bytes, { httpMetadata: { contentType: mime } });
      await db
        .prepare(
          `UPDATE wa_messages SET media_status = 'stored', media_key = ?, media_mime = ?, media_size = ?, media_stored_at = ?, media_next_at = NULL, media_error = NULL WHERE id = ?`,
        )
        .bind(key, mime, dl.bytes.byteLength, nowIso, r.id)
        .run();
      out.stored++;
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      const attempts = r.media_attempts + 1;
      const final = attempts >= MAX_ATTEMPTS || (e instanceof WhatsAppError && (e.status === 400 || e.status === 403));
      const next = new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000).toISOString();
      await db
        .prepare(`UPDATE wa_messages SET media_attempts = ?, media_error = ?, media_status = ?, media_next_at = ? WHERE id = ?`)
        .bind(attempts, msg, final ? "failed" : "pending", final ? null : next, r.id)
        .run();
      out.failed++;
    }
  }

  // Aufbewahrungsfrist: älteste gespeicherte Dateien zuerst (Teilindex, liest im Leerlauf höchstens eine Zeile).
  const settings = await loadWaMediaSettings(db);
  const cutoff = new Date(now.getTime() - settings.retentionDays * 86_400_000).toISOString();
  const old = await db
    .prepare(
      `SELECT id, media_key FROM wa_messages INDEXED BY idx_wa_messages_media_stored
       WHERE media_status = 'stored' AND media_stored_at < ? ORDER BY media_stored_at LIMIT ?`,
    )
    .bind(cutoff, CLEANUP_PER_TICK)
    .all<{ id: string; media_key: string | null }>();
  for (const r of old.results) {
    if (r.media_key) await bucket.delete(r.media_key);
    await db.prepare(`UPDATE wa_messages SET media_status = 'deleted', media_key = NULL WHERE id = ?`).bind(r.id).run();
    out.deleted++;
  }
  return out;
}

/** Statements: Dateien der WhatsApp-Gespräche dieser Kontakte zum Löschen vormerken (der Takt entfernt sie aus R2). */
export function purgeContactMediaStmt(db: D1Database, contactIds: string[], nowIso: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE wa_messages SET media_status = 'purge', media_next_at = ?
       WHERE media_status IN ('stored', 'pending') AND thread_id IN (SELECT id FROM wa_threads WHERE contact_id IN (${contactIds.map(() => "?").join(",")}))`,
    )
    .bind(nowIso, ...contactIds);
}
