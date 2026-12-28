/**
 * Benutzer und Rollen des Marketing Cockpits (2026-12-25, Wunsch des Nutzers).
 *
 * Cloudflare Access entscheidet, wer bis zum Cockpit kommt (Domain mueller-systems.eu).
 * Das Cockpit entscheidet mit dieser Liste, was jemand darf. Geprüft wird im Worker bei jeder Anfrage;
 * die Oberfläche blendet zusätzlich aus, was jemand nicht nutzen kann.
 */

export const ROLES = ["admin", "marketing", "sales", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "view",
  "contacts.edit",
  "content.edit",
  "newsletter.send",
  "automations.edit",
  "settings",
  "ads.control",
  "export",
  "users",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  marketing: ["view", "contacts.edit", "content.edit", "newsletter.send", "automations.edit"],
  sales: ["view", "contacts.edit"],
  viewer: ["view"],
};

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrator",
  marketing: "Marketing",
  sales: "Vertrieb",
  viewer: "Nur lesen",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: "Darf alles, auch Benutzer verwalten, Systemeinstellungen, Datensicherung, Werbekonten und Photovate-Schreibrechte.",
  marketing:
    "Newsletter erstellen und versenden, Zielgruppen, Automationen, Markenvorlagen, Mediathek, Kontakte und Anfragen bearbeiten, Werbung ansehen.",
  sales: "Kontakte und Anfragen ansehen und bearbeiten, Notizen und Aufgaben nach Photovate. Kein Versand, keine Automationen.",
  viewer: "Darf alles ansehen, aber nichts ändern.",
};

export const PERMISSION_LABELS: Record<Permission, string> = {
  view: "Ansehen",
  "contacts.edit": "Kontakte und Anfragen bearbeiten",
  "content.edit": "Newsletter, Blog, Zielgruppen und Vorlagen bearbeiten",
  "newsletter.send": "Newsletter versenden, Blog veröffentlichen",
  "automations.edit": "Automationen bearbeiten",
  settings: "Systemeinstellungen",
  "ads.control": "Werbekampagnen steuern (Budget, Pausieren)",
  export: "Datensicherung herunterladen",
  users: "Benutzer verwalten",
};

export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);

export function roleCan(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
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
