import { useEffect, useMemo, useState } from "react";
import { request } from "./api";
import { CampaignControl, ChangeLog } from "./AdsControl";
import { pct } from "./newsletter/Stats";

export type AdPlatform = "google_ads" | "meta";
export const PLATFORM_LABEL: Record<AdPlatform, string> = { google_ads: "Google Ads", meta: "Meta" };

export interface AdAccount {
  id: string;
  platform: AdPlatform;
  external_id: string;
  login_customer_id: string | null;
  name: string | null;
  currency: string | null;
  account_status: string | null;
  active: number;
  last_sync_at: string | null;
  last_error: string | null;
  last_date?: string | null;
  campaigns?: number;
  syncing?: boolean;
}

interface Figures {
  cost: number;
  impressions: number;
  clicks: number;
  platformConversions: number;
  leads: number;
  projects: number;
  orders: number;
  revenue: number;
}

interface Report {
  from: string;
  to: string;
  accounts: AdAccount[];
  currency: string | null;
  totals: Figures;
  platforms: (Figures & { platform: AdPlatform })[];
  campaigns: (Figures & { platform: AdPlatform; campaignId: string | null; name: string; status: string | null; controllable: boolean })[];
  daily: { date: string; cost: number; clicks: number; impressions: number; conversions: number; leads: number }[];
  organicLeads: number;
  orderStatusConfigured: boolean;
  dealDays: number;
}

export const adsApi = {
  accounts: () => request<{ items: AdAccount[]; configured: Record<AdPlatform, boolean> }>("/api/admin/ads/accounts"),
  add: (platform: AdPlatform, externalId: string, loginCustomerId?: string) =>
    request<{ id: string }>("/api/admin/ads/accounts", { method: "POST", body: JSON.stringify({ platform, externalId, loginCustomerId }) }),
  setActive: (id: string, active: boolean) => request<{ ok: true }>(`/api/admin/ads/accounts/${id}`, { method: "PUT", body: JSON.stringify({ active }) }),
  remove: (id: string) => request<{ ok: true }>(`/api/admin/ads/accounts/${id}`, { method: "DELETE" }),
  sync: (id: string) => request<{ ok: boolean; rows: number }>(`/api/admin/ads/accounts/${id}/sync`, { method: "POST", body: "{}" }),
  report: (from: string, to: string) => request<Report>(`/api/admin/ads/report?from=${from}&to=${to}`),
};

const berlinToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const RANGES = [
  { id: "7", label: "7 Tage" },
  { id: "30", label: "30 Tage" },
  { id: "90", label: "90 Tage" },
  { id: "month", label: "Dieser Monat" },
  { id: "lastmonth", label: "Letzter Monat" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];
function rangeDates(id: RangeId): [string, string] {
  const t = berlinToday();
  if (id === "month") return [`${t.slice(0, 8)}01`, t];
  if (id === "lastmonth") {
    const first = `${t.slice(0, 8)}01`;
    const end = addDays(first, -1);
    return [`${end.slice(0, 8)}01`, end];
  }
  return [addDays(t, -(Number(id) - 1)), t];
}

const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
const fmtLong = (d: string, withYear = true) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { day: "numeric", month: "long", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
const int = (n: number) => Math.round(n).toLocaleString("de-DE");
const dec = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000) + 1;

/** „8.–14. Dezember 2026“ bzw. „28. November – 4. Dezember 2026“ */
function rangeLabel(from: string, to: string): string {
  if (from === to) return fmtLong(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))}.–${fmtLong(to)}`;
  if (from.slice(0, 4) === to.slice(0, 4)) return `${fmtLong(from, false)} – ${fmtLong(to)}`;
  return `${fmtLong(from)} – ${fmtLong(to)}`;
}

type Metric = "cost" | "clicks" | "conversions" | "leads";
const METRICS: { id: Metric; label: string }[] = [
  { id: "cost", label: "Ausgaben" },
  { id: "clicks", label: "Klicks" },
  { id: "conversions", label: "Conversions" },
  { id: "leads", label: "Anfragen" },
];

export function AdsPage() {
  const [range, setRange] = useState<RangeId>(() => (sessionStorage.getItem("pv.adsRange") as RangeId) || "30");
  const [data, setData] = useState<Report | null>(null);
  const [prev, setPrev] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<"all" | AdPlatform>("all");
  const [metric, setMetric] = useState<Metric>(() => (sessionStorage.getItem("pv.adsMetric") as Metric) || "cost");
  const [control, setControl] = useState<{ platform: AdPlatform; campaignId: string; name: string } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    sessionStorage.setItem("pv.adsRange", range);
    const [from, to] = rangeDates(range);
    const n = daysBetween(from, to);
    let stale = false; // ältere Antworten (schnelles Umschalten) verwerfen
    setError(null);
    Promise.all([adsApi.report(from, to), adsApi.report(addDays(from, -n), addDays(from, -1)).catch(() => null)])
      .then(([cur, before]) => {
        if (stale) return;
        setData(cur);
        setPrev(before);
      })
      .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      stale = true;
    };
  }, [range, reload]);
  useEffect(() => sessionStorage.setItem("pv.adsMetric", metric), [metric]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat("de-DE", { style: "currency", currency: data?.currency ?? "EUR", maximumFractionDigits: 2 });
    return (n: number) => f.format(n);
  }, [data?.currency]);
  /** Große Beträge ohne Cent. */
  const big = useMemo(() => {
    const f = new Intl.NumberFormat("de-DE", { style: "currency", currency: data?.currency ?? "EUR", maximumFractionDigits: 0 });
    return (n: number) => (Math.abs(n) >= 1000 ? f.format(n) : money(n));
  }, [data?.currency, money]);

  if (error) return <p className="msg error">Fehler: {error}</p>;
  if (!data) return <p className="muted">Lade …</p>;

  const pick = (r: Report | null) => (!r ? null : platform === "all" ? r.totals : (r.platforms.find((p) => p.platform === platform) ?? null));
  const fig = pick(data) ?? data.totals;
  const before = pick(prev);
  const campaigns = data.campaigns.filter((c) => platform === "all" || c.platform === platform);
  const maxCost = Math.max(0, ...campaigns.map((c) => c.cost));
  const noAccounts = data.accounts.length === 0;
  const lastSync = data.accounts.map((a) => a.last_sync_at).filter((x): x is string => !!x).sort().pop();
  const errors = data.accounts.filter((a) => a.active && a.last_error);
  const orders = data.orderStatusConfigured;
  const prevRange = prev ? rangeLabel(prev.from, prev.to) : null;

  const metricFormat: Record<Metric, (n: number) => string> = {
    cost: money,
    clicks: (n) => `${int(n)} Klick${n === 1 ? "" : "s"}`,
    conversions: (n) => `${dec(n)} Conversion${n === 1 ? "" : "s"}`,
    leads: (n) => `${int(n)} Anfrage${n === 1 ? "" : "n"}`,
  };
  const axisFormat: Record<Metric, (n: number) => string> = { cost: (n) => `${dec(n)} €`, clicks: int, conversions: dec, leads: int };

  return (
    <div className="ads-page">
      <header className="ads-head">
        <h1>Werbung</h1>
        <div className="seg" role="group" aria-label="Zeitraum">
          {RANGES.map((r) => (
            <button key={r.id} type="button" className={range === r.id ? "on" : ""} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
      </header>
      <p className="ads-period">
        <span>
          <strong>{rangeLabel(data.from, data.to)}</strong>
          {prevRange && <span className="muted"> · Vergleich mit {prevRange}</span>}
        </span>
        {lastSync && <span className="ads-sync muted">Plattformdaten vom {new Date(lastSync).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })} Uhr</span>}
      </p>

      {noAccounts && (
        <div className="msg info">
          Noch kein Werbekonto verbunden. Unter <a href="#/einstellungen/werbekonten">Einstellungen → Werbekonten</a> Google Ads und Meta verbinden – bis dahin
          zeigt diese Seite nur die Anfragen aus dem Marketing Cockpit.
        </div>
      )}
      {errors.map((a) => (
        <p key={a.id} className="msg warn">
          {PLATFORM_LABEL[a.platform]} „{a.name ?? a.external_id}“: letzter Abruf fehlgeschlagen – {a.last_error}{" "}
          <a href="#/einstellungen/werbekonten">Werbekonten</a>
        </p>
      ))}

      {data.platforms.length > 1 && (
        <div className="tabs">
          {(["all", ...data.platforms.map((p) => p.platform)] as const).map((p) => (
            <a key={p} href="#/werbung" className={platform === p ? "active" : ""} onClick={(e) => (e.preventDefault(), setPlatform(p))}>
              {p === "all" ? "Alle" : PLATFORM_LABEL[p]}
            </a>
          ))}
        </div>
      )}

      <div className="ads-kpis">
        <Kpi label="Ausgaben" value={big(fig.cost)} delta={delta(fig.cost, before?.cost)}>
          {fig.clicks ? <>Ø {money(fig.cost / fig.clicks)} je Klick</> : "noch keine Klicks"}
        </Kpi>
        <Kpi label="Klicks" value={int(fig.clicks)} delta={delta(fig.clicks, before?.clicks)}>
          {fig.impressions ? (
            <>
              {pct(fig.clicks, fig.impressions)} Klickrate · {int(fig.impressions)} Einblendungen
            </>
          ) : (
            " "
          )}
        </Kpi>
        <Kpi label="Conversions" value={dec(fig.platformConversions)} delta={delta(fig.platformConversions, before?.platformConversions)}>
          {fig.platformConversions ? <>{money(fig.cost / fig.platformConversions)} je Conversion</> : "laut Google/Meta"}
        </Kpi>
        <Kpi label="Anfragen" value={int(fig.leads)} delta={delta(fig.leads, before?.leads)}>
          {fig.leads ? <>{money(fig.cost / fig.leads)} je Anfrage</> : "noch keine mit Anzeigen-Klick"}
        </Kpi>
        <Kpi label="Aufträge" value={orders ? int(fig.orders) : "–"} delta={orders ? delta(fig.revenue, before?.revenue) : null}>
          {!orders ? (
            <a href="#/einstellungen/auswertung">Auftragsstatus festlegen →</a>
          ) : fig.revenue ? (
            <>
              {big(fig.revenue)} Auftragswert{fig.cost ? ` · ${dec(fig.revenue / fig.cost)} € je 1 € Werbung` : ""}
            </>
          ) : (
            <>{int(fig.projects)} Projekte · noch kein Auftrag</>
          )}
        </Kpi>
      </div>

      <section className="card ads-trend">
        <div className="ads-card-head">
          <h3>Verlauf je Tag</h3>
          <div className="seg seg-small" role="group" aria-label="Kennzahl">
            {METRICS.map((m) => (
              <button key={m.id} type="button" className={metric === m.id ? "on" : ""} onClick={() => setMetric(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <TrendChart days={data.daily} value={(d) => d[metric]} format={metricFormat[metric]} axis={axisFormat[metric]} label={METRICS.find((m) => m.id === metric)!.label} />
        {metric === "leads" && fig.leads === 0 && (
          <p className="hint">
            Noch keine Anfrage über einen Anzeigen-Klick erkannt. Gezählt werden Lead-Formulare von Google/Meta und Website-Anfragen, die mit gclid/fbclid oder
            Werbe-UTM ankommen. Fragen Besucher erst auf einer späteren Seite an, hilft „Werbe-Klick merken“ unter{" "}
            <a href="#/einstellungen/formulare">Einstellungen → Formulare</a> (nur mit Einwilligung im Cookie-Banner).
          </p>
        )}
        {metric === "conversions" && <p className="hint">Conversions zählt die Werbeplattform selbst (z. B. Google-Tag auf der Website, Anrufe) – unabhängig vom Cockpit.</p>}
      </section>

      <section className="card">
        <div className="ads-card-head">
          <h3>Kampagnen</h3>
          <span className="muted small">{campaigns.length === 1 ? "1 Kampagne" : `${campaigns.length} Kampagnen`} mit Ausgaben oder Anfragen</span>
        </div>
        {campaigns.length ? (
          <div className="table-wrap">
            <table className="ads-table">
              <thead>
                <tr>
                  <th>Kampagne</th>
                  <th className="num">Ausgaben</th>
                  <th className="num">Klicks</th>
                  <th className="num" title="Von der Plattform gezählt (Google: Conversions, Meta: Leads)">
                    Conversions
                  </th>
                  <th className="num" title="Im Marketing Cockpit angekommene Anfragen">
                    Anfragen
                  </th>
                  <th className="num">Aufträge</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={`${c.platform}|${c.campaignId ?? ""}`}>
                    <td className="ads-camp">
                      <div className="ads-camp-name">
                        <span className={`ads-dot ${!c.status || c.status === "aktiv" ? "on" : ""}`} title={c.status ?? "aktiv"} />
                        {c.name}
                      </div>
                      <div className="ads-camp-meta">
                        <span className="badge neutral">{PLATFORM_LABEL[c.platform]}</span>
                        {c.status && c.status !== "aktiv" && <span className="muted small">{c.status}</span>}
                      </div>
                    </td>
                    <td className="num">
                      <div>{money(c.cost)}</div>
                      {campaigns.length > 1 && maxCost > 0 && (
                        <div className="ads-share" title={`${pct(c.cost, fig.cost)} der Ausgaben`}>
                          <span style={{ width: `${(c.cost / maxCost) * 100}%` }} />
                        </div>
                      )}
                    </td>
                    <td className="num">
                      <div>{int(c.clicks)}</div>
                      <div className="sub" title={`${int(c.impressions)} Einblendungen`}>
                        {c.impressions ? `${pct(c.clicks, c.impressions)} Klickrate` : " "}
                      </div>
                    </td>
                    <td className="num">
                      <div>{c.platformConversions ? dec(c.platformConversions) : "–"}</div>
                      <div className="sub">{c.platformConversions && c.cost ? `${money(c.cost / c.platformConversions)} je Conv.` : " "}</div>
                    </td>
                    <td className="num">
                      <div>{c.leads ? <strong>{c.leads}</strong> : "–"}</div>
                      <div className="sub">{c.leads && c.cost ? `${money(c.cost / c.leads)} je Anfrage` : " "}</div>
                    </td>
                    <td className="num">
                      <div>{orders && c.orders ? c.orders : "–"}</div>
                      <div className="sub">{orders && c.revenue ? big(c.revenue) : " "}</div>
                    </td>
                    <td className="num">
                      {c.campaignId && c.controllable && (
                        <button type="button" className="secondary small-button" onClick={() => setControl({ platform: c.platform, campaignId: c.campaignId!, name: c.name })}>
                          Steuern
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Keine Kampagnen mit Ausgaben oder Anfragen in diesem Zeitraum.</p>
        )}
        <details className="ads-explain">
          <summary>So werden die Zahlen ermittelt</summary>
          <ul>
            <li>
              <strong>Ausgaben, Klicks, Conversions</strong> kommen direkt von Google bzw. Meta (täglicher Abruf; die Plattformen korrigieren Werte teils noch bis zu
              4 Wochen nachträglich).
            </li>
            <li>
              <strong>Anfragen</strong> zählt, was wirklich im Marketing Cockpit ankam: Lead-Formulare von Google/Meta sowie Website-Anfragen mit Klick-Kennung
              (gclid/fbclid) oder Werbe-UTM – aus der Adresse der Formularseite oder, mit Einwilligung, aus dem gemerkten Werbe-Klick. Die Kampagne wird über die ID oder den Kampagnennamen in <code>utm_campaign</code> zugeordnet. Website-Anfragen ohne
              Werbung im Zeitraum: {data.organicLeads}.
            </li>
            <li>
              <strong>Aufträge</strong>: Photovate-Projekte des Kontakts innerhalb von {data.dealDays} Tagen nach der Anfrage, deren Status unter{" "}
              <a href="#/einstellungen/auswertung">Einstellungen → Auswertung</a> als Auftrag gilt.
            </li>
            <li>Die Prozentangaben unter den Kennzahlen vergleichen mit dem gleich langen Zeitraum direkt davor (oben genannt).</li>
          </ul>
        </details>
      </section>

      <ChangeLog refresh={reload} />
      {control && <CampaignControl {...control} onClose={() => setControl(null)} onChanged={() => setReload((n) => n + 1)} />}

      <details className="card">
        <summary>Tageswerte als Tabelle</summary>
        <table>
          <thead>
            <tr>
              <th>Tag</th>
              <th className="num">Ausgaben</th>
              <th className="num">Klicks</th>
              <th className="num">Conversions</th>
              <th className="num">Anfragen</th>
            </tr>
          </thead>
          <tbody>
            {[...data.daily].reverse().map((d) => (
              <tr key={d.date}>
                <td>{fmtDate(d.date)}</td>
                <td className="num">{money(d.cost)}</td>
                <td className="num">{int(d.clicks)}</td>
                <td className="num">{dec(d.conversions)}</td>
                <td className="num">{d.leads}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** Veränderung gegenüber dem Vorzeitraum (null = kein Vergleich möglich). */
function delta(now: number, before: number | undefined): { text: string; dir: "up" | "down" | "flat" } | null {
  if (before === undefined) return null;
  if (!before && !now) return null;
  if (!before) return { text: "neu", dir: "up" };
  const p = ((now - before) / before) * 100;
  if (Math.abs(p) < 0.5) return { text: "±0 %", dir: "flat" };
  return { text: `${p > 0 ? "+" : "−"}${Math.abs(p) >= 10 ? Math.round(Math.abs(p)) : Math.abs(p).toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`, dir: p > 0 ? "up" : "down" };
}

function Kpi({ label, value, delta: d, children }: { label: string; value: string; delta: ReturnType<typeof delta>; children: React.ReactNode }) {
  return (
    <div className="ads-kpi">
      <div className="ads-kpi-label">{label}</div>
      <div className="ads-kpi-value">{value}</div>
      <div className="ads-kpi-sub">{children}</div>
      {d && (
        <div className={`ads-delta ${d.dir}`} title="Veränderung gegenüber dem gleich langen Zeitraum davor">
          {d.dir === "up" ? "▲" : d.dir === "down" ? "▼" : "■"} {d.text}
        </div>
      )}
    </div>
  );
}

/** Balken je Tag: eine Farbe, Grundlinie, Hilfslinien, Tooltip beim Überfahren. */
function TrendChart<T extends { date: string }>({
  days,
  value,
  format,
  axis,
  label,
}: {
  days: T[];
  value: (d: T) => number;
  format: (n: number) => string;
  axis: (n: number) => string;
  label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const vals = days.map(value);
  const total = vals.reduce((a, b) => a + b, 0);
  const max = niceMax(Math.max(...vals, 0));
  const W = 760;
  const H = 200;
  const L = 52; // Platz für Achsenbeschriftung
  const TOP = 8;
  const plotW = W - L;
  const bw = plotW / Math.max(1, days.length);
  const gap = bw > 8 ? 2 : bw > 4 ? 1 : 0;
  const y = (v: number) => H - (max ? (v / max) * (H - TOP) : 0);
  const every = days.length <= 14 ? 1 : days.length <= 31 ? 7 : 14;
  const shown = hover !== null ? days[hover] : null;
  const tipLeft = hover !== null ? ((L + (hover + 0.5) * bw) / W) * 100 : 0;
  return (
    <div className="trend">
      <div className="trend-total">
        Summe im Zeitraum: <strong>{format(total)}</strong>
        {days.length > 1 && total > 0 && <span className="muted"> · Ø {format(total / days.length)} je Tag</span>}
      </div>
      <div className="trend-plot">
        <svg viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label={`${label} je Tag, Summe ${format(total)}`} onMouseLeave={() => setHover(null)}>
          {[0.5, 1].map((f) =>
            max ? (
              <g key={f}>
                <line x1={L} x2={W} y1={y(max * f)} y2={y(max * f)} stroke="#eceef2" />
                <text x={L - 8} y={y(max * f) + 4} fontSize={11} fill="#6b7280" textAnchor="end">
                  {axis(max * f)}
                </text>
              </g>
            ) : null,
          )}
          <text x={L - 8} y={H + 4} fontSize={11} fill="#6b7280" textAnchor="end">
            0
          </text>
          {vals.map((v, i) => {
            const h = H - y(v);
            return (
              <g key={days[i]!.date} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
                <rect x={L + i * bw} y={0} width={bw} height={H + 22} fill={hover === i ? "rgba(79,154,20,.06)" : "transparent"} />
                {v > 0 && (
                  <path
                    d={roundedTop(L + i * bw + gap / 2, H - Math.max(h, 2), Math.max(1, bw - gap), Math.max(h, 2), Math.min(4, (bw - gap) / 2))}
                    fill={hover === i ? "#3f7a12" : "#4f9a14"}
                    pointerEvents="none"
                  />
                )}
                {i % every === 0 && (
                  <text x={L + (i + 0.5) * bw} y={H + 16} fontSize={11} fill="#6b7280" textAnchor="middle" pointerEvents="none">
                    {days.length <= 14 ? fmtDate(days[i]!.date) : fmtDate(days[i]!.date).replace(/^\w+\., /, "")}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={L} x2={W} y1={H} y2={H} stroke="#c8ced8" />
        </svg>
        {shown && (
          <div className="trend-tip" style={{ left: `${Math.min(90, Math.max(10, tipLeft))}%` }}>
            <span className="muted">{fmtDate(shown.date)}</span>
            <strong>{format(value(shown))}</strong>
          </div>
        )}
      </div>
    </div>
  );
}

/** Runde Obergrenze für die Achse (1, 2, 2,5, 5 × 10ⁿ). */
function niceMax(v: number): number {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

/** Rechteck mit abgerundeten oberen Ecken, unten bündig auf der Grundlinie. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}
