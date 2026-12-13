import { useCallback, useEffect, useState } from "react";
import { newsletterApi, type CampaignStats } from "./api";
import { fmtBerlin } from "./Sending";

export const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 1000) / 10} %`.replace(".", ",") : "–");

function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    const path = x.pathname === "/" ? "" : x.pathname;
    const s = `${x.host.replace(/^www\./, "")}${path}`;
    return s.length > 48 ? `${s.slice(0, 46)}…` : s;
  } catch {
    return u;
  }
}

/** Statistik eines versendeten Newsletters (rechte Spalte im Editor). */
export function CampaignStatsPanel({ campaignId }: { campaignId: string }) {
  const [s, setS] = useState<CampaignStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    newsletterApi
      .stats(campaignId)
      .then((r) => {
        setS(r.stats);
        setError(null);
      })
      .catch(() => setError("Statistik konnte nicht geladen werden."))
      .finally(() => setLoading(false));
  }, [campaignId]);
  useEffect(() => {
    load();
  }, [load]);

  if (!s) return <p className="hint">{error ?? "Statistik wird geladen …"}</p>;
  const links = s.links.filter((l) => !/\/f\/social\//.test(l.url));
  const maxClicks = Math.max(1, ...links.map((l) => l.uniqueClicks));
  return (
    <div className="nl-stats">
      <div className="row" style={{ alignItems: "center" }}>
        <h3 style={{ flex: 1 }}>Statistik</h3>
        <button type="button" className="secondary small-button" onClick={load} disabled={loading}>
          {loading ? "…" : "Aktualisieren"}
        </button>
      </div>
      <div className="stat-grid">
        <Stat label="Erreicht" value={s.reached} />
        <Stat label="Geöffnet" value={s.opened} sub={pct(s.opened, s.reached)} />
        <Stat label="Geklickt" value={s.clicked} sub={pct(s.clicked, s.reached)} />
        <Stat label="Klickrate der Öffner" value={pct(s.clicked, s.opened)} />
        <Stat label="Abgemeldet" value={s.unsubscribed} sub={pct(s.unsubscribed, s.reached)} warn={s.unsubscribed > 0} />
        <Stat label="Unzustellbar" value={s.bounced + s.complained} sub={s.complained ? `${s.complained} Beschwerde(n)` : undefined} warn={s.bounced + s.complained > 0} />
      </div>
      {(s.autoOpenedOnly > 0 || s.scannerOnly > 0) && (
        <p className="hint">
          Herausgerechnet:{" "}
          {s.autoOpenedOnly > 0 && <>{s.autoOpenedOnly} automatische Öffnung(en) (z. B. Apple Mail lädt Bilder vorab)</>}
          {s.autoOpenedOnly > 0 && s.scannerOnly > 0 && ", "}
          {s.scannerOnly > 0 && <>{s.scannerOnly} Klick(s) von Virenscannern</>}.
        </p>
      )}
      <p className="hint">
        Öffnungen sind ein Richtwert: Viele Programme laden Bilder erst auf Wunsch. Klicks sind verlässlicher.
        {s.lastActivityAt && <> Letzte Aktivität: {fmtBerlin(s.lastActivityAt)}.</>}
      </p>

      <h4>Links</h4>
      {links.length === 0 ? (
        <p className="hint">Keine messbaren Links (bei Newslettern, die vor der Statistik-Funktion versendet wurden, gibt es keine Daten).</p>
      ) : (
        <ul className="link-stats">
          {links.map((l) => (
            <li key={l.idx}>
              <div className="link-stats-head">
                <span className="link-stats-label" title={l.url}>
                  {l.label || shortUrl(l.url)}
                </span>
                <strong>{l.uniqueClicks}</strong>
              </div>
              <div className="link-stats-bar">
                <div style={{ width: `${(l.uniqueClicks / maxClicks) * 100}%` }} />
              </div>
              <div className="hint">
                <a href={l.url} target="_blank" rel="noreferrer">
                  {shortUrl(l.url)}
                </a>
                {l.clicks > l.uniqueClicks && <> · {l.clicks} Klicks insgesamt</>}
                {l.interest && <> · Interesse: {l.interest}</>}
              </div>
            </li>
          ))}
        </ul>
      )}

      {s.interests.length > 0 && (
        <>
          <h4>Neue Interessen</h4>
          <ul className="plain">
            {s.interests.map((i) => (
              <li key={i.interest}>
                <span className="badge ok">Interesse: {i.interest}</span> {i.contacts} Kontakt(e)
              </li>
            ))}
          </ul>
          <p className="hint">Unter Zielgruppen → „Eigenes Merkmal“ auswählbar.</p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub, warn }: { label: string; value: number | string; sub?: string; warn?: boolean }) {
  return (
    <div className={`stat${warn ? " warn" : ""}`}>
      <div className="stat-value">{typeof value === "number" ? value.toLocaleString("de-DE") : value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
