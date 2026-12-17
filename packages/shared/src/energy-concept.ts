/**
 * Energiekonzept-Konfigurator (Landingpage /f/energiekonzept).
 *
 * Alles Inhaltliche (Fragen, Gewichte, Empfehlungen, Texte) steht hier. Die Konfiguration der Fragen ist
 * reine Datenstruktur und wird so an den Browser gegeben; Auswertung, Empfehlungen und der interne
 * Beratungstyp werden nur auf dem Server berechnet (der Typ verlässt den Server nie Richtung Kunde).
 *
 * Der Beratungstyp A/B/C/D ist ein eigenes Modell, angelehnt an vier Verhaltensantriebe – KEIN
 * validiertes Persönlichkeitsverfahren und ausdrücklich nicht die (lizenzierte) PI-Analyse.
 */

export const ENERGY_CONCEPT_VERSION = "ec-v1";
export const ENERGY_CONSENT_VERSION = "2026-12-17";
export const ENERGY_CONSENT_TEXT =
  "Ich möchte mein Energiekonzept erhalten bzw. beraten werden. Meine Kontaktdaten und Antworten dürfen dafür gespeichert und ausgewertet werden – auch, um meine Wünsche an Anlage und Beratung (z. B. wie ausführlich ich informiert werden möchte) zu erkennen und mich individuell zu beraten. Ich kann diese Einwilligung jederzeit widerrufen.";

export const UNKNOWN = "unknown";
export type ScreenKind = "scale" | "single" | "multi" | "techgrid";
export type ProfileDim = "autarky" | "security" | "economy" | "size" | "technology" | "sustainability" | "comfort" | "future";
export type EnergyOption = { id: string; label: string; sub?: string; icon?: string; exclusive?: boolean };
/** Folgefrage nur anzeigen, wenn eine andere Frage beantwortet (bzw. mindestens mit `min` bewertet) ist. */
export type ShowIf = { q: string; min?: number };
export type EnergyScreen = {
  id: string;
  /** Kurzname für Listen (Anfrage, Team-Mail, Photovate-Notiz). */
  short: string;
  section: "home" | "wishes" | "energy" | "advice";
  kind: ScreenKind;
  icon: string;
  title: string;
  help?: string;
  explain?: { term: string; text: string };
  scaleLabels?: string[];
  options?: EnergyOption[];
  items?: EnergyOption[];
  profile?: ProfileDim;
  showIf?: ShowIf;
  optional?: boolean;
  allowSkip?: boolean;
};

export const SCALE_LABELS = ["Nicht wichtig", "Weniger wichtig", "Teilweise wichtig", "Wichtig", "Sehr wichtig"];
export const TECH_STATES = { present: "vorhanden", planned: "geplant", none: "nicht relevant" } as const;
export type TechState = keyof typeof TECH_STATES;

export const ENERGY_SECTIONS = [
  { id: "home", label: "Ihr Zuhause" },
  { id: "wishes", label: "Ihre Wünsche" },
  { id: "energy", label: "Ihr Energiebedarf" },
  { id: "advice", label: "Ihre Beratung" },
] as const;

export const ENERGY_SCREENS: EnergyScreen[] = [
  // --- Ihr Zuhause
  { id: "building_type", short: "Gebäude", section: "home", kind: "single", icon: "house", title: "In welchem Gebäude soll Ihr Energiesystem entstehen?",
    options: [
      { id: "single_family", label: "Einfamilienhaus", icon: "house" },
      { id: "two_family", label: "Zweifamilienhaus", icon: "home2" },
      { id: "multi_family", label: "Mehrfamilienhaus", icon: "people" },
      { id: "other_residential", label: "Sonstiges Wohngebäude", icon: "roof" },
    ] },
  { id: "current_situation", short: "Situation", section: "home", kind: "single", icon: "sun", title: "Wo stehen Sie gerade?",
    options: [
      { id: "first_pv", label: "Ich plane meine erste Photovoltaikanlage.", icon: "sun" },
      { id: "extend_pv", label: "Ich möchte meine bestehende Anlage erweitern.", icon: "expand" },
      { id: "add_storage", label: "Ich möchte einen Batteriespeicher nachrüsten.", icon: "battery" },
      { id: "eeg_ending", label: "Meine bestehende Anlage läuft aus der EEG-Förderung.", sub: "Nach 20 Jahren endet die feste Einspeisevergütung.", icon: "clock" },
      { id: "optimize", label: "Ich möchte mein bestehendes Energiesystem optimieren.", icon: "auto" },
    ] },

  // --- Ihre Wünsche
  { id: "q_autarky", short: "Unabhängigkeit", section: "wishes", kind: "scale", icon: "plug", profile: "autarky",
    title: "Wie wichtig ist Ihnen, möglichst unabhängig von Ihrem Stromversorger zu werden?",
    help: "Möglichst viel selbst erzeugten Strom nutzen und weniger Energie aus dem öffentlichen Stromnetz beziehen." },
  { id: "q_backup", short: "Stromausfall", section: "wishes", kind: "scale", icon: "shield", profile: "security",
    title: "Wie wichtig ist Ihnen, dass Ihr Zuhause auch bei einem Stromausfall weiterhin mit Strom versorgt wird?",
    help: "Ein geeignetes Ersatzstromsystem kann bei einem Stromausfall ausgewählte Verbraucher oder größere Teile des Hauses versorgen.",
    explain: { term: "Notstrom oder Ersatzstrom?", text: "Notstrom versorgt meist einzelne Steckdosen, Ersatzstrom kann ganze Stromkreise des Hauses weiter betreiben. Was bei Ihnen technisch sinnvoll ist, klären wir in der Beratung." } },
  { id: "backup_scope", short: "Bei Stromausfall versorgen", section: "wishes", kind: "single", icon: "shield", showIf: { q: "q_backup", min: 4 },
    title: "Welche Bereiche sollen bei einem Stromausfall weiterhin funktionieren?",
    options: [
      { id: "essentials", label: "Beleuchtung, Kühlschrank und Internet" },
      { id: "important_appliances", label: "Wichtige Haushaltsgeräte" },
      { id: "whole_house", label: "Möglichst das gesamte Haus" },
      { id: "incl_heatpump", label: "Zusätzlich die Wärmepumpe" },
      { id: "advise_me", label: "Ich möchte hierzu beraten werden" },
    ] },
  { id: "q_roof", short: "Dachfläche ausnutzen", section: "wishes", kind: "scale", icon: "roof", profile: "size",
    title: "Wie wichtig ist Ihnen, das Potenzial Ihrer Dachflächen möglichst vollständig auszuschöpfen?" },
  { id: "sizing_strategy", short: "Größe der Anlage", section: "wishes", kind: "single", icon: "roof", showIf: { q: "q_roof" },
    title: "Welche Strategie bevorzugen Sie bei der Größe Ihrer Anlage?",
    options: [
      { id: "current_demand", label: "Auf meinen heutigen Stromverbrauch abgestimmt" },
      { id: "future_demand", label: "Auf meinen zukünftigen Energiebedarf ausgelegt", sub: "z. B. mit E-Auto oder Wärmepumpe" },
      { id: "max_roof", label: "Möglichst große und wirtschaftliche Nutzung meiner Dachflächen" },
      { id: "compare", label: "Ich möchte die verschiedenen Möglichkeiten vergleichen" },
    ] },
  { id: "q_economy", short: "Wirtschaftlichkeit", section: "wishes", kind: "scale", icon: "euro", profile: "economy",
    title: "Wie wichtig ist Ihnen, dass sich Ihre Investition möglichst schnell wirtschaftlich rechnet?",
    help: "Dabei zählen Anschaffungskosten, eingesparte Stromkosten, Einspeisevergütung und die langfristige Wirtschaftlichkeit." },
  { id: "q_storage", short: "Solarstrom abends/nachts", section: "wishes", kind: "scale", icon: "battery", profile: "autarky",
    title: "Wie wichtig ist Ihnen, Ihren Solarstrom auch abends und nachts zu nutzen?",
    explain: { term: "Was macht ein Batteriespeicher?", text: "Tagsüber erzeugt die Anlage oft mehr Strom, als Sie gerade brauchen. Der Speicher hebt diesen Strom für den Abend und die Nacht auf." } },
  { id: "storage_functions", short: "Aufgaben des Speichers", section: "wishes", kind: "multi", icon: "battery", showIf: { q: "q_storage", min: 3 },
    title: "Welche Aufgaben soll Ihr Batteriespeicher erfüllen?", help: "Mehrere Antworten möglich.",
    options: [
      { id: "night_use", label: "Solarstrom für die Nacht speichern" },
      { id: "more_autarky", label: "Unabhängigkeit vom Stromversorger erhöhen" },
      { id: "backup_reserve", label: "Notstromreserve bereitstellen" },
      { id: "cheap_prices", label: "Günstige Strompreise automatisch nutzen" },
      { id: "combine_all", label: "Möglichst viele Funktionen kombinieren" },
    ] },
  { id: "q_innovation", short: "Moderne Technik", section: "wishes", kind: "scale", icon: "spark", profile: "technology",
    title: "Wie wichtig sind Ihnen moderne und innovative Technologien in Ihrem Zuhause?" },
  { id: "manufacturers", short: "Hersteller-Interesse", section: "wishes", kind: "multi", icon: "spark", optional: true, showIf: { q: "q_innovation", min: 3 },
    title: "Gibt es Hersteller oder Technologien, die Sie besonders interessieren?",
    help: "Freiwillig – das ist nur ein Hinweis für das Gespräch, keine Vorfestlegung.",
    options: [
      { id: "tesla_powerwall", label: "Tesla Powerwall" },
      { id: "sma", label: "SMA" },
      { id: "byd", label: "BYD" },
      { id: "loxone", label: "Loxone Smart Home" },
      { id: "ems", label: "Intelligente Energiemanagementsysteme" },
      { id: "other", label: "Andere Hersteller" },
      { id: "no_preference", label: "Ich habe keine bestimmte Markenpräferenz", exclusive: true },
    ] },
  { id: "q_ems", short: "Energiemanagement", section: "wishes", kind: "scale", icon: "brain", profile: "technology",
    title: "Wie wichtig ist Ihnen, dass Anlage, Speicher und weitere Verbraucher intelligent zusammenarbeiten?",
    help: "Automatische Abstimmung von Stromerzeugung, Speicherung, Wärmepumpe und Elektrofahrzeug." },
  { id: "q_dynamic", short: "Dynamische Stromtarife", section: "wishes", kind: "scale", icon: "clock", profile: "economy",
    title: "Wie interessant finden Sie es, günstige Strompreise automatisch zu nutzen?",
    help: "Bei geeigneten Tarifen und technischen Voraussetzungen kann ein intelligentes System Verbrauch und Speicherladung zeitlich optimieren.",
    explain: { term: "Was ist ein dynamischer Stromtarif?", text: "Der Strompreis ändert sich stündlich je nach Angebot an der Strombörse. Voraussetzung ist ein intelligenter Stromzähler (Smart Meter)." },
    scaleLabels: ["Nicht interessant", "Weniger interessant", "Teilweise interessant", "Interessant", "Sehr interessant"] },
  { id: "q_monitoring", short: "Überblick/Monitoring", section: "wishes", kind: "scale", icon: "chart", profile: "comfort",
    title: "Wie wichtig ist Ihnen, jederzeit zu sehen, wie viel Strom Sie erzeugen, verbrauchen, speichern und einsparen?" },
  { id: "q_sustainability", short: "Energiewende", section: "wishes", kind: "scale", icon: "leaf", profile: "sustainability",
    title: "Wie wichtig ist Ihnen, mit Ihrem Energiesystem aktiv zur Energiewende beizutragen?" },
  { id: "q_quality", short: "Qualität & Service", section: "wishes", kind: "scale", icon: "medal", profile: "security",
    title: "Wie wichtig sind Ihnen hochwertige Komponenten, lange Garantien und ein Ansprechpartner aus der Region?" },
  { id: "q_future", short: "Erweiterbarkeit", section: "wishes", kind: "scale", icon: "expand", profile: "future",
    title: "Wie wichtig ist Ihnen, dass Ihre Anlage später erweitert werden kann?",
    help: "Zum Beispiel um weitere Speicher, ein Elektrofahrzeug, eine Wärmepumpe oder weitere Verbraucher." },
  { id: "q_comfort", short: "Automatischer Betrieb", section: "wishes", kind: "scale", icon: "auto", profile: "comfort",
    title: "Wie wichtig ist Ihnen, dass Ihr Energiesystem weitgehend automatisch läuft?",
    help: "Möglichst wenig Aufmerksamkeit im Alltag – das System regelt sich selbst." },
  { id: "investment_strategy", short: "Investitionsstrategie", section: "wishes", kind: "single", icon: "target",
    title: "Welche Aussage beschreibt Ihre Investitionsstrategie am besten?",
    options: [
      { id: "low_cost", label: "Möglichst geringe Anschaffungskosten" },
      { id: "value", label: "Bestmögliches Preis-Leistungs-Verhältnis" },
      { id: "long_term_return", label: "Maximale langfristige Wirtschaftlichkeit" },
      { id: "quality_security", label: "Hohe Qualität und langfristige Sicherheit" },
      { id: "max_features", label: "Möglichst großer technischer Funktionsumfang" },
    ] },

  // --- Ihr Energiebedarf
  { id: "annual_consumption", short: "Stromverbrauch", section: "energy", kind: "single", icon: "plug", title: "Wie hoch ist Ihr Stromverbrauch pro Jahr ungefähr?",
    help: "Steht auf Ihrer letzten Stromabrechnung.",
    options: [
      { id: "lt3000", label: "Unter 3.000 kWh" },
      { id: "3000_5000", label: "3.000 bis 5.000 kWh" },
      { id: "5000_10000", label: "Über 5.000 bis 10.000 kWh" },
      { id: "gt10000", label: "Über 10.000 kWh" },
      { id: "unknown", label: "Nicht bekannt" },
    ] },
  { id: "technologies", short: "Vorhanden/geplant", section: "energy", kind: "techgrid", icon: "car", title: "Was ist bei Ihnen schon vorhanden – und was planen Sie?",
    help: "Wichtig, damit Ihre Anlage auch für die Zukunft passt.",
    items: [
      { id: "ev", label: "Elektrofahrzeug", icon: "car" },
      { id: "wallbox", label: "Wallbox", icon: "plug" },
      { id: "heat_pump", label: "Wärmepumpe", icon: "heat" },
      { id: "air_conditioning", label: "Klimaanlage", icon: "snow" },
      { id: "battery", label: "Batteriespeicher", icon: "battery" },
      { id: "smart_home", label: "Smart Home", icon: "brain" },
      { id: "electric_hot_water", label: "Elektrische Warmwasserbereitung", icon: "water" },
    ] },
  { id: "timeframe", short: "Zeitraum", section: "energy", kind: "single", icon: "cal", title: "Wann möchten Sie Ihr Vorhaben umsetzen?",
    options: [
      { id: "asap", label: "Möglichst kurzfristig" },
      { id: "6m", label: "Innerhalb der nächsten sechs Monate" },
      { id: "12m", label: "Innerhalb der nächsten zwölf Monate" },
      { id: "inform", label: "Ich möchte mich zunächst informieren" },
    ] },

  // --- Ihre Beratung (Reihenfolge der Antworten = A, B, C, D)
  { id: "pref_focus", short: "Wichtig in der Beratung", section: "advice", kind: "single", icon: "people", allowSkip: true,
    title: "Was ist Ihnen bei einer persönlichen Beratung besonders wichtig?",
    options: [
      { id: "clear_recommendation", label: "Eine klare Empfehlung mit konkretem Nutzen" },
      { id: "personal_trust", label: "Ein persönlicher Austausch und eine vertrauensvolle Zusammenarbeit" },
      { id: "understandable_security", label: "Eine verständliche Erklärung und langfristige Sicherheit" },
      { id: "technical_facts", label: "Detaillierte technische Informationen und nachvollziehbare Fakten" },
    ] },
  { id: "pref_decision", short: "Hilft bei der Entscheidung", section: "advice", kind: "single", icon: "target", allowSkip: true,
    title: "Was hilft Ihnen am meisten bei einer Investitionsentscheidung?",
    options: [
      { id: "benefits_savings", label: "Konkrete Vorteile und Einsparpotenziale" },
      { id: "references", label: "Erfahrungen und Empfehlungen anderer Kunden" },
      { id: "guarantees_partner", label: "Garantien, Service und ein verlässlicher Partner" },
      { id: "calculations", label: "Berechnungen, technische Nachweise und Vergleichsmöglichkeiten" },
    ] },
  { id: "pref_report", short: "Gewünschte Darstellung", section: "advice", kind: "single", icon: "doc", allowSkip: true,
    title: "Wie möchten Sie Ihre Anlagenempfehlung erhalten?",
    options: [
      { id: "compact", label: "Kompakt und auf das Wesentliche reduziert" },
      { id: "personal_meeting", label: "Persönlich vorgestellt und gemeinsam besprochen" },
      { id: "step_by_step", label: "Verständlich und Schritt für Schritt erklärt" },
      { id: "detailed_docs", label: "Ausführlich mit technischen Daten und Berechnungen" },
    ] },
];

const SCREEN_BY_ID = new Map(ENERGY_SCREENS.map((s) => [s.id, s]));

export const ENERGY_PROFILE: { id: ProfileDim; label: string; icon: string }[] = [
  { id: "autarky", label: "Unabhängigkeit", icon: "plug" },
  { id: "security", label: "Versorgungssicherheit", icon: "shield" },
  { id: "economy", label: "Wirtschaftlichkeit", icon: "euro" },
  { id: "size", label: "Anlagengröße", icon: "roof" },
  { id: "technology", label: "Technologie", icon: "spark" },
  { id: "sustainability", label: "Nachhaltigkeit", icon: "leaf" },
  { id: "comfort", label: "Bedienkomfort", icon: "auto" },
  { id: "future", label: "Zukunftssicherheit", icon: "expand" },
];
const PROFILE_EXTRA: Record<string, Record<string, Partial<Record<ProfileDim, number>>>> = {
  sizing_strategy: { future_demand: { size: 4, future: 5 }, max_roof: { size: 5 }, current_demand: { size: 2 } },
  investment_strategy: { low_cost: { economy: 4 }, value: { economy: 4 }, long_term_return: { economy: 5 }, quality_security: { security: 5 }, max_features: { technology: 5 } },
};

/** Antworten: Skala 1–5 | "unknown", Auswahl = Options-ID | "unknown", Mehrfach = IDs, Technik = { item: Zustand }. */
export type EnergyAnswers = Record<string, number | string | string[] | Record<string, TechState>>;

function shown(s: EnergyScreen, a: EnergyAnswers): boolean {
  if (!s.showIf) return true;
  const v = a[s.showIf.q];
  if (v === undefined) return false;
  if (s.showIf.min === undefined) return true;
  return typeof v === "number" && v >= s.showIf.min;
}

/** Aktuell zu stellende Fragen (Folgefragen je nach Antworten). */
export function visibleEnergyScreens(a: EnergyAnswers): EnergyScreen[] {
  return ENERGY_SCREENS.filter((s) => shown(s, a));
}

/** Prüft Antworten gegen die Konfiguration; Unbekanntes und Antworten auf nicht gestellte Folgefragen fallen weg. */
export function normalizeEnergyAnswers(input: unknown): EnergyAnswers {
  const src = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: EnergyAnswers = {};
  for (const s of ENERGY_SCREENS) {
    const v = src[s.id];
    if (v === undefined || v === null) continue;
    if (s.kind === "scale") {
      if (v === UNKNOWN) out[s.id] = UNKNOWN;
      else if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5) out[s.id] = v;
    } else if (s.kind === "single") {
      if (typeof v === "string" && (s.options!.some((o) => o.id === v) || (v === UNKNOWN && s.allowSkip))) out[s.id] = v;
    } else if (s.kind === "multi") {
      if (!Array.isArray(v)) continue;
      let ids = [...new Set(v.filter((x): x is string => typeof x === "string" && s.options!.some((o) => o.id === x)))];
      const excl = ids.find((x) => s.options!.find((o) => o.id === x)?.exclusive);
      if (excl) ids = [excl];
      out[s.id] = ids;
    } else if (s.kind === "techgrid") {
      if (typeof v !== "object" || Array.isArray(v)) continue;
      const t: Record<string, TechState> = {};
      for (const it of s.items!) {
        const st = (v as Record<string, unknown>)[it.id];
        if (st === "present" || st === "planned" || st === "none") t[it.id] = st;
      }
      out[s.id] = t;
    }
  }
  // Folgefragen, deren Bedingung nicht (mehr) erfüllt ist, verwerfen – wiederholt, falls Bedingungen verkettet sind.
  for (let i = 0; i < 3; i++) for (const s of ENERGY_SCREENS) if (out[s.id] !== undefined && !shown(s, out)) delete out[s.id];
  return out;
}

const tech = (a: EnergyAnswers): Record<string, TechState> => (a.technologies && typeof a.technologies === "object" && !Array.isArray(a.technologies) ? (a.technologies as Record<string, TechState>) : {});
const num = (a: EnergyAnswers, id: string): number | null => (typeof a[id] === "number" ? (a[id] as number) : null);
const list = (a: EnergyAnswers, id: string): string[] => (Array.isArray(a[id]) ? (a[id] as string[]) : []);
const has = (a: EnergyAnswers, t: string) => ["present", "planned"].includes(tech(a)[t] ?? "");
const planned = (a: EnergyAnswers, t: string) => tech(a)[t] === "planned";
const gte = (a: EnergyAnswers, id: string, min: number) => (num(a, id) ?? 0) >= min;
const eq = (a: EnergyAnswers, id: string, v: number) => num(a, id) === v;

/** Energieprofil 0–100 je Dimension; null = keine Angabe. */
export function computeEnergyProfile(a: EnergyAnswers): Record<ProfileDim, number | null> {
  const acc = Object.fromEntries(ENERGY_PROFILE.map((p) => [p.id, [] as number[]])) as Record<ProfileDim, number[]>;
  for (const s of ENERGY_SCREENS) {
    const v = num(a, s.id);
    if (s.kind === "scale" && s.profile && v) acc[s.profile].push(v);
  }
  for (const [q, map] of Object.entries(PROFILE_EXTRA)) {
    const extra = typeof a[q] === "string" ? map[a[q] as string] : undefined;
    if (extra) for (const [dim, v] of Object.entries(extra)) acc[dim as ProfileDim].push(v as number);
  }
  const t = tech(a);
  if (a.technologies) acc.technology.push(Math.min(5, 1 + Object.values(t).filter((x) => x === "present" || x === "planned").length));
  const plans = Object.values(t).filter((x) => x === "planned").length;
  if (plans) acc.future.push(Math.min(5, 3 + plans));
  const out = {} as Record<ProfileDim, number | null>;
  for (const [k, l] of Object.entries(acc)) out[k as ProfileDim] = l.length ? Math.round(((l.reduce((s, v) => s + v, 0) / l.length - 1) / 4) * 100) : null;
  return out;
}

export type EnergyRecommendation = { id: string; title: string; icon: string; tier: 1 | 2 | 3; reason: string };
type Rule = { id: string; title: string; icon: string; rule: (a: EnergyAnswers) => { tier: 1 | 2 | 3; reason: string } | null };

/** Höchstens so viele „Besonders wichtig“, sonst verliert die Gruppe ihre Aussage; der Rest wird Ergänzung. */
export const MAX_TIER1 = 5;

const RECOMMENDATIONS: Rule[] = [
  { id: "large_pv", title: "Großzügig dimensionierte Photovoltaikanlage", icon: "roof",
    rule: (a) => {
      const future = has(a, "ev") || has(a, "heat_pump");
      if (gte(a, "q_roof", 4) || a.sizing_strategy === "max_roof") return { tier: 1, reason: "Sie möchten Ihre Dachflächen möglichst vollständig nutzen." };
      if (a.sizing_strategy === "future_demand" || future) return { tier: 1, reason: future ? "Mit Elektroauto oder Wärmepumpe steigt Ihr Strombedarf – die Anlage sollte darauf ausgelegt sein." : "Sie möchten Ihre Anlage auf den zukünftigen Bedarf auslegen." };
      if (eq(a, "q_roof", 3)) return { tier: 2, reason: "Die Dachfläche gut zu nutzen ist Ihnen teilweise wichtig – wir vergleichen gerne Varianten." };
      return null;
    } },
  { id: "battery", title: "Batteriespeichersystem", icon: "battery",
    rule: (a) => {
      if (tech(a).battery === "present") return a.current_situation === "add_storage" ? null : { tier: 3, reason: "Sie haben bereits einen Speicher – wir prüfen, ob er zur neuen Anlage passt." };
      if (gte(a, "q_storage", 4) || gte(a, "q_autarky", 4) || a.current_situation === "add_storage")
        return { tier: 1, reason: gte(a, "q_storage", 4) ? "Sie möchten Ihren Solarstrom auch abends und nachts nutzen." : a.current_situation === "add_storage" ? "Sie möchten einen Speicher nachrüsten." : "Unabhängigkeit vom Stromversorger ist Ihnen wichtig – dafür ist ein Speicher zentral." };
      if (eq(a, "q_storage", 3) || eq(a, "q_autarky", 3)) return { tier: 2, reason: "Ein Speicher erhöht den Anteil Ihres selbst genutzten Solarstroms." };
      return { tier: 3, reason: "Lässt sich bei Bedarf auch später nachrüsten." };
    } },
  { id: "backup_power", title: "Ersatzstromversorgung", icon: "shield",
    rule: (a) => {
      const scope = ({ essentials: "Beleuchtung, Kühlschrank und Internet", important_appliances: "wichtige Haushaltsgeräte", whole_house: "möglichst das gesamte Haus", incl_heatpump: "das Haus einschließlich Wärmepumpe" } as Record<string, string>)[a.backup_scope as string];
      if (gte(a, "q_backup", 4)) return { tier: 1, reason: `Ihr Zuhause soll bei einem Stromausfall weiter versorgt werden${scope ? ` – gewünscht: ${scope}` : ""}.` };
      if (eq(a, "q_backup", 3) || list(a, "storage_functions").includes("backup_reserve")) return { tier: 2, reason: "Eine Notstromreserve gibt zusätzliche Sicherheit bei Netzausfällen." };
      return null;
    } },
  { id: "ems", title: "Intelligentes Energiemanagement", icon: "brain",
    rule: (a) => {
      const devices = ["ev", "heat_pump", "air_conditioning", "electric_hot_water"].filter((t) => has(a, t)).length;
      if (gte(a, "q_ems", 4)) return { tier: 1, reason: "Anlage, Speicher und Verbraucher sollen bei Ihnen intelligent zusammenarbeiten." };
      if (devices >= 2) return { tier: 1, reason: "Mehrere große Verbraucher (z. B. E-Auto, Wärmepumpe) lassen sich so optimal mit Solarstrom versorgen." };
      if (eq(a, "q_ems", 3) || gte(a, "q_comfort", 4) || devices === 1) return { tier: 2, reason: gte(a, "q_comfort", 4) ? "Ihr System soll weitgehend automatisch laufen." : "Steuert Ihre Verbraucher passend zur Solarstromerzeugung." };
      return null;
    } },
  { id: "dynamic_tariff", title: "Dynamische Strompreisoptimierung", icon: "clock",
    rule: (a) => {
      if (gte(a, "q_dynamic", 4) || list(a, "storage_functions").includes("cheap_prices")) return { tier: 1, reason: "Sie möchten günstige Strompreise automatisch nutzen. Voraussetzungen (Tarif, Smart Meter) prüfen wir gemeinsam." };
      if (eq(a, "q_dynamic", 3)) return { tier: 2, reason: "Kann sich lohnen, wenn Tarif und Zähler passen – wir prüfen das für Sie." };
      return null;
    } },
  { id: "pv_surplus_charging", title: "PV-Überschussladen für Ihr Elektroauto", icon: "car",
    rule: (a) => (has(a, "ev") || has(a, "wallbox") ? { tier: 1, reason: planned(a, "ev") ? "Sie planen ein Elektroauto – es kann direkt mit Ihrem Solarstrom geladen werden." : "Ihr Elektroauto kann bevorzugt mit eigenem Solarstrom laden." } : null) },
  { id: "heat_pump_integration", title: "Wärmepumpenintegration", icon: "heat",
    rule: (a) => {
      if (has(a, "heat_pump")) return { tier: 1, reason: planned(a, "heat_pump") ? "Sie planen eine Wärmepumpe – Anlage und Wärmepumpe sollten von Anfang an zusammen geplant werden." : "Ihre Wärmepumpe kann einen Teil ihres Stroms direkt vom Dach beziehen." };
      if (gte(a, "q_future", 4)) return { tier: 3, reason: "Für eine spätere Wärmepumpe kann die Anlage schon vorbereitet werden." };
      return null;
    } },
  { id: "monitoring", title: "Detailliertes Energiemonitoring", icon: "chart",
    rule: (a) => {
      if (gte(a, "q_monitoring", 4)) return { tier: 1, reason: "Sie möchten jederzeit sehen, wie viel Strom Sie erzeugen, verbrauchen, speichern und einsparen." };
      if (eq(a, "q_monitoring", 3)) return { tier: 2, reason: "Eine übersichtliche App zeigt Ihnen die wichtigsten Werte auf einen Blick." };
      return { tier: 3, reason: "Grundlegende Übersicht ist bei den meisten Systemen enthalten." };
    } },
  { id: "expandable_system", title: "Erweiterbares Gesamtsystem", icon: "expand",
    rule: (a) => {
      const plans = ["ev", "heat_pump", "battery", "wallbox", "air_conditioning"].some((t) => planned(a, t));
      if (gte(a, "q_future", 4) || plans) return { tier: 1, reason: plans ? "Sie planen weitere Verbraucher – die Anlage sollte dafür ausgelegt sein." : "Ihre Anlage soll später erweitert werden können." };
      if (eq(a, "q_future", 3)) return { tier: 2, reason: "Platz für spätere Erweiterungen hält Ihnen alle Möglichkeiten offen." };
      return null;
    } },
  { id: "premium_components", title: "Hochwertige Komponenten mit Service aus der Region", icon: "medal",
    rule: (a) => (gte(a, "q_quality", 4) || a.investment_strategy === "quality_security" ? { tier: 1, reason: "Qualität, lange Garantien und ein verlässlicher Ansprechpartner vor Ort sind Ihnen wichtig." } : null) },
  { id: "eeg_followup", title: "Weiterbetrieb nach dem Ende der EEG-Förderung", icon: "clock",
    rule: (a) => (a.current_situation === "eeg_ending" ? { tier: 1, reason: "Ihre Anlage läuft aus der Förderung – mit Eigenverbrauch, Speicher oder Modernisierung kann sie weiter für Sie arbeiten." } : null) },
  { id: "smart_home", title: "Einbindung ins Smart Home", icon: "brain",
    rule: (a) => {
      if (has(a, "smart_home") || list(a, "manufacturers").includes("loxone")) return { tier: 2, reason: "Ihr Energiesystem kann mit Ihrem Smart Home zusammenspielen." };
      if (gte(a, "q_innovation", 4)) return { tier: 3, reason: "Für technikbegeisterte Haushalte eine interessante Ergänzung." };
      return null;
    } },
];

export function computeEnergyRecommendations(a: EnergyAnswers): EnergyRecommendation[] {
  const out: EnergyRecommendation[] = [];
  for (const r of RECOMMENDATIONS) {
    const res = r.rule(a);
    if (res) out.push({ id: r.id, title: r.title, icon: r.icon, ...res });
  }
  // Eine eben ausgelaufene EEG-Anlage geht vor; sonst bleibt die Reihenfolge der Regeln.
  out.sort((x, y) => (x.id === "eeg_followup" ? -1 : y.id === "eeg_followup" ? 1 : 0));
  let t1 = 0;
  for (const r of out) if (r.tier === 1 && ++t1 > MAX_TIER1) r.tier = 2;
  return out;
}

const SUMMARY_PHRASES: Record<ProfileDim, string> = {
  autarky: "Unabhängigkeit von Ihrem Stromversorger",
  security: "Versorgungssicherheit und Verlässlichkeit",
  economy: "Wirtschaftlichkeit",
  size: "die bestmögliche Nutzung Ihrer Dachflächen",
  technology: "moderne, intelligente Technik",
  sustainability: "Ihr Beitrag zur Energiewende",
  comfort: "Komfort und ein System, das sich selbst regelt",
  future: "Zukunftssicherheit und Erweiterbarkeit",
};

/** Persönliche Zusammenfassung (ca. 100–150 Wörter), ohne Spar- oder Größenversprechen. */
export function buildEnergySummary(a: EnergyAnswers, profile: Record<ProfileDim, number | null>, recos: EnergyRecommendation[]): string {
  const ranked = ENERGY_PROFILE.map((p) => ({ id: p.id, v: profile[p.id] })).filter((p): p is { id: ProfileDim; v: number } => p.v !== null).sort((x, y) => y.v - x.v);
  const top = ranked.slice(0, 2).map((p) => SUMMARY_PHRASES[p.id]);
  const t1 = recos.filter((r) => r.tier === 1).map((r) => r.title.replace(/ für Ihr Elektroauto| mit Service aus der Region/, ""));
  const t2 = recos.filter((r) => r.tier === 2).map((r) => r.title);
  const join = (l: string[]) => (l.length <= 1 ? l[0] ?? "" : `${l.slice(0, -1).join(", ")} und ${l[l.length - 1]}`);
  const parts: string[] = [];
  parts.push(top.length ? `Bei Ihrem persönlichen Energiekonzept stehen ${join(top)} im Vordergrund.` : "Ihr Energiekonzept ist noch offen – genau dafür ist ein persönliches Gespräch da.");
  const sit = ({ first_pv: "Für Ihre erste Photovoltaikanlage", extend_pv: "Bei der Erweiterung Ihrer bestehenden Anlage", add_storage: "Bei der Nachrüstung Ihres Speichers", eeg_ending: "Für die Zeit nach dem Ende der EEG-Förderung", optimize: "Bei der Optimierung Ihres Energiesystems" } as Record<string, string>)[a.current_situation as string];
  if (t1.length) parts.push(`${sit ?? "Bei der Planung"} empfehlen wir Ihnen deshalb, besonders auf folgende Punkte zu achten: ${join(t1.slice(0, 4))}.`);
  if (t2.length) parts.push(`Sinnvoll ergänzen lässt sich das durch ${join(t2.slice(0, 2))}.`);
  if (has(a, "ev") || has(a, "heat_pump")) parts.push("Weil Elektroauto oder Wärmepumpe Ihren Strombedarf verändern, sollten Anlage und Verbraucher von Anfang an gemeinsam geplant werden.");
  else if (gte(a, "q_future", 4)) parts.push("Da Ihnen Erweiterbarkeit wichtig ist, planen wir Reserven für spätere Ergänzungen ein.");
  parts.push("Wie groß Ihre Anlage und Ihr Speicher genau sein sollten und was Sie damit einsparen, hängt von Dach, Verbrauch und Gebäude ab – das berechnen wir gerne gemeinsam mit Ihnen auf Basis Ihrer tatsächlichen Daten.");
  return parts.join(" ");
}

/** Kundenseitiges Ergebnis (ohne Beratungstyp). */
export type EnergyResult = { profile: Record<ProfileDim, number | null>; recommendations: EnergyRecommendation[]; summary: string };
export function evaluateEnergyConcept(a: EnergyAnswers): EnergyResult {
  const profile = computeEnergyProfile(a);
  const recommendations = computeEnergyRecommendations(a);
  return { profile, recommendations, summary: buildEnergySummary(a, profile, recommendations) };
}

/* ---------------------------------------------------------------------
   INTERNER BERATUNGSTYP A/B/C/D (nur Server und Cockpit)
   - Motive (40 %): Skalenfragen → Beitrag Gewicht × (Antwort − 1) / 4; Auswahlfragen → feste Anteile.
   - Beratungsfragen (60 %): Antwort 1–4 = A–D.
   - Nicht gewertet: „Weiß ich noch nicht“, Hersteller, Technikbestand, Gebäude, Verbrauch, Zeitraum.
   --------------------------------------------------------------------- */
export const ENERGY_FACTORS = ["A", "B", "C", "D"] as const;
export type EnergyFactor = (typeof ENERGY_FACTORS)[number];
export const ENERGY_TYPES: Record<EnergyFactor, { name: string; drive: string; approach: string }> = {
  A: { name: "Der Macher", drive: "Ergebnis, Kontrolle, Unabhängigkeit",
    approach: "Kurz und klar beraten: Empfehlung zuerst, Nutzen in Zahlen, schneller Weg zum Angebot. Entscheidung nicht künstlich verzögern." },
  B: { name: "Der Netzwerker", drive: "Austausch, Begeisterung, Empfehlungen",
    approach: "Persönlich und begeisternd: Referenzanlagen und Kundenstimmen zeigen, Zukunftsbild gemeinsam ausmalen, Zeit für Gespräch einplanen." },
  C: { name: "Der Beständige", drive: "Sicherheit, Verlässlichkeit, Service",
    approach: "Ruhig und Schritt für Schritt: Garantien, Service vor Ort und Notstrom betonen, keinen Druck aufbauen, Entscheidungszeit lassen." },
  D: { name: "Der Analytiker", drive: "Genauigkeit, Daten, Struktur",
    approach: "Sachlich und belegt: Datenblätter, Wirtschaftlichkeitsrechnung und Varianten vergleichen, Fragen schriftlich nachreichen." },
};
type Weights = Partial<Record<EnergyFactor, number>>;
export const ENERGY_MOTIVE_MATRIX: Record<string, Weights | Record<string, Weights>> = {
  q_autarky: { A: 1.0 },
  q_backup: { C: 1.0 },
  q_roof: { A: 0.7, D: 0.3 },
  q_economy: { A: 0.5, D: 0.5 },
  q_storage: { A: 0.4, C: 0.6 },
  q_innovation: { B: 0.7, D: 0.3 },
  q_ems: { D: 0.6, B: 0.4 },
  q_dynamic: { D: 0.5, A: 0.5 },
  q_monitoring: { D: 1.0 },
  q_sustainability: { B: 0.6, C: 0.4 },
  q_quality: { C: 1.0 },
  q_future: { C: 0.5, D: 0.5 },
  q_comfort: { C: 0.7, A: 0.3 },
  sizing_strategy: { current_demand: { C: 0.6, D: 0.4 }, future_demand: { D: 0.5, C: 0.5 }, max_roof: { A: 1.0 }, compare: { D: 1.0 } },
  investment_strategy: { low_cost: { A: 0.5, C: 0.5 }, value: { D: 0.6, A: 0.4 }, long_term_return: { A: 0.7, D: 0.3 }, quality_security: { C: 1.0 }, max_features: { B: 0.6, D: 0.4 } },
  backup_scope: { essentials: { C: 1.0 }, important_appliances: { C: 1.0 }, whole_house: { A: 0.5, C: 0.5 }, incl_heatpump: { C: 0.6, D: 0.4 }, advise_me: { B: 0.5, C: 0.5 } },
};
export const ENERGY_PREFERENCE_QUESTIONS = ["pref_focus", "pref_decision", "pref_report"];
export const ENERGY_WEIGHT_PREFERENCES = 0.6;
export const ENERGY_WEIGHT_MOTIVES = 0.4;
const MIX_THRESHOLD = 12;
const BALANCED_THRESHOLD = 6;
const MIN_CONFIDENCE = 0.45;

export type EnergyPersonaStatus = "clear" | "mixed" | "balanced" | "insufficient";
export type EnergyPersona = {
  model: string;
  scores: Record<EnergyFactor, number>;
  motive: Record<EnergyFactor, number | null>;
  preference: Record<EnergyFactor, number | null>;
  primary: EnergyFactor | null;
  secondary: EnergyFactor | null;
  status: EnergyPersonaStatus;
  confidence: number;
};
export const ENERGY_STATUS_LABEL: Record<EnergyPersonaStatus, string> = {
  clear: "eindeutig",
  mixed: "Mischtyp",
  balanced: "ausgeglichen – kein klares Muster",
  insufficient: "zu wenige Angaben – keine Zuordnung",
};

export function computeEnergyPersona(a: EnergyAnswers): EnergyPersona {
  const sum = { A: 0, B: 0, C: 0, D: 0 }, w = { A: 0, B: 0, C: 0, D: 0 };
  let answered = 0, total = 0;
  for (const [q, m] of Object.entries(ENERGY_MOTIVE_MATRIX)) {
    const s = SCREEN_BY_ID.get(q)!;
    if (!shown(s, a)) continue; // nicht gestellte Folgefrage zählt nicht
    total++;
    const ans = a[q];
    if (ans === undefined || ans === UNKNOWN) continue;
    let weights: Weights | undefined, value: number;
    if (s.kind === "scale") { weights = m as Weights; value = ((ans as number) - 1) / 4; }
    else { weights = (m as Record<string, Weights>)[ans as string]; value = 1; }
    if (!weights) continue;
    answered++;
    for (const [f, wt] of Object.entries(weights)) { sum[f as EnergyFactor] += wt * value; w[f as EnergyFactor] += wt; }
  }
  const motive = {} as Record<EnergyFactor, number | null>;
  for (const f of ENERGY_FACTORS) motive[f] = w[f] ? Math.round((sum[f] / w[f]) * 100) : null;

  const count = { A: 0, B: 0, C: 0, D: 0 };
  let prefAnswered = 0;
  for (const q of ENERGY_PREFERENCE_QUESTIONS) {
    const idx = SCREEN_BY_ID.get(q)!.options!.findIndex((o) => o.id === a[q]);
    if (idx >= 0) { count[ENERGY_FACTORS[idx]!]++; prefAnswered++; }
  }
  const preference = {} as Record<EnergyFactor, number | null>;
  for (const f of ENERGY_FACTORS) preference[f] = prefAnswered ? Math.round((count[f] / prefAnswered) * 100) : null;

  const wp = prefAnswered ? ENERGY_WEIGHT_PREFERENCES : 0, wm = answered ? ENERGY_WEIGHT_MOTIVES : 0;
  const scores = {} as Record<EnergyFactor, number>;
  for (const f of ENERGY_FACTORS) scores[f] = wp + wm ? Math.round((wp * (preference[f] ?? 0) + wm * (motive[f] ?? 0)) / (wp + wm)) : 0;
  const confidence = Math.round(((prefAnswered / ENERGY_PREFERENCE_QUESTIONS.length) * ENERGY_WEIGHT_PREFERENCES + (total ? answered / total : 0) * ENERGY_WEIGHT_MOTIVES) * 100) / 100;
  const ranked = [...ENERGY_FACTORS].sort((x, y) => scores[y] - scores[x]);
  const [p1, p2] = ranked as [EnergyFactor, EnergyFactor];
  let primary: EnergyFactor | null = p1, secondary: EnergyFactor | null = null, status: EnergyPersonaStatus = "clear";
  if (confidence < MIN_CONFIDENCE) { primary = null; status = "insufficient"; }
  else if (scores[ranked[0]!] - scores[ranked[3]!] <= BALANCED_THRESHOLD) { primary = null; status = "balanced"; }
  else if (scores[p1] - scores[p2] < MIX_THRESHOLD) { secondary = p2; status = "mixed"; }
  else if (scores[p2] >= 40) secondary = p2;
  return { model: "abcd-v1", scores, motive, preference, primary, secondary, status, confidence };
}

/** Lesbare Antworten „Kurzname → Antwort“ in Fragenreihenfolge (für Anfrage, Team-Mail, Photovate-Notiz). */
export function energyAnswerLabels(a: EnergyAnswers): [string, string][] {
  const out: [string, string][] = [];
  for (const s of ENERGY_SCREENS) {
    const v = a[s.id];
    if (v === undefined) continue;
    let text: string | null = null;
    if (s.kind === "scale") text = v === UNKNOWN ? "Weiß ich noch nicht" : (s.scaleLabels ?? SCALE_LABELS)[(v as number) - 1] ?? null;
    else if (s.kind === "single") text = v === UNKNOWN ? "keine Angabe" : s.options!.find((o) => o.id === v)?.label ?? null;
    else if (s.kind === "multi") text = (v as string[]).map((id) => s.options!.find((o) => o.id === id)?.label).filter(Boolean).join(", ") || null;
    else if (s.kind === "techgrid") {
      const t = v as Record<string, TechState>;
      text = s.items!.filter((it) => t[it.id] === "present" || t[it.id] === "planned").map((it) => `${it.label} (${TECH_STATES[t[it.id]!]})`).join(", ") || "nichts davon";
    }
    if (text) out.push([s.short, text]);
  }
  return out;
}

/** Interessen (Namen wie in Einstellungen → Interessen) aus Antworten und Empfehlungen. */
export function energyInterests(a: EnergyAnswers, recos: EnergyRecommendation[]): string[] {
  const out = ["Photovoltaik"];
  if (recos.some((r) => r.id === "battery" && r.tier === 1)) out.push("Stromspeicher");
  if (has(a, "ev") || has(a, "wallbox")) out.push("Wallbox");
  if (has(a, "heat_pump")) out.push("Wärmepumpe");
  if (gte(a, "q_backup", 4)) out.push("Notstrom");
  return out;
}

/** Wichtigste Angaben als Stichpunkte (Anfrage „Auf einen Blick“, Nachricht, Team-Mail, Photovate-Notiz) – ohne Beratungstyp. */
export function energyKeyFacts(a: EnergyAnswers, result: EnergyResult, wantsConsultation: boolean): [string, string][] {
  const labels = new Map(energyAnswerLabels(a));
  const out: [string, string][] = [["Beratungsgespräch", wantsConsultation ? "gewünscht" : "nicht gewünscht"]];
  for (const k of ["Situation", "Gebäude", "Zeitraum", "Stromverbrauch"]) {
    const v = labels.get(k);
    if (v && v !== "keine Angabe") out.push([k, v]);
  }
  const top = ENERGY_PROFILE.map((p) => ({ label: p.label, v: result.profile[p.id] }))
    .filter((p): p is { label: string; v: number } => p.v !== null && p.v >= 50)
    .sort((x, y) => y.v - x.v)
    .slice(0, 3)
    .map((p) => p.label);
  if (top.length) out.push(["Wichtigste Wünsche", top.join(", ")]);
  const t1 = result.recommendations.filter((r) => r.tier === 1).map((r) => r.title);
  if (t1.length) out.push(["Besonders wichtig", t1.join(", ")]);
  const techs = labels.get("Vorhanden/geplant");
  if (techs && techs !== "nichts davon") out.push(["Vorhanden/geplant", techs]);
  const invest = labels.get("Investitionsstrategie");
  if (invest && invest !== "keine Angabe") out.push(["Investition", invest]);
  return out;
}

export const ENERGY_MESSAGE_INTRO = "Energiekonzept über die Website erstellt.";
/** Kurze Nachricht der Anfrage: Einleitung + Stichpunkte. Die ausführliche Zusammenfassung steht im Reiter „Energiekonzept“. */
export function energyLeadMessage(facts: [string, string][]): string {
  return `${ENERGY_MESSAGE_INTRO}\n\n${facts.map(([k, v]) => `• ${k}: ${v}`).join("\n")}`;
}
