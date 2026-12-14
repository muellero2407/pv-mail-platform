import { useEffect, useRef, useState, type RefObject } from "react";
import { PLACEHOLDERS, placeholderToken, type PlaceholderGroup } from "@pv/shared";

const GROUPS: PlaceholderGroup[] = ["Person", "Kontakt & Anschrift", "PV-Anlage", "Region"];

/**
 * Aufklappliste „Platzhalter“: fügt {{name|Ersatz}} ein. Klicks behalten die Auswahl im Text
 * (mousedown ohne Fokuswechsel), damit an der Cursor-Stelle eingefügt wird.
 */
export function PlaceholderMenu({ onInsert, label = "{ } Platzhalter", className = "rt-btn" }: { onInsert: (token: string) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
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
      {open && (
        <div className="ph-pop" role="menu">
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
          <a className="ph-help" href="#/einstellungen/platzhalter" target="_blank" rel="noreferrer">
            Alle Platzhalter erklärt …
          </a>
        </div>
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
