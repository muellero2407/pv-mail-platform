import { useEffect, useState } from "react";
import { ApiError, crmWriteApi, leadApi, type LeadDetail, type LeadFieldKey } from "./api";
import { writeOutcome } from "./CrmWriteCard";
import { CONTACT_STATUS } from "./PhotovatePage";

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");
const SOURCE_LABEL: Record<string, string> = { google_ads: "Google Ads", meta_ads: "Meta", landingpage: "Website", whatsapp: "WhatsApp" };

const FIELDS: { key: LeadFieldKey; label: string; type?: string }[] = [
  { key: "first_name", label: "Vorname" },
  { key: "last_name", label: "Nachname" },
  { key: "company", label: "Firma" },
  { key: "email", label: "E-Mail", type: "email" },
  { key: "phone", label: "Telefon", type: "tel" },
  { key: "street", label: "Straße" },
  { key: "postal_code", label: "PLZ" },
  { key: "city", label: "Ort" },
];

const ERRORS: Record<string, string> = {
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  invalid_phone: "Die Telefonnummer ist ungültig.",
  email_or_phone_required: "E-Mail oder Telefon muss angegeben sein.",
  email_locked:
    "Die E-Mail-Adresse lässt sich nicht ändern, weil für diese Adresse eine Einwilligung vorliegt oder aussteht. Die Einwilligung hängt an der Adresse – bitte die neue Adresse über das Anmeldeformular eintragen lassen.",
  email_required: "Der Kontakt braucht eine E-Mail-Adresse.",
  email_taken: "Diese E-Mail-Adresse gehört schon zu einem anderen Kontakt.",
  contact_in_crm: "Der Kontakt steht in Photovate und wird hier nicht gelöscht.",
  contact_has_other_leads: "Der Kontakt hat weitere Anfragen und wird deshalb nicht mitgelöscht.",
  not_found: "Die Anfrage gibt es nicht mehr.",
};
const TIER_LABEL: Record<1 | 2 | 3, string> = { 1: "Besonders wichtig", 2: "Sinnvolle Ergänzung", 3: "Optional" };
const errText = (e: unknown) => (e instanceof ApiError ? (ERRORS[e.message] ?? e.message) : e instanceof Error ? e.message : String(e));

type Draft = Record<LeadFieldKey | "message", string>;

/** Anfrage ansehen, bearbeiten, nach Photovate übertragen, löschen. */
export function LeadModal({
  id,
  onClose,
  onChanged,
  onOpenContact,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  onOpenContact: (contactId: string) => void;
}) {
  const [data, setData] = useState<LeadDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [tab, setTab] = useState<"overview" | "answers" | "energy">("overview");

  const load = () =>
    leadApi
      .get(id)
      .then((d) => {
        setData(d);
        setDraft({ ...Object.fromEntries(FIELDS.map((f) => [f.key, d.lead.fields[f.key] ?? ""])), message: d.lead.message ?? "" } as Draft);
      })
      .catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));

  useEffect(() => {
    setTab("overview");
    void load();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const l = data?.lead;
  const ct = data?.contact ?? null;
  const name = l ? [l.fields.first_name, l.fields.last_name].filter(Boolean).join(" ") || l.fields.company || l.fields.email || "Anfrage" : "Anfrage";
  const localContact = !!ct && !ct.photovate_id;
  const emailLocked = localContact && ct.status !== "none";
  const energy = l?.energy ?? null;
  // Automatisch erzeugte Nachricht einer Energiekonzept-Anfrage: steht als „Auf einen Blick“ da, nicht doppelt.
  const autoEnergyMessage = !!energy && !l?.edited && !!l?.message?.startsWith("Energiekonzept über die Website erstellt.");
  const tabs: { id: "overview" | "answers" | "energy"; label: string }[] = [{ id: "overview", label: "Übersicht" }];
  if (l?.answers.length) tabs.push({ id: "answers", label: `Formularantworten (${l.answers.length})` });
  if (energy) tabs.push({ id: "energy", label: "Energiekonzept" });

  async function save() {
    if (!data || !draft) return;
    const body: Partial<Record<LeadFieldKey | "message", string | null>> = {};
    for (const f of FIELDS) if ((data.lead.fields[f.key] ?? "") !== draft[f.key].trim()) body[f.key] = draft[f.key].trim() || null;
    if ((data.lead.message ?? "") !== draft.message.trim()) body.message = draft.message.trim() || null;
    if (!Object.keys(body).length) return setEditing(false);
    setBusy(true);
    setMsg(null);
    try {
      const r = await leadApi.update(id, body);
      setEditing(false);
      setMsg({
        kind: "ok",
        text: r.contactUpdated
          ? "Gespeichert – der Kontakt wurde mit angepasst."
          : r.contactNote === "photovate"
            ? "Gespeichert. Der Kontakt steht in Photovate und bleibt dort unverändert – Änderungen bitte in Photovate eintragen."
            : "Gespeichert.",
      });
      await load();
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function transfer() {
    if (!window.confirm("Diese Anfrage jetzt nach Photovate übertragen?")) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await crmWriteApi.transferLead(id);
      setMsg({ kind: r.write.status === "done" ? "ok" : "error", text: writeOutcome(r.write) });
      await load();
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!data) return;
    const canDeleteContact = localContact && data.otherLeads === 0;
    const parts = ["Anfrage löschen?"];
    if (data.lead.crm_lead_id) parts.push("Der schon nach Photovate übertragene Lead bleibt in Photovate bestehen – bitte dort selbst löschen.");
    if (ct?.photovate_id) parts.push("Der Kontakt steht in Photovate und bleibt erhalten.");
    else if (ct && data.otherLeads > 0) parts.push("Der Kontakt hat weitere Anfragen und bleibt erhalten.");
    if (!window.confirm(parts.join("\n\n"))) return;
    let withContact = false;
    if (canDeleteContact)
      withContact = window.confirm(
        `Den Kontakt ${ct.email ?? ""} auch löschen?\n\nEr existiert nur bei uns und hat keine weiteren Anfragen. ` +
          (ct.status === "subscribed" || ct.status === "pending" ? "Achtung: Damit wird auch seine Newsletter-Einwilligung gelöscht. " : "") +
          "OK = Kontakt mitlöschen, Abbrechen = nur die Anfrage löschen.",
      );
    setBusy(true);
    setMsg(null);
    try {
      await leadApi.remove(id, withContact);
      onChanged();
      onClose();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
      setBusy(false);
    }
  }

  const lastWrite = data?.writes[0];

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box contact-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={name}>
        <div className="row" style={{ alignItems: "center", marginBottom: 8 }}>
          <h2 style={{ margin: 0, flex: 1 }}>Anfrage: {name}</h2>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
        {!data || !l || !draft ? (
          !msg && <p>Lade …</p>
        ) : (
          <>
            <div className="contact-head">
              <span className="badge neutral">{SOURCE_LABEL[l.source] ?? l.source}</span>
              {l.is_test === 1 && <span className="badge warn">Test</span>}
              {l.crm_lead_id ? (
                <span className="badge ok">in Photovate übertragen</span>
              ) : lastWrite && lastWrite.status !== "cancelled" ? (
                <span className={`badge ${lastWrite.status === "failed" ? "error" : "neutral"}`}>Photovate: {writeOutcome(lastWrite as never)}</span>
              ) : (
                <span className="badge neutral">noch nicht in Photovate</span>
              )}
              {l.edited && <span className="badge neutral">bearbeitet {fmt(l.edited.at)} von {l.edited.by}</span>}
            </div>

            {editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <div className="lead-edit-grid">
                  {FIELDS.map((f) => {
                    const locked = f.key === "email" && emailLocked;
                    return (
                      <label key={f.key}>
                        {f.label}
                        <input
                          type={f.type ?? "text"}
                          value={draft[f.key]}
                          disabled={locked}
                          title={locked ? ERRORS.email_locked : undefined}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        />
                      </label>
                    );
                  })}
                </div>
                <label className="lead-edit-full">
                  Nachricht
                  <textarea rows={4} value={draft.message} maxLength={5000} onChange={(e) => setDraft({ ...draft, message: e.target.value })} />
                </label>
                {emailLocked && <p className="hint">E-Mail gesperrt: {ERRORS.email_locked}</p>}
                <p className="hint">
                  {ct?.photovate_id
                    ? "Der Kontakt steht in Photovate – geändert wird nur diese Anfrage; Stammdaten bitte in Photovate pflegen."
                    : localContact
                      ? "Der Kontakt existiert nur bei uns und wird mit angepasst."
                      : ""}
                  {l.crm_lead_id ? " Der Lead in Photovate wird nicht nachträglich geändert." : " Die Angaben werden bei der Übertragung nach Photovate verwendet."}
                </p>
                <div className="row">
                  <button type="submit" disabled={busy}>
                    Speichern
                  </button>
                  <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(false)}>
                    Abbrechen
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="tabs" role="tablist" style={{ marginTop: 12 }}>
                  {tabs.map((t) => (
                    <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
                      {t.label}
                    </button>
                  ))}
                </div>

                {tab === "overview" && (
                  <>
                    <div className="contact-grid">
                      <dl>
                        {FIELDS.map((f) => (
                          <FieldRow key={f.key} label={f.label} value={l.fields[f.key]} />
                        ))}
                      </dl>
                      <dl>
                        <dt>Eingang</dt>
                        <dd>{fmt(l.received_at)}</dd>
                        <FieldRow label="Formular" value={l.form_name} />
                        <FieldRow label="Kampagne" value={l.campaign_name ?? l.campaign_id} />
                        <FieldRow label="Werbeklick" value={l.click_id_type} />
                        {Object.entries(l.utm).map(([k, v]) => (
                          <FieldRow key={k} label={k} value={v} />
                        ))}
                        <FieldRow label="Seite" value={l.page_url} />
                        {l.interests.length > 0 && <FieldRow label="Interesse" value={l.interests.join(", ")} />}
                        {l.newsletter_requested && <FieldRow label="Newsletter" value="angefragt (Bestätigung per E-Mail)" />}
                      </dl>
                    </div>
                    {energy && (
                      <>
                        <h3 className="contact-section">Auf einen Blick</h3>
                        <ul className="lead-facts">
                          {energy.facts.map((f) => (
                            <li key={f.label}>
                              <strong>{f.label}:</strong> {f.value}
                            </li>
                          ))}
                        </ul>
                        <p className="small muted" style={{ margin: "6px 0 0" }}>
                          Alle Antworten und das ausführliche Ergebnis stehen in den Reitern oben.
                        </p>
                      </>
                    )}
                    {l.message && !autoEnergyMessage && (
                      <>
                        <h3 className="contact-section">Nachricht</h3>
                        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{l.message}</p>
                      </>
                    )}
                    <h3 className="contact-section">Kontakt</h3>
                    {ct ? (
                      <div className="row wrap" style={{ alignItems: "center" }}>
                        <button type="button" className="linklike" onClick={() => onOpenContact(ct.id)}>
                          {[ct.first_name, ct.last_name].filter(Boolean).join(" ") || ct.company || ct.email || "Kontakt öffnen"}
                        </button>
                        <span className={`badge ${ct.status === "subscribed" ? "ok" : "neutral"}`}>{CONTACT_STATUS[ct.status] ?? ct.status}</span>
                        <span className="small muted">{ct.photovate_id ? "in Photovate" : "nur bei uns"}</span>
                        {data.otherLeads > 0 && <span className="small muted">· {data.otherLeads} weitere Anfrage(n)</span>}
                      </div>
                    ) : (
                      <p className="small muted">{l.is_test ? "Test-Anfrage – kein Kontakt angelegt." : "Kein Kontakt verknüpft."}</p>
                    )}
                  </>
                )}

                {tab === "answers" && (
                  <div className="contact-grid lead-answers">
                    <dl>
                      {l.answers.map((a, i) => (
                        <FieldRow key={i} label={a.question} value={a.answer} />
                      ))}
                    </dl>
                  </div>
                )}

                {tab === "energy" && energy && (
                  <>
                    <h3 className="contact-section" style={{ marginTop: 0 }}>Energieprofil</h3>
                    <div className="energy-scores">
                      {energy.profile.map((p) => (
                        <div key={p.label}>
                          <span>{p.label}</span>
                          <span className="bar">
                            <i style={{ width: `${p.value ?? 0}%` }} />
                          </span>
                          <span className="small muted">{p.value === null ? "–" : p.value}</span>
                        </div>
                      ))}
                    </div>
                    {([1, 2, 3] as const).map((tier) => {
                      const list = energy.recommendations.filter((r) => r.tier === tier);
                      if (!list.length) return null;
                      return (
                        <div key={tier}>
                          <h3 className="contact-section">{TIER_LABEL[tier]}</h3>
                          <ul className="lead-recos">
                            {list.map((r) => (
                              <li key={r.title}>
                                <strong>{r.title}</strong>
                                <span className="small muted"> – {r.reason}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                    <h3 className="contact-section">Zusammenfassung (wie für den Kunden)</h3>
                    <p style={{ margin: 0 }}>{energy.summary}</p>
                    {autoEnergyMessage && l.message && (
                      <details style={{ marginTop: 12 }}>
                        <summary className="small">Nachricht der Anfrage (wie an Photovate übertragen)</summary>
                        <p style={{ whiteSpace: "pre-wrap", margin: "8px 0 0" }} className="small">
                          {l.message}
                        </p>
                      </details>
                    )}
                  </>
                )}
              </>
            )}

            {!editing && (
              <div className="row wrap" style={{ marginTop: 16 }}>
                <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>
                  Bearbeiten
                </button>
                {!l.crm_lead_id && lastWrite?.status !== "done" && !l.is_test && ct && (
                  <button type="button" className="secondary" disabled={busy} onClick={() => void transfer()}>
                    Nach Photovate übertragen
                  </button>
                )}
                <span style={{ flex: 1 }} />
                <button type="button" className="secondary danger" disabled={busy} onClick={() => void remove()}>
                  Löschen
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function FieldRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value || <span className="muted">–</span>}</dd>
    </>
  );
}
