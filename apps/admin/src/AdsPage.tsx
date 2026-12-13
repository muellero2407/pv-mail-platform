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
  daily: { date: string; cost: number; clicks: number; leads: number }[];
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
const int = (n: number) => Math.round(n).toLocaleString("de-DE");

export function AdsPage() {
  const [range, setRange] = useState<RangeId>(() => (sessionStorage.getItem("pv.adsRange") as RangeId) || "30");
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<"all" | AdPlatform>("all");
  const [control, setControl] = useState<{ platform: AdPlatform; campaignId: string; name: string } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    sessionStorage.setItem("pv.adsRange", range);
    const [from, to] = rangeDates(range);
    setError(null);
    adsApi
      .report(from, to)
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [range, reload]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat("de-DE", { style: "currency", currency: data?.currency ?? "EUR", maximumFractionDigits: 2 });
    return (n: number) => f.format(n);
  }, [data?.currency]);
  /** Große Beträge ohne Cent (Kacheln). */
  const big = useMemo(() => {
    const f = new Intl.NumberFormat("de-DE", { style: "currency", currency: data?.currency ?? "EUR", maximumFractionDigits: 0 });
    return (n: number) => (Math.abs(n) >= 1000 ? f.format(n) : money(n));
  }, [data?.currency, money]);

  if (error) return <p className="msg error">Fehler: {error}</p>;
  if (!data) return <p className="muted">Lade …</p>;

  const fig = platform === "all" ? data.totals : (data.platforms.find((p) => p.platform === platform) ?? data.totals);
  const campaigns = data.campaigns.filter((c) => platform === "all" || c.platform === platform);
  const noAccounts = data.accounts.length === 0;
  const lastSync = data.accounts.map((a) => a.last_sync_at).filter((x): x is string => !!x).sort().pop();
  const errors = data.accounts.filter((a) => a.active && a.last_error);

  return (
    <>
      <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
        <h1 style={{ flex: 1, margin: 0 }}>Werbung</h1>
        <div className="seg">
          {RANGES.map((r) => (
            <button key={r.id} type="button" className={range === r.id ? "on" : ""} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <p className="muted">
        {fmtDate(data.from)} – {fmtDate(data.to)} · Zahlen der Werbeplattformen, verknüpft mit den Anfragen im Marketing Cockpit und den Aufträgen in Photovate.
        {lastSync && <> Letzter Abruf: {new Date(lastSync).toLocaleString("de-DE")}.</>}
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

      <div className="kpis">
        <div className="kpi">
          <div className="kpi-value">{big(fig.cost)}</div>
          <div className="kpi-label">Ausgaben</div>
          <div className="kpi-sub muted">
            {int(fig.clicks)} Klicks · CPC {fig.clicks ? money(fig.cost / fig.clicks) : "–"}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-value">{int(fig.leads)}</div>
          <div className="kpi-label">Anfragen (im MC angekommen)</div>
          <div className="kpi-sub muted">Plattform meldet {int(fig.platformConversions)} Conversions</div>
        </div>
        <div className="kpi">
          <div className="kpi-value">{fig.leads ? money(fig.cost / fig.leads) : "–"}</div>
          <div className="kpi-label">Kosten je Anfrage</div>
          <div className="kpi-sub muted">Klick → Anfrage {pct(fig.leads, fig.clicks)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-value">{data.orderStatusConfigured ? int(fig.orders) : "–"}</div>
          <div className="kpi-label">Aufträge daraus</div>
          <div className="kpi-sub muted">
            {data.orderStatusConfigured ? (
              <>
                {int(fig.projects)} Projekte · {fig.orders ? `${money(fig.cost / fig.orders)} je Auftrag` : "noch keiner"}
              </>
            ) : (
              <a href="#/einstellungen/auswertung">Auftragsstatus festlegen</a>
            )}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-value">{data.orderStatusConfigured ? big(fig.revenue) : "–"}</div>
          <div className="kpi-label">Auftragswert</div>
          <div className="kpi-sub muted">{fig.cost && fig.revenue ? `${(fig.revenue / fig.cost).toLocaleString("de-DE", { maximumFractionDigits: 1 })} € je 1 € Werbung` : " "}</div>
        </div>
      </div>

      {platform === "all" && (
        <div className="grid">
          <section className="card">
            <h3>Ausgaben je Tag</h3>
            <DailyBars days={data.daily} value={(d) => d.cost} format={money} label="Ausgaben" />
          </section>
          <section className="card">
            <h3>Anfragen je Tag</h3>
            <DailyBars days={data.daily} value={(d) => d.leads} format={(n) => `${int(n)} Anfrage${n === 1 ? "" : "n"}`} label="Anfragen" />
          </section>
        </div>
      )}

      <section className="card">
        <h3>Kampagnen</h3>
        {campaigns.length ? (
          <div className="table-wrap">
            <table className="ads-table">
              <thead>
                <tr>
                  <th>Kampagne</th>
                  <th className="num">Ausgaben</th>
                  <th className="num">Klicks</th>
                  <th className="num" title="Klickrate: Klicks je Impression">CTR</th>
                  <th className="num" title="Von der Plattform gemeldet (Google: Conversions, Meta: Leads)">
                    Conv. (Plattform)
                  </th>
                  <th className="num" title="Im Marketing Cockpit angekommene Anfragen">
                    Anfragen
                  </th>
                  <th className="num">€ / Anfrage</th>
                  <th className="num">Aufträge</th>
                  <th className="num">Auftragswert</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={`${c.platform}|${c.campaignId ?? ""}`}>
                    <td>
                      <span className="badge neutral">{PLATFORM_LABEL[c.platform]}</span> {c.name}
                      {c.status && c.status !== "aktiv" && <span className="muted small"> ({c.status})</span>}
                    </td>
                    <td className="num">{money(c.cost)}</td>
                    <td className="num">{int(c.clicks)}</td>
                    <td className="num" title={`${int(c.impressions)} Impressionen`}>{pct(c.clicks, c.impressions)}</td>
                    <td className="num">{c.platformConversions ? c.platformConversions.toLocaleString("de-DE", { maximumFractionDigits: 1 }) : "–"}</td>
                    <td className="num">
                      <strong>{c.leads || "–"}</strong>
                    </td>
                    <td className="num">{c.leads && c.cost ? money(c.cost / c.leads) : "–"}</td>
                    <td className="num">{data.orderStatusConfigured ? c.orders || "–" : "–"}</td>
                    <td className="num">{data.orderStatusConfigured && c.revenue ? big(c.revenue) : "–"}</td>
                    <td>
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
        <p className="hint">
          „Anfragen“ zählt, was wirklich im Marketing Cockpit ankam: Lead-Formulare von Google/Meta sowie Website-Anfragen mit Klick-Kennung (gclid/fbclid) oder
          Werbe-UTM. Kampagne wird über die ID oder den Kampagnennamen in <code>utm_campaign</code> zugeordnet. Aufträge: Photovate-Projekte des Kontakts
          innerhalb von {data.dealDays} Tagen nach der Anfrage (Status laut Einstellungen → Auswertung). Website-Anfragen ohne Werbung im Zeitraum:{" "}
          {data.organicLeads}.
        </p>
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
              <th className="num">Anfragen</th>
            </tr>
          </thead>
          <tbody>
            {[...data.daily].reverse().map((d) => (
              <tr key={d.date}>
                <td>{fmtDate(d.date)}</td>
                <td className="num">{money(d.cost)}</td>
                <td className="num">{int(d.clicks)}</td>
                <td className="num">{d.leads}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

/** Balken je Tag (eine Farbe, Grundlinie, Wert beim Überfahren). */
function DailyBars<T extends { date: string }>({ days, value, format, label }: { days: T[]; value: (d: T) => number; format: (n: number) => string; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const vals = days.map(value);
  const max = Math.max(...vals, 0);
  const total = vals.reduce((a, b) => a + b, 0);
  const W = 320;
  const H = 96;
  const TOP = 16;
  const bw = W / Math.max(1, days.length);
  const gap = bw > 6 ? 2 : bw > 3 ? 1 : 0;
  const shown = hover !== null ? days[hover] : null;
  return (
    <div className="daily-bars">
      <div className="daily-bars-head">
        {shown ? (
          <>
            <span className="muted">{fmtDate(shown.date)}:</span> <strong>{format(value(shown))}</strong>
          </>
        ) : (
          <>
            <span className="muted">Summe:</span> <strong>{format(total)}</strong>
          </>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label={`${label} je Tag`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="#d1d5db" />
        {max > 0 && (
          <>
            <line x1={0} x2={W} y1={TOP} y2={TOP} stroke="#eef0f4" />
            <text x={W} y={TOP - 4} fontSize={9} fill="#6b7280" textAnchor="end">
              {format(max)}
            </text>
          </>
        )}
        {vals.map((v, i) => {
          const h = max ? (v / max) * (H - TOP) : 0;
          return (
            <g key={days[i]!.date} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
              <rect x={i * bw} y={0} width={bw} height={H} fill="transparent" />
              {v > 0 && (
                <path
                  d={roundedTop(i * bw + gap / 2, H - Math.max(h, 1.5), Math.max(1, bw - gap), Math.max(h, 1.5), Math.min(4, (bw - gap) / 2))}
                  fill={hover === i ? "#4f9a14" : "#6FC724"}
                  pointerEvents="none"
                />
              )}
            </g>
          );
        })}
        <text x={0} y={H + 12} fontSize={9} fill="#6b7280">
          {fmtDate(days[0]!.date)}
        </text>
        <text x={W} y={H + 12} fontSize={9} fill="#6b7280" textAnchor="end">
          {fmtDate(days[days.length - 1]!.date)}
        </text>
      </svg>
    </div>
  );
}

/** Rechteck mit abgerundeten oberen Ecken, unten bündig auf der Grundlinie. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}
