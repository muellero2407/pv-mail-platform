import { useEffect, useRef, type CSSProperties } from "react";
import { normalizeLink, safeUrl, sanitizeHtml } from "./design";
import { PlaceholderMenu } from "./PlaceholderMenu";
import { buildToken, chipify, makeChip, fillChip, parseToken, tokensHtml, unchipify } from "./placeholderChips";

/* eslint-disable @typescript-eslint/no-deprecated -- execCommand ist für contentEditable weiterhin der robusteste Weg. */

function exec(cmd: string, value?: string) {
  document.execCommand(cmd, false, value);
}

const BLOCK_TAGS = new Set(["P", "DIV", "UL", "OL", "H1", "H2", "H3", "BLOCKQUOTE"]);
const isBlock = (n: Node) => n.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((n as Element).tagName);

/** Oberste Ebene im Editor, zu der ein Knoten gehört. */
function topLevel(root: HTMLElement, node: Node | null): Node | null {
  let n = node;
  while (n && n.parentNode !== root) n = n.parentNode;
  return n;
}

/** Abschnitte der obersten Ebene: Block-Elemente einzeln, lose Textstücke dazwischen zusammengefasst. */
function sections(root: HTMLElement): Node[][] {
  const out: Node[][] = [];
  let run: Node[] = [];
  for (const n of Array.from(root.childNodes)) {
    if (isBlock(n)) {
      if (run.length) out.push(run);
      run = [];
      out.push([n]);
    } else run.push(n);
  }
  if (run.length) out.push(run);
  return out;
}

/**
 * Aufzählung ein-/ausschalten, ohne execCommand: Chrome schachtelt Listen sonst in Absätze (<p><ul>…),
 * die sich danach nicht mehr entfernen lassen. Alle markierten Abschnitte werden zu einer Liste der gewünschten
 * Art – sind sie das schon, werden daraus wieder Absätze.
 */
function toggleList(root: HTMLElement, type: "ul" | "ol") {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return;
  const secs = sections(root);
  if (!secs.length) {
    const list = document.createElement(type);
    list.appendChild(document.createElement("li")).appendChild(document.createElement("br"));
    root.appendChild(list);
    placeCaret(list.firstChild!);
    return;
  }
  const idxOf = (node: Node) => {
    const top = topLevel(root, node === root ? (root.childNodes[range.startOffset] ?? root.lastChild) : node);
    const i = secs.findIndex((sec) => sec.includes(top as Node));
    return i < 0 ? secs.length - 1 : i;
  };
  const a = idxOf(range.startContainer);
  const b = Math.max(a, idxOf(range.endContainer));
  const chosen = secs.slice(a, b + 1);
  const tag = type.toUpperCase();
  const allSame = chosen.every((sec) => sec.length === 1 && (sec[0] as Element).tagName === tag);

  const frag = document.createDocumentFragment();
  let caretTarget: Node | null = null;
  if (allSame) {
    // Liste aufheben: jeder Punkt wird ein Absatz.
    for (const sec of chosen)
      for (const li of Array.from((sec[0] as Element).children)) {
        const para = document.createElement("p");
        while (li.firstChild) para.appendChild(li.firstChild);
        if (!para.firstChild) para.appendChild(document.createElement("br"));
        frag.appendChild(para);
        caretTarget ??= para;
      }
  } else {
    const list = document.createElement(type);
    for (const sec of chosen) {
      const first = sec[0] as Element;
      if (sec.length === 1 && (first.tagName === "UL" || first.tagName === "OL")) {
        for (const li of Array.from(first.children)) list.appendChild(li);
        continue;
      }
      const li = document.createElement("li");
      for (const n of sec) {
        if (isBlock(n)) while (n.firstChild) li.appendChild(n.firstChild);
        else li.appendChild(n.cloneNode(true));
      }
      if (!li.firstChild) li.appendChild(document.createElement("br"));
      list.appendChild(li);
    }
    frag.appendChild(list);
    caretTarget = list.firstChild;
  }
  const anchor = chosen[0]![0]!;
  root.insertBefore(frag, anchor);
  for (const sec of chosen) for (const n of sec) n.parentNode?.removeChild(n);
  if (caretTarget) placeCaret(caretTarget);
}

/** Platzhalter-Kästchen an der Cursor-Stelle einfügen (ohne execCommand: Chrome legt sonst einen neuen Absatz an). */
function insertChip(root: HTMLElement, token: string) {
  const sel = window.getSelection();
  let range: Range;
  if (sel && sel.rangeCount && root.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    range = sel.getRangeAt(0);
    range.deleteContents();
  } else {
    // Kein Cursor im Text: ans Ende des letzten Absatzes
    range = document.createRange();
    const lastBlock = root.lastElementChild && isBlock(root.lastElementChild) ? root.lastElementChild : root;
    range.selectNodeContents(lastBlock);
    range.collapse(false);
  }
  const chip = makeChip(token);
  const after = document.createTextNode("\u00a0"); // Leerzeichen danach, damit der Cursor hinter dem Kästchen stehen kann
  range.insertNode(after);
  range.insertNode(chip);
  root.focus();
  const caret = document.createRange();
  caret.setStart(after, 1);
  caret.collapse(true);
  sel?.removeAllRanges();
  sel?.addRange(caret);
}

/** HTML in den Editor setzen, Platzhalter als Kästchen. */
function show(el: HTMLElement, html: string) {
  el.innerHTML = html;
  chipify(el);
}

function placeCaret(node: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const r = document.createRange();
  r.selectNodeContents(node);
  r.collapse(false);
  sel.removeAllRanges();
  sel.addRange(r);
}

/** Text mit Formatierung direkt in der Arbeitsfläche bearbeiten. */
export function RichText({
  value,
  onChange,
  disabled,
  active,
  style,
  placeholder,
}: {
  value: string;
  onChange: (html: string) => void;
  disabled: boolean;
  active: boolean;
  style?: CSSProperties;
  placeholder?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<string>("");

  // Nur von außen kommende Änderungen übernehmen (sonst springt der Cursor).
  useEffect(() => {
    const el = ref.current;
    if (el && value !== last.current && document.activeElement !== el) {
      show(el, value);
      last.current = value;
    }
  }, [value]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const clean = sanitizeHtml(tokensHtml(el));
    last.current = clean;
    onChange(clean);
  };

  const addLink = () => {
    const sel = window.getSelection();
    const hasText = !!sel && !sel.isCollapsed && ref.current?.contains(sel.anchorNode ?? null);
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const input = window.prompt("Link-Adresse (z. B. https://mueller-systems.eu/ oder info@…):", "https://");
    if (!input || input === "https://") return;
    const href = safeUrl(normalizeLink(input));
    if (!href) {
      window.alert("Diese Adresse ist ungültig.");
      return;
    }
    ref.current?.focus();
    if (range) {
      sel!.removeAllRanges();
      sel!.addRange(range);
    }
    if (hasText) exec("createLink", href);
    else {
      const label = window.prompt("Linktext:", href.replace(/^mailto:|^https?:\/\//, "")) ?? href;
      exec("insertHTML", `<a href="${href.replace(/"/g, "&quot;")}">${label.replace(/[<>&]/g, "")}</a>&nbsp;`);
    }
    emit();
  };

  const tool = (label: string, title: string, fn: () => void, extra?: string) => (
    <button
      type="button"
      className={`rt-btn ${extra ?? ""}`}
      title={title}
      onMouseDown={(e) => {
        e.preventDefault(); // Auswahl im Text behalten
        fn();
        emit();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="rt">
      {active && !disabled && (
        <div className="rt-toolbar" onMouseDown={(e) => e.stopPropagation()}>
          {tool("B", "Fett (Strg+B)", () => exec("bold"), "b")}
          {tool("I", "Kursiv (Strg+I)", () => exec("italic"), "i")}
          {tool("U", "Unterstrichen (Strg+U)", () => exec("underline"), "u")}
          <span className="rt-sep" />
          {tool("• Liste", "Aufzählung ein/aus", () => ref.current && toggleList(ref.current, "ul"))}
          {tool("1. Liste", "Nummerierte Liste ein/aus", () => ref.current && toggleList(ref.current, "ol"))}
          <span className="rt-sep" />
          <button type="button" className="rt-btn" title="Link einfügen" onMouseDown={(e) => (e.preventDefault(), addLink())}>
            🔗 Link
          </button>
          {tool("Link weg", "Link entfernen", () => exec("unlink"))}
          <span className="rt-sep" />
          <PlaceholderMenu
            onInsert={(token) => {
              if (ref.current) insertChip(ref.current, token);
              emit();
            }}
          />
        </div>
      )}
      <div
        ref={ref}
        className="rt-area"
        style={style}
        contentEditable={!disabled}
        suppressContentEditableWarning
        data-placeholder={placeholder ?? "Text eingeben …"}
        onInput={emit}
        onBlur={() => {
          emit();
          if (ref.current) show(ref.current, last.current);
        }}
        onClick={(e) => {
          const chip = (e.target as HTMLElement).closest<HTMLElement>(".ph-chip");
          if (!chip || disabled || !ref.current?.contains(chip)) return;
          const p = parseToken(chip.dataset.ph ?? "");
          if (!p) return;
          const fb = window.prompt("Ersatztext, falls die Angabe beim Empfänger fehlt (leer lassen = Stelle bleibt leer):", p.fallback ?? "");
          if (fb === null) return;
          fillChip(chip, buildToken(p.key, fb));
          emit();
        }}
        onPaste={(e) => {
          e.preventDefault();
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          if (html) {
            // Kopierte Kästchen (aus diesem Editor) wieder als {{…}} übernehmen, dann bereinigen.
            const box = document.createElement("div");
            box.innerHTML = html;
            unchipify(box);
            const tmp = document.createElement("div");
            tmp.innerHTML = sanitizeHtml(box.innerHTML);
            chipify(tmp);
            exec("insertHTML", tmp.innerHTML);
          } else exec("insertText", text);
          emit();
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            addLink();
          }
        }}
      />
    </div>
  );
}

/** Einzeiliger Text (Überschrift, Button-Beschriftung) direkt in der Arbeitsfläche. */
export function PlainEditable({
  value,
  onChange,
  disabled,
  style,
  className,
}: {
  value: string;
  onChange: (text: string) => void;
  disabled: boolean;
  style?: CSSProperties;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.textContent !== value) el.textContent = value;
  }, [value]);
  return (
    <span
      ref={ref}
      className={`pe ${className ?? ""}`}
      style={style}
      contentEditable={!disabled}
      suppressContentEditableWarning
      onInput={(e) => onChange((e.currentTarget.textContent ?? "").replace(/\s+/g, " ").slice(0, 200))}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s+/g, " "));
      }}
    />
  );
}
