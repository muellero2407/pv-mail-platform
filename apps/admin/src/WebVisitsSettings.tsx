import { useEffect, useState } from "react";
import type { WebVisitSettings } from "@pv/shared";
import { request } from "./api";
import { ContactModal } from "./ContactsPage";

interface Overview {
  settings: WebVisitSettings;
  hosts: string[];
  scriptUrl: string | null;
  pages30: number;
  visits30: number;
  contacts30: number;
  topPages: { host: string; path: string; title: string | null; count: number; contacts: number }[];
  recentContacts: { contactId: string; name: string; pages: number; visits: number; lastAt: string }[];
}

const num = new Intl.NumberFormat("de-DE");
const fmt = (s: string) => new Date(s).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });

export const SERVICE_DESCRIPTION =
  "Wenn Sie uns über einen Link in unseren E-Mails besuchen oder unser Anfrageformular nutzen, erkennen wir Sie bei weiteren Besuchen wieder und sehen, welche Seiten Sie sich ansehen. So können wir Sie gezielter beraten. Dafür speichern wir eine Kennung im Speicher Ihres Browsers (localStorage). Die Daten bleiben bei uns und werden nicht an Dritte weitergegeben. Besucher ohne Kennung werden nicht erfasst.";

/** Einstellungen → Website-Besuche. */
export function WebVisitsSettings() {
  const [data, setData] = useState<Overview | null>(null);
  const [s, setS] = useState<WebVisitSettings | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    try {
      const d = await request<Overview>("/api/admin/web-visits");
      setData(d);
      setS(d.settings);
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save(next: WebVisitSettings) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ settings: WebVisitSettings }>("/api/admin/web-visits/settings", { method: "PUT", body: JSON.stringify(next) });
      setS(r.settings);
      setData((d) => (d ? { ...d, settings: r.settings } : d));
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function copy(what: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* Text steht sichtbar da */
    }
  }

  if (!data || !s) return msg ? <p className={msg.kind}>{msg.text}</p> : <p className="muted">Lädt …</p>;
  const dirty = JSON.stringify(s) !== JSON.stringify(data.settings);
  const optIn = data.scriptUrl ? `<script src="${data.scriptUrl}" data-service="${s.serviceId}"></script>` : "";
  const optOut = `<script>try { localStorage.removeItem("mc_vid"); } catch (e) {}</script>`;

  return (
    <>
      <h1>Website-Besuche</h1>
      <p className="muted">
        Zeigt, welche Seiten Ihrer Website <strong>bekannte Kontakte</strong> besuchen – z. B. „3× Wärmepumpe in 14 Tagen“. Erkannt wird nur,
        wer vorher auf einen Link in einer unserer E-Mails geklickt oder das Anfrageformular abgeschickt hat, und nur, wenn er im
        Cookie-Banner zugestimmt hat. Anonyme Besucher werden nie erfasst. Gespeichert werden Website, Seite (ohne Abfrageteil),
        Seitentitel und die Herkunfts-Website – keine IP-Adresse, kein Browser. Die Daten bleiben bei uns.
      </p>

      <section className="card">
        <label className="check-inline">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Website-Besuche erfassen
        </label>
        <p className="hint">
          Ausgeschaltet liefert das Skript nichts aus, und Links in Mails bekommen keine Kennung. Erst einschalten, wenn der Dienst im
          Cookie-Banner eingerichtet und die Datenschutzerklärung ergänzt ist.
        </p>
        <div className="row wrap" style={{ gap: 16, marginTop: 8 }}>
          <label>
            Dienst-ID in Borlabs
            <input value={s.serviceId} onChange={(e) => setS({ ...s, serviceId: e.target.value })} style={{ display: "block", width: 200 }} />
          </label>
          <label>
            Besuche aufbewahren
            <select value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} style={{ display: "block" }}>
              {[90, 180, 365].map((d) => (
                <option key={d} value={d}>
                  {d} Tage
                </option>
              ))}
              {![90, 180, 365].includes(s.retentionDays) && <option value={s.retentionDays}>{s.retentionDays} Tage</option>}
            </select>
          </label>
        </div>
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <button type="button" onClick={() => void save(s)} disabled={!dirty || busy}>
            Speichern
          </button>
          {msg && <span className={msg.kind}>{msg.text}</span>}
        </div>
      </section>

      <section className="card">
        <h2>Einrichten im Cookie-Banner (Borlabs Cookie)</h2>
        <p className="small">
          Gilt für jede Website: {data.hosts.length ? data.hosts.join(", ") : "– (keine eigenen Domains hinterlegt)"}. In WordPress unter
          Borlabs Cookie einen <strong>neuen eigenen Dienst</strong> anlegen:
        </p>
        <ol className="small web-steps">
          <li>
            Name: <code>Besuchserkennung (Müller systems)</code>, Dienst-ID: <code>{s.serviceId}</code> (muss genau so lauten), Gruppe:
            „Marketing“.
          </li>
          <li>
            Beschreibung (Vorschlag, bitte rechtlich prüfen lassen):
            <textarea className="snippet" readOnly rows={4} value={SERVICE_DESCRIPTION} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="secondary small-button" onClick={() => void copy("desc", SERVICE_DESCRIPTION)}>
              {copied === "desc" ? "Kopiert" : "Beschreibung kopieren"}
            </button>
          </li>
          <li>
            Opt-in-Code (wird erst nach Zustimmung ausgeführt):
            <textarea className="snippet" readOnly rows={2} value={optIn} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="secondary small-button" onClick={() => void copy("in", optIn)} disabled={!optIn}>
              {copied === "in" ? "Kopiert" : "Opt-in-Code kopieren"}
            </button>
          </li>
          <li>
            Opt-out-Code (löscht die Kennung bei Widerruf):
            <textarea className="snippet" readOnly rows={2} value={optOut} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="secondary small-button" onClick={() => void copy("out", optOut)}>
              {copied === "out" ? "Kopiert" : "Opt-out-Code kopieren"}
            </button>
          </li>
          <li>
            Als Speicher angeben: <code>mc_vid</code> (localStorage, bis zum Widerruf). Anbieter: Müller systems GmbH (eigener Dienst).
          </li>
          <li>Datenschutzerklärung um einen Absatz „Wiedererkennung bekannter Besucher“ ergänzen.</li>
        </ol>
        <p className="hint">
          Das Skript prüft zusätzlich selbst, ob der Borlabs-Dienst mit dieser ID eingewilligt ist, und löscht die Kennung, sobald die
          Zustimmung widerrufen wird.
        </p>
      </section>

      <section className="card">
        <h2>Letzte 30 Tage</h2>
        <div className="stats">
          <div className="stat">
            <div className="stat-value">{num.format(data.contacts30)}</div>
            <div className="stat-label">Kontakte</div>
          </div>
          <div className="stat">
            <div className="stat-value">{num.format(data.visits30)}</div>
            <div className="stat-label">Besuche</div>
          </div>
          <div className="stat">
            <div className="stat-value">{num.format(data.pages30)}</div>
            <div className="stat-label">Seitenaufrufe</div>
          </div>
        </div>
        {data.topPages.length > 0 ? (
          <div className="row wrap" style={{ alignItems: "flex-start", gap: 24 }}>
            <div style={{ flex: "1 1 320px" }}>
              <h3>Meistbesuchte Seiten</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Seite</th>
                    <th className="num">Kontakte</th>
                    <th className="num">Aufrufe</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topPages.map((p) => (
                    <tr key={p.host + p.path}>
                      <td>
                        {p.title || p.path}
                        <div className="small muted">
                          {p.host}
                          {p.path}
                        </div>
                      </td>
                      <td className="num">{p.contacts}</td>
                      <td className="num">{p.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ flex: "1 1 280px" }}>
              <h3>Zuletzt auf der Website</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Kontakt</th>
                    <th className="num">Besuche</th>
                    <th>Zuletzt</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentContacts.map((r) => (
                    <tr key={r.contactId}>
                      <td>
                        <button type="button" className="link" onClick={() => setOpen(r.contactId)}>
                          {r.name}
                        </button>
                        <div className="small muted">{r.pages} Seiten</div>
                      </td>
                      <td className="num">{r.visits}</td>
                      <td className="small">{fmt(r.lastAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="muted small">Noch keine Besuche erfasst.</p>
        )}
      </section>
      {open && <ContactModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
