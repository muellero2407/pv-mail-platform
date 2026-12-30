import { useEffect } from "react";
import { PlaceholdersSettings } from "./PlaceholdersSettings";

const FAQ: { q: string; a: string }[] = [
  {
    q: "Warum bekommt ein Kontakt keinen Newsletter?",
    a: "Newsletter gehen nur an Abonnenten (bestätigte Einwilligung) und – wenn im Newsletter angehakt – an gekennzeichnete Bestandskunden. Kontakte auf der Sperrliste, Abgemeldete und Unzustellbare bekommen nie etwas.",
  },
  {
    q: "Ist eine Anfrage eine Newsletter-Einwilligung?",
    a: "Nein. Eine Anfrage erlaubt nur die Antwort darauf. Für den Newsletter braucht es das Häkchen im Formular mit Bestätigungslink (Double-Opt-in).",
  },
  {
    q: "Wann darf ich per WhatsApp schreiben?",
    a: "Antworten geht immer innerhalb von 24 Stunden nach der letzten Nachricht des Kunden. Von sich aus (Vorlage) nur mit WhatsApp-Einwilligung – auch die Frage nach der Einwilligung nicht ohne Zustimmung.",
  },
  {
    q: "Warum ist „Offene Angebote“ leer?",
    a: "Meist sind unter Einstellungen → „Was zählt als Auftrag?“ zu viele Status angehakt. Dort sollten nur Status stehen, die „beauftragt“ bedeuten, z. B. „Won“.",
  },
];

/** Hilfe-Seitenleiste (? oben rechts): Platzhalter zum Nachschlagen und häufige Fragen. */
export function HelpDrawer({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-label="Hilfe" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h2>Hilfe</h2>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          <h3>Häufige Fragen</h3>
          {FAQ.map((f) => (
            <details key={f.q} className="faq">
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
          <div className="drawer-placeholders">
            <PlaceholdersSettings />
          </div>
        </div>
      </aside>
    </div>
  );
}
