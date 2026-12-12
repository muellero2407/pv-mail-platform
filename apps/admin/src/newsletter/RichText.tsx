import { useEffect, useRef, type CSSProperties } from "react";
import { normalizeLink, safeUrl, sanitizeHtml } from "./design";

/* eslint-disable @typescript-eslint/no-deprecated -- execCommand ist für contentEditable weiterhin der robusteste Weg. */

function exec(cmd: string, value?: string) {
  document.execCommand(cmd, false, value);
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
      el.innerHTML = value;
      last.current = value;
    }
  }, [value]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const clean = sanitizeHtml(el.innerHTML);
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
          {tool("• Liste", "Aufzählung", () => exec("insertUnorderedList"))}
          {tool("1. Liste", "Nummerierte Liste", () => exec("insertOrderedList"))}
          <span className="rt-sep" />
          <button type="button" className="rt-btn" title="Link einfügen" onMouseDown={(e) => (e.preventDefault(), addLink())}>
            🔗 Link
          </button>
          {tool("Link weg", "Link entfernen", () => exec("unlink"))}
          <span className="rt-sep" />
          {tool("+ Vorname", "Platzhalter für den Vornamen einfügen", () => exec("insertText", "{{vorname|liebe Leserin, lieber Leser}}"))}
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
          if (ref.current) ref.current.innerHTML = last.current;
        }}
        onPaste={(e) => {
          e.preventDefault();
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          if (html) exec("insertHTML", sanitizeHtml(html));
          else exec("insertText", text);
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
