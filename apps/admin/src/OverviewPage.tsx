import { useEffect, useState } from "react";
import { LEAD_SOURCE_LABEL, type Permission } from "@pv/shared";
import { overviewApi, workspaceApi, type Account, type Overview, type SetupItem, type StartTiles, type Todos } from "./api";
import { fmtBerlin } from "./newsletter/Sending";

const num = new Intl.NumberFormat("de-DE");
const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10} %` : "–");

const relTime = (iso: string) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 60) return `vor ${Math.max(1, min)} Min.`;
  if (min < 24 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return `seit ${fmt(iso)}`;
};

type Tone = "lead" | "wa" | "offer" | "alert" | "warn" | "hot" | "mail" | "setup" | "plant";
interface Todo {
  key: string;
  tone: Tone;
  icon: IconName;
  title: string;
  detail?: string;
  action: string;
  href: string;
  perm: Permission;
  faces?: { id: string; name: string }[];
}

/** Aus den Zählungen eine sortierte Aufgabenliste machen (nur, was die Rolle bearbeiten darf). */
function buildTodos(t: Todos, perms: Permission[], tiles: StartTiles | null, setupOpen: SetupItem[]): Todo[] {
  const out: Todo[] = [];
  const s = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;
  const newLeadList = tiles?.leads.filter((l) => l.isNew) ?? [];
  if (t.newLeads.count)
    out.push({
      key: "leads",
      tone: "lead",
      icon: "inbox",
      title: s(t.newLeads.count, "neue Anfrage", "neue Anfragen"),
      detail: newLeadList.length
        ? newLeadList
            .slice(0, 3)
            .map((l) => `${l.name || "(ohne Namen)"} (${LEAD_SOURCE_LABEL[l.source] ?? l.source})`)
            .join(" · ")
        : t.newLeads.oldest
          ? `Älteste ${relTime(t.newLeads.oldest)}`
          : undefined,
      action: "Ansehen",
      href: "#/leads",
      perm: "leads:view",
      faces: newLeadList.slice(0, 3).map((l) => ({ id: l.id, name: l.name || "?" })),
    });
  if (t.whatsappUnread) {
    const unread = tiles?.whatsapp.threads.filter((x) => x.unread > 0) ?? [];
    const first = unread[0];
    out.push({
      key: "wa",
      tone: "wa",
      icon: "chat",
      title: s(t.whatsappUnread, "WhatsApp-Gespräch ungelesen", "WhatsApp-Gespräche ungelesen"),
      detail: first ? `${first.name}: „${(first.preview ?? "").slice(0, 80)}“` : undefined,
      action: "Antworten",
      href: unread.length === 1 && first ? `#/whatsapp/${first.id}` : "#/whatsapp",
      perm: "whatsapp:view",
      faces: unread.slice(0, 3).map((x) => ({ id: x.id, name: x.name })),
    });
  }
  if (t.appointmentsPending?.count)
    out.push({
      key: "appointments",
      tone: "offer",
      icon: "doc",
      title: s(t.appointmentsPending.count, "Terminnachricht zur Freigabe", "Terminnachrichten zur Freigabe"),
      detail: t.appointmentsPending.next
        ? `Nächster Termin ${new Date(t.appointmentsPending.next).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })} Uhr`
        : undefined,
      action: "Prüfen",
      href: "#/termine",
      perm: "offers:view",
    });
  if (t.offersToFollowUp)
    out.push({
      key: "offers",
      tone: "offer",
      icon: "doc",
      title: s(t.offersToFollowUp, "offenes Angebot ohne Nachfassen", "offene Angebote ohne Nachfassen"),
      detail: "Älter als 5 Tage – Anruf, Photovate-Aufgabe oder Mail mit WhatsApp-Link",
      action: "Nachfassen",
      href: "#/angebote",
      perm: "offers:view",
    });
  if (t.orderStatusSuspicious.length)
    out.push({
      key: "order-status",
      tone: "warn",
      icon: "alert",
      title: "Bitte prüfen: Was zählt als Auftrag?",
      detail: `${t.orderStatusSuspicious.slice(0, 3).map((n) => `„${n}“`).join(", ")}${t.orderStatusSuspicious.length > 3 ? " …" : ""} ${t.orderStatusSuspicious.length === 1 ? "ist" : "sind"} als Auftrag angehakt – fehlt dadurch in „Offene Angebote“`,
      action: "Prüfen",
      href: "#/einstellungen/auswertung",
      perm: "settings:view",
    });
  if (t.syncProblem)
    out.push({ key: "sync", tone: "alert", icon: "alert", title: "Photovate-Abgleich mit Fehlern", detail: `Zuletzt ${fmt(t.syncProblem.finished_at ?? t.syncProblem.started_at)}`, action: "Prüfen", href: "#/einstellungen/photovate", perm: "settings:view" });
  if (t.crmWritesFailed.count)
    out.push({
      key: "crm",
      tone: "alert",
      icon: "alert",
      title: s(t.crmWritesFailed.count, "Übertragung nach Photovate fehlgeschlagen", "Übertragungen nach Photovate fehlgeschlagen"),
      detail: t.crmWritesFailed.lastError ? `„${t.crmWritesFailed.lastError.slice(0, 120)}“` : "letzte 14 Tage",
      action: "Beheben",
      href: "#/einstellungen/photovate",
      perm: "settings:view",
    });
  if (t.backupProblem)
    out.push({ key: "backup", tone: "alert", icon: "alert", title: "Datensicherung fehlgeschlagen", detail: t.backupProblem.message.slice(0, 120), action: "Prüfen", href: "#/einstellungen/system", perm: "settings:view" });
  for (const a of t.adAccountErrors)
    out.push({ key: `ads-${a.platform}-${a.name}`, tone: "alert", icon: "chart", title: `Werbekonto ${a.name ?? a.platform}: Abruf fehlgeschlagen`, detail: a.last_error.slice(0, 120), action: "Prüfen", href: "#/einstellungen/werbekonten", perm: "settings:view" });
  if (t.conversionsFailed)
    out.push({ key: "conv", tone: "warn", icon: "chart", title: s(t.conversionsFailed, "Conversion nicht zurückgemeldet", "Conversions nicht zurückgemeldet"), detail: "letzte 14 Tage", action: "Ansehen", href: "#/einstellungen/werbekonten", perm: "settings:view" });
  if (t.hotContacts)
    out.push({ key: "hot", tone: "hot", icon: "fire", title: s(t.hotContacts, "Kontakt ist heiß geworden", "Kontakte sind heiß geworden"), detail: "Viel Interesse in den letzten 7 Tagen – jetzt anrufen?", action: "Liste öffnen", href: "#/kontakte?score=hot", perm: "contacts:view" });
  if (t.detractors)
    out.push({ key: "nps", tone: "alert", icon: "star", title: s(t.detractors, "kritische Bewertung", "kritische Bewertungen"), detail: "Zufriedenheitsumfrage, letzte 14 Tage – nachfassen?", action: "Ansehen", href: "#/einstellungen/zufriedenheit", perm: "design:view" });
  for (const r of t.running)
    out.push({
      key: `run-${r.id}`,
      tone: r.status === "paused" ? "warn" : "mail",
      icon: "mail",
      title: r.status === "paused" ? `Newsletter „${r.name}“ ist angehalten` : r.abTesting ? `A/B-Test „${r.name}“ läuft` : `Newsletter „${r.name}“ wird versendet`,
      detail: r.abTesting && r.decideAt ? `Entscheidung ${fmtBerlin(r.decideAt)}` : undefined,
      action: "Ansehen",
      href: `#/newsletter/${r.id}`,
      perm: "newsletter:view",
    });
  for (const c of t.scheduled)
    out.push({
      key: `sched-${c.id}`,
      tone: "mail",
      icon: "calendar",
      title: `Newsletter „${c.name}“ geht ${fmtBerlin(c.scheduled_at)} raus`,
      detail: c.recipients_total ? `${num.format(c.recipients_total)} Empfänger` : undefined,
      action: "Ansehen",
      href: `#/newsletter/${c.id}`,
      perm: "newsletter:view",
    });
  if (t.registrationsReview)
    out.push({ key: "regs", tone: "plant", icon: "doc", title: s(t.registrationsReview, "Registrierungsbestätigung prüfen", "Registrierungsbestätigungen prüfen"), detail: "Kontakt nicht eindeutig zugeordnet", action: "Prüfen", href: "#/markt/anlagen", perm: "market:edit" });
  if (t.plantSuggestions)
    out.push({ key: "plants", tone: "plant", icon: "sun", title: s(t.plantSuggestions, "Kontakt mit vorgeschlagener PV-Anlage", "Kontakte mit vorgeschlagener PV-Anlage"), detail: "Bei Gelegenheit bestätigen oder ablehnen", action: "Ansehen", href: "#/markt/anlagen", perm: "market:edit" });
  if (setupOpen.length)
    out.push({
      key: "setup",
      tone: "setup",
      icon: "wrench",
      title: s(setupOpen.length, "Einrichtungsschritt offen", "Einrichtungsschritte offen"),
      detail: setupOpen
        .slice(0, 3)
        .map((i) => i.title)
        .join(" · "),
      action: "Einrichten",
      href: "#/einstellungen/einrichtung",
      perm: "settings:view",
    });
  return out.filter((x) => perms.includes(x.perm));
}

function greeting(): string {
  const h = Number(new Intl.DateTimeFormat("de-DE", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).formatToParts(new Date()).find((p) => p.type === "hour")?.value ?? 12);
  return h < 11 ? "Guten Morgen" : h < 18 ? "Guten Tag" : "Guten Abend";
}

/** Startseite: Begrüßung, eine Liste „Heute zu tun“, Schnellzugriffe und zuletzt versendete Newsletter. */
export function OverviewPage({ account, leadsSince }: { account: Account; leadsSince: string }) {
  const [data, setData] = useState<Overview | null>(null);
  const [todos, setTodos] = useState<Todos | null>(null);
  const [setup, setSetup] = useState<SetupItem[] | null>(null);
  const [tiles, setTiles] = useState<StartTiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const perms = account.permissions;
  const can = (p: Permission) => perms.includes(p);
  const isAdmin = can("settings:view");
  useEffect(() => {
    overviewApi
      .get()
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    workspaceApi
      .todos(leadsSince)
      .then(setTodos)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    workspaceApi
      .start(leadsSince)
      .then(setTiles)
      .catch(() => undefined);
    if (isAdmin)
      workspaceApi
        .setup()
        .then((r) => setSetup(r.items))
        .catch(() => undefined);
  }, [leadsSince, isAdmin]);

  const setupOpen = setup?.filter((i) => i.state !== "ok" && (i.essential || i.state === "missing")) ?? [];
  const list = todos ? buildTodos(todos, perms, tiles, setupOpen) : null;
  const firstName = (account.name ?? "").split(" ")[0];
  const today = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" }).format(new Date());
  const summary = !list ? "Schön, dass Sie da sind." : list.length ? `Heute ${list.length === 1 ? "wartet 1 Punkt" : `warten ${list.length} Punkte`} auf Sie.` : "Alles erledigt – genießen Sie den Tag.";

  const shortcuts: { href: string; icon: IconName; tone: string; label: string; sub: string; show: boolean }[] = [
    { href: "#/leads", icon: "inbox", tone: "lead", label: "Anfragen", sub: data ? `${num.format(data.last7Days.leads)} in 7 Tagen` : "", show: can("leads:view") },
    { href: "#/kontakte", icon: "people", tone: "people", label: "Kontakte", sub: data ? `${num.format(data.contacts.subscribed)} Abonnenten` : "", show: can("contacts:view") },
    {
      href: "#/newsletter",
      icon: "mail",
      tone: "mail",
      label: "Newsletter",
      sub: data ? (data.campaigns.scheduled.length ? `${data.campaigns.scheduled.length} geplant` : `${num.format(data.campaigns.drafts)} Entwürfe`) : "",
      show: can("newsletter:view"),
    },
    { href: "#/automationen", icon: "flow", tone: "auto", label: "Automationen", sub: tiles ? `${tiles.automationsActive} aktiv` : "", show: can("automations:view") },
    { href: "#/werbung", icon: "chart", tone: "chart", label: "Werbung", sub: "Google & Meta", show: can("ads:view") },
    { href: "#/karte", icon: "map", tone: "map", label: "Karte", sub: "PV-Anlagen", show: can("market:view") },
  ];
  const recent = data && can("newsletter:view") ? data.campaigns.recent : [];

  return (
    <div className="start-page">
      <section className="start-hero">
        <div className="start-hero-text">
          <span className="start-hero-date">{today}</span>
          <h1>
            {greeting()}
            {firstName ? `, ${firstName}` : ""} <span className="wave" aria-hidden="true">👋</span>
          </h1>
          <p>{summary}</p>
          <div className="start-hero-actions">
            {can("newsletter:edit") && (
              <a className="start-hero-btn primary" href="#/newsletter?neu=1">
                + Neuer Newsletter
              </a>
            )}
            {can("leads:view") && (
              <a className="start-hero-btn" href="#/leads">
                Anfragen ansehen
              </a>
            )}
          </div>
        </div>
        <HeroArt />
      </section>
      {error && <p className="msg error">Fehler: {error}</p>}

      <section className="card st-card">
        <div className="st-head">
          <h2>Heute zu tun</h2>
          {list && list.length > 0 && <span className="st-pill">{list.length}</span>}
        </div>
        {!list ? (
          <p className="muted">Lade …</p>
        ) : list.length === 0 ? (
          <div className="todo-done">
            <div className="big">✓</div>
            <b>Alles erledigt</b>
            <div className="muted small">Neue Aufgaben erscheinen hier automatisch.</div>
          </div>
        ) : (
          <ul className="st-todo">
            {list.map((t) => (
              <li key={t.key}>
                <a href={t.href}>
                  <span className={`st-ico ${t.tone}`}>
                    <Icon name={t.icon} />
                  </span>
                  <span className="st-txt">
                    <b>{t.title}</b>
                    {t.detail && <span>{t.detail}</span>}
                  </span>
                  {t.faces && t.faces.length > 0 && (
                    <span className="st-faces" aria-hidden="true">
                      {t.faces.map((f) => (
                        <span key={f.id} className="start-avatar" style={avatarStyle(f.id)}>
                          {initials(f.name)}
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="st-go">{t.action} ›</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="start-shortcuts">
        {shortcuts
          .filter((x) => x.show)
          .map((x) => (
            <a key={x.href} className="start-shortcut" href={x.href}>
              <span className={`start-shortcut-icon ${x.tone}`}>
                <Icon name={x.icon} />
              </span>
              <span>
                <strong>{x.label}</strong>
                {x.sub && <span className="small muted">{x.sub}</span>}
              </span>
            </a>
          ))}
      </div>

      {recent.length > 0 && (
        <section className="card st-card">
          <div className="st-head">
            <h2>Zuletzt versendet</h2>
          </div>
          <ul className="st-sent">
            {recent.map((c) => {
              const open = c.sent > 0 ? (c.opened ?? 0) / c.sent : 0;
              return (
                <li key={c.id}>
                  <a href={`#/newsletter/${c.id}`}>
                    <span className="start-shortcut-icon mail">
                      <Icon name="mail" />
                    </span>
                    <span className="st-txt">
                      <b>{c.name}</b>
                      <span>
                        {fmt(c.sent_at)} · {num.format(c.sent)} zugestellt
                        {c.sent > 0 && ` · ${pct(c.opened ?? 0, c.sent)} geöffnet · ${pct(c.clicked ?? 0, c.sent)} geklickt`}
                        {c.problems > 0 && ` · ${num.format(c.problems)} unzustellbar`}
                        {c.status !== "sent" && " · läuft noch"}
                      </span>
                    </span>
                    {c.sent > 0 && (
                      <span className="st-bar" title={`${pct(c.opened ?? 0, c.sent)} geöffnet`}>
                        <i style={{ width: `${Math.min(100, Math.round(open * 100))}%` }} />
                      </span>
                    )}
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function HeroArt() {
  return (
    <svg className="start-hero-art" viewBox="0 0 220 160" aria-hidden="true">
      <circle cx="160" cy="52" r="26" fill="#ffd54a" />
      <g stroke="#ffd54a" strokeWidth="4" strokeLinecap="round">
        <line x1="160" y1="10" x2="160" y2="18" />
        <line x1="160" y1="86" x2="160" y2="94" />
        <line x1="118" y1="52" x2="126" y2="52" />
        <line x1="194" y1="52" x2="202" y2="52" />
        <line x1="130" y1="22" x2="136" y2="28" />
        <line x1="184" y1="76" x2="190" y2="82" />
        <line x1="190" y1="22" x2="184" y2="28" />
        <line x1="136" y1="76" x2="130" y2="82" />
      </g>
      <path d="M20 150 L60 96 L176 96 L136 150 Z" fill="#6FC724" />
      <g stroke="#2f3a2a" strokeWidth="2.5" opacity=".55">
        <line x1="49" y1="111" x2="165" y2="111" />
        <line x1="38" y1="126" x2="154" y2="126" />
        <line x1="98" y1="96" x2="58" y2="150" />
        <line x1="137" y1="96" x2="97" y2="150" />
      </g>
      <rect x="74" y="150" width="8" height="10" fill="#2f3a2a" opacity=".5" />
      <rect x="114" y="150" width="8" height="10" fill="#2f3a2a" opacity=".5" />
    </svg>
  );
}

const AVATAR_TONES = ["#dff5e8:#1f8f57", "#e8f1fe:#2f6fdb", "#fff1e0:#c46a06", "#f1e9fe:#7c4ddb", "#ffe9ee:#c7364f", "#e3f6f3:#138a7a"];
function avatarStyle(key: string): { background: string; color: string } {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [background = "#eee", color = "#333"] = (AVATAR_TONES[h % AVATAR_TONES.length] ?? "").split(":");
  return { background, color };
}

function initials(name: string): string {
  if (/^\+?[\d\s/-]+$/.test(name.trim())) return "📱";
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase();
}

// Strich-Symbole (24er-Raster), einheitlich für Aufgaben und Schnellzugriffe
const ICONS = {
  inbox: ["M4 4h16v12H5.2L4 17.2V4z", "M8 9h8M8 12h5"],
  chat: ["M20 11.5a8 8 0 0 1-11.8 7L4 20l1.5-4A8 8 0 1 1 20 11.5z"],
  doc: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5M9 13h6M9 17h4"],
  star: ["M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"],
  alert: ["M10.3 3.9L2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4M12 17h.01"],
  wrench: ["M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"],
  fire: ["M12 22c4 0 7-2.7 7-6.5 0-3.6-2.6-6-4.5-8.5-.4 2-1.6 3.3-3 4C11.5 8 10 5 8.5 2.5 7.6 6 5 8.6 5 13.5 5 18.6 8 22 12 22z"],
  sun: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"],
  calendar: ["M5 5h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M4 10h16M8 3v4M16 3v4"],
  people: ["M9 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z", "M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"],
  mail: ["M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M3 7l9 6 9-6"],
  flow: ["M6 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM18 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z", "M6 8.5V13a3 3 0 0 0 3 3h6.5"],
  chart: ["M3 17l6-6 4 4 8-8", "M15 7h6v6"],
  map: ["M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z", "M9 4v14M15 6v14"],
} as const;
type IconName = keyof typeof ICONS;
function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
