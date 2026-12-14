import { normalizeAddress, type CrmAdapter, type CrmContact, type CrmDeal } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";

/**
 * Abgleich CRM → Plattform in Etappen.
 *
 * Workers Free erlaubt nur ca. 10 ms CPU je Aufruf. Deshalb ist jeder Lauf ein Job
 * (Zeile in sync_log), der pro Aufruf nur wenige Seiten verarbeitet und seinen
 * Fortschritt speichert. Ein Cron-Trigger (jede Minute) setzt laufende Jobs fort
 * und startet bei Bedarf neue:
 *   - Vollabgleich: einmal pro Nacht (01–05 Uhr deutscher Zeit) bzw. wenn noch nie gelaufen
 *   - Änderungsabgleich: alle 15 Minuten, ab letztem erfolgreichen Lauf minus Überlappung
 *
 * Grundsätze:
 *   - Der Kontakt-Status (Einwilligung) wird NIE aus dem CRM übernommen; neue Kontakte = 'none'.
 *   - Unveränderte Datensätze werden nicht neu geschrieben (Prüfwert crm_hash).
 *   - Gelöschtes wird nur markiert (crm_deleted_at) und nur nach vollständigem, fehlerfreiem Vollabgleich.
 */

export type JobKind = "full" | "incremental";
type Stage = "lookups" | "contacts" | "deals" | "finalize";

interface JobState {
  stage: Stage;
  cursor: string | null;
  /** Nur Änderungsabgleich: Datensätze ab diesem Zeitpunkt (UTC). */
  since: string | null;
  /** Erster Projekt-Import: keine „Projekt angelegt/Status geändert“-Ereignisse auslösen. */
  initialDeals: boolean;
  /** Aufeinanderfolgende Fehler beim Abruf (Netzwerk/API). */
  errors: number;
}

interface JobRow {
  id: string;
  kind: JobKind;
  status: string;
  records_total: number;
  records_ok: number;
  records_failed: number;
  cursor: string | null;
  started_at: string;
}

export interface SyncOptions {
  /** Datensätze je Seite/Etappe. */
  pageSize?: number;
  /** Etappen je Aufruf. */
  maxSteps?: number;
  /** Namensraum in sync_log (Standard: adapter.name). */
  system?: string;
  now?: () => Date;
}

export interface TickResult {
  jobId: string | null;
  kind: JobKind | null;
  action: "idle" | "started" | "continued" | "locked";
  steps: number;
  status: string | null;
}

const INCREMENTAL_EVERY_MS = 15 * 60_000;
const OVERLAP_MS = 2 * 60 * 60_000;
const FULL_MIN_AGE_MS = 20 * 60 * 60_000;
const LOCK_MS = 2 * 60_000;
const MAX_FETCH_ERRORS = 5;
const IN_CHUNK = 90; // D1: höchstens 100 gebundene Parameter je Anweisung
const BATCH_CHUNK = 50;

export class CrmSync {
  private readonly pageSize: number;
  private readonly maxSteps: number;
  readonly system: string;
  private readonly now: () => Date;

  constructor(
    private readonly db: D1Database,
    private readonly crm: CrmAdapter,
    opts: SyncOptions = {},
  ) {
    this.pageSize = opts.pageSize ?? 250;
    this.maxSteps = opts.maxSteps ?? 1;
    this.system = opts.system ?? crm.name;
    this.now = opts.now ?? (() => new Date());
  }

  /** Ein Cron-Aufruf: laufenden Job fortsetzen oder bei Bedarf einen neuen starten. */
  async tick(triggeredBy = "cron"): Promise<TickResult> {
    const running = await this.db
      .prepare(`SELECT * FROM sync_log WHERE system = ? AND status = 'running' ORDER BY started_at LIMIT 1`)
      .bind(this.system)
      .first<JobRow>();
    if (running) return this.continueJob(running.id, "continued");

    const kind = await this.dueJobKind();
    if (!kind) return { jobId: null, kind: null, action: "idle", steps: 0, status: null };
    const jobId = await this.startJob(kind, triggeredBy);
    return this.continueJob(jobId, "started");
  }

  /** Setzt nur einen laufenden Job fort (Admin-Seite „Jetzt abgleichen“), startet nie selbst einen neuen. */
  async continueRunning(): Promise<TickResult> {
    const running = await this.db
      .prepare(`SELECT id FROM sync_log WHERE system = ? AND status = 'running' ORDER BY started_at LIMIT 1`)
      .bind(this.system)
      .first<{ id: string }>();
    if (!running) return { jobId: null, kind: null, action: "idle", steps: 0, status: null };
    return this.continueJob(running.id, "continued");
  }

  /** Startet einen Lauf (z. B. „Jetzt abgleichen“ im Admin). Läuft schon einer, wird dessen ID geliefert. */
  async startJob(kind: JobKind, triggeredBy: string): Promise<string> {
    const running = await this.db
      .prepare(`SELECT id FROM sync_log WHERE system = ? AND status = 'running' LIMIT 1`)
      .bind(this.system)
      .first<{ id: string }>();
    if (running) return running.id;

    const now = this.now();
    let since: string | null = null;
    if (kind === "incremental") {
      const last = await this.lastSuccess();
      if (!last) kind = "full";
      else since = new Date(new Date(last.started_at).getTime() - OVERLAP_MS).toISOString();
    }
    const deals = await this.db.prepare(`SELECT COUNT(*) AS n FROM crm_deals`).first<{ n: number }>();
    const state: JobState = { stage: "lookups", cursor: null, since, initialDeals: (deals?.n ?? 0) === 0, errors: 0 };
    const id = newId();
    await this.db
      .prepare(
        `INSERT INTO sync_log (id, system, direction, kind, status, cursor, started_at, triggered_by)
         VALUES (?, ?, 'inbound', ?, 'running', ?, ?, ?)`,
      )
      .bind(id, this.system, kind, JSON.stringify(state), now.toISOString(), triggeredBy)
      .run();
    return id;
  }

  private async continueJob(jobId: string, action: TickResult["action"]): Promise<TickResult> {
    const now = this.now();
    const claim = await this.db
      .prepare(
        `UPDATE sync_log SET locked_until = ?
         WHERE id = ? AND status = 'running' AND (locked_until IS NULL OR locked_until < ?)`,
      )
      .bind(new Date(now.getTime() + LOCK_MS).toISOString(), jobId, now.toISOString())
      .run();
    if (!claim.meta.changes) return { jobId, kind: null, action: "locked", steps: 0, status: "running" };

    let steps = 0;
    let job = await this.loadJob(jobId);
    try {
      while (job.status === "running" && steps < this.maxSteps) {
        job = await this.step(job);
        steps++;
      }
    } finally {
      await this.db.prepare(`UPDATE sync_log SET locked_until = NULL WHERE id = ?`).bind(jobId).run();
    }
    return { jobId, kind: job.kind, action, steps, status: job.status };
  }

  private async step(job: JobRow): Promise<JobRow> {
    const state = JSON.parse(job.cursor ?? "{}") as JobState;
    const counts = { total: 0, ok: 0, failed: 0 };
    let error: string | null = null;

    try {
      switch (state.stage) {
        case "lookups":
          await this.syncLookups();
          state.stage = "contacts";
          break;
        case "contacts": {
          const page = await this.crm.listContacts({ cursor: state.cursor, updatedSince: state.since, limit: this.pageSize });
          Object.assign(counts, await this.upsertContacts(page.items, job.started_at));
          state.cursor = page.nextCursor;
          if (!page.nextCursor) state.stage = "deals";
          break;
        }
        case "deals": {
          const page = await this.crm.listDeals({ cursor: state.cursor, updatedSince: state.since, limit: this.pageSize });
          Object.assign(counts, await this.upsertDeals(page.items, job.started_at, state.initialDeals));
          state.cursor = page.nextCursor;
          if (!page.nextCursor) state.stage = "finalize";
          break;
        }
        case "finalize":
          return this.finish(job, state);
      }
      state.errors = 0;
    } catch (e) {
      // Abruf-/Netzwerkfehler: Job bleibt stehen und wird beim nächsten Aufruf wiederholt.
      state.errors = (state.errors ?? 0) + 1;
      error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      console.warn(`CRM-Abgleich ${job.id} Etappe ${state.stage} fehlgeschlagen (${state.errors}/${MAX_FETCH_ERRORS}):`, error);
    }

    const failedHard = state.errors >= MAX_FETCH_ERRORS;
    await this.db
      .prepare(
        `UPDATE sync_log SET cursor = ?, records_total = records_total + ?, records_ok = records_ok + ?,
           records_failed = records_failed + ?, error = COALESCE(?, error),
           status = ?, finished_at = ?
         WHERE id = ?`,
      )
      .bind(
        JSON.stringify(state),
        counts.total,
        counts.ok,
        counts.failed,
        error,
        failedHard ? "failed" : "running",
        failedHard ? this.now().toISOString() : null,
        job.id,
      )
      .run();
    // Nach einem Fehler in diesem Aufruf nicht weitermachen.
    const next = await this.loadJob(job.id);
    return error && !failedHard ? { ...next, status: "paused" } : next;
  }

  private async finish(job: JobRow, state: JobState): Promise<JobRow> {
    const now = this.now().toISOString();
    const fresh = await this.loadJob(job.id);
    const clean = fresh.records_failed === 0;
    const stmts: D1PreparedStatement[] = [];
    if (job.kind === "full" && clean) {
      // Nur nach vollständigem, fehlerfreiem Vollabgleich: nicht mehr gesehene Datensätze markieren.
      stmts.push(
        this.db
          .prepare(
            `UPDATE contacts SET crm_deleted_at = ?, updated_at = ?
             WHERE photovate_id IS NOT NULL AND crm_deleted_at IS NULL AND (crm_synced_at IS NULL OR crm_synced_at < ?)`,
          )
          .bind(now, now, job.started_at),
        this.db
          .prepare(
            `UPDATE crm_deals SET crm_deleted_at = ?, updated_at = ?
             WHERE crm_deleted_at IS NULL AND (crm_synced_at IS NULL OR crm_synced_at < ?)`,
          )
          .bind(now, now, job.started_at),
      );
    }
    state.stage = "finalize";
    stmts.push(
      this.db
        .prepare(`UPDATE sync_log SET status = ?, finished_at = ?, cursor = ? WHERE id = ?`)
        .bind(clean ? "success" : "partial", now, JSON.stringify(state), job.id),
    );
    await this.db.batch(stmts);
    return this.loadJob(job.id);
  }

  private async dueJobKind(): Promise<JobKind | null> {
    const now = this.now();
    const lastFull = await this.db
      .prepare(`SELECT started_at FROM sync_log WHERE system = ? AND kind = 'full' AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1`)
      .bind(this.system)
      .first<{ started_at: string }>();
    if (!lastFull) return "full";
    const berlinHour = berlinHourOf(now);
    if (berlinHour >= 1 && berlinHour < 5 && now.getTime() - new Date(lastFull.started_at).getTime() >= FULL_MIN_AGE_MS) return "full";

    const last = await this.db
      .prepare(`SELECT started_at FROM sync_log WHERE system = ? AND status IN ('success','partial','failed') ORDER BY started_at DESC LIMIT 1`)
      .bind(this.system)
      .first<{ started_at: string }>();
    if (!last || now.getTime() - new Date(last.started_at).getTime() >= INCREMENTAL_EVERY_MS) return "incremental";
    return null;
  }

  private lastSuccess() {
    return this.db
      .prepare(`SELECT started_at FROM sync_log WHERE system = ? AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1`)
      .bind(this.system)
      .first<{ started_at: string }>();
  }

  private async loadJob(id: string): Promise<JobRow> {
    const row = await this.db.prepare(`SELECT * FROM sync_log WHERE id = ?`).bind(id).first<JobRow>();
    if (!row) throw new Error(`Abgleich-Lauf ${id} nicht gefunden`);
    return row;
  }

  // -------------------------------------------------------------------------
  // Nachschlagelisten
  // -------------------------------------------------------------------------

  private async syncLookups(): Promise<void> {
    const l = await this.crm.getLookups();
    const now = this.now().toISOString();
    const rows = [
      ...l.dealStatuses.map((x) => ({ kind: "deal_status", ...x })),
      ...l.sources.map((x) => ({ kind: "source", ...x })),
      ...l.tags.map((x) => ({ kind: "tag", ...x })),
      ...l.projectTypes.map((x) => ({ kind: "project_type", ...x })),
    ];
    const stmts = [
      this.db.prepare(`DELETE FROM crm_lookups WHERE system = ?`).bind(this.system),
      ...rows.map((r) =>
        this.db
          .prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, meta, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(this.system, r.kind, r.id, r.name, JSON.stringify(r.meta ?? {}), now),
      ),
    ];
    await this.db.batch(stmts);
  }

  // -------------------------------------------------------------------------
  // Kontakte
  // -------------------------------------------------------------------------

  private async upsertContacts(items: CrmContact[], runStart: string): Promise<{ total: number; ok: number; failed: number }> {
    if (!items.length) return { total: 0, ok: 0, failed: 0 };
    const now = this.now().toISOString();
    const existing = new Map<string, { id: string; crm_hash: string | null; crm_deleted_at: string | null }>();
    for (const ids of chunk(items.map((c) => c.externalId), IN_CHUNK)) {
      const rows = await this.db
        .prepare(`SELECT id, photovate_id, crm_hash, crm_deleted_at FROM contacts WHERE photovate_id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids)
        .all<{ id: string; photovate_id: string; crm_hash: string | null; crm_deleted_at: string | null }>();
      for (const r of rows.results) existing.set(r.photovate_id, r);
    }

    // Noch nicht verknüpfte Kontakte (z. B. aus Lead/HubSpot) per E-Mail zuordnen – nur bei eindeutigem Treffer.
    const newOnes = items.filter((c) => !existing.has(c.externalId) && c.email);
    const byEmail = new Map<string, string[]>();
    for (const emails of chunk([...new Set(newOnes.map((c) => c.email!))], IN_CHUNK)) {
      const rows = await this.db
        .prepare(`SELECT id, email FROM contacts WHERE photovate_id IS NULL AND email IN (${emails.map(() => "?").join(",")})`)
        .bind(...emails)
        .all<{ id: string; email: string }>();
      for (const r of rows.results) byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r.id]);
    }
    const emailCount = new Map<string, number>();
    for (const c of newOnes) emailCount.set(c.email!, (emailCount.get(c.email!) ?? 0) + 1);

    const unchanged: string[] = [];
    const writes: D1PreparedStatement[][] = []; // je Kontakt zusammengehörige Anweisungen
    for (const c of items) {
      const hash = contactHash(c);
      const ex = existing.get(c.externalId);
      if (ex && ex.crm_hash === hash && !ex.crm_deleted_at) {
        unchanged.push(c.externalId);
        continue;
      }
      const f = contactFields(c);
      const attrs = JSON.stringify({ crm: { emails: c.emails, tags: c.tags, contactType: c.contactType, salutation: c.salutation ?? null, title: c.title ?? null } });
      if (ex) {
        writes.push([this.updateContactStmt(ex.id, f, hash, attrs, now)]);
        continue;
      }
      const candidates = c.email ? byEmail.get(c.email) ?? [] : [];
      if (candidates.length === 1 && emailCount.get(c.email!) === 1) {
        const id = candidates[0]!;
        writes.push([
          this.db.prepare(`UPDATE contacts SET photovate_id = ? WHERE id = ? AND photovate_id IS NULL`).bind(c.externalId, id),
          this.updateContactStmt(id, f, hash, attrs, now),
          insertEventStmt(this.db, { type: "crm.contact.linked", contactId: id, data: { photovateId: c.externalId } }),
        ]);
        continue;
      }
      writes.push([
        this.db
          .prepare(
            `INSERT INTO contacts (id, photovate_id, email, phone, first_name, last_name, company, street, postal_code, city, country,
               birth_date, crm_newsletter_flag, crm_archived, crm_updated_at, crm_hash, crm_synced_at, attributes, source, status,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'photovate', 'none', ?, ?)
             ON CONFLICT (photovate_id) DO NOTHING`,
          )
          .bind(newId(), c.externalId, f.email, f.phone, f.firstName, f.lastName, f.company, f.street, f.postalCode, f.city, f.country,
            f.birthDate, f.newsletterFlag, f.archived, f.crmUpdatedAt, hash, now, attrs, now, now),
      ]);
    }

    for (const ids of chunk(unchanged, IN_CHUNK)) {
      await this.db
        .prepare(`UPDATE contacts SET crm_synced_at = ? WHERE photovate_id IN (${ids.map(() => "?").join(",")})`)
        .bind(now, ...ids)
        .run();
    }
    const failed = await this.runWrites(writes);
    return { total: items.length, ok: items.length - failed, failed };
  }

  private updateContactStmt(id: string, f: ReturnType<typeof contactFields>, hash: string, attrs: string, now: string) {
    // Status (Einwilligung) bleibt unberührt. E-Mail/Telefon nur überschreiben, wenn das CRM einen Wert hat.
    return this.db
      .prepare(
        `UPDATE contacts SET email = COALESCE(?, email), phone = COALESCE(?, phone), first_name = ?, last_name = ?, company = ?,
           street = ?, postal_code = ?, city = ?, country = ?, birth_date = ?, crm_newsletter_flag = ?, crm_archived = ?,
           crm_updated_at = ?, crm_hash = ?, crm_synced_at = ?, crm_deleted_at = NULL,
           attributes = json_patch(attributes, ?), updated_at = ?
         WHERE id = ?`,
      )
      .bind(f.email, f.phone, f.firstName, f.lastName, f.company, f.street, f.postalCode, f.city, f.country, f.birthDate,
        f.newsletterFlag, f.archived, f.crmUpdatedAt, hash, now, attrs, now, id);
  }

  // -------------------------------------------------------------------------
  // Projekte
  // -------------------------------------------------------------------------

  private async upsertDeals(items: CrmDeal[], runStart: string, initial: boolean): Promise<{ total: number; ok: number; failed: number }> {
    if (!items.length) return { total: 0, ok: 0, failed: 0 };
    const now = this.now().toISOString();
    const existing = new Map<string, { id: string; status_id: string | null; crm_hash: string | null; crm_deleted_at: string | null }>();
    for (const ids of chunk(items.map((d) => d.externalId), IN_CHUNK)) {
      const rows = await this.db
        .prepare(`SELECT id, photovate_id, status_id, crm_hash, crm_deleted_at FROM crm_deals WHERE photovate_id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids)
        .all<{ id: string; photovate_id: string; status_id: string | null; crm_hash: string | null; crm_deleted_at: string | null }>();
      for (const r of rows.results) existing.set(r.photovate_id, r);
    }
    const contactIds = new Map<string, string>();
    for (const ids of chunk([...new Set(items.map((d) => d.contactExternalId))], IN_CHUNK)) {
      const rows = await this.db
        .prepare(`SELECT id, photovate_id FROM contacts WHERE photovate_id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids)
        .all<{ id: string; photovate_id: string }>();
      for (const r of rows.results) contactIds.set(r.photovate_id, r.id);
    }

    const unchanged: string[] = [];
    const writes: D1PreparedStatement[][] = [];
    for (const d of items) {
      const hash = cyrb53(JSON.stringify([d.contactExternalId, d.dealNumber, d.statusId, d.projectTypeId, d.sourceId, d.archived, d.amount]));
      const ex = existing.get(d.externalId);
      const contactId = contactIds.get(d.contactExternalId) ?? null;
      if (ex && ex.crm_hash === hash && !ex.crm_deleted_at) {
        unchanged.push(d.externalId);
        continue;
      }
      if (ex) {
        const statusChanged = ex.status_id !== d.statusId;
        const group = [
          this.db
            .prepare(
              `UPDATE crm_deals SET photovate_contact_id = ?, contact_id = COALESCE(?, contact_id), deal_number = ?,
                 previous_status_id = CASE WHEN ? THEN status_id ELSE previous_status_id END,
                 status_changed_at = CASE WHEN ? THEN ? ELSE status_changed_at END,
                 status_id = ?, project_type_id = ?, source_id = ?, archived = ?, amount = ?, crm_created_at = ?, crm_updated_at = ?,
                 crm_hash = ?, crm_synced_at = ?, crm_deleted_at = NULL, updated_at = ?
               WHERE id = ?`,
            )
            .bind(d.contactExternalId, contactId, d.dealNumber, statusChanged ? 1 : 0, statusChanged ? 1 : 0, now, d.statusId,
              d.projectTypeId, d.sourceId, d.archived ? 1 : 0, d.amount, d.createdAt, d.updatedAt, hash, now, now, ex.id),
        ];
        if (statusChanged) {
          group.push(
            insertEventStmt(this.db, {
              type: "crm.deal.status_changed",
              contactId,
              data: { dealId: ex.id, photovateDealId: d.externalId, from: ex.status_id, to: d.statusId },
            }),
          );
        }
        writes.push(group);
        continue;
      }
      const id = newId();
      const group = [
        this.db
          .prepare(
            `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, status_id, status_changed_at,
               project_type_id, source_id, archived, amount, crm_created_at, crm_updated_at, crm_hash, crm_synced_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (photovate_id) DO NOTHING`,
          )
          .bind(id, d.externalId, d.contactExternalId, contactId, d.dealNumber, d.statusId, initial ? null : now, d.projectTypeId,
            d.sourceId, d.archived ? 1 : 0, d.amount, d.createdAt, d.updatedAt, hash, now, now, now),
      ];
      if (!initial) {
        group.push(
          insertEventStmt(this.db, {
            type: "crm.deal.created",
            contactId,
            data: { dealId: id, photovateDealId: d.externalId, status: d.statusId },
          }),
        );
      }
      writes.push(group);
    }

    for (const ids of chunk(unchanged, IN_CHUNK)) {
      // Kontakt nachträglich zuordnen, falls er beim ersten Mal noch nicht da war.
      await this.db
        .prepare(
          `UPDATE crm_deals SET crm_synced_at = ?,
             contact_id = COALESCE(contact_id, (SELECT c.id FROM contacts c WHERE c.photovate_id = crm_deals.photovate_contact_id))
           WHERE photovate_id IN (${ids.map(() => "?").join(",")})`,
        )
        .bind(now, ...ids)
        .run();
    }
    const failed = await this.runWrites(writes);
    return { total: items.length, ok: items.length - failed, failed };
  }

  /** Schreibt gruppenweise; schlägt ein Block fehl, werden dessen Gruppen einzeln wiederholt. */
  private async runWrites(groups: D1PreparedStatement[][]): Promise<number> {
    let failed = 0;
    for (const block of chunk(groups, BATCH_CHUNK)) {
      try {
        await this.db.batch(block.flat());
      } catch {
        for (const g of block) {
          try {
            await this.db.batch(g);
          } catch (e) {
            failed++;
            console.warn("CRM-Abgleich: Datensatz nicht gespeichert:", e instanceof Error ? e.message : String(e));
          }
        }
      }
    }
    return failed;
  }
}

function contactFields(c: CrmContact) {
  return {
    email: c.email,
    phone: c.phone ? normalizeAddress("sms", c.phone) || null : null,
    firstName: c.firstName,
    lastName: c.lastName,
    company: c.company,
    street: c.street,
    postalCode: c.postalCode,
    city: c.city,
    country: c.country,
    birthDate: c.birthDate,
    newsletterFlag: c.newsletterFlag ? 1 : 0,
    archived: c.archived ? 1 : 0,
    crmUpdatedAt: c.updatedAt,
  };
}

/** Prüfwert ohne updatedAt: Änderungen an nicht übernommenen Feldern lösen keinen Schreibvorgang aus. */
function contactHash(c: CrmContact): string {
  const { updatedAt: _ignored, ...rest } = c;
  return cyrb53(JSON.stringify(rest));
}

/** Schneller, nicht kryptografischer 53-Bit-Hash (spart CPU im Free-Tarif). */
export function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Stunde (0–23) in deutscher Zeit. formatToParts statt format: „de-DE“ liefert sonst „02 Uhr“. */
export function berlinHourOf(d: Date): number {
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(d)
    .find((p) => p.type === "hour");
  return Number(part?.value);
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
