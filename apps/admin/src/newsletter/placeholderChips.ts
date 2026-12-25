import { PLACEHOLDER_RE } from "@pv/shared";
import { placeholderLabel } from "./customPlaceholders";

/**
 * Platzhalter im Texteditor als Kästchen anzeigen: {{vorname|liebe Leserin}} wird im contentEditable zu
 * <span class="ph-chip" contenteditable="false" data-ph="{{vorname|liebe Leserin}}">Vorname …</span>.
 * Gespeichert wird immer der Text – vor dem Speichern/Kopieren macht `tokensHtml` daraus wieder {{…}}.
 */

const SYSTEM_LABEL: Record<string, string> = { unsubscribe_url: "Abmeldelink", survey_url: "Umfrage-Link" };

export interface ParsedToken {
  key: string;
  fallback: string | null;
}

export function parseToken(token: string): ParsedToken | null {
  const m = new RegExp(`^${PLACEHOLDER_RE.source}$`).exec(token);
  return m ? { key: m[1]!.toLowerCase(), fallback: m[2] === undefined ? null : m[2].trim() } : null;
}

export function buildToken(key: string, fallback: string | null): string {
  const fb = (fallback ?? "").replace(/[{}|]/g, "").trim().slice(0, 200);
  return fb ? `{{${key}|${fb}}}` : `{{${key}}}`;
}

/** Kästchen für ein {{…}}-Stück (ohne Einfügen ins Dokument). */
export function makeChip(token: string): HTMLSpanElement {
  const span = document.createElement("span");
  fillChip(span, token);
  return span;
}

export function fillChip(span: HTMLElement, token: string) {
  const p = parseToken(token);
  const key = p?.key ?? token;
  const label = placeholderLabel(key) ?? SYSTEM_LABEL[key];
  span.className = `ph-chip${label ? "" : " unknown"}`;
  span.contentEditable = "false";
  span.dataset.ph = token;
  span.textContent = "";
  span.appendChild(document.createTextNode(label ?? `{{${key}}} – unbekannt`));
  if (p?.fallback) {
    const fb = document.createElement("span");
    fb.className = "ph-fb";
    fb.textContent = p.fallback.length > 24 ? `${p.fallback.slice(0, 23)}…` : p.fallback;
    span.appendChild(fb);
  }
  span.title = label
    ? `Platzhalter ${label}. ${p?.fallback ? `Fehlt die Angabe, steht dort: „${p.fallback}“.` : "Fehlt die Angabe, bleibt die Stelle leer."} Klicken, um den Ersatztext zu ändern.`
    : `Unbekannter Platzhalter ${token} – bleibt so in der Mail stehen. Liste: Einstellungen → Platzhalter.`;
}


/** Alle {{…}} in Textknoten durch Kästchen ersetzen. */
export function chipify(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest(".ph-chip") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  });
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.includes("{{")) texts.push(n as Text);
  for (const node of texts) {
    const re = new RegExp(PLACEHOLDER_RE.source, "g");
    const data = node.data;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of data.matchAll(re)) {
      if (m.index > last) frag.appendChild(document.createTextNode(data.slice(last, m.index)));
      frag.appendChild(makeChip(m[0]));
      last = m.index + m[0].length;
    }
    if (last === 0) continue;
    if (last < data.length) frag.appendChild(document.createTextNode(data.slice(last)));
    node.parentNode!.replaceChild(frag, node);
  }
}

/** Kästchen wieder zu {{…}}-Text machen (in einer Kopie, das Original bleibt). */
export function tokensHtml(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  unchipify(copy);
  return copy.innerHTML;
}

export function unchipify(root: ParentNode) {
  for (const chip of Array.from(root.querySelectorAll<HTMLElement>(".ph-chip, [data-ph]")))
    chip.replaceWith(document.createTextNode(chip.dataset.ph ?? chip.textContent ?? ""));
}
