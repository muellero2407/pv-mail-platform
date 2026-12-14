import { useEffect, useState } from "react";
import { ApiError, request } from "./api";
import { PLATFORM_LABEL, type AdPlatform } from "./AdsPage";

type Stage = "lead" | "project" | "order";
const STAGES: Stage[] = ["lead", "project", "order"];
const STAGE_LABEL: Record<Stage, string> = { lead: "Anfrage", project: "Projekt angelegt", order: "Auftrag" };

interface Settings {
  google: { enabled: boolean; accountId: string | null; actions: Partial<Record<Stage, string>> };
  meta: { enabled: boolean; datasetId: string | null; stages: Record<Stage, boolean>; testEventCode: string | null };
}

interface Item {
  id: string;
  platform: AdPlatform;
  stage: Stage;
  identifier_type: string;
  event_time: string;
  value: number | null;
  status: "pending" | "sent" | "failed" | "skipped";
  attempts: number;
  last_error: string | null;
  deal_number: string | null;
  sent_at: string | null;
}

interface Data {
  settings: Settings;
  items: Item[];
  counts: { platform: AdPlatform; status: string; n: number }[];
  accounts: { id: string; platform: AdPlatform; name: string | null; external_id: string }[];
  orderStatusConfigured: boolean;
  configured: Record<AdPlatform, boolean>;
}

const api = {
  load: () => request<Data>("/api/admin/ads/conversions"),
  save: (s: Settings) => request<{ ok: true }>("/api/admin/ads/conversions/settings", { method: "PUT", body: JSON.stringify(s) }),
  actions: (account: string) => request<{ items: { id: string; name: string }[] }>(`/api/admin/ads/conversions/google-actions?account=${encodeURIComponent(account)}`),
  testGoogle: () => request<{ ok: true }>("/api/admin/ads/conversions/test-google", { method: "POST", body: "{}" }),
  retry: (id: string) => request<{ ok: true }>(`/api/admin/ads/conversions/${id}/retry`, { method: "POST", body: "{}" }),
};

const errText = (e: unknown) => (e instanceof ApiError && e.detail ? `${e.message}: ${e.detail}` : e instanceof Error ? e.message : String(e));
const ID_LABEL: Record<string, string> = { gclid: "Google-Klick", gbraid: "Google-Klick (iOS)", wbraid: "Google-Klick (iOS)", fbclid: "Meta-Klick", meta_lead_id: "Meta-Lead-Formular" };
const STATUS: Record<Item["status"], [string, string]> = { pending: ["neutral", "wartet"], sent: ["ok", "gemeldet"], failed: ["error", "fehlgeschlagen"], skipped: ["warn", "übersprungen"] };

/** Einstellungen → Werbekonten: Conversions an Google Ads und Meta zurückmelden. */
export function ConversionSettings() {
  const [data, setData] = useState<Data | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [actions, setActions] = useState<{ id: string; name: string }[] | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .load()
      .then((d) => {
        setData(d);
        setS(d.settings);
      })
      .catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));
  useEffect(() => {
    void load();
  }, []);

  const googleAccounts = data?.accounts.filter((a) => a.platform === "google_ads") ?? [];
  useEffect(() => {
    if (!s?.google.accountId) return setActions(null);
    api
      .actions(s.google.accountId)
      .then((r) => setActions(r.items))
      .catch((e: unknown) => {
        setActions([]);
        setMsg({ kind: "error", text: `Conversion-Aktionen konnten nicht geladen werden: ${errText(e)}` });
      });
  }, [s?.google.accountId]);

  if (!data || !s) return msg ? <p className={`msg ${msg.kind}`}>{msg.text}</p> : <p className="muted">Lade …</p>;

  const set = (fn: (x: Settings) => void) => {
    const next = structuredClone(s);
    fn(next);
    setS(next);
  };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: "ok", text: ok });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  const count = (p: AdPlatform, st: string) => data.counts.find((c) => c.platform === p && c.status === st)?.n ?? 0;

  return (
    <section className="card">
      <h2>Conversions zurückmelden</h2>
      <p>
        Meldet Google Ads und Meta, welche Werbeklicks zu einer <strong>Anfrage</strong>, einem <strong>Projekt</strong> oder einem <strong>Auftrag</strong> in Photovate
        geführt haben. So lernen die Plattformen, Anzeigen eher Menschen zu zeigen, die wirklich kaufen. Läuft automatisch im Minutentakt nach dem Photovate-Abgleich.
      </p>
      <p className="hint">
        Übertragen werden nur die Klick-Kennung der Anzeige (gclid/wbraid bzw. fbclid) oder die Meta-Lead-ID, Zeitpunkt, Stufe und beim Auftrag der Auftragswert aus
        Photovate – <strong>keine Namen, E-Mail-Adressen oder Telefonnummern</strong>. Gemeldet wird nur, was nach dem Einschalten passiert. Bitte die
        Datenschutzerklärung um diese Übermittlung ergänzen (rechtlich prüfen lassen).
      </p>
      {!data.orderStatusConfigured && (
        <p className="msg warn">
          Für die Stufe „Auftrag“ muss festgelegt sein, welche Photovate-Status als Auftrag zählen: <a href="#/einstellungen/auswertung">Einstellungen → Auswertung</a>.
        </p>
      )}

      <div className="ads-platform">
        <div className="row" style={{ alignItems: "center" }}>
          <h3 style={{ flex: 1, margin: 0 }}>Google Ads</h3>
          <label className="check-inline">
            <input type="checkbox" checked={s.google.enabled} onChange={(e) => set((x) => void (x.google.enabled = e.target.checked))} disabled={!data.configured.google_ads} /> eingeschaltet
          </label>
        </div>
        {!data.configured.google_ads ? (
          <p className="muted small">Zuerst oben das Google-Dienstkonto einrichten.</p>
        ) : (
          <>
            <label>
              Google-Ads-Konto
              <select value={s.google.accountId ?? ""} onChange={(e) => set((x) => void (x.google.accountId = e.target.value || null))}>
                <option value="">– wählen –</option>
                {googleAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name ?? a.external_id}
                  </option>
                ))}
              </select>
            </label>
            {s.google.accountId && (
              <table className="kv">
                <tbody>
                  {STAGES.map((st) => (
                    <tr key={st}>
                      <th>{STAGE_LABEL[st]}</th>
                      <td>
                        <select value={s.google.actions[st] ?? ""} onChange={(e) => set((x) => void (e.target.value ? (x.google.actions[st] = e.target.value) : delete x.google.actions[st]))}>
                          <option value="">nicht melden</option>
                          {(actions ?? []).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {actions && actions.length === 0 && (
              <p className="msg warn small">Im Konto gibt es noch keine Conversion-Aktion vom Typ „Import aus Klicks“ – siehe Anleitung.</p>
            )}
            <p className="muted small">
              30 Tage: {count("google_ads", "sent")} gemeldet · {count("google_ads", "pending")} wartend · {count("google_ads", "failed")} fehlgeschlagen
            </p>
          </>
        )}
        <details>
          <summary>Anleitung: Google einrichten</summary>
          <ol className="ads-steps">
            <li>
              In der <strong>Google Cloud Console</strong> im Projekt des Dienstkontos die <strong>Data Manager API</strong> aktivieren (kostenlos). Google verlangt diese
              neue Schnittstelle seit Juni 2026 für Conversion-Rückmeldungen.
            </li>
            <li>
              Unter „IAM und Verwaltung → IAM“ dem Dienstkonto die Rolle <strong>Service Usage Consumer</strong> geben.
            </li>
            <li>
              In <strong>Google Ads</strong>: Ziele → Conversions → Neue Conversion-Aktion → <strong>Importieren</strong> → Conversions aus Klicks (Quelle „Website (Import aus
              Klicks)“). Je Stufe eine Aktion anlegen, z. B. „Auftrag (MC)“ mit „unterschiedlichen Werten je Conversion“ und „Projekt (MC)“. Für die Gebotsstrategie
              später die Auftrags-Aktion als primäres Ziel nutzen.
            </li>
            <li>Hier Konto und Aktionen wählen, einschalten, speichern und „Verbindung prüfen“.</li>
          </ol>
          <p className="hint">Menü-Bezeichnungen bei Google und Meta können leicht abweichen.</p>
          <p className="hint">Website-Anfragen werden nur gemeldet, wenn sie mit gclid/wbraid ankommen (Einbau-Code liest sie aus der Adresse). Die Stufe „Anfrage“ meist leer lassen, wenn Google die Anfrage schon per Website-Tag zählt.</p>
        </details>
      </div>

      <div className="ads-platform">
        <div className="row" style={{ alignItems: "center" }}>
          <h3 style={{ flex: 1, margin: 0 }}>Meta (Conversions API)</h3>
          <label className="check-inline">
            <input type="checkbox" checked={s.meta.enabled} onChange={(e) => set((x) => void (x.meta.enabled = e.target.checked))} disabled={!data.configured.meta} /> eingeschaltet
          </label>
        </div>
        {!data.configured.meta ? (
          <p className="muted small">Zuerst oben den Meta-Zugangsschlüssel einrichten.</p>
        ) : (
          <>
            <label>
              Datensatz-ID (Pixel-ID)
              <input value={s.meta.datasetId ?? ""} inputMode="numeric" onChange={(e) => set((x) => void (x.meta.datasetId = e.target.value.trim() || null))} style={{ maxWidth: 260 }} />
            </label>
            <div className="row wrap" style={{ gap: 16, margin: "8px 0" }}>
              {STAGES.map((st) => (
                <label key={st} className="check-inline">
                  <input type="checkbox" checked={s.meta.stages[st]} onChange={(e) => set((x) => void (x.meta.stages[st] = e.target.checked))} /> {STAGE_LABEL[st]}
                </label>
              ))}
            </div>
            <label>
              Test-Code (optional, aus „Ereignisse testen“)
              <input value={s.meta.testEventCode ?? ""} onChange={(e) => set((x) => void (x.meta.testEventCode = e.target.value.trim() || null))} style={{ maxWidth: 200 }} />
            </label>
            <p className="muted small">
              30 Tage: {count("meta", "sent")} gemeldet · {count("meta", "pending")} wartend · {count("meta", "failed") + count("meta", "skipped")} fehlgeschlagen/übersprungen
            </p>
          </>
        )}
        <details>
          <summary>Anleitung: Meta einrichten</summary>
          <ol className="ads-steps">
            <li>
              Im <strong>Events Manager</strong> den Datensatz (Pixel) wählen, der die CRM-Ereignisse bekommen soll, und dessen ID kopieren. Die bestehende „Conversions API
              Application“ bleibt unverändert.
            </li>
            <li>
              In der <strong>Business-Verwaltung</strong> → Systemnutzer „pv-mail“ → Assets zuweisen → <strong>Datensätze/Pixel</strong> → diesen Datensatz mit vollem Zugriff
              hinzufügen. Der vorhandene Zugangsschlüssel (META_ADS_ACCESS_TOKEN) wird weiterverwendet.
            </li>
            <li>Hier die ID eintragen, Stufen wählen, einschalten und speichern.</li>
            <li>Zum Ausprobieren unter „Ereignisse testen“ einen Test-Code holen und hier eintragen; danach wieder leeren.</li>
          </ol>
          <p className="hint">
            Meta nimmt Ereignisse nur bis 7 Tage rückwirkend an – deshalb wird sofort nach dem Photovate-Abgleich gemeldet. Anfragen aus Meta-Lead-Formularen gehen im
            CRM-Format mit Lead-ID (für das Kampagnenziel „Conversion-Leads“), Website-Anfragen mit Meta-Klick-Kennung.
          </p>
        </details>
      </div>

      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <div className="row">
        <button type="button" disabled={busy} onClick={() => run(() => api.save(s), "Gespeichert.")}>
          Speichern
        </button>
        {s.google.enabled && (
          <button type="button" className="secondary" disabled={busy} onClick={() => run(() => api.testGoogle(), "Google: Verbindung in Ordnung (nur geprüft, nichts übertragen).")}>
            Google-Verbindung prüfen
          </button>
        )}
      </div>

      {data.items.length > 0 && (
        <details style={{ marginTop: 16 }}>
          <summary>Letzte Meldungen ({data.items.length})</summary>
          <table>
            <thead>
              <tr>
                <th>Zeitpunkt</th>
                <th>Plattform</th>
                <th>Stufe</th>
                <th>Projekt</th>
                <th>Kennung</th>
                <th className="num">Wert</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.id}>
                  <td>{new Date(i.event_time).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}</td>
                  <td>{PLATFORM_LABEL[i.platform]}</td>
                  <td>{STAGE_LABEL[i.stage]}</td>
                  <td>{i.deal_number ?? "–"}</td>
                  <td className="small">{ID_LABEL[i.identifier_type] ?? i.identifier_type}</td>
                  <td className="num">{i.value ? i.value.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }) : "–"}</td>
                  <td>
                    <span className={`badge ${STATUS[i.status][0]}`} title={i.last_error ?? ""}>
                      {STATUS[i.status][1]}
                    </span>
                    {i.last_error && i.status !== "sent" && <div className="small muted">{i.last_error}</div>}
                    {i.status === "failed" && (
                      <button type="button" className="secondary small-button" disabled={busy} onClick={() => run(() => api.retry(i.id), "Wird erneut versucht.")}>
                        erneut
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
