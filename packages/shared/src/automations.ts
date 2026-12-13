/**
 * Automationen (Phase 5): ein Auslöser, darunter Schritte von oben nach unten.
 * Gemeinsame Typen und Prüfung für API und Admin.
 */

export const AUTOMATION_TRIGGERS = ["lead.received", "contact.subscribed"] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_TRIGGER_LABEL: Record<AutomationTrigger, string> = {
  "lead.received": "Neue Anfrage (Lead)",
  "contact.subscribed": "Newsletter-Anmeldung bestätigt",
};

export const LEAD_SOURCES = ["landingpage", "google_ads", "meta_ads"] as const;
export const LEAD_SOURCE_LABEL: Record<string, string> = { landingpage: "Website", google_ads: "Google Ads", meta_ads: "Meta (Facebook/Instagram)" };

export interface TriggerConfig {
  /** Nur bei lead.received: diese Quellen (leer = alle). */
  sources?: string[];
  /** Darf ein Kontakt die Automation mehrfach durchlaufen? Standard: nein. */
  allowReentry?: boolean;
}

export type WaitUnit = "minutes" | "hours" | "days";

export type AutomationStep =
  | { id: string; type: "wait"; amount: number; unit: WaitUnit; businessHours?: boolean }
  | { id: string; type: "email"; campaignId: string; mode: "marketing" | "lead_reply" }
  | { id: string; type: "notify"; to: string; subject: string; message: string }
  | { id: string; type: "tag"; action: "add" | "remove"; tag: string };

export type AutomationStepType = AutomationStep["type"];

export const STEP_LABEL: Record<AutomationStepType, string> = {
  wait: "Warten",
  email: "E-Mail senden",
  notify: "Team benachrichtigen",
  tag: "Merkmal setzen/entfernen",
};

export interface AutomationDefinition {
  steps: AutomationStep[];
}

export const MAX_STEPS = 30;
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
  return out;
}

/** Bereinigt die Schritte (unbekannte Felder/Typen fallen weg, Werte werden begrenzt). */
export function normalizeDefinition(raw: unknown): AutomationDefinition {
  const r = (raw && typeof raw === "object" ? raw : {}) as { steps?: unknown };
  const steps: AutomationStep[] = [];
  const ids = new Set<string>();
  for (const s of Array.isArray(r.steps) ? r.steps.slice(0, MAX_STEPS) : []) {
    if (!s || typeof s !== "object") continue;
    const o = s as Record<string, unknown>;
    let id = str(o.id, 24).replace(/[^\w-]/g, "");
    if (!id || ids.has(id)) id = Math.random().toString(36).slice(2, 10);
    ids.add(id);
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
        steps.push({ id, type: "email", campaignId: str(o.campaignId, 40), mode: o.mode === "lead_reply" ? "lead_reply" : "marketing" });
        break;
      case "notify":
        steps.push({ id, type: "notify", to: str(o.to, 400), subject: str(o.subject, 150), message: str(o.message, 2000) });
        break;
      case "tag":
        steps.push({ id, type: "tag", action: o.action === "remove" ? "remove" : "add", tag: str(o.tag, 60).replace(/\s+/g, " ").trim() });
        break;
    }
  }
  return { steps };
}

/** Prüfung vor dem Aktivieren. Liefert Fehlertexte (deutsch); leer = in Ordnung. */
export function activationProblems(type: AutomationTrigger, def: AutomationDefinition, opts: { defaultNotifyRecipients: boolean }): string[] {
  const out: string[] = [];
  if (!def.steps.length) out.push("Die Automation hat noch keine Schritte.");
  if (!def.steps.some((s) => s.type !== "wait")) out.push("Mindestens ein Schritt muss etwas tun (E-Mail, Benachrichtigung oder Merkmal).");
  def.steps.forEach((s, i) => {
    const n = `Schritt ${i + 1}`;
    if (s.type === "email") {
      if (!s.campaignId) out.push(`${n}: Die E-Mail ist noch nicht angelegt.`);
      if (s.mode === "lead_reply" && type !== "lead.received") out.push(`${n}: „Antwort auf Anfrage“ ist nur beim Auslöser „Neue Anfrage“ erlaubt.`);
    }
    if (s.type === "notify") {
      if (!s.subject.trim()) out.push(`${n}: Betreff der Benachrichtigung fehlt.`);
      if (!parseRecipientList(s.to).length && !opts.defaultNotifyRecipients) out.push(`${n}: Empfänger der Benachrichtigung fehlt.`);
    }
    if (s.type === "tag" && !s.tag) out.push(`${n}: Name des Merkmals fehlt.`);
  });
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
