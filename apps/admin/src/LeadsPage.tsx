import { useCallback, useEffect, useState } from "react";
import { ApiError, leadApi, type LeadList, type LeadRow } from "./api";
import { ContactModal } from "./ContactsPage";
import { LeadModal } from "./LeadModal";

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const num = new Intl.NumberFormat("de-DE");
const fmtDate = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");

const SOURCE_LABEL: Record<string, string> = { google_ads: "Google Ads", meta_ads: "Meta", landingpage: "Website", whatsapp: "WhatsApp" };
const CONTACT_STATUS: Record<string, string> = {
  none: "keine Einwilligung",
  pending: "Bestätigung ausstehend",
  subscribed: "Abonnent",
  unsubscribed: "abgemeldet",
  bounced: "unzustellbar",
  complained: "Beschwerde",
};

/**
 * Einbau-Code für die Website: bettet das Anfrageformular ein und gibt gclid/fbclid/utm aus der aktuellen
 * Seitenadresse weiter. Speichert selbst NICHTS im Browser (kein localStorage/Cookie → keine Einwilligung
 * nach § 25 TDDDG nötig). Gemerkte Klicks liefert nur das Skript /f/a.js nach Einwilligung (AdClickCard).
 */
function embedSnippet(formUrl: string): string {
  return `<div id="pv-anfrage"></div>
<script>
(function () {
  var box = document.getElementById("pv-anfrage");
  if (!box) return;
  var keys = ["gclid","gbraid","wbraid","fbclid","utm_source","utm_medium","utm_campaign","utm_term","utm_content"];
  var p = new URLSearchParams(location.search);
  var q = new URLSearchParams({ embed: "1", source: "website", page: location.origin + location.pathname });
  keys.forEach(function (k) { if (p.get(k)) q.set(k, p.get(k)); });
  var f = document.createElement("iframe");
  f.src = "${formUrl}?" + q.toString();
  f.title = "Anfrageformular";
  f.style.cssText = "width:100%;height:900px;border:0;";
  box.appendChild(f);
  window.addEventListener("message", function (e) {
    if (e.source === f.contentWindow && e.data && e.data.type === "pv-anfrage-height") f.style.height = (e.data.height + 20) + "px";
  });
})();
</script>`;
}

/** Opt-in-Code des Borlabs-Dienstes „Werbe-Klick merken“ (Skript /f/a.js, siehe apps/api/src/web/ad-click.ts). */
const adOptIn = (url: string) => `<script src="${url}" data-service="mc-werbung" defer></script>`;
const AD_OPT_OUT = `<script>try { localStorage.removeItem("mc_ad"); } catch (e) {}</script>`;
const AD_PHP_LINE = `'mc_ad' => isset($_POST['mc_ad']) ? wp_unslash($_POST['mc_ad']) : '',`;
const AD_DESCRIPTION =
  "Merkt sich nach einem Klick auf eine unserer Anzeigen (Google, Meta) für höchstens 90 Tage die Klick-Kennung und die Kampagnen-Angaben im Speicher Ihres Browsers. " +
  "Fragen Sie später über ein Formular bei uns an, wird die Anfrage der Anzeige zugeordnet – so sehen wir, welche Werbung zu Anfragen und Aufträgen führt. " +
  "Es werden keine Namen oder Kontaktdaten gespeichert; die Daten bleiben bei uns (Server in der EU) und gehen nicht an Google oder Meta.";

function energySnippet(pageUrl: string): string {
  return `<div id="mc-energiekonzept"></div>
<script>
(function () {
  var box = document.getElementById("mc-energiekonzept");
  if (!box) return;
  var keys = ["gclid","gbraid","wbraid","fbclid","utm_source","utm_medium","utm_campaign","utm_term","utm_content"];
  var p = new URLSearchParams(location.search);
  var q = new URLSearchParams({ embed: "1", source: "energiekonzept", page: location.origin + location.pathname });
  keys.forEach(function (k) { if (p.get(k)) q.set(k, p.get(k)); });
  var f = document.createElement("iframe");
  f.src = "${pageUrl}?" + q.toString();
  f.title = "Energiekonzept";
  f.style.cssText = "width:100%;height:900px;border:0;display:block;";
  box.appendChild(f);
  window.addEventListener("message", function (e) {
    if (e.source !== f.contentWindow || !e.data) return;
    if (e.data.type === "pv-anfrage-height") f.style.height = (e.data.height + 20) + "px";
    if (e.data.type === "pv-anfrage-top") {
      var top = f.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.5) window.scrollTo({ top: window.scrollY + top - 80, behavior: "smooth" });
    }
    if (e.data.type === "pv-anfrage-scroll" && typeof e.data.offset === "number") {
      window.scrollTo({ top: window.scrollY + f.getBoundingClientRect().top + e.data.offset - 80, behavior: "smooth" });
    }
  });
})();
</script>`;
}

/** `list`: eingegangene Leads (Hauptmenü). `setup`: Formulare und Lead-Quellen einrichten (Einstellungen). */
export function LeadsPage({ mode = "list" }: { mode?: "list" | "setup" }) {
  const [q, setQ] = useState("");
  const [tests, setTests] = useState(false);
  const [data, setData] = useState<LeadList | null>(null);
  const [items, setItems] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // #/leads?anfrage=<ID> öffnet die Anfrage direkt (z. B. aus einer Benachrichtigungs-Mail)
  const [openLead, setOpenLead] = useState<string | null>(() => /[?&]anfrage=([\w-]+)/.exec(window.location.hash)?.[1] ?? null);
  const [openContact, setOpenContact] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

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

  /** Schnelles Löschen aus der Liste: nur die Anfrage; Kontakt mitlöschen nur, wenn es ihn nur bei uns gibt. */
  async function removeLead(l: LeadRow) {
    const parts = ["Anfrage löschen?"];
    if (l.in_photovate) parts.push("Der Kontakt steht in Photovate und bleibt erhalten.");
    if (!window.confirm(parts.join("\n\n"))) return;
    const withContact =
      !!l.contact_id &&
      !l.in_photovate &&
      window.confirm(
        `Den Kontakt ${l.email ?? ""} auch löschen?\n\nNur möglich, wenn es ihn nur bei uns gibt und er keine weiteren Anfragen hat. ` +
          (l.contact_status === "subscribed" || l.contact_status === "pending" ? "Achtung: Damit wird auch seine Newsletter-Einwilligung gelöscht. " : "") +
          "OK = Kontakt mitlöschen, Abbrechen = nur die Anfrage löschen.",
      );
    setBusyId(l.id);
    try {
      await leadApi.remove(l.id, withContact);
      await load(0);
    } catch (e) {
      const code = e instanceof ApiError ? e.message : "";
      setError(
        code === "contact_has_other_leads"
          ? "Der Kontakt hat weitere Anfragen und wurde deshalb nicht gelöscht – bitte nur die Anfrage löschen."
          : code === "contact_in_crm"
            ? "Der Kontakt steht in Photovate und wird hier nicht gelöscht."
            : e instanceof Error
              ? e.message
              : String(e),
      );
    } finally {
      setBusyId(null);
    }
  }

  const google = data?.summary.find((s) => s.source === "google_ads");
  const website = data?.summary.find((s) => s.source === "landingpage");
  const meta = data?.summary.find((s) => s.source === "meta_ads");

  async function copy(what: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* Kopieren nicht erlaubt – Adresse steht ja sichtbar da */
    }
  }

  return (
    <>
      <h1>{mode === "setup" ? "Formulare & Anfrage-Quellen" : "Anfragen"}</h1>
      {mode === "list" && (
        <p className="muted">
          Anfragen von der Website, aus Google- und Meta-Anzeigen. Einbau-Code und Anbindungen:{" "}
          <a href="#/einstellungen/formulare">Einstellungen → Formulare &amp; Lead-Quellen</a>.
        </p>
      )}
      {mode === "setup" && (
        <>
      <section className="card">
        <h2>Anfrageformular für die Website</h2>
        <p className="small">
          Fertiges Formular mit Spamschutz. Es übernimmt die Google- bzw. Meta-Klick-ID (gclid/fbclid) und UTM-Angaben aus der
          Adresse der Seite, damit wir Aufträge später der Kampagne zuordnen können. Führt die Anzeige auf eine andere Seite, hilft
          „Werbe-Klick merken“ (weiter unten, nur mit Einwilligung im Cookie-Banner). Optional können Interessenten den Newsletter
          mitbestellen (mit Bestätigungs-E-Mail).
        </p>
        {data && (
          <>
            <p className="small">
              Vorschau:{" "}
              <a href={`${data.webhooks.form}?source=vorschau`} target="_blank" rel="noopener noreferrer">
                {data.webhooks.form}
              </a>
            </p>
            <p className="small">
              Einbau-Code (an der Stelle der Website einfügen, an der das Formular erscheinen soll – z. B. in WordPress als
              Block „Individuelles HTML“):
            </p>
            <textarea className="snippet" readOnly value={embedSnippet(data.webhooks.form)} rows={8} onFocus={(e) => e.currentTarget.select()} />
            <div className="row wrap">
              <button type="button" className="secondary small-button" onClick={() => void copy("snippet", embedSnippet(data.webhooks.form))}>
                {copied === "snippet" ? "Kopiert" : "Einbau-Code kopieren"}
              </button>
            </div>
            <p className="hint">
              Eigene Formulare können stattdessen per Server an <code>{data.webhooks.landingpage}</code> senden (Header{" "}
              <code>x-lead-key</code> = Geheimnis <code>LANDINGPAGE_LEAD_KEY</code>). Benachrichtigung über neue Anfragen geht an die
              Adresse(n) in <code>LEAD_NOTIFY_EMAIL</code>.
            </p>
          </>
        )}
        <div className="stats">
          <div className="stat">
            <div className="stat-value">{website ? num.format(website.leads) : "0"}</div>
            <div className="stat-label">Anfragen insgesamt</div>
          </div>
          <div className="stat">
            <div className="stat-value">{website ? num.format(website.last_7d) : "0"}</div>
            <div className="stat-label">letzte 7 Tage</div>
          </div>
          <div className="stat">
            <div className="stat-value small">{fmtDate(website?.last_at ?? null)}</div>
            <div className="stat-label">zuletzt empfangen</div>
          </div>
        </div>
      </section>
      {data?.webhooks.energy && (
        <section className="card">
          <h2>Energiekonzept (Landingpage)</h2>
          <p className="small">
            Interaktiver Konfigurator: Interessenten beantworten Fragen zu Zuhause, Wünschen und Technik und erhalten ein
            persönliches Energiekonzept (auch per E-Mail). Mit dem Absenden entsteht eine Anfrage hier unter Leads; die Antworten
            und der interne Beratungstyp stehen im Kontaktfenster. Der Beratungstyp wird dem Kunden nie angezeigt.
          </p>
          <p className="small">
            Direkt aufrufen:{" "}
            <a href={`${data.webhooks.energy}?source=vorschau`} target="_blank" rel="noopener noreferrer">
              {data.webhooks.energy}
            </a>
          </p>
          <p className="small">Einbau-Code (WordPress: Block „Individuelles HTML“ auf einer eigenen Seite, am besten volle Breite):</p>
          <textarea className="snippet" readOnly value={energySnippet(data.webhooks.energy)} rows={8} onFocus={(e) => e.currentTarget.select()} />
          <div className="row wrap">
            <button type="button" className="secondary small-button" onClick={() => void copy("energy", energySnippet(data.webhooks.energy!))}>
              {copied === "energy" ? "Kopiert" : "Einbau-Code kopieren"}
            </button>
          </div>
        </section>
      )}
      {data?.webhooks.adScript && <AdClickCard url={data.webhooks.adScript} copy={copy} copied={copied} />}
      <section className="card">
        <h2>Google-Ads-Lead-Formulare</h2>
        <p className="small">
          Webhook-Adresse für das Lead-Formular in Google Ads (Feld „Webhook-URL“):
        </p>
        {data && (
          <div className="row wrap">
            <code className="address">{data.webhooks.google_ads}</code>
            <button type="button" className="secondary small-button" onClick={() => void copy("google", data.webhooks.google_ads)}>
              {copied === "google" ? "Kopiert" : "Kopieren"}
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
        <h2>Meta Lead Ads (Facebook/Instagram)</h2>
        <p className="small">Rückruf-URL für den Webhook in der Meta-App (Produkt „Webhooks“ → Objekt „Page“ → Feld „leadgen“):</p>
        {data && (
          <div className="row wrap">
            <code className="address">{data.webhooks.meta_ads}</code>
            <button type="button" className="secondary small-button" onClick={() => void copy("meta", data.webhooks.meta_ads)}>
              {copied === "meta" ? "Kopiert" : "Kopieren"}
            </button>
          </div>
        )}
        <p className="hint">
          Beim Worker <strong>pv-mail-public</strong> als Geheimnis eintragen: <code>META_APP_SECRET</code> (App-Geheimnis),{" "}
          <code>META_VERIFY_TOKEN</code> (selbst gewählter Prüftext, gleicher Wert wie „Verifizierungstoken“ bei Meta) und{" "}
          <code>META_PAGE_ACCESS_TOKEN</code> (dauerhaftes Zugriffstoken mit Berechtigung leads_retrieval). Ein Lead ist{" "}
          <strong>keine</strong> Newsletter-Einwilligung.
        </p>
        <div className="stats">
          <div className="stat">
            <div className="stat-value">{meta ? num.format(meta.leads) : "0"}</div>
            <div className="stat-label">Leads insgesamt</div>
          </div>
          <div className="stat">
            <div className="stat-value">{meta ? num.format(meta.last_7d) : "0"}</div>
            <div className="stat-label">letzte 7 Tage</div>
          </div>
          <div className="stat">
            <div className="stat-value">{meta ? num.format(meta.tests) : "0"}</div>
            <div className="stat-label">Test-Leads</div>
          </div>
          <div className="stat">
            <div className="stat-value small">{fmtDate(meta?.last_at ?? null)}</div>
            <div className="stat-label">zuletzt empfangen</div>
          </div>
        </div>
      </section>

        </>
      )}

      {mode === "list" && (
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
                  <th />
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
                      <td>
                        <button type="button" className="linklike" onClick={() => setOpenLead(l.id)} title="Anfrage öffnen">
                          {name || l.email || "Anfrage öffnen"}
                        </button>
                      </td>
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
                            <div>
                              <button type="button" className="linklike muted" onClick={() => setOpenContact(l.contact_id!)} title="Kontakt öffnen">
                                {l.in_photovate ? "in Photovate" : "nur bei uns"}
                              </button>
                            </div>
                          </>
                        ) : (
                          <span className="muted">{l.is_test === 1 ? "Test – kein Kontakt" : "–"}</span>
                        )}
                      </td>
                      <td className="nowrap">
                        <button type="button" className="secondary small-button" onClick={() => setOpenLead(l.id)}>
                          Öffnen
                        </button>{" "}
                        <button type="button" className="secondary danger small-button" disabled={busyId !== null} onClick={() => void removeLead(l)}>
                          {busyId === l.id ? "…" : "Löschen"}
                        </button>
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
      )}
      {openLead && (
        <LeadModal
          id={openLead}
          onClose={() => setOpenLead(null)}
          onChanged={() => void load(0)}
          onOpenContact={(cid) => {
            setOpenLead(null);
            setOpenContact(cid);
          }}
        />
      )}
      {openContact && <ContactModal id={openContact} onClose={() => setOpenContact(null)} />}
    </>
  );
}

/** Einstellungen → Formulare: Anleitung „Werbe-Klick merken“ (Borlabs-Dienst + WordPress-Schnipsel). */
function AdClickCard({ url, copy, copied }: { url: string; copy: (key: string, text: string) => Promise<void> | void; copied: string | null }) {
  const block = (key: string, label: string, text: string, rows = 2) => (
    <>
      <p className="small" style={{ marginBottom: 4 }}>
        <strong>{label}</strong>
      </p>
      <textarea className="snippet" readOnly value={text} rows={rows} onFocus={(e) => e.currentTarget.select()} />
      <div className="row wrap">
        <button type="button" className="secondary small-button" onClick={() => void copy(key, text)}>
          {copied === key ? "Kopiert" : "Kopieren"}
        </button>
      </div>
    </>
  );
  return (
    <section className="card">
      <h2>Werbe-Klick merken (Anfragen der Werbung zuordnen)</h2>
      <p className="small">
        Die Klick-Kennung einer Anzeige (gclid/fbclid) steht nur in der Adresse der ersten Seite nach dem Klick. Wer weiterklickt
        und erst auf der Kontaktseite anfragt, kommt ohne sie an – die Anfrage zählt dann nicht unter Werbung. Dieses Skript merkt
        sich die Kennung <strong>nur mit Einwilligung im Cookie-Banner</strong> für höchstens 90 Tage im Browser des Besuchers und
        gibt sie an das Anfrageformular, das Energiekonzept und die WordPress-Formulare (Contact Form 7) weiter. Bei Widerruf wird
        sie gelöscht. Gespeichert werden nur Klick-Kennung, Kampagnen-Angaben (UTM) und der Klick-Zeitpunkt.
      </p>
      <ol className="small">
        <li>
          In WordPress unter <strong>Borlabs Cookie → Dienste</strong> einen neuen Dienst anlegen (wie „Besuchserkennung“): Gruppe{" "}
          <strong>Marketing</strong>, Name „Werbe-Klick merken (Müller systems)“, ID <code>mc-werbung</code>, Anbieter: Müller
          systems GmbH, Speicherdauer: 90 Tage, Speicherort: Local Storage (<code>mc_ad</code>).
        </li>
        <li>Beschreibung, Opt-in-Code und Opt-out-Code von unten übernehmen, Dienst aktivieren, speichern.</li>
        <li>
          Im Plugin <strong>Code Snippets</strong> im Schnipsel für die Kontaktformulare in der Liste der gesendeten Felder eine Zeile
          ergänzen (siehe unten).
        </li>
        <li>Datenschutzerklärung um den Dienst ergänzen (Text wie bei der Beschreibung).</li>
      </ol>
      {block("ad-desc", "Beschreibung für Borlabs / Datenschutzerklärung", AD_DESCRIPTION, 4)}
      {block("ad-in", "Opt-in-Code", adOptIn(url))}
      {block("ad-out", "Opt-out-Code", AD_OPT_OUT)}
      {block("ad-php", "Zusätzliche Zeile im WordPress-Schnipsel (in das Array, das an das Cockpit geschickt wird)", AD_PHP_LINE)}
      <p className="hint">
        Ohne Einwilligung passiert nichts – dann zählt wie bisher nur die Adresse der Formularseite. Die Seitenadresse hat immer
        Vorrang (neuester Klick). Ob es wirkt, sehen Sie unter Werbung in der Spalte „Anfragen“.
      </p>
    </section>
  );
}
