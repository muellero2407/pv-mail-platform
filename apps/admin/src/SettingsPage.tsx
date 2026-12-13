import { useEffect, useState, type FormEvent } from "react";
import { api, type TestMailResult } from "./api";
import { AttributionSettings } from "./AttributionSettings";
import { BrandPage } from "./BrandPage";
import { ImportPage } from "./ImportPage";
import { InterestsSettings } from "./InterestsSettings";
import { TagsSettings } from "./TagsSettings";
import { LeadsPage } from "./LeadsPage";
import { MediaLibrary } from "./newsletter/Editor";
import { PhotovatePage } from "./PhotovatePage";

export type SettingsSection = "marke" | "mediathek" | "interessen" | "merkmale" | "auswertung" | "formulare" | "photovate" | "import" | "system";

export const SETTINGS_SECTIONS: { id: SettingsSection; label: string; hint: string }[] = [
  { id: "marke", label: "Markenvorlagen", hint: "Farben, Schriften, Logo, Fußzeile" },
  { id: "mediathek", label: "Mediathek", hint: "Bilder ansehen, hochladen, löschen" },
  { id: "interessen", label: "Interessen", hint: "Auswahl für Klick-Interessen" },
  { id: "merkmale", label: "Merkmale", hint: "Feste Liste für Automationen" },
  { id: "auswertung", label: "Auswertung", hint: "Was als Auftrag zählt, Zeitfenster" },
  { id: "formulare", label: "Formulare & Lead-Quellen", hint: "Website, Google Ads, Meta" },
  { id: "photovate", label: "Photovate", hint: "Abgleich, Listen, Rückübertragung" },
  { id: "import", label: "Importe", hint: "HubSpot-Kontakte" },
  { id: "system", label: "System", hint: "Status, Testmail" },
];

export function SettingsPage({ section, email }: { section: SettingsSection; email: string }) {
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Einstellungen">
        <div className="settings-title">Einstellungen</div>
        {SETTINGS_SECTIONS.map((s) => (
          <a key={s.id} href={`#/einstellungen/${s.id}`} className={s.id === section ? "active" : ""}>
            <span>{s.label}</span>
            <small>{s.hint}</small>
          </a>
        ))}
      </nav>
      <div className="settings-body">
        {section === "marke" ? (
          <BrandPage />
        ) : section === "mediathek" ? (
          <>
            <h1>Mediathek</h1>
            <p className="muted">Alle hochgeladenen Bilder. Klick auf ein Bild öffnet es groß; ✕ löscht es (Bilder in versendeten Newslettern bleiben geschützt).</p>
            <MediaLibrary inline />
          </>
        ) : section === "interessen" ? (
          <InterestsSettings />
        ) : section === "merkmale" ? (
          <TagsSettings />
        ) : section === "auswertung" ? (
          <AttributionSettings />
        ) : section === "formulare" ? (
          <LeadsPage mode="setup" />
        ) : section === "photovate" ? (
          <PhotovatePage />
        ) : section === "import" ? (
          <ImportPage />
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
