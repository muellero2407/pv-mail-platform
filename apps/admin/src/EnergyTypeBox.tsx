import { ENERGY_FACTORS, ENERGY_STATUS_LABEL, ENERGY_TYPES, type EnergyFactor, type EnergyPersonaStatus } from "@pv/shared";

type Data = {
  scores?: Record<EnergyFactor, number>;
  status?: EnergyPersonaStatus;
  confidence?: number;
};

/**
 * Beratungstyp aus dem Energiekonzept (nur intern, nie im Kundenbericht).
 * Eigenes Modell, angelehnt an vier Verhaltensantriebe – kein Persönlichkeitstest.
 */
export function EnergyTypeBox({ primary, secondary, data, at }: { primary: string | null; secondary: string | null; data: string | null; at: string }) {
  let d: Data = {};
  try {
    d = data ? (JSON.parse(data) as Data) : {};
  } catch {
    d = {};
  }
  const p = ENERGY_FACTORS.includes(primary as EnergyFactor) ? (primary as EnergyFactor) : null;
  const s = ENERGY_FACTORS.includes(secondary as EnergyFactor) ? (secondary as EnergyFactor) : null;
  return (
    <>
      <h3 className="contact-section">
        Beratungstyp <span className="small muted">· aus dem Energiekonzept vom {new Date(at).toLocaleDateString("de-DE")}</span>
      </h3>
      <div className="energy-type">
        {p ? (
          <p>
            <strong>
              {p} – {ENERGY_TYPES[p].name}
            </strong>
            {s && (
              <span className="muted">
                {" "}
                · daneben {s} – {ENERGY_TYPES[s].name}
              </span>
            )}
            <span className="small muted"> ({ENERGY_STATUS_LABEL[d.status ?? "clear"]})</span>
          </p>
        ) : (
          <p className="muted">Kein eindeutiger Typ – {ENERGY_STATUS_LABEL[d.status ?? "insufficient"]}.</p>
        )}
        {p && (
          <p className="small">
            <strong>So beraten:</strong> {ENERGY_TYPES[p].approach}
          </p>
        )}
        {d.scores && (
          <div className="energy-scores">
            {ENERGY_FACTORS.map((f) => (
              <div key={f} className={f === p ? "on" : ""} title={ENERGY_TYPES[f].drive}>
                <span>
                  {f} · {ENERGY_TYPES[f].name.replace(/^Der /, "")}
                </span>
                <div className="bar">
                  <i style={{ width: `${d.scores![f]}%` }} />
                </div>
                <span className="small muted">{d.scores![f]}</span>
              </div>
            ))}
          </div>
        )}
        <p className="small muted">
          Nur für das Team. Eigenes Modell aus den Antworten (60 % Beratungswünsche, 40 % Motive) – kein Persönlichkeitstest. Im Zweifel im Gespräch nachfragen.
        </p>
      </div>
    </>
  );
}
