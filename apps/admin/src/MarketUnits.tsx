import { useEffect, useMemo, useState } from "react";
import { eegEnd } from "./PlantsBox";

/** Einheit aus der Register-Datei je PLZ (Kurzschlüssel wie in build_mastr_units.py). */
export interface PvUnit {
  n: string;
  s: "b" | "p" | "v";
  d?: string;
  kwp?: number;
  /** Wechselrichterleistung (Nettonennleistung) in kW */
  kw?: number;
  mod?: number;
  art?: string;
  ein?: string;
  ori?: string;
  sp?: 1;
  str?: string;
  hnr?: string;
  ort?: string;
  /** Anlagenbetreiber (ABR…) */
  b?: string;
}
/** Stromspeicher aus der Register-Datei je PLZ; `pv` = gemeinsam registrierte PV-Einheit. */
export interface SpUnit {
  n: string;
  s: "b" | "p" | "v";
  d?: string;
  kw?: number;
  kwh?: number;
  tech?: string;
  kop?: string;
  pv?: string;
}
export interface Shard {
  asOf: string;
  plz: string;
  pv: PvUnit[];
  sp?: SpUnit[];
}

export type UnitFilter = "all" | "storage" | "eeg" | "new";

const FILTERS: [UnitFilter, string][] = [
  ["all", "Alle in Betrieb"],
  ["storage", "mit Speicher"],
  ["eeg", "EEG läuft aus"],
  ["new", "neu (12 Mon.)"],
];
const num = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const date = (d?: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE") : "–");

/** Lädt die Datei der PLZ direkt aus den Admin-Assets (gzip, im Browser entpackt – keine Last im Worker). */
export async function loadShard(plz: string): Promise<Shard | null> {
  const res = await fetch(`/data/mastr/${plz}.json.gz`, { credentials: "same-origin" });
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  let text: string;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder().decode(buf); // schon entpackt ausgeliefert – oder SPA-Fallback (index.html)
  }
  if (!text.startsWith("{")) return null;
  return JSON.parse(text) as Shard;
}

/** Gleiche Regeln wie die Zählung im Skript: nur „in Betrieb“; EEG-Ende ≤ Datenjahr + 2; neu = Inbetriebnahme in den 12 Monaten vor Datenstand. */
export function matchesFilter(u: PvUnit, filter: UnitFilter, asOf: string): boolean {
  if (u.s !== "b") return false;
  const year = Number(asOf.slice(0, 4));
  if (filter === "storage") return u.sp === 1;
  if (filter === "eeg") return !!u.d && Number(u.d.slice(0, 4)) + 20 <= year + 2;
  if (filter === "new") return !!u.d && u.d >= `${year - 1}${asOf.slice(4)}`;
  return true;
}

/** Fenster: Anlagen einer PLZ aus dem Marktstammdatenregister. */
export function MarketUnitsModal(props: { plz: string; place: string | null; filter: UnitFilter; onClose: () => void }) {
  const [shard, setShard] = useState<Shard | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<UnitFilter>(props.filter);
  const [q, setQ] = useState("");

  useEffect(() => {
    loadShard(props.plz)
      .then(setShard)
      .catch(() => setError("Anlagendaten konnten nicht geladen werden."));
  }, [props.plz]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  const units = useMemo(() => {
    if (!shard) return [];
    const needle = q.trim().toLowerCase();
    return shard.pv
      .filter((u) => matchesFilter(u, filter, shard.asOf))
      .filter((u) => !needle || [u.n, u.str, u.ort, u.art].some((v) => v?.toLowerCase().includes(needle)))
      .sort((a, b) => (b.d ?? "").localeCompare(a.d ?? ""));
  }, [shard, filter, q]);
  const counts = useMemo(
    () => (shard ? Object.fromEntries(FILTERS.map(([f]) => [f, shard.pv.filter((u) => matchesFilter(u, f, shard.asOf)).length])) : {}),
    [shard],
  );
  const kwp = units.reduce((s, u) => s + (u.kwp ?? 0), 0);

  return (
    <div className="modal" onClick={props.onClose}>
      <div className="modal-box wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`PV-Anlagen in ${props.plz}`}>
        <div className="row" style={{ alignItems: "center", marginBottom: 8 }}>
          <h2 style={{ margin: 0, flex: 1 }}>
            PV-Anlagen in {props.plz} {props.place ?? ""}
          </h2>
          <button type="button" className="sheet-close" onClick={props.onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}
        {shard === undefined && !error && <p>Lade …</p>}
        {shard === null && (
          <p className="muted">
            Für diese PLZ liegen keine Einzelanlagen vor – sie werden nur für PLZ im Umkreis des Firmensitzes mitgeliefert. Die Zahlen in der Tabelle gelten
            trotzdem.
          </p>
        )}
        {shard && (
          <>
            <div className="row units-filters">
              {FILTERS.map(([f, label]) => (
                <button key={f} type="button" className={filter === f ? "" : "secondary"} onClick={() => setFilter(f)}>
                  {label} ({num.format(counts[f] ?? 0)})
                </button>
              ))}
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen: Straße, Ort, MaStR-Nr. …" aria-label="Anlagen durchsuchen" />
            </div>
            <p className="hint">
              {num.format(units.length)} Anlagen, zusammen {num.format(kwp)} kWp · Datenstand {date(shard.asOf)}. Anschrift nur, wenn im Register veröffentlicht
              (größere Anlagen) – private Kleinanlagen stehen dort ohne Anschrift.
            </p>
            <div className="table-wrap">
              <table className="units-table">
                <thead>
                  <tr>
                    <th>Inbetriebnahme</th>
                    <th>Leistung</th>
                    <th>Speicher</th>
                    <th>EEG-Ende</th>
                    <th>Art</th>
                    <th>Anschrift</th>
                    <th>MaStR-Nr.</th>
                  </tr>
                </thead>
                <tbody>
                  {units.slice(0, 1000).map((u) => {
                    const eeg = eegEnd(u.d);
                    return (
                      <tr key={u.n}>
                        <td>{date(u.d)}</td>
                        <td>{u.kwp != null ? `${num.format(u.kwp)} kWp` : "–"}</td>
                        <td>{u.sp ? "ja" : "–"}</td>
                        <td className={eeg?.soon ? "eeg-soon" : ""}>{eeg ? eeg.year : "–"}</td>
                        <td>{u.art ?? "–"}</td>
                        <td>{u.str ? `${u.str} ${u.hnr ?? ""}${u.ort ? `, ${u.ort}` : ""}` : <span className="muted">nicht veröffentlicht</span>}</td>
                        <td className="mono">{u.n}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {units.length > 1000 && <p className="hint">Es werden die neuesten 1.000 angezeigt – bitte mit der Suche eingrenzen.</p>}
          </>
        )}
      </div>
    </div>
  );
}
