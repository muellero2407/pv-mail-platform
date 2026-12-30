/**
 * Benutzer und Rollen des Marketing Cockpits.
 *
 * Cloudflare Access entscheidet, wer bis zum Cockpit kommt (Domain mueller-systems.eu).
 * Das Cockpit entscheidet mit Rollen, was jemand sieht und darf. Geprüft wird im Worker bei jeder Anfrage;
 * die Oberfläche blendet zusätzlich aus, was jemand nicht sehen soll.
 *
 * Seit 2026-12-30 (Wunsch des Nutzers): Rollen sind frei anlegbar. Je Rolle und Bereich gilt eine Stufe
 * (unsichtbar / ansehen / bearbeiten), dazu Sonderrechte. Nur „Administrator“ ist fest und darf alles.
 */

/** Bereiche, je Rolle einstellbar. */
export const AREAS = [
  "contacts",
  "leads",
  "whatsapp",
  "offers",
  "newsletter",
  "automations",
  "segments",
  "blog",
  "ads",
  "market",
  "design",
  "settings",
] as const;
export type Area = (typeof AREAS)[number];

export const AREA_LABELS: Record<Area, string> = {
  contacts: "Kontakte",
  leads: "Anfragen",
  whatsapp: "WhatsApp-Postfach",
  offers: "Offene Angebote",
  newsletter: "Newsletter",
  automations: "Automationen",
  segments: "Zielgruppen",
  blog: "Blog",
  ads: "Werbung",
  market: "Markt",
  design: "Gestaltung & Inhalte",
  settings: "Systemeinstellungen",
};

export const AREA_HINTS: Record<Area, string> = {
  contacts: "Kontaktliste, Kontaktfenster, Sperrliste. Bearbeiten: Angaben, Merkmale, Notizen und Aufgaben nach Photovate, Adressen sperren.",
  leads: "Eingegangene Anfragen. Bearbeiten: ändern, löschen, nach Photovate übertragen.",
  whatsapp: "Chat-Postfach. Bearbeiten: antworten, zuweisen, Einwilligung vermerken, Vorlagen senden.",
  offers: "Projekte mit verschicktem Angebot. Bearbeiten: Nachfass-Mail, Photovate-Aufgaben, Vermerke.",
  newsletter: "Newsletter-Liste, Editor, Auswertung. Bearbeiten: Entwürfe anlegen und ändern, Testmails (Versand ist ein Sonderrecht).",
  automations: "Automatische Abläufe. Bearbeiten: anlegen, ändern, starten, pausieren.",
  segments: "Zielgruppen-Baukasten. Bearbeiten: Zielgruppen anlegen und ändern.",
  blog: "Beiträge für die Website. Bearbeiten: schreiben (Veröffentlichen ist ein Sonderrecht).",
  ads: "Werbe-Cockpit mit Kennzahlen (Budget und Pausieren sind ein Sonderrecht).",
  market: "Karte, PV-Anlagen, Netzbetreiber, Regionen. Bearbeiten: Anlagen und Registrierungsbestätigungen zuordnen.",
  design: "Einstellungen für Markenvorlagen, Mediathek, KI-Texte, Kundenstimmen, Platzhalter, Themen, Interessen, Merkmale, Zufriedenheit, WhatsApp-Vorlagen.",
  settings: "Alle übrigen Einstellungen (Photovate, Formulare, Werbekonten, WhatsApp-Verbindung, System …).",
};

export const LEVELS = ["none", "view", "edit"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_LABELS: Record<Level, string> = { none: "Unsichtbar", view: "Ansehen", edit: "Bearbeiten" };

/** Sonderrechte (unabhängig von den Bereichen). */
export const EXTRAS = ["newsletter.send", "ads.control", "delete", "export", "users"] as const;
export type Extra = (typeof EXTRAS)[number];

export const EXTRA_LABELS: Record<Extra, string> = {
  "newsletter.send": "Newsletter versenden, Blog veröffentlichen",
  "ads.control": "Werbekampagnen steuern (Budget, Pausieren) – kostet Geld",
  delete: "Löschen: Kontakte, Sperren aufheben, WhatsApp-Verläufe",
  export: "Datensicherung herunterladen",
  users: "Benutzer und Rollen verwalten",
};

/**
 * Ein einzelnes Recht. „view“ = angemeldet (gilt für alle), `<bereich>:view|edit`, Sonderrecht.
 * „Bearbeiten“ schließt „Ansehen“ ein.
 */
export type Permission = "view" | `${Area}:view` | `${Area}:edit` | Extra;

export interface RoleDef {
  id: string;
  name: string;
  description: string;
  areas: Record<Area, Level>;
  extras: Extra[];
}

export const ADMIN_ROLE_ID = "admin";
export const MAX_ROLES = 20;

const allAreas = (level: Level): Record<Area, Level> => Object.fromEntries(AREAS.map((a) => [a, level])) as Record<Area, Level>;

export const ADMIN_ROLE: RoleDef = {
  id: ADMIN_ROLE_ID,
  name: "Administrator",
  description: "Darf alles, auch Benutzer und Rollen verwalten. Lässt sich nicht ändern.",
  areas: allAreas("edit"),
  extras: [...EXTRAS],
};

/** Vorgaben (entsprechen den festen Rollen bis 2026-12-30). */
export const DEFAULT_ROLES: RoleDef[] = [
  {
    id: "marketing",
    name: "Marketing",
    description: "Newsletter, Automationen, Zielgruppen, Blog, Gestaltung; Kontakte und Anfragen bearbeiten, Werbung ansehen.",
    areas: {
      ...allAreas("edit"),
      ads: "view",
      settings: "none",
    },
    extras: ["newsletter.send"],
  },
  {
    id: "sales",
    name: "Vertrieb",
    description: "Kontakte, Anfragen, WhatsApp und Angebote bearbeiten; Markt. Kein Marketing, keine Werbung.",
    areas: {
      ...allAreas("none"),
      contacts: "edit",
      leads: "edit",
      whatsapp: "edit",
      offers: "edit",
      market: "edit",
    },
    extras: [],
  },
  {
    id: "viewer",
    name: "Nur lesen",
    description: "Darf die Arbeitsbereiche ansehen, aber nichts ändern.",
    areas: { ...allAreas("view"), design: "none", settings: "none" },
    extras: [],
  },
];

export function roleGrants(role: RoleDef): Permission[] {
  const out: Permission[] = ["view"];
  for (const a of AREAS) {
    const l = role.areas[a] ?? "none";
    if (l === "view" || l === "edit") out.push(`${a}:view`);
    if (l === "edit") out.push(`${a}:edit`);
  }
  for (const e of EXTRAS) if (role.extras.includes(e)) out.push(e);
  return out;
}

export const ALL_PERMISSIONS: Permission[] = roleGrants(ADMIN_ROLE);

/** Erfüllt die Liste eine Anforderung? Eine Liste von Anforderungen = eine davon genügt. */
export function hasPermission(perms: readonly Permission[], need: Permission | readonly Permission[]): boolean {
  return typeof need === "string" ? perms.includes(need) : need.some((n) => perms.includes(n));
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Prüft eine Rolle aus der Oberfläche bzw. aus den Einstellungen. */
export function normalizeRoleDef(raw: unknown, id?: string): RoleDef | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const rid = id ?? (typeof r.id === "string" ? r.id : "");
  if (!/^[a-z0-9_-]{2,40}$/.test(rid) || rid === ADMIN_ROLE_ID) return null;
  const name = clean(r.name, 40);
  if (!name) return null;
  const areasIn = (r.areas && typeof r.areas === "object" ? r.areas : {}) as Record<string, unknown>;
  const areas = allAreas("none");
  for (const a of AREAS) {
    const v = areasIn[a];
    if (v === "view" || v === "edit" || v === "none") areas[a] = v;
  }
  const extras = Array.isArray(r.extras) ? EXTRAS.filter((e) => (r.extras as unknown[]).includes(e)) : [];
  return { id: rid, name, description: clean(r.description, 200), areas, extras };
}

/** Gespeicherte Rollen (settings key `roles`); ohne Eintrag gelten die Vorgaben. */
export function normalizeRoles(raw: unknown): RoleDef[] {
  const items = raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items) ? ((raw as { items: unknown[] }).items) : null;
  if (!items) return DEFAULT_ROLES.map((r) => ({ ...r, areas: { ...r.areas }, extras: [...r.extras] }));
  const out: RoleDef[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const r = normalizeRoleDef(it);
    if (r && !seen.has(r.id) && out.length < MAX_ROLES) {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}

/** Rolle zu einer ID (Administrator ist immer da). null = unbekannt (z. B. gelöscht). */
export function resolveRole(id: string | null | undefined, roles: readonly RoleDef[]): RoleDef | null {
  if (id === ADMIN_ROLE_ID) return ADMIN_ROLE;
  return roles.find((r) => r.id === id) ?? null;
}

/** Alle Rollen für Auswahllisten: Administrator zuerst. */
export const allRoles = (roles: readonly RoleDef[]): RoleDef[] => [ADMIN_ROLE, ...roles];

/** Neue Rollen-ID aus dem Namen (eindeutig). */
export function roleIdFromName(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/ä/g, "ae")
      .replace(/ö/g, "oe")
      .replace(/ü/g, "ue")
      .replace(/ß/g, "ss")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "rolle";
  let id = base.length < 2 ? `r-${base}` : base;
  for (let i = 2; taken.includes(id) || id === ADMIN_ROLE_ID; i++) id = `${base}-${i}`;
  return id;
}

export function normalizeUserEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function normalizeUserName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim().slice(0, 80);
  return name || null;
}
