import { useEffect, useState } from "react";
import { request } from "./api";

interface GeoData {
  origin: { plz: string; place: string; district: string; state: string } | null;
  rings: { km25: number; km50: number; km100: number; known: number; unknown: number; subscribed50: number };
  districts: { name: string; state: string; n: number; subscribed: number; km: number | null }[];
  pending: number;
  attribution: string;
}

const num = new Intl.NumberFormat("de-DE");

/** Einstellungen → Umkreis & Regionen. */
export function GeoSettings() {
  const [data, setData] = useState<GeoData | null>(null);
  const [plz, setPlz] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    request<GeoData>("/api/admin/geo")
      .then((d) => {
        setData(d);
        setPlz((p) => p || d.origin?.plz || "");
      })
      .catch(() => setMsg({ kind: "error", text: "Daten konnten nicht geladen werden." }));
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await request("/api/admin/geo", { method: "PUT", body: JSON.stringify({ originPostalCode: plz.trim() }) });
      setMsg({ kind: "ok", text: "Gespeichert. Die Entfernungen werden in den nächsten Minuten neu berechnet." });
      await load();
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({ kind: "error", text: code === "unknown_postal_code" ? "Diese Postleitzahl ist nicht bekannt." : "Bitte eine fünfstellige deutsche Postleitzahl eingeben." });
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p>{msg?.text ?? "Lade …"}</p>;
  const r = data.rings;
  return (
    <>
      <h1>Umkreis & Regionen</h1>
      <p className="muted">
        Aus der Postleitzahl jedes Kontakts ermittelt das Cockpit Landkreis, Bundesland und die Entfernung (Luftlinie) zum Firmensitz. Nutzbar in Zielgruppen
        und Automationen („Im Umkreis von“, „Landkreis / kreisfreie Stadt“). Es werden keine Daten an Dritte übertragen – die PLZ-Liste liegt in der eigenen
        Datenbank.
      </p>

      <section className="card">
        <h2>Firmensitz</h2>
        <form
          className="row"
          style={{ alignItems: "center", flexWrap: "wrap" }}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="geo-plz">
            PLZ
            <input value={plz} onChange={(e) => setPlz(e.target.value)} inputMode="numeric" maxLength={5} pattern="\d{5}" aria-label="PLZ des Firmensitzes" />
          </label>
          <button type="submit" disabled={busy || plz.trim() === data.origin?.plz}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
          {data.origin && (
            <span className="muted">
              {data.origin.place} · {data.origin.district} · {data.origin.state}
            </span>
          )}
          {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
        </form>
        {data.pending > 0 && <p className="hint">{num.format(data.pending)} Kontakt(e) werden gerade (neu) berechnet …</p>}
      </section>

      <section className="card">
        <h2>Kontakte im Umkreis</h2>
        <div className="kpis">
          <div className="kpi">
            <div className="kpi-value">{num.format(r.km25)}</div>
            <div className="kpi-label">bis 25 km</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(r.km50)}</div>
            <div className="kpi-label">bis 50 km</div>
            <div className="kpi-sub muted">{num.format(r.subscribed50)} davon Abonnenten</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(r.km100)}</div>
            <div className="kpi-label">bis 100 km</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(r.unknown)}</div>
            <div className="kpi-label">ohne deutsche PLZ</div>
            <div className="kpi-sub muted">keine Zuordnung möglich</div>
          </div>
        </div>
        {data.districts.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Landkreis / Stadt</th>
                <th>Bundesland</th>
                <th>Kontakte</th>
                <th>Abonnenten</th>
                <th>Ø Entfernung</th>
              </tr>
            </thead>
            <tbody>
              {data.districts.map((d) => (
                <tr key={d.name}>
                  <td>{d.name}</td>
                  <td>{d.state}</td>
                  <td>{num.format(d.n)}</td>
                  <td>{num.format(d.subscribed)}</td>
                  <td>{d.km !== null ? `${num.format(d.km)} km` : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">Entfernung = Luftlinie zwischen den Mittelpunkten der PLZ-Gebiete (Richtwert, keine Fahrstrecke).</p>
      </section>
      <p className="small muted">{data.attribution}</p>
    </>
  );
}
