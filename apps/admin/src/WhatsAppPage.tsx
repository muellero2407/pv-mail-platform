/**
 * WhatsApp-Postfach (Phase 7, Etappe 1): Gespräche links, Verlauf rechts, Antworten im 24-Stunden-Fenster.
 * Außerdem: Einrichtungsseite (Einstellungen → WhatsApp) und Kasten im Kontaktfenster.
 */
import { ConsentBar, ConsentSettingsCard, ContactConsent, TemplatesCard, TemplateSendModal } from "./WhatsAppConsent";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, crmApi, whatsappApi, type CrmContactRow, type WaIceBreakerData, type WaIceBreakerItem, type WaFile, type WaCrmState, type WaDeal, type WaMessage, type WaStatus, type WaTeamMember, type WaThread } from "./api";
import { ContactModal } from "./ContactsPage";
import { normalizeWaIceBreakers, withWaSignature } from "@pv/shared";
import { useMyPrefs } from "./myPrefs";

/** Absender über unseren Nachrichten: immer die Firma (Wunsch des Nutzers 2026-12-31), wer geschrieben hat, steht im Tooltip. */
const COMPANY_NAME = "Müller systems GmbH";
const TIME = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
const DATE = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "Europe/Berlin" });
const DAY = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" });
const dayLabel = (iso: string): string => {
  const k = dayKey(iso);
  const now = Date.now();
  if (k === dayKey(new Date(now).toISOString())) return "Heute";
  if (k === dayKey(new Date(now - 86_400_000).toISOString())) return "Gestern";
  return DAY.format(new Date(iso));
};
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

const CRM_ERROR_TEXT: Record<string, string> = {
  disabled: "Die Übertragung ist ausgeschaltet (Einstellungen → Photovate → „WhatsApp-Nachrichten als Notiz“).",
  not_configured: "Photovate ist nicht verbunden.",
  no_contact: "Diesem Gespräch ist kein Kontakt zugeordnet.",
  not_in_crm: "Der zugeordnete Kontakt ist nicht in Photovate.",
  nothing_new: "Die ausgewählten Nachrichten sind schon in Photovate.",
  too_long: "Zu viele Nachrichten auf einmal – bitte weniger auswählen.",
  deal_invalid: "Das gewählte Projekt gehört nicht (mehr) zu diesem Kontakt – bitte neu laden.",
  no_doc_type: "In Photovate gibt es die Dokumentart „Bilder“ nicht.",
  no_bucket: "Der Dateispeicher des Cockpits ist nicht eingerichtet.",
  files_failed: "Die Dateien konnten nicht nach Photovate übertragen werden.",
};

const dealText = (d: WaDeal) =>
  [`Projekt ${d.number ?? "ohne Nummer"}`, d.projectType, d.status, d.archived ? "archiviert" : null].filter(Boolean).join(" · ");

const ERROR_TEXT: Record<string, string> = {
  window_closed: "Das 24-Stunden-Fenster ist geschlossen. Freie Antworten sind erst wieder möglich, wenn die Person schreibt (Vorlagen folgen in der nächsten Ausbaustufe).",
  no_phone: "Für diese Person ist keine Telefonnummer bekannt (nur WhatsApp-Benutzername) – bitte in WhatsApp selbst antworten.",
  suppressed: "Diese Nummer steht auf der Sperrliste für WhatsApp.",
  not_configured: "WhatsApp ist noch nicht eingerichtet (Einstellungen → WhatsApp).",
  text_too_long: "Die Nachricht ist zu lang (höchstens 4.096 Zeichen).",
};

export function threadName(t: Pick<WaThread, "first_name" | "last_name" | "company" | "profile_name" | "wa_phone">): string {
  return [t.first_name, t.last_name].filter(Boolean).join(" ") || t.company || t.profile_name || t.wa_phone || "Unbekannt";
}

function shortTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return dayKey(iso) === dayKey(new Date().toISOString()) ? TIME.format(d) : DATE.format(d);
}

const AVATAR_COLORS = ["#25a35a", "#2f80c2", "#c2532f", "#8e44ad", "#d4a017", "#16a085", "#c0392b", "#5b6475"];

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0]![0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "")).toUpperCase();
}

function Avatar({ seed, name, size = 44 }: { seed: string; name: string; size?: number }) {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const label = /^\+?\d[\d ]*$/.test(name) ? "" : initials(name);
  return (
    <span className="wa-avatar" style={{ width: size, height: size, background: AVATAR_COLORS[h % AVATAR_COLORS.length], fontSize: size * 0.38 }} aria-hidden="true">
      {label || (
        <svg viewBox="0 0 24 24" width={size * 0.55} height={size * 0.55} fill="currentColor">
          <path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.2-8 5v2h16v-2c0-2.8-3.6-5-8-5Z" />
        </svg>
      )}
    </span>
  );
}

/** Häkchen wie im Messenger: grau = gesendet/zugestellt, blau = gelesen. */
function Ticks({ status }: { status: string }) {
  const title = { accepted: "wird gesendet", sent: "gesendet", delivered: "zugestellt", read: "gelesen", failed: "nicht zugestellt" }[status] ?? status;
  if (status === "failed")
    return (
      <span className="wa-ticks failed" title={title}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.8 3.5h1.6v5H7.2v-5Zm0 6.2h1.6v1.6H7.2v-1.6Z" /></svg>
      </span>
    );
  if (status === "accepted")
    return (
      <span className="wa-ticks" title={title}>
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.2 1.4" /></svg>
      </span>
    );
  const double = status === "delivered" || status === "read";
  return (
    <span className={`wa-ticks${status === "read" ? " read" : ""}`} title={title}>
      <svg viewBox="0 0 18 12" width="17" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1.5 6.5 4.8 9.8 11 2.5" />
        {double && <path d="M7.2 9.4l.5.4L14 2.5" />}
      </svg>
    </span>
  );
}

function windowLabel(t: WaThread): string {
  if (!t.windowEndsAt) return "Noch keine Nachricht der Person";
  if (!t.windowOpen) return "24-Stunden-Fenster geschlossen";
  const ms = Date.parse(t.windowEndsAt) - Date.now();
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `Antworten möglich noch ${h > 0 ? `${h} Std. ` : ""}${m} Min.`;
}

/** Kurzname für Kennzeichen: Vorname bzw. Teil vor dem @. */
function memberLabel(email: string | null | undefined, team: WaTeamMember[]): string {
  if (!email) return "";
  const m = team.find((x) => x.email.toLowerCase() === email.toLowerCase());
  return (m?.name?.split(/\s+/)[0] || email.split("@")[0]!) + (m?.awayUntil ? ` (Urlaub bis ${awayDate(m.awayUntil)})` : "");
}

const awayDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });

type WaFilter = "open" | "mine" | "unassigned" | "unread" | "done" | "all";

export function WhatsAppPage({ id }: { id: string | null }) {
  const [chosenBefore] = useState(() => sessionStorage.getItem("pv.waFilter") !== null);
  const [filter, setFilter] = useState<WaFilter>(() => (sessionStorage.getItem("pv.waFilter") as WaFilter) ?? "open");
  const prefs = useMyPrefs();
  // Ohne eigene Wahl in dieser Sitzung: Startfilter aus „Meine Benachrichtigungen“.
  const startApplied = useRef(false);
  useEffect(() => {
    if (!prefs || startApplied.current) return;
    startApplied.current = true;
    if (!chosenBefore && prefs.waStartFilter === "mine") setFilter("mine");
  }, [prefs, chosenBefore]);
  const [team, setTeam] = useState<WaTeamMember[]>([]);
  const [me, setMe] = useState("");
  const [mineOpen, setMineOpen] = useState(0);
  const [q, setQ] = useState("");
  const [threads, setThreads] = useState<WaThread[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    whatsappApi
      .threads(filter, q)
      .then((r) => {
        setThreads(r.threads);
        setConfigured(r.configured);
        setTeam(r.team ?? []);
        setMe(r.me ?? "");
        setMineOpen(r.mineOpen ?? 0);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [filter, q]);

  useEffect(() => {
    sessionStorage.setItem("pv.waFilter", filter);
    const t = setTimeout(load, q ? 350 : 0);
    const iv = setInterval(load, 15_000);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, [load, filter, q]);

  return (
    <div className={`wa-page${id ? " has-chat" : ""}`}>
      <aside className="wa-list card">
        <div className="row" style={{ alignItems: "center", marginBottom: 8 }}>
          <h1 style={{ margin: 0, flex: 1, fontSize: "1.4rem" }}>WhatsApp</h1>
        </div>
        {!configured && (
          <p className="msg warn small">
            Noch nicht eingerichtet – <a href="#/einstellungen/whatsapp">Einstellungen → WhatsApp</a>.
          </p>
        )}
        <div className="ctl-filters">
          {(
            [
              ["open", "Offen"],
              ["mine", mineOpen ? `Meine (${mineOpen})` : "Meine"],
              ["unassigned", "Ohne Zuständige"],
              ["unread", "Ungelesen"],
              ["done", "Erledigt"],
              ["all", "Alle"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" className={`ctl-filter${filter === k ? " active" : ""}`} onClick={() => setFilter(k)}>
              {l}
            </button>
          ))}
        </div>
        <input type="search" placeholder="Name oder Nummer suchen …" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%", marginBottom: 8 }} />
        {error && <p className="msg error">{error}</p>}
        {threads && threads.length === 0 && <p className="small muted">Keine Gespräche{filter !== "all" ? " in dieser Ansicht" : ""}.</p>}
        <ul className="wa-threads">
          {threads?.map((t) => (
            <li key={t.id}>
              <a href={`#/whatsapp/${t.id}`} className={`wa-thread${t.id === id ? " active" : ""}${t.unread ? " unread" : ""}${t.status === "done" ? " done" : ""}`}>
                <Avatar seed={t.id} name={threadName(t)} />
                <span className="wa-thread-text">
                  <span className="wa-thread-top">
                    <strong>{threadName(t)}</strong>
                    <span className="wa-thread-time">{shortTime(t.last_message_at)}</span>
                  </span>
                  <span className="wa-thread-bottom">
                    <span className="wa-preview">{t.last_preview ?? ""}</span>
                    {t.unread > 0 && <span className="wa-unread">{t.unread}</span>}
                  </span>
                  {(t.topic || !t.contact_id || t.status === "done" || t.assigned_to) && (
                    <span className="wa-thread-tags">
                      {t.assigned_to && (
                        <span className={`wa-tag assignee${t.assigned_to === me ? " me" : ""}`} title={`Zuständig: ${t.assigned_to}`}>
                          👤 {t.assigned_to === me ? "Ich" : memberLabel(t.assigned_to, team)}
                        </span>
                      )}
                      {t.topic && <span className="wa-tag">💬 {t.topic}</span>}
                      {!t.contact_id && <span className="wa-tag muted">kein Kontakt</span>}
                      {t.status === "done" && <span className="wa-tag done">✓ erledigt</span>}
                    </span>
                  )}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <section className="wa-chat card">
        {id ? (
          <ChatView id={id} onChanged={load} key={id} team={team} me={me} />
        ) : (
          <div className="wa-empty">
            <svg viewBox="0 0 64 64" width="72" height="72" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round">
              <path d="M32 8C18.7 8 8 17.6 8 29.5c0 6.3 3 12 7.9 15.9L13 56l11.3-6.1c2.4.7 5 1.1 7.7 1.1 13.3 0 24-9.6 24-21.5S45.3 8 32 8Z" />
              <path d="M22 27h20M22 35h12" strokeLinecap="round" />
            </svg>
            <strong>Gespräch auswählen</strong>
            <span className="small muted">Links ein Gespräch antippen, um den Verlauf zu sehen und zu antworten.</span>
          </div>
        )}
      </section>
    </div>
  );
}

function ChatView({ id, onChanged, team, me }: { id: string; onChanged: () => void; team: WaTeamMember[]; me: string }) {
  const [thread, setThread] = useState<WaThread | null>(null);
  const [messages, setMessages] = useState<WaMessage[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contactOpen, setContactOpen] = useState(false);
  const [assign, setAssign] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [crm, setCrm] = useState<WaCrmState | null>(null);
  /** Auswahl für „Nach Photovate“ (null = Auswahl nicht aktiv). */
  const [pick, setPick] = useState<Set<string> | null>(null);
  const [crmBusy, setCrmBusy] = useState(false);
  const [crmMsg, setCrmMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [dealId, setDealId] = useState("");
  const prefs = useMyPrefs();
  const [sign, setSign] = useState<boolean | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const signature = prefs?.waSignature ?? "";
  const signOn = Boolean(signature) && (sign ?? prefs?.waSignatureAuto ?? false);
  /** Am Handy sind Kontakt, Zuständigkeit, Einwilligung und Aktionen eingeklappt, damit mehr vom Verlauf zu sehen ist. */
  const [details, setDetails] = useState(false);
  const [template, setTemplate] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const count = useRef(0);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const load = useCallback(
    (first = false) =>
      whatsappApi
        .thread(id)
        .then((r) => {
          setThread(r.thread);
          setMessages(r.messages);
          setCanDelete(!!r.canDelete);
          setCrm(r.crm ?? null);
          const active = (r.crm?.deals ?? []).filter((d) => !d.archived);
          setDealId((cur) => (cur && r.crm?.deals?.some((d) => d.id === cur) ? cur : active.length === 1 ? active[0]!.id : ""));
          if (first) onChanged();
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))),
    [id, onChanged],
  );

  useEffect(() => {
    setPick(null);
    setCrmMsg(null);
  }, [id]);

  useEffect(() => {
    void load(true);
    const iv = setInterval(() => void load(), 10_000);
    return () => clearInterval(iv);
  }, [load]);

  useEffect(() => {
    // Nur den Verlauf nach unten rollen, nicht die ganze Seite (sonst springt sie am Handy).
    const box = bottom.current?.parentElement;
    if (box && messages.length !== count.current) box.scrollTop = box.scrollHeight;
    count.current = messages.length;
  }, [messages]);

  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await whatsappApi.reply(id, signOn ? withWaSignature(text, signature) : text);
      setText("");
      await load();
      onChanged();
    } catch (e) {
      const code = e instanceof ApiError ? e.message : "";
      setError(ERROR_TEXT[code] ?? (e instanceof ApiError && e.detail ? `WhatsApp meldet: ${e.detail}` : e instanceof Error ? e.message : String(e)));
      await load();
    } finally {
      setBusy(false);
    }
  };

  const assignTo = async (to: string | null) => {
    setError(null);
    try {
      await whatsappApi.update(id, { assignedTo: to });
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const setStatus = async (status: "open" | "done") => {
    await whatsappApi.update(id, { status });
    await load();
    onChanged();
  };

  const fileOpen = (m: WaMessage) => !!m.mediaKind && m.media_status === "stored" && m.crm_doc_status !== "done" && m.crm_doc_status !== "pending";
  const transferable = (m: WaMessage) => (m.crm_status !== "done" && m.crm_status !== "pending") || (fileOpen(m) && !!crm?.deals?.length);
  const togglePick = (mid: string) =>
    setPick((p) => {
      if (!p) return p;
      const n = new Set(p);
      if (n.has(mid)) n.delete(mid);
      else n.add(mid);
      return n;
    });
  const transfer = async () => {
    if (!pick?.size) return;
    setCrmBusy(true);
    setCrmMsg(null);
    try {
      const r = await whatsappApi.crmNote(id, [...pick], pickedFiles ? dealId || null : null);
      const notes = r.writes.length;
      const parts: string[] = [];
      if (r.messages) parts.push(`${r.messages} Nachricht(en) als ${notes === 1 ? "Notiz" : `${notes} Notizen`}`);
      if (r.files?.done) parts.push(`${r.files.done} Datei(en) unter „${crm?.docType ?? "Bilder"}“ an ${dealText(r.files.deal)}`);
      const noteErr = r.writes.find((w) => w.status !== "done")?.last_error;
      const fileErr = r.files?.failed[0]?.error;
      setCrmMsg(
        r.ok
          ? {
              kind: "ok",
              text: `✓ In Photovate gespeichert: ${parts.join(" und ") || "nichts Neues"}.${r.files?.remaining ? ` ${r.files.remaining} weitere Datei(en) bitte noch einmal übertragen.` : ""}`,
            }
          : {
              kind: "error",
              text: `Photovate hat nicht alles angenommen: ${fileErr ?? noteErr ?? "unbekannter Fehler"}.${parts.length ? ` Gespeichert: ${parts.join(" und ")}.` : ""} Sie können es gleich noch einmal versuchen.`,
            },
      );
      setPick(null);
      await load();
    } catch (e) {
      const code = e instanceof ApiError ? e.message : "";
      setCrmMsg({ kind: "error", text: CRM_ERROR_TEXT[code] ?? (e instanceof Error ? e.message : String(e)) });
    } finally {
      setCrmBusy(false);
    }
  };
  const hasFiles = messages.some((m) => m.mediaKind && m.media_status === "stored");
  const pickedFiles = pick ? messages.filter((m) => pick.has(m.id) && fileOpen(m)).length : 0;
  const deals = crm?.deals ?? [];

  if (!thread) return error ? <p className="msg error">{error}</p> : <p>Lade …</p>;

  let lastDay = "";
  return (
    <div className={`wa-chat-inner${details ? " details-open" : ""}${thread.windowOpen ? "" : " window-closed"}`}>
      <div className="wa-chat-head">
        <a href="#/whatsapp" className="wa-back" aria-label="Zurück zur Liste">
          ‹
        </a>
        <Avatar seed={thread.id} name={threadName(thread)} size={42} />
        <div className="wa-head-main">
          <h2>{threadName(thread)}</h2>
          <div className="wa-head-sub">
            {thread.consent_status === "granted" ? "✓ eingewilligt" : thread.consent_status === "requested" ? "Einwilligung angefragt" : thread.consent_status ? "Einwilligung widerrufen" : "keine Einwilligung"}
            {" · "}
            {thread.contact_id ? (thread.assigned_to ? memberLabel(thread.assigned_to, team) : "niemand zuständig") : "kein Kontakt"}
          </div>
          <div className="small muted">
            {thread.wa_phone ?? "ohne Telefonnummer"}
            {thread.profile_name && thread.profile_name !== threadName(thread) ? ` · WhatsApp-Name: ${thread.profile_name}` : ""}
          </div>
          <div className="small wa-head-contact">
            {thread.contact_id ? (
              <>
                Kontakt:{" "}
                <button type="button" className="linklike" onClick={() => setContactOpen(true)}>
                  {[thread.first_name, thread.last_name].filter(Boolean).join(" ") || thread.company || thread.email || "öffnen"}
                </button>{" "}
                ·{" "}
                <button type="button" className="linklike" onClick={() => setAssign(true)}>
                  ändern
                </button>
              </>
            ) : (
              <>
                <span className="muted">Kein Kontakt zugeordnet · </span>
                <button type="button" className="linklike" onClick={() => setAssign(true)}>
                  Kontakt zuordnen
                </button>
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          className="secondary wa-details-toggle"
          aria-expanded={details}
          aria-label={details ? "Details ausblenden" : "Details und Aktionen anzeigen"}
          onClick={() => setDetails((o) => !o)}
        >
          {details ? "✕" : "⋯"}
        </button>
        <div className="wa-head-actions">
        <AssignPicker current={thread.assigned_to ?? null} team={team} me={me} onPick={(to) => void assignTo(to)} />
        {crm?.enabled && crm.configured && (
          <button
            type="button"
            className={`secondary${pick ? " on" : ""}`}
            disabled={!crm.target}
            title={
              crm.target
                ? "Nachrichten auswählen und als Notiz am Photovate-Kontakt speichern, Bilder und Dateien am Projekt ablegen"
                : thread.contact_id
                  ? "Der zugeordnete Kontakt ist nicht in Photovate."
                  : "Zuerst einen Kontakt zuordnen."
            }
            onClick={() => {
              setCrmMsg(null);
              setPick((p) => (p ? null : new Set()));
              setDetails(false);
            }}
          >
            ↗ Photovate
          </button>
        )}
        {hasFiles && (
          <a className="button secondary-link wa-zip" href={whatsappApi.filesZipUrl(thread.id)} title="Alle Dateien dieses Gesprächs als ZIP herunterladen (Dateinamen mit Name, Datum und Uhrzeit)">
            ⤓ Dateien
          </a>
        )}
        {thread.status === "open" ? (
          <button type="button" className="secondary" onClick={() => void setStatus("done")}>
            ✓ Erledigt
          </button>
        ) : (
          <button type="button" className="secondary" onClick={() => void setStatus("open")}>
            Wieder öffnen
          </button>
        )}
        {canDelete && (
          <button type="button" className="secondary wa-delete" title="Verlauf löschen (nur Administratoren)" onClick={() => setConfirmDelete(true)}>
            🗑
          </button>
        )}
        </div>
      </div>
      {confirmDelete && (
        <DeleteThreadModal
          name={threadName(thread)}
          count={messages.length}
          granted={thread.consent_status === "granted"}
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            await whatsappApi.deleteThread(id);
            setConfirmDelete(false);
            onChanged();
            window.location.hash = "#/whatsapp";
          }}
        />
      )}
      <ConsentBar
        thread={thread}
        onChanged={() => {
          void load();
          onChanged();
        }}
      />
      {assign && (
        <AssignContact
          current={thread.contact_id}
          onClose={() => setAssign(false)}
          onPick={async (cid) => {
            await whatsappApi.update(id, { contactId: cid });
            setAssign(false);
            await load();
            onChanged();
          }}
        />
      )}
      <div className="wa-messages">
        {messages.length === 0 && <div className="wa-notice">Noch keine Nachrichten.</div>}
        {messages.map((m, i) => {
          const k = dayKey(m.created_at);
          const showDay = k !== lastDay;
          lastDay = k;
          const prev = messages[i - 1];
          // Wie im Messenger: aufeinanderfolgende Nachrichten derselben Seite rücken zusammen, nur die erste hat den „Schnabel“.
          const first = showDay || !prev || prev.direction !== m.direction || Date.parse(m.created_at) - Date.parse(prev.created_at) > 5 * 60_000;
          return (
            <div key={m.id} className="wa-row-wrap">
              {showDay && (
                <div className="wa-day">
                  <span>{dayLabel(m.created_at)}</span>
                </div>
              )}
              <div
                className={`wa-row ${m.direction}${first ? " first" : ""}${pick ? " picking" : ""}${pick?.has(m.id) ? " picked" : ""}`}
                onClick={pick && transferable(m) ? () => togglePick(m.id) : undefined}
              >
                {pick && (
                  <label className="wa-pick" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={pick.has(m.id)}
                      disabled={!transferable(m)}
                      onChange={() => togglePick(m.id)}
                      aria-label="Nachricht für Photovate auswählen"
                    />
                  </label>
                )}
                <div className={`wa-bubble ${m.direction}${m.status === "failed" ? " failed" : ""}${first ? " tail" : ""}`}>
                  {first && m.direction === "out" && (
                    <div className="wa-by" title={m.sent_by && m.sent_by !== "automatisch" ? `Geschrieben von ${memberLabel(m.sent_by, team)}` : undefined}>
                      {COMPANY_NAME}
                      {m.sent_by === "automatisch" && " · 🤖 automatisch"}
                    </div>
                  )}
                  {m.mediaKind && m.media_status === "stored" ? (
                    <>
                      <WaMediaView m={m} threadId={thread.id} />
                      {mediaCaption(m.body) && mediaCaption(m.body) !== m.media_filename && <span className="wa-body">{mediaCaption(m.body)}</span>}
                    </>
                  ) : (
                    <span className="wa-body">{m.body}</span>
                  )}
                  {m.mediaNote && <div className="wa-media-note">{m.mediaNote}</div>}
                  <span className="wa-meta">
                    {canDelete && (
                      <button
                        type="button"
                        className="wa-msg-delete"
                        title="Nachricht im Cockpit löschen (nur Administratoren)"
                        aria-label="Nachricht löschen"
                        onClick={() => {
                          if (!window.confirm("Diese Nachricht im Cockpit endgültig löschen (samt Datei)? Beim Kunden bleibt sie erhalten.")) return;
                          whatsappApi
                            .deleteMessage(id, m.id)
                            .then(() => load())
                            .then(() => onChanged())
                            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
                        }}
                      >
                        🗑
                      </button>
                    )}
                    {m.crm_doc_status && (
                      <span
                        className={`wa-crm-mark ${m.crm_doc_status}`}
                        title={
                          m.crm_doc_status === "done"
                            ? "Datei liegt in Photovate am Projekt"
                            : m.crm_doc_status === "pending"
                              ? "Datei wird nach Photovate übertragen …"
                              : `Datei nicht in Photovate abgelegt${m.crm_doc_error ? `: ${m.crm_doc_error}` : ""} – erneut auswählen`
                        }
                      >
                        {m.crm_doc_status === "done" ? "📎✓" : m.crm_doc_status === "pending" ? "📎…" : "📎!"}
                      </span>
                    )}
                    {m.crm_status && m.crm_status !== "cancelled" && m.crm_status !== "skipped" && (
                      <span
                        className={`wa-crm-mark ${m.crm_status}`}
                        title={
                          m.crm_status === "done"
                            ? `In Photovate als Notiz gespeichert${m.crm_done_at ? ` (${new Date(m.crm_done_at).toLocaleString("de-DE")})` : ""}`
                            : m.crm_status === "pending"
                              ? "Wird nach Photovate übertragen …"
                              : "Übertragung nach Photovate fehlgeschlagen – erneut auswählen"
                        }
                      >
                        {m.crm_status === "done" ? "P✓" : m.crm_status === "pending" ? "P…" : "P!"}
                      </span>
                    )}
                    {TIME.format(new Date(m.created_at))}
                    {m.direction === "out" && <Ticks status={m.status} />}
                  </span>
                  {m.status === "failed" && <div className="wa-error">⚠ {m.errorHint ?? m.error_title ?? "Nicht zugestellt"}</div>}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      {crmMsg && !pick && (
        <div className={`wa-crm-msg ${crmMsg.kind}`}>
          {crmMsg.text}
          <button type="button" className="linklike" onClick={() => setCrmMsg(null)} aria-label="Hinweis schließen">
            ✕
          </button>
        </div>
      )}
      {pick ? (
        <div className="wa-pickbar">
          <div className="wa-pickbar-text">
            <strong>{pick.size}</strong> ausgewählt
            <span className="small muted wa-pick-hint"> · Nachrichten antippen; schon übertragene sind mit „P✓“ bzw. „📎✓“ markiert</span>
          </div>
          {pickedFiles > 0 && (
            <div className="wa-pick-deal">
              {deals.length ? (
                <label>
                  <span className="small">
                    {pickedFiles} Datei(en) ablegen unter „{crm?.docType ?? "Bilder"}“ am Projekt:
                  </span>
                  <select value={dealId} onChange={(e) => setDealId(e.target.value)}>
                    <option value="">– nicht ablegen, nur in der Notiz nennen –</option>
                    {deals.map((d) => (
                      <option key={d.id} value={d.id}>
                        {dealText(d)}
                      </option>
                    ))}
                  </select>
                  {!dealId && deals.length > 1 && <span className="small wa-pick-warn">Bitte Projekt wählen, sonst bleiben die Dateien nur im Cockpit.</span>}
                </label>
              ) : (
                <span className="small muted">Kein Photovate-Projekt zu diesem Kontakt – Dateien bleiben im Cockpit (⤓ Dateien) und werden in der Notiz genannt.</span>
              )}
            </div>
          )}
          <div className="row" style={{ margin: 0 }}>
            <button
              type="button"
              className="secondary"
              onClick={() => setPick(new Set(messages.filter(transferable).map((m) => m.id)))}
              disabled={!messages.some(transferable)}
            >
              Alle noch nicht übertragenen
            </button>
            <button type="button" className="secondary" onClick={() => setPick(null)}>
              Abbrechen
            </button>
            <button type="button" onClick={() => void transfer()} disabled={!pick.size || crmBusy}>
              {crmBusy ? "Wird übertragen …" : pickedFiles && dealId ? "Nach Photovate übertragen" : "Als Notiz nach Photovate"}
            </button>
          </div>
        </div>
      ) : (
      <div className="wa-compose">
        <div className={`wa-window${thread.windowOpen ? "" : " closed"}`}>
          {thread.windowOpen ? "🕒 " : "🔒 "}
          {windowLabel(thread)}
          {!thread.windowOpen && thread.consent_status === "granted" && (
            <button type="button" className="linklike wa-window-template" onClick={() => setTemplate(true)}>
              📨 Vorlage senden
            </button>
          )}
        </div>
        {error && <p className="msg error small" style={{ margin: "0 0 8px" }}>{error}</p>}
        {quickOpen && (prefs?.waQuickReplies.length ?? 0) > 0 && (
          <div className="wa-quick">
            {prefs!.waQuickReplies.map((q, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  const filled = q.replace(/\{vorname\}/g, thread.first_name ?? "").replace(/ +,/g, ",").replace(/ {2,}/g, " ");
                  setText((t) => (t.trim() ? `${t.trimEnd()}\n${filled}` : filled));
                  setQuickOpen(false);
                  input.current?.focus();
                }}
              >
                {q}
              </button>
            ))}
          </div>
        )}
        <div className="wa-compose-row">
          {(prefs?.waQuickReplies.length ?? 0) > 0 && (
            <button type="button" className={`wa-quick-btn${quickOpen ? " on" : ""}`} onClick={() => setQuickOpen((o) => !o)} disabled={!thread.windowOpen} title="Schnellantwort einfügen" aria-label="Schnellantworten">
              ⚡
            </button>
          )}
          <textarea
            ref={input}
            rows={1}
            value={text}
            disabled={!thread.windowOpen || busy}
            placeholder={thread.windowOpen ? "Nachricht schreiben" : "Freie Antworten nur innerhalb von 24 Stunden nach der letzten Nachricht der Person."}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
            }}
            maxLength={4096}
            aria-label="Nachricht"
          />
          <button type="button" className="wa-send" onClick={() => void send()} disabled={!thread.windowOpen || busy || !text.trim()} aria-label="Senden" title="Senden (Strg+Enter)">
            {busy ? (
              <span className="wa-spinner" />
            ) : (
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" /></svg>
            )}
          </button>
        </div>
        <div className="wa-hint">
          Strg+Enter sendet · höchstens 4.096 Zeichen
          {signature && (
            <label className="wa-sign">
              <input type="checkbox" checked={signOn} onChange={(e) => setSign(e.target.checked)} /> Unterschrift „– {signature}“ anhängen
            </label>
          )}
        </div>
      </div>
      )}
      {template && (
        <TemplateSendModal
          target={{ threadId: thread.id }}
          contactId={thread.contact_id}
          onClose={() => setTemplate(false)}
          onSent={() => {
            void load();
            onChanged();
          }}
        />
      )}
      {contactOpen && thread.contact_id && <ContactModal id={thread.contact_id} onClose={() => setContactOpen(false)} />}
    </div>
  );
}

function DeleteThreadModal({ name, count, granted, onClose, onConfirm }: { name: string; count: number; granted: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Verlauf löschen">
        <h2>Verlauf mit {name} löschen?</h2>
        <p className="small">
          Alle {count} Nachrichten und die zugehörigen Bilder, Sprachnachrichten und Dokumente werden im Cockpit <b>endgültig gelöscht</b>. Das lässt sich nicht rückgängig
          machen.
        </p>
        <ul className="small muted">
          <li>Beim Kunden bleibt der Chat in WhatsApp erhalten.</li>
          <li>Schreibt die Person erneut, beginnt ein neues Gespräch.</li>
          <li>Die WhatsApp-Sperrliste und der Einwilligungsverlauf am Kontakt bleiben als Nachweis bestehen.</li>
          {granted && <li>Die Einwilligung hängt am Gespräch: Ohne Kontakt-Zuordnung ist sie danach nur noch im Protokoll zu finden – für Vorlagen erneut vermerken.</li>}
        </ul>
        <label className="check">
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
          <span>Ja, Verlauf endgültig löschen.</span>
        </label>
        {err && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button
            type="button"
            className="danger"
            disabled={!ok || busy}
            onClick={() => {
              setBusy(true);
              setErr(null);
              onConfirm().catch((e: unknown) => {
                setErr(e instanceof Error ? e.message : String(e));
                setBusy(false);
              });
            }}
          >
            {busy ? "Löscht …" : "Endgültig löschen"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AssignPicker({ current, team, me, onPick }: { current: string | null; team: WaTeamMember[]; me: string; onPick: (to: string | null) => void }) {
  const known = !current || team.some((m) => m.email.toLowerCase() === current.toLowerCase());
  return (
    <div className="wa-assignee">
      <label>
        <span>Zuständig</span>
        <select value={current ?? ""} onChange={(e) => onPick(e.target.value || null)} title="Wer kümmert sich um dieses Gespräch? Die Person bekommt eine E-Mail.">
          <option value="">– niemand –</option>
          {team.map((m) => (
            <option key={m.email} value={m.email}>
              {m.name || m.email}
              {m.email.toLowerCase() === me ? " (ich)" : ""}
              {m.awayUntil ? ` – im Urlaub bis ${awayDate(m.awayUntil)}` : ""}
            </option>
          ))}
          {!known && current && <option value={current}>{current} (nicht mehr im Team)</option>}
        </select>
      </label>
      {current !== me && team.some((m) => m.email.toLowerCase() === me) && (
        <button type="button" className="linklike small" onClick={() => onPick(me)}>
          Mir zuweisen
        </button>
      )}
    </div>
  );
}

function AssignContact({ current, onPick, onClose }: { current: string | null; onPick: (id: string | null) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<CrmContactRow[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      crmApi
        .contacts({ q: q.trim() })
        .then((r) => setItems(r.items.slice(0, 10)))
        .catch(() => setItems([]));
    }, 350);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="wa-assign">
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <input autoFocus type="search" placeholder="Kontakt suchen (Name, E-Mail, Telefon) …" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        {current && (
          <button type="button" className="secondary" onClick={() => onPick(null)}>
            Zuordnung lösen
          </button>
        )}
        <button type="button" className="secondary" onClick={onClose}>
          Abbrechen
        </button>
      </div>
      <ul className="timeline" style={{ marginTop: 6 }}>
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" className="linklike" onClick={() => onPick(c.id)}>
              {[c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || c.email}
            </button>
            <span className="small muted"> {[c.email, c.phone, c.postal_code].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Kasten im Kontaktfenster: Gespräche dieses Kontakts. */
export function WhatsAppBox({ contactId }: { contactId: string }) {
  const [threads, setThreads] = useState<WaThread[]>([]);
  const [files, setFiles] = useState<WaFile[]>([]);
  const [zoom, setZoom] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [history, setHistory] = useState<{ action: string; method: string | null; source: string | null; occurred_at: string }[]>([]);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    whatsappApi
      .contact(contactId)
      .then((r) => {
        setThreads(r.threads);
        setFiles(r.files ?? []);
        setPhone(r.phone ?? null);
        setHistory(r.consentHistory ?? []);
      })
      .catch(() => setThreads([]));
  }, [contactId, rev]);
  if (!threads.length && !phone) return null;
  return (
    <>
      <h3 className="contact-section">WhatsApp</h3>
      <ContactConsent contactId={contactId} phone={phone} threads={threads} history={history} onChanged={() => setRev((n) => n + 1)} />
      <ul className="timeline">
        {threads.map((t) => (
          <li key={t.id}>
            <a href={`#/whatsapp/${t.id}`}>Gespräch öffnen</a>
            <span className="small muted">
              {" "}
              · {t.wa_phone ?? "ohne Nummer"} · zuletzt {shortTime(t.last_message_at)}
              {t.unread ? ` · ${t.unread} ungelesen` : ""}
              {t.windowOpen ? " · Antworten möglich" : ""}
            </span>
          </li>
        ))}
      </ul>
      {files.length > 0 && (
        <>
          <div className="small muted" style={{ margin: "8px 0 4px" }}>
            Dateien aus WhatsApp ({files.length})
          </div>
          <div className="wa-files">
            {files.map((f) =>
              f.mediaKind === "image" ? (
                <button key={f.id} type="button" className="wa-file-thumb" title={`${mediaCaption(f.body) ?? "Bild"} · ${shortTime(f.created_at)}`} onClick={() => setZoom(f.id)}>
                  <img src={whatsappApi.mediaUrl(f.id)} alt={mediaCaption(f.body) ?? "Bild aus WhatsApp"} loading="lazy" />
                </button>
              ) : (
                <a key={f.id} className="wa-file-chip" href={whatsappApi.mediaUrl(f.id, f.mediaKind === "document" && f.media_mime !== "application/pdf")} target="_blank" rel="noopener">
                  <span>{f.mediaKind === "video" ? "🎬" : f.mediaKind === "audio" ? "🎤" : "📄"}</span>
                  <span className="wa-file-name">{f.media_filename ?? mediaCaption(f.body) ?? KIND_LABEL[f.mediaKind ?? "document"]}</span>
                  <span className="small muted">{shortTime(f.created_at)}</span>
                </a>
              ),
            )}
          </div>
        </>
      )}
      {zoom && <Lightbox src={whatsappApi.mediaUrl(zoom)} downloadHref={whatsappApi.mediaUrl(zoom, true)} onClose={() => setZoom(null)} />}
    </>
  );
}

const KIND_LABEL: Record<string, string> = { image: "Bild", video: "Video", audio: "Sprachnachricht", document: "Dokument" };

/** Beschriftung ohne die automatische Vorsilbe („📷 Bild: …“). */
function mediaCaption(body: string | null): string | null {
  if (!body) return null;
  const rest = body.replace(/^(📷 Bild|🎬 Video|🎤 Sprachnachricht|📄 Dokument|Sticker)(:\s*)?/u, "").trim();
  return rest || null;
}

function fmtSize(n: number | null | undefined): string {
  if (!n) return "";
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

function Lightbox({ src, downloadHref, onClose }: { src: string; downloadHref: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="wa-lightbox" role="dialog" aria-label="Bild ansehen" onClick={onClose}>
      <img src={src} alt="" onClick={(e) => e.stopPropagation()} />
      <div className="wa-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <a className="button secondary" href={downloadHref}>
          Herunterladen
        </a>
        <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
      </div>
    </div>
  );
}

/** Anhang in der Sprechblase: Bild (vergrößerbar), Video/Audio mit Abspielknopf, Dokument als Karte. */
function WaMediaView({ m, threadId }: { m: WaMessage; threadId: string }) {
  const [zoom, setZoom] = useState(false);
  const [reg, setReg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const src = whatsappApi.mediaUrl(m.id);
  if (m.mediaKind === "image")
    return (
      <>
        <button type="button" className="wa-media-img" onClick={() => setZoom(true)} title="Vergrößern">
          <img src={src} alt={mediaCaption(m.body) ?? "Bild aus WhatsApp"} loading="lazy" />
        </button>
        {zoom && <Lightbox src={src} downloadHref={whatsappApi.mediaUrl(m.id, true)} onClose={() => setZoom(false)} />}
      </>
    );
  if (m.mediaKind === "video") return <video className="wa-media-video" src={src} controls preload="metadata" />;
  if (m.mediaKind === "audio") return <audio className="wa-media-audio" src={src} controls preload="metadata" />;
  const isPdf = m.media_mime === "application/pdf";
  const name = m.media_filename ?? mediaCaption(m.body) ?? "Dokument";
  const readReg = async () => {
    setBusy(true);
    setReg(null);
    try {
      const r = await whatsappApi.readRegistration(threadId, m.id);
      setReg(
        r.status === "linked"
          ? `✓ Registrierung ${r.registration.see} eingelesen und dem Kontakt zugeordnet.`
          : `✓ Registrierung ${r.registration.see} eingelesen – bitte unter Markt → PV-Anlagen zuordnen.`,
      );
    } catch (e) {
      const code = e instanceof ApiError ? e.message : "";
      setReg(code === "not_registration" ? "Das ist keine Registrierungsbestätigung aus dem Marktstammdatenregister." : code === "pdf_unreadable" ? "Die PDF konnte nicht gelesen werden." : "✗ Einlesen fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wa-media-doc">
      <a href={whatsappApi.mediaUrl(m.id, !isPdf)} target="_blank" rel="noopener" className="wa-media-doc-main">
        <span className="wa-media-doc-icon">{isPdf ? "PDF" : "📄"}</span>
        <span className="wa-media-doc-text">
          <span className="wa-media-doc-name">{name}</span>
          <span className="small muted">
            {fmtSize(m.media_size)} · {isPdf ? "öffnen" : "herunterladen"}
          </span>
        </span>
      </a>
      {isPdf && m.direction === "in" && (
        <button type="button" className="link small" disabled={busy} onClick={() => void readReg()}>
          {busy ? "Lese …" : "Als MaStR-Registrierungsbestätigung einlesen"}
        </button>
      )}
      {reg && <div className="small">{reg}</div>}
    </div>
  );
}

/** Einstellungen → WhatsApp: Einrichtung Schritt für Schritt und Verbindungsprüfung. */
export function WhatsAppSettings() {
  const [status, setStatus] = useState<WaStatus | null>(null);
  const [test, setTest] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ key: string; label: string; ok: boolean | null; detail: string }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    whatsappApi.status().then(setStatus).catch(() => setStatus(null));
  }, []);
  const runTest = async () => {
    setBusy(true);
    setTest(null);
    setChecks([]);
    try {
      const r = await whatsappApi.test();
      setChecks(r.checks ?? []);
      setTest(r.ok ? `✓ Verbindung in Ordnung – ${r.templates ?? 0} Vorlage(n), davon ${r.approved ?? 0} freigegeben.` : "✗ Noch nicht alles in Ordnung:");
    } catch (e) {
      setTest(`✗ ${e instanceof ApiError && e.detail ? e.detail : e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const subscribe = async () => {
    if (
      !window.confirm(
        "Unsere App beim WhatsApp-Konto anmelden? Danach schickt Meta eingehende Nachrichten zusätzlich an das Cockpit. Superchat bleibt angemeldet. Es wird nichts versendet und es entstehen keine Kosten.",
      )
    )
      return;
    setBusy(true);
    try {
      await whatsappApi.subscribe();
    } catch (e) {
      setTest(`✗ ${e instanceof ApiError && e.detail ? e.detail : e instanceof Error ? e.message : String(e)}`);
      setBusy(false);
      return;
    }
    setBusy(false);
    await runTest();
  };
  return (
    <>
      <h1>WhatsApp</h1>
      <p className="muted">
        Chat-Postfach über die offizielle WhatsApp Cloud API von Meta. Kunden schreiben an Ihre Firmennummer, das Team antwortet im Cockpit unter{" "}
        <a href="#/whatsapp">WhatsApp</a>. Freie Antworten sind bis 24 Stunden nach der letzten Kundennachricht möglich und kosten nichts. Personen mit
        Einwilligung schreiben Sie danach mit freigegebenen Vorlagen an (kostenpflichtig je Nachricht) – siehe „Einwilligung“ und „Vorlagen“ unten.
      </p>
      <div className="card">
        <h2>Stand</h2>
        {status ? (
          <>
            <p>
              {status.configured ? <span className="badge ok">eingerichtet</span> : <span className="badge warn">noch nicht eingerichtet</span>}{" "}
              {status.counts.threads} Gespräche, davon {status.counts.open} offen, {status.counts.unread} mit ungelesenen Nachrichten.
            </p>
            {status.missing.length > 0 && <p className="small">Es fehlen noch: {status.missing.join(", ")}</p>}
            <button type="button" className="secondary" disabled={busy || !status.configured} onClick={() => void runTest()}>
              Verbindung prüfen
            </button>
            {test && <p className="small">{test}</p>}
            {checks.length > 0 && (
              <ul className="small" style={{ listStyle: "none", paddingLeft: 0 }}>
                {checks.map((x) => (
                  <li key={x.key} style={{ marginBottom: 4 }}>
                    {x.ok === true ? "✓" : x.ok === false ? "✗" : "?"} <strong>{x.label}</strong>: {x.detail}
                    {x.key === "webhook" && x.ok === false && (
                      <>
                        {" "}
                        <button type="button" className="secondary small" disabled={busy} onClick={() => void subscribe()}>
                          App jetzt anmelden
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p>Lade …</p>
        )}
      </div>
      {status?.media && <MediaCard media={status.media} />}
      {status?.configured && <IceBreakersCard />}
      <ConsentSettingsCard />
      <TemplatesCard />
      {status?.configured && <MessagingAccountCard initial={status.settings?.messagingAccountId ?? ""} />}
      <div className="card">
        <h2>Einrichtung (einmalig) – bestehende Nummer aus Superchat übernehmen</h2>
        <p className="small muted">
          Die Nummer gehört zu Ihrem eigenen WhatsApp-Konto im Business-Portfolio, Superchat ist dort nur Partner. Nummer, Anzeigename, Qualitätsbewertung und die
          Vorlagen des Kontos bleiben erhalten. Die Gesprächsverläufe aus Superchat kommen <strong>nicht</strong> ins Cockpit.
        </p>
        <ol className="steps">
          <li>
            <strong>Vorbereiten</strong>: wichtige Verläufe in Superchat exportieren bzw. abschließen, offene Gespräche notieren, das Team informieren. Einen Umstellungstermin
            außerhalb der Geschäftszeiten festlegen.
          </li>
          <li>
            <strong>Meta-App um WhatsApp erweitern</strong>: <em>developers.facebook.com → Meine Apps</em> → App „Marketing Cockpit“ → <em>Anwendungsfall hinzufügen</em> →
            „Mit Kunden über WhatsApp in Kontakt treten“. Dabei das vorhandene WhatsApp-Konto mit der Superchat-Nummer auswählen (keine neue Nummer anlegen).
          </li>
          <li>
            <strong>Zugriffsschlüssel</strong>: <em>Unternehmenseinstellungen → Systemnutzer</em> → Systemnutzer „pv-mail Marketingtool“ → App „Marketing Cockpit“ (bei Meta noch „pv-mail Leads“) und das WhatsApp-Konto
            mit vollem Zugriff zuweisen → <em>Token generieren</em> mit den Berechtigungen <code>whatsapp_business_messaging</code>, <code>whatsapp_business_management</code>,{" "}
            <code>business_management</code>.
          </li>
          <li>
            <strong>Im Cloudflare-Dashboard eintragen</strong> (Worker → Einstellungen → Variablen und Geheimnisse → Hinzufügen, Typ <em>Geheimnis</em>):
            <ul>
              <li>
                Admin-Worker <code>pv-mail-platform</code>: <code>WHATSAPP_ACCESS_TOKEN</code> = Token aus Schritt 3.
              </li>
              <li>
                Öffentlicher Worker <code>pv-mail-public</code>: <code>WHATSAPP_VERIFY_TOKEN</code> = ein selbst ausgedachtes Prüfwort (z. B. 20 Buchstaben/Ziffern). Das
                App-Geheimnis ist als <code>META_APP_SECRET</code> schon eingetragen (gleiche App).
              </li>
              <li>
                <strong>Telefonnummer-ID</strong> und <strong>WhatsApp-Unternehmenskonto-ID</strong> (aus „API-Setup“) sind keine Geheimnisse und werden <em>nicht</em> im
                Dashboard eingetragen (ein Deploy würde sie löschen) – sie kommen in die Konfiguration des Cockpits.
              </li>
            </ul>
            Danach „Verbindung prüfen“ oben – das liest nur die Vorlagen und schickt nichts.
          </li>
          <li>
            <strong>Webhook verbinden</strong>: WhatsApp → Konfiguration → Rückruf-URL <code>{status?.webhookUrl ?? "…/webhooks/whatsapp"}</code>, Prüftoken = das Prüfwort
            aus Schritt 4 → <em>Bestätigen</em>, danach das Feld <code>messages</code> abonnieren. Zum Schluss oben „Verbindung prüfen“: Steht beim
            Webhook-Abo ein ✗, mit „App jetzt anmelden“ die App beim WhatsApp-Konto anmelden.
          </li>
          <li>
            <strong>Umstellung (gemeinsam, zum Termin)</strong>: Superchat unter <em>Unternehmenseinstellungen → WhatsApp-Konten → Partner</em> entfernen und in Superchat den
            Kanal trennen. Dabei schalten wir die <strong>Datenspeicherung in Deutschland</strong> („Local storage“, Region DE) ein: Das geht laut Meta nur, indem die Nummer
            kurz abgemeldet und neu registriert wird (meist unter 5 Minuten, keine neue Bestätigung per SMS). Für die Registrierung wird die 6-stellige PIN der
            Zwei-Schritt-Verifizierung gebraucht – falls unbekannt, im WhatsApp Manager neu setzen.
          </li>
          <li>
            <strong>Testen</strong>: vom eigenen Handy eine Nachricht an die Nummer schicken – sie erscheint unter <a href="#/whatsapp">WhatsApp</a> – und darauf antworten.
          </li>
        </ol>
        <p className="small muted">
          Neue statt bestehender Nummer: In Schritt 2 eine Nummer hinzufügen (noch nicht bei WhatsApp benutzt) und sie erst nach dem Einschalten der Speicherung in Deutschland
          registrieren – Schritte 1 und 6 entfallen dann weitgehend.
        </p>
        <p className="small muted">
          Datenschutz: Nachrichten werden im Cockpit in der EU gespeichert. Meta ist für WhatsApp Auftragsverarbeiter; in der Datenschutzerklärung sollte WhatsApp als
          Kontaktweg genannt werden. Werbenachrichten per WhatsApp nur mit eigener Einwilligung (kommt mit dem Häkchen in den Formularen).
        </p>
      </div>
    </>
  );
}

/** Messaging-Konto für den Versand (neues Meta-Kontomodell): leer = Meta wählt es aus dem Token. */
function MessagingAccountCard({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await whatsappApi.saveSettings(value.trim());
      setSaved(r.settings.messagingAccountId ?? "");
      setValue(r.settings.messagingAccountId ?? "");
      setMsg("✓ Gespeichert. Gilt ab der nächsten Antwort.");
    } catch (e) {
      setMsg(`✗ ${e instanceof ApiError && e.detail ? e.detail : "Bitte nur die Zahl eintragen (5–30 Ziffern) oder leer lassen."}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2>Messaging-Konto für den Versand</h2>
      <p className="small muted">
        Bei Meta hängt das Senden an einem Messaging-Konto, über das auch abgerechnet wird. Hat das Cockpit ein eigenes Messaging-Konto auf der Nummer, tragen Sie
        hier dessen ID ein (Business-Einstellungen → Konten → Messaging-Konten → Konto anklicken → „ID“). Leer = Meta wählt das Konto selbst.
      </p>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input
          type="text"
          inputMode="numeric"
          placeholder="z. B. 123456789012345"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/\s/g, ""))}
          style={{ maxWidth: 260 }}
        />
        <button type="button" disabled={busy || value.trim() === saved} onClick={() => void save()}>
          Speichern
        </button>
      </div>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

const EMPTY_ICEBREAKER: WaIceBreakerItem = { text: "", reply: "", createLead: false, interest: null, notify: true, notifyTo: "" };
const ICEBREAKER_MAX = 4;
const ICEBREAKER_TEXT_MAX = 80;

/** Eisbrecher: bis zu 4 antippbare Texte beim ersten Chat; je Eisbrecher Antwort, Anfrage, Benachrichtigung. */
function IceBreakersCard() {
  const [data, setData] = useState<WaIceBreakerData | null>(null);
  const [items, setItems] = useState<WaIceBreakerItem[]>([]);
  const [note, setNote] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [errors, setErrors] = useState<{ index: number; field: string; message: string }[]>([]);

  const load = useCallback(async () => {
    try {
      const d = await whatsappApi.iceBreakers();
      setData(d);
      setItems(d.settings.items);
      setNote(d.settings.afterHoursNote);
      setDirty(false);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }, []);
  useEffect(() => void load(), [load]);

  const change = (i: number, patch: Partial<WaIceBreakerItem>) => {
    setItems((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    setDirty(true);
    setMsg(null);
  };
  const save = async () => {
    const check = normalizeWaIceBreakers({ items, afterHoursNote: note });
    setErrors(check.errors);
    if (check.errors.length) {
      setMsg({ ok: false, text: "Bitte die markierten Felder prüfen." });
      return;
    }
    if (!window.confirm("Eisbrecher jetzt speichern und an WhatsApp übertragen? Neue Kunden sehen sie beim ersten Chat.")) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await whatsappApi.saveIceBreakers({ items, afterHoursNote: note });
      setItems(r.settings.items);
      setNote(r.settings.afterHoursNote);
      setDirty(false);
      setMsg({ ok: true, text: "✓ Gespeichert und an WhatsApp übertragen." });
      void load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError && e.detail ? e.detail : e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const err = (i: number, field: string) => errors.find((x) => x.index === i && x.field === field)?.message;

  if (!data) return <div className="card"><h2>Eisbrecher</h2><p className="small muted">{msg?.text ?? "Lädt …"}</p></div>;
  const savedTexts = data.settings.items.map((i) => i.text);
  const liveDiffers = data.live && JSON.stringify(data.live) !== JSON.stringify(savedTexts);
  const defaultTo = data.defaultNotify.join(", ") || "LEAD_NOTIFY_EMAIL (nicht gesetzt)";

  return (
    <div className="card">
      <h2>Eisbrecher</h2>
      <p className="small muted">
        Bis zu vier Knöpfe, die Kunden sehen, wenn sie zum ersten Mal mit Ihrer Nummer chatten. Tippt jemand einen an, antwortet das Cockpit
        innerhalb etwa einer Minute automatisch und legt – wenn eingestellt – eine Anfrage an und informiert das Team. Kunden mit einem älteren
        Chat und Kunden, die über einen Link mit vorausgefülltem Text kommen, sehen die Knöpfe nicht.
      </p>
      {data.liveError && <p className="msg error small">Stand bei WhatsApp nicht lesbar: {data.liveError}</p>}
      {liveDiffers && (
        <p className="msg small">
          Bei WhatsApp stehen derzeit andere Eisbrecher: {data.live!.length ? data.live!.map((t) => `„${t}“`).join(", ") : "keine"}. Beim Speichern werden
          sie durch die Liste unten ersetzt.
        </p>
      )}
      {items.length === 0 && (
        <p>
          <button type="button" className="secondary" onClick={() => (setItems(data.suggestions.map((s) => ({ ...s }))), setDirty(true))}>
            Vorschlag übernehmen (4 Eisbrecher)
          </button>
        </p>
      )}
      {items.map((it, i) => (
        <fieldset key={it.id ?? `new-${i}`} className="card" style={{ marginBottom: 12 }}>
          <legend>Eisbrecher {i + 1}</legend>
          <label style={{ display: "grid", gap: 4, marginBottom: 10 }}>
            Text auf dem Knopf ({it.text.length}/{ICEBREAKER_TEXT_MAX}, keine Emojis)
            <input type="text" value={it.text} maxLength={ICEBREAKER_TEXT_MAX} onChange={(e) => change(i, { text: e.target.value })} />
          </label>
          {err(i, "text") && <p className="msg error small">{err(i, "text")}</p>}
          <label style={{ display: "grid", gap: 4, marginBottom: 10 }}>
            Automatische Antwort (leer = keine)
            <textarea rows={3} value={it.reply} maxLength={1000} onChange={(e) => change(i, { reply: e.target.value })} />
          </label>
          {err(i, "reply") && <p className="msg error small">{err(i, "reply")}</p>}
          <label style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            <input type="checkbox" checked={it.createLead} onChange={(e) => change(i, { createLead: e.target.checked })} /> Anfrage anlegen (Kontakte → Anfragen,
            Herkunft WhatsApp; Übertragung nach Photovate wie andere Anfragen)
          </label>
          {it.createLead && (
            <label style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
              Interesse
              <select value={it.interest ?? ""} onChange={(e) => change(i, { interest: e.target.value || null })}>
                <option value="">– keines –</option>
                {[...new Set([...data.interests, ...(it.interest ? [it.interest] : [])])].map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            <input type="checkbox" checked={it.notify} onChange={(e) => change(i, { notify: e.target.checked })} /> Team per E-Mail benachrichtigen
          </label>
          {it.notify && (
            <label style={{ display: "grid", gap: 4, marginBottom: 10 }}>
              Empfänger (leer = {defaultTo})
              <input type="text" value={it.notifyTo} placeholder={defaultTo} onChange={(e) => change(i, { notifyTo: e.target.value })} />
            </label>
          )}
          <button type="button" className="secondary small-button" onClick={() => (setItems((l) => l.filter((_, j) => j !== i)), setDirty(true))}>
            Entfernen
          </button>
        </fieldset>
      ))}
      {items.length > 0 && items.length < ICEBREAKER_MAX && (
        <p>
          <button type="button" className="secondary" onClick={() => (setItems((l) => [...l, { ...EMPTY_ICEBREAKER }]), setDirty(true))}>
            + Eisbrecher hinzufügen
          </button>
        </p>
      )}
      <label style={{ display: "grid", gap: 4, marginBottom: 10 }}>
        Zusatz außerhalb der Geschäftszeit (Mo–Fr 9–17 Uhr; leer = kein Zusatz)
        <textarea rows={2} value={note} maxLength={300} onChange={(e) => (setNote(e.target.value), setDirty(true))} />
      </label>
      <p className="small muted">
        Eine Person, die denselben Eisbrecher innerhalb von 7 Tagen erneut antippt, bekommt die Antwort noch einmal, aber es entsteht keine
        zweite Anfrage und keine zweite Benachrichtigung. Antworten im 24-Stunden-Fenster kosten bei WhatsApp nichts.
      </p>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button type="button" disabled={busy || !dirty} onClick={() => void save()}>
          Speichern und an WhatsApp übertragen
        </button>
        {dirty && <span className="small muted">ungespeicherte Änderungen</span>}
      </div>
      {msg && <p className={`small ${msg.ok ? "" : "msg error"}`}>{msg.text}</p>}
    </div>
  );
}

/** Einstellungen → WhatsApp: Dateien (Speicher, Aufbewahrung). */
function MediaCard({ media }: { media: NonNullable<WaStatus["media"]> }) {
  const [days, setDays] = useState(media.settings.retentionDays);
  const [msg, setMsg] = useState<string | null>(null);
  const save = async (d: number) => {
    setDays(d);
    setMsg(null);
    try {
      const r = await whatsappApi.saveMediaSettings(d);
      setDays(r.settings.retentionDays);
      setMsg("✓ Gespeichert");
    } catch (e) {
      setMsg(`✗ ${e instanceof ApiError && e.detail ? e.detail : "Speichern fehlgeschlagen"}`);
    }
  };
  const options = [90, 180, 365, 730, 1095];
  return (
    <div className="card">
      <h2>Dateien aus WhatsApp</h2>
      {media.bucket ? (
        <p>
          <span className="badge ok">aktiv</span> {media.files} Datei(en) gespeichert, zusammen {fmtSize(media.bytes) || "0 KB"}.
        </p>
      ) : (
        <p>
          <span className="badge warn">Speicher fehlt</span> Der R2-Bucket <code>pv-mail-whatsapp</code> ist noch nicht angelegt.
        </p>
      )}
      <p className="small muted">
        Bilder, Videos, Sprachnachrichten und Dokumente (PDF, Word, Excel …) werden etwa eine Minute nach Eingang bei Meta abgeholt und nicht öffentlich in der EU
        gespeichert (nur nach Anmeldung im Cockpit sichtbar). Höchstens 25 MB je Datei; Meta hält Dateien nur 7 Tage zum Abholen bereit. Wird ein Kontakt gelöscht,
        werden seine Dateien mitgelöscht.
      </p>
      <label className="row" style={{ gap: 8, alignItems: "center" }}>
        Aufbewahren für
        <select value={days} onChange={(e) => void save(Number(e.target.value))}>
          {(options.includes(days) ? options : [...options, days].sort((a, b) => a - b)).map((d) => (
            <option key={d} value={d}>
              {d % 365 === 0 ? `${d / 365} ${d === 365 ? "Jahr" : "Jahre"}` : `${d} Tage`}
            </option>
          ))}
        </select>
        {msg && <span className="small">{msg}</span>}
      </label>
      <p className="small muted">Danach werden die Dateien automatisch gelöscht; die Nachricht bleibt mit einem Hinweis im Verlauf.</p>
    </div>
  );
}
