import { useEffect, useState } from "react";
import { newsletterApi, type AttributionSettings as Settings } from "./newsletter/api";

/** Einstellungen → Auswertung: was als Auftrag zählt und wie lange ein Klick als Ursache gilt. */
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

  return (
    <>
      <h1>Auswertung</h1>
      <p className="muted">
        Legt fest, wie die Statistik Anfragen, Projekte und Aufträge einem Newsletter zuordnet: Ein Ergebnis zählt, wenn der Kontakt vorher in einem Newsletter
        oder einer Automations-Mail echt geklickt hat (Virenscanner zählen nicht). Bei mehreren Klicks zählt der letzte.
      </p>
      <section className="card">
        <h3>Zeitfenster</h3>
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
      <section className="card">
        <h3>Welcher Projektstatus bedeutet „Auftrag“?</h3>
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
                </label>
              ))}
            </div>
          </>
        )}
      </section>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <button type="button" onClick={() => void save()} disabled={busy}>
        {busy ? "Speichern …" : "Speichern"}
      </button>
    </>
  );
}
