import { lazy, Suspense, useEffect, useState } from "react";
import { api, ApiError, overviewApi, type Me } from "./api";
import { AutomationsPage } from "./AutomationsPage";
import { ContactsPage, type ContactsTab } from "./ContactsPage";
import { LeadsPage } from "./LeadsPage";
import { AdsPage } from "./AdsPage";
// Karte mit MapLibre (~1 MB) nur laden, wenn sie geöffnet wird.
const MapPage = lazy(() => import("./map/MapPage").then((m) => ({ default: m.MapPage })));
import { NewsletterPage } from "./NewsletterPage";
import { OverviewPage } from "./OverviewPage";
import { SegmentsPage } from "./SegmentsPage";
import { SETTINGS_SECTIONS, SettingsPage, type SettingsSection } from "./SettingsPage";
import { loadCustomPlaceholders } from "./newsletter/customPlaceholders";

type Page = "start" | "newsletter" | "automationen" | "zielgruppen" | "kontakte" | "leads" | "werbung" | "karte" | "einstellungen";
const segmentIdFromHash = (): string | null => /^#\/zielgruppen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const automationIdFromHash = (): string | null => /^#\/automationen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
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
  if (h.startsWith("#/automationen")) return "automationen";
  if (h.startsWith("#/zielgruppen")) return "zielgruppen";
  if (h.startsWith("#/kontakte")) return "kontakte";
  if (h.startsWith("#/leads")) return "leads";
  if (h.startsWith("#/werbung")) return "werbung";
  if (h.startsWith("#/karte")) return "karte";
  if (h.startsWith("#/einstellungen")) return "einstellungen";
  return "start";
};
const settingsSectionFromHash = (): SettingsSection => {
  const id = /^#\/einstellungen\/([\w-]+)/.exec(window.location.hash)?.[1];
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.id ?? "marke";
};
// Markierung „neue Leads“: Zeitpunkt des letzten Besuchs der Leads-Seite (nur in diesem Browser).
const LEADS_SEEN_KEY = "pv.leadsSeenAt";
function leadsSeenAt(): string {
  let v = localStorage.getItem(LEADS_SEEN_KEY);
  if (!v) {
    v = new Date().toISOString();
    localStorage.setItem(LEADS_SEEN_KEY, v);
  }
  return v;
}

const contactsTabFromHash = (): ContactsTab => (window.location.hash === "#/kontakte/sperrliste" ? "sperrliste" : "alle");

export function App() {
  const [me, setMe] = useState<Me["user"] | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(pageFromHash);
  const [newsletterId, setNewsletterId] = useState<string | null>(newsletterIdFromHash);
  const [segmentId, setSegmentId] = useState<string | null>(segmentIdFromHash);
  const [automationId, setAutomationId] = useState<string | null>(automationIdFromHash);
  const [section, setSection] = useState<SettingsSection>(settingsSectionFromHash);
  const [contactsTab, setContactsTab] = useState<ContactsTab>(contactsTabFromHash);
  const [newLeads, setNewLeads] = useState(0);

  // Platzhalter aus eigenen Feldern für Editor und Vorschau.
  useEffect(() => {
    if (me) void loadCustomPlaceholders();
  }, [me]);

  // Neue Leads seit dem letzten Besuch der Leads-Seite; beim Öffnen der Seite gilt alles als gesehen.
  useEffect(() => {
    if (!me) return;
    if (page === "leads") {
      localStorage.setItem(LEADS_SEEN_KEY, new Date().toISOString());
      setNewLeads(0);
      return;
    }
    overviewApi
      .get(leadsSeenAt())
      .then((o) => setNewLeads(o.newLeads ?? 0))
      .catch(() => undefined);
  }, [page, me]);

  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash());
      setNewsletterId(newsletterIdFromHash());
      setSegmentId(segmentIdFromHash());
      setAutomationId(automationIdFromHash());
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
        <a href="#/" className="app-name" title="Marketing Cockpit · Müller systems">
          <span className="app-mark">MC</span>
          <span>Marketing Cockpit</span>
        </a>
        <nav className="nav">
          <a href="#/" className={page === "start" ? "active" : ""}>Übersicht</a>
          <a href="#/newsletter" className={page === "newsletter" ? "active" : ""}>Newsletter</a>
          <a href="#/automationen" className={page === "automationen" ? "active" : ""}>Automationen</a>
          <a href="#/zielgruppen" className={page === "zielgruppen" ? "active" : ""}>Zielgruppen</a>
          <a href="#/kontakte" className={page === "kontakte" ? "active" : ""}>Kontakte</a>
          <a href="#/leads" className={page === "leads" ? "active" : ""}>
            Leads
            {newLeads > 0 && (
              <span className="nav-badge" title={`${newLeads} neue Anfrage(n) seit deinem letzten Besuch`}>
                {newLeads > 99 ? "99+" : newLeads}
              </span>
            )}
          </a>
          <a href="#/werbung" className={page === "werbung" ? "active" : ""}>Werbung</a>
          <a href="#/karte" className={page === "karte" ? "active" : ""}>Karte</a>
        </nav>
        <span className="spacer" />
        <a href="#/einstellungen" className={`nav-settings ${page === "einstellungen" ? "active" : ""}`} title="Einstellungen">
          ⚙ Einstellungen
        </a>
        <span className="muted">{me.email}</span>
        <a href="/cdn-cgi/access/logout">Abmelden</a>
      </header>
      <main className={`page ${(page === "newsletter" && newsletterId) || (page === "automationen" && automationId) ? "page-wide" : ""} ${page === "einstellungen" ? "page-settings" : ""} ${page === "kontakte" || page === "leads" ? "page-list" : ""} ${page === "karte" ? "page-map" : ""}`}>
        {page === "einstellungen" ? (
          <SettingsPage section={section} email={me.email} />
        ) : page === "automationen" ? (
          <AutomationsPage id={automationId} key={automationId ?? "list"} />
        ) : page === "zielgruppen" ? (
          <SegmentsPage id={segmentId} />
        ) : page === "kontakte" ? (
          <ContactsPage tab={contactsTab} />
        ) : page === "leads" ? (
          <LeadsPage />
        ) : page === "werbung" ? (
          <AdsPage />
        ) : page === "karte" ? (
          <Suspense fallback={<div className="card">Karte wird geladen …</div>}>
            <MapPage />
          </Suspense>
        ) : page === "newsletter" ? (
          <NewsletterPage id={newsletterId} />
        ) : (
          <OverviewPage />
        )}
      </main>
    </>
  );
}
