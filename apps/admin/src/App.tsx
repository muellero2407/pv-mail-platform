import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Me, type TestMailResult } from "./api";
import { BrandPage } from "./BrandPage";
import { SegmentsPage } from "./SegmentsPage";
import { ImportPage } from "./ImportPage";
import { LeadsPage } from "./LeadsPage";
import { NewsletterPage } from "./NewsletterPage";
import { PhotovatePage } from "./PhotovatePage";
import { SuppressionsPage } from "./SuppressionsPage";

type Page = "start" | "sperrliste" | "photovate" | "import" | "leads" | "newsletter" | "marke" | "zielgruppen";
const segmentIdFromHash = (): string | null => /^#\/zielgruppen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const newsletterIdFromHash = (): string | null => /^#\/newsletter\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const pageFromHash = (): Page => {
  if (window.location.hash.startsWith("#/newsletter")) return "newsletter";
  if (window.location.hash.startsWith("#/zielgruppen")) return "zielgruppen";
  switch (window.location.hash) {
    case "#/sperrliste":
      return "sperrliste";
    case "#/photovate":
      return "photovate";
    case "#/import":
      return "import";
    case "#/leads":
      return "leads";
    case "#/marke":
      return "marke";
    default:
      return "start";
  }
};

export function App() {
  const [me, setMe] = useState<Me["user"] | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [health, setHealth] = useState<string>("…");
  const [page, setPage] = useState<Page>(pageFromHash);
  const [newsletterId, setNewsletterId] = useState<string | null>(newsletterIdFromHash);
  const [segmentId, setSegmentId] = useState<string | null>(segmentIdFromHash);

  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash());
      setNewsletterId(newsletterIdFromHash());
      setSegmentId(segmentIdFromHash());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((r) => setMe(r.user))
      .catch((e: unknown) => setAuthError(e instanceof ApiError && e.status === 401 ? "Nicht angemeldet." : String(e)));
    api
      .health()
      .then((h) => setHealth(h.status === "ok" ? "OK" : "Eingeschränkt"))
      .catch(() => setHealth("Nicht erreichbar"));
  }, []);

  if (authError) {
    return (
      <main className="page">
        <div className="card">
          <h1>Anmeldung erforderlich</h1>
          <p>{authError} Bitte über Cloudflare Access anmelden.</p>
          <a className="button" href="/">Neu laden</a>
        </div>
      </main>
    );
  }
  if (!me) return <main className="page"><p>Lade …</p></main>;

  return (
    <>
      <header className="topbar">
        <strong>Mail-Plattform</strong>
        <nav className="nav">
          <a href="#/" className={page === "start" ? "active" : ""}>Start</a>
          <a href="#/newsletter" className={page === "newsletter" || page === "marke" ? "active" : ""}>Newsletter</a>
          <a href="#/zielgruppen" className={page === "zielgruppen" ? "active" : ""}>Zielgruppen</a>
          <a href="#/leads" className={page === "leads" ? "active" : ""}>Leads</a>
          <a href="#/photovate" className={page === "photovate" ? "active" : ""}>Photovate</a>
          <a href="#/import" className={page === "import" ? "active" : ""}>HubSpot-Import</a>
          <a href="#/sperrliste" className={page === "sperrliste" ? "active" : ""}>Sperrliste</a>
        </nav>
        <span className="spacer" />
        <span className="muted">{me.email}</span>
        <a href="/cdn-cgi/access/logout">Abmelden</a>
      </header>
      <main className={`page ${page === "newsletter" && newsletterId ? "page-wide" : ""} ${page === "marke" ? "page-brand" : ""}`}>
        {page === "marke" ? (
          <BrandPage />
        ) : page === "zielgruppen" ? (
          <SegmentsPage id={segmentId} />
        ) : page === "sperrliste" ? (
          <SuppressionsPage />
        ) : page === "photovate" ? (
          <PhotovatePage />
        ) : page === "import" ? (
          <ImportPage />
        ) : page === "leads" ? (
          <LeadsPage />
        ) : page === "newsletter" ? (
          <NewsletterPage id={newsletterId} />
        ) : (
          <>
            <h1>Start</h1>
            <div className="grid">
              <section className="card">
                <h2>Systemstatus</h2>
                <p>API &amp; Datenbank: <strong>{health}</strong></p>
              </section>
              <TestMailCard defaultTo={me.email} />
            </div>
          </>
        )}
      </main>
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
