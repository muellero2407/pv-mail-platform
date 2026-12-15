import { EXAMPLE_PERSON, PLACEHOLDERS, type PersonalData } from "@pv/shared";
import { request } from "../api";

/**
 * Platzhalter aus eigenen Feldern (Einstellungen → Eigene Felder): einmal je Sitzung geladen,
 * damit Editor, Kästchen und Vorschau sie kennen. Berechnete Felder sind keine Platzhalter.
 */
export interface CustomPlaceholder {
  key: string;
  label: string;
  hint: string;
}

let defs: CustomPlaceholder[] = [];
let loading: Promise<CustomPlaceholder[]> | null = null;

export function loadCustomPlaceholders(force = false): Promise<CustomPlaceholder[]> {
  if (force) loading = null;
  loading ??= request<{ fields: { key: string; label: string; hint: string; type: string }[] }>("/api/admin/custom-fields")
    .then((d) => (defs = d.fields.filter((f) => f.type !== "calc").map((f) => ({ key: f.key, label: f.label, hint: f.hint }))))
    .catch(() => ((loading = null), defs));
  return loading;
}

export const customPlaceholders = (): CustomPlaceholder[] => defs;
export const customPlaceholderKeys = (): string[] => defs.map((d) => d.key);

const BUILTIN = new Map(PLACEHOLDERS.map((p) => [p.key, p.label]));
/** Bezeichnung eines Platzhalters (eingebaut oder eigenes Feld); undefined = unbekannt. */
export const placeholderLabel = (key: string): string | undefined => BUILTIN.get(key) ?? defs.find((d) => d.key === key)?.label;

/** Beispielperson für die Vorschau, eigene Felder als „‹Bezeichnung›“. */
export const examplePerson = (): PersonalData => ({ ...EXAMPLE_PERSON, custom: Object.fromEntries(defs.map((d) => [d.key, `‹${d.label}›`])) });
