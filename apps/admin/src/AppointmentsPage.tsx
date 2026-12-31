/**
 * Vertrieb → Termine: Terminbestätigungen aus dem Photovate-Kalender. Neue/verschobene/abgesagte Termine und
 * Erinnerungen am Vortag erscheinen als Vorschlag – NICHTS geht automatisch raus, jede Nachricht wird hier freigegeben.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  APPT_KIND_LABEL,
  APPT_KINDS,
  APPT_PLACEHOLDERS,
  SUGGESTED_APPT_WA_TEMPLATES,
  apptValues,
  defaultApptTexts,
  fillApptPlaceholders,
  type AppointmentSettings,
  type ApptKind,
  type ApptText,
} from "@pv/shared";
import { ApiError, request, whatsappApi } from "./api";
import { ContactModal } from "./ContactsPage";
import { msgOf } from "./WhatsAppConsent";

type Status = "pending" | "sent" | "skipped" | "expired";
interface Item {
  id: string;
  kind: ApptKind;
  status: Status;
  startAt: string;
  prevStartAt: string | null;
  allDay: boolean;
  typeName: string | null;
  number: string | null;
  location: string | null;
  deleted: boolean;
  contact: { id: string; name: string } | null;
  suggested: "email" | "whatsapp" | null;
  channel: string | null;
  note: string | null;
  error: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}
interface ListData {
  enabled: boolean;
  configured: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  counts: Partial<Record<Status, number>>;
  items: Item[];
}
interface Detail extends Omit<Item, "suggested" | "contact"> {
  endAt: string | null;
  contact: { id: string; name: string; email: string | null } | null;
  text: ApptText;
  mail: { subject: string; html: string; text: string };
  channels: {
    email: { available: boolean; reason: string | null; address: string | null };
    whatsapp: { available: boolean; mode: "free" | "template" | null; reason: string | null; templateName: string | null; text: string | null };
  };
  suggested: "email" | "whatsapp" | null;
}
interface SettingsData {
  settings: AppointmentSettings;
  configured: boolean;
  whatsappConfigured: boolean;
  types: { id: string; name: string; deleted: boolean }[];
  typesError: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  waTemplates: { name: string; status: string; sendable: boolean; variables: string[]; body: string }[];
}

const apptApi = {
  list: (status: Status) => request<ListData>(`/api/admin/appointments?status=${status}`),
  detail: (id: string) => request<Detail>(`/api/admin/appointments/notices/${encodeURIComponent(id)}`),
  preview: (id: string, t: ApptText) =>
    request<{ subject: string; html: string; text: string }>(`/api/admin/appointments/notices/${encodeURIComponent(id)}/preview`, { method: "POST", body: JSON.stringify(t) }),
  send: (id: string, body: Record<string, unknown>) =>
    request<{ ok: true; channel: string }>(`/api/admin/appointments/notices/${encodeURIComponent(id)}/send`, { method: "POST", body: JSON.stringify({ ...body, confirm: true }) }),
  skip: (id: string, note: string) => request<{ ok: true }>(`/api/admin/appointments/notices/${encodeURIComponent(id)}/skip`, { method: "POST", body: JSON.stringify({ note }) }),
  sync: () => request<{ ran: boolean; seen: number; created: number; error?: string }>("/api/admin/appointments/sync", { method: "POST", body: "{}" }),
  settings: () => request<SettingsData>("/api/admin/appointments/settings"),
  saveSettings: (s: AppointmentSettings) => request<{ ok: true; settings: AppointmentSettings }>("/api/admin/appointments/settings", { method: "PUT", body: JSON.stringify(s) }),
};

/** Anzahl offener Vorschläge (Zahl am Menüpunkt). */
export const appointmentsPending = () => apptApi.list("pending").then((d) => (d.enabled ? (d.counts.pending ?? 0) : 0));

const ERR: Record<string, string> = {
  not_pending: "Dieser Vorschlag ist schon erledigt.",
  in_past: "Der Termin ist schon vorbei.",
  no_contact: "Kein Kontakt zugeordnet.",
  channel_required: "Bitte E-Mail oder WhatsApp wählen.",
  subject_required: "Bitte einen Betreff eintragen.",
  body_required: "Bitte einen Text eintragen.",
  subject_too_long: "Betreff zu lang (max. 150 Zeichen).",
  body_too_long: "Text zu lang (max. 3.000 Zeichen).",
};
const errOf = (e: unknown) => (e instanceof ApiError ? (e.detail ?? ERR[e.message] ?? msgOf(e)) : msgOf(e));

const MON = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const DAY = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const berlin = (iso: string) => {
  const p = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "long" }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { day: g("weekday"), date: `${g("day")}.${g("month")}.${g("year")}`, d: Number(g("day")), m: Number(g("month")), time: `${g("hour")}:${g("minute")}` };
};
const when = (iso: string, allDay: boolean) => {
  const b = berlin(iso);
  return `${b.day}, ${b.date}${allDay ? " · ganztägig" : ` · ${b.time} Uhr`}`;
};
const ago = (iso: string | null) => {
  if (!iso) return "";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `vor ${min} Min.`;
  if (min < 24 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return new Date(iso).toLocaleDateString("de-DE");
};
const KIND_CLASS: Record<ApptKind, string> = { new: "b-new", move: "b-move", cancel: "b-cancel", remind: "b-remind" };
const KIND_TEXT: Record<ApptKind, string> = { new: "Neuer Termin", move: "Verschoben", cancel: "Abgesagt", remind: "Erinnerung morgen" };

export function AppointmentsPage({ canSettings }: { canSettings: boolean }) {
  const [view, setView] = useState<"list" | "settings">(() => (window.location.hash.includes("einstellungen") ? "settings" : "list"));
  const [status, setStatus] = useState<Status>("pending");
  const [data, setData] = useState<ListData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(() => {
    apptApi
      .list(status)
      .then((d) => (setData(d), setErr(null)))
      .catch((e) => setErr(errOf(e)));
  }, [status]);
  useEffect(() => {
    load();
    const iv = setInterval(load, 60_000);
    return () => clearInterval(iv);
  }, [load]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const sync = async () => {
    setBusy(true);
    try {
      const r = await apptApi.sync();
      setToast(r.error ? `Abgleich fehlgeschlagen: ${r.error}` : r.ran ? `Abgleich fertig – ${r.created} neue Vorschläge` : "Nicht eingeschaltet");
      load();
    } catch (e) {
      setToast(errOf(e));
    }
    setBusy(false);
  };

  const STATS: { s: Status; label: string }[] = [
    { s: "pending", label: "zur Freigabe" },
    { s: "sent", label: "gesendet (30 Tage)" },
    { s: "skipped", label: "nicht gesendet (30 Tage)" },
    { s: "expired", label: "verfallen (30 Tage)" },
  ];

  return (
    <div className="appt-page">
      <div className="appt-head">
        <div>
          <h1>Terminbestätigungen</h1>
          <p className="muted small" style={{ margin: 0 }}>
            Neue und geänderte Termine aus dem Photovate-Kalender. Nichts geht automatisch raus – jede Nachricht wird hier geprüft und freigegeben.
          </p>
        </div>
        <div className="sheet-tabs appt-view-tabs" role="tablist">
          <button type="button" className={view === "list" ? "on" : ""} onClick={() => setView("list")}>
            Termine
          </button>
          {canSettings && (
            <button type="button" className={view === "settings" ? "on" : ""} onClick={() => setView("settings")}>
              Einstellungen
            </button>
          )}
        </div>
      </div>

      {view === "settings" ? (
        <AppointmentSettingsView onSaved={() => (setToast("Gespeichert"), load())} />
      ) : (
        <>
          {err && <p className="msg error">{err}</p>}
          {data && !data.enabled && (
            <div className="card">
              <b>Noch nicht eingeschaltet.</b>{" "}
              {canSettings ? (
                <>
                  Unter{" "}
                  <button type="button" className="linklike" onClick={() => setView("settings")}>
                    Einstellungen
                  </button>{" "}
                  Terminarten wählen und einschalten.
                </>
              ) : (
                "Bitte eine Person mit Zugriff auf die Einstellungen bitten, die Terminbestätigungen einzuschalten."
              )}
            </div>
          )}
          {data?.enabled && (
            <>
              <div className="appt-stats">
                {STATS.map(({ s, label }) => (
                  <button type="button" key={s} className={`appt-stat ${status === s ? "on" : ""}`} onClick={() => setStatus(s)}>
                    <b>{data.counts[s] ?? 0}</b>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <p className="small muted appt-sync">
                Abgleich mit Photovate alle 5 Minuten{data.lastRunAt ? ` · zuletzt ${ago(data.lastRunAt)}` : ""} ·{" "}
                {data.lastError && <span className="msg-inline error">Fehler: {data.lastError} </span>}
                <button type="button" className="linklike" disabled={busy} onClick={() => void sync()}>
                  {busy ? "gleicht ab …" : "Jetzt abgleichen"}
                </button>
              </p>
              <div className="appt-list">
                {data.items.length === 0 && (
                  <div className="card muted" style={{ textAlign: "center" }}>
                    {status === "pending" ? "✓ Nichts zur Freigabe. Neue Termine aus Photovate erscheinen hier binnen 5 Minuten." : "Keine Einträge in den letzten 30 Tagen."}
                  </div>
                )}
                {data.items.map((it) => {
                  const b = berlin(it.startAt);
                  const ch = it.status === "sent" ? it.channel : it.suggested;
                  return (
                    <button type="button" key={it.id} className={`appt-item ${it.status}`} onClick={() => setOpen(it.id)}>
                      <span className="appt-cal">
                        <span className="m">{MON[b.m - 1]}</span>
                        <span className="d">{b.d}</span>
                        <span className="t">{it.allDay ? "ganzt." : b.time}</span>
                      </span>
                      <span className="appt-main">
                        <span className="appt-line">
                          <b>{it.contact?.name ?? "(kein Kontakt)"}</b>
                          <span className="badge b-type">{(it.typeName ?? "Termin").trim()}</span>
                          <span className={`badge ${KIND_CLASS[it.kind]}`}>{KIND_TEXT[it.kind]}</span>
                        </span>
                        <span className="appt-meta">
                          {when(it.startAt, it.allDay)}
                          {it.prevStartAt && <s> (vorher {when(it.prevStartAt, it.allDay)})</s>}
                          {it.number ? ` · ${it.number}` : ""}
                        </span>
                        <span className="appt-meta small">
                          {it.status === "pending" && `Vorschlag ${ago(it.createdAt)}`}
                          {it.status === "sent" && `✓ gesendet ${ago(it.decidedAt)} · ${it.decidedBy ?? ""}`}
                          {it.status === "skipped" && `nicht gesendet${it.note ? ` – ${it.note}` : ""} · ${it.decidedBy ?? ""}`}
                          {it.status === "expired" && (it.note ?? "verfallen")}
                          {it.error && <span className="msg-inline error"> · letzter Versuch: {it.error}</span>}
                        </span>
                      </span>
                      <span className="appt-right">
                        <span className={`badge ${ch === "whatsapp" ? "b-wa" : ch === "email" ? "b-mail" : "b-none"}`}>
                          {ch === "whatsapp" ? "WhatsApp" : ch === "email" ? "E-Mail" : "kein Kanal"}
                        </span>
                        {it.status === "pending" && <span className="appt-check">Prüfen</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {open && (
        <NoticeSheet
          id={open}
          onClose={() => setOpen(null)}
          onContact={(id) => setContactId(id)}
          onDone={(t) => (setOpen(null), setToast(t), load())}
        />
      )}
      {contactId && <ContactModal id={contactId} onClose={() => setContactId(null)} />}
      {toast && <div className="offer-toast">{toast}</div>}
    </div>
  );
}

function NoticeSheet({ id, onClose, onDone, onContact }: { id: string; onClose: () => void; onDone: (toast: string) => void; onContact: (id: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [channel, setChannel] = useState<"email" | "whatsapp" | null>(null);
  const [tab, setTab] = useState<"preview" | "edit">("preview");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState<{ subject: string; html: string; text: string } | null>(null);
  const [costOk, setCostOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [skipNote, setSkipNote] = useState<string | null>(null);
  const [height, setHeight] = useState(360);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    apptApi
      .detail(id)
      .then((r) => {
        setD(r);
        setChannel(r.status === "sent" ? (r.channel as "email" | "whatsapp") : r.suggested);
        setSubject(r.text.subject);
        setBody(r.text.body);
        setPreview(r.mail);
      })
      .catch((e) => setErr(errOf(e)));
  }, [id]);
  const edited = !!d && (subject !== d.text.subject || body !== d.text.body);
  useEffect(() => {
    if (!d || !edited) {
      if (d) setPreview(d.mail);
      return;
    }
    let stale = false;
    const t = setTimeout(() => {
      apptApi
        .preview(id, { subject, body })
        .then((r) => !stale && (setPreview(r), setErr(null)))
        .catch((e) => !stale && setErr(errOf(e)));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [id, d, edited, subject, body]);

  if (!d) {
    return (
      <div className="modal sheet-modal" onClick={onClose}>
        <div className="modal-box offer-modal offer-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="sheet-head">
            <h2>Termin</h2>
            <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen">
              ✕
            </button>
          </div>
          <div className="sheet-body">{err ? <p className="msg error">{err}</p> : <p className="muted">Lädt …</p>}</div>
        </div>
      </div>
    );
  }
  const ro = d.status !== "pending";
  const wa = d.channels.whatsapp;
  const waTemplate = channel === "whatsapp" && wa.mode === "template";
  const canEdit = !ro && !waTemplate;
  const plain = (preview?.text ?? d.mail.text).split("\n\n--\n")[0] ?? "";
  const send = async () => {
    if (!channel) return;
    setBusy(true);
    setErr(null);
    try {
      await apptApi.send(id, { channel, ...(edited && !waTemplate ? { subject, body } : {}) });
      onDone(`${channel === "whatsapp" ? "WhatsApp" : "E-Mail"} an ${d.contact?.name ?? "Kunden"} gesendet`);
    } catch (e) {
      setErr(errOf(e));
      setBusy(false);
    }
  };
  const skip = async () => {
    setBusy(true);
    try {
      await apptApi.skip(id, skipNote ?? "");
      onDone("Als „nicht gesendet“ markiert");
    } catch (e) {
      setErr(errOf(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal sheet-modal" onClick={() => !busy && onClose()}>
      <div className="modal-box offer-modal offer-sheet appt-sheet" role="dialog" aria-label="Terminnachricht prüfen" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>
            {APPT_KIND_LABEL[d.kind]}: {(d.typeName ?? "Termin").trim()}
          </h2>
          <button type="button" className="sheet-close" onClick={onClose} disabled={busy} aria-label="Schließen">
            ✕
          </button>
        </div>
        <div className="sheet-body appt-sheet-body">
          <div>
            <dl className="appt-dl">
              <dt>Kunde</dt>
              <dd>
                {d.contact ? (
                  <button type="button" className="linklike" onClick={() => onContact(d.contact!.id)}>
                    {d.contact.name}
                  </button>
                ) : (
                  "–"
                )}
              </dd>
              <dt>Wann</dt>
              <dd>
                {when(d.startAt, d.allDay)}
                {!d.allDay && d.endAt ? ` – ${berlin(d.endAt).time} Uhr` : ""}
              </dd>
              {d.prevStartAt && (
                <>
                  <dt>Bisher</dt>
                  <dd>
                    <s>{when(d.prevStartAt, d.allDay)}</s>
                  </dd>
                </>
              )}
              <dt>Ort</dt>
              <dd>{d.location ? d.location.replace(/\s*\n\s*/g, ", ") : "–"}</dd>
              {d.number && (
                <>
                  <dt>Nummer</dt>
                  <dd>{d.number}</dd>
                </>
              )}
              {d.deleted && (
                <>
                  <dt>Photovate</dt>
                  <dd>Termin gelöscht</dd>
                </>
              )}
            </dl>
            <div className="appt-channels">
              <div className="small muted">Senden über</div>
              <label className={wa.available ? "" : "off"}>
                <input type="radio" name="ch" checked={channel === "whatsapp"} disabled={!wa.available || ro} onChange={() => setChannel("whatsapp")} />
                <span>
                  WhatsApp
                  <small>
                    {wa.available
                      ? wa.mode === "free"
                        ? "Einwilligung liegt vor · Kunde hat in den letzten 24 Std. geschrieben → freie Nachricht, kostenlos"
                        : `Einwilligung liegt vor · Vorlage „${wa.templateName}“ (kostet ein paar Cent)`
                      : wa.reason}
                  </small>
                </span>
              </label>
              <label className={d.channels.email.available ? "" : "off"}>
                <input type="radio" name="ch" checked={channel === "email"} disabled={!d.channels.email.available || ro} onChange={() => setChannel("email")} />
                <span>
                  E-Mail
                  <small>{d.channels.email.available ? `${d.channels.email.address} · Terminmitteilung, keine Werbung` : d.channels.email.reason}</small>
                </span>
              </label>
              {!ro && !wa.available && !d.channels.email.available && (
                <p className="msg warn small">Weder E-Mail noch WhatsApp möglich – bitte telefonisch bestätigen und „Nicht senden“ wählen.</p>
              )}
            </div>
          </div>
          <div>
            {canEdit && (
              <div className="sheet-tabs" role="tablist" style={{ padding: 0, marginBottom: 8 }}>
                <button type="button" className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>
                  Vorschau
                </button>
                <button type="button" className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}>
                  Text anpassen
                </button>
              </div>
            )}
            {tab === "edit" && canEdit ? (
              <div className="offer-modal">
                {channel !== "whatsapp" && (
                  <label>
                    Betreff
                    <input value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value)} />
                  </label>
                )}
                <label>
                  Text
                  <textarea value={body} rows={12} maxLength={3000} onChange={(e) => setBody(e.target.value)} />
                </label>
                <p className="small muted">
                  Gilt nur für diese Nachricht. Platzhalter: {APPT_PLACEHOLDERS.map((p) => `{{${p.key}}}`).join(", ")} und Kontakt-Platzhalter wie {"{{briefanrede}}"}.
                </p>
                {edited && (
                  <button type="button" className="linklike small" onClick={() => (setSubject(d.text.subject), setBody(d.text.body))}>
                    Änderungen verwerfen
                  </button>
                )}
              </div>
            ) : ro ? (
              <div className="wa-tpl-preview appt-wa">
                <div className="wa-bubble out">{d.mail.text.split("\n\n--\n")[0]}</div>
              </div>
            ) : channel === "whatsapp" ? (
              <div className="wa-tpl-preview appt-wa">
                <div className="wa-bubble out">{wa.mode === "template" ? wa.text : plain}</div>
                {waTemplate && <p className="small muted">Vorlagentext ist bei Meta freigegeben und lässt sich hier nicht ändern; Datum, Uhrzeit und Ort werden eingesetzt.</p>}
              </div>
            ) : (
              <div className="mail-preview">
                <div className="mail-preview-head">
                  <div>
                    <span className="muted">An</span> {d.channels.email.address ?? "–"}
                  </div>
                  <div>
                    <span className="muted">Betreff</span> <b>{preview?.subject}</b>
                  </div>
                </div>
                {preview && (
                  <iframe
                    ref={frame}
                    title="Vorschau der Mail"
                    className="mail-preview-frame"
                    sandbox="allow-same-origin"
                    srcDoc={preview.html}
                    onLoad={() => {
                      const doc = frame.current?.contentDocument;
                      if (doc) setHeight(Math.max(200, doc.documentElement.scrollHeight));
                    }}
                    style={{ height }}
                  />
                )}
              </div>
            )}
            {ro && (
              <p className="small muted">
                {d.status === "sent" ? `Gesendet per ${d.channel === "whatsapp" ? "WhatsApp" : "E-Mail"}` : d.status === "skipped" ? "Nicht gesendet" : "Verfallen"}
                {d.decidedBy ? ` · ${d.decidedBy}` : ""}
                {d.decidedAt ? ` · ${new Date(d.decidedAt).toLocaleString("de-DE")}` : ""}
                {d.note ? ` · ${d.note}` : ""}
              </p>
            )}
          </div>
        </div>
        {!ro && (
          <div className="sheet-foot">
            {err && <p className="msg error small">{err}</p>}
            {skipNote !== null ? (
              <div className="appt-skip">
                <input autoFocus placeholder="Warum nicht? (optional, z. B. „telefonisch bestätigt“)" value={skipNote} maxLength={300} onChange={(e) => setSkipNote(e.target.value)} />
                <button type="button" className="secondary" disabled={busy} onClick={() => setSkipNote(null)}>
                  Zurück
                </button>
                <button type="button" disabled={busy} onClick={() => void skip()}>
                  Nicht senden
                </button>
              </div>
            ) : (
              <>
                {waTemplate && (
                  <label className="check">
                    <input type="checkbox" checked={costOk} onChange={(e) => setCostOk(e.target.checked)} />
                    <span className="small">WhatsApp-Vorlage kostet ein paar Cent (Meta-Preis für Dienstprogramm-Nachrichten)</span>
                  </label>
                )}
                <div className="sheet-actions">
                  <button type="button" className="secondary" disabled={busy} onClick={() => setSkipNote("")}>
                    Nicht senden …
                  </button>
                  <button type="button" disabled={busy || !channel || (waTemplate && !costOk)} onClick={() => void send()}>
                    {busy ? "Sendet …" : channel === "whatsapp" ? "Freigeben & per WhatsApp senden" : "Freigeben & per E-Mail senden"}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const SAMPLE = {
  typeName: "Besichtigungstermin",
  startAt: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 11) + "09:00:00.000Z",
  endAt: null,
  allDay: false,
  location: "Musterstraße 4, 97631 Bad Königshofen",
  prevStartAt: new Date(Date.now() + 1 * 86_400_000).toISOString().slice(0, 11) + "13:00:00.000Z",
  number: "P-2412",
};

function AppointmentSettingsView({ onSaved }: { onSaved: () => void }) {
  const [d, setD] = useState<SettingsData | null>(null);
  const [s, setS] = useState<AppointmentSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typeId, setTypeId] = useState("");
  const [kind, setKind] = useState<ApptKind>("new");
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    apptApi
      .settings()
      .then((r) => {
        setD(r);
        setS(r.settings);
        setTypeId((cur) => cur || r.settings.typeIds[0] || r.types[0]?.id || "");
      })
      .catch((e) => setErr(errOf(e)));
  }, []);
  useEffect(load, [load]);
  if (err) return <p className="msg error">{err}</p>;
  if (!d || !s) return <p className="muted">Lädt …</p>;

  const typeName = (id: string) => d.types.find((t) => t.id === id)?.name.trim() ?? "Termin";
  const def = defaultApptTexts(typeName(typeId))[kind];
  const cur = s.texts[typeId]?.[kind] ?? def;
  const setText = (t: ApptText | null) => {
    const per = { ...(s.texts[typeId] ?? {}) };
    if (t) per[kind] = t;
    else delete per[kind];
    setS({ ...s, texts: { ...s.texts, [typeId]: per } });
  };
  const sample = apptValues({ ...SAMPLE, typeName: typeName(typeId) }, "Max Beispiel");
  const previewText = fillApptPlaceholders(cur.body, sample).replace(/\{\{\s*briefanrede[^}]*\}\}/g, "Sehr geehrte Frau Muster").replace(/\{\{[^}]*\}\}/g, "…");
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await apptApi.saveSettings(s);
      setS(r.settings);
      onSaved();
    } catch (e) {
      setMsg(errOf(e));
    }
    setBusy(false);
  };
  const approved = d.waTemplates.filter((t) => t.status === "APPROVED" && t.sendable);
  const submitTemplate = async (k: ApptKind) => {
    const t = SUGGESTED_APPT_WA_TEMPLATES.find((x) => x.kind === k)!;
    setBusy(true);
    setMsg(null);
    try {
      await whatsappApi.createTemplate({ name: t.name, category: t.category, body: t.body, footer: t.footer, buttons: t.buttons, fallbacks: t.fallbacks });
      setMsg(`Vorlage „${t.name}“ bei Meta eingereicht. Nach der Freigabe (meist Minuten bis Stunden) hier auswählen.`);
      load();
    } catch (e) {
      setMsg(errOf(e));
    }
    setBusy(false);
  };

  return (
    <div className="appt-settings">
      <div className="card">
        <label className="check">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
          <span>
            <b>Terminbestätigungen einschalten</b>
            <br />
            <span className="small muted">
              Das Cockpit liest den Photovate-Kalender alle 5 Minuten (nur lesend) und legt Vorschläge an. Gesendet wird nur, was hier freigegeben wird. Beim ersten Abgleich
              bekommen schon eingetragene Termine keine Bestätigung – sie gelten als bekannt.
            </span>
          </span>
        </label>
        {!d.configured && <p className="msg warn small">Photovate ist nicht verbunden.</p>}
        {d.lastError && <p className="msg error small">Letzter Abgleich: {d.lastError}</p>}
      </div>

      <div className="card">
        <h2>Welche Termine?</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Nur Termine dieser Arten mit Status „geplant“ und verknüpftem Projekt bzw. Auftrag, dessen Kunde im Cockpit ist. Vorläufige Termine erscheinen erst, wenn sie in
          Photovate auf „geplant“ stehen.
        </p>
        {d.typesError && <p className="msg error small">Terminarten konnten nicht geladen werden: {d.typesError}</p>}
        <div className="appt-types">
          {d.types.map((t) => {
            const on = s.typeIds.includes(t.id);
            return (
              <label key={t.id} className={on ? "on" : ""}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => setS({ ...s, typeIds: e.target.checked ? [...s.typeIds, t.id] : s.typeIds.filter((x) => x !== t.id) })}
                />
                {t.name.trim()}
              </label>
            );
          })}
        </div>
      </div>

      <div className="card">
        <h2>Wann erscheint ein Vorschlag?</h2>
        <label className="check">
          <input type="checkbox" checked disabled />
          <span>
            <b>Neuer Termin</b> – Bestätigung an den Kunden
          </span>
        </label>
        {(
          [
            ["move", "Termin verschoben", "Hinweis mit neuer Zeit – nur wenn der Kunde die alte Zeit schon kannte"],
            ["cancel", "Termin gelöscht", "Absage – nur wenn der Kunde den Termin schon kannte"],
            ["remind", "Erinnerung am Vortag", "erscheint am Vortag ab 8 Uhr, ebenfalls nur nach Freigabe"],
          ] as const
        ).map(([k, label, hint]) => (
          <label className="check" key={k}>
            <input type="checkbox" checked={s.kinds[k]} onChange={(e) => setS({ ...s, kinds: { ...s.kinds, [k]: e.target.checked } })} />
            <span>
              <b>{label}</b> – {hint}
            </span>
          </label>
        ))}
        <p className="small muted">Nicht freigegebene Vorschläge verfallen, sobald der Termin vorbei ist.</p>
      </div>

      <div className="card">
        <h2>Texte</h2>
        {d.types.length === 0 ? (
          <p className="muted small">Erst Terminarten laden.</p>
        ) : (
          <>
            <div className="appt-text-pick">
              <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                {(s.typeIds.length ? d.types.filter((t) => s.typeIds.includes(t.id)) : d.types).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name.trim()}
                  </option>
                ))}
              </select>
              <select value={kind} onChange={(e) => setKind(e.target.value as ApptKind)}>
                {APPT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k === "new" ? "Bestätigung" : k === "move" ? "Verschiebung" : k === "cancel" ? "Absage" : "Erinnerung"}
                  </option>
                ))}
              </select>
            </div>
            <div className="appt-text-grid offer-modal">
              <div>
                <label>
                  E-Mail-Betreff
                  <input value={cur.subject} maxLength={150} onChange={(e) => setText({ ...cur, subject: e.target.value })} />
                </label>
                <label>
                  Text (E-Mail und WhatsApp im 24-Stunden-Fenster)
                  <textarea value={cur.body} rows={12} maxLength={3000} onChange={(e) => setText({ ...cur, body: e.target.value })} />
                </label>
                <div className="small muted" style={{ marginTop: 6 }}>
                  Platzhalter:{" "}
                  {APPT_PLACEHOLDERS.map((p) => (
                    <code key={p.key} title={p.label} className="appt-ph">{`{{${p.key}}}`}</code>
                  ))}{" "}
                  dazu Kontakt-Platzhalter wie <code>{"{{briefanrede}}"}</code>, <code>{"{{vorname}}"}</code>.
                </div>
                {s.texts[typeId]?.[kind] && (
                  <button type="button" className="linklike small" onClick={() => setText(null)}>
                    Vorschlag wiederherstellen
                  </button>
                )}
              </div>
              <div>
                <div className="small muted">Vorschau mit Beispieldaten</div>
                <div className="wa-tpl-preview appt-wa">
                  <div className="wa-bubble out">{previewText}</div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h2>WhatsApp</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          WhatsApp nur an Kunden mit WhatsApp-Einwilligung. Hat der Kunde in den letzten 24 Stunden geschrieben, geht der Text oben als normale Nachricht (kostenlos). Sonst
          verlangt Meta eine freigegebene Vorlage (Art „Dienstprogramm“, kostet je Nachricht ein paar Cent). Ohne Vorlage bleibt in dem Fall nur die E-Mail.
        </p>
        {!d.whatsappConfigured ? (
          <p className="small muted">WhatsApp ist nicht eingerichtet.</p>
        ) : (
          <table className="appt-wa-table">
            <tbody>
              {APPT_KINDS.map((k) => {
                const sug = SUGGESTED_APPT_WA_TEMPLATES.find((x) => x.kind === k)!;
                const exists = d.waTemplates.find((t) => t.name === sug.name);
                return (
                  <tr key={k}>
                    <td>{k === "new" ? "Bestätigung" : k === "move" ? "Verschiebung" : k === "cancel" ? "Absage" : "Erinnerung"}</td>
                    <td>
                      <select value={s.waTemplates[k] ?? ""} onChange={(e) => setS({ ...s, waTemplates: { ...s.waTemplates, [k]: e.target.value || undefined } })}>
                        <option value="">– keine (dann nur E-Mail) –</option>
                        {approved.map((t) => (
                          <option key={t.name} value={t.name}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="small">
                      {exists ? (
                        <span className="muted">„{sug.name}“: {exists.status === "APPROVED" ? "freigegeben" : exists.status === "PENDING" ? "wartet auf Meta" : exists.status}</span>
                      ) : (
                        <button type="button" className="linklike" disabled={busy} onClick={() => void submitTemplate(k)} title={sug.body}>
                          Vorschlag „{sug.name}“ einreichen
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="appt-save">
        {msg && <span className="small">{msg}</span>}
        <button type="button" disabled={busy} onClick={() => void save()}>
          {busy ? "Speichert …" : "Speichern"}
        </button>
      </div>
    </div>
  );
}
