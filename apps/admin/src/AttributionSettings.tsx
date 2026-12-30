import { useEffect, useState } from "react";
import { newsletterApi, type AttributionSettings as Settings } from "./newsletter/api";

/** Einstellungen → „Was zählt als Auftrag?“: Auftragsstatus und wie lange ein Klick als Ursache gilt. */
export function AttributionSettings() {
  const [s, setS] = useState<Settings | null>(null);
  const [statuses, setStatuses] = useState<{ id: string; name: string }[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    newsletterApi
      .attribution()
      .then((r) => {
        setS(r.settings);
        setStatuses(r.statuses);
      })
      .catch(() => setMsg({ kind: "error", text: "Einstellungen konnten nicht geladen werden." }));
  }, []);

  if (!s) return <p className={msg ? "msg error" : ""}>{msg?.text ?? "Lade …"}</p>;

  const toggle = (id: string) =>
    setS({ ...s, orderStatusIds: s.orderStatusIds.includes(id) ? s.orderStatusIds.filter((x) => x !== id) : [...s.orderStatusIds, id] });
  const needle = filter.trim().toLowerCase();
  const shown = statuses.filter((x) => !needle || x.name.toLowerCase().includes(needle) || s.orderStatusIds.includes(x.id));

  async function save() {
    setBusy(true);
    try {
      const r = await newsletterApi.saveAttribution(s!);
      setS(r.settings);
      setMsg({ kind: "ok", text: "Gespeichert. Die Auswertung rechnet ab sofort mit diesen Einstellungen (auch für frühere Newsletter)." });
    } catch {
      setMsg({ kind: "error", text: "Speichern fehlgeschlagen." });
    } finally {
      setBusy(false);
    }
  }

  // Offen klingende Status, die als Auftrag angehakt sind (z. B. „Angebot verschickt“) – häufiges Versehen
  const ORDER_NAME = /(won|gewonnen|auftrag|beauftragt|bestellt|montage|installiert|abgeschlossen|fertig|erledigt|in betrieb|abgerechnet|rechnung|bezahlt)/i;
  const suspicious = statuses.filter((x) => s.orderStatusIds.includes(x.id) && !ORDER_NAME.test(x.name));
  const allChecked = statuses.length > 1 && statuses.every((x) => s.orderStatusIds.includes(x.id));

  return (
    <>
      <h1>Was zählt als Auftrag?</h1>
      <p className="muted">
        Haken Sie nur Photovate-Status an, die bedeuten: <strong>Der Kunde hat beauftragt.</strong> Diese Einstellung wirkt an mehreren Stellen:
      </p>
      <ul className="impact-list">
        <li>
          <span>Offene Angebote</span>
          <span className="muted">Projekte mit Auftragsstatus gelten nicht mehr als offen</span>
        </li>
        <li>
          <span>Kontakt gilt als „Kunde“</span>
          <span className="muted">Lebenszyklus, Zielgruppen, Automationen</span>
        </li>
        <li>
          <span>Newsletter- und Werbe-Auswertung</span>
          <span className="muted">Spalte „Aufträge“ und Umsatz</span>
        </li>
        <li>
          <span>Conversions an Google und Meta</span>
          <span className="muted">Stufe „Auftrag“</span>
        </li>
      </ul>
      <section className="card">
        <h3>Welcher Projektstatus bedeutet „Auftrag“?</h3>
        {allChecked ? (
          <p className="msg error">
            <strong>Bitte prüfen:</strong> Alle Status sind angehakt. Dann gilt jedes Projekt als Auftrag – „Offene Angebote“ bleibt leer und die Auswertung zählt zu viele
            Aufträge.
          </p>
        ) : suspicious.length > 0 ? (
          <p className="msg warn">
            <strong>Bitte prüfen:</strong> {suspicious.map((x) => `„${x.name}“`).join(", ")} {suspicious.length === 1 ? "klingt" : "klingen"} nicht nach Auftrag. Diese
            Projekte fehlen dadurch in „Offene Angebote“ und werden als Auftrag gezählt.
          </p>
        ) : s.orderStatusIds.length > 0 ? (
          <p className="msg ok">✓ Sieht stimmig aus.</p>
        ) : null}
        <p className="hint">
          Status aus Photovate. Ein Projekt zählt als Auftrag, sobald es einen der gewählten Status erreicht. Der Betrag kommt aus dem Projektbetrag in Photovate.
          {s.orderStatusIds.length === 0 && <strong> Noch nichts gewählt – Aufträge werden bisher nicht gezählt.</strong>}
        </p>
        {statuses.length === 0 ? (
          <p className="hint">Noch keine Status aus Photovate bekannt (erscheinen nach dem ersten Abgleich).</p>
        ) : (
          <>
            {statuses.length > 12 && <input type="search" placeholder="Status suchen …" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ maxWidth: 320, marginBottom: 8 }} />}
            <div className="check-columns">
              {shown.map((x) => (
                <label key={x.id} className="check-inline">
                  <input type="checkbox" checked={s.orderStatusIds.includes(x.id)} onChange={() => toggle(x.id)} /> {x.name}
                  {/^(won|gewonnen)$/i.test(x.name.trim()) && <span className="badge ok" style={{ marginLeft: 6 }}>empfohlen</span>}
                </label>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="card">
        <h3>Zeitfenster für die Auswertung</h3>
        <p className="hint">
          Ein Ergebnis zählt für einen Newsletter, wenn der Kontakt vorher in einem Newsletter oder einer Automations-Mail echt geklickt hat (Virenscanner zählen nicht).
          Bei mehreren Klicks zählt der letzte.
        </p>
        <div className="row wrap">
          <label>
            Anfragen bis … Tage nach dem Klick
            <input type="number" min={1} max={365} value={s.leadDays} onChange={(e) => setS({ ...s, leadDays: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) })} />
          </label>
          <label>
            Projekte und Aufträge bis … Tage nach dem Klick
            <input type="number" min={1} max={365} value={s.dealDays} onChange={(e) => setS({ ...s, dealDays: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) })} />
          </label>
        </div>
      </section>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <button type="button" onClick={() => void save()} disabled={busy}>
        {busy ? "Speichern …" : "Speichern"}
      </button>
    </>
  );
}
