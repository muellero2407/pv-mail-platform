/** Zufriedenheitsumfrage: Einstellungen, Antworten speichern, Auswertung. */
import { npsCategory, npsValue, normalizeSurveySettings, SURVEY_COMMENT_MAX, type NpsCategory, type SurveySettings } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";

export async function loadSurveySettings(db: D1Database): Promise<SurveySettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'survey'`).first<{ value: string }>();
  try {
    return normalizeSurveySettings(row ? JSON.parse(row.value) : {});
  } catch {
    return normalizeSurveySettings({});
  }
}

export async function saveSurveySettings(db: D1Database, s: SurveySettings, by: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('survey', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(s), new Date().toISOString(), by)
    .run();
}

export interface SurveyMessage {
  id: string;
  kind: string;
  contact_id: string | null;
  campaign_id: string | null;
  automation_run_id: string | null;
}

export async function loadSurveyMessage(db: D1Database, messageId: string): Promise<SurveyMessage | null> {
  return db
    .prepare(`SELECT id, kind, contact_id, campaign_id, automation_run_id FROM messages WHERE id = ?`)
    .bind(messageId)
    .first<SurveyMessage>();
}

export async function loadResponse(db: D1Database, messageId: string) {
  return db
    .prepare(`SELECT id, score, category, comment, created_at FROM survey_responses WHERE message_id = ?`)
    .bind(messageId)
    .first<{ id: string; score: number; category: NpsCategory; comment: string | null; created_at: string }>();
}

/**
 * Speichert bzw. ändert die Antwort zu einer Nachricht. Nur die erste Antwort löst `survey.answered` aus
 * (Auslöser für Automationen), spätere Änderungen `survey.updated`.
 */
export async function saveResponse(
  db: D1Database,
  msg: SurveyMessage,
  score: number,
  comment: string | null,
  now = new Date(),
): Promise<{ created: boolean; category: NpsCategory }> {
  const iso = now.toISOString();
  const category = npsCategory(score);
  const text = comment?.replace(/\r\n/g, "\n").trim().slice(0, SURVEY_COMMENT_MAX) || null;
  const prev = await loadResponse(db, msg.id);
  let dealId: string | null = null;
  if (msg.automation_run_id) {
    const run = await db.prepare(`SELECT json_extract(context, '$.dealId') AS deal FROM automation_runs WHERE id = ?`).bind(msg.automation_run_id).first<{ deal: string | null }>();
    dealId = run?.deal ? String(run.deal) : null;
  }
  const id = prev?.id ?? newId();
  const stmts: D1PreparedStatement[] = [
    prev
      ? db.prepare(`UPDATE survey_responses SET score = ?, category = ?, comment = ?, updated_at = ? WHERE id = ?`).bind(score, category, text, iso, id)
      : db
          .prepare(
            `INSERT INTO survey_responses (id, message_id, contact_id, campaign_id, deal_id, score, category, comment, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, msg.id, msg.contact_id, msg.campaign_id, dealId, score, category, text, iso, iso),
    insertEventStmt(db, {
      type: prev ? "survey.updated" : "survey.answered",
      channel: "email",
      contactId: msg.contact_id,
      messageId: msg.id,
      campaignId: msg.campaign_id,
      data: { responseId: id, score, category, hasComment: !!text, dealId },
      occurredAt: iso,
    }),
  ];
  if (msg.contact_id) {
    stmts.push(
      db
        .prepare(`UPDATE contacts SET nps_score = ?, nps_category = ?, nps_at = ?, updated_at = ? WHERE id = ? AND (nps_at IS NULL OR nps_at <= ?)`)
        .bind(score, category, iso, iso, msg.contact_id, iso),
    );
  }
  await db.batch(stmts);
  return { created: !prev, category };
}

/** Auswertung für Einstellungen → Zufriedenheit. */
export async function surveyOverview(db: D1Database, days: number) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [dist, byCampaign, byType, recent] = await Promise.all([
    db.prepare(`SELECT score, COUNT(*) AS n FROM survey_responses WHERE created_at >= ? GROUP BY score`).bind(since).all<{ score: number; n: number }>(),
    db
      .prepare(
        `SELECT r.campaign_id, c.name, c.subject, c.automation_id,
                SUM(r.category = 'promoter') AS promoter, SUM(r.category = 'passive') AS passive, SUM(r.category = 'detractor') AS detractor,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = r.campaign_id AND m.status IN ('sent','delivered','complained') AND m.created_at >= ?) AS reached
         FROM survey_responses r LEFT JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.created_at >= ? GROUP BY r.campaign_id ORDER BY COUNT(*) DESC LIMIT 20`,
      )
      .bind(since, since)
      .all<{ campaign_id: string | null; name: string | null; subject: string | null; automation_id: string | null; promoter: number; passive: number; detractor: number; reached: number }>(),
    db
      .prepare(
        `SELECT d.project_type_id AS id, (SELECT l.name FROM crm_lookups l WHERE l.system = 'photovate' AND l.kind = 'project_type' AND l.external_id = d.project_type_id) AS name,
                SUM(r.category = 'promoter') AS promoter, SUM(r.category = 'passive') AS passive, SUM(r.category = 'detractor') AS detractor
         FROM survey_responses r JOIN crm_deals d ON d.id = r.deal_id
         WHERE r.created_at >= ? GROUP BY d.project_type_id ORDER BY COUNT(*) DESC LIMIT 20`,
      )
      .bind(since)
      .all<{ id: string | null; name: string | null; promoter: number; passive: number; detractor: number }>(),
    db
      .prepare(
        `SELECT r.id, r.score, r.category, r.comment, r.created_at, r.contact_id, r.campaign_id,
                ct.first_name, ct.last_name, ct.company, ct.email, c.name AS campaign_name, c.subject AS campaign_subject
         FROM survey_responses r LEFT JOIN contacts ct ON ct.id = r.contact_id LEFT JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.created_at >= ? ORDER BY r.created_at DESC LIMIT 300`,
      )
      .bind(since)
      .all(),
  ]);
  const scores = Array.from({ length: 11 }, (_, s) => dist.results.find((r) => r.score === s)?.n ?? 0);
  const counts = {
    promoter: scores[9]! + scores[10]!,
    passive: scores[7]! + scores[8]!,
    detractor: scores.slice(0, 7).reduce((a, b) => a + b, 0),
  };
  const withNps = <T extends { promoter: number; passive: number; detractor: number }>(r: T) => ({
    ...r,
    total: r.promoter + r.passive + r.detractor,
    nps: npsValue(r),
  });
  return {
    days,
    scores,
    counts,
    total: counts.promoter + counts.passive + counts.detractor,
    nps: npsValue(counts),
    byCampaign: byCampaign.results.map(withNps),
    byProjectType: byType.results.map(withNps),
    recent: recent.results,
  };
}
