import { useEffect, useState } from "react";
import { workspaceApi, type SetupItem } from "./api";

/** Wohin der Knopf „Öffnen“ führt (Regionen liegen im Bereich Markt). */
export const setupHref = (section: string) => (section === "regionen" ? "#/markt/regionen" : `#/einstellungen/${section}`);

const SIGN: Record<SetupItem["state"], [string, string, string]> = {
  ok: ["✓", "ok", "erledigt"],
  wait: ["…", "wait", "wartet"],
  missing: ["!", "missing", "fehlt"],
  manual: ["?", "manual", "offen"],
};

/** Einstellungen → Einrichtung: alle einmaligen Schritte mit Ampel und Weg zur Anleitung. */
export function SetupSettings() {
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    workspaceApi
      .setup()
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  async function mark(id: string, done: boolean) {
    setBusy(id);
    try {
      setItems((await workspaceApi.markSetup(id, done)).items);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="msg error">Fehler: {error}</p>;
  if (!items) return <p>Lade …</p>;
  const open = items.filter((i) => i.state !== "ok");
  const done = items.filter((i) => i.state === "ok");
  const essentialOpen = open.filter((i) => i.essential);
  const optionalOpen = open.filter((i) => !i.essential);

  const row = (i: SetupItem) => {
    const [sign, cls, label] = SIGN[i.state];
    return (
      <li key={i.id} className="setup-row">
        <span className={`setup-amp ${cls}`} title={label} aria-label={label}>
          {sign}
        </span>
        <div className="setup-text">
          <b>{i.title}</b>
          <span className="muted small">{i.detail}</span>
        </div>
        <div className="setup-actions">
          {i.manual && i.state === "manual" && (
            <button type="button" className="secondary" disabled={busy === i.id} onClick={() => void mark(i.id, true)}>
              Erledigt
            </button>
          )}
          {i.manual && i.state === "ok" && i.detail.startsWith("Als erledigt markiert") && (
            <button type="button" className="secondary" disabled={busy === i.id} onClick={() => void mark(i.id, false)}>
              Doch nicht erledigt
            </button>
          )}
          <a className="button secondary-link" href={setupHref(i.section)}>
            {i.state === "ok" ? "Ansehen" : "Anleitung"}
          </a>
        </div>
      </li>
    );
  };

  return (
    <div className="setup-page">
      <h1>Einrichtung</h1>
      <p className="muted">
        Alle einmaligen Schritte an einer Stelle. Was das Cockpit selbst prüfen kann, wird automatisch abgehakt; Schritte auf der Website oder
        bei anderen Anbietern haken Sie nach dem Einrichten mit „Erledigt“ ab.
      </p>
      {!open.length && <p className="msg ok">✓ Alles eingerichtet.</p>}
      {essentialOpen.length > 0 && (
        <section className="card">
          <h2>Wichtig für den Betrieb</h2>
          <ul className="setup-list">{essentialOpen.map(row)}</ul>
        </section>
      )}
      {optionalOpen.length > 0 && (
        <section className="card">
          <h2>Optional – bei Bedarf</h2>
          <ul className="setup-list">{optionalOpen.map(row)}</ul>
        </section>
      )}
      <section className="card">
        <h2>
          Erledigt <span className="badge ok">{done.length}</span>{" "}
          <button type="button" className="secondary" onClick={() => setShowDone((v) => !v)} style={{ marginLeft: 8 }}>
            {showDone ? "Ausblenden" : "Anzeigen"}
          </button>
        </h2>
        {showDone && <ul className="setup-list">{done.map(row)}</ul>}
      </section>
    </div>
  );
}
