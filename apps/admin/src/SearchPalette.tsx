import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { workspaceApi, type Account, type SearchResult } from "./api";
import { ContactModal } from "./ContactsPage";
import { visibleSettings } from "./SettingsPage";

interface Hit {
  key: string;
  group: string;
  icon: string;
  label: string;
  sub?: string;
  /** Ziel-Adresse oder Kontakt-ID (öffnet das Kontaktfenster). */
  href?: string;
  contactId?: string;
}

const CAMPAIGN_STATUS: Record<string, string> = { draft: "Entwurf", scheduled: "geplant", sending: "im Versand", paused: "angehalten", sent: "versendet", cancelled: "abgebrochen" };
const AUTOMATION_STATUS: Record<string, string> = { draft: "Entwurf", active: "läuft", paused: "pausiert" };

/** Seiten und Aktionen, die immer gefunden werden (je nach Rolle). */
function staticHits(account: Account): Hit[] {
  const p = account.permissions;
  const pages: (Hit & { show?: boolean })[] = [
    { key: "p-start", group: "Seiten", icon: "🏠", label: "Start", sub: "Heute zu tun", href: "#/" },
    { key: "p-kontakte", group: "Seiten", icon: "👥", label: "Kontakte", href: "#/kontakte", show: p.includes("contacts:view") },
    { key: "p-anfragen", group: "Seiten", icon: "📨", label: "Anfragen", sub: "Leads", href: "#/leads", show: p.includes("leads:view") },
    { key: "p-whatsapp", group: "Seiten", icon: "💬", label: "WhatsApp", href: "#/whatsapp", show: p.includes("whatsapp:view") },
    { key: "p-angebote", group: "Seiten", icon: "📄", label: "Offene Angebote", sub: "Angebote ohne Auftrag nachfassen", href: "#/kontakte/angebote", show: p.includes("offers:view") },
    { key: "p-sperrliste", group: "Seiten", icon: "⛔", label: "Sperrliste", href: "#/kontakte/sperrliste", show: p.includes("contacts:view") },
    { key: "p-hot", group: "Seiten", icon: "🔥", label: "Heiße Kontakte", sub: "Lead-Score", href: "#/kontakte?score=hot", show: p.includes("contacts:view") },
    { key: "p-newsletter", group: "Seiten", icon: "📰", label: "Newsletter", href: "#/newsletter", show: p.includes("newsletter:view") },
    { key: "p-blog", group: "Seiten", icon: "✍️", label: "Blog", sub: "Beiträge für die Website", href: "#/blog", show: p.includes("blog:view") },
    { key: "p-auswertung", group: "Seiten", icon: "📊", label: "Newsletter-Auswertung", sub: "Vergleich, beste Versandzeit", href: "#/newsletter", show: p.includes("newsletter:view") },
    { key: "p-automationen", group: "Seiten", icon: "⚙️", label: "Automationen", href: "#/automationen", show: p.includes("automations:view") },
    { key: "p-zielgruppen", group: "Seiten", icon: "🎯", label: "Zielgruppen", href: "#/zielgruppen", show: p.includes("segments:view") },
    { key: "p-werbung", group: "Seiten", icon: "📈", label: "Werbung", sub: "Google Ads, Meta", href: "#/werbung", show: p.includes("ads:view") },
    { key: "p-karte", group: "Seiten", icon: "🗺️", label: "Karte", sub: "PV-Anlagen", href: "#/karte", show: p.includes("market:view") },
    { key: "p-anlagen", group: "Seiten", icon: "☀️", label: "PV-Anlagen", sub: "Register, Registrierungsbestätigungen", href: "#/markt/anlagen", show: p.includes("market:view") },
    { key: "p-netz", group: "Seiten", icon: "🔌", label: "Netzbetreiber", href: "#/markt/netzbetreiber", show: p.includes("market:view") },
    { key: "p-regionen", group: "Seiten", icon: "📍", label: "Regionen", sub: "Umkreis, Landkreise, Fahrzeit", href: "#/markt/regionen", show: p.includes("market:view") },
  ];
  const actions: (Hit & { show?: boolean })[] = [
    { key: "a-newsletter", group: "Aktionen", icon: "➕", label: "Neuer Newsletter", href: "#/newsletter?neu=1", show: p.includes("newsletter:edit") },
    { key: "a-automation", group: "Aktionen", icon: "➕", label: "Neue Automation (aus Vorlage)", href: "#/automationen?vorlagen=1", show: p.includes("automations:edit") },
    { key: "a-segment", group: "Aktionen", icon: "➕", label: "Neue Zielgruppe", href: "#/zielgruppen/neu", show: p.includes("segments:edit") },
  ];
  const settings: Hit[] = visibleSettings(account).map((s) => ({
    key: `s-${s.id}`,
    group: "Einstellungen",
    icon: "🔧",
    label: s.label,
    sub: `${s.hint}${s.keywords ? ` · ${s.keywords}` : ""}`,
    href: `#/einstellungen/${s.id}`,
  }));
  return [...actions, ...pages, ...settings].filter((h) => (h as { show?: boolean }).show !== false);
}

function dynamicHits(r: SearchResult): Hit[] {
  const out: Hit[] = [];
  for (const c of r.contacts) {
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || c.email || "Kontakt";
    out.push({ key: `c-${c.id}`, group: "Kontakte", icon: "👤", label: name, sub: [c.postal_code, c.city].filter(Boolean).join(" ") || (c.email ?? ""), contactId: c.id });
  }
  for (const c of r.campaigns) out.push({ key: `n-${c.id}`, group: "Newsletter", icon: "📰", label: c.name, sub: CAMPAIGN_STATUS[c.status] ?? c.status, href: `#/newsletter/${c.id}` });
  for (const a of r.automations) out.push({ key: `au-${a.id}`, group: "Automationen", icon: "⚙️", label: a.name, sub: AUTOMATION_STATUS[a.status] ?? a.status, href: `#/automationen/${a.id}` });
  for (const s of r.segments) out.push({ key: `sg-${s.id}`, group: "Zielgruppen", icon: "🎯", label: s.name, href: `#/zielgruppen/${s.id}` });
  return out;
}

/** Knopf in der Kopfzeile + Suchfenster (auch mit Strg+K bzw. ⌘K). */
export function SearchPalette({ account }: { account: Account }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<SearchResult | null>(null);
  const [sel, setSel] = useState(0);
  const [contact, setContact] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const closeContact = useCallback(() => setContact(null), []);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) {
      setQ("");
      setRemote(null);
      setSel(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  // Kontakte, Newsletter usw. erst ab 2 Zeichen und mit kurzer Pause beim Tippen abfragen.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setRemote(null);
      return;
    }
    let stale = false;
    const t = setTimeout(() => {
      workspaceApi
        .search(term)
        .then((r) => !stale && setRemote(r))
        .catch(() => undefined);
    }, 220);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  const statics = useMemo(() => staticHits(account), [account]);
  const hits = useMemo(() => {
    const term = q.trim().toLowerCase();
    const local = term ? statics.filter((h) => `${h.label} ${h.sub ?? ""} ${h.group}`.toLowerCase().includes(term)) : statics.filter((h) => h.group !== "Einstellungen").slice(0, 9);
    const found = remote ? dynamicHits(remote) : [];
    return [...found, ...local].slice(0, 40);
  }, [q, statics, remote]);

  useEffect(() => setSel(0), [hits.length, q]);
  useEffect(() => {
    list.current?.querySelector(".hit.sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  function go(h: Hit | undefined) {
    if (!h) return;
    setOpen(false);
    if (h.contactId) setContact(h.contactId);
    else if (h.href) window.location.hash = h.href.slice(1);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(0, Math.min(hits.length - 1, s + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(hits[sel]);
    }
  }

  let lastGroup = "";
  return (
    <>
      <button type="button" className="search-open" onClick={() => setOpen(true)} title="Suchen (Strg+K)">
        🔍 <span className="label">Suchen …</span> <kbd>{isMac ? "⌘ K" : "Strg K"}</kbd>
      </button>
      {open && (
        <div className="palette-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="palette" role="dialog" aria-label="Schnellsuche">
            <input
              ref={input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Kontakt, Newsletter, Automation oder Einstellung suchen …"
              aria-label="Suchbegriff"
            />
            {hits.length === 0 ? (
              <div className="empty">{q.trim().length >= 2 && !remote ? "Suche …" : "Nichts gefunden."}</div>
            ) : (
              <ul ref={list}>
                {hits.map((h, i) => {
                  const head = h.group !== lastGroup;
                  lastGroup = h.group;
                  return [
                    head && (
                      <li key={`g-${h.group}`} className="group">
                        {h.group}
                      </li>
                    ),
                    <li key={h.key} className={`hit ${i === sel ? "sel" : ""}`} onMouseEnter={() => setSel(i)} onClick={() => go(h)}>
                      <span aria-hidden="true">{h.icon}</span>
                      <span>{h.label}</span>
                      {h.sub && <span className="sub">{h.sub}</span>}
                    </li>,
                  ];
                })}
              </ul>
            )}
            <div className="foot">↑ ↓ auswählen · Enter öffnen · Esc schließen · Kontakte ab 2 Buchstaben (Name, Firma, E-Mail, Telefon, PLZ)</div>
          </div>
        </div>
      )}
      {contact && <ContactModal id={contact} onClose={closeContact} />}
    </>
  );
}
