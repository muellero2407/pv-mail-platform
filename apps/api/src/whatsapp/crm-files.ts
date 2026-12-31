/**
 * WhatsApp-Dateien → Photovate (von Hand): gespeicherte Dateien ausgewählter Nachrichten als Dokument
 * (Dokumentart „Bilder“) am gewählten Photovate-Projekt des Kontakts ablegen. Entscheidung des Nutzers 2026-12-31:
 * Projekt (nicht Auftrag). Weg wie beim SLD Designer (siehe PhotovateWriter.uploadDocument).
 *
 * Je Nachricht wird die Dokument-ID VOR dem Hochladen gemerkt → ein abgebrochener Versuch wird mit derselben ID
 * wiederholt (überschreibt dieselbe Datei, keine Doppelten). Erledigte Dateien werden nie erneut übertragen.
 */
import { WA_MEDIA_MIME, waDownloadName } from "@pv/shared";
import type { Env } from "../env.js";
import { crmWriteMeta, loadCrmWriteSettings } from "../crm/writes.js";
import { isUuid, type PhotovateWriter } from "../crm/photovate-write.js";
import { insertEventStmt } from "../lib/events.js";

/** Dokumentart in Photovate, unter der die Dateien abgelegt werden. */
export const WA_DOC_TYPE = "Bilder";
/** Höchstens so viele Dateien je Übertragung (Rest beim nächsten Klick). */
export const WA_DOC_MAX_FILES = 20;
/** Ein „pending“-Eintrag älter als das gilt als abgebrochen und darf erneut versucht werden. */
const STALE_MS = 10 * 60_000;

export interface WaDeal {
  id: string; // Photovate deals.id
  number: string | null;
  status: string | null;
  projectType: string | null;
  archived: boolean;
  updatedAt: string | null;
}

/** Photovate-Projekte des Kontakts (aus dem Abgleich), neueste zuerst. */
export async function loadContactDeals(db: D1Database, contactId: string | null): Promise<WaDeal[]> {
  if (!contactId) return [];
  const rows = await db
    .prepare(
      `SELECT d.photovate_id, d.deal_number, d.archived, coalesce(d.crm_updated_at, d.crm_created_at) AS upd,
              s.name AS status, p.name AS project_type
       FROM crm_deals d
       LEFT JOIN crm_lookups s ON s.system = 'photovate' AND s.kind = 'deal_status' AND s.external_id = d.status_id
       LEFT JOIN crm_lookups p ON p.system = 'photovate' AND p.kind = 'project_type' AND p.external_id = d.project_type_id
       WHERE d.contact_id = ? AND d.crm_deleted_at IS NULL
       ORDER BY d.archived, upd DESC LIMIT 50`,
    )
    .bind(contactId)
    .all<{ photovate_id: string; deal_number: string | null; archived: number; upd: string | null; status: string | null; project_type: string | null }>();
  return rows.results.map((r) => ({
    id: r.photovate_id,
    number: r.deal_number,
    status: r.status,
    projectType: r.project_type,
    archived: !!r.archived,
    updatedAt: r.upd,
  }));
}

export function dealLabel(d: Pick<WaDeal, "number" | "projectType">): string {
  return `Projekt ${d.number ?? "ohne Nummer"}${d.projectType ? ` (${d.projectType})` : ""}`;
}

export type WaFilesError = "disabled" | "not_found" | "no_contact" | "deal_invalid" | "no_bucket" | "no_doc_type";

interface FileRow {
  id: string;
  created_at: string;
  media_mime: string | null;
  media_filename: string | null;
  media_key: string | null;
  crm_doc_id: string | null;
  crm_doc_status: string | null;
  crm_doc_deal_id: string | null;
  crm_doc_at: string | null;
}

export interface WaFilesResult {
  done: number;
  failed: { id: string; error: string }[];
  skipped: number;
  /** Nachrichten mit gespeicherter Datei, die nach diesem Aufruf noch fehlen (über der Höchstzahl). */
  remaining: number;
  deal: WaDeal;
}

/**
 * Lädt die Dateien der gewählten Nachrichten hoch (nur gespeicherte, noch nicht erledigte).
 * Nachrichten ohne Datei werden ignoriert (sie gehen nur in die Notiz).
 */
export async function transferWaFiles(
  env: Env,
  writer: () => PhotovateWriter,
  o: { threadId: string; messageIds?: string[]; since?: string | null; dealId: string; by: string },
  now = new Date(),
): Promise<{ error: WaFilesError } | WaFilesResult> {
  const db = env.DB;
  if (!(await loadCrmWriteSettings(db)).whatsapp.enabled) return { error: "disabled" };
  const bucket = env.WA_MEDIA;
  if (!bucket) return { error: "no_bucket" };
  const t = await db
    .prepare(
      `SELECT t.id, t.contact_id, t.wa_phone, t.profile_name, c.first_name, c.last_name, c.company
       FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`,
    )
    .bind(o.threadId)
    .first<{ id: string; contact_id: string | null; wa_phone: string | null; profile_name: string | null; first_name: string | null; last_name: string | null; company: string | null }>();
  if (!t) return { error: "not_found" };
  if (!t.contact_id) return { error: "no_contact" };
  if (!isUuid(o.dealId)) return { error: "deal_invalid" };
  const deal = (await loadContactDeals(db, t.contact_id)).find((d) => d.id === o.dealId);
  if (!deal) return { error: "deal_invalid" };

  const cols = `id, created_at, media_mime, media_filename, media_key, crm_doc_id, crm_doc_status, crm_doc_deal_id, crm_doc_at`;
  let rows: FileRow[];
  if (o.messageIds) {
    const ids = [...new Set(o.messageIds)].slice(0, 300);
    rows = ids.length
      ? (
          await db
            .prepare(`SELECT ${cols} FROM wa_messages WHERE thread_id = ? AND media_status = 'stored' AND id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at, id`)
            .bind(o.threadId, ...ids)
            .all<FileRow>()
        ).results
      : [];
  } else {
    rows = (
      await db
        .prepare(`SELECT ${cols} FROM wa_messages WHERE thread_id = ? AND media_status = 'stored' AND created_at >= ? ORDER BY created_at, id LIMIT 300`)
        .bind(o.threadId, o.since ?? "")
        .all<FileRow>()
    ).results;
  }
  const busy = (r: FileRow) => r.crm_doc_status === "pending" && !!r.crm_doc_at && now.getTime() - Date.parse(r.crm_doc_at) < STALE_MS;
  const open = rows.filter((r) => r.media_key && r.crm_doc_status !== "done" && !busy(r));
  const skipped = rows.length - open.length;
  if (!open.length) return { done: 0, failed: [], skipped, remaining: 0, deal };

  const w = writer();
  const m = await crmWriteMeta(db, w);
  const docType = await w.documentTypeId(WA_DOC_TYPE);
  if (!docType) return { error: "no_doc_type" };
  const employee = await w.currentEmployeeId();
  const name = [t.first_name, t.last_name].filter(Boolean).join(" ") || t.company || t.profile_name || t.wa_phone || "unbekannt";

  const batch = open.slice(0, WA_DOC_MAX_FILES);
  let done = 0;
  const failed: { id: string; error: string }[] = [];
  for (const r of batch) {
    // Gleiche ID bei Wiederholung ans selbe Projekt; anderes Projekt → neues Dokument.
    const dmsId = r.crm_doc_id && isUuid(r.crm_doc_id) && r.crm_doc_deal_id === deal.id ? r.crm_doc_id : crypto.randomUUID();
    const iso = new Date().toISOString();
    await db
      .prepare(`UPDATE wa_messages SET crm_doc_id = ?, crm_doc_status = 'pending', crm_doc_deal_id = ?, crm_doc_at = ?, crm_doc_error = NULL WHERE id = ?`)
      .bind(dmsId, deal.id, iso, r.id)
      .run();
    try {
      const obj = await bucket.get(r.media_key!);
      if (!obj) throw new Error("Datei im Cockpit nicht mehr vorhanden");
      const mime = r.media_mime ?? obj.httpMetadata?.contentType ?? "application/octet-stream";
      const info = WA_MEDIA_MIME[mime];
      const fileName = waDownloadName({ name, phone: t.wa_phone, at: r.created_at, kind: info?.kind ?? "document", ext: info?.ext ?? "bin", originalName: r.media_filename });
      await w.uploadDocument({
        tenantId: m.tenantId,
        dmsId,
        fileName,
        mime,
        bytes: await obj.arrayBuffer(),
        dealId: deal.id,
        documentTypeId: docType,
        createdBy: employee,
      });
      await db.prepare(`UPDATE wa_messages SET crm_doc_status = 'done', crm_doc_at = ? WHERE id = ?`).bind(new Date().toISOString(), r.id).run();
      done++;
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      await db.prepare(`UPDATE wa_messages SET crm_doc_status = 'failed', crm_doc_at = ?, crm_doc_error = ? WHERE id = ?`).bind(new Date().toISOString(), msg, r.id).run();
      failed.push({ id: r.id, error: msg });
    }
  }
  await insertEventStmt(db, {
    type: "whatsapp.crm_files",
    contactId: t.contact_id,
    data: { threadId: t.id, dealId: deal.id, files: done, failed: failed.length, by: o.by },
  }).run();
  return { done, failed, skipped, remaining: open.length - batch.length, deal };
}
