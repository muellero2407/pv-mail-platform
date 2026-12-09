import { useCallback, useEffect, useState } from "react";
import { leadApi, type LeadList, type LeadRow } from "./api";

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const num = new Intl.NumberFormat("de-DE");
const fmtDate = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");

const SOURCE_LABEL: Record<string, string> = { google_ads: "Google Ads", meta_ads: "Meta", landingpage: "Landingpage" };
const CONTACT_STATUS: Record<string, string> = {
  none: "keine Einwilligung",
  pending: "DOI ausstehend",
  subscribed: "angemeldet",
  unsubscribed: "abgemeldet",
  bounced: "unzustellbar",
  complained: "Beschwerde",
};

export function LeadsPage() {
  const [q, setQ] = useState("");
  const [tests, setTests] = useState(false);
  const [data, setData] = useState<LeadList | null>(null);
  const [items, setItems] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    async (offset = 0) => {
      setLoading(true);
      try {
        const res = await leadApi.list({ q: q.trim(), tests, offset });
        setData(res);
        setItems((prev) => (offset === 0 ? res.items : [...prev, ...res.items]));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [q, tests],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(0), 250);
    return () => clearTimeout(t);
  }, [load]);

  const google = data?.summary.find((s) => s.source === "google_ads");

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* Kopieren nicht erlaubt – Adresse steht ja sichtbar da */
    }
  }

  return (
    <>
      <h1>Leads</h1>
      <section className="card">
        <h2>Google-Ads-Lead-Formulare</h2>
        <p className="small">
          Webhook-Adresse für das Lead-Formular in Google Ads (Feld „Webhook-URL“):
        </p>
        {data && (
          <div className="row wrap">
            <code className="address">{data.webhooks.google_ads}</code>
            <button type="button" className="secondary small-button" onClick={() => void copy(data.webhooks.google_ads)}>
              {copied ? "Kopiert" : "Kopieren"}
            </button>
          </div>
        )}
        <p className="hint">
          Den Schlüssel („Schlüssel“ im Lead-Formular) legst du selbst fest und trägst ihn beim Worker <strong>pv-mail-public</strong> als
          Geheimnis <code>GOOGLE_ADS_LEAD_KEY</code> ein. Ein Lead ist <strong>keine</strong> Newsletter-Einwilligung: neue Kontakte bekommen
          den Status „keine Einwilligung“.
        </p>
        <div className="stats">
          <div className="stat">
            <div className="stat-value">{google ? num.format(google.leads) : "0"}</div>
            <div className="stat-label">Leads insgesamt</div>
          </div>
          <div className="stat">
            <div className="stat-value">{google ? num.format(google.last_7d) : "0"}</div>
            <div className="stat-label">letzte 7 Tage</div>
          </div>
          <div className="stat">
            <div className="stat-value">{google ? num.format(google.tests) : "0"}</div>
            <div className="stat-label">Test-Leads</div>
          </div>
          <div className="stat">
            <div className="stat-value small">{fmtDate(google?.last_at ?? null)}</div>
            <div className="stat-label">zuletzt empfangen</div>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Eingegangene Leads</h2>
        <div className="row filters wrap">
          <input type="search" placeholder="Name, E-Mail oder Kampagnen-ID suchen …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Leads suchen" />
          <label className="check-inline">
            <input type="checkbox" checked={tests} onChange={(e) => setTests(e.target.checked)} /> Test-Leads anzeigen
          </label>
        </div>
        {error && <p className="msg error">Fehler: {error}</p>}
        <p className="hint">{loading ? "Lade …" : `${num.format(data?.total ?? 0)} ${data?.total === 1 ? "Lead" : "Leads"}`}</p>
        {items.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Eingang</th>
                  <th>Quelle</th>
                  <th>Name</th>
                  <th>E-Mail / Telefon</th>
                  <th>Kampagne</th>
                  <th>Kontakt</th>
                </tr>
              </thead>
              <tbody>
                {items.map((l) => {
                  const name = [l.first_name, l.last_name].filter(Boolean).join(" ");
                  return (
                    <tr key={l.id}>
                      <td className="nowrap">{fmtDate(l.received_at)}</td>
                      <td className="nowrap">
                        {SOURCE_LABEL[l.source] ?? l.source}
                        {l.is_test === 1 && <span className="badge warn"> Test</span>}
                      </td>
                      <td>{name || <span className="muted">–</span>}</td>
                      <td className="address">
                        {l.email ?? <span className="muted">–</span>}
                        {l.phone && <div className="small muted">{l.phone}</div>}
                      </td>
                      <td className="small nowrap">
                        {l.campaign_id ?? "–"}
                        {l.has_click_id === 1 && <div className="muted">mit {l.click_id_type ?? "Klick-ID"}</div>}
                      </td>
                      <td className="small nowrap">
                        {l.contact_id ? (
                          <>
                            <span className={`badge ${l.contact_status === "subscribed" ? "ok" : "neutral"}`}>
                              {CONTACT_STATUS[l.contact_status ?? ""] ?? l.contact_status}
                            </span>
                            <div className="muted">{l.in_photovate ? "in Photovate" : "nur bei uns"}</div>
                          </>
                        ) : (
                          <span className="muted">{l.is_test === 1 ? "Test – kein Kontakt" : "–"}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && items.length < data.total && (
          <button type="button" className="secondary" disabled={loading} onClick={() => void load(items.length)}>
            Weitere laden
          </button>
        )}
      </section>
    </>
  );
}
