/**
 * WhatsApp-Postfach (Phase 7, Etappe 1): Gespräche links, Verlauf rechts, Antworten im 24-Stunden-Fenster.
 * Außerdem: Einrichtungsseite (Einstellungen → WhatsApp) und Kasten im Kontaktfenster.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, crmApi, whatsappApi, type CrmContactRow, type WaIceBreakerData, type WaIceBreakerItem, type WaMessage, type WaStatus, type WaThread } from "./api";
import { ContactModal } from "./ContactsPage";
import { normalizeWaIceBreakers } from "@pv/shared";

const TIME = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
const DATE = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "Europe/Berlin" });
const DAY = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" });
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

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

function windowLabel(t: WaThread): string {
  if (!t.windowEndsAt) return "Noch keine Nachricht der Person";
  if (!t.windowOpen) return "24-Stunden-Fenster geschlossen";
  const ms = Date.parse(t.windowEndsAt) - Date.now();
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `Antworten möglich noch ${h > 0 ? `${h} Std. ` : ""}${m} Min.`;
}

export function WhatsAppPage({ id }: { id: string | null }) {
  const [filter, setFilter] = useState<"open" | "unread" | "done" | "all">(() => (sessionStorage.getItem("pv.waFilter") as "open") ?? "open");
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
    <div className="wa-page">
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
              <a href={`#/whatsapp/${t.id}`} className={`wa-thread${t.id === id ? " active" : ""}${t.unread ? " unread" : ""}`}>
                <span className="wa-thread-top">
                  <strong>{threadName(t)}</strong>
                  <span className="small muted">{shortTime(t.last_message_at)}</span>
                </span>
                <span className="wa-thread-bottom">
                  <span className="wa-preview">{t.last_preview ?? ""}</span>
                  {t.unread > 0 && <span className="nav-badge">{t.unread}</span>}
                </span>
                {t.topic && <span className="small muted">💬 {t.topic}</span>}
                {!t.contact_id && <span className="small muted">kein Kontakt zugeordnet</span>}
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <section className="wa-chat card">
        {id ? <ChatView id={id} onChanged={load} key={id} /> : <p className="muted">Gespräch links auswählen.</p>}
      </section>
    </div>
  );
}

function ChatView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [thread, setThread] = useState<WaThread | null>(null);
  const [messages, setMessages] = useState<WaMessage[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contactOpen, setContactOpen] = useState(false);
  const [assign, setAssign] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const count = useRef(0);

  const load = useCallback(
    (first = false) =>
      whatsappApi
        .thread(id)
        .then((r) => {
          setThread(r.thread);
          setMessages(r.messages);
          if (first) onChanged();
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))),
    [id, onChanged],
  );

  useEffect(() => {
    void load(true);
    const iv = setInterval(() => void load(), 10_000);
    return () => clearInterval(iv);
  }, [load]);

  useEffect(() => {
    if (messages.length !== count.current) bottom.current?.scrollIntoView({ block: "end" });
    count.current = messages.length;
  }, [messages]);

  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await whatsappApi.reply(id, text);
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

  const setStatus = async (status: "open" | "done") => {
    await whatsappApi.update(id, { status });
    await load();
    onChanged();
  };

  if (!thread) return error ? <p className="msg error">{error}</p> : <p>Lade …</p>;

  let lastDay = "";
  return (
    <div className="wa-chat-inner">
      <div className="wa-chat-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ margin: 0 }}>{threadName(thread)}</h2>
          <div className="small muted">
            {thread.wa_phone ?? "ohne Telefonnummer"}
            {thread.profile_name && thread.profile_name !== threadName(thread) ? ` · WhatsApp-Name: ${thread.profile_name}` : ""}
          </div>
          <div className="small">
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
        {thread.status === "open" ? (
          <button type="button" className="secondary" onClick={() => void setStatus("done")}>
            ✓ Erledigt
          </button>
        ) : (
          <button type="button" className="secondary" onClick={() => void setStatus("open")}>
            Wieder öffnen
          </button>
        )}
      </div>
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
        {messages.map((m) => {
          const k = dayKey(m.created_at);
          const showDay = k !== lastDay;
          lastDay = k;
          return (
            <div key={m.id}>
              {showDay && <div className="wa-day">{DAY.format(new Date(m.created_at))}</div>}
              <div className={`wa-bubble ${m.direction}${m.status === "failed" ? " failed" : ""}`}>
                <div className="wa-body">{m.body}</div>
                <div className="wa-meta">
                  {m.direction === "out" && m.sent_by ? `${m.sent_by.split("@")[0]} · ` : ""}
                  {TIME.format(new Date(m.created_at))}
                  {m.direction === "out" && <span title={m.status}> {m.status === "read" ? "✓✓ gelesen" : m.status === "delivered" ? "✓✓" : m.status === "sent" ? "✓" : m.status === "failed" ? "⚠ nicht zugestellt" : "…"}</span>}
                </div>
                {m.status === "failed" && <div className="wa-error">{m.errorHint ?? m.error_title ?? "Nicht zugestellt"}</div>}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      <div className="wa-compose">
        <div className={`small ${thread.windowOpen ? "muted" : "warn-text"}`}>{windowLabel(thread)}</div>
        {error && <p className="msg error small">{error}</p>}
        <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
          <textarea
            rows={3}
            value={text}
            disabled={!thread.windowOpen || busy}
            placeholder={thread.windowOpen ? "Antwort schreiben … (Strg+Enter sendet)" : "Freie Antworten nur innerhalb von 24 Stunden nach der letzten Nachricht der Person."}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
            }}
            style={{ flex: 1, resize: "vertical" }}
            maxLength={4096}
          />
          <button type="button" onClick={() => void send()} disabled={!thread.windowOpen || busy || !text.trim()}>
            {busy ? "Sende …" : "Senden"}
          </button>
        </div>
      </div>
      {contactOpen && thread.contact_id && <ContactModal id={thread.contact_id} onClose={() => setContactOpen(false)} />}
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
  useEffect(() => {
    whatsappApi
      .contact(contactId)
      .then((r) => setThreads(r.threads))
      .catch(() => setThreads([]));
  }, [contactId]);
  if (!threads.length) return null;
  return (
    <>
      <h3 className="contact-section">WhatsApp</h3>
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
    </>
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
        <a href="#/whatsapp">WhatsApp</a>. Freie Antworten sind bis 24 Stunden nach der letzten Kundennachricht möglich und kosten nichts. Vorlagen,
        Einwilligungs-Häkchen, Automationen und Rundschreiben folgen in den nächsten Ausbaustufen.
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
      {status?.configured && <IceBreakersCard />}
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
