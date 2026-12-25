import { useEffect, useState } from "react";
import { loadShard, type PvUnit, type Shard, type SpUnit } from "../MarketUnits";
import { eegEnd } from "../PlantsBox";

/**
 * Registerdatensatz einer Anlage für das Detailfenster der Karte.
 * Lädt die Datei der PLZ (/data/mastr/<plz>.json.gz) – sie hat mehr Angaben als die Kartendatei
 * (genaues Datum, Wechselrichter, Module, Ausrichtung, Betreiber, Speicher).
 */

const shardCache = new Map<string, Promise<Shard | null>>();
function shardFor(plz: string): Promise<Shard | null> {
  let p = shardCache.get(plz);
  if (!p) {
    p = loadShard(plz).catch(() => null);
    shardCache.set(plz, p);
  }
  return p;
}

const num = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });
const dateText = (d?: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE") : "–");
const STATUS: Record<string, string> = { b: "in Betrieb", p: "in Planung", v: "vorübergehend stillgelegt" };

export function UnitRegister(props: { see: string; plz: string }) {
  const [state, setState] = useState<{ pv: PvUnit; sp: SpUnit[]; asOf: string } | null | undefined>(undefined);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState(undefined);
    void shardFor(props.plz).then((sh) => {
      if (!live) return;
      const pv = sh?.pv.find((u) => u.n === props.see);
      setState(pv && sh ? { pv, sp: (sh.sp ?? []).filter((s) => s.pv === props.see), asOf: sh.asOf } : null);
    });
    return () => {
      live = false;
    };
  }, [props.see, props.plz]);

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(text);
      window.setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500);
    });
  };
  const CopyBtn = ({ text }: { text: string }) => (
    <button type="button" className="linklike map-copy" onClick={() => copy(text)} title="In die Zwischenablage kopieren">
      {copied === text ? "✓ kopiert" : "kopieren"}
    </button>
  );

  if (state === undefined) return <p className="muted small">Registerdaten werden geladen …</p>;
  if (state === null)
    return <p className="muted small">Ausführlicher Registerdatensatz nicht gefunden (vermutlich neuer als der Datenstand der PLZ-Dateien).</p>;

  const { pv, sp } = state;
  const eeg = pv.s === "b" ? eegEnd(pv.d) : null;
  const address = pv.str ? `${pv.str}${pv.hnr ? ` ${pv.hnr}` : ""}` : null;
  return (
    <>
      <dl>
        <dt>Registernummer</dt>
        <dd>
          {pv.n} <CopyBtn text={pv.n} />
        </dd>
        {pv.b && (
          <>
            <dt>Betreiber</dt>
            <dd>
              {pv.b} <CopyBtn text={pv.b} />
            </dd>
          </>
        )}
        <dt>Status</dt>
        <dd>{STATUS[pv.s] ?? pv.s}</dd>
        <dt>Inbetriebnahme</dt>
        <dd>{dateText(pv.d)}</dd>
        {eeg && (
          <>
            <dt>EEG</dt>
            <dd>{eeg.label}</dd>
          </>
        )}
        <dt>Leistung</dt>
        <dd>
          {pv.kwp !== undefined ? `${num.format(pv.kwp)} kWp` : "–"}
          {pv.kw !== undefined && <span className="muted"> · Wechselrichter {num.format(pv.kw)} kW</span>}
        </dd>
        {pv.mod !== undefined && (
          <>
            <dt>Module</dt>
            <dd>{num.format(pv.mod)}</dd>
          </>
        )}
        {pv.art && (
          <>
            <dt>Art</dt>
            <dd>{pv.art}</dd>
          </>
        )}
        {pv.ori && (
          <>
            <dt>Ausrichtung</dt>
            <dd>{pv.ori}</dd>
          </>
        )}
        {pv.ein && (
          <>
            <dt>Einspeisung</dt>
            <dd>{pv.ein}</dd>
          </>
        )}
        <dt>Standort</dt>
        <dd>
          {address ? `${address}, ` : ""}
          {pv.ort ?? ""}
          {!address && <span className="muted"> (Straße nicht veröffentlicht)</span>}
        </dd>
        <dt>Speicher</dt>
        <dd>
          {sp.length === 0
            ? pv.sp
              ? "ja (Einzelheiten nicht im Datensatz)"
              : "nein"
            : sp.map((s) => (
                <div key={s.n}>
                  {s.kwh !== undefined ? `${num.format(s.kwh)} kWh` : "?"}
                  {s.kw !== undefined ? ` · ${num.format(s.kw)} kW` : ""}
                  {s.tech ? ` · ${s.tech}` : ""}
                  <div className="muted small">
                    {s.n} · seit {dateText(s.d)}
                  </div>
                </div>
              ))}
        </dd>
      </dl>
      <p className="muted small">Marktstammdatenregister, Stand {dateText(state.asOf)}.</p>
    </>
  );
}
