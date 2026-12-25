import { ConversionSettings } from "./AdsConversions";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { adsApi, PLATFORM_LABEL, type AdAccount, type AdPlatform } from "./AdsPage";

const ERR: Record<string, string> = {
  invalid_account_id: "Kontonummer ungültig (Google: 10 Ziffern, z. B. 123-456-7890; Meta: Zahl, z. B. act_123456789).",
  invalid_login_customer_id: "Verwaltungskonto-ID ungültig (10 Ziffern).",
  not_configured: "Der Zugangsschlüssel fehlt noch im Worker (siehe Anleitung).",
  exists: "Dieses Konto ist bereits verbunden.",
  connection_failed: "Verbindung fehlgeschlagen",
};

export function AdsSettings() {
  const [items, setItems] = useState<AdAccount[]>([]);
  const [configured, setConfigured] = useState<Record<AdPlatform, boolean>>({ google_ads: false, meta: false });
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await adsApi.accounts();
    setItems(r.items);
    setConfigured(r.configured);
  }, []);
  useEffect(() => {
    load().catch((e: unknown) => setMsg({ kind: "error", text: String(e) }));
  }, [load]);

  const errText = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e);
    const detail = e instanceof ApiError ? e.detail : undefined;
    return detail ? `${ERR[m] ?? "Fehler"}: ${detail}` : (ERR[m] ?? m);
  };

  async function sync(a: AdAccount) {
    setBusy(a.id);
    setMsg(null);
    try {
      const r = await adsApi.sync(a.id);
      setMsg({ kind: "ok", text: `„${a.name ?? a.external_id}“ abgerufen: ${r.rows} Tageswerte (letzte 30 Tage).` });
    } catch (e) {
      setMsg({ kind: "error", text: `Abruf fehlgeschlagen: ${errText(e)}` });
    } finally {
      setBusy(null);
      await load();
    }
  }

  async function remove(a: AdAccount) {
    if (!confirm(`„${a.name ?? a.external_id}“ entfernen? Die hier gespeicherten Kennzahlen werden gelöscht. Bei ${PLATFORM_LABEL[a.platform]} ändert sich nichts.`)) return;
    await adsApi.remove(a.id);
    await load();
  }

  return (
    <>
      <h1>Werbekonten</h1>
      <p className="muted">
        Verbindet Google Ads und Meta mit der Seite <a href="#/werbung">Werbung</a>. Das Marketing Cockpit liest Kennzahlen (Ausgaben, Klicks, Conversions) –
        einmal täglich ab 6 Uhr und auf Knopfdruck. Kampagnen werden nur auf der Seite Werbung über „Steuern“ verändert (pausieren, aktivieren, Tagesbudget) –
        immer erst nach Prüfung und Ihrer ausdrücklichen Bestätigung, mit Protokoll. Beide Schnittstellen sind kostenlos.
      </p>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      {(["google_ads", "meta"] as AdPlatform[]).map((p) => (
        <PlatformCard key={p} platform={p} configured={configured[p]} accounts={items.filter((a) => a.platform === p)} busy={busy} onSync={sync} onRemove={remove} onAdded={load} errText={errText} />
      ))}
      <ConversionSettings key={items.map((a) => a.id).join(",")} />
    </>
  );
}

function PlatformCard(props: {
  platform: AdPlatform;
  configured: boolean;
  accounts: AdAccount[];
  busy: string | null;
  onSync: (a: AdAccount) => void;
  onRemove: (a: AdAccount) => void;
  onAdded: () => Promise<void>;
  errText: (e: unknown) => string;
}) {
  const { platform: p } = props;
  const [id, setId] = useState("");
  const [login, setLogin] = useState("");
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setAdding(true);
    setErr(null);
    try {
      await adsApi.add(p, id, p === "google_ads" ? login : undefined);
      setId("");
      setLogin("");
      await props.onAdded();
    } catch (ex) {
      setErr(props.errText(ex));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="card">
      <h2>
        {PLATFORM_LABEL[p]}{" "}
        <span className={`badge ${props.configured ? "ok" : "warn"}`}>{props.configured ? "Zugangsschlüssel hinterlegt" : "Zugangsschlüssel fehlt"}</span>
      </h2>
      {props.accounts.map((a) => (
        <div key={a.id} className="ads-platform">
          <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: 1 }}>
              <strong>{a.name ?? "(ohne Namen)"}</strong> <span className="muted small">{p === "meta" ? `act_${a.external_id}` : a.external_id.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3")}</span>
              <div className="small muted">
                {[a.currency, a.account_status, a.campaigns ? `${a.campaigns} Kampagnen` : null].filter(Boolean).join(" · ")}
                {a.last_sync_at ? ` · zuletzt abgerufen ${new Date(a.last_sync_at).toLocaleString("de-DE")}` : " · noch nicht abgerufen"}
              </div>
            </div>
            <label className="check-inline">
              <input
                type="checkbox"
                checked={!!a.active}
                onChange={async (e) => {
                  await adsApi.setActive(a.id, e.target.checked);
                  await props.onAdded();
                }}
              />
              täglich abrufen
            </label>
            <button type="button" className="secondary" disabled={props.busy === a.id || !props.configured} onClick={() => props.onSync(a)}>
              {props.busy === a.id ? "Rufe ab …" : "Jetzt abrufen"}
            </button>
            <button type="button" className="secondary danger" onClick={() => props.onRemove(a)}>
              Entfernen
            </button>
          </div>
          {a.last_error && <p className="msg warn">Letzter Abruf fehlgeschlagen: {a.last_error}</p>}
        </div>
      ))}
      <form onSubmit={add} className="row" style={{ flexWrap: "wrap" }}>
        <input
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder={p === "google_ads" ? "Kunden-ID, z. B. 123-456-7890" : "Werbekonto-ID, z. B. act_123456789"}
          aria-label="Kontonummer"
          required
        />
        {p === "google_ads" && (
          <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="Verwaltungskonto-ID (nur falls vorhanden)" aria-label="Verwaltungskonto" />
        )}
        <button type="submit" disabled={adding || !props.configured}>
          {adding ? "Prüfe Verbindung …" : "Konto verbinden"}
        </button>
      </form>
      {err && <p className="msg error">{err}</p>}
      <details>
        <summary>Anleitung: {PLATFORM_LABEL[p]} einrichten</summary>
        {p === "google_ads" ? (
          <ol className="ads-steps">
            <li>
              In der <strong>Google Cloud Console</strong> (console.cloud.google.com) ein Projekt anlegen, z. B. „MC Werbe-Cockpit“, und dort die{" "}
              <strong>Google Ads API</strong> aktivieren (kostenlos, keine Zahlungsdaten nötig).
            </li>
            <li>
              Auf der Seite der Google Ads API im Projekt die Zugangsstufe <strong>„Explorer“</strong> beantragen (für echte Werbekonten nötig; Prüfung meist
              automatisch).
            </li>
            <li>
              Unter „IAM und Verwaltung → Dienstkonten“ ein <strong>Dienstkonto</strong> anlegen (ohne Rollen) und unter „Schlüssel“ einen{" "}
              <strong>JSON-Schlüssel</strong> herunterladen. Sperrt eine Richtlinie das Erstellen von Schlüsseln, bitte Bescheid geben.
            </li>
            <li>
              In <strong>Google Ads</strong>: Verwaltung → Zugriff und Sicherheit → „+“ → die E-Mail-Adresse des Dienstkontos (…@….iam.gserviceaccount.com)
              eintragen, Zugriffsstufe <strong>Standard</strong> (nötig für „Steuern“). Wer nur Zahlen sehen will, wählt <strong>Nur Lesezugriff</strong> –
              dann schlägt „Steuern“ mit einem Berechtigungsfehler fehl.
            </li>
            <li>
              Im Cloudflare-Dashboard beim Worker <strong>pv-mail-platform</strong> → Einstellungen → Variablen und Geheimnisse → Typ <em>Geheimnis</em>:{" "}
              <code>GOOGLE_ADS_SERVICE_ACCOUNT</code> = kompletter Inhalt der JSON-Datei. Datei danach sicher löschen.
            </li>
            <li>Hier die 10-stellige Kunden-ID (oben rechts in Google Ads) eintragen und „Konto verbinden“ klicken.</li>
          </ol>
        ) : (
          <ol className="ads-steps">
            <li>
              In der <strong>Meta Business-Verwaltung</strong> → Nutzer → Systemnutzer → „pv-mail“: unter „Assets zuweisen“ das <strong>Werbekonto</strong> hinzufügen – Berechtigung
              „Kampagnen verwalten“ (für „Steuern“) bzw. nur „Leistung ansehen“, wenn nur Zahlen gelesen werden sollen.
            </li>
            <li>
              Beim Systemnutzer „Token generieren“: App „Marketing Cockpit“, Berechtigungen <strong>ads_read</strong> und <strong>ads_management</strong> (für „Steuern“), Ablauf „Nie“.
              Ein Token nur mit ads_read genügt für die Zahlen.
            </li>
            <li>
              Im Cloudflare-Dashboard beim Worker <strong>pv-mail-platform</strong> → Variablen und Geheimnisse → Typ <em>Geheimnis</em>:{" "}
              <code>META_ADS_ACCESS_TOKEN</code> = das Token.
            </li>
            <li>
              Hier die Werbekonto-ID eintragen (Werbeanzeigenmanager, oben links, bzw. in der Adresszeile <code>act=…</code>) und „Konto verbinden“ klicken.
            </li>
          </ol>
        )}
      </details>
    </section>
  );
}
