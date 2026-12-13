import { useEffect, useState } from "react";
import { request } from "./api";

interface InterestData {
  items: string[];
  counts: Record<string, number>;
  defaults: string[];
  max: number;
}

const ERR: Record<string, string> = {
  duplicate: "Ein Interesse steht doppelt in der Liste.",
  too_many: "Zu viele Einträge (höchstens 30).",
  invalid: "Ungültige Eingabe.",
};

/** Einstellungen → Interessen: feste Auswahl für „Interesse bei Klick“ im Newsletter-Editor. */
export function InterestsSettings() {
  const [data, setData] = useState<InterestData | null>(null);
  const [items, setItems] = useState<string[]>([]);
  const [newItem, setNewItem] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    request<InterestData>("/api/admin/interests")
      .then((d) => {
        setData(d);
        setItems(d.items);
      })
      .catch(() => setMsg({ kind: "error", text: "Liste konnte nicht geladen werden." }));
  useEffect(() => {
    void load();
  }, []);

  const dirty = !!data && JSON.stringify(items) !== JSON.stringify(data.items);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ items: string[] }>("/api/admin/interests", { method: "PUT", body: JSON.stringify({ items }) });
      setItems(r.items);
      setData((d) => (d ? { ...d, items: r.items } : d));
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({ kind: "error", text: ERR[code] ?? "Speichern fehlgeschlagen." });
    } finally {
      setBusy(false);
    }
  }

  function add() {
    const v = newItem.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!v) return;
    if (items.some((i) => i.toLocaleLowerCase("de-DE") === v.toLocaleLowerCase("de-DE"))) {
      setMsg({ kind: "error", text: `„${v}“ steht schon in der Liste.` });
      return;
    }
    setItems([...items, v]);
    setNewItem("");
    setMsg(null);
  }

  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setItems(next);
  };

  if (!data) return <p>{msg?.text ?? "Lade …"}</p>;
  const orphaned = Object.entries(data.counts).filter(([name]) => !items.includes(name));
  return (
    <>
      <h1>Interessen</h1>
      <p className="muted">
        Diese Interessen stehen im Newsletter-Editor bei Buttons und Bildern zur Auswahl („Interesse bei Klick“). Wer klickt, bekommt beim Kontakt das
        Merkmal „Interesse: …“ – nutzbar in Zielgruppen und später in Automationen.
      </p>
      <section className="card">
        <ul className="interest-list">
          {items.map((it, i) => (
            <li key={it}>
              <span className="interest-name">{it}</span>
              <span className="small muted">{data.counts[it] ? `${data.counts[it]} Kontakt(e)` : "noch niemand"}</span>
              <button type="button" className="secondary small-button" onClick={() => move(i, -1)} disabled={i === 0} title="nach oben">
                ↑
              </button>
              <button type="button" className="secondary small-button" onClick={() => move(i, 1)} disabled={i === items.length - 1} title="nach unten">
                ↓
              </button>
              <button
                type="button"
                className="secondary small-button danger"
                onClick={() => setItems(items.filter((x) => x !== it))}
                title="Aus der Auswahl entfernen"
              >
                Entfernen
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="muted">Keine Interessen – im Editor gibt es dann keine Auswahl.</li>}
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="Neues Interesse, z. B. Balkonkraftwerk" maxLength={60} />
          <button type="submit" className="secondary" disabled={!newItem.trim() || items.length >= data.max}>
            Hinzufügen
          </button>
        </form>
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <button type="button" onClick={() => void save()} disabled={!dirty || busy}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
          {dirty && (
            <button type="button" className="secondary" onClick={() => setItems(data.items)}>
              Verwerfen
            </button>
          )}
          {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
        </div>
        <p className="hint">
          Entfernen nimmt das Interesse nur aus der Auswahl; Kontakte behalten ihr Merkmal und bereits gestaltete Newsletter behalten ihre Einstellung.
          Umbenennen = neues Interesse anlegen und das alte entfernen (bisherige Merkmale bleiben unter dem alten Namen).
        </p>
      </section>
      {orphaned.length > 0 && (
        <section className="card">
          <h2>Merkmale außerhalb der Auswahl</h2>
          <ul className="plain">
            {orphaned.map(([name, n]) => (
              <li key={name}>
                Interesse: {name} <span className="small muted">· {n} Kontakt(e)</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
