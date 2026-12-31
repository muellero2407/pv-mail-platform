/**
 * WhatsApp: Einwilligung und Vorlagen (Oberfläche).
 *  - ConsentSettingsCard / TemplatesCard: Einstellungen → WhatsApp
 *  - ConsentBar: Gesprächskopf im Postfach (Stand, Zustimmung erfragen, Vorlage senden, Vermerk)
 *  - ContactConsent: Kontaktfenster
 *  - TemplateSendModal: Vorlage auswählen, Werte eintragen, Vorschau, Kosten bestätigen
 */
import { useEffect, useMemo, useState } from "react";
import {
  WA_CONSENT_METHOD_LABEL,
  WA_CONSENT_STATUS_LABEL,
  WA_MANUAL_METHODS,
  WA_TEMPLATE_BODY_MAX,
  WA_TEMPLATE_CATEGORY_LABEL,
  WA_TEMPLATE_STATUS_LABEL,
  normalizeWaTemplateDraft,
  waExampleValue,
  waFillTemplate,
  waIsContactVariable,
  waTemplateNameFrom,
  waTemplateVariables,
  type WaConsentMethod,
  type WaConsentStatus,
} from "@pv/shared";
import { ApiError, whatsappApi, type WaConsentData, type WaTemplateDraftInput, type WaTemplateInfo, type WaThread } from "./api";

const errText = (e: unknown) => (e instanceof ApiError && e.detail ? e.detail : e instanceof Error ? e.message : String(e));
const DT = new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" });
const when = (iso: string | null | undefined) => (iso ? DT.format(new Date(iso)) : "");

const ERR: Record<string, string> = {
  no_consent: "Für diese Nummer liegt keine WhatsApp-Einwilligung vor.",
  suppressed: "Die Nummer steht auf der WhatsApp-Sperrliste (z. B. nach „Stopp“).",
  template_unavailable: "Die Vorlage ist nicht freigegeben oder kann im Cockpit nicht gesendet werden.",
  missing_values: "Bitte alle Felder ausfüllen.",
  no_phone: "Für den Kontakt ist keine Telefonnummer hinterlegt.",
  no_mobile: "Die Nummer ist keine Handynummer – WhatsApp ist darüber meist nicht erreichbar.",
  window_closed: "Das 24-Stunden-Fenster ist zu – Zustimmung nur per Vorlage (kostenpflichtig) möglich.",
  already: "Die Einwilligung liegt bereits vor.",
  not_configured: "WhatsApp ist noch nicht eingerichtet.",
  note_required: "Bitte kurz notieren, wann und wie zugestimmt wurde.",
  use_consent_ask: "Die Bestätigungsvorlage bitte über „Zustimmung erfragen“ senden.",
  in_use_consent: "Diese Vorlage wird für die Bestätigung nach dem Formular verwendet.",
  in_use_automation: "Diese Vorlage wird in einer Automation verwendet.",
  name_taken: "Diesen Namen gibt es schon.",
};
export const msgOf = (e: unknown) => (e instanceof ApiError ? (ERR[e.message] ?? errText(e)) : errText(e));

export function ConsentBadge({ status }: { status: WaThread["consent_status"] }) {
  if (!status) return <span className="badge">keine Einwilligung</span>;
  const cls = status === "granted" ? "ok" : status === "requested" ? "warn" : "bad";
  return <span className={`badge ${cls === "bad" ? "error" : cls}`}>WhatsApp {WA_CONSENT_STATUS_LABEL[status as WaConsentStatus]}</span>;
}

function consentLine(t: Pick<WaThread, "consent_status" | "consent_at" | "consent_method" | "consent_source" | "consent_by">) {
  if (!t.consent_status) return "Keine Einwilligung – anschreiben nur, wenn die Person sich innerhalb der letzten 24 Stunden gemeldet hat.";
  const how = t.consent_method ? WA_CONSENT_METHOD_LABEL[t.consent_method as WaConsentMethod] ?? t.consent_method : "";
  return [
    `${WA_CONSENT_STATUS_LABEL[t.consent_status as WaConsentStatus]}${t.consent_at ? ` am ${when(t.consent_at)}` : ""}`,
    how,
    t.consent_source && !t.consent_source.startsWith("chat:") ? `„${t.consent_source}“` : "",
    t.consent_by ? `von ${t.consent_by.split("@")[0]}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Gesprächskopf: Einwilligung und Aktionen. */
export function ConsentBar({ thread, onChanged }: { thread: WaThread; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [send, setSend] = useState(false);
  const [record, setRecord] = useState(false);
  const ask = async () => {
    let confirm = false;
    if (!thread.windowOpen) {
      if (!window.confirm("Das 24-Stunden-Fenster ist zu. Die Bitte um Zustimmung geht dann als Vorlage raus und kostet eine Vorlagen-Nachricht. Senden?")) return;
      confirm = true;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await whatsappApi.askConsent(thread.id, confirm);
      setMsg({ ok: true, text: r.via === "buttons" ? "Frage mit Knöpfen gesendet." : "Bestätigungsvorlage gesendet." });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };
  const granted = thread.consent_status === "granted";
  return (
    <div className="wa-consent-bar">
      <ConsentBadge status={thread.consent_status ?? null} />
      <span className="small muted wa-consent-line">{consentLine(thread)}</span>
      <span className="wa-consent-actions">
        {!granted && thread.consent_status !== "revoked" && (
          <button type="button" className="linklike small" disabled={busy} onClick={() => void ask()} title="Fragt nach, ob wir die Person künftig per WhatsApp anschreiben dürfen.">
            Zustimmung erfragen
          </button>
        )}
        <button type="button" className="linklike small" onClick={() => setRecord(true)}>
          {granted ? "Widerruf vermerken" : "Zustimmung vermerken"}
        </button>
        <button
          type="button"
          className="linklike small"
          disabled={!granted}
          onClick={() => setSend(true)}
          title={granted ? "Vorlage senden – geht auch nach Ablauf der 24 Stunden" : "Nur mit Einwilligung möglich"}
        >
          📨 Vorlage senden
        </button>
      </span>
      {msg && <span className={`small ${msg.ok ? "ok-text" : "error-text"}`}>{msg.text}</span>}
      {send && <TemplateSendModal target={{ threadId: thread.id }} contactId={thread.contact_id} onClose={() => setSend(false)} onSent={onChanged} />}
      {record && (
        <ConsentRecordModal
          granted={granted}
          onClose={() => setRecord(false)}
          onSave={async (body) => {
            await whatsappApi.setThreadConsent(thread.id, body);
            setRecord(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/** Kontaktfenster: Einwilligung, Vermerk, Vorlage senden. */
export function ContactConsent({
  contactId,
  phone,
  threads,
  history,
  onChanged,
}: {
  contactId: string;
  phone: string | null;
  threads: WaThread[];
  history: { action: string; method: string | null; source: string | null; occurred_at: string }[];
  onChanged: () => void;
}) {
  const [record, setRecord] = useState(false);
  const [send, setSend] = useState(false);
  const best = threads.find((t) => t.consent_status === "granted") ?? threads.find((t) => t.consent_status) ?? null;
  const granted = best?.consent_status === "granted";
  if (!phone && !threads.length) return null;
  return (
    <div className="wa-contact-consent">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <ConsentBadge status={best?.consent_status ?? null} />
        <span className="small muted">{best ? consentLine(best) : "Noch keine WhatsApp-Einwilligung."}</span>
      </div>
      <div className="row" style={{ gap: 12, marginTop: 4 }}>
        <button type="button" className="linklike small" onClick={() => setRecord(true)}>
          {granted ? "Widerruf vermerken" : "Zustimmung vermerken (Telefon, persönlich …)"}
        </button>
        {granted && (
          <button type="button" className="linklike small" onClick={() => setSend(true)}>
            📨 WhatsApp-Vorlage senden
          </button>
        )}
      </div>
      {history.length > 0 && (
        <details className="small muted" style={{ marginTop: 4 }}>
          <summary>Verlauf der Einwilligung ({history.length})</summary>
          <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
            {history.map((h, i) => (
              <li key={i}>
                {when(h.occurred_at)} · {h.action === "requested" ? "gewünscht (Formular)" : h.action === "confirmed" ? "eingewilligt" : "abgelehnt/widerrufen"}
                {h.method ? ` · ${WA_CONSENT_METHOD_LABEL[h.method as WaConsentMethod] ?? h.method}` : ""}
                {h.source ? ` · ${h.source}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
      {record && (
        <ConsentRecordModal
          granted={granted}
          onClose={() => setRecord(false)}
          onSave={async (body) => {
            await whatsappApi.setContactConsent(contactId, body);
            setRecord(false);
            onChanged();
          }}
        />
      )}
      {send && <TemplateSendModal target={{ contactId }} contactId={contactId} onClose={() => setSend(false)} onSent={onChanged} />}
    </div>
  );
}

function ConsentRecordModal({
  granted,
  onClose,
  onSave,
}: {
  granted: boolean;
  onClose: () => void;
  onSave: (b: { status: "granted" | "revoked"; method?: string; note?: string }) => Promise<void>;
}) {
  const [method, setMethod] = useState<WaConsentMethod>("phone");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onSave(granted ? { status: "revoked", note } : { status: "granted", method, note });
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Einwilligung vermerken">
        <h2>{granted ? "Widerruf vermerken" : "Zustimmung vermerken"}</h2>
        {granted ? (
          <p className="small muted">Die Nummer kommt auf die WhatsApp-Sperrliste. Automationen und Vorlagen gehen dann nicht mehr an sie.</p>
        ) : (
          <>
            <p className="small muted">
              Nur eintragen, wenn die Person ausdrücklich zugestimmt hat, per WhatsApp von Müller systems kontaktiert zu werden. Ihr Name und die Uhrzeit werden als
              Nachweis gespeichert.
            </p>
            <label>
              Wie?
              <select value={method} onChange={(e) => setMethod(e.target.value as WaConsentMethod)}>
                {WA_MANUAL_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {WA_CONSENT_METHOD_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          Notiz {granted ? "(freiwillig)" : "(Pflicht)"}
          <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={granted ? "z. B. am Telefon widersprochen" : "z. B. Telefonat am 30.12. mit Frau Müller"} />
        </label>
        {err && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" onClick={() => void save()} disabled={busy || (!granted && note.trim().length < 5)}>
            Speichern
          </button>
        </div>
      </div>
    </div>
  );
}

/** Vorlage senden: Auswahl, Werte, Vorschau, Kostenhinweis. */
export function TemplateSendModal({
  target,
  contactId,
  bulk,
  onClose,
  onSent,
}: {
  target: { threadId?: string; contactId?: string };
  contactId: string | null;
  /** Mehrere Kontakte nacheinander (alle mit Einwilligung); Vorschau zeigt den ersten. */
  bulk?: string[];
  onClose: () => void;
  onSent: (result?: { sent: number; failed: number }) => void;
}) {
  const [list, setList] = useState<WaTemplateInfo[] | null>(null);
  const [consentName, setConsentName] = useState("");
  const [id, setId] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ text: string; missing: string[] } | null>(null);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  useEffect(() => {
    void Promise.all([whatsappApi.templates(), whatsappApi.consent()])
      .then(([t, c]) => {
        setConsentName(c.settings.templateName);
        setList(t.templates.filter((x) => x.status === "APPROVED" && x.sendable && x.name !== c.settings.templateName));
      })
      .catch((e) => setErr(msgOf(e)));
  }, []);
  const t = list?.find((x) => x.id === id) ?? null;
  const free = t ? t.variables.filter((v) => !waIsContactVariable(v)) : [];
  useEffect(() => {
    if (!t) return setPreview(null);
    const h = setTimeout(() => {
      whatsappApi
        .previewTemplate(t.id, { contactId, values })
        .then((r) => setPreview({ text: r.text, missing: r.missing }))
        .catch(() => setPreview(null));
    }, 250);
    return () => clearTimeout(h);
  }, [t, values, contactId]);
  const sendNow = async () => {
    if (!t) return;
    setBusy(true);
    setErr(null);
    if (bulk?.length) {
      let sent = 0;
      const errors: string[] = [];
      for (const [i, cid] of bulk.entries()) {
        setProgress(`Sendet ${i + 1} von ${bulk.length} …`);
        try {
          await whatsappApi.sendTemplate({ contactId: cid }, t.id, values);
          sent++;
        } catch (e) {
          errors.push(msgOf(e));
        }
      }
      setProgress(null);
      onSent({ sent, failed: errors.length });
      if (errors.length) {
        setErr(`${sent} gesendet, ${errors.length} fehlgeschlagen: ${[...new Set(errors)].slice(0, 3).join(" · ")}`);
        setBusy(false);
      } else onClose();
      return;
    }
    try {
      await whatsappApi.sendTemplate(target, t.id, values);
      onSent();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(640px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="WhatsApp-Vorlage senden">
        <h2>WhatsApp-Vorlage senden</h2>
        {bulk && bulk.length > 0 && (
          <p className="small muted">
            Geht an {bulk.length} {bulk.length === 1 ? "Kontakt" : "Kontakte"} mit WhatsApp-Einwilligung. Die Vorschau zeigt den ersten; Namen setzt das Cockpit je Kontakt ein.
          </p>
        )}
        {!list ? (
          <p className="small muted">{err ?? "Lädt …"}</p>
        ) : !list.length ? (
          <p className="small">
            Es gibt noch keine freigegebene Vorlage{consentName ? " (außer der Bestätigungsvorlage)" : ""}. Vorlagen legen Sie unter{" "}
            <a href="#/einstellungen/whatsapp">Einstellungen → WhatsApp</a> an; Meta prüft sie meist innerhalb weniger Minuten bis Stunden.
          </p>
        ) : (
          <>
            <label>
              Vorlage
              <select
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setValues({});
                  setOk(false);
                }}
              >
                <option value="">– bitte wählen –</option>
                {list.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({WA_TEMPLATE_CATEGORY_LABEL[x.category ?? ""] ?? x.category})
                  </option>
                ))}
              </select>
            </label>
            {free.map((v) => (
              <label key={v}>
                {`{{${v}}}`}
                <input value={values[v] ?? ""} maxLength={300} placeholder={`z. B. ${waExampleValue(v)}`} onChange={(e) => setValues((o) => ({ ...o, [v]: e.target.value }))} />
              </label>
            ))}
            {preview && (
              <div className="wa-tpl-preview">
                <div className="wa-bubble out tail">
                  <span className="wa-body">{preview.text}</span>
                  {t?.footer && <div className="small muted">{t.footer}</div>}
                </div>
                {t && t.buttons.length > 0 && (
                  <div className="wa-tpl-buttons">
                    {t.buttons.map((b) => (
                      <span key={b}>{b}</span>
                    ))}
                  </div>
                )}
              </div>
            )}
            {t && (
              <label className="check" style={{ marginTop: 10 }}>
                <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
                <span>
                  Ich weiß: Vorlagen-Nachrichten berechnet Meta je zugestellter Nachricht ({t.category === "MARKETING" ? "Marketing – teurer" : "Service – günstiger"}).
                </span>
              </label>
            )}
          </>
        )}
        {err && list && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" disabled={!t || !ok || busy || (preview?.missing.length ?? 0) > 0} onClick={() => void sendNow()}>
            {busy ? (progress ?? "Sendet …") : bulk && bulk.length > 1 ? `An ${bulk.length} senden` : "Senden"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------- Einstellungen

export function ConsentSettingsCard() {
  const [data, setData] = useState<WaConsentData | null>(null);
  const [s, setS] = useState<WaConsentData["settings"] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    whatsappApi
      .consent()
      .then((d) => {
        setData(d);
        setS(d.settings);
      })
      .catch((e) => setMsg({ ok: false, text: msgOf(e) }));
  useEffect(() => {
    void load();
  }, []);
  if (!data || !s) return <div className="card"><h2>Einwilligung (WhatsApp)</h2><p className="small muted">{msg?.text ?? "Lädt …"}</p></div>;
  const set = <K extends keyof WaConsentData["settings"]>(k: K, v: WaConsentData["settings"][K]) => setS({ ...s, [k]: v });
  const tpl = data.template;
  const tplReady = tpl?.status === "APPROVED";
  const buttonsMatch = !tpl || (tpl.buttons.includes(s.yesLabel) && tpl.buttons.includes(s.noLabel));
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await whatsappApi.saveConsent(s);
      setMsg({ ok: true, text: "Gespeichert." });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };
  const embedLink = `<a href="${data.link}" target="_blank" rel="noopener">Termine &amp; Fotos per WhatsApp – hier tippen</a>`;
  return (
    <div className="card">
      <h2>Einwilligung (WhatsApp)</h2>
      <p className="small muted">
        Von sich aus anschreiben dürfen Sie nur Personen, die zugestimmt haben (Meta-Regel und § 7 UWG). Das Cockpit holt die Zustimmung per Doppel-Opt-in ein: Häkchen im
        Formular → WhatsApp mit „{s.yesLabel}“ / „{s.noLabel}“ → erst „{s.yesLabel}“ zählt. „Stopp“ widerruft jederzeit.
      </p>
      <div className="wa-consent-stats">
        <span>
          <strong>{data.threads.granted ?? 0}</strong> eingewilligt
        </span>
        <span>
          <strong>{data.threads.requested ?? 0}</strong> angefragt
        </span>
        <span>
          <strong>{(data.threads.declined ?? 0) + (data.threads.revoked ?? 0)}</strong> abgelehnt/widerrufen
        </span>
        <span className="muted">
          30 Tage: {data.requests30.sent ?? 0} gesendet, {data.requests30.granted ?? 0} bestätigt, {data.requests30.failed ?? 0} fehlgeschlagen
        </span>
      </div>

      <h3>1. Häkchen in den Formularen + Bestätigung per WhatsApp</h3>
      <label className="check">
        <input type="checkbox" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} />
        <span>
          <strong>Einschalten:</strong> Häkchen im Anfrageformular und im Energiekonzept zeigen und nach dem Absenden automatisch um Bestätigung bitten.
        </span>
      </label>
      <label>
        Text am Häkchen (wird als Nachweis gespeichert – bitte rechtlich prüfen lassen)
        <textarea rows={3} value={s.checkboxText} maxLength={500} onChange={(e) => set("checkboxText", e.target.value)} />
      </label>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <label style={{ flex: "1 1 200px" }}>
          Bestätigungsvorlage (Name bei Meta)
          <input value={s.templateName} onChange={(e) => set("templateName", e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))} />
        </label>
        <label style={{ flex: "1 1 120px" }}>
          Knopf „Ja“
          <input value={s.yesLabel} maxLength={20} onChange={(e) => set("yesLabel", e.target.value)} />
        </label>
        <label style={{ flex: "1 1 120px" }}>
          Knopf „Nein“
          <input value={s.noLabel} maxLength={20} onChange={(e) => set("noLabel", e.target.value)} />
        </label>
      </div>
      <p className="small">
        Stand der Vorlage:{" "}
        {tpl ? (
          <>
            <span className={`badge ${tplReady ? "ok" : "warn"}`}>{WA_TEMPLATE_STATUS_LABEL[tpl.status] ?? tpl.status}</span>{" "}
            {!tplReady && "Bis zur Freigabe warten neue Anfragen (bis zu 7 Tage)."}
            {!buttonsMatch && <span className="error-text"> Die Knöpfe der Vorlage heißen {tpl.buttons.map((b) => `„${b}“`).join(", ")} – bitte oben gleich schreiben.</span>}
          </>
        ) : (
          <span className="error-text">Noch nicht angelegt – unten unter „Vorlagen“ mit dem Vorschlag „Bestätigung der Einwilligung“ einreichen.</span>
        )}
      </p>
      {s.enabled && !tplReady && <p className="msg warn small">Eingeschaltet, aber die Vorlage ist noch nicht freigegeben – das Häkchen erscheint schon, die Nachricht folgt nach Freigabe.</p>}
      <details>
        <summary>Antworten an den Kunden</summary>
        <label>
          Nach „{s.yesLabel}“
          <textarea rows={2} value={s.thanksText} maxLength={1000} onChange={(e) => set("thanksText", e.target.value)} />
        </label>
        <label>
          Nach „{s.noLabel}“
          <textarea rows={2} value={s.declinedText} maxLength={1000} onChange={(e) => set("declinedText", e.target.value)} />
        </label>
        <label>
          Nach „Stopp“
          <textarea rows={2} value={s.stopText} maxLength={1000} onChange={(e) => set("stopText", e.target.value)} />
        </label>
        <label>
          Frage für „Zustimmung erfragen“ im Chat (mit Knöpfen, im 24-Stunden-Fenster)
          <textarea rows={3} value={s.askText} maxLength={1000} onChange={(e) => set("askText", e.target.value)} />
        </label>
      </details>

      <h3>2. WhatsApp-Link für Bestandskunden</h3>
      <p className="small muted">
        Für Newsletter, E-Mail-Signatur, Rechnung oder Website. Der Link öffnet WhatsApp mit dem Text unten. Schickt die Person ihn ab, gilt das als Einwilligung und das
        Gespräch ist sofort offen. Wird der Text geändert, zählt nur noch der neue Text.
      </p>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <label style={{ flex: "3 1 300px" }}>
          Vorbereiteter Text
          <textarea rows={2} value={s.linkText} maxLength={300} onChange={(e) => set("linkText", e.target.value)} />
        </label>
        <label style={{ flex: "1 1 160px" }}>
          WhatsApp-Nummer
          <input value={s.businessPhone} onChange={(e) => set("businessPhone", e.target.value)} />
        </label>
      </div>
      <p className="small">
        Link:{" "}
        <a href={data.link} target="_blank" rel="noopener">
          {data.link.length > 70 ? `${data.link.slice(0, 70)}…` : data.link}
        </a>{" "}
        <button type="button" className="linklike small" onClick={() => void navigator.clipboard.writeText(data.link)}>
          kopieren
        </button>{" "}
        ·{" "}
        <button type="button" className="linklike small" onClick={() => void navigator.clipboard.writeText(embedLink)}>
          als HTML kopieren
        </button>
        <br />
        <span className="muted">Der Link gilt erst nach „Speichern“ mit neuem Text. Bitte einmal selbst ausprobieren.</span>
      </p>

      <h3>3. WordPress-Formulare (Contact Form 7)</h3>
      <p className="small muted">
        Im Formular ein Häkchen mit dem Feldnamen <code>whatsapp</code> und dem Text von oben einfügen, z. B.{" "}
        <code>[checkbox whatsapp use_label_element "{s.checkboxText.slice(0, 40)}…"]</code>. Im Schnipsel (Code Snippets) in die gesendete Liste die Zeile{" "}
        <code>{`'whatsapp' => isset($_POST['whatsapp']) ? (array) $_POST['whatsapp'] : [],`}</code> ergänzen. Eine Telefonnummer muss im Formular vorhanden sein.
      </p>

      <div className="row" style={{ gap: 8, alignItems: "center", marginTop: 8 }}>
        <button type="button" onClick={() => void save()} disabled={busy}>
          Speichern
        </button>
        {msg && <span className={`small ${msg.ok ? "ok-text" : "error-text"}`}>{msg.text}</span>}
      </div>

      {data.recent.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary>Letzte Anfragen ({data.recent.length})</summary>
          <table className="table small">
            <thead>
              <tr>
                <th>Wann</th>
                <th>Kontakt</th>
                <th>Weg</th>
                <th>Stand</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((r) => (
                <tr key={r.id}>
                  <td>{when(r.created_at)}</td>
                  <td>{[r.first_name, r.last_name].filter(Boolean).join(" ") || r.company || "–"}</td>
                  <td>{KIND_LABEL[r.kind] ?? r.kind}{r.source && r.kind === "form" ? ` (${r.source})` : ""}</td>
                  <td>
                    {REQ_STATUS[r.status] ?? r.status}
                    {r.error ? <span className="muted"> – {r.error}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
const KIND_LABEL: Record<string, string> = { form: "Formular", chat: "Chat (Knöpfe)", template: "Chat (Vorlage)", link: "WhatsApp-Link", stop: "„Stopp“", manual: "von Hand" };
const REQ_STATUS: Record<string, string> = {
  pending: "wartet auf Versand",
  sent: "gesendet, keine Antwort",
  granted: "✓ eingewilligt",
  declined: "abgelehnt",
  revoked: "widerrufen",
  failed: "fehlgeschlagen",
  skipped: "übersprungen",
};

export function TemplatesCard() {
  const [data, setData] = useState<{ templates: WaTemplateInfo[]; syncedAt: string | null; suggestions: WaTemplateDraftInput[]; configured: boolean } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<WaTemplateDraftInput | null>(null);
  const load = () =>
    whatsappApi
      .templates()
      .then(setData)
      .catch((e) => setMsg({ ok: false, text: msgOf(e) }));
  useEffect(() => {
    void load();
  }, []);
  const sync = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await whatsappApi.syncTemplates();
      setMsg({ ok: true, text: `Abgeglichen: ${r.total} Vorlage(n) bei Meta${r.added ? `, ${r.added} neu` : ""}${r.removed ? `, ${r.removed} entfernt` : ""}.` });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };
  const del = async (t: WaTemplateInfo) => {
    if (!window.confirm(`Vorlage „${t.name}“ bei Meta löschen? Den Namen kann man danach 30 Tage lang nicht neu verwenden.`)) return;
    try {
      await whatsappApi.deleteTemplate(t.id);
      await load();
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    }
  };
  if (!data) return <div className="card"><h2>Vorlagen</h2><p className="small muted">{msg?.text ?? "Lädt …"}</p></div>;
  const existing = new Set(data.templates.map((t) => t.name));
  return (
    <div className="card">
      <h2>Vorlagen</h2>
      <p className="small muted">
        Mit Vorlagen schreiben Sie Personen <strong>mit Einwilligung</strong> von sich aus an – auch wenn die letzte Nachricht länger als 24 Stunden her ist (Termin, Rückfrage,
        Fotos). Meta prüft jede Vorlage vorher (meist Minuten bis wenige Stunden) und berechnet je zugestellter Nachricht einen kleinen Betrag; „Marketing“ ist teurer als
        „Service“. Werbung bitte nur als „Marketing“ – Meta stuft falsch eingeordnete Vorlagen sonst selbst um.
      </p>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="secondary" disabled={busy || !data.configured} onClick={() => void sync()}>
          Mit Meta abgleichen
        </button>
        <button type="button" disabled={!data.configured} onClick={() => setDraft({ name: "", category: "UTILITY", body: "Guten Tag {{name}},\n\n", footer: "Müller systems GmbH", buttons: [], fallbacks: { name: "liebe Kundin, lieber Kunde" } })}>
          + Neue Vorlage
        </button>
        <span className="small muted">{data.syncedAt ? `zuletzt abgeglichen ${when(data.syncedAt)}` : "noch nicht abgeglichen"}</span>
        {msg && <span className={`small ${msg.ok ? "ok-text" : "error-text"}`}>{msg.text}</span>}
      </div>
      {data.templates.length > 0 && (
        <table className="table small" style={{ marginTop: 10 }}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Art</th>
              <th>Stand</th>
              <th>Text</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.templates.map((t) => (
              <tr key={t.id}>
                <td>
                  <code>{t.name}</code>
                  {t.language !== "de" && <span className="muted"> ({t.language})</span>}
                </td>
                <td>{WA_TEMPLATE_CATEGORY_LABEL[t.category ?? ""] ?? t.category ?? "–"}</td>
                <td>
                  <span className={`badge ${t.status === "APPROVED" ? "ok" : t.status === "PENDING" ? "warn" : "error"}`}>{WA_TEMPLATE_STATUS_LABEL[t.status] ?? t.status}</span>
                  {t.rejectedReason && <div className="muted">Grund: {t.rejectedReason}</div>}
                  {!t.sendable && <div className="muted">im Cockpit nicht sendbar (Bild/Variable in Kopfzeile oder Knopf)</div>}
                </td>
                <td style={{ maxWidth: 380 }}>
                  <div className="wa-tpl-text">{t.body}</div>
                  {t.buttons.length > 0 && <div className="muted">Knöpfe: {t.buttons.join(" · ")}</div>}
                  <Fallbacks t={t} onSaved={load} />
                </td>
                <td>
                  <button type="button" className="linklike small" onClick={() => void del(t)}>
                    löschen
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3 style={{ marginTop: 14 }}>Vorschläge</h3>
      <div className="wa-tpl-suggestions">
        {data.suggestions.map((sg) => (
          <button key={sg.name} type="button" className="secondary" disabled={existing.has(sg.name) || !data.configured} onClick={() => setDraft(sg)}>
            {existing.has(sg.name) ? "✓ " : "+ "}
            {sg.title ?? sg.name}
          </button>
        ))}
      </div>
      {draft && (
        <TemplateEditor
          initial={draft}
          onClose={() => setDraft(null)}
          onCreated={async () => {
            setDraft(null);
            setMsg({ ok: true, text: "Bei Meta eingereicht. Der Stand aktualisiert sich mit „Mit Meta abgleichen“." });
            await load();
          }}
        />
      )}
    </div>
  );
}

function Fallbacks({ t, onSaved }: { t: WaTemplateInfo; onSaved: () => void }) {
  const contactVars = t.variables.filter((v) => waIsContactVariable(v));
  const [open, setOpen] = useState(false);
  const [fb, setFb] = useState(t.fallbacks);
  if (!contactVars.length || t.paramFormat !== "NAMED") return null;
  if (!open)
    return (
      <button type="button" className="linklike small" onClick={() => setOpen(true)}>
        Wenn leer: {contactVars.map((v) => `{{${v}}} → ${t.fallbacks[v] ? `„${t.fallbacks[v]}“` : "–"}`).join(", ")}
      </button>
    );
  return (
    <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
      {contactVars.map((v) => (
        <label key={v} className="small">
          {`{{${v}}}`} wenn leer
          <input value={fb[v] ?? ""} maxLength={100} onChange={(e) => setFb({ ...fb, [v]: e.target.value })} />
        </label>
      ))}
      <button
        type="button"
        className="small"
        onClick={async () => {
          await whatsappApi.saveTemplateFallbacks(t.id, fb);
          setOpen(false);
          onSaved();
        }}
      >
        Speichern
      </button>
    </div>
  );
}

function TemplateEditor({ initial, onClose, onCreated }: { initial: WaTemplateDraftInput; onClose: () => void; onCreated: () => void }) {
  const [d, setD] = useState<WaTemplateDraftInput>(initial);
  const [title, setTitle] = useState(initial.title ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useMemo(() => normalizeWaTemplateDraft(d), [d]);
  const vars = waTemplateVariables(d.body);
  const example = waFillTemplate(d.body, Object.fromEntries(vars.map((v) => [v, waExampleValue(v)])));
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await whatsappApi.createTemplate(d);
      onCreated();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(760px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="WhatsApp-Vorlage anlegen">
        <h2>WhatsApp-Vorlage anlegen</h2>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <label style={{ flex: "2 1 220px" }}>
            Bezeichnung
            <input
              value={title}
              placeholder="z. B. Terminvorschlag"
              onChange={(e) => {
                setTitle(e.target.value);
                if (!initial.name) setD({ ...d, name: waTemplateNameFrom(e.target.value) });
              }}
            />
          </label>
          <label style={{ flex: "2 1 200px" }}>
            Name bei Meta
            <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "") })} />
          </label>
          <label style={{ flex: "1 1 140px" }}>
            Art
            <select value={d.category} onChange={(e) => setD({ ...d, category: e.target.value === "MARKETING" ? "MARKETING" : "UTILITY" })}>
              <option value="UTILITY">Service (Termin, Rückfrage)</option>
              <option value="MARKETING">Marketing (Angebote, Werbung)</option>
            </select>
          </label>
        </div>
        <label>
          Text ({d.body.length}/{WA_TEMPLATE_BODY_MAX}) – Platzhalter wie {"{{name}}"}, {"{{vorname}}"} füllt das Cockpit aus dem Kontakt; eigene wie {"{{termin}}"} tragen Sie beim
          Senden ein.
          <textarea rows={7} value={d.body} maxLength={WA_TEMPLATE_BODY_MAX} onChange={(e) => setD({ ...d, body: e.target.value })} />
        </label>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <label style={{ flex: "2 1 220px" }}>
            Fußzeile (freiwillig, ohne Platzhalter)
            <input value={d.footer} maxLength={60} onChange={(e) => setD({ ...d, footer: e.target.value })} />
          </label>
          {[0, 1, 2].map((i) => (
            <label key={i} style={{ flex: "1 1 120px" }}>
              Knopf {i + 1}
              <input
                value={d.buttons[i] ?? ""}
                maxLength={25}
                placeholder={i === 0 ? "z. B. Passt" : ""}
                onChange={(e) => {
                  const b = [...d.buttons];
                  b[i] = e.target.value;
                  setD({ ...d, buttons: b.filter((x, j) => x || j < i) });
                }}
              />
            </label>
          ))}
        </div>
        {vars.filter((v) => waIsContactVariable(v)).length > 0 && (
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            {vars
              .filter((v) => waIsContactVariable(v))
              .map((v) => (
                <label key={v} style={{ flex: "1 1 200px" }}>
                  {`{{${v}}}`} wenn beim Kontakt leer
                  <input value={d.fallbacks[v] ?? ""} maxLength={100} onChange={(e) => setD({ ...d, fallbacks: { ...d.fallbacks, [v]: e.target.value } })} />
                </label>
              ))}
          </div>
        )}
        <div className="small muted" style={{ marginTop: 8 }}>
          So sieht es aus (Beispieldaten):
        </div>
        <div className="wa-tpl-preview">
          <div className="wa-bubble out tail">
            <span className="wa-body">{example}</span>
            {d.footer && <div className="small muted">{d.footer}</div>}
          </div>
          {d.buttons.filter(Boolean).length > 0 && (
            <div className="wa-tpl-buttons">
              {d.buttons.filter(Boolean).map((b) => (
                <span key={b}>{b}</span>
              ))}
            </div>
          )}
        </div>
        {check.errors.length > 0 && (
          <ul className="small error-text">
            {check.errors.map((e, i) => (
              <li key={i}>{e.message}</li>
            ))}
          </ul>
        )}
        {err && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" disabled={busy || check.errors.length > 0} onClick={() => void submit()}>
            {busy ? "Reicht ein …" : "Bei Meta zur Prüfung einreichen"}
          </button>
        </div>
      </div>
    </div>
  );
}
