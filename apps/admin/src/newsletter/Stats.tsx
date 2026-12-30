import { useCallback, useEffect, useState } from "react";
import { ContactModal } from "../ContactsPage";
import { newsletterApi, type Breakdown, type CampaignImpact, type CampaignStats, type PersonRow } from "./api";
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

  const [showMap, setShowMap] = useState(false);
  const [people, setPeople] = useState<{ filter: string; title: string } | null>(null);
  if (!s) return <p className="hint">{error ?? "Statistik wird geladen …"}</p>;
  if (s.tracked === false)
    return (
      <div className="nl-stats">
        <h3>Statistik</h3>
        <p className="msg warn">
          Für diesen Newsletter gibt es <strong>keine Öffnungs- und Klickdaten</strong>: Er wurde verschickt, bevor die Messung eingeführt war (13.12.2026).
          Erreicht: {s.reached.toLocaleString("de-DE")}
          {s.unsubscribed > 0 && <>, abgemeldet: {s.unsubscribed}</>}
          {s.bounced > 0 && <>, unzustellbar: {s.bounced}</>}.
        </p>
      </div>
    );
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
        <Stat label="Erreicht" value={s.reached} onClick={s.reached ? () => setPeople({ filter: "reached", title: "Erreicht" }) : undefined} />
        <Stat label="Geöffnet" value={s.opened} sub={pct(s.opened, s.reached)} onClick={s.opened ? () => setPeople({ filter: "opened", title: "Geöffnet" }) : undefined} />
        <Stat label="Geklickt" value={s.clicked} sub={pct(s.clicked, s.reached)} onClick={s.clicked ? () => setPeople({ filter: "clicked", title: "Geklickt" }) : undefined} />
        <Stat label="Klickrate der Öffner" value={pct(s.clicked, s.opened)} />
        <Stat
          label="Abgemeldet"
          value={s.unsubscribed}
          sub={pct(s.unsubscribed, s.reached)}
          warn={s.unsubscribed > 0}
          onClick={s.unsubscribed ? () => setPeople({ filter: "unsubscribed", title: "Abgemeldet" }) : undefined}
        />
        <Stat
          label="Unzustellbar"
          value={s.bounced + s.complained}
          sub={s.complained ? `${s.complained} Beschwerde(n)` : undefined}
          warn={s.bounced + s.complained > 0}
          onClick={s.bounced + s.complained ? () => setPeople({ filter: "bounced", title: "Unzustellbar / Beschwerde" }) : undefined}
        />
      </div>
      {s.reached > 0 && <p className="hint" style={{ marginTop: 0 }}>Zahl anklicken → Liste der Personen.</p>}
      {people && <PeopleModal campaignId={campaignId} filter={people.filter} title={people.title} links={s.links} onClose={() => setPeople(null)} />}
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

      {s.impact && <ImpactBlock impact={s.impact} />}

      {s.timeline && s.timeline.start && <TimelineBlock t={s.timeline} />}

      {s.devices && s.devices.length > 0 && <BreakdownBlock title="Geräte" rows={s.devices} labels={DEVICE} />}
      {s.clients && s.clients.length > 0 && <BreakdownBlock title="E-Mail-Programme" rows={s.clients} labels={CLIENT} />}
      {s.os && s.os.length > 0 && <BreakdownBlock title="Betriebssysteme" rows={s.os} labels={OS} />}
      {s.regions && s.regions.length > 0 && <BreakdownBlock title="Regionen" rows={s.regions} labels={{}} format={regionName} />}
      {s.providers && s.providers.length > 0 && (
        <>
          <h4>Postfach-Anbieter</h4>
          <table className="mini-table">
            <thead>
              <tr>
                <th>Anbieter</th>
                <th>Erreicht</th>
                <th>Geöffnet</th>
                <th>Geklickt</th>
              </tr>
            </thead>
            <tbody>
              {s.providers.map((p) => (
                <tr key={p.key}>
                  <td>{p.key}</td>
                  <td>{p.sent}</td>
                  <td>{pct(p.opened, p.sent)}</td>
                  <td>{pct(p.clicked, p.sent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">Hohe Abweichungen bei einem Anbieter deuten auf Spam-Ordner oder Bildsperren hin.</p>
        </>
      )}

      <div className="row" style={{ alignItems: "center", marginTop: 14 }}>
        <h4 style={{ flex: 1, margin: 0 }}>Links</h4>
        {links.length > 0 && (
          <button type="button" className="secondary small-button" onClick={() => setShowMap(true)}>
            Klick-Karte
          </button>
        )}
      </div>
      {showMap && <ClickMap campaignId={campaignId} links={links} onClose={() => setShowMap(false)} />}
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
                {l.uniqueClicks > 0 ? (
                  <button type="button" className="linklike" title="Wer hat diesen Link geklickt?" onClick={() => setPeople({ filter: `link:${l.idx}`, title: `Link: ${l.label || shortUrl(l.url)}` })}>
                    <strong>{l.uniqueClicks}</strong>
                  </button>
                ) : (
                  <strong>0</strong>
                )}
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

function Stat({ label, value, sub, warn, onClick }: { label: string; value: number | string; sub?: string; warn?: boolean; onClick?: () => void }) {
  const inner = (
    <>
      <div className="stat-value">{typeof value === "number" ? value.toLocaleString("de-DE") : value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </>
  );
  return onClick ? (
    <button type="button" className={`stat stat-click${warn ? " warn" : ""}`} onClick={onClick} title="Personen anzeigen">
      {inner}
    </button>
  ) : (
    <div className={`stat${warn ? " warn" : ""}`}>{inner}</div>
  );
}

const dt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";

/** Liste der Personen hinter einer Kennzahl, mit Suche und CSV-Export. */
function PeopleModal({ campaignId, filter, title, links, onClose }: { campaignId: string; filter: string; title: string; links: CampaignStats["links"]; onClose: () => void }) {
  const [rows, setRows] = useState<PersonRow[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [contact, setContact] = useState<string | null>(null);
  useEffect(() => {
    newsletterApi
      .people(campaignId, filter)
      .then((r) => {
        setRows(r.items);
        setTruncated(r.truncated);
      })
      .catch(() => setError("Liste konnte nicht geladen werden."));
  }, [campaignId, filter]);
  const linkName = (idx: number) => {
    const l = links.find((x) => x.idx === idx);
    return l ? l.label || shortUrl(l.url) : `Link ${idx + 1}`;
  };
  const name = (r: PersonRow) => [r.first_name, r.last_name].filter(Boolean).join(" ");
  const needle = q.trim().toLowerCase();
  const shown = (rows ?? []).filter(
    (r) => !needle || [name(r), r.email, r.company, r.city, r.postal_code].some((x) => (x ?? "").toLowerCase().includes(needle)),
  );

  function exportCsv() {
    const head = ["Vorname", "Nachname", "Firma", "E-Mail", "Telefon", "PLZ", "Ort", "Geöffnet", "Geklickt", "Geklickte Links"];
    const esc = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = shown.map((r) =>
      [r.first_name, r.last_name, r.company, r.email, r.phone, r.postal_code, r.city, dt(r.opened_at), dt(r.clicked_at), r.links.map(linkName).join(", ")]
        .map((v) => esc(v ?? ""))
        .join(";"),
    );
    const blob = new Blob(["\ufeff" + [head.join(";"), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${title.replace(/[^\wäöüÄÖÜß-]+/g, "_").slice(0, 40)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box wide" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ alignItems: "center" }}>
          <h3 style={{ flex: 1, margin: 0 }}>
            {title} {rows && <span className="muted">({shown.length.toLocaleString("de-DE")})</span>}
          </h3>
          <input type="search" placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 220 }} />
          <button type="button" className="secondary" onClick={exportCsv} disabled={!shown.length}>
            Als CSV
          </button>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}
        {!rows && !error && <p>Lade …</p>}
        {rows && (
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>E-Mail</th>
                  <th>Ort</th>
                  <th>Geöffnet</th>
                  <th>Geklickt</th>
                  <th>Geklickte Links</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.message_id}>
                    <td>
                      {r.contact_id ? (
                        <button type="button" className="linklike" onClick={() => setContact(r.contact_id)}>
                          {name(r) || r.company || "(ohne Namen)"}
                        </button>
                      ) : (
                        <span className="muted">gelöscht</span>
                      )}
                      {name(r) && r.company && <div className="small muted">{r.company}</div>}
                    </td>
                    <td className="small">{r.email}</td>
                    <td className="small">{[r.postal_code, r.city].filter(Boolean).join(" ")}</td>
                    <td className="small nowrap">{dt(r.opened_at) || "–"}</td>
                    <td className="small nowrap">{dt(r.clicked_at) || "–"}</td>
                    <td className="small">{r.links.map(linkName).join(", ") || "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {truncated && <p className="hint">Es werden die ersten 2.000 angezeigt.</p>}
        <p className="hint">Nur echte Öffnungen und Klicks (ohne Apple-Vorabladen und Virenscanner). Name anklicken → Kontaktdetails.</p>
      </div>
      {contact && <ContactModal id={contact} onClose={() => setContact(null)} />}
    </div>
  );
}

const DEVICE: Record<string, string> = { mobile: "Smartphone", tablet: "Tablet", desktop: "Computer", unknown: "unbekannt" };
const OS: Record<string, string> = { ios: "iOS (iPhone/iPad)", android: "Android", windows: "Windows", macos: "macOS", linux: "Linux", unknown: "unbekannt" };
const CLIENT: Record<string, string> = {
  apple_mail: "Apple Mail",
  outlook: "Outlook",
  gmail: "Gmail",
  yahoo: "Yahoo",
  thunderbird: "Thunderbird",
  webmail: "Browser / Webmail",
  other: "Andere",
  unknown: "unbekannt",
};
const STATES: Record<string, string> = {
  BW: "Baden-Württemberg",
  BY: "Bayern",
  BE: "Berlin",
  BB: "Brandenburg",
  HB: "Bremen",
  HH: "Hamburg",
  HE: "Hessen",
  MV: "Mecklenburg-Vorpommern",
  NI: "Niedersachsen",
  NW: "Nordrhein-Westfalen",
  RP: "Rheinland-Pfalz",
  SL: "Saarland",
  SN: "Sachsen",
  ST: "Sachsen-Anhalt",
  SH: "Schleswig-Holstein",
  TH: "Thüringen",
};
const COUNTRIES: Record<string, string> = { DE: "Deutschland", AT: "Österreich", CH: "Schweiz", NL: "Niederlande", FR: "Frankreich", IT: "Italien", PL: "Polen", CZ: "Tschechien" };
function regionName(k: string): string {
  if (k === "unknown") return "unbekannt";
  const [c, r] = k.split("-");
  if (c === "DE" && r && STATES[r]) return STATES[r];
  return COUNTRIES[c!] ?? c!;
}
export const euro = (n: number) => n.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

function ImpactBlock({ impact }: { impact: CampaignImpact }) {
  return (
    <>
      <h4>Wirkung nach Klick</h4>
      <div className="stat-grid">
        <Stat label="Anfragen" value={impact.leads} />
        <Stat label="Neue Projekte" value={impact.projects} />
        <Stat label="Aufträge" value={impact.orders} sub={impact.orderAmount > 0 ? euro(impact.orderAmount) : undefined} />
      </div>
      <p className="hint">
        Zählt, wenn jemand nach einem echten Klick in diesem Newsletter eine Anfrage stellt (30 Tage) bzw. ein Projekt/Auftrag in Photovate entsteht (90 Tage). Bei
        mehreren Newslettern zählt der zuletzt geklickte. Was als Auftrag gilt: Einstellungen → Auswertung.
      </p>
    </>
  );
}

function BreakdownBlock({ title, rows, labels, format }: { title: string; rows: Breakdown[]; labels: Record<string, string>; format?: (k: string) => string }) {
  const sorted = [...rows].sort((a, b) => b.opens + b.clicks - (a.opens + a.clicks));
  const total = sorted.reduce((n, r) => n + Math.max(r.opens, r.clicks), 0) || 1;
  const max = Math.max(1, ...sorted.map((r) => Math.max(r.opens, r.clicks)));
  return (
    <>
      <h4>{title}</h4>
      <ul className="link-stats">
        {sorted.map((r) => {
          const v = Math.max(r.opens, r.clicks);
          return (
            <li key={r.key} title={`${r.opens} Öffnungen, ${r.clicks} Klicks (jeweils Empfänger)`}>
              <div className="link-stats-head">
                <span className="link-stats-label">{format ? format(r.key) : (labels[r.key] ?? r.key)}</span>
                <span className="muted small">{pct(v, total)}</span>
              </div>
              <div className="link-stats-bar">
                <div style={{ width: `${(v / max) * 100}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function TimelineBlock({ t }: { t: NonNullable<CampaignStats["timeline"]> }) {
  const [mode, setMode] = useState<"opens" | "clicks">("opens");
  const vals = t[mode];
  const later = mode === "opens" ? t.laterOpens : t.laterClicks;
  const max = Math.max(1, ...vals);
  const total = vals.reduce((a, b) => a + b, 0) + later;
  const W = 288;
  const H = 72;
  const bw = W / vals.length;
  const startMs = t.start ? Date.parse(t.start) : 0;
  const hourLabel = (i: number) =>
    new Date(startMs + i * 3600_000).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit" });
  const first24 = vals.slice(0, 24).reduce((a, b) => a + b, 0);
  return (
    <>
      <div className="row" style={{ alignItems: "center", marginTop: 14 }}>
        <h4 style={{ flex: 1, margin: 0 }}>Verlauf (48 Stunden)</h4>
        <select value={mode} onChange={(e) => setMode(e.target.value as "opens" | "clicks")} className="small-select">
          <option value="opens">Öffnungen</option>
          <option value="clicks">Klicks</option>
        </select>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 16}`} className="timeline" role="img" aria-label={`${mode === "opens" ? "Öffnungen" : "Klicks"} je Stunde nach Versand`}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="#d1d5db" />
        {vals.map((v, i) => {
          const h = (v / max) * (H - 4);
          return (
            <g key={i}>
              <rect x={i * bw} y={0} width={bw} height={H} fill="transparent">
                <title>{`${hourLabel(i)}: ${v}`}</title>
              </rect>
              {v > 0 && (
                <rect x={i * bw + 0.75} y={H - h} width={Math.max(1, bw - 1.5)} height={h} rx={1.5} fill="#6FC724" pointerEvents="none" />
              )}
            </g>
          );
        })}
        <text x={0} y={H + 13} fontSize={10} fill="#6b7280">
          Versand
        </text>
        <text x={W / 2} y={H + 13} fontSize={10} fill="#6b7280" textAnchor="middle">
          +24 h
        </text>
        <text x={W} y={H + 13} fontSize={10} fill="#6b7280" textAnchor="end">
          +48 h
        </text>
      </svg>
      <p className="hint">
        {total > 0 ? (
          <>
            {pct(first24, total)} in den ersten 24 Stunden{later > 0 && <>, {later} danach</>}. Balken antippen bzw. darüberfahren zeigt die Uhrzeit.
          </>
        ) : (
          "Noch keine Aktivität."
        )}
      </p>
    </>
  );
}

/** Newsletter mit eingeblendeten Klickzahlen an jedem Link. */
function ClickMap({ campaignId, links, onClose }: { campaignId: string; links: CampaignStats["links"]; onClose: () => void }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    newsletterApi
      .get(campaignId)
      .then((r) => setHtml(r.html ?? ""))
      .catch(() => setHtml(""));
  }, [campaignId]);
  const total = links.reduce((n, l) => n + l.uniqueClicks, 0);
  const doc = html ? annotate(html, links, total) : null;
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box wide" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ alignItems: "center" }}>
          <h3 style={{ flex: 1, margin: 0 }}>Klick-Karte</h3>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        <p className="hint">Grüne Markierung = Anzahl Empfänger, die diesen Link angeklickt haben (ohne Virenscanner), in Klammern der Anteil an allen Klicks.</p>
        {html === null ? <p>Lade …</p> : doc ? <iframe title="Klick-Karte" className="clickmap-frame" srcDoc={doc} sandbox="" /> : <p className="hint">Kein Inhalt gespeichert.</p>}
      </div>
    </div>
  );
}

function annotate(html: string, links: CampaignStats["links"], total: number): string {
  const d = new DOMParser().parseFromString(html, "text/html");
  const norm = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.host.replace(/^www\./, "")}${x.pathname.replace(/\/$/, "")}${x.search}`.toLowerCase();
    } catch {
      return u.trim().toLowerCase();
    }
  };
  const byUrl = new Map(links.map((l) => [norm(l.url), l]));
  for (const a of Array.from(d.querySelectorAll("a[href]"))) {
    const l = byUrl.get(norm(a.getAttribute("href") ?? ""));
    if (!l) continue;
    const badge = d.createElement("span");
    badge.setAttribute(
      "style",
      "display:inline-block;background:#1f2937;color:#fff;font:600 12px/1.2 Arial,sans-serif;padding:3px 7px;border-radius:10px;margin:2px 4px;border:2px solid #6FC724;vertical-align:middle;text-transform:none;letter-spacing:0",
    );
    badge.textContent = `${l.uniqueClicks} (${pct(l.uniqueClicks, total)})`;
    (a as HTMLElement).style.outline = l.uniqueClicks > 0 ? "3px solid #6FC724" : "2px dashed #9ca3af";
    a.insertAdjacentElement("afterend", badge);
  }
  for (const a of Array.from(d.querySelectorAll("a"))) a.removeAttribute("href");
  return "<!DOCTYPE html>" + d.documentElement.outerHTML;
}
