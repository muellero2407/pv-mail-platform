import { useEffect, useState } from "react";
import { api, ApiError, type Me } from "./api";
import { ContactsPage, type ContactsTab } from "./ContactsPage";
import { LeadsPage } from "./LeadsPage";
import { NewsletterPage } from "./NewsletterPage";
import { SegmentsPage } from "./SegmentsPage";
import { SETTINGS_SECTIONS, SettingsPage, type SettingsSection } from "./SettingsPage";

type Page = "start" | "newsletter" | "zielgruppen" | "kontakte" | "leads" | "einstellungen";
const segmentIdFromHash = (): string | null => /^#\/zielgruppen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const newsletterIdFromHash = (): string | null => /^#\/newsletter\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;

// Alte Adressen (Lesezeichen) auf die neue Ordnung umlenken.
const LEGACY: Record<string, string> = {
  "#/marke": "#/einstellungen/marke",
  "#/photovate": "#/einstellungen/photovate",
  "#/import": "#/einstellungen/import",
  "#/sperrliste": "#/kontakte/sperrliste",
};
function normalizeHash() {
  const target = LEGACY[window.location.hash];
  if (target) window.history.replaceState(null, "", target);
}
const pageFromHash = (): Page => {
  normalizeHash();
  const h = window.location.hash;
  if (h.startsWith("#/newsletter")) return "newsletter";
  if (h.startsWith("#/zielgruppen")) return "zielgruppen";
  if (h.startsWith("#/kontakte")) return "kontakte";
  if (h.startsWith("#/leads")) return "leads";
  if (h.startsWith("#/einstellungen")) return "einstellungen";
  return "start";
};
const settingsSectionFromHash = (): SettingsSection => {
  const id = /^#\/einstellungen\/([\w-]+)/.exec(window.location.hash)?.[1];
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.id ?? "marke";
};
const contactsTabFromHash = (): ContactsTab => (window.location.hash === "#/kontakte/sperrliste" ? "sperrliste" : "alle");

export function App() {
  const [me, setMe] = useState<Me["user"] | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(pageFromHash);
  const [newsletterId, setNewsletterId] = useState<string | null>(newsletterIdFromHash);
  const [segmentId, setSegmentId] = useState<string | null>(segmentIdFromHash);
  const [section, setSection] = useState<SettingsSection>(settingsSectionFromHash);
  const [contactsTab, setContactsTab] = useState<ContactsTab>(contactsTabFromHash);

  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash());
      setNewsletterId(newsletterIdFromHash());
      setSegmentId(segmentIdFromHash());
      setSection(settingsSectionFromHash());
      setContactsTab(contactsTabFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((r) => setMe(r.user))
      .catch((e: unknown) => setAuthError(e instanceof ApiError && e.status === 401 ? "Nicht angemeldet." : String(e)));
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
          <a href="#/" className={page === "start" ? "active" : ""}>Übersicht</a>
          <a href="#/newsletter" className={page === "newsletter" ? "active" : ""}>Newsletter</a>
          <a href="#/zielgruppen" className={page === "zielgruppen" ? "active" : ""}>Zielgruppen</a>
          <a href="#/kontakte" className={page === "kontakte" ? "active" : ""}>Kontakte</a>
          <a href="#/leads" className={page === "leads" ? "active" : ""}>Leads</a>
        </nav>
        <span className="spacer" />
        <a href="#/einstellungen" className={`nav-settings ${page === "einstellungen" ? "active" : ""}`} title="Einstellungen">
          ⚙ Einstellungen
        </a>
        <span className="muted">{me.email}</span>
        <a href="/cdn-cgi/access/logout">Abmelden</a>
      </header>
      <main className={`page ${page === "newsletter" && newsletterId ? "page-wide" : ""} ${page === "einstellungen" ? "page-settings" : ""}`}>
        {page === "einstellungen" ? (
          <SettingsPage section={section} email={me.email} />
        ) : page === "zielgruppen" ? (
          <SegmentsPage id={segmentId} />
        ) : page === "kontakte" ? (
          <ContactsPage tab={contactsTab} />
        ) : page === "leads" ? (
          <LeadsPage />
        ) : page === "newsletter" ? (
          <NewsletterPage id={newsletterId} />
        ) : (
          <Overview />
        )}
      </main>
    </>
  );
}

/** Übersicht (Schritt 1: Einstieg mit den wichtigsten Wegen; Kennzahlen folgen in Schritt 2). */
function Overview() {
  return (
    <>
      <h1>Übersicht</h1>
      <div className="grid">
        <a className="card tile" href="#/newsletter">
          <h2>✉ Newsletter</h2>
          <p className="muted">Entwürfe bearbeiten, testen, planen und versenden.</p>
        </a>
        <a className="card tile" href="#/zielgruppen">
          <h2>◎ Zielgruppen</h2>
          <p className="muted">Wer bekommt was – z. B. nach PLZ, Projektart oder Photovate-Tag.</p>
        </a>
        <a className="card tile" href="#/kontakte">
          <h2>👤 Kontakte</h2>
          <p className="muted">Alle Kontakte mit Newsletter-Status, dazu die Sperrliste.</p>
        </a>
        <a className="card tile" href="#/leads">
          <h2>📥 Leads</h2>
          <p className="muted">Anfragen von der Website und aus Anzeigen.</p>
        </a>
      </div>
      <p className="hint" style={{ marginTop: 16 }}>
        Einrichtung (Markenvorlagen, Mediathek, Formulare, Photovate, Importe, System) unter <a href="#/einstellungen">⚙ Einstellungen</a>.
      </p>
    </>
  );
}
