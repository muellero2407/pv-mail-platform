/**
 * Automationen (Phase 5): ein Auslöser, darunter Schritte von oben nach unten.
 * Bedingungen verzweigen in einen Ja- und einen Nein-Zweig; danach geht es gemeinsam weiter.
 * Gemeinsame Typen und Prüfung für API und Admin.
 */
import { isCustomFieldRef, type CustomFieldRef } from "./custom-fields.js";
import { normalizeRule, SEGMENT_FIELDS, type SegmentFieldMeta, type SegmentField, type SegmentOp } from "./segments.js";
import { normalizeDateTrigger, type DateTriggerConfig } from "./date-trigger.js";
import { isNpsCategory, type NpsCategory } from "./survey.js";

export const AUTOMATION_TRIGGERS = [
  "lead.received",
  "contact.subscribed",
  "crm.deal.status_changed",
  "crm.deal.created",
  "contact.interest",
  "contact.score_hot",
  "contact.birthday",
  "plant.anniversary",
  "date.reached",
  "segment.entered",
  "email.clicked",
  "web.visit",
  "contact.field_set",
  "survey.answered",
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_TRIGGER_LABEL: Record<AutomationTrigger, string> = {
  "lead.received": "Neue Anfrage (Lead)",
  "contact.subscribed": "Newsletter-Anmeldung bestätigt",
  "crm.deal.status_changed": "Photovate: Projektstatus geändert",
  "crm.deal.created": "Photovate: neues Projekt",
  "contact.interest": "Klick auf Interesse (E-Mail)",
  "contact.score_hot": "Lead-Score: Kontakt wird heiß",
  "contact.birthday": "Geburtstag des Kontakts",
  "plant.anniversary": "Jahrestag der PV-Anlage (Inbetriebnahme)",
  "date.reached": "Stichtag (Datum am Kontakt)",
  "segment.entered": "Kommt neu in Zielgruppe",
  "email.clicked": "Klick in E-Mail",
  "web.visit": "Website-Besuch",
  "contact.field_set": "Eigenes Feld geändert",
  "survey.answered": "Zufriedenheitsumfrage beantwortet",
};

/** Auslöser-Auswahl: Themen mit Kurzbeschreibung. Geburtstag/Jahrestag sind in „Stichtag“ aufgegangen (bestehende laufen weiter). */
export const TRIGGER_GROUPS: { label: string; triggers: AutomationTrigger[] }[] = [
  { label: "Anfragen & Anmeldungen", triggers: ["lead.received", "contact.subscribed"] },
  { label: "Datum & Zielgruppen", triggers: ["date.reached", "segment.entered"] },
  { label: "Verhalten", triggers: ["email.clicked", "contact.interest", "web.visit", "contact.score_hot", "survey.answered"] },
  { label: "Photovate", triggers: ["crm.deal.created", "crm.deal.status_changed"] },
  { label: "Kontaktdaten", triggers: ["contact.field_set"] },
];
export const LEGACY_TRIGGERS: readonly AutomationTrigger[] = ["contact.birthday", "plant.anniversary"];

export const TRIGGER_INFO: Record<AutomationTrigger, { icon: string; text: string; example: string }> = {
  "lead.received": { icon: "📨", text: "Neue echte Anfrage über Website-Formular, Google- oder Meta-Anzeige.", example: "Eingangsbestätigung schicken und Vertrieb informieren" },
  "contact.subscribed": { icon: "✉️", text: "Jemand bestätigt die Newsletter-Anmeldung (Double-Opt-in).", example: "Willkommensstrecke mit 3 Mails" },
  "date.reached": { icon: "📅", text: "Ein Datum am Kontakt ist erreicht – mit Abstand davor oder danach, einmalig oder jährlich.", example: "12 Monate vor Ende der EEG-Vergütung: Speicher anbieten" },
  "segment.entered": { icon: "👥", text: "Ein Kontakt passt neu auf eine gespeicherte Zielgruppe (stündliche Prüfung).", example: "Neu „heiß“ und im Umkreis 50 km → Vertrieb anrufen lassen" },
  "email.clicked": { icon: "🖱️", text: "Echter Klick in einem bestimmten Newsletter oder einer Automations-Mail.", example: "Klick im Speicher-Newsletter → Aufgabe in Photovate" },
  "contact.interest": { icon: "💡", text: "Klick auf einen Button/ein Bild mit Interesse (z. B. Wärmepumpe).", example: "Interesse Wärmepumpe → passende Folge-Mail" },
  "web.visit": { icon: "🌐", text: "Bekannter Kontakt besucht bestimmte Seiten Ihrer Website (nur mit Cookie-Einwilligung).", example: "3× Seite „Wärmepumpe“ in 14 Tagen → Vertrieb informieren" },
  "survey.answered": {
    icon: "⭐",
    text: "Jemand beantwortet die Zufriedenheitsfrage (0–10) aus einer Mail – wahlweise nur Begeisterte, Zufriedene oder Kritische.",
    example: "Kritisch (0–6) → Aufgabe „Kunden anrufen“ in Photovate",
  },
  "contact.score_hot": { icon: "🔥", text: "Der Lead-Score erreicht die Schwelle „heiß“.", example: "Vertrieb benachrichtigen" },
  "crm.deal.created": { icon: "🆕", text: "In Photovate wird ein neues Projekt angelegt.", example: "Projektstart-Mail an den Kunden" },
  "crm.deal.status_changed": { icon: "🔁", text: "Ein Photovate-Projekt wechselt auf einen bestimmten Status.", example: "Status „Montage abgeschlossen“ → Bewertung erbitten" },
  "contact.field_set": { icon: "✎", text: "Ein eigenes Feld wird gesetzt oder geändert (von Hand, Import oder Automation).", example: "Dachart = „Flachdach“ → Info-Mail zur Aufständerung" },
  "contact.birthday": { icon: "🎂", text: "Geburtstag des Kontakts (jährlich). Neu: „Stichtag“ verwenden.", example: "Glückwunsch-Mail" },
  "plant.anniversary": { icon: "☀️", text: "Jahrestag der Inbetriebnahme (jährlich). Neu: „Stichtag“ verwenden.", example: "Jahres-Check anbieten" },
};

/** Jährliche Auslöser (Geburtstag, Anlagen-Jahrestag): einmal je Kontakt und Jahr, täglich um ANNIVERSARY_HOUR Uhr. */
export const ANNUAL_TRIGGERS: readonly AutomationTrigger[] = ["contact.birthday", "plant.anniversary"];
export const isAnnualTrigger = (t: string): boolean => (ANNUAL_TRIGGERS as readonly string[]).includes(t);
/** Auslöser, die je Anlass genau einmal starten („mehrfach durchlaufen“ gibt es dort nicht). */
export const isOccasionTrigger = (t: string): boolean => isAnnualTrigger(t) || t === "date.reached";
export const ANNIVERSARY_HOUR = 9;
export const MAX_PLANT_YEARS = 60;

/** Auslöser, die sich auf ein Photovate-Projekt beziehen (Durchlauf je Projekt statt je Kontakt). */
export const DEAL_TRIGGERS: readonly AutomationTrigger[] = ["crm.deal.status_changed", "crm.deal.created"];
export const isDealTrigger = (t: string): boolean => (DEAL_TRIGGERS as readonly string[]).includes(t);

export const LEAD_SOURCES = ["landingpage", "google_ads", "meta_ads"] as const;
export const LEAD_SOURCE_LABEL: Record<string, string> = { landingpage: "Website", google_ads: "Google Ads", meta_ads: "Meta (Facebook/Instagram)", whatsapp: "WhatsApp" };

export interface TriggerConfig {
  /** Nur bei lead.received: diese Quellen (leer = alle). */
  sources?: string[];
  /** Nur bei Photovate-Auslösern: neuer Projektstatus (Photovate-IDs; leer = jeder). */
  statuses?: string[];
  /** Nur bei Photovate-Auslösern: Projektarten (Photovate-IDs; leer = alle). */
  projectTypes?: string[];
  /** Nur bei Klick auf Interesse: diese Interessen (Namen ohne „Interesse: “; leer = jedes). */
  interests?: string[];
  /** Nur bei Anlagen-Jahrestag: nur diese Jahrestage (z. B. 1, 5, 10; leer = jedes Jahr ab dem ersten). */
  years?: number[];
  /** Stichtag: Datum, Abstand, einmalig/jährlich. */
  date?: DateTriggerConfig;
  /** Stichtag: nur Kontakte dieser Zielgruppe; „Kommt neu in Zielgruppe“: die Zielgruppe (Pflicht). */
  segmentId?: string;
  /** „Kommt neu in Zielgruppe“: wer beim Einschalten schon drin ist, startet sofort (sonst nur neue). */
  startExisting?: boolean;
  /** Klick in E-Mail: diese Newsletter/Automations-Mails (leer = jede). */
  campaignIds?: string[];
  /** Website-Besuch: Seiten-Adresse enthält (leer = jede Seite). */
  pages?: string[];
  /** Website-Besuch: mindestens so viele Seitenaufrufe … */
  minVisits?: number;
  /** … innerhalb so vieler Tage. */
  withinDays?: number;
  /** Eigenes Feld geändert: das Feld (Pflicht). */
  fieldId?: string;
  /** Eigenes Feld geändert: nur bei diesen neuen Werten (leer = jede Änderung, auch Leeren). */
  fieldValues?: string[];
  /** Umfrage beantwortet: nur diese Gruppen (leer = jede Antwort). */
  npsCategories?: NpsCategory[];
  /** Darf ein Kontakt die Automation mehrfach durchlaufen? Standard: nein. */
  allowReentry?: boolean;
}

export const WEB_VISIT_TRIGGER_LIMITS = { pages: 10, minVisits: 50, withinDays: 90 } as const;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export type WaitUnit = "minutes" | "hours" | "days";
export type CrmTaskPriority = "low" | "medium" | "high";
export const CRM_TASK_PRIORITY_LABEL: Record<CrmTaskPriority, string> = { low: "niedrig", medium: "mittel", high: "hoch" };
/** Schritte, die nach Photovate schreiben. */
export const CRM_STEP_TYPES = ["crm_note", "crm_task"] as const;

export type AutomationStep =
  | { id: string; type: "wait"; amount: number; unit: WaitUnit; businessHours?: boolean }
  /** customers: Werbe-Mail auch an gekennzeichnete Bestandskunden (§ 7 Abs. 3 UWG, mit Widerspruchshinweis). */
  | { id: string; type: "email"; campaignId: string; mode: "marketing" | "lead_reply"; customers?: boolean }
  | { id: string; type: "notify"; to: string; subject: string; message: string }
  | { id: string; type: "tag"; action: "add" | "remove"; tag: string }
  /** Eigenes Feld setzen (value) oder leeren (value null). Wert wird beim Aktivieren gegen das Feld geprüft. */
  | { id: string; type: "set_field"; fieldId: string; value: string | null }
  | { id: string; type: "crm_note"; text: string; details: boolean }
  | {
      id: string;
      type: "crm_task";
      title: string;
      description: string;
      /** Fällig nach so vielen Werktagen (Mo–Fr), 0 = heute. */
      dueDays: number;
      priority: CrmTaskPriority;
      /** Photovate-Mitarbeiter-ID (leer = niemand zugewiesen). */
      assignedTo: string;
      details: boolean;
    }
  /** WhatsApp-Vorlage senden – nur an Kontakte mit WhatsApp-Einwilligung (kostenpflichtig je Nachricht). values = freie Variablen. */
  | { id: string; type: "whatsapp_template"; templateName: string; values: Record<string, string> }
  | { id: string; type: "condition"; match: "all" | "any"; rules: ConditionRule[]; yes: AutomationStep[]; no: AutomationStep[] }
  | { id: string; type: "end" };

/** Bedingungen: alle Zielgruppen-Felder plus Automations-eigene. */
export type ConditionField = SegmentField | CustomFieldRef | "subscribed" | "email_opened" | "email_clicked" | "interest";

export interface ConditionRule {
  field: ConditionField;
  op: SegmentOp;
  values: string[];
}

export const CONDITION_FIELDS: Record<Exclude<ConditionField, CustomFieldRef>, SegmentFieldMeta> = {
  subscribed: { label: "Ist Newsletter-Abonnent", kind: "boolean" },
  email_clicked: { label: "Hat in E-Mail geklickt", kind: "options", hint: "Zur Auswahl: Mails dieser Automation, die vor der Bedingung verschickt werden, und bereits versendete Newsletter. Gezählt wird nur ein echter Klick (ohne Virenscanner)." },
  email_opened: { label: "Hat E-Mail geöffnet", kind: "options", hint: "Öffnungen sind nur ein Richtwert (Bildersperren, Apple Mail) – Klicks sind verlässlicher" },
  interest: { label: "Hat Interesse", kind: "options", hint: "aus Klicks auf Buttons/Bilder mit Interesse" },
  ...SEGMENT_FIELDS,
};

export const CONDITION_LIMITS = { rules: 10, depth: 3 } as const;

export type AutomationStepType = AutomationStep["type"];

export const STEP_LABEL: Record<AutomationStepType, string> = {
  wait: "Warten",
  email: "E-Mail senden",
  notify: "Team benachrichtigen",
  tag: "Merkmal setzen/entfernen",
  set_field: "Eigenes Feld setzen",
  crm_note: "Notiz in Photovate",
  crm_task: "Aufgabe in Photovate",
  whatsapp_template: "WhatsApp senden (Vorlage)",
  condition: "Bedingung (Ja/Nein)",
  end: "Automation beenden",
};

export interface AutomationDefinition {
  steps: AutomationStep[];
}

export const MAX_STEPS = 50;
const MAX_WAIT_MINUTES = 365 * 24 * 60;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Liste interner Empfänger („a@x.de, b@x.de“) bereinigen; ungültige fallen weg. */
export function parseRecipientList(s: string): string[] {
  return s
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => EMAIL_RE.test(x))
    .slice(0, 5);
}

export function waitMinutes(step: { amount: number; unit: WaitUnit }): number {
  return step.amount * (step.unit === "days" ? 1440 : step.unit === "hours" ? 60 : 1);
}

export function normalizeTriggerConfig(type: AutomationTrigger, raw: unknown): TriggerConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: TriggerConfig = { allowReentry: r.allowReentry === true };
  if (type === "lead.received" && Array.isArray(r.sources)) {
    out.sources = r.sources.filter((s): s is string => typeof s === "string" && (LEAD_SOURCES as readonly string[]).includes(s));
  }
  if (type === "contact.interest" && Array.isArray(r.interests)) {
    out.interests = [...new Set(r.interests.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 60)).filter(Boolean))].slice(0, 30);
  }
  if (type === "plant.anniversary" && Array.isArray(r.years)) {
    out.years = [...new Set(r.years.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_PLANT_YEARS))].sort((a, b) => a - b).slice(0, 20);
  }
  const ulid = (v: unknown) => (typeof v === "string" && ULID_RE.test(v) ? v : undefined);
  if (type === "date.reached") {
    out.date = normalizeDateTrigger(r.date);
    const seg = ulid(r.segmentId);
    if (seg) out.segmentId = seg;
    if (out.date.repeat === "yearly" && Array.isArray(r.years)) {
      out.years = [...new Set(r.years.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_PLANT_YEARS))].sort((a, b) => a - b).slice(0, 20);
    }
    delete out.allowReentry; // je Datum bzw. Jahr genau einmal
  }
  if (type === "segment.entered") {
    const seg = ulid(r.segmentId);
    if (seg) out.segmentId = seg;
    out.startExisting = r.startExisting === true;
  }
  if (type === "email.clicked" && Array.isArray(r.campaignIds)) {
    out.campaignIds = [...new Set(r.campaignIds.map(ulid).filter((x): x is string => !!x))].slice(0, 30);
  }
  if (type === "web.visit") {
    out.pages = Array.isArray(r.pages)
      ? [...new Set(r.pages.filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase().slice(0, 120)).filter(Boolean))].slice(0, WEB_VISIT_TRIGGER_LIMITS.pages)
      : [];
    const n = (v: unknown, def: number, max: number) => {
      const x = Math.round(Number(v));
      return Number.isFinite(x) && x >= 1 ? Math.min(x, max) : def;
    };
    out.minVisits = n(r.minVisits, 1, WEB_VISIT_TRIGGER_LIMITS.minVisits);
    out.withinDays = n(r.withinDays, 14, WEB_VISIT_TRIGGER_LIMITS.withinDays);
  }
  if (type === "contact.field_set") {
    const f = ulid(r.fieldId);
    if (f) out.fieldId = f;
    out.fieldValues = Array.isArray(r.fieldValues)
      ? [...new Set(r.fieldValues.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 200)).filter(Boolean))].slice(0, 40)
      : [];
  }
  if (type === "survey.answered") {
    out.npsCategories = Array.isArray(r.npsCategories) ? [...new Set(r.npsCategories.filter(isNpsCategory))] : [];
  }
  if (isDealTrigger(type)) {
    const ids = (v: unknown) =>
      Array.isArray(v) ? [...new Set(v.filter((x): x is string | number => typeof x === "string" || typeof x === "number").map((x) => String(x).slice(0, 64)).filter(Boolean))].slice(0, 40) : [];
    out.statuses = ids(r.statuses);
    out.projectTypes = ids(r.projectTypes);
  }
  return out;
}

const EXTRA_FIELDS = new Set<string>(["subscribed", "email_opened", "email_clicked", "interest"]);

/** Bedingungen bereinigen (Zielgruppen-Felder wie bei Zielgruppen, eigene Felder hier). */
export function normalizeConditionRules(raw: unknown): ConditionRule[] {
  const out: ConditionRule[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== "object") continue;
    const o = r as { field?: unknown; op?: unknown; values?: unknown };
    if (typeof o.field !== "string") continue;
    if (isCustomFieldRef(o.field)) {
      const n = normalizeRule(o);
      if (n) out.push(n);
    } else if (o.field in SEGMENT_FIELDS) {
      if (SEGMENT_FIELDS[o.field as SegmentField].segmentsOnly) continue;
      const n = normalizeRule(o);
      if (n) out.push(n);
    } else if (EXTRA_FIELDS.has(o.field)) {
      const field = o.field as Exclude<ConditionField, CustomFieldRef>;
      const kind = CONDITION_FIELDS[field].kind;
      if (kind === "boolean") {
        if (o.op === "yes" || o.op === "no") out.push({ field, op: o.op, values: [] });
      } else if (o.op === "any" || o.op === "none") {
        const vals = Array.isArray(o.values) ? [...new Set(o.values.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 100)))].slice(0, 20) : [];
        if (vals.length) out.push({ field, op: o.op, values: vals });
      }
    }
    if (out.length >= CONDITION_LIMITS.rules) break;
  }
  return out;
}

/** Bereinigt die Schritte (unbekannte Felder/Typen fallen weg, Werte werden begrenzt). Bedingungen bis 3 Ebenen tief. */
export function normalizeDefinition(raw: unknown): AutomationDefinition {
  const r = (raw && typeof raw === "object" ? raw : {}) as { steps?: unknown };
  const ids = new Set<string>();
  let count = 0;
  const list = (input: unknown, depth: number): AutomationStep[] => {
    const steps: AutomationStep[] = [];
    for (const s of Array.isArray(input) ? input : []) {
      if (count >= MAX_STEPS) break;
      if (!s || typeof s !== "object") continue;
      const o = s as Record<string, unknown>;
      let id = str(o.id, 24).replace(/[^\w-]/g, "");
      if (!id || ids.has(id)) id = Math.random().toString(36).slice(2, 10);
      const before = steps.length;
      switch (o.type) {
        case "wait": {
          const unit: WaitUnit = o.unit === "minutes" || o.unit === "hours" ? o.unit : "days";
          let amount = Math.round(Number(o.amount));
          if (!Number.isFinite(amount) || amount < 1) amount = 1;
          const max = unit === "days" ? 365 : unit === "hours" ? 365 * 24 : MAX_WAIT_MINUTES;
          steps.push({ id, type: "wait", amount: Math.min(amount, max), unit, businessHours: o.businessHours === true });
          break;
        }
        case "email":
          steps.push({
            id,
            type: "email",
            campaignId: str(o.campaignId, 40),
            mode: o.mode === "lead_reply" ? "lead_reply" : "marketing",
            ...(o.mode !== "lead_reply" && o.customers === true ? { customers: true } : {}),
          });
          break;
        case "notify":
          steps.push({ id, type: "notify", to: str(o.to, 400), subject: str(o.subject, 150), message: str(o.message, 2000) });
          break;
        case "tag":
          steps.push({ id, type: "tag", action: o.action === "remove" ? "remove" : "add", tag: str(o.tag, 60).replace(/\s+/g, " ").trim() });
          break;
        case "set_field": {
          const fieldId = str(o.fieldId, 26);
          steps.push({ id, type: "set_field", fieldId: /^[0-9A-HJKMNP-TV-Z]{26}$/.test(fieldId) ? fieldId : "", value: o.value === null || o.value === undefined ? null : str(o.value, 500).trim() });
          break;
        }
        case "crm_note":
          steps.push({ id, type: "crm_note", text: str(o.text, 4000), details: o.details !== false });
          break;
        case "crm_task": {
          let dueDays = Math.round(Number(o.dueDays));
          if (!Number.isFinite(dueDays) || dueDays < 0) dueDays = 1;
          const priority: CrmTaskPriority = o.priority === "low" || o.priority === "high" ? o.priority : "medium";
          steps.push({
            id,
            type: "crm_task",
            title: str(o.title, 200).replace(/\s+/g, " ").trim(),
            description: str(o.description, 4000),
            dueDays: Math.min(dueDays, 60),
            priority,
            assignedTo: /^[0-9a-f-]{36}$/i.test(str(o.assignedTo, 36)) ? str(o.assignedTo, 36).toLowerCase() : "",
            details: o.details !== false,
          });
          break;
        }
        case "whatsapp_template": {
          const name = str(o.templateName, 100);
          const values: Record<string, string> = {};
          if (o.values && typeof o.values === "object")
            for (const [k, v] of Object.entries(o.values as Record<string, unknown>).slice(0, 20))
              if (/^[a-z_0-9]{1,40}$/.test(k) && typeof v === "string" && v.trim()) values[k] = v.trim().slice(0, 300);
          steps.push({ id, type: "whatsapp_template", templateName: /^[a-z0-9_]{1,100}$/.test(name) ? name : "", values });
          break;
        }
        case "end":
          steps.push({ id, type: "end" });
          break;
        case "condition": {
          if (depth >= CONDITION_LIMITS.depth) break;
          ids.add(id);
          count++;
          const yes = list(o.yes, depth + 1);
          const no = list(o.no, depth + 1);
          steps.push({ id, type: "condition", match: o.match === "any" ? "any" : "all", rules: normalizeConditionRules(o.rules), yes, no });
          continue;
        }
      }
      if (steps.length > before) {
        ids.add(id);
        count++;
        // Nach „beenden“ wird in diesem Zweig nichts mehr ausgeführt.
        if (o.type === "end") break;
      }
    }
    return steps;
  };
  return { steps: list(r.steps, 0) };
}

/** Alle Schritte (auch in Zweigen) in Lesereihenfolge. */
export function flattenSteps(steps: AutomationStep[]): AutomationStep[] {
  return steps.flatMap((s) => (s.type === "condition" ? [s, ...flattenSteps(s.yes), ...flattenSteps(s.no)] : [s]));
}

export interface FlowNode {
  step: AutomationStep;
  /** Nächster Schritt (bei Bedingungen: nach beiden Zweigen); null = Ende. */
  next: string | null;
  yes?: string | null;
  no?: string | null;
  /** Anzeige-Nummer, z. B. „3“ oder „3 Ja 1“. */
  label: string;
}

/** Ablauf als Verweise: welcher Schritt folgt worauf. Zweige laufen nach ihrem Ende hinter der Bedingung weiter. */
export function buildFlow(steps: AutomationStep[]): Map<string, FlowNode> {
  const map = new Map<string, FlowNode>();
  const walk = (list: AutomationStep[], after: string | null, prefix: string) => {
    list.forEach((s, i) => {
      const next = s.type === "end" ? null : (list[i + 1]?.id ?? after);
      const label = `${prefix}${i + 1}`;
      if (s.type === "condition") {
        map.set(s.id, { step: s, next, yes: s.yes[0]?.id ?? next, no: s.no[0]?.id ?? next, label });
        walk(s.yes, next, `${label} Ja › `);
        walk(s.no, next, `${label} Nein › `);
      } else map.set(s.id, { step: s, next, label });
    });
  };
  walk(steps, null, "");
  return map;
}

/** Prüfung vor dem Aktivieren. Liefert Fehlertexte (deutsch); leer = in Ordnung. */
export function activationProblems(
  type: AutomationTrigger,
  def: AutomationDefinition,
  opts: { defaultNotifyRecipients: boolean; trigger?: TriggerConfig },
): string[] {
  const out: string[] = [];
  if (type === "crm.deal.status_changed" && !opts.trigger?.statuses?.length) out.push("Auslöser: Bitte mindestens einen Projektstatus wählen, bei dem die Automation startet.");
  if (type === "segment.entered" && !opts.trigger?.segmentId) out.push("Auslöser: Bitte die Zielgruppe wählen.");
  if (type === "contact.field_set" && !opts.trigger?.fieldId) out.push("Auslöser: Bitte das eigene Feld wählen.");
  const all = flattenSteps(def.steps);
  const flow = buildFlow(def.steps);
  if (!def.steps.length) out.push("Die Automation hat noch keine Schritte.");
  if (!all.some((s) => s.type === "email" || s.type === "notify" || s.type === "tag" || s.type === "set_field" || s.type === "crm_note" || s.type === "crm_task" || s.type === "whatsapp_template"))
    out.push("Mindestens ein Schritt muss etwas tun (E-Mail, WhatsApp, Benachrichtigung, Merkmal, Feld oder Photovate).");
  for (const s of all) {
    const n = `Schritt ${flow.get(s.id)?.label ?? "?"}`;
    if (s.type === "email") {
      if (!s.campaignId) out.push(`${n}: Die E-Mail ist noch nicht angelegt.`);
      if (s.mode === "lead_reply" && type !== "lead.received") out.push(`${n}: „Antwort auf Anfrage“ ist nur beim Auslöser „Neue Anfrage“ erlaubt.`);
    }
    if (s.type === "notify") {
      if (!s.subject.trim()) out.push(`${n}: Betreff der Benachrichtigung fehlt.`);
      if (!parseRecipientList(s.to).length && !opts.defaultNotifyRecipients) out.push(`${n}: Empfänger der Benachrichtigung fehlt.`);
    }
    if (s.type === "tag" && !s.tag) out.push(`${n}: Name des Merkmals fehlt.`);
    if (s.type === "set_field" && !s.fieldId) out.push(`${n}: Bitte ein eigenes Feld wählen.`);
    if (s.type === "set_field" && s.fieldId && s.value === "") out.push(`${n}: Bitte einen Wert eingeben (oder „leeren“ wählen).`);
    if (s.type === "crm_note" && !s.text.trim()) out.push(`${n}: Text der Photovate-Notiz fehlt.`);
    if (s.type === "crm_task" && !s.title) out.push(`${n}: Titel der Photovate-Aufgabe fehlt.`);
    if (s.type === "whatsapp_template" && !s.templateName) out.push(`${n}: Bitte eine WhatsApp-Vorlage wählen.`);
    if (s.type === "condition" && !s.rules.length) out.push(`${n}: Die Bedingung hat noch keine Regel (oder es fehlt eine Auswahl).`);
  }
  return out;
}

/**
 * Nach einer Wartezeit ggf. auf das nächste Zeitfenster Mo–Fr 9–17 Uhr (deutsche Zeit) verschieben.
 * Rechnet in Europe/Berlin (Sommer-/Winterzeit über Intl).
 */
export function nextBusinessTime(date: Date): Date {
  const parts = (d: Date) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" })
        .formatToParts(d)
        .map((x) => [x.type, x.value]),
    );
    return { wd: p.weekday as string, h: Number(p.hour), m: Number(p.minute) };
  };
  let d = new Date(date.getTime());
  for (let i = 0; i < 8 * 24; i++) {
    const { wd, h, m } = parts(d);
    const weekend = wd === "Sat" || wd === "Sun";
    if (!weekend && h >= 9 && h < 17) return d;
    // bis zur nächsten vollen Stunde vorrücken und ggf. auf 9:00 setzen
    d = new Date(d.getTime() + (60 - m) * 60_000 - (d.getUTCSeconds() * 1000 + d.getUTCMilliseconds()));
  }
  return d;
}
