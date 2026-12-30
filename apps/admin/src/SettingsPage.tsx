import { useEffect, useState, type FormEvent } from "react";
import type { Permission } from "@pv/shared";
import { api, request, type Account, type TestMailResult } from "./api";
import { UsersSettings } from "./UsersSettings";
import { AttributionSettings } from "./AttributionSettings";
import { AdsSettings } from "./AdsSettings";
import { AiSettingsPage } from "./AiSettingsPage";
import { BrandPage } from "./BrandPage";
import { ImportPage } from "./ImportPage";
import { InterestsSettings } from "./InterestsSettings";
import { TopicsSettings } from "./TopicsSettings";
import { SurveySettings } from "./SurveySettings";
import { TestimonialsSettings } from "./TestimonialsSettings";
import { TagsSettings } from "./TagsSettings";
import { CustomFieldsSettings } from "./CustomFieldsSettings";
import { ScoringSettings } from "./ScoringSettings";
import { WebVisitsSettings } from "./WebVisitsSettings";
import { ExistingCustomersSettings } from "./ExistingCustomersSettings";
import { LeadsPage } from "./LeadsPage";
import { AutoBackupCard } from "./AutoBackupCard";
import { MediaLibrary } from "./newsletter/Editor";
import { PhotovatePage } from "./PhotovatePage";
import { PlaceholdersSettings } from "./PlaceholdersSettings";
import { WhatsAppSettings } from "./WhatsAppPage";
import { SetupSettings } from "./SetupSettings";
import { MyNotifications } from "./MyNotifications";

export type SettingsSection = "einrichtung" | "benachrichtigungen" | "marke" | "ki" | "mediathek" | "kundenstimmen" | "platzhalter" | "themen" | "zufriedenheit" | "interessen" | "merkmale" | "felder" | "scoring" | "bestandskunden" | "besuche" | "auswertung" | "formulare" | "whatsapp" | "werbekonten" | "photovate" | "import" | "benutzer" | "system";

export type SettingsGroup = "Start" | "Gestaltung" | "Kontakte & Empfang" | "Vertrieb & Auswertung" | "Verbindungen" | "Verwaltung";

/** Einzelne Bereiche (Adresse #/einstellungen/<id>, bleibt für Lesezeichen und Links gleich). */
export const SETTINGS_SECTIONS: { id: SettingsSection; label: string; hint: string; group: SettingsGroup; keywords?: string; perm?: Permission }[] = [
  { group: "Start", id: "einrichtung", label: "Einrichtung", hint: "Was noch einzurichten ist", keywords: "ampel anleitung token schlüssel" },
  { group: "Start", perm: "view", id: "benachrichtigungen", label: "Meine Benachrichtigungen", hint: "Mails, Urlaub, Ruhezeit, WhatsApp", keywords: "mail e-mail whatsapp zugewiesen nachricht persönlich urlaub abwesend vertretung ruhezeit tageszusammenfassung unterschrift schnellantwort startseite anfrage heiß störung" },
  { group: "Gestaltung", perm: "design:view", id: "marke", label: "Markenvorlagen", hint: "Farben, Schriften, Logo, Fußzeile", keywords: "logo farbe schrift anschrift fußzeile footer design" },
  { group: "Gestaltung", perm: "design:view", id: "mediathek", label: "Mediathek", hint: "Bilder ansehen, hochladen, löschen", keywords: "bild foto upload" },
  { group: "Gestaltung", perm: "design:view", id: "kundenstimmen", label: "Kundenstimmen", hint: "Google-Rezensionen für Newsletter", keywords: "bewertung rezension zitat" },
  { group: "Gestaltung", perm: "design:view", id: "ki", label: "KI-Texte", hint: "Modell und Schreibstil für Blog und Newsletter", keywords: "gemini chatgpt openai modell stil ton anrede" },
  { group: "Gestaltung", perm: "design:view", id: "platzhalter", label: "Platzhalter", hint: "Persönliche Angaben in E-Mails", keywords: "vorname anrede personalisierung hilfe" },
  { group: "Kontakte & Empfang", id: "felder", label: "Eigene Felder", hint: "Eigene Kontaktfelder, Stufen, CSV-Import" },
  { group: "Kontakte & Empfang", perm: "design:view", id: "merkmale", label: "Merkmale", hint: "Feste Liste für Automationen", keywords: "tag" },
  { group: "Kontakte & Empfang", perm: "design:view", id: "interessen", label: "Interessen", hint: "Auswahl für Klick-Interessen", keywords: "klick wärmepumpe speicher" },
  { group: "Kontakte & Empfang", perm: "design:view", id: "themen", label: "Newsletter-Themen", hint: "Themenwahl statt Abmeldung", keywords: "abmeldung häufigkeit pause" },
  { group: "Kontakte & Empfang", id: "bestandskunden", label: "Bestandskunden", hint: "Werbung an Kunden (§ 7 Abs. 3 UWG)", keywords: "uwg kunden einwilligung" },
  { group: "Kontakte & Empfang", perm: "design:view", id: "zufriedenheit", label: "Zufriedenheit (NPS)", hint: "Umfrage, Auswertung, Google-Bewertung", keywords: "nps umfrage bewertung" },
  { group: "Vertrieb & Auswertung", id: "auswertung", label: "Was zählt als Auftrag?", hint: "Wichtig für Angebote, Kunden, Werbung", keywords: "auftrag status attribution auswertung won zeitfenster" },
  { group: "Vertrieb & Auswertung", id: "formulare", label: "Formulare & Anfrage-Quellen", hint: "Website, Google Ads, Meta", keywords: "einbau code borlabs werbe-klick turnstile lead" },
  { group: "Vertrieb & Auswertung", id: "scoring", label: "Lead-Scoring", hint: "Punkte je Aktion, heiß/warm", keywords: "punkte heiß warm" },
  { group: "Vertrieb & Auswertung", id: "besuche", label: "Website-Besuche", hint: "Bekannte Kontakte auf der Website", keywords: "borlabs tracking" },
  { group: "Verbindungen", id: "photovate", label: "Photovate", hint: "Abgleich, Listen, Rückübertragung", keywords: "crm abgleich sync" },
  { group: "Verbindungen", id: "werbekonten", label: "Werbekonten", hint: "Google Ads, Meta, Conversions", keywords: "google meta facebook conversions" },
  { group: "Verbindungen", id: "whatsapp", label: "WhatsApp", hint: "Verbindung, Eisbrecher, Vorlagen", keywords: "meta chat einwilligung eisbrecher vorlage" },
  { group: "Verwaltung", perm: "users", id: "benutzer", label: "Benutzer & Rollen", hint: "Wer darf was im Cockpit", keywords: "rolle rollen rechte zugang berechtigung sichtbar" },
  { group: "Verwaltung", id: "system", label: "Status & Sicherung", hint: "Status, Testmail, Datensicherung", keywords: "sicherung backup testmail" },
  { group: "Verwaltung", id: "import", label: "Importe", hint: "HubSpot-Kontakte", keywords: "hubspot csv import" },
];

/** Seiten der linken Leiste: Zusammengehöriges liegt als Reiter auf einer Seite. Platzhalter = Hilfe (? oben), nicht in der Leiste. */
export const SETTINGS_PAGES: { label: string; hint: string; group: SettingsGroup; sections: SettingsSection[] }[] = [
  { group: "Start", label: "Einrichtung", hint: "Was noch einzurichten ist", sections: ["einrichtung"] },
  { group: "Start", label: "Meine Benachrichtigungen", hint: "Mails, Urlaub, Ruhezeit", sections: ["benachrichtigungen"] },
  { group: "Gestaltung", label: "Marke, Bilder & Kundenstimmen", hint: "Markenvorlagen · Mediathek · Kundenstimmen", sections: ["marke", "mediathek", "kundenstimmen"] },
  { group: "Gestaltung", label: "KI-Texte", hint: "Modell und Schreibstil", sections: ["ki"] },
  { group: "Kontakte & Empfang", label: "Felder, Merkmale & Interessen", hint: "Eigene Felder · Merkmale · Interessen", sections: ["felder", "merkmale", "interessen"] },
  { group: "Kontakte & Empfang", label: "Newsletter-Empfang", hint: "Themen · Bestandskunden (§ 7 UWG)", sections: ["themen", "bestandskunden"] },
  { group: "Kontakte & Empfang", label: "Zufriedenheit (NPS)", hint: "Umfrage, Google-Bewertung", sections: ["zufriedenheit"] },
  { group: "Vertrieb & Auswertung", label: "Was zählt als Auftrag?", hint: "Wichtig für Angebote, Kunden, Werbung", sections: ["auswertung"] },
  { group: "Vertrieb & Auswertung", label: "Formulare & Anfrage-Quellen", hint: "Website, Google Ads, Meta", sections: ["formulare"] },
  { group: "Vertrieb & Auswertung", label: "Lead-Scoring & Website-Besuche", hint: "Punkte, heiß/warm, Besuche", sections: ["scoring", "besuche"] },
  { group: "Verbindungen", label: "Photovate", hint: "Abgleich, Rückübertragung", sections: ["photovate"] },
  { group: "Verbindungen", label: "Werbekonten", hint: "Google Ads, Meta, Conversions", sections: ["werbekonten"] },
  { group: "Verbindungen", label: "WhatsApp", hint: "Verbindung, Eisbrecher, Vorlagen", sections: ["whatsapp"] },
  { group: "Verwaltung", label: "Benutzer & Rollen", hint: "Wer darf was", sections: ["benutzer"] },
  { group: "Verwaltung", label: "System & Datensicherung", hint: "Status, Sicherung, Importe", sections: ["system", "import"] },
];

/** Einstellungsbereiche, die jemand mit diesen Rechten bearbeiten darf (ohne Angabe: Systemeinstellungen). */
export const visibleSettings = (account: Account) => SETTINGS_SECTIONS.filter((s) => account.permissions.includes(s.perm ?? "settings:view"));

export function SettingsPage({ section, account }: { section: SettingsSection; account: Account }) {
  const sections = visibleSettings(account);
  const visible = new Set(sections.map((s) => s.id));
  const byId = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
  const email = account.email;
  const allowed = visible.has(section);
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  // Seiten mit mindestens einem sichtbaren Reiter; die Suche findet auch Begriffe einzelner Reiter.
  const pages = SETTINGS_PAGES.map((p) => ({ ...p, tabs: p.sections.filter((id) => visible.has(id)) })).filter((p) => p.tabs.length > 0);
  const text = (p: (typeof pages)[number]) =>
    [p.label, p.hint, p.group, ...p.tabs.map((id) => `${byId.get(id)?.label ?? ""} ${byId.get(id)?.hint ?? ""} ${byId.get(id)?.keywords ?? ""}`)].join(" ").toLowerCase();
  const matching = q ? pages.filter((p) => text(p).includes(q)) : pages;
  const groups: [SettingsGroup, typeof pages][] = [];
  for (const p of matching) {
    const last = groups[groups.length - 1];
    if (last && last[0] === p.group) last[1].push(p);
    else groups.push([p.group, [p]]);
  }
  const current = pages.find((p) => p.tabs.includes(section));
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Einstellungen">
        <div className="settings-title">Einstellungen</div>
        <input
          className="settings-search"
          type="search"
          placeholder="Einstellung suchen …"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Einstellung suchen"
        />
        {groups.map(([group, items]) => (
          <div key={group} className="settings-group">
            {group !== "Start" && <div className="settings-group-title">{group}</div>}
            {items.map((p) => (
              <a key={p.label} href={`#/einstellungen/${p.tabs[0]}`} className={p === current ? "active" : ""}>
                <span>{p.label}</span>
                <small>{p.hint}</small>
              </a>
            ))}
          </div>
        ))}
        {!groups.length && <p className="hint" style={{ padding: "4px 10px" }}>Nichts gefunden.</p>}
      </nav>
      <div className="settings-body">
        {current && current.tabs.length > 1 && (
          <nav className="settings-tabs" aria-label={current.label}>
            {current.tabs.map((id) => (
              <a key={id} href={`#/einstellungen/${id}`} className={id === section ? "active" : ""}>
                {byId.get(id)?.label}
              </a>
            ))}
          </nav>
        )}
        {!allowed ? (
          <section className="card">
            <h1>Keine Berechtigung</h1>
            <p>
              Diesen Einstellungsbereich darf Ihre Rolle nicht bearbeiten.{" "}
              {sections.length ? "Links sehen Sie die Bereiche, die Sie bearbeiten dürfen." : "Bitte wenden Sie sich an einen Administrator."}
            </p>
          </section>
        ) : section === "einrichtung" ? (
          <SetupSettings />
        ) : section === "benachrichtigungen" ? (
          <MyNotifications />
        ) : section === "marke" ? (
          <BrandPage />
        ) : section === "ki" ? (
          <AiSettingsPage />
        ) : section === "mediathek" ? (
          <>
            <h1>Mediathek</h1>
            <p className="muted">Alle hochgeladenen Bilder. Klick auf ein Bild öffnet es groß; ✕ löscht es (Bilder in versendeten Newslettern bleiben geschützt).</p>
            <MediaLibrary inline />
          </>
        ) : section === "kundenstimmen" ? (
          <TestimonialsSettings />
        ) : section === "platzhalter" ? (
          <PlaceholdersSettings />
        ) : section === "themen" ? (
          <TopicsSettings />
        ) : section === "whatsapp" ? (
          <WhatsAppSettings />
        ) : section === "zufriedenheit" ? (
          <SurveySettings />
        ) : section === "interessen" ? (
          <InterestsSettings />
        ) : section === "merkmale" ? (
          <TagsSettings />
        ) : section === "felder" ? (
          <CustomFieldsSettings />
        ) : section === "scoring" ? (
          <ScoringSettings />
        ) : section === "bestandskunden" ? (
          <ExistingCustomersSettings />
        ) : section === "besuche" ? (
          <WebVisitsSettings />
        ) : section === "auswertung" ? (
          <AttributionSettings />
        ) : section === "formulare" ? (
          <LeadsPage mode="setup" />
        ) : section === "werbekonten" ? (
          <AdsSettings />
        ) : section === "photovate" ? (
          <PhotovatePage />
        ) : section === "import" ? (
          <ImportPage />
        ) : section === "benutzer" ? (
          <UsersSettings />
        ) : (
          <SystemSection email={email} />
        )}
      </div>
    </div>
  );
}

function SystemSection({ email }: { email: string }) {
  const [health, setHealth] = useState("…");
  useEffect(() => {
    api
      .health()
      .then((h) => setHealth(h.status === "ok" ? "OK" : "Eingeschränkt"))
      .catch(() => setHealth("Nicht erreichbar"));
  }, []);
  return (
    <>
      <h1>System</h1>
      <div className="grid">
        <section className="card">
          <h2>Systemstatus</h2>
          <p>
            API &amp; Datenbank: <strong>{health}</strong>
          </p>
        </section>
        <TestMailCard defaultTo={email} />
        <AutoBackupCard />
        <BackupCard />
      </div>
    </>
  );
}

function TestMailCard({ defaultTo }: { defaultTo: string }) {
  const [to, setTo] = useState(defaultTo);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestMailResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.sendTestMail(to));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Testmail</h2>
      <form onSubmit={submit} className="row">
        <input type="email" required value={to} onChange={(e) => setTo(e.target.value)} aria-label="Empfänger" />
        <button type="submit" disabled={busy}>{busy ? "Sende …" : "Testmail senden"}</button>
      </form>
      <p className="hint">
        Für den Bounce-Test: <code>bounce@simulator.amazonses.com</code>, für Beschwerden:{" "}
        <code>complaint@simulator.amazonses.com</code>
      </p>
      {result && <ResultBox result={result} />}
      {error && <p className="msg error">Fehler: {error}</p>}
    </section>
  );
}

function ResultBox({ result }: { result: TestMailResult }) {
  switch (result.status) {
    case "sent":
      return <p className="msg ok">Versendet. SES-Message-ID: <code>{result.providerMessageId}</code></p>;
    case "suppressed":
      return <p className="msg warn">Nicht versendet: Adresse steht auf der Sperrliste ({result.reason}).</p>;
    case "not_subscribed":
      return <p className="msg warn">Nicht versendet: Kontakt nicht angemeldet ({result.contactStatus}).</p>;
    case "failed":
      return <p className="msg error">Versand fehlgeschlagen: {result.error}</p>;
  }
}

interface BackupTable {
  name: string;
  rows: number;
}

/** Lädt alle Tabellen seitenweise und speichert sie als eine JSON-Datei. */
function BackupCard() {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; table: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [lastSaved, setLastSaved] = useState<string | null>(() => localStorage.getItem("pv.backupAt"));

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const overview = await request<{ tables: BackupTable[]; createdAt: string }>("/api/admin/backup?start=1");
      const total = overview.tables.reduce((n, t) => n + t.rows, 0);
      const out: Record<string, { rows: unknown[] }> = {};
      let done = 0;
      for (const t of overview.tables) {
        const rows: unknown[] = [];
        let after: number | null = 0;
        while (after !== null) {
          setProgress({ done, total, table: t.name });
          const page: { rows: unknown[]; next: number | null } = await request(`/api/admin/backup/${encodeURIComponent(t.name)}?after=${after}`);
          rows.push(...page.rows);
          done += page.rows.length;
          after = page.next;
        }
        out[t.name] = { rows };
      }
      const file = { format: "mc-marketing-cockpit-backup", version: 1, createdAt: overview.createdAt, tables: out };
      const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = overview.createdAt.slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
      a.href = url;
      a.download = `mc-sicherung-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const at = new Date().toISOString();
      localStorage.setItem("pv.backupAt", at);
      setLastSaved(at);
      setMsg({ kind: "ok", text: `Sicherung erstellt: ${overview.tables.length} Tabellen, ${done.toLocaleString("de-DE")} Zeilen, ${(blob.size / 1_048_576).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB.` });
    } catch (e) {
      setMsg({ kind: "error", text: `Sicherung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <section className="card">
      <h2>Datensicherung von Hand</h2>
      <p>
        Lädt den kompletten Datenbestand als eine Datei herunter: Kontakte, Einwilligungen, Sperrliste, Anfragen, Newsletter mit Inhalt,
        Zielgruppen, Automationen, Statistik und Einstellungen. Keine Zugangsschlüssel (die liegen nicht in der Datenbank).
      </p>
      <p className="msg warn">
        Die Datei enthält Personendaten. Bitte nur an einem sicheren Ort ablegen (z. B. verschlüsselter Ordner), nicht per E-Mail verschicken
        und alte Sicherungen löschen, wenn sie nicht mehr gebraucht werden.
      </p>
      <button type="button" onClick={() => void run()} disabled={busy}>
        {busy ? "Sichere …" : "Datensicherung herunterladen"}
      </button>
      {progress && (
        <p className="hint">
          {progress.total ? Math.round((progress.done / progress.total) * 100) : 0} % – Tabelle {progress.table}
        </p>
      )}
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <p className="hint">
        {lastSaved ? `Letzte Sicherung in diesem Browser: ${new Date(lastSaved).toLocaleString("de-DE")}. ` : ""}
        Bilder der Mediathek sind nicht in der Datei (sie liegen bei Cloudflare R2; die Datei enthält ihre Liste). Zusätzlich lässt sich die
        Datenbank bei Cloudflare auf jeden Zeitpunkt der letzten 30 Tage zurücksetzen (Time Travel).
      </p>
    </section>
  );
}
