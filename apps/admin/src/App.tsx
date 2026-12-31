import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { START_PAGES } from "@pv/shared";
import { loadMyPrefs } from "./myPrefs";
import type { Permission } from "@pv/shared";
import { api, ApiError, FORBIDDEN_EVENT, overviewApi, whatsappApi, type Me } from "./api";
import { WhatsAppPage } from "./WhatsAppPage";
import { BlogPage } from "./BlogPage";
import { AutomationsPage } from "./AutomationsPage";
import { ContactsPage, type ContactsTab } from "./ContactsPage";
import { LeadsPage } from "./LeadsPage";
import { AdsPage } from "./AdsPage";
// Karte mit MapLibre (~1 MB) nur laden, wenn sie geöffnet wird.
const MapPage = lazy(() => import("./map/MapPage").then((m) => ({ default: m.MapPage })));
import { NewsletterPage } from "./NewsletterPage";
import { OverviewPage } from "./OverviewPage";
import { SegmentsPage } from "./SegmentsPage";
import { SETTINGS_SECTIONS, SettingsPage, visibleSettings, type SettingsSection } from "./SettingsPage";
import { GeoSettings } from "./GeoSettings";
import { GridSettings } from "./GridSettings";
import { PlantsSettings } from "./PlantsSettings";
import { loadCustomPlaceholders } from "./newsletter/customPlaceholders";
import { SearchPalette } from "./SearchPalette";
import { HelpDrawer } from "./HelpDrawer";
import { AppointmentsPage, appointmentsPending } from "./AppointmentsPage";

type Page = "start" | "mehr" | "angebote" | "termine" | "newsletter" | "blog" | "automationen" | "zielgruppen" | "kontakte" | "leads" | "whatsapp" | "werbung" | "karte" | "markt" | "einstellungen";
type Area = "start" | "vertrieb" | "kontakte" | "marketing" | "werbung" | "markt" | "einstellungen";
type MarketTab = "anlagen" | "netzbetreiber" | "regionen";
const AREA_OF: Record<Page, Area> = {
  start: "start",
  mehr: "start",
  kontakte: "kontakte",
  leads: "vertrieb",
  whatsapp: "vertrieb",
  angebote: "vertrieb",
  termine: "vertrieb",
  newsletter: "marketing",
  blog: "marketing",
  automationen: "marketing",
  zielgruppen: "marketing",
  werbung: "werbung",
  karte: "markt",
  markt: "markt",
  einstellungen: "einstellungen",
};
const marketTabFromHash = (): MarketTab => {
  const t = /^#\/markt\/([\w-]+)/.exec(window.location.hash)?.[1];
  return t === "netzbetreiber" || t === "regionen" ? t : "anlagen";
};
const segmentIdFromHash = (): string | null => /^#\/zielgruppen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const waThreadFromHash = (): string | null => /^#\/whatsapp\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const automationIdFromHash = (): string | null => /^#\/automationen\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const blogIdFromHash = (): string | null => /^#\/blog\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
const newsletterIdFromHash = (): string | null => /^#\/newsletter\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;

// Alte Adressen (Lesezeichen) auf die neue Ordnung umlenken.
const LEGACY: Record<string, string> = {
  "#/marke": "#/einstellungen/marke",
  "#/photovate": "#/einstellungen/photovate",
  "#/import": "#/einstellungen/import",
  "#/sperrliste": "#/kontakte/sperrliste",
  "#/anfragen": "#/leads",
  "#/vertrieb": "#/leads",
  // Offene Angebote sind aus „Kontakte“ in den Bereich „Vertrieb“ umgezogen.
  "#/kontakte/angebote": "#/angebote",
  "#/markt": "#/karte",
  // Marktdaten sind aus den Einstellungen in den Bereich „Markt“ umgezogen.
  "#/einstellungen/anlagen": "#/markt/anlagen",
  "#/einstellungen/netzbetreiber": "#/markt/netzbetreiber",
  "#/einstellungen/regionen": "#/markt/regionen",
};
function normalizeHash() {
  const target = LEGACY[window.location.hash] ?? (window.location.hash.startsWith("#/einstellungen/anlagen?") ? "#/markt/anlagen" : undefined);
  if (target) window.history.replaceState(null, "", target);
}
const pageFromHash = (): Page => {
  normalizeHash();
  const h = window.location.hash;
  if (h.startsWith("#/newsletter")) return "newsletter";
  if (h.startsWith("#/blog")) return "blog";
  if (h.startsWith("#/automationen")) return "automationen";
  if (h.startsWith("#/zielgruppen")) return "zielgruppen";
  if (h.startsWith("#/angebote")) return "angebote";
  if (h.startsWith("#/termine")) return "termine";
  if (h.startsWith("#/kontakte")) return "kontakte";
  if (h.startsWith("#/leads")) return "leads";
  if (h.startsWith("#/whatsapp")) return "whatsapp";
  if (h.startsWith("#/werbung")) return "werbung";
  if (h.startsWith("#/karte")) return "karte";
  if (h.startsWith("#/markt")) return "markt";
  if (h.startsWith("#/einstellungen")) return "einstellungen";
  if (h.startsWith("#/mehr")) return "mehr";
  return "start";
};
const settingsSectionFromHash = (): SettingsSection => {
  const id = /^#\/einstellungen\/([\w-]+)/.exec(window.location.hash)?.[1];
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.id ?? "einrichtung";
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

const contactsTabFromHash = (): ContactsTab =>
  window.location.hash === "#/kontakte/sperrliste" ? "sperrliste" : "alle";

// Beim Öffnen ohne bestimmte Seite (z. B. Lesezeichen auf die Startadresse) gilt die persönliche Startseite.
const OPENED_WITHOUT_PAGE = ["", "#", "#/"].includes(window.location.hash);

export function App() {
  const [me, setMe] = useState<Me["account"] | null>(null);
  const [noAccess, setNoAccess] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(pageFromHash);
  const [newsletterId, setNewsletterId] = useState<string | null>(newsletterIdFromHash);
  const [blogId, setBlogId] = useState<string | null>(blogIdFromHash);
  const [segmentId, setSegmentId] = useState<string | null>(segmentIdFromHash);
  const [automationId, setAutomationId] = useState<string | null>(automationIdFromHash);
  const [waThread, setWaThread] = useState<string | null>(waThreadFromHash);
  const [waUnread, setWaUnread] = useState(0);
  const [section, setSection] = useState<SettingsSection>(settingsSectionFromHash);
  const [contactsTab, setContactsTab] = useState<ContactsTab>(contactsTabFromHash);
  const [marketTab, setMarketTab] = useState<MarketTab>(marketTabFromHash);
  const [newLeads, setNewLeads] = useState(0);
  const [apptPending, setApptPending] = useState(0);
  const [help, setHelp] = useState(false);

  // Persönliche Startseite (Einstellungen → Meine Benachrichtigungen → Bedienung), nur beim ersten Öffnen.
  useEffect(() => {
    if (!me || !OPENED_WITHOUT_PAGE) return;
    void loadMyPrefs().then((p) => {
      const target = START_PAGES.find((x) => x.id === p.startPage);
      if (target && target.id !== "start" && ["", "#", "#/"].includes(window.location.hash)) window.location.hash = target.hash;
    });
  }, [me]);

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

  // Terminnachrichten zur Freigabe (Zahl am Menüpunkt), alle 2 Minuten.
  useEffect(() => {
    if (!me || !me.permissions.includes("offers:view")) return;
    const load = () => appointmentsPending().then(setApptPending).catch(() => undefined);
    void load();
    const iv = setInterval(load, 120_000);
    return () => clearInterval(iv);
  }, [me, page]);

  // Ungelesene WhatsApp-Gespräche (Zahl am Menüpunkt), jede Minute.
  useEffect(() => {
    if (!me) return;
    const load = () =>
      whatsappApi
        .status()
        .then((s) => setWaUnread(s.configured || s.counts.threads ? s.counts.unread : -1))
        .catch(() => undefined);
    void load();
    const iv = setInterval(load, 60_000);
    return () => clearInterval(iv);
  }, [me, page, waThread]);

  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash());
      setNewsletterId(newsletterIdFromHash());
      setBlogId(blogIdFromHash());
      setSegmentId(segmentIdFromHash());
      setAutomationId(automationIdFromHash());
      setWaThread(waThreadFromHash());
      setSection(settingsSectionFromHash());
      setContactsTab(contactsTabFromHash());
      setMarketTab(marketTabFromHash());
      setHelp(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((r) => setMe(r.account))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 403 && e.message === "no_access") setNoAccess(e.detail ?? "");
        else setAuthError(e instanceof ApiError && e.status === 401 ? "Nicht angemeldet." : String(e));
      });
  }, []);

  // Hinweis, wenn eine Aktion wegen fehlender Rechte abgelehnt wurde.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onForbidden = () => {
      setForbidden(true);
      clearTimeout(timer);
      timer = setTimeout(() => setForbidden(false), 6000);
    };
    window.addEventListener(FORBIDDEN_EVENT, onForbidden);
    return () => {
      window.removeEventListener(FORBIDDEN_EVENT, onForbidden);
      clearTimeout(timer);
    };
  }, []);

  if (noAccess !== null) {
    return (
      <main className="page">
        <div className="card">
          <h1>Kein Zugang</h1>
          <p>Ihre Adresse ist im Marketing Cockpit (noch) nicht freigeschaltet. Bitte wenden Sie sich an einen Administrator.</p>
          <a className="button" href="/cdn-cgi/access/logout">Mit anderer Adresse anmelden</a>
        </div>
      </main>
    );
  }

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
  const settingsHome = visibleSettings(me)[0]?.id;
  const area = AREA_OF[page];
  // Menü je Rolle: Bereiche mit „Unsichtbar“ werden ausgeblendet.
  const can = (p: Permission) => me.permissions.includes(p);
  const SUBNAV: Partial<Record<Area, { page: Page; tab?: string; label: string; href: string; badge?: number; badgeTitle?: string; show?: boolean }[]>> = {
    vertrieb: [
      { page: "leads", label: "Anfragen", href: "#/leads", badge: newLeads, badgeTitle: `${newLeads} neue Anfrage(n) seit Ihrem letzten Besuch`, show: can("leads:view") },
      { page: "whatsapp", label: "WhatsApp", href: "#/whatsapp", badge: waUnread, badgeTitle: `${waUnread} Gespräch(e) mit ungelesenen Nachrichten`, show: waUnread >= 0 && can("whatsapp:view") },
      { page: "angebote", label: "Offene Angebote", href: "#/angebote", show: can("offers:view") },
      { page: "termine", label: "Termine", href: "#/termine", badge: apptPending, badgeTitle: `${apptPending} Terminnachricht(en) zur Freigabe`, show: can("offers:view") },
    ],
    kontakte: [
      { page: "kontakte", tab: "alle", label: "Kontakte", href: "#/kontakte", show: can("contacts:view") },
      { page: "kontakte", tab: "sperrliste", label: "Sperrliste", href: "#/kontakte/sperrliste", show: can("contacts:view") },
    ],
    marketing: [
      { page: "newsletter", label: "Newsletter", href: "#/newsletter", show: can("newsletter:view") },
      { page: "blog", label: "Blog", href: "#/blog", show: can("blog:view") },
      { page: "automationen", label: "Automationen", href: "#/automationen", show: can("automations:view") },
      { page: "zielgruppen", label: "Zielgruppen", href: "#/zielgruppen", show: can("segments:view") },
    ],
    werbung: [{ page: "werbung", label: "Werbung", href: "#/werbung", show: can("ads:view") }],
    markt: [
      { page: "karte", label: "Karte", href: "#/karte", show: can("market:view") },
      { page: "markt", tab: "anlagen", label: "PV-Anlagen", href: "#/markt/anlagen", show: can("market:view") },
      { page: "markt", tab: "netzbetreiber", label: "Netzbetreiber", href: "#/markt/netzbetreiber", show: can("market:view") },
      { page: "markt", tab: "regionen", label: "Regionen", href: "#/markt/regionen", show: can("market:view") },
    ],
  };
  const firstHref = (a: Area) => SUBNAV[a]?.find((t) => t.show !== false)?.href;
  const vertriebBadge = (can("leads:view") ? newLeads : 0) + (can("whatsapp:view") ? Math.max(0, waUnread) : 0) + (can("offers:view") ? apptPending : 0);
  const AREAS: { id: Area; label: string; href: string; show: boolean; badge: number; badgeTitle?: string }[] = [
    { id: "start", label: "Start", href: "#/", show: true, badge: 0 },
    {
      id: "vertrieb",
      label: "Vertrieb",
      href: firstHref("vertrieb") ?? "#/leads",
      show: !!firstHref("vertrieb"),
      badge: vertriebBadge,
      badgeTitle: "Neue Anfragen, ungelesene WhatsApp-Gespräche und Terminnachrichten zur Freigabe",
    },
    { id: "kontakte", label: "Kontakte", href: firstHref("kontakte") ?? "#/kontakte", show: !!firstHref("kontakte"), badge: 0 },
    { id: "marketing", label: "Marketing", href: firstHref("marketing") ?? "#/newsletter", show: !!firstHref("marketing"), badge: 0 },
    { id: "werbung", label: "Werbung", href: "#/werbung", show: !!firstHref("werbung"), badge: 0 },
    { id: "markt", label: "Markt", href: "#/karte", show: !!firstHref("markt"), badge: 0 },
  ];
  // Seite direkt aufgerufen (Lesezeichen, Link), aber für die Rolle unsichtbar → Hinweis statt Inhalt.
  const PAGE_NEED: Partial<Record<Page, Permission>> = {
    newsletter: "newsletter:view",
    blog: "blog:view",
    automationen: "automations:view",
    zielgruppen: "segments:view",
    kontakte: "contacts:view",
    angebote: "offers:view",
    termine: "offers:view",
    leads: "leads:view",
    whatsapp: "whatsapp:view",
    werbung: "ads:view",
    karte: "market:view",
    markt: "market:view",
  };
  const pageNeed = PAGE_NEED[page];
  const pageHidden = !!pageNeed && !can(pageNeed);
  const subnav = area === "werbung" ? undefined : SUBNAV[area]?.filter((t) => t.show !== false);
  const subActive = (t: { page: Page; tab?: string }) =>
    t.page === page && (!t.tab || t.tab === (page === "kontakte" ? contactsTab : page === "markt" ? marketTab : t.tab));

  return (
    <>
      <header className="topbar">
        <a href="#/" className="app-name" title="Marketing Cockpit · Müller systems">
          <span className="app-mark">MC</span>
          <span>Marketing Cockpit</span>
        </a>
        <nav className="nav">
          {AREAS.filter((a) => a.show).map((a) => (
            <a key={a.id} href={a.href} className={area === a.id ? "active" : ""}>
              {a.label}
              {a.badge > 0 && (
                <span className="nav-badge" title={a.badgeTitle}>
                  {a.badge > 99 ? "99+" : a.badge}
                </span>
              )}
            </a>
          ))}
        </nav>
        <span className="spacer" />
        <SearchPalette account={me} />
        <button type="button" className="nav-help" onClick={() => setHelp((h) => !h)} title="Hilfe & Platzhalter" aria-label="Hilfe">
          ?
        </button>
        {settingsHome && (
          <a href={`#/einstellungen/${settingsHome}`} className={`nav-settings ${page === "einstellungen" ? "active" : ""}`} title="Einstellungen">
            ⚙ Einstellungen
          </a>
        )}
        <span className="muted" title={me.setup ? "Benutzerverwaltung noch nicht eingerichtet – alle haben vollen Zugriff" : `Rolle: ${me.roleName}`}>
          {me.name ?? me.email}
          {!me.setup && me.role !== "admin" && <span className="badge neutral" style={{ marginLeft: 6 }}>{me.roleName}</span>}
        </span>
        <a href="/cdn-cgi/access/logout">Abmelden</a>
      </header>
      {subnav && subnav.length > 0 && (
        <SubNav>
          {subnav.map((t) => (
            <a key={t.href} href={t.href} className={subActive(t) ? "active" : ""}>
              {t.label}
              {!!t.badge && t.badge > 0 && (
                <span className="nav-badge" title={t.badgeTitle}>
                  {t.badge > 99 ? "99+" : t.badge}
                </span>
              )}
            </a>
          ))}
        </SubNav>
      )}
      <main className={`page ${(page === "newsletter" && newsletterId) || (page === "automationen" && automationId) ? "page-wide" : ""} ${page === "einstellungen" ? "page-settings" : ""} ${page === "kontakte" || page === "angebote" || page === "termine" || page === "leads" || page === "whatsapp" ? "page-list" : ""} ${page === "markt" ? "page-settings" : ""} ${page === "karte" ? "page-map" : ""} ${page === "blog" ? "page-settings" : ""}`}>
        {pageHidden ? (
          <div className="card">
            <h1>Kein Zugriff</h1>
            <p>Dieser Bereich ist für Ihre Rolle ({me.roleName}) nicht freigegeben. Bitte wenden Sie sich an einen Administrator.</p>
            <a className="button" href="#/">Zur Startseite</a>
          </div>
        ) : page === "einstellungen" ? (
          <SettingsPage section={section} account={me} />
        ) : page === "mehr" ? (
          <MorePage
            items={[
              ...AREAS.filter((a) => a.show && (a.id === "werbung" || a.id === "markt")).map((a) => ({ href: a.href, label: a.label, sub: a.id === "werbung" ? "Google Ads und Meta" : "Karte, PV-Anlagen, Netzbetreiber, Regionen", icon: a.id === "werbung" ? "📈" : "🗺️" })),
              ...(settingsHome ? [{ href: `#/einstellungen/${settingsHome}`, label: "Einstellungen", sub: "Einrichtung, Benachrichtigungen, Verbindungen", icon: "⚙️" }] : []),
            ]}
            onHelp={() => setHelp(true)}
            who={`${me.name ?? me.email}${!me.setup && me.role !== "admin" ? ` · ${me.roleName}` : ""}`}
          />
        ) : page === "blog" ? (
          <BlogPage id={blogId} account={me} />
        ) : page === "automationen" ? (
          <AutomationsPage id={automationId} key={automationId ?? "list"} />
        ) : page === "zielgruppen" ? (
          <SegmentsPage id={segmentId} />
        ) : page === "kontakte" ? (
          <ContactsPage tab={contactsTab} canImport={can("settings:view")} />
        ) : page === "termine" ? (
          <AppointmentsPage canSettings={can("settings:view")} />
        ) : page === "angebote" ? (
          <ContactsPage tab="angebote" />
        ) : page === "leads" ? (
          <LeadsPage />
        ) : page === "whatsapp" ? (
          <WhatsAppPage id={waThread} />
        ) : page === "werbung" ? (
          <AdsPage />
        ) : page === "markt" ? (
          marketTab === "netzbetreiber" ? <GridSettings /> : marketTab === "regionen" ? <GeoSettings /> : <PlantsSettings />
        ) : page === "karte" ? (
          <Suspense fallback={<div className="card">Karte wird geladen …</div>}>
            <MapPage />
          </Suspense>
        ) : page === "newsletter" ? (
          <NewsletterPage id={newsletterId} />
        ) : (
          <OverviewPage account={me} leadsSince={leadsSeenAt()} />
        )}
      </main>
      <nav className="bottomnav" aria-label="Hauptbereiche">
        {[
          { id: "start", href: "#/", icon: "🏠", label: "Start", badge: 0, show: true, active: area === "start" && page !== "mehr" },
          ...AREAS.filter((a) => a.show && (a.id === "vertrieb" || a.id === "kontakte" || a.id === "marketing")).map((a) => ({
            id: a.id,
            href: a.href,
            icon: a.id === "vertrieb" ? "💬" : a.id === "kontakte" ? "👥" : "✉️",
            label: a.label,
            badge: a.badge,
            show: true,
            active: area === a.id,
          })),
          { id: "mehr", href: "#/mehr", icon: "☰", label: "Mehr", badge: 0, show: true, active: page === "mehr" || area === "werbung" || area === "markt" || area === "einstellungen" },
        ].map((b) => (
          <a key={b.id} href={b.href} className={b.active ? "active" : ""}>
            <span className="bn-icon" aria-hidden="true">
              {b.icon}
            </span>
            {b.label}
            {b.badge > 0 && <span className="nav-badge">{b.badge > 99 ? "99+" : b.badge}</span>}
          </a>
        ))}
      </nav>
      {help && <HelpDrawer onClose={() => setHelp(false)} />}
      {forbidden && (
        <div className="msg error" role="alert" style={{ position: "fixed", bottom: 20, right: 20, zIndex: 1000, maxWidth: 380, boxShadow: "0 4px 16px rgba(0,0,0,.15)" }}>
          Dafür fehlt Ihrer Rolle ({me.roleName}) die Berechtigung. Bitte wenden Sie sich an einen Administrator.
        </div>
      )}
    </>
  );
}

/** Reiterleiste: wischbar, mit weichem Rand rechts, solange es weitergeht; der aktive Reiter wird sichtbar gerollt. */
function SubNav({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    el.querySelector<HTMLElement>("a.active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  });
  return (
    <div className={`subnav-wrap${more ? " more" : ""}`}>
      <nav className="subnav" aria-label="Unterbereiche" ref={ref}>
        {children}
      </nav>
    </div>
  );
}

/** Handy: seltener genutzte Bereiche hinter „Mehr“ in der unteren Leiste. */
function MorePage({ items, onHelp, who }: { items: { href: string; label: string; sub: string; icon: string }[]; onHelp: () => void; who: string }) {
  return (
    <>
      <h1>Mehr</h1>
      <section className="card">
        <ul className="more-list">
          {items.map((i) => (
            <li key={i.href}>
              <a href={i.href}>
                <span className="more-icon" aria-hidden="true">
                  {i.icon}
                </span>
                <span className="more-text">
                  <b>{i.label}</b>
                  <span>{i.sub}</span>
                </span>
                <span aria-hidden="true">›</span>
              </a>
            </li>
          ))}
          <li>
            <button type="button" onClick={onHelp}>
              <span className="more-icon" aria-hidden="true">
                ?
              </span>
              <span className="more-text">
                <b>Hilfe & Platzhalter</b>
                <span>Was bedeutet {"{{briefanrede}}"}?</span>
              </span>
              <span aria-hidden="true">›</span>
            </button>
          </li>
        </ul>
      </section>
      <p className="muted small">
        Angemeldet als {who} · <a href="/cdn-cgi/access/logout">Abmelden</a>
      </p>
    </>
  );
}
