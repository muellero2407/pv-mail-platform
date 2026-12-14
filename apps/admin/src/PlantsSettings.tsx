import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { marketLine, type Market } from "./PlantsBox";
import { MarketUnitsModal, type UnitFilter } from "./MarketUnits";
import { PlantSuggestions, type Suggestion } from "./PlantSuggestions";
import { OperatorImport } from "./OperatorImport";
import { RegistrationUpload } from "./RegistrationUpload";

interface Overview {
  data: { asOf: string; originPostalCode: string; radiusKm: number; shards: number; unitsWithAddress: number } | null;
  counts: { linked: number; suggested: number; with_storage: number; to_check: number };
  markets: (Market & { plz: string; place: string | null; contacts: number; subscribed: number })[];
  attribution: string;
}

const num = new Intl.NumberFormat("de-DE");

/** Einstellungen → PV-Anlagen (Register). */
export function PlantsSettings() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<{ checked: number; found: number } | null>(null);
  const stop = useRef(false);
  const [units, setUnits] = useState<{ plz: string; place: string | null; filter: UnitFilter } | null>(null);

  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const load = () =>
    Promise.all([request<Overview>("/api/admin/mastr"), request<{ items: Suggestion[] }>("/api/admin/mastr/suggestions")])
      .then(([o, s]) => {
        setData(o);
        setSuggestions(s.items);
      })
      .catch(() => setError("Daten konnten nicht geladen werden."));
  useEffect(() => {
    void load();
    return () => {
      stop.current = true;
    };
  }, []);

  async function matchAll() {
    stop.current = false;
    let checked = 0;
    let found = 0;
    setRun({ checked, found });
    try {
      for (let i = 0; i < 5000 && !stop.current; i++) {
        const r = await request<{ done: boolean; checked?: number; found?: number }>("/api/admin/mastr/match-step", { method: "POST", body: "{}" });
        if (r.done) break;
        checked += r.checked ?? 0;
        found += r.found ?? 0;
        setRun({ checked, found });
      }
    } catch {
      setError("Abgleich unterbrochen – bitte erneut starten (bereits geprüfte Kontakte werden übersprungen).");
    }
    setRun(null);
    await load();
  }

  const unitLink = (m: { plz: string; place: string | null }, filter: UnitFilter, label: string) => (
    <button type="button" className="linklike" title="Anlagen aus dem Register anzeigen" onClick={() => setUnits({ plz: m.plz, place: m.place, filter })}>
      {label}
    </button>
  );

  if (!data) return <p>{error ?? "Lade …"}</p>;
  const k = data.counts;
  return (
    <>
      <h1>PV-Anlagen (Register)</h1>
      <p className="muted">
        Daten aus dem Marktstammdatenregister der Bundesnetzagentur: Leistung, Inbetriebnahme, Speicher und Ende der EEG-Vergütung. Anlagen von Firmen und
        größere Anlagen stehen dort mit Anschrift und werden über die Anschrift vorgeschlagen (das Team bestätigt im Kontaktfenster). Private Kleinanlagen
        stehen ohne Anschrift im Register – sie lassen sich nur über die MaStR-Nummer zuordnen, z. B. bei eigenen Kunden aus der Netzanmeldung. Zusätzlich
        zeigt das Cockpit Marktzahlen je PLZ (ohne Bezug zu Personen).
      </p>

      <section className="card">
        <h2>Zuordnung</h2>
        {!data.data ? (
          <p className="msg warn">Die Registerdaten sind noch nicht eingespielt.</p>
        ) : (
          <p className="small muted">
            Datenstand {new Date(data.data.asOf).toLocaleDateString("de-DE")} · Anlagendetails für {num.format(data.data.shards)} PLZ im Umkreis von{" "}
            {num.format(data.data.radiusKm)} km um {data.data.originPostalCode} · davon {num.format(data.data.unitsWithAddress)} Anlagen mit veröffentlichter
            Anschrift · Marktzahlen für ganz Deutschland.
          </p>
        )}
        <div className="kpis">
          <div className="kpi">
            <div className="kpi-value">{k.linked ? <a href="#/kontakte?plants=linked">{num.format(k.linked)}</a> : 0}</div>
            <div className="kpi-label">Kontakte mit Anlage</div>
            <div className="kpi-sub muted">{num.format(k.with_storage)} davon mit Speicher</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{k.suggested ? <button type="button" className="linklike" onClick={() => document.getElementById("plant-suggestions")?.scrollIntoView({ behavior: "smooth" })}>
                  {num.format(k.suggested)}
                </button> : 0}</div>
            <div className="kpi-label">Vorschläge offen</div>
            <div className="kpi-sub muted">Liste unten bzw. im Kontaktfenster</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(k.to_check)}</div>
            <div className="kpi-label">Anschriften noch nicht abgeglichen</div>
          </div>
        </div>
        {data.data && (
          <div className="row" style={{ alignItems: "center" }}>
            {run ? (
              <>
                <span>
                  Abgleich läuft … {num.format(run.checked)} Kontakte geprüft, {num.format(run.found)} Treffer
                </span>
                <button type="button" className="secondary" onClick={() => (stop.current = true)}>
                  Anhalten
                </button>
              </>
            ) : (
              <button type="button" disabled={!k.to_check} onClick={() => void matchAll()}>
                Anschriften jetzt abgleichen
              </button>
            )}
          </div>
        )}
        {error && <p className="msg error">{error}</p>}
        <p className="hint">Neue Kontakte werden beim Öffnen des Kontaktfensters automatisch abgeglichen. Die Seite muss während des Abgleichs geöffnet bleiben.</p>
      </section>

      <RegistrationUpload onChanged={() => void load()} />
      <OperatorImport onChanged={() => void load()} />

      {k.suggested > 0 && (
        <section className="card" id="plant-suggestions">
          <h2>Offene Vorschläge ({num.format(k.suggested)} Kontakte)</h2>
          <p className="hint">
            An der Anschrift dieser Kontakte ist im Register eine Anlage gemeldet. Bitte prüfen: Gehört sie zum Kontakt (z. B. eigenes Dach oder eigene
            Firma)? Bei Mehrfamilienhäusern, Gewerbehöfen oder Vermietung oft „Nicht zugehörig“. Abgelehnte Anlagen werden nicht erneut vorgeschlagen.
          </p>
          <PlantSuggestions items={suggestions} onChanged={() => void load()} />
        </section>
      )}

      <section className="card">
        <h2>Markt in den PLZ Ihrer Kontakte</h2>
        {!data.markets.length ? (
          <p className="muted">Noch keine Daten.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>PLZ / Ort</th>
                <th>Kontakte</th>
                <th>PV-Anlagen</th>
                <th>mit Speicher</th>
                <th>EEG läuft aus</th>
                <th>neu (12 Mon.)</th>
              </tr>
            </thead>
            <tbody>
              {data.markets.map((m) => (
                <tr key={m.plz} title={marketLine(m)}>
                  <td>
                    {m.plz} {m.place ?? ""}
                  </td>
                  <td>
                    <a href={`#/kontakte?plz=${m.plz}&plzName=${encodeURIComponent(`${m.plz} ${m.place ?? ""}`.trim())}`} title="Kontakte in dieser PLZ anzeigen">
                      {num.format(m.contacts)}
                    </a>
                  </td>
                  <td>{unitLink(m, "all", num.format(m.pv_units))}</td>
                  <td>{m.pv_units ? unitLink(m, "storage", `${Math.round((m.pv_with_storage * 100) / m.pv_units)} %`) : "–"}</td>
                  <td>{unitLink(m, "eeg", num.format(m.pv_eeg_ended + m.pv_eeg_ending))}</td>
                  <td>{unitLink(m, "new", num.format(m.pv_new_12m))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">
          Zahlen anklicken: Kontaktzahl → Kontaktliste der PLZ, Anlagenzahlen → Anlagen aus dem Register (nur PLZ im Umkreis des Firmensitzes).
          „EEG läuft aus“ = Anlagen, deren Vergütung bereits ausgelaufen ist oder in den nächsten zwei Jahren endet – interessant für Speicher und Eigenverbrauch.
          In Zielgruppen: „PLZ: Speicherquote unter“ und „PLZ: Anlagen mit auslaufender EEG-Vergütung“.
        </p>
      </section>
      <p className="small muted">{data.attribution}</p>
      {units && <MarketUnitsModal {...units} onClose={() => setUnits(null)} />}
    </>
  );
}
