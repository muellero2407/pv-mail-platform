import { loadBackupState } from "../backup/auto.js";
import { openStatuses } from "../routes/offers.js";

/** Offene Angebote gelten nach so vielen Tagen ohne Nachfassen als Aufgabe. */
export const OFFER_FOLLOWUP_DAYS = 5;

const DAY = 86_400_000;

export type Todos = Awaited<ReturnType<typeof loadTodos>>;

/** „Heute zu tun“: nur Zählungen und Newsletter-Namen (Startseite und Tageszusammenfassung). */
export async function loadTodos(db: D1Database, raw = "", now = Date.now(), opts: { offers?: boolean } = {}) {
  const leadsSince = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : new Date(now - 7 * DAY).toISOString();
  const since7 = new Date(now - 7 * DAY).toISOString();
  const since14 = new Date(now - 14 * DAY).toISOString();
  const in3Days = new Date(now + 3 * DAY).toISOString();

  const [leads, wa, regs, plants, crm, conv, hot, detractors, scheduled, running, sync, ads] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM leads
         WHERE is_test = 0 AND status <> 'duplicate' AND received_at > ?`,
      )
      .bind(leadsSince),
    db.prepare(`SELECT COUNT(*) AS n FROM wa_threads WHERE unread > 0 AND status = 'open'`),
    db.prepare(`SELECT COUNT(*) AS n FROM mastr_registrations WHERE status = 'review'`),
    db.prepare(`SELECT COUNT(DISTINCT contact_id) AS n FROM contact_plants WHERE status = 'suggested'`),
    db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(last_error) AS err FROM crm_writes INDEXED BY idx_crm_writes_created
         WHERE created_at >= ? AND status = 'failed'`,
      )
      .bind(since14),
    db
      .prepare(`SELECT COUNT(*) AS n FROM ad_conversions INDEXED BY idx_ad_conversions_created WHERE created_at >= ? AND status = 'failed'`)
      .bind(since14),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM contacts INDEXED BY idx_contacts_score_active
         WHERE (score <> 0 OR score_level <> 'cold') AND score_level = 'hot' AND score_hot_at >= ?`,
      )
      .bind(since7),
    db.prepare(`SELECT COUNT(*) AS n FROM survey_responses WHERE created_at >= ? AND category = 'detractor'`).bind(since14),
    db
      .prepare(
        `SELECT id, name, scheduled_at, recipients_total FROM campaigns
         WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 3`,
      )
      .bind(in3Days),
    db.prepare(
      `SELECT id, name, status, ab_state FROM campaigns WHERE status IN ('sending', 'paused') AND automation_id IS NULL ORDER BY started_at LIMIT 5`,
    ),
    db.prepare(`SELECT status, finished_at, started_at FROM sync_log WHERE system = 'photovate' ORDER BY started_at DESC LIMIT 1`),
    db.prepare(`SELECT platform, name, last_error FROM ad_accounts WHERE active = 1 AND last_error IS NOT NULL LIMIT 3`),
  ]);
  const n = (r: D1Result<unknown> | undefined) => Number((r?.results[0] as { n?: number } | undefined)?.n ?? 0);

  const backup = await loadBackupState(db);
  // Offene Angebote ohne Nachfassen (älter als OFFER_FOLLOWUP_DAYS, höchstens 60 Tage) und verdächtige Auftragsstatus
  const statuses = opts.offers === false ? [] : await openStatuses(db);
  const offers = statuses.length
    ? await db
        .prepare(
          `SELECT COUNT(*) AS n FROM crm_deals d JOIN contacts c ON c.id = d.contact_id
           WHERE d.status_id IN (${statuses.map(() => "?").join(",")}) AND d.crm_deleted_at IS NULL AND d.archived = 0 AND c.crm_deleted_at IS NULL
             AND coalesce(d.status_changed_at, d.crm_created_at) BETWEEN ? AND ?
             AND NOT EXISTS (SELECT 1 FROM offer_actions a WHERE a.deal_id = d.id)`,
        )
        .bind(...statuses.map((s) => s.id), new Date(now - 60 * DAY).toISOString(), new Date(now - OFFER_FOLLOWUP_DAYS * DAY).toISOString())
        .first<{ n: number }>()
    : null;
  // Terminnachrichten zur Freigabe (Photovate-Kalender) – Teilindex über status
  const appts = await db
    .prepare(`SELECT COUNT(*) AS n, min(start_at) AS next FROM appointment_notices WHERE status = 'pending' AND start_at > ?`)
    .bind(new Date(now).toISOString())
    .first<{ n: number; next: string | null }>()
    .catch(() => null);
  const backupProblem =
    backup.enabled && backup.lastError && (!backup.last || backup.lastError.at > backup.last.finishedAt) ? backup.lastError : null;
  const lastSync = (sync?.results[0] as { status: string; finished_at: string | null; started_at: string } | undefined) ?? null;

  return {
    newLeads: { count: n(leads), oldest: (leads?.results[0] as { oldest: string | null } | undefined)?.oldest ?? null },
    whatsappUnread: n(wa),
    registrationsReview: n(regs),
    plantSuggestions: n(plants),
    crmWritesFailed: { count: n(crm), lastError: (crm?.results[0] as { err: string | null } | undefined)?.err ?? null },
    conversionsFailed: n(conv),
    hotContacts: n(hot),
    detractors: n(detractors),
    scheduled: scheduled?.results ?? [],
    running: ((running?.results ?? []) as { id: string; name: string; status: string; ab_state: string | null }[]).map((r) => {
      let ab: { phase?: string; decideAt?: string } | null = null;
      try {
        ab = r.ab_state ? (JSON.parse(r.ab_state) as { phase?: string; decideAt?: string }) : null;
      } catch {
        ab = null;
      }
      return { id: r.id, name: r.name, status: r.status, abTesting: ab?.phase === "testing", decideAt: ab?.phase === "testing" ? (ab.decideAt ?? null) : null };
    }),
    syncProblem: lastSync && lastSync.status !== "success" && lastSync.status !== "running" ? lastSync : null,
    backupProblem,
    adAccountErrors: ads?.results ?? [],
    offersToFollowUp: Number(offers?.n ?? 0),
    appointmentsPending: { count: Number(appts?.n ?? 0), next: appts?.next ?? null },
    // Offene Status, die unter „Was zählt als Auftrag?“ angehakt sind – meist ein Versehen
    orderStatusSuspicious: (statuses as { asOrder?: string[] }).asOrder ?? [],
  };
}
