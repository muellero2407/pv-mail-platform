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

interface Todo {
  key: string;
  tone: "red" | "blue" | "green" | "yellow" | "gray";
  icon: string;
  title: string;
  detail?: string;
  action: string;
  href: string;
  perm: Permission;
}

/** Aus den Zählungen eine sortierte Aufgabenliste machen (nur, was die Rolle bearbeiten darf). */
function buildTodos(t: Todos, perms: Permission[]): Todo[] {
  const out: Todo[] = [];
  const s = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;
  if (t.newLeads.count)
    out.push({
      key: "leads",
      tone: "red",
      icon: "📨",
      title: s(t.newLeads.count, "neue Anfrage", "neue Anfragen"),
      detail: t.newLeads.oldest ? `Älteste ${relTime(t.newLeads.oldest)}` : undefined,
      action: "Ansehen",
      href: "#/leads",
      perm: "view",
    });
  if (t.whatsappUnread)
    out.push({ key: "wa", tone: "blue", icon: "💬", title: s(t.whatsappUnread, "WhatsApp-Gespräch ungelesen", "WhatsApp-Gespräche ungelesen"), action: "Antworten", href: "#/whatsapp", perm: "view" });
  if (t.syncProblem)
    out.push({ key: "sync", tone: "red", icon: "⚠️", title: "Photovate-Abgleich mit Fehlern", detail: `Zuletzt ${fmt(t.syncProblem.finished_at ?? t.syncProblem.started_at)}`, action: "Prüfen", href: "#/einstellungen/photovate", perm: "settings" });
  if (t.crmWritesFailed.count)
    out.push({
      key: "crm",
      tone: "red",
      icon: "⚠️",
      title: s(t.crmWritesFailed.count, "Übertragung nach Photovate fehlgeschlagen", "Übertragungen nach Photovate fehlgeschlagen"),
      detail: t.crmWritesFailed.lastError ? `„${t.crmWritesFailed.lastError.slice(0, 120)}“` : "letzte 14 Tage",
      action: "Beheben",
      href: "#/einstellungen/photovate",
      perm: "settings",
    });
  if (t.backupProblem)
    out.push({ key: "backup", tone: "red", icon: "💾", title: "Datensicherung fehlgeschlagen", detail: t.backupProblem.message.slice(0, 120), action: "Prüfen", href: "#/einstellungen/system", perm: "settings" });
  for (const a of t.adAccountErrors)
    out.push({ key: `ads-${a.platform}-${a.name}`, tone: "red", icon: "📉", title: `Werbekonto ${a.name ?? a.platform}: Abruf fehlgeschlagen`, detail: a.last_error.slice(0, 120), action: "Prüfen", href: "#/einstellungen/werbekonten", perm: "settings" });
  if (t.conversionsFailed)
    out.push({ key: "conv", tone: "yellow", icon: "↩️", title: s(t.conversionsFailed, "Conversion nicht zurückgemeldet", "Conversions nicht zurückgemeldet"), detail: "letzte 14 Tage", action: "Ansehen", href: "#/einstellungen/werbekonten", perm: "settings" });
  if (t.hotContacts)
    out.push({ key: "hot", tone: "green", icon: "🔥", title: s(t.hotContacts, "Kontakt ist heiß geworden", "Kontakte sind heiß geworden"), detail: "Viel Interesse in den letzten 7 Tagen – jetzt anrufen?", action: "Liste öffnen", href: "#/kontakte?score=hot", perm: "view" });
  if (t.detractors)
    out.push({ key: "nps", tone: "yellow", icon: "☹️", title: s(t.detractors, "kritische Bewertung", "kritische Bewertungen"), detail: "Zufriedenheitsumfrage, letzte 14 Tage – nachfassen?", action: "Ansehen", href: "#/einstellungen/zufriedenheit", perm: "content.edit" });
  for (const r of t.running)
    out.push({
      key: `run-${r.id}`,
      tone: r.status === "paused" ? "yellow" : "gray",
      icon: r.abTesting ? "🆎" : r.status === "paused" ? "⏸️" : "📤",
      title: r.status === "paused" ? `Newsletter „${r.name}“ ist angehalten` : r.abTesting ? `A/B-Test „${r.name}“ läuft` : `Newsletter „${r.name}“ wird versendet`,
      detail: r.abTesting && r.decideAt ? `Entscheidung ${fmtBerlin(r.decideAt)}` : undefined,
      action: "Ansehen",
      href: `#/newsletter/${r.id}`,
      perm: "content.edit",
    });
  for (const c of t.scheduled)
    out.push({
      key: `sched-${c.id}`,
      tone: "gray",
      icon: "🗓️",
      title: `Newsletter „${c.name}“ geht ${fmtBerlin(c.scheduled_at)} raus`,
      detail: c.recipients_total ? `${num.format(c.recipients_total)} Empfänger` : undefined,
      action: "Ansehen",
      href: `#/newsletter/${c.id}`,
      perm: "content.edit",
    });
  if (t.registrationsReview)
    out.push({ key: "regs", tone: "yellow", icon: "📄", title: s(t.registrationsReview, "Registrierungsbestätigung prüfen", "Registrierungsbestätigungen prüfen"), detail: "Kontakt nicht eindeutig zugeordnet", action: "Prüfen", href: "#/markt/anlagen", perm: "contacts.edit" });
  if (t.plantSuggestions)
    out.push({ key: "plants", tone: "gray", icon: "☀️", title: s(t.plantSuggestions, "Kontakt mit vorgeschlagener PV-Anlage", "Kontakte mit vorgeschlagener PV-Anlage"), detail: "Bei Gelegenheit bestätigen oder ablehnen", action: "Ansehen", href: "#/markt/anlagen", perm: "contacts.edit" });
  return out.filter((x) => perms.includes(x.perm));
}

function greeting(): string {
  const h = Number(new Intl.DateTimeFormat("de-DE", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).formatToParts(new Date()).find((p) => p.type === "hour")?.value ?? 12);
  return h < 11 ? "Guten Morgen" : h < 18 ? "Guten Tag" : "Guten Abend";
}

/** Startseite: „Heute zu tun“, wichtigste Zahlen und was als Nächstes ansteht. */
export function OverviewPage({ account, leadsSince }: { account: Account; leadsSince: string }) {
  const [data, setData] = useState<Overview | null>(null);
  const [todos, setTodos] = useState<Todos | null>(null);
  const [setup, setSetup] = useState<SetupItem[] | null>(null);
  const [tiles, setTiles] = useState<StartTiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const perms = account.permissions;
  const isAdmin = perms.includes("settings");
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

  const list = todos ? buildTodos(todos, perms) : null;
  const setupOpen = setup?.filter((i) => i.state !== "ok") ?? [];
  const firstName = (account.name ?? "").split(" ")[0];
  const today = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" }).format(new Date());

  return (
    <>
      <div className="row" style={{ alignItems: "baseline", gap: 12 }}>
        <h1 style={{ marginBottom: 4 }}>
          {greeting()}
          {firstName ? `, ${firstName}` : ""}
        </h1>
        <span className="muted">{today}</span>
        <span style={{ flex: 1 }} />
        {perms.includes("content.edit") && (
          <a className="button send-button" href="#/newsletter?neu=1">
            + Neuer Newsletter
          </a>
        )}
      </div>
      {error && <p className="msg error">Fehler: {error}</p>}
      <StartTilesView tiles={tiles} data={data} perms={perms} />
      <div className="start-grid" style={{ marginTop: 12 }}>
        <div>
          <section className="card">
            <h2>
              Heute zu tun {list && list.length > 0 && <span className="badge error">{list.length}</span>}
            </h2>
            {!list ? (
              <p>Lade …</p>
            ) : list.length === 0 ? (
              <div className="todo-done">
                <div className="big">✓</div>
                <b>Alles erledigt</b>
                <div className="muted small">Neue Aufgaben erscheinen hier automatisch.</div>
              </div>
            ) : (
              <ul className="todo-list">
                {list.map((t) => (
                  <li key={t.key} className="todo-row">
                    <span className={`todo-icon ${t.tone}`} aria-hidden="true">
                      {t.icon}
                    </span>
                    <div className="todo-text">
                      <b>{t.title}</b>
                      {t.detail && <span className="muted small">{t.detail}</span>}
                    </div>
                    <a className="button small" href={t.href}>
                      {t.action}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div>
          {isAdmin && setupOpen.length > 0 && (
            <section className="card">
              <h2>
                Einrichtung <span className="badge warn">{setupOpen.length} offen</span>
              </h2>
              <ul className="plain small">
                {setupOpen.slice(0, 4).map((i) => (
                  <li key={i.id}>
                    {i.state === "missing" ? "❗" : i.state === "wait" ? "⏳" : "•"} {i.title}
                  </li>
                ))}
                {setupOpen.length > 4 && <li className="muted">… und {setupOpen.length - 4} weitere</li>}
              </ul>
              <a className="button secondary-link" href="#/einstellungen/einrichtung" style={{ marginTop: 8, display: "inline-block" }}>
                Übersicht öffnen
              </a>
            </section>
          )}
          {data && data.campaigns.recent.length > 0 && perms.includes("content.edit") && (
            <section className="card">
              <h2>Zuletzt versendet</h2>
              <ul className="plain">
                {data.campaigns.recent.map((c) => (
                  <li key={c.id}>
                    <a href={`#/newsletter/${c.id}`}>{c.name}</a>
                    <div className="small muted">
                      {fmt(c.sent_at)} · {num.format(c.sent)} zugestellt
                      {c.problems > 0 && ` · ${num.format(c.problems)} unzustellbar`}
                      {c.status !== "sent" && " · läuft noch"}
                    </div>
                    {c.sent > 0 && (
                      <div className="small">
                        Geöffnet <strong>{pct(c.opened ?? 0, c.sent)}</strong> · Geklickt <strong>{pct(c.clicked ?? 0, c.sent)}</strong>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      {!data ? null : (
        <>
          <h2 style={{ marginTop: 8 }}>Auf einen Blick</h2>
          <div className="kpis">
            <a className="kpi" href="#/kontakte">
              <div className="kpi-value">{num.format(data.contacts.subscribed)}</div>
              <div className="kpi-label">Newsletter-Abonnenten</div>
              <div className={`kpi-sub ${data.last7Days.newSubscribers ? "" : "muted"}`}>
                +{num.format(data.last7Days.newSubscribers)} neu in 7 Tagen
                {data.last7Days.unsubscribed > 0 && ` · −${num.format(data.last7Days.unsubscribed)} abgemeldet`}
              </div>
            </a>
            <a className="kpi" href="#/leads">
              <div className="kpi-value">{num.format(data.last7Days.leads)}</div>
              <div className="kpi-label">Anfragen in 7 Tagen</div>
              <div className="kpi-sub muted">Website, Google, Meta</div>
            </a>
            {data.scoring?.enabled && (
              <a className="kpi" href="#/kontakte?score=hot">
                <div className="kpi-value">{num.format(data.scoring.hot)}</div>
                <div className="kpi-label">heiße Kontakte</div>
                <div className="kpi-sub muted">Lead-Score · {num.format(data.scoring.warm)} warm</div>
              </a>
            )}
            {data.survey && (
              <a className="kpi" href="#/einstellungen/zufriedenheit">
                <div className="kpi-value">{data.survey.nps === null ? "–" : `${data.survey.nps > 0 ? "+" : ""}${data.survey.nps}`}</div>
                <div className="kpi-label">Weiterempfehlung (NPS)</div>
                <div className="kpi-sub muted">
                  {num.format(data.survey.total)} Antworten in 90 Tagen{data.survey.detractors ? ` · ${num.format(data.survey.detractors)} kritisch` : ""}
                </div>
              </a>
            )}
            <a className="kpi" href="#/newsletter">
              <div className="kpi-value">{num.format(data.campaigns.drafts)}</div>
              <div className="kpi-label">Newsletter-Entwürfe</div>
              <div className="kpi-sub muted">
                {data.campaigns.scheduled.length ? `${data.campaigns.scheduled.length} geplant` : "keiner geplant"}
                {data.campaigns.sending ? ` · ${data.campaigns.sending} im Versand` : ""}
              </div>
            </a>
            <a className="kpi" href="#/kontakte">
              <div className="kpi-value">{num.format(data.contacts.pending)}</div>
              <div className="kpi-label">Bestätigung ausstehend</div>
              <div className="kpi-sub muted">Anmeldung, Link noch nicht geklickt</div>
            </a>
            <a className="kpi" href="#/kontakte/sperrliste">
              <div className="kpi-value">{num.format(data.suppressions)}</div>
              <div className="kpi-label">auf der Sperrliste</div>
              <div className="kpi-sub muted">bekommen keine E-Mails</div>
            </a>
          </div>

          <p className="hint" style={{ marginTop: 12 }}>
            Photovate-Abgleich: {data.lastSync ? `${fmt(data.lastSync.finished_at ?? data.lastSync.started_at)} (${data.lastSync.status === "success" ? "erfolgreich" : data.lastSync.status === "running" ? "läuft" : "mit Fehlern – siehe Einstellungen"})` : "noch nie"}
          </p>
        </>
      )}
    </>
  );
}

const timeFmt = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
const dayFmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" });
const berlinDay = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d);
/** Kurze Zeitangabe wie im Messenger: heute Uhrzeit, gestern „Gestern“, sonst Datum. */
function shortWhen(iso: string): string {
  const d = new Date(iso);
  const today = berlinDay(new Date());
  const day = berlinDay(d);
  if (day === today) return timeFmt.format(d);
  if (day === berlinDay(new Date(Date.now() - 86_400_000))) return "Gestern";
  return dayFmt.format(d);
}

function initials(name: string): string {
  if (/^\+?[\d\s/-]+$/.test(name.trim())) return "📱";
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase();
}

/** Schnellzugriff oben auf der Startseite: WhatsApp, neueste Anfragen und die wichtigsten Bereiche. */
function StartTilesView({ tiles, data, perms }: { tiles: StartTiles | null; data: Overview | null; perms: Permission[] }) {
  const marketing = perms.includes("content.edit");
  const wa = tiles?.whatsapp;
  const showWa = !!wa && (wa.configured || wa.open > 0 || wa.threads.length > 0);
  const shortcuts: { href: string; icon: string; label: string; sub: string; show: boolean }[] = [
    { href: "#/kontakte", icon: "👥", label: "Kontakte", sub: data ? `${num.format(data.contacts.subscribed)} Abonnenten` : "", show: true },
    {
      href: "#/newsletter",
      icon: "✉️",
      label: "Newsletter",
      sub: data ? `${num.format(data.campaigns.drafts)} Entwürfe${data.campaigns.scheduled.length ? ` · ${data.campaigns.scheduled.length} geplant` : ""}` : "",
      show: marketing,
    },
    { href: "#/automationen", icon: "⚙️", label: "Automationen", sub: tiles ? `${tiles.automationsActive} aktiv` : "", show: marketing },
    { href: "#/werbung", icon: "📈", label: "Werbung", sub: "Google & Meta", show: marketing },
    { href: "#/karte", icon: "🗺️", label: "Karte", sub: "PV-Anlagen", show: true },
  ];
  return (
    <>
      <div className={`start-tiles${showWa ? "" : " single"}`}>
        {showWa && wa && (
          <section className="start-tile wa-tile">
            <a className="start-tile-head" href="#/whatsapp">
              <span className="start-tile-icon wa">
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.8-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.5-.3Z"
                  />
                </svg>
              </span>
              <span className="start-tile-title">WhatsApp</span>
              {wa.unread > 0 && <span className="start-pill red">{wa.unread} ungelesen</span>}
              <span className="start-tile-more">Postfach öffnen ›</span>
            </a>
            <div className="start-tile-stats">
              <a href="#/whatsapp" onClick={() => sessionStorage.setItem("pv.waFilter", "open")}>
                <strong>{wa.open}</strong> offen
              </a>
              <a href="#/whatsapp" onClick={() => sessionStorage.setItem("pv.waFilter", "mine")}>
                <strong>{wa.mine}</strong> mir zugewiesen
              </a>
            </div>
            {wa.threads.length === 0 ? (
              <p className="muted small start-empty">Keine offenen Gespräche.</p>
            ) : (
              <ul className="start-list">
                {wa.threads.map((t) => (
                  <li key={t.id}>
                    <a href={`#/whatsapp/${t.id}`} className={t.unread ? "unread" : ""}>
                      <span className="start-avatar">{initials(t.name)}</span>
                      <span className="start-list-main">
                        <span className="start-list-name">
                          {t.name}
                          {t.mine && <span className="start-tag">Meins</span>}
                        </span>
                        <span className="start-list-sub">{t.preview ?? ""}</span>
                      </span>
                      <span className="start-list-side">
                        <span className="small muted">{shortWhen(t.lastMessageAt)}</span>
                        {t.unread > 0 && <span className="start-count">{t.unread}</span>}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <section className="start-tile lead-tile">
          <a className="start-tile-head" href="#/leads">
            <span className="start-tile-icon lead">📥</span>
            <span className="start-tile-title">Neueste Anfragen</span>
            {tiles && tiles.leadsNew > 0 && <span className="start-pill red">{tiles.leadsNew} neu</span>}
            <span className="start-tile-more">Alle Anfragen ›</span>
          </a>
          <div className="start-tile-stats">
            <a href="#/leads">
              <strong>{data ? num.format(data.last7Days.leads) : "–"}</strong> in 7 Tagen
            </a>
          </div>
          {!tiles ? (
            <p className="muted small start-empty">Lädt …</p>
          ) : tiles.leads.length === 0 ? (
            <p className="muted small start-empty">Noch keine Anfragen.</p>
          ) : (
            <ul className="start-list">
              {tiles.leads.map((l) => (
                <li key={l.id}>
                  <a href={`#/leads?anfrage=${l.id}`} className={l.isNew ? "unread" : ""}>
                    <span className="start-avatar lead">{initials(l.name || "?")}</span>
                    <span className="start-list-main">
                      <span className="start-list-name">
                        {l.name || "(ohne Namen)"}
                        {l.isNew && <span className="start-tag new">neu</span>}
                      </span>
                      <span className="start-list-sub">
                        {[LEAD_SOURCE_LABEL[l.source] ?? l.source, l.formName, l.place].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className="start-list-side">
                      <span className="small muted">{shortWhen(l.receivedAt)}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <div className="start-shortcuts">
        {shortcuts
          .filter((s) => s.show)
          .map((s) => (
            <a key={s.href} className="start-shortcut" href={s.href}>
              <span className="start-shortcut-icon">{s.icon}</span>
              <span>
                <strong>{s.label}</strong>
                {s.sub && <span className="small muted">{s.sub}</span>}
              </span>
            </a>
          ))}
      </div>
    </>
  );
}
