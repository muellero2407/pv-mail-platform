/**
 * Jährliche Anlässe für Automationen: Geburtstag des Kontakts und Jahrestag der PV-Anlage (Inbetriebnahme).
 *
 * Einmal am Tag (ab ANNIVERSARY_HOUR Uhr deutscher Zeit) werden die Kontakte mit heutigem Tag und Monat gesucht –
 * über Ausdrucks-Indizes (Migration 0026), also ohne alle Kontakte zu lesen – und je Kontakt ein Ereignis
 * `contact.birthday` bzw. `plant.anniversary` {years} angelegt. Die Automationen nehmen es im selben Takt auf
 * (einmal je Kontakt und Jahr). 29. Februar: in Nicht-Schaltjahren am 28. Februar.
 * Nur wenn eine aktive Automation den Anlass nutzt; sonst wird der Tag nur abgehakt (kein Nachholen).
 */
import { ANNIVERSARY_HOUR } from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";

const DAY_KEY = "anniversary_day";
const MAX_PER_DAY = 2000;

/** Datum und Stunde in deutscher Zeit. */
export function berlinParts(d: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Tag/Monat-Schlüssel („MM-DD“), die heute gefeiert werden (am 28.02. ohne Schaltjahr auch der 29.02.). */
export function monthDaysFor(date: string): string[] {
  const md = date.slice(5);
  return md === "02-28" && !isLeap(Number(date.slice(0, 4))) ? ["02-28", "02-29"] : [md];
}

export async function runAnniversaryTick(env: Env, now = new Date()): Promise<{ birthdays: number; plants: number } | null> {
  const db = env.DB;
  const { date, hour } = berlinParts(now);
  if (hour < ANNIVERSARY_HOUR) return null;
  const done = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(DAY_KEY).first<{ value: string }>();
  if (done?.value === date) return null;

  const active = await db
    .prepare(`SELECT DISTINCT trigger_type FROM automations WHERE status = 'active' AND trigger_type IN ('contact.birthday', 'plant.anniversary')`)
    .all<{ trigger_type: string }>();
  const wanted = new Set(active.results.map((r) => r.trigger_type));
  const mds = monthDaysFor(date);
  const ph = mds.map(() => "?").join(", ");
  const year = Number(date.slice(0, 4));
  const iso = now.toISOString();
  const stmts: D1PreparedStatement[] = [];
  let birthdays = 0;
  let plants = 0;

  if (wanted.has("contact.birthday")) {
    const rows = await db
      .prepare(
        `SELECT id, birth_date FROM contacts INDEXED BY idx_contacts_birthday_md
         WHERE birth_date IS NOT NULL AND substr(birth_date, 6, 5) IN (${ph}) AND crm_deleted_at IS NULL LIMIT ?`,
      )
      .bind(...mds, MAX_PER_DAY)
      .all<{ id: string; birth_date: string }>();
    for (const r of rows.results) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.birth_date) || Number(r.birth_date.slice(0, 4)) >= year) continue;
      stmts.push(insertEventStmt(db, { type: "contact.birthday", contactId: r.id, data: { year }, occurredAt: iso }));
      birthdays++;
    }
  }
  if (wanted.has("plant.anniversary")) {
    const rows = await db
      .prepare(
        `SELECT id, plant_commissioned FROM contacts INDEXED BY idx_contacts_plant_md
         WHERE plant_commissioned IS NOT NULL AND substr(plant_commissioned, 6, 5) IN (${ph}) AND crm_deleted_at IS NULL LIMIT ?`,
      )
      .bind(...mds, MAX_PER_DAY)
      .all<{ id: string; plant_commissioned: string }>();
    for (const r of rows.results) {
      const years = year - Number(r.plant_commissioned.slice(0, 4));
      if (!/^\d{4}-\d{2}-\d{2}/.test(r.plant_commissioned) || years < 1) continue; // erst ab dem ersten Jahrestag
      stmts.push(insertEventStmt(db, { type: "plant.anniversary", contactId: r.id, data: { year, years, commissioned: r.plant_commissioned.slice(0, 10) }, occurredAt: iso }));
      plants++;
    }
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(DAY_KEY, date, iso),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { birthdays, plants };
}
