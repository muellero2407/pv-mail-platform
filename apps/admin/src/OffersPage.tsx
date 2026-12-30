/**
 * Offene Angebote (Kontakte → Offene Angebote): Projekte mit verschicktem Angebot ohne Auftrag,
 * WhatsApp-Stand je Kunde und Nachfass-Schritte (Anrufliste, Vermerk, Photovate-Aufgabe, Mail mit WhatsApp-Link, Vorlage).
 * WhatsApp-Vorlagen gehen nur an Kunden, die eingewilligt haben – ohne Einwilligung schickt das Cockpit nie eine WhatsApp.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OFFER_PLACEHOLDERS, OFFER_WA_BUTTON, OFFER_WA_HINT, WA_CONSENT_METHOD_LABEL, WA_MANUAL_METHODS, type WaConsentMethod } from "@pv/shared";
import { ApiError, crmWriteApi, request, whatsappApi } from "./api";
import { ContactModal } from "./ContactsPage";
import { TemplateSendModal, msgOf } from "./WhatsAppConsent";

type WaState = "none" | "requested" | "granted" | "declined";
interface Offer {
  dealId: string;
  dealNumber: string | null;
  statusId: string | null;
  projectType: string | null;
  amount: number | null;
  since: string | null;
  sinceApprox: boolean;
  days: number | null;
  contact: { id: string; name: string; company: string | null; email: string | null; phone: string | null; phoneType: string | null; status: string };
  wa: WaState;
  lastAction: { kind: string; at: string; by: string } | null;
  lastMailAt: string | null;
}
interface OffersData {
  statuses: { id: string; name: string; count: number }[];
  defaultStatusIds: string[];
  offers: Offer[];
  truncated: boolean;
  syncSince: string;
  statusesAsOrder?: string[];
  mail: { subject: string; body: string; defaults: { subject: string; body: string }; sender: string; link: string; linkText: string; gapDays: number };
}
type MailResult = { sent: number; skipped: { dealId: string; reason: string }[]; failed: { dealId: string; reason: string }[] };

const offersApi = {
  list: (q: string) => request<OffersData>(`/api/admin/offers${q}`),
  mail: (body: Record<string, unknown>) => request<MailResult & { ok?: boolean; to?: string }>("/api/admin/offers/mail", { method: "POST", body: JSON.stringify({ ...body, confirm: true }) }),
  tasks: (body: Record<string, unknown>) => request<{ queued: number; existing: number }>("/api/admin/offers/tasks", { method: "POST", body: JSON.stringify({ ...body, confirm: true }) }),
  preview: (body: Record<string, unknown>) =>
    request<{ subject: string; html: string; to: string | null }>("/api/admin/offers/mail/preview", { method: "POST", body: JSON.stringify(body) }),
  actions: (dealIds: string[], kind: "record" | "template") => request<{ ok: true }>("/api/admin/offers/actions", { method: "POST", body: JSON.stringify({ dealIds, kind }) }),
};

const WA_LABEL: Record<WaState, [string, string]> = {
  none: ["noch nicht gefragt", "neutral"],
  requested: ["angefragt", "info"],
  granted: ["eingewilligt", "ok"],
  declined: ["abgelehnt", "error"],
};
const ACTION_LABEL: Record<string, string> = { mail: "Nachfass-Mail", task: "Photovate-Aufgabe", template: "WhatsApp-Vorlage", record: "WhatsApp-Antwort vermerkt" };
const SKIP_LABEL: Record<string, string> = {
  same_contact: "gleicher Kunde mehrfach ausgewählt",
  no_email: "ohne E-Mail-Adresse",
  email_blocked: "E-Mail abgemeldet/unzustellbar",
  wa_granted: "schon per WhatsApp erreichbar",
  wa_declined: "WhatsApp abgelehnt",
  recent_mail: "Nachfass-Mail kürzlich erhalten",
  suppressed: "auf der Sperrliste",
  not_found: "nicht gefunden",
};
const ERR: Record<string, string> = {
  subject_required: "Bitte einen Betreff eingeben.",
  subject_too_long: "Der Betreff ist zu lang (höchstens 150 Zeichen).",
  body_required: "Bitte einen Text eingeben.",
  body_too_long: "Der Text ist zu lang (höchstens 3.000 Zeichen).",
  button_required: `Der Text muss genau einmal ${OFFER_WA_BUTTON} enthalten – dort erscheint der WhatsApp-Knopf.`,
  title_required: "Bitte einen Titel eingeben.",
  no_selection: "Keine Kunden ausgewählt.",
};
const errOf = (e: unknown) => (e instanceof ApiError && ERR[e.message] ? ERR[e.message]! : msgOf(e));
const DT = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" });
const MONTH = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric", timeZone: "Europe/Berlin" });
const eur = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const FILTER_KEY = "pv.offerFilters";

interface Filters {
  status: string[] | null; // null = Vorgabe vom Server
  range: string; // all | 14 | 28 | m0 | m1 | custom
  from: string;
  to: string;
  basis: "status" | "created";
  phone: "all" | "mobile" | "other";
  wa: "all" | WaState;
}
function loadFilters(): Filters {
  const d: Filters = { status: null, range: "28", from: "", to: "", basis: "status", phone: "all", wa: "all" };
  try {
    return { ...d, ...(JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? "{}") as Partial<Filters>) };
  } catch {
    return d;
  }
}
function monthRange(offset: number): { from: string; to: string; label: string } {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - offset, 1);
  const last = new Date(now.getFullYear(), now.getMonth() - offset + 1, 0);
  return { from: ymd(first), to: ymd(last), label: MONTH.format(first) };
}
function query(f: Filters): string {
  const p = new URLSearchParams({ basis: f.basis });
  if (f.range === "14" || f.range === "28") p.set("days", f.range);
  else if (f.range === "m0" || f.range === "m1") {
    const m = monthRange(f.range === "m0" ? 0 : 1);
    p.set("from", m.from);
    p.set("to", m.to);
  } else if (f.range === "custom") {
    if (f.from) p.set("from", f.from);
    if (f.to) p.set("to", f.to);
  }
  return `?${p.toString()}`;
}

export function OffersPage() {
  const [f, setF] = useState<Filters>(loadFilters);
  const [data, setData] = useState<OffersData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "mail" | "task" | "template" | { record: Offer }>(null);
  const [toast, setToast] = useState<string | null>(null);
  const q = query(f);

  const load = useCallback(() => {
    offersApi
      .list(q)
      .then((d) => {
        setData(d);
        setErr(null);
      })
      .catch((e) => setErr(errOf(e)));
  }, [q]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify(f));
  }, [f]);
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(h);
  }, [toast]);

  const statusIds = f.status ?? data?.defaultStatusIds ?? [];
  const base = useMemo(() => (data?.offers ?? []).filter((o) => o.statusId && statusIds.includes(o.statusId)), [data, statusIds]);
  const visible = useMemo(
    () =>
      base.filter(
        (o) =>
          (f.phone === "all" || (f.phone === "mobile" ? o.contact.phoneType === "mobile" : o.contact.phoneType !== "mobile")) && (f.wa === "all" || o.wa === f.wa),
      ),
    [base, f.phone, f.wa],
  );
  useEffect(() => {
    setSel((s) => {
      const ids = new Set(visible.map((o) => o.dealId));
      const next = new Set([...s].filter((id) => ids.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [visible]);
  const selected = visible.filter((o) => sel.has(o.dealId));
  const grantedContacts = [...new Set(selected.filter((o) => o.wa === "granted").map((o) => o.contact.id))];
  const set = (patch: Partial<Filters>) => setF((o) => ({ ...o, ...patch }));
  const toggleStatus = (id: string) => set({ status: statusIds.includes(id) ? statusIds.filter((x) => x !== id) : [...statusIds, id] });
  const allOn = visible.length > 0 && visible.every((o) => sel.has(o.dealId));

  const downloadCsv = () => {
    const rows = [["Name", "Firma", "Telefon", "Art", "E-Mail", "Projekt", "Projektart", "Summe", "Angebot seit", "WhatsApp", "Zuletzt"]].concat(
      selected.map((o) => [
        o.contact.name,
        o.contact.company ?? "",
        o.contact.phone ?? "",
        o.contact.phoneType === "mobile" ? "Handy" : o.contact.phoneType === "landline" ? "Festnetz" : "",
        o.contact.email ?? "",
        o.dealNumber ?? "",
        o.projectType ?? "",
        o.amount ? String(Math.round(o.amount)) : "",
        o.since ? `${o.sinceApprox ? "ca. " : ""}${DT.format(new Date(o.since))}` : "",
        WA_LABEL[o.wa][0],
        o.lastAction ? `${ACTION_LABEL[o.lastAction.kind] ?? o.lastAction.kind} ${DT.format(new Date(o.lastAction.at))}` : "",
      ]),
    );
    const cell = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const csv = "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `anrufliste-offene-angebote-${ymd(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const m0 = monthRange(0);
  const m1 = monthRange(1);
  return (
    <>
      <h1>Offene Angebote</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Kunden mit verschicktem Angebot ohne Auftrag – aus Photovate, beim Abgleich alle 15 Minuten aktualisiert. Hier sehen Sie, wer schon per WhatsApp erreichbar ist, und
        können nachfassen. Eine WhatsApp-Vorlage geht nur an Kunden, die eingewilligt haben.
      </p>

      <div className="card offer-filters">
        <div>
          <div className="offer-filter-title">Projektstatus</div>
          {data && (data.statusesAsOrder?.length ?? 0) > 0 && (
            <p className="msg warn small" style={{ margin: "4px 0 8px" }}>
              {data.statuses.length === 0 ? "Keine offenen Status übrig: " : "Ausgeblendet, weil als Auftrag markiert: "}
              {data.statusesAsOrder!.map((n) => `„${n}“`).join(", ")}.{" "}
              Unter <a href="#/einstellungen/auswertung">Einstellungen → Auswertung</a> sollten nur Status angehakt sein, die wirklich einen Auftrag bedeuten (z. B. „Won“).
            </p>
          )}
          <div className="chips">
            {(data?.statuses ?? []).map((s) => (
              <button key={s.id} type="button" className={`chip ${statusIds.includes(s.id) ? "on" : ""}`} onClick={() => toggleStatus(s.id)}>
                {s.name}
                <i className="chip-n">{s.count}</i>
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="offer-filter-title">Zeitraum</div>
          <div className="row wrap" style={{ gap: 6 }}>
            <select value={f.range} onChange={(e) => set({ range: e.target.value })}>
              <option value="all">Alle</option>
              <option value="14">Letzte 2 Wochen</option>
              <option value="28">Letzte 4 Wochen</option>
              <option value="m0">{m0.label}</option>
              <option value="m1">{m1.label}</option>
              <option value="custom">Eigener Zeitraum …</option>
            </select>
            <select value={f.basis} onChange={(e) => set({ basis: e.target.value as Filters["basis"] })} title="Worauf sich der Zeitraum bezieht">
              <option value="status">Status seit</option>
              <option value="created">Projekt angelegt</option>
            </select>
          </div>
          {f.range === "custom" && (
            <div className="row wrap" style={{ gap: 6, marginTop: 6, alignItems: "center" }}>
              <input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} style={{ flex: "0 1 160px" }} /> bis{" "}
              <input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} style={{ flex: "0 1 160px" }} />
            </div>
          )}
        </div>
        <div>
          <div className="offer-filter-title">Telefon</div>
          <div className="chips">
            {(
              [
                ["all", "Alle"],
                ["mobile", "Handy"],
                ["other", "Festnetz / keine"],
              ] as const
            ).map(([v, l]) => (
              <button key={v} type="button" className={`chip ${f.phone === v ? "on" : ""}`} onClick={() => set({ phone: v })}>
                {l}
                {v === "mobile" && <i className="chip-n">{base.filter((o) => o.contact.phoneType === "mobile").length}</i>}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="offer-filter-title">WhatsApp</div>
          <div className="chips">
            <button type="button" className={`chip ${f.wa === "all" ? "on" : ""}`} onClick={() => set({ wa: "all" })}>
              Alle
            </button>
            {(Object.keys(WA_LABEL) as WaState[]).map((k) => (
              <button key={k} type="button" className={`chip ${f.wa === k ? "on" : ""}`} onClick={() => set({ wa: k })}>
                {WA_LABEL[k][0]}
                <i className="chip-n">{base.filter((o) => o.wa === k).length}</i>
              </button>
            ))}
          </div>
        </div>
        {f.basis === "status" && (
          <p className="small muted" style={{ gridColumn: "1 / -1", margin: 0 }}>
            Wann ein Projekt seinen Status erreicht hat, kennt das Cockpit erst seit dem ersten Abgleich ({data ? new Date(data.syncSince).toLocaleDateString("de-DE") : "…"}).
            Für ältere Projekte zählt ersatzweise das Anlagedatum in Photovate („ca.“).
          </p>
        )}
      </div>

      {err && <p className="msg error">{err}</p>}
      {!data ? (
        !err && <div className="card">Lädt …</div>
      ) : (
        <>
          <div className="kpis">
            <div className="kpi">
              <div className="kpi-value">{base.length}</div>
              <div className="kpi-label">Angebote</div>
            </div>
            <div className="kpi">
              <div className="kpi-value">{eur(base.reduce((s, o) => s + (o.amount ?? 0), 0))}</div>
              <div className="kpi-label">Angebotssumme</div>
            </div>
            <div className="kpi">
              <div className="kpi-value">{base.filter((o) => o.contact.phoneType === "mobile").length}</div>
              <div className="kpi-label">mit Handynummer</div>
            </div>
            <div className="kpi">
              <div className="kpi-value">{base.filter((o) => o.wa === "granted").length}</div>
              <div className="kpi-label">per WhatsApp erreichbar</div>
            </div>
            <div className="kpi">
              <div className="kpi-value">{base.filter((o) => o.wa === "none" && o.contact.phoneType === "mobile").length}</div>
              <div className="kpi-label">noch nicht gefragt (Handy)</div>
            </div>
          </div>

          <div className="card" style={{ padding: "8px 8px 4px" }}>
            {data.truncated && <p className="msg warn small">Es werden nur die neuesten 1.000 Projekte gezeigt – bitte den Zeitraum eingrenzen.</p>}
            <div className="table-wrap">
              <table className="offer-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={allOn}
                        title="Alle auswählen"
                        onChange={(e) => setSel(e.target.checked ? new Set(visible.map((o) => o.dealId)) : new Set())}
                      />
                    </th>
                    <th>Kunde</th>
                    <th>Projekt</th>
                    <th>Summe</th>
                    <th>Angebot seit</th>
                    <th>Telefon</th>
                    <th>WhatsApp</th>
                    <th>Zuletzt</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((o) => (
                    <tr key={o.dealId} className={sel.has(o.dealId) ? "selected" : ""}>
                      <td>
                        <input
                          type="checkbox"
                          checked={sel.has(o.dealId)}
                          onChange={() =>
                            setSel((s) => {
                              const n = new Set(s);
                              if (n.has(o.dealId)) n.delete(o.dealId);
                              else n.add(o.dealId);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td>
                        <button type="button" className="linklike" onClick={() => setOpen(o.contact.id)}>
                          <b>{o.contact.name}</b>
                        </button>
                        {o.contact.company && <div className="small muted">{o.contact.company}</div>}
                      </td>
                      <td className="nowrap">
                        {o.dealNumber ?? "–"}
                        {o.projectType && <div className="small muted">{o.projectType}</div>}
                      </td>
                      <td className="nowrap">{o.amount ? eur(o.amount) : "–"}</td>
                      <td className="nowrap" title={o.since ? new Date(o.since).toLocaleString("de-DE") : ""}>
                        {o.days === null ? "–" : <span className={o.days > 14 ? "offer-old" : ""}>{`${o.sinceApprox ? "ca. " : ""}${o.days} ${o.days === 1 ? "Tag" : "Tage"}`}</span>}
                      </td>
                      <td className="nowrap">
                        {o.contact.phone ? (
                          <a href={`tel:${o.contact.phone}`} className="badge neutral" style={{ textDecoration: "none" }} title={o.contact.phone}>
                            {o.contact.phoneType === "mobile" ? "📱 Handy" : o.contact.phoneType === "landline" ? "☎ Festnetz" : "☎ Telefon"}
                          </a>
                        ) : (
                          <span className="small muted">keine</span>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${WA_LABEL[o.wa][1]}`}>{WA_LABEL[o.wa][0]}</span>
                      </td>
                      <td className="small muted">
                        {o.lastAction ? `${ACTION_LABEL[o.lastAction.kind] ?? o.lastAction.kind}, ${DT.format(new Date(o.lastAction.at))}` : "–"}
                      </td>
                      <td className="nowrap">
                        {o.wa !== "granted" && o.contact.phone && (
                          <button type="button" className="secondary" onClick={() => setModal({ record: o })} title="Antwort aus Telefonat oder Gespräch eintragen">
                            Vermerken
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && <p className="muted small" style={{ padding: 12 }}>Keine Angebote für diese Auswahl.</p>}
          </div>

          <div className="card">
            <b>Automatisch für neue Angebote</b>
            <p className="small muted" style={{ margin: "6px 0 10px" }}>
              Damit niemand vergessen wird: Die Automations-Vorlage „Angebot nachfassen“ legt nach 3 Werktagen im Status „Angebot verschickt“ eine Photovate-Aufgabe für
              den Vertrieb an – mit der Bitte, beim Nachfassen auch nach WhatsApp zu fragen.
            </p>
            <a className="button secondary-link" href="#/automationen?vorlagen=1">
              Automations-Vorlagen öffnen
            </a>
          </div>
        </>
      )}

      {selected.length > 0 && <div style={{ height: 72 }} aria-hidden="true" />}
      {selected.length > 0 && (
        <div className="offer-selbar" role="toolbar" aria-label="Aktionen für ausgewählte Angebote">
          <b>{selected.length} ausgewählt</b>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={downloadCsv}>
            ⬇ Anrufliste
          </button>
          <button type="button" className="secondary" onClick={() => setModal("task")}>
            ✓ Photovate-Aufgabe
          </button>
          <button type="button" className="secondary" onClick={() => setModal("mail")}>
            ✉ Nachfass-Mail mit WhatsApp-Link
          </button>
          <button
            type="button"
            className="offer-wa-btn"
            disabled={!grantedContacts.length}
            title={grantedContacts.length ? "" : "Nur an Kunden mit WhatsApp-Einwilligung"}
            onClick={() => setModal("template")}
          >
            💬 WhatsApp-Vorlage ({grantedContacts.length})
          </button>
          <button type="button" className="secondary" onClick={() => setSel(new Set())} title="Auswahl aufheben">
            ✕
          </button>
        </div>
      )}

      {modal === "mail" && data && (
        <MailModal
          offers={selected}
          text={data.mail}
          onClose={() => setModal(null)}
          onDone={(r) => {
            setModal(null);
            setSel(new Set());
            setToast(`${r.sent} ${r.sent === 1 ? "Mail" : "Mails"} versendet${r.skipped.length ? `, ${r.skipped.length} übersprungen` : ""}${r.failed.length ? `, ${r.failed.length} fehlgeschlagen` : ""}.`);
            load();
          }}
        />
      )}
      {modal === "task" && (
        <TaskModal
          offers={selected}
          onClose={() => setModal(null)}
          onDone={(r) => {
            setModal(null);
            setSel(new Set());
            setToast(`${r.queued} ${r.queued === 1 ? "Aufgabe" : "Aufgaben"} an Photovate übergeben${r.existing ? ` (${r.existing} heute schon angelegt)` : ""}.`);
            load();
          }}
        />
      )}
      {modal === "template" && (
        <TemplateSendModal
          target={{}}
          contactId={grantedContacts[0] ?? null}
          bulk={grantedContacts}
          onClose={() => {
            setModal(null);
            load();
          }}
          onSent={(r) => {
            const ids = selected.filter((o) => o.wa === "granted").map((o) => o.dealId);
            if (r?.sent) void offersApi.actions(ids, "template").then(load);
            if (r) setToast(`${r.sent} WhatsApp-${r.sent === 1 ? "Nachricht" : "Nachrichten"} gesendet${r.failed ? `, ${r.failed} fehlgeschlagen` : ""}.`);
          }}
        />
      )}
      {modal && typeof modal === "object" && (
        <RecordModal
          offer={modal.record}
          onClose={() => setModal(null)}
          onDone={(yes) => {
            setModal(null);
            setToast(yes ? `${modal.record.contact.name}: WhatsApp-Einwilligung gespeichert.` : `${modal.record.contact.name}: abgelehnt – Nummer steht auf der WhatsApp-Sperrliste.`);
            load();
          }}
        />
      )}
      {open && <ContactModal id={open} onClose={() => setOpen(null)} />}
      {toast && <div className="offer-toast">{toast}</div>}
    </>
  );
}

function RecordModal({ offer, onClose, onDone }: { offer: Offer; onClose: () => void; onDone: (yes: boolean) => void }) {
  const [yes, setYes] = useState(true);
  const [method, setMethod] = useState<WaConsentMethod>("phone");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await whatsappApi.setContactConsent(offer.contact.id, yes ? { status: "granted", method, note } : { status: "revoked", note: note || `Abgelehnt (${WA_CONSENT_METHOD_LABEL[method]})` });
      await offersApi.actions([offer.dealId], "record").catch(() => undefined);
      onDone(yes);
    } catch (e) {
      setErr(errOf(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box offer-modal" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="WhatsApp-Einwilligung vermerken">
        <h2>WhatsApp-Einwilligung vermerken</h2>
        <p className="small muted">
          {offer.contact.name} · Angebot {offer.dealNumber ?? ""} · {offer.contact.phone}
        </p>
        <div className="chips" style={{ marginBottom: 10 }}>
          <button type="button" className={`chip ${yes ? "on" : ""}`} onClick={() => setYes(true)}>
            ✓ Ja, per WhatsApp gerne
          </button>
          <button type="button" className={`chip ${!yes ? "on" : ""}`} onClick={() => setYes(false)}>
            ✕ Nein, bitte nicht
          </button>
        </div>
        <label>
          Wie gefragt?
          <select value={method} onChange={(e) => setMethod(e.target.value as WaConsentMethod)}>
            {WA_MANUAL_METHODS.map((m) => (
              <option key={m} value={m}>
                {WA_CONSENT_METHOD_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Notiz {yes ? "(Pflicht, wird als Nachweis gespeichert)" : "(freiwillig)"}
          <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="z. B. Nachfass-Anruf, möchte Rückfragen und Termin per WhatsApp" />
        </label>
        <p className="small muted">
          Nur eintragen, wenn der Kunde ausdrücklich zugestimmt hat. Gespeichert werden Datum, Uhrzeit, Ihre E-Mail-Adresse, Art und Notiz. „Nein“ setzt die Nummer auf die
          WhatsApp-Sperrliste.
        </p>
        {err && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" onClick={() => void save()} disabled={busy || (yes && note.trim().length < 5)}>
            Speichern
          </button>
        </div>
      </div>
    </div>
  );
}

function MailModal({ offers, text, onClose, onDone }: { offers: Offer[]; text: OffersData["mail"]; onClose: () => void; onDone: (r: MailResult) => void }) {
  const [subject, setSubject] = useState(text.subject);
  const [body, setBody] = useState(text.body);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<"preview" | "edit">("preview");
  const gapFrom = Date.now() - text.gapDays * 86_400_000;
  const seen = new Set<string>();
  const plan = offers.map((o) => {
    const reason =
      seen.has(o.contact.id)
        ? "same_contact"
        : !o.contact.email
          ? "no_email"
          : ["unsubscribed", "bounced", "complained"].includes(o.contact.status)
            ? "email_blocked"
            : o.wa === "granted"
              ? "wa_granted"
              : o.wa === "declined"
                ? "wa_declined"
                : o.lastMailAt && Date.parse(o.lastMailAt) > gapFrom
                  ? "recent_mail"
                  : null;
    if (!reason) seen.add(o.contact.id);
    return { o, reason };
  });
  const go = plan.filter((p) => !p.reason);
  const skipCount = new Map<string, number>();
  for (const p of plan) if (p.reason) skipCount.set(p.reason, (skipCount.get(p.reason) ?? 0) + 1);
  const buttons = body.split(OFFER_WA_BUTTON).length - 1;

  const test = async () => {
    setBusy("test");
    setMsg(null);
    try {
      const r = await offersApi.mail({ dealIds: [offers[0]!.dealId], subject, body, test: true });
      setMsg({ ok: true, text: `Testmail an ${r.to} verschickt (mit den Angaben von ${offers[0]!.contact.name}).` });
    } catch (e) {
      setMsg({ ok: false, text: errOf(e) });
    }
    setBusy(null);
  };
  const send = async () => {
    const ids = go.map((p) => p.o.dealId);
    const total: MailResult = { sent: 0, skipped: [], failed: [] };
    for (let i = 0; i < ids.length; i += 20) {
      setBusy(`Sendet ${Math.min(i + 20, ids.length)} von ${ids.length} …`);
      try {
        const r = await offersApi.mail({ dealIds: ids.slice(i, i + 20), subject, body });
        total.sent += r.sent;
        total.skipped.push(...r.skipped);
        total.failed.push(...r.failed);
      } catch (e) {
        setMsg({ ok: false, text: errOf(e) });
        setBusy(null);
        if (total.sent) onDone(total);
        return;
      }
    }
    setBusy(null);
    onDone({ ...total, skipped: [...total.skipped, ...plan.filter((p) => p.reason).map((p) => ({ dealId: p.o.dealId, reason: p.reason! }))] });
  };

  return (
    <div className="modal sheet-modal">
      <div className="modal-box offer-modal offer-sheet" role="dialog" aria-label="Nachfass-Mail mit WhatsApp-Link">
        <div className="sheet-head">
          <h2>Nachfass-Mail</h2>
          <button type="button" className="sheet-close" onClick={onClose} disabled={!!busy && busy !== "test"} aria-label="Schließen">
            ✕
          </button>
        </div>
        <div className="sheet-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "preview"} className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>
            Vorschau
          </button>
          <button type="button" role="tab" aria-selected={tab === "edit"} className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}>
            Text bearbeiten
          </button>
        </div>
        <div className="sheet-body">
          <p className="small muted" style={{ marginTop: 0 }}>
            Geht an <b>{go.length}</b> von {offers.length} ausgewählten Angeboten.
            {skipCount.size > 0 && ` Übersprungen: ${[...skipCount].map(([r, n]) => `${n} ${SKIP_LABEL[r] ?? r}`).join(" · ")}.`} Adressen auf der Sperrliste werden immer
            ausgelassen; jeder Kunde bekommt die Mail höchstens alle {text.gapDays} Tage.
          </p>
          {buttons !== 1 && <p className="msg error small">{ERR.button_required}</p>}

          {tab === "preview" ? (
            <MailPreview offers={go.length ? go.map((p) => p.o) : offers} subject={subject} body={body} />
          ) : (
            <>
              <label>
                Betreff
                <input value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value)} />
              </label>
              <label>
                Text
                <AutoTextarea value={body} maxLength={3000} onChange={setBody} />
              </label>
              <details className="small" style={{ margin: "8px 0" }}>
                <summary>Platzhalter</summary>
                <ul className="muted" style={{ margin: "6px 0", paddingLeft: 18 }}>
                  <li>
                    <code>{OFFER_WA_BUTTON}</code> WhatsApp-Knopf (genau einmal). Darunter steht immer: „{OFFER_WA_HINT}“
                  </li>
                  {OFFER_PLACEHOLDERS.map((p) => (
                    <li key={p.key}>
                      <code>{`{{${p.key}}}`}</code> {p.label}
                    </li>
                  ))}
                  <li>
                    dazu alle Kontakt-Platzhalter wie <code>{"{{briefanrede}}"}</code>, <code>{"{{vorname}}"}</code>
                  </li>
                </ul>
              </details>
              <details className="small" style={{ margin: "8px 0" }}>
                <summary>Welche Nachricht schickt der Kunde ab?</summary>
                <p className="muted">
                  „{text.linkText}“ – das Cockpit erkennt diesen Text und trägt die Einwilligung mit Datum und Uhrzeit ein. Ändern lässt er sich unter Einstellungen → WhatsApp →
                  Einwilligung.
                </p>
              </details>
              <button type="button" className="linklike small" onClick={() => (setSubject(text.defaults.subject), setBody(text.defaults.body))}>
                Vorschlag wiederherstellen
              </button>
            </>
          )}

          <p className="msg warn small" style={{ marginTop: 14 }}>
            <b>Vor dem ersten Einsatz rechtlich prüfen lassen:</b> Die Mail geht auch an Kunden ohne Newsletter-Einwilligung. Sie muss sich deshalb wirklich um das konkrete
            Angebot drehen – keine weiteren Werbeinhalte.
          </p>
        </div>
        <div className="sheet-foot">
          <label className="check">
            <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
            <span>Text geprüft – er bezieht sich nur auf das jeweilige Angebot.</span>
          </label>
          {msg && <p className={`msg small ${msg.ok ? "ok" : "error"}`}>{msg.text}</p>}
          <div className="sheet-actions">
            <button type="button" className="secondary" disabled={!!busy || buttons !== 1} onClick={() => void test()}>
              {busy === "test" ? "Sendet …" : "Testmail an mich"}
            </button>
            <button type="button" disabled={!ok || !!busy || !go.length || buttons !== 1} onClick={() => void send()}>
              {busy && busy !== "test" ? busy : `An ${go.length} senden`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Textfeld, das mitwächst – kein zweiter Scrollbereich im Fenster (am Handy bleibt man sonst darin hängen). */
function AutoTextarea({ value, onChange, maxLength }: { value: string; onChange: (v: string) => void; maxLength: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={ref} value={value} rows={6} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} className="auto-textarea" />;
}

/** Ausgefüllte Mail so, wie der gewählte Kunde sie bekommt (der Server setzt die Platzhalter ein). */
function MailPreview({ offers, subject, body }: { offers: Offer[]; subject: string; body: string }) {
  const [dealId, setDealId] = useState(offers[0]?.dealId ?? "");
  const [out, setOut] = useState<{ subject: string; html: string; to: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [height, setHeight] = useState(360);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!dealId) return;
    let stale = false;
    const t = setTimeout(() => {
      offersApi
        .preview({ dealId, subject, body })
        .then((r) => {
          if (!stale) (setOut(r), setErr(null));
        })
        .catch((e) => {
          if (!stale) setErr(errOf(e));
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [dealId, subject, body]);
  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (doc) setHeight(Math.max(200, doc.documentElement.scrollHeight));
  };
  const current = offers.find((o) => o.dealId === dealId);
  return (
    <div className="mail-preview">
      {offers.length > 1 && (
        <label>
          Ansehen als
          <select value={dealId} onChange={(e) => setDealId(e.target.value)}>
            {offers.slice(0, 200).map((o) => (
              <option key={o.dealId} value={o.dealId}>
                {o.contact.name}
                {o.dealNumber ? ` · ${o.dealNumber}` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {err && <p className="msg error small">{err}</p>}
      <div className="mail-preview-head">
        <div>
          <span className="muted">An</span> {out?.to ?? current?.contact.email ?? "–"}
        </div>
        <div>
          <span className="muted">Betreff</span> <b>{out?.subject ?? "…"}</b>
        </div>
      </div>
      {out ? (
        <iframe
          ref={frame}
          title="Vorschau der Mail"
          className="mail-preview-frame"
          sandbox="allow-same-origin"
          srcDoc={out.html}
          onLoad={fit}
          style={{ height }}
        />
      ) : (
        !err && <div className="muted small" style={{ padding: 20 }}>Lädt …</div>
      )}
      <p className="small muted" style={{ marginTop: 6 }}>Der grüne Knopf öffnet beim Kunden WhatsApp mit der vorbereiteten Nachricht.</p>
    </div>
  );
}

function TaskModal({ offers, onClose, onDone }: { offers: Offer[]; onClose: () => void; onDone: (r: { queued: number; existing: number }) => void }) {
  const [title, setTitle] = useState("Angebot nachfassen – WhatsApp-Einwilligung erfragen");
  const [description, setDescription] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [dueDays, setDueDays] = useState(1);
  const [employees, setEmployees] = useState<{ id: string; name: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    crmWriteApi
      .employees()
      .then((r) => setEmployees(r.employees))
      .catch(() => setEmployees([]));
  }, []);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const total = { queued: 0, existing: 0 };
      const ids = offers.map((o) => o.dealId);
      for (let i = 0; i < ids.length; i += 100) {
        const r = await offersApi.tasks({ dealIds: ids.slice(i, i + 100), title, description, assignedTo: assignedTo || null, dueDays });
        total.queued += r.queued;
        total.existing += r.existing;
      }
      onDone(total);
    } catch (e) {
      setErr(errOf(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box offer-modal" style={{ width: "min(560px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Aufgabe in Photovate anlegen">
        <h2>Aufgabe in Photovate anlegen</h2>
        <p className="small muted">
          Je Angebot eine Aufgabe am Projekt ({offers.length}). Name, Telefon, E-Mail und Angebotssumme stehen automatisch in der Beschreibung.
        </p>
        <label>
          Titel
          <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Zusätzliche Beschreibung (freiwillig)
          <textarea value={description} rows={3} maxLength={2000} onChange={(e) => setDescription(e.target.value)} style={{ fontFamily: "inherit" }} />
        </label>
        <div className="row wrap" style={{ gap: 12 }}>
          <label style={{ flex: "1 1 220px" }}>
            Verantwortlich
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}>
              <option value="">– niemand Bestimmtes –</option>
              {(employees ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label style={{ flex: "1 1 160px" }}>
            Fällig
            <select value={dueDays} onChange={(e) => setDueDays(Number(e.target.value))}>
              <option value={0}>heute</option>
              <option value={1}>nächster Werktag</option>
              <option value={2}>in 2 Werktagen</option>
              <option value={5}>in 1 Woche</option>
            </select>
          </label>
        </div>
        {err && <p className="msg error small">{err}</p>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" disabled={busy || !title.trim()} onClick={() => void save()}>
            {busy ? "Legt an …" : `${offers.length} ${offers.length === 1 ? "Aufgabe" : "Aufgaben"} anlegen`}
          </button>
        </div>
      </div>
    </div>
  );
}
