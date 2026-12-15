import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { PLACEHOLDERS, placeholderToken, type PlaceholderGroup } from "@pv/shared";
import { customPlaceholders } from "./customPlaceholders";

const GROUPS: PlaceholderGroup[] = ["Person", "Kontakt & Anschrift", "PV-Anlage", "Region"];

/**
 * Aufklappliste „Platzhalter“: fügt {{name|Ersatz}} ein. Klicks behalten die Auswahl im Text
 * (mousedown ohne Fokuswechsel), damit an der Cursor-Stelle eingefügt wird.
 */
export function PlaceholderMenu({ onInsert, label = "{ } Platzhalter", className = "rt-btn" }: { onInsert: (token: string) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false);
    };
    // Beim Scrollen der Seite/Spalte schließen (sonst steht die Liste neben dem Knopf).
    const onScroll = (e: Event) => {
      if (!pop.current?.contains(e.target as Node)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  // Liste frei über der Seite anzeigen (nicht von der Spalte abgeschnitten), immer ganz im sichtbaren Bereich.
  useLayoutEffect(() => {
    if (!open || !box.current) return setPos(null);
    const r = box.current.getBoundingClientRect();
    const width = Math.min(330, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const height = Math.min(380, Math.max(below, above));
    setPos(below >= Math.min(380, above) ? { left, width, top: r.bottom + 4, maxHeight: height } : { left, width, bottom: window.innerHeight - r.top + 4, maxHeight: height });
  }, [open]);

  return (
    <span className="ph-menu" ref={box}>
      <button
        type="button"
        className={className}
        title="Persönliche Angaben des Empfängers einfügen (Name, Anschrift, Anlage …)"
        onMouseDown={(e) => {
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        {label} ▾
      </button>
      {open && pos && createPortal(
        <div className="ph-pop" role="menu" ref={pop} style={pos}>
          {GROUPS.map((g) => (
            <div key={g}>
              <div className="ph-group">{g}</div>
              {PLACEHOLDERS.filter((p) => p.group === g).map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="menuitem"
                  className="ph-item"
                  title={p.hint}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onInsert(placeholderToken(p));
                    setOpen(false);
                  }}
                >
                  <span>{p.label}</span>
                  <small>z. B. {p.example}</small>
                </button>
              ))}
            </div>
          ))}
          {customPlaceholders().length > 0 && (
            <div>
              <div className="ph-group">Eigene Felder</div>
              {customPlaceholders().map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="menuitem"
                  className="ph-item"
                  title={p.hint || undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onInsert(`{{${p.key}}}`);
                    setOpen(false);
                  }}
                >
                  <span>{p.label}</span>
                  <small>{`{{${p.key}}}`}</small>
                </button>
              ))}
            </div>
          )}
          <a className="ph-help" href="#/einstellungen/platzhalter" target="_blank" rel="noreferrer">
            Alle Platzhalter erklärt …
          </a>
        </div>,
        document.body,
      )}
    </span>
  );
}

/** Fügt Text an der Cursor-Stelle eines Eingabefelds ein (z. B. Betreff). */
export function insertIntoInput(ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>, current: string, token: string, set: (v: string) => void) {
  const el = ref.current;
  const start = el?.selectionStart ?? current.length;
  const end = el?.selectionEnd ?? current.length;
  const next = current.slice(0, start) + token + current.slice(end);
  set(next);
  requestAnimationFrame(() => {
    if (!el) return;
    el.focus();
    el.setSelectionRange(start + token.length, start + token.length);
  });
}
