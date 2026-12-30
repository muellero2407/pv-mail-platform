/**
 * Fertige Automationen zum Anklicken. Eine Vorlage legt einen ENTWURF an (Auslöser, Schritte, leere Mails mit Betreff);
 * nichts läuft, bevor das Team die Mails gestaltet und „Aktivieren“ klickt.
 * E-Mail-Schritte verweisen über `email` auf einen Eintrag in `emails` – die API legt dafür eigene Mails an.
 */
import type { AutomationStep, AutomationTrigger, TriggerConfig } from "./automations.js";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type TemplateStep =
  | DistributiveOmit<Exclude<AutomationStep, { type: "email" } | { type: "condition" }>, "id">
  | { type: "email"; email: string; mode: "marketing" | "lead_reply"; customers?: boolean };

export interface AutomationTemplate {
  id: string;
  icon: string;
  name: string;
  /** Ein Satz: wofür. */
  description: string;
  /** Kurzform des Ablaufs für die Karte. */
  flow: string;
  trigger: AutomationTrigger;
  triggerConfig: TriggerConfig;
  emails: { key: string; name: string; subject: string }[];
  steps: TemplateStep[];
  /** Was vor dem Aktivieren noch zu tun ist (zusätzlich zum Gestalten der Mails). */
  todo?: string;
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: "lead_reply",
    icon: "📨",
    name: "Neue Anfrage → Antwort + Vertrieb",
    description: "Jede neue Anfrage bekommt sofort eine Eingangsbestätigung, der Vertrieb wird informiert und nach zwei Werktagen erinnert.",
    flow: "Neue Anfrage → Antwort-Mail → Vertrieb benachrichtigen → 2 Tage warten → Photovate-Aufgabe „Nachfassen“",
    trigger: "lead.received",
    triggerConfig: {},
    emails: [{ key: "reply", name: "Eingangsbestätigung Anfrage", subject: "Danke für Ihre Anfrage" }],
    steps: [
      { type: "email", email: "reply", mode: "lead_reply" },
      { type: "notify", to: "", subject: "Neue Anfrage: {{name}}", message: "Bitte innerhalb eines Werktags melden." },
      { type: "wait", amount: 2, unit: "days", businessHours: true },
      {
        type: "crm_task",
        title: "Anfrage nachfassen: {{name}}",
        description: "Automatisch aus dem Marketing Cockpit: Anfrage vor 2 Werktagen – Kontakt aufgenommen?",
        dueDays: 0,
        priority: "medium",
        assignedTo: "",
        details: true,
      },
    ],
  },
  {
    id: "eeg_end",
    icon: "⏳",
    name: "EEG-Vergütung endet",
    description: "13 Monate vor Ende der EEG-Vergütung: Information zu Speicher und Eigenverbrauch, zwei Wochen später ein Anruf durch den Vertrieb.",
    flow: "13 Monate vor EEG-Ende → Info-Mail (auch Bestandskunden) → 14 Tage warten → Photovate-Aufgabe „Anrufen“",
    trigger: "date.reached",
    triggerConfig: { date: { source: "eeg_end", amount: 13, unit: "months", direction: "before", repeat: "once" } },
    emails: [{ key: "info", name: "EEG-Ende: Information", subject: "Ihre EEG-Vergütung endet bald – so nutzen Sie Ihren Solarstrom weiter" }],
    steps: [
      { type: "email", email: "info", mode: "marketing", customers: true },
      { type: "wait", amount: 14, unit: "days", businessHours: true },
      {
        type: "crm_task",
        title: "EEG-Ende: {{name}} anrufen",
        description: "EEG-Vergütung endet {{eeg_ende}}. Speicher/Eigenverbrauch besprechen.",
        dueDays: 2,
        priority: "medium",
        assignedTo: "",
        details: true,
      },
    ],
  },
  {
    id: "birthday",
    icon: "🎂",
    name: "Geburtstagsgruß",
    description: "Jedes Jahr am Geburtstag um 9 Uhr eine persönliche Mail.",
    flow: "Geburtstag (jährlich, 9 Uhr) → Glückwunsch-Mail",
    trigger: "date.reached",
    triggerConfig: { date: { source: "birth_date", amount: 0, unit: "days", direction: "after", repeat: "yearly" } },
    emails: [{ key: "greeting", name: "Geburtstagsgruß", subject: "Herzlichen Glückwunsch zum Geburtstag!" }],
    steps: [{ type: "email", email: "greeting", mode: "marketing", customers: true }],
  },
  {
    id: "nps_after_project",
    icon: "⭐",
    name: "Zufriedenheit nach Auftrag",
    description: "Eine Woche nach Projektabschluss nach der Zufriedenheit fragen; kritische Antworten landen als Aufgabe beim Vertrieb (eigene Vorlage unten).",
    flow: "Projektstatus „abgeschlossen“ → 7 Tage warten → Umfrage-Mail",
    trigger: "crm.deal.status_changed",
    triggerConfig: {},
    emails: [{ key: "survey", name: "Zufriedenheitsumfrage", subject: "Wie zufrieden sind Sie mit Ihrer neuen Anlage?" }],
    steps: [
      { type: "wait", amount: 7, unit: "days", businessHours: true },
      { type: "email", email: "survey", mode: "marketing", customers: true },
    ],
    todo: "Im Auslöser den Photovate-Status wählen (z. B. „Abgeschlossen“) und in die Mail den Baustein „Zufriedenheit“ ziehen.",
  },
  {
    id: "offer_followup",
    icon: "📞",
    name: "Angebot nachfassen",
    description: "Drei Werktage nach dem Angebot bekommt der Vertrieb eine Photovate-Aufgabe: nachfassen und dabei fragen, ob WhatsApp für Rückfragen, Fotos und Termine recht ist.",
    flow: "Projektstatus „Angebot verschickt“ → 3 Werktage warten → Photovate-Aufgabe „Angebot nachfassen“",
    trigger: "crm.deal.status_changed",
    triggerConfig: {},
    emails: [],
    steps: [
      { type: "wait", amount: 3, unit: "days", businessHours: true },
      {
        type: "crm_task",
        title: "Angebot nachfassen: {{name}}",
        description: "Fragen klären und um WhatsApp-Einwilligung bitten (Antwort im Cockpit unter Kontakte → Offene Angebote → Vermerken eintragen).",
        dueDays: 1,
        priority: "medium",
        assignedTo: "",
        details: true,
      },
    ],
    todo: "Im Auslöser den Photovate-Status „Angebot verschickt an Kunde“ wählen und ggf. die verantwortliche Person in der Aufgabe festlegen.",
  },
  {
    id: "nps_detractor",
    icon: "☹️",
    name: "Kritische Bewertung → Rückruf",
    description: "Wer in der Zufriedenheitsumfrage 0–6 gibt, wird vom Team angerufen.",
    flow: "Umfrage: kritisch (0–6) → Team benachrichtigen → Photovate-Aufgabe „Kunden anrufen“ (hoch)",
    trigger: "survey.answered",
    triggerConfig: { npsCategories: ["detractor"] },
    emails: [],
    steps: [
      { type: "notify", to: "", subject: "Kritische Bewertung von {{name}}", message: "Bitte zeitnah anrufen und nachfragen, was nicht gepasst hat." },
      {
        type: "crm_task",
        title: "Kritische Bewertung: {{name}} anrufen",
        description: "Zufriedenheitsumfrage mit 0–6 beantwortet.",
        dueDays: 1,
        priority: "high",
        assignedTo: "",
        details: true,
      },
    ],
  },
  {
    id: "hot_contact",
    icon: "🔥",
    name: "Heißer Kontakt → Vertrieb",
    description: "Sobald der Lead-Score „heiß“ erreicht, bekommt der Vertrieb eine Nachricht.",
    flow: "Lead-Score wird heiß → Vertrieb benachrichtigen",
    trigger: "contact.score_hot",
    triggerConfig: {},
    emails: [],
    steps: [{ type: "notify", to: "", subject: "Heißer Kontakt: {{name}}", message: "Viel Interesse in letzter Zeit – jetzt ist ein guter Moment für einen Anruf." }],
    todo: "Lead-Scoring muss eingeschaltet sein (Einstellungen → Lead-Scoring).",
  },
  {
    id: "interest_storage",
    icon: "🔋",
    name: "Interesse Stromspeicher",
    description: "Klick auf ein Stromspeicher-Thema im Newsletter: Folge-Mail mit Beispielen, danach Anruf.",
    flow: "Klick auf Interesse „Stromspeicher“ → Folge-Mail → 5 Tage warten → Photovate-Aufgabe",
    trigger: "contact.interest",
    triggerConfig: { interests: ["Stromspeicher"] },
    emails: [{ key: "followup", name: "Stromspeicher: Beispiele", subject: "So viel Solarstrom bleibt mit Speicher im Haus" }],
    steps: [
      { type: "email", email: "followup", mode: "marketing" },
      { type: "wait", amount: 5, unit: "days", businessHours: true },
      {
        type: "crm_task",
        title: "Interesse Stromspeicher: {{name}}",
        description: "Hat im Newsletter auf Stromspeicher geklickt und die Folge-Mail bekommen.",
        dueDays: 1,
        priority: "medium",
        assignedTo: "",
        details: true,
      },
    ],
  },
  {
    id: "welcome",
    icon: "✉️",
    name: "Willkommen im Newsletter",
    description: "Neue Abonnenten bekommen eine Begrüßung und eine Woche später die beliebtesten Themen.",
    flow: "Anmeldung bestätigt → Willkommens-Mail → 7 Tage warten → zweite Mail",
    trigger: "contact.subscribed",
    triggerConfig: {},
    emails: [
      { key: "welcome", name: "Willkommen", subject: "Willkommen – schön, dass Sie dabei sind" },
      { key: "second", name: "Willkommen 2: Themen", subject: "Was Sie bei uns erwartet" },
    ],
    steps: [
      { type: "email", email: "welcome", mode: "marketing" },
      { type: "wait", amount: 7, unit: "days", businessHours: true },
      { type: "email", email: "second", mode: "marketing" },
    ],
  },
];

export const findAutomationTemplate = (id: unknown) => AUTOMATION_TEMPLATES.find((t) => t.id === id) ?? null;
