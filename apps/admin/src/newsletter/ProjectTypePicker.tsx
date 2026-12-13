import { useEffect, useRef, useState } from "react";

export interface ProjectTypeOption {
  id: string;
  name: string;
}

/**
 * Aufklappliste mit Häkchen für Photovate-Projektarten (Mehrfachauswahl).
 * Jede Änderung wird sofort über `onChange` gemeldet (der Aufrufer speichert).
 */
export function ProjectTypePicker({
  options,
  value,
  onChange,
  disabled,
  placeholder = "Keine Projektart",
  compact,
}: {
  options: ProjectTypeOption[];
  value: string[];
  onChange: (ids: string[]) => Promise<void> | void;
  disabled?: boolean;
  placeholder?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  // Liste mit fester Position, damit sie in Tabellen (overflow) nicht abgeschnitten wird.
  function openMenu() {
    if (open) return setOpen(false);
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ top: Math.min(r.bottom + 4, window.innerHeight - 200), left: Math.min(r.left, window.innerWidth - 260), minWidth: r.width });
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const scrolled = (e: Event) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [open]);

  const names = options.filter((o) => value.includes(o.id)).map((o) => o.name);
  // Projektarten, die es in Photovate nicht mehr gibt, trotzdem anzeigen (nicht stillschweigend verlieren).
  const unknown = value.filter((v) => !options.some((o) => o.id === v)).length;
  const label = names.length || unknown ? [...names, ...(unknown ? [`${unknown} unbekannt`] : [])].join(", ") : placeholder;

  async function toggle(id: string) {
    const next = value.includes(id) ? value.filter((v) => v !== id) : [...value, id];
    setBusy(true);
    try {
      await onChange(next);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`ptp ${compact ? "compact" : ""}`} ref={ref}>
      <button
        type="button"
        className={`ptp-toggle ${names.length ? "" : "empty"}`}
        onClick={openMenu}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={label}
      >
        <span className="ptp-label">{label}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="ptp-menu" role="listbox" aria-multiselectable="true" style={pos ? { position: "fixed", ...pos } : undefined}>
          {options.length === 0 ? (
            <div className="small muted" style={{ padding: 8 }}>
              Noch keine Projektarten – sie kommen mit dem Photovate-Abgleich.
            </div>
          ) : (
            options.map((o) => (
              <label key={o.id} className="ptp-item">
                <input type="checkbox" checked={value.includes(o.id)} onChange={() => void toggle(o.id)} disabled={busy} />
                <span>{o.name}</span>
              </label>
            ))
          )}
          {value.length > 0 && (
            <button type="button" className="ptp-clear" onClick={() => void onChange([])} disabled={busy}>
              Alle Häkchen entfernen
            </button>
          )}
        </div>
      )}
    </div>
  );
}
