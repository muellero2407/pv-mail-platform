import { useEffect, useState } from "react";
import { newsletterApi, type Insights } from "./api";
import { euro, pct } from "./Stats";

const DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const DAY_LONG = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
type SortKey = "sent_at" | "name" | "reached" | "open" | "click" | "unsub" | "leads" | "projects" | "orders";

/** Reiter „Auswertung“: alle Newsletter im Vergleich, beste Versandzeit, Themen. */
export function InsightsView() {
  const [data, setData] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "sent_at", desc: true });
  const [heatMode, setHeatMode] = useState<"opens" | "clicks">("clicks");

  useEffect(() => {
    newsletterApi
      .insights()
      .then(setData)
      .catch(() => setError("Auswertung konnte nicht geladen werden."));
  }, []);

  if (!data) return <p className={error ? "msg error" : ""}>{error ?? "Lade …"}</p>;

  const rate = (n: number, of: number) => (of > 0 ? n / of : -1);
  const value = (c: Insights["campaigns"][number]): number | string => {
    switch (sort.key) {
      case "name":
        return c.name.toLowerCase();
      case "sent_at":
        return c.sent_at ?? "";
      case "reached":
        return c.reached;
      case "open":
        return rate(c.opened, c.reached);
      case "click":
        return rate(c.clicked, c.reached);
      case "unsub":
        return rate(c.unsubscribed, c.reached);
      case "leads":
        return c.impact.leads;
      case "projects":
        return c.impact.projects;
      case "orders":
        return c.impact.orderAmount * 1000 + c.impact.orders;
    }
  };
  const rows = [...data.campaigns].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    const r = x < y ? -1 : x > y ? 1 : 0;
    return sort.desc ? -r : r;
  });
  const measured = data.campaigns.filter((c) => c.opened > 0 || c.clicked > 0);
  const avg = (f: (c: Insights["campaigns"][number]) => number) => {
    const reached = measured.reduce((n, c) => n + c.reached, 0);
    return reached ? measured.reduce((n, c) => n + f(c), 0) / reached : 0;
  };
  const avgOpen = avg((c) => c.opened);
  const avgClick = avg((c) => c.clicked);
  const totals = data.campaigns.reduce(
    (t, c) => ({ leads: t.leads + c.impact.leads, projects: t.projects + c.impact.projects, orders: t.orders + c.impact.orders, amount: t.amount + c.impact.orderAmount }),
    { leads: 0, projects: 0, orders: 0, amount: 0 },
  );

  const th = (key: SortKey, label: string, title?: string, num = true) => (
    <th
      className={num ? "num" : ""}
      title={title}
      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
      onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" }))}
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
    >
      {label}
      {sort.key === key ? (sort.desc ? " ▾" : " ▴") : ""}
    </th>
  );
  // Quote über/unter dem Durchschnitt (nur gemessene Newsletter) dezent markieren.
  const vsAvg = (r: number, a: number, measuredRow: boolean) =>
    !measuredRow || a === 0 ? undefined : r >= a * 1.2 ? "Deutlich über dem Durchschnitt" : r <= a * 0.8 ? "Deutlich unter dem Durchschnitt" : undefined;

  return (
    <div className="insights">
      <div className="stat-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Tile label="Ø Öffnungsrate" value={measured.length ? pct(avgOpen * 1000, 1000) : "–"} />
        <Tile label="Ø Klickrate" value={measured.length ? pct(avgClick * 1000, 1000) : "–"} />
        <Tile label="Anfragen nach Klick" value={totals.leads.toLocaleString("de-DE")} />
        <Tile label="Neue Projekte" value={totals.projects.toLocaleString("de-DE")} />
        <Tile label="Aufträge" value={totals.orders.toLocaleString("de-DE")} sub={totals.amount > 0 ? euro(totals.amount) : undefined} />
      </div>
      <p className="hint">Durchschnitt nur über Newsletter mit Messdaten (ab 13.12.2026). Wirkung: Ergebnisse nach einem echten Klick – Zeitfenster und Auftragsstatus unter Einstellungen → Auswertung.</p>

      <h3>Newsletter im Vergleich</h3>
      {rows.length === 0 ? (
        <p className="hint">Noch keine versendeten Newsletter.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {th("name", "Newsletter", undefined, false)}
                {th("sent_at", "Versendet", undefined, false)}
                {th("reached", "Erreicht")}
                {th("open", "Geöffnet", "Anteil der erreichten Empfänger")}
                {th("click", "Geklickt", "Anteil der erreichten Empfänger")}
                {th("unsub", "Abgemeldet")}
                {th("leads", "Anfragen", "Anfragen nach Klick (30 Tage)")}
                {th("projects", "Projekte", "Neue Photovate-Projekte nach Klick (90 Tage)")}
                {th("orders", "Aufträge", "Aufträge nach Klick (90 Tage), Summe aus Photovate")}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const m = c.opened > 0 || c.clicked > 0;
                const o = rate(c.opened, c.reached);
                const k = rate(c.clicked, c.reached);
                return (
                  <tr key={c.id}>
                    <td>
                      <a href={`#/newsletter/${c.id}`}>{c.name}</a>
                    </td>
                    <td className="small nowrap">{c.sent_at ? new Date(c.sent_at).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : "–"}</td>
                    <td className="num">{c.reached.toLocaleString("de-DE")}</td>
                    {m ? (
                      <>
                        <td className="num" title={vsAvg(o, avgOpen, m)}>
                          {pct(c.opened, c.reached)} {mark(o, avgOpen)}
                        </td>
                        <td className="num" title={vsAvg(k, avgClick, m)}>
                          {pct(c.clicked, c.reached)} {mark(k, avgClick)}
                        </td>
                      </>
                    ) : (
                      <td colSpan={2} className="small muted" title="Vor Einführung der Messung versendet">
                        nicht gemessen
                      </td>
                    )}
                    <td className="num">{c.unsubscribed > 0 ? `${c.unsubscribed} (${pct(c.unsubscribed, c.reached)})` : "0"}</td>
                    <td className="num">{c.impact.leads || "–"}</td>
                    <td className="num">{c.impact.projects || "–"}</td>
                    <td className="num">
                      {c.impact.orders ? (
                        <>
                          {c.impact.orders}
                          {c.impact.orderAmount > 0 && <div className="small muted">{euro(c.impact.orderAmount)}</div>}
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">▲/▼ = mindestens 20 % über bzw. unter dem Durchschnitt. Spaltenüberschrift anklicken zum Sortieren.</p>

      <div className="insights-grid">
        <section>
          <div className="row" style={{ alignItems: "center" }}>
            <h3 style={{ flex: 1 }}>Wann lesen Ihre Empfänger?</h3>
            <select className="small-select" value={heatMode} onChange={(e) => setHeatMode(e.target.value as "opens" | "clicks")}>
              <option value="clicks">Klicks</option>
              <option value="opens">Öffnungen</option>
            </select>
          </div>
          <Heatmap grid={data.heat[heatMode]} unit={heatMode === "opens" ? "Öffnungen" : "Klicks"} />
        </section>
        <section>
          <h3>Themen</h3>
          {data.topics.length === 0 ? (
            <p className="hint">Noch keine Klicks auf Buttons/Bilder mit Interesse. Im Editor bei Button oder Bild „Interesse bei Klick“ wählen.</p>
          ) : (
            <TopicList topics={data.topics} />
          )}
        </section>
      </div>
    </div>
  );
}

function mark(r: number, avg: number) {
  if (avg <= 0 || r < 0) return null;
  if (r >= avg * 1.2) return <span aria-label="über Durchschnitt">▲</span>;
  if (r <= avg * 0.8) return <span aria-label="unter Durchschnitt">▼</span>;
  return null;
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

/** Wochentag × Stunde, ein Farbton (hell → dunkel = wenig → viel). */
function Heatmap({ grid, unit }: { grid: number[][]; unit: string }) {
  const max = Math.max(0, ...grid.flat());
  const total = grid.flat().reduce((a, b) => a + b, 0);
  if (total === 0) return <p className="hint">Noch keine Daten (letzte 180 Tage).</p>;
  const color = (v: number) => {
    if (v === 0) return "#f3f4f6";
    const t = Math.sqrt(v / max); // Wurzel, damit kleine Werte sichtbar bleiben
    // Grün-Rampe: hell #DDF3C8 → dunkel #2F6A0B
    const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
    return `rgb(${mix(0xdd, 0x2f)},${mix(0xf3, 0x6a)},${mix(0xc8, 0x0b)})`;
  };
  const cells = grid.flatMap((row, d) => row.map((v, h) => ({ d, h, v }))).sort((a, b) => b.v - a.v);
  const top = cells.slice(0, 3).filter((c) => c.v > 0);
  // Stärkste 3-Stunden-Fenster über alle Tage
  const byHour = Array.from({ length: 24 }, (_, h) => grid.reduce((n, row) => n + (row[h] ?? 0), 0));
  const byDay = grid.map((row) => row.reduce((a, b) => a + b, 0));
  const bestDay = byDay.indexOf(Math.max(...byDay));
  const bestHour = byHour.indexOf(Math.max(...byHour));
  return (
    <>
      <div className="table-wrap">
        <table className="heatmap" aria-label={`${unit} nach Wochentag und Uhrzeit`}>
          <tbody>
            {grid.map((row, d) => (
              <tr key={d}>
                <th>{DAYS[d]}</th>
                {row.map((v, h) => (
                  <td key={h} style={{ background: color(v) }} title={`${DAY_LONG[d]}, ${h}–${h + 1} Uhr: ${v} ${unit}`} />
                ))}
              </tr>
            ))}
            <tr className="hours">
              <th />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h}>{h % 3 === 0 ? h : ""}</th>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="small">
        Am aktivsten: <strong>{DAY_LONG[bestDay]}</strong>, rund um <strong>{bestHour} Uhr</strong>
        {top.length > 0 && <> · Spitzen: {top.map((c) => `${DAYS[c.d]} ${c.h} Uhr`).join(", ")}</>}.
      </p>
      <p className="hint">
        {total.toLocaleString("de-DE")} {unit} der letzten 180 Tage (deutsche Zeit). Achtung: Es zeigt, wann gelesen wird – das hängt auch davon ab, wann bisher
        versendet wurde. Am besten kurz vor den aktiven Zeiten versenden.
      </p>
    </>
  );
}

function TopicList({ topics }: { topics: Insights["topics"] }) {
  const max = Math.max(1, ...topics.map((t) => t.contacts));
  return (
    <ul className="link-stats">
      {topics.map((t) => (
        <li key={t.interest} title={`${t.clicks} Klicks insgesamt`}>
          <div className="link-stats-head">
            <span className="link-stats-label">{t.interest}</span>
            <strong>{t.contacts}</strong>
          </div>
          <div className="link-stats-bar">
            <div style={{ width: `${(t.contacts / max) * 100}%` }} />
          </div>
        </li>
      ))}
      <li className="hint">Zahl = Kontakte mit echtem Klick auf dieses Thema (alle Newsletter und Automationen).</li>
    </ul>
  );
}
