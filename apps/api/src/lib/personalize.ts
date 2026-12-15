/**
 * Personalisierung: Platzhalter-Katalog und Ersetzung liegen in packages/shared/src/placeholders.ts
 * (gemeinsam mit Editor-Vorschau und Hilfe-Seite). Hier: Kontaktdaten dafür aus D1 laden.
 */
import { personalize, type PersonalData } from "@pv/shared";
import { emptyPlaceholderValues, placeholderValues } from "../custom-fields/store.js";

export { personalize, type PersonalData };

/**
 * Spalten für die Platzhalter. Erwartet Alias `c` für contacts; `g` ist der Netzbetreiber
 * (LEFT JOIN grid_operators g ON g.mastr_id = c.grid_operator_id, siehe PERSONAL_JOIN).
 */
export const PERSONAL_COLUMNS = `c.first_name, c.last_name, c.company, c.phone, c.street, c.postal_code, c.city,
  json_extract(c.attributes, '$.crm.salutation') AS salutation, json_extract(c.attributes, '$.crm.title') AS title,
  c.plant_kwp, c.plant_storage_kwh, c.plant_commissioned, c.geo_district, c.distance_km, c.drive_min, g.name AS grid_operator`;

export const PERSONAL_JOIN = `LEFT JOIN grid_operators g ON g.mastr_id = c.grid_operator_id`;

/** Kontaktdaten für die Platzhalter; `email` überschreibt die Kontaktadresse (z. B. Empfänger der Nachricht). */
export async function loadPersonalData(db: D1Database, contactId: string | null | undefined, email?: string | null): Promise<PersonalData> {
  const row = contactId
    ? await db
        .prepare(`SELECT c.email, ${PERSONAL_COLUMNS} FROM contacts c ${PERSONAL_JOIN} WHERE c.id = ?`)
        .bind(contactId)
        .first<PersonalData>()
    : null;
  const custom = contactId ? (await placeholderValues(db, [contactId])).get(contactId) : await emptyPlaceholderValues(db);
  return { ...(row ?? {}), email: email ?? row?.email ?? null, custom: custom ?? {} };
}
