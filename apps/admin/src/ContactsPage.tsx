import {
  EMAIL_TYPE_LABEL,
  FIRST_CHANNEL_LABEL,
  LIFECYCLE_LABEL,
  PHONE_TYPE_LABEL,
  SCORE_LEVEL_LABEL,
  SCORE_RULE_LABEL,
  type EmailType,
  type FirstChannel,
  type LifecycleStage,
  type PhoneType,
  type ScoreRule,
} from "@pv/shared";
import { ScoreBadge } from "./ScoreBadge";
import { useCallback, useEffect, useState } from "react";
import { crmApi, type ContactDetail } from "./api";
import { GridOperatorBox } from "./GridOperatorBox";
import { PlantsBox } from "./PlantsBox";
import { WebVisitsBox } from "./WebVisitsBox";
import { PreferencesBox } from "./TopicsSettings";
import { SurveyBox } from "./SurveySettings";
import { CrmActionsBox } from "./CrmActionsBox";
import { CustomFieldsBox } from "./CustomFieldsBox";
import { EnergyTypeBox } from "./EnergyTypeBox";
import { CONTACT_STATUS, ContactsCard } from "./PhotovatePage";
import { SuppressionsPage } from "./SuppressionsPage";

export type ContactsTab = "alle" | "sperrliste";

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");
const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

const CONSENT_ACTION: Record<string, string> = { requested: "Anmeldung angefragt", confirmed: "Einwilligung bestätigt", revoked: "Einwilligung widerrufen" };
const CONSENT_METHOD: Record<string, string> = {
  form: "Formular",
  doi_link: "Bestätigungslink",
  import: "Import",
  admin: "durch das Team",
  one_click: "Ein-Klick-Abmeldung",
  unsubscribe_link: "Abmeldelink",
};
const SOURCE: Record<string, string> = {
  photovate: "Photovate",
  hubspot: "HubSpot-Import",
  landingpage: "Website-Formular",
  website: "Website",
  newsletter_form: "Newsletter-Formular",
  google_ads: "Google Ads",
  meta_ads: "Meta Lead Ads",
  manual: "von Hand",
};
const SUGGESTION_FIELD: Record<string, string> = { phone: "Telefon", street: "Straße", postal_code: "PLZ", city: "Ort", company: "Firma" };
const MESSAGE_KIND: Record<string, string> = { campaign: "Newsletter", automation: "Automation", transactional: "System-Mail", test: "Testmail" };
const MESSAGE_STATUS: Record<string, [string, string]> = {
  queued: ["wartet", "neutral"],
  sent: ["versendet", "ok"],
  delivered: ["zugestellt", "ok"],
  suppressed: ["nicht gesendet (Sperre)", "warn"],
  bounced: ["unzustellbar", "error"],
  complained: ["Beschwerde", "error"],
  failed: ["Fehler", "error"],
};
const SUPPRESSION: Record<string, string> = { hard_bounce: "unzustellbar", complaint: "Beschwerde", unsubscribe: "abgemeldet", manual: "von Hand gesperrt" };

/** Kontakte (alle, auch „nur bei uns“) und Sperrliste unter einem Menüpunkt. */
export function ContactsPage({ tab }: { tab: ContactsTab }) {
  const [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  return (
    <>
      <div className="tabs" role="tablist">
        <a href="#/kontakte" role="tab" aria-selected={tab === "alle"} className={tab === "alle" ? "active" : ""}>
          Alle Kontakte
        </a>
        <a href="#/kontakte/sperrliste" role="tab" aria-selected={tab === "sperrliste"} className={tab === "sperrliste" ? "active" : ""}>
          Sperrliste
        </a>
      </div>
      {tab === "sperrliste" ? (
        <SuppressionsPage />
      ) : (
        <>
          <h1>Kontakte</h1>
          <p className="muted">Klick auf einen Namen zeigt Einwilligungen, Projekte, empfangene Mails und Anfragen.</p>
          <ContactsCard refreshKey="" onOpen={setOpen} />
        </>
      )}
      {open && <ContactModal id={open} onClose={close} />}
    </>
  );
}

export function ContactModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<ContactDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    crmApi
      .contact(id)
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [id, onClose]);

  const c = data?.contact;
  const name = c ? [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || c.email || "Kontakt" : "Kontakt";

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box contact-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={name}>
        <div className="row" style={{ alignItems: "center", marginBottom: 8 }}>
          <h2 style={{ margin: 0, flex: 1 }}>{name}</h2>
          <button type="button" className="secondary" onClick={onClose}>
            Schließen
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}
        {!data || !c ? (
          !error && <p>Lade …</p>
        ) : (
          <>
            <div className="contact-head">
              <span className={`badge ${c.status === "subscribed" ? "ok" : c.status === "bounced" || c.status === "complained" ? "error" : "neutral"}`}>
                {CONTACT_STATUS[c.status] ?? c.status}
              </span>
              {data.suppression && <span className="badge error">Sperrliste: {SUPPRESSION[data.suppression.reason] ?? data.suppression.reason}</span>}
              <span className="badge neutral">{c.photovate_id ? (c.crm_deleted_at ? "in Photovate gelöscht" : c.crm_archived ? "in Photovate archiviert" : "aus Photovate") : "nur bei uns"}</span>
              {c.crm_newsletter_flag === 1 && <span className="badge neutral" title="ersetzt keine nachgewiesene Einwilligung">Haken „Newsletter“ in Photovate</span>}
              {c.marketing_basis === "existing_customer" && (
                <span
                  className="badge neutral"
                  title={`Werbung an Bestandskunden nach § 7 Abs. 3 UWG – keine Einwilligung. Gekennzeichnet${c.marketing_basis_at ? ` am ${new Date(c.marketing_basis_at).toLocaleDateString("de-DE")}` : ""}${c.marketing_basis_by ? ` von ${c.marketing_basis_by}` : ""}.`}
                >
                  Bestandskunde (§ 7 Abs. 3 UWG)
                </span>
              )}
            </div>
            <div className="contact-grid">
              <dl>
                <dt>E-Mail</dt>
                <dd>{c.email ?? "–"}</dd>
                <dt>Telefon</dt>
                <dd>{c.phone ?? "–"}</dd>
                {c.company && (c.first_name || c.last_name) && (
                  <>
                    <dt>Firma</dt>
                    <dd>{c.company}</dd>
                  </>
                )}
                <dt>Anschrift</dt>
                <dd>{[c.street, [c.postal_code, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "–"}</dd>
              </dl>
              <dl>
                <dt>Herkunft</dt>
                <dd>{SOURCE[c.source ?? ""] ?? c.source ?? "–"}</dd>
                <dt>Angelegt</dt>
                <dd>{fmt(c.created_at)}</dd>
                <dt>Merkmale</dt>
                <dd>{[...data.crmTags, ...data.tags].join(", ") || "–"}</dd>
              </dl>
            </div>
            {c.enriched_at && (
              <>
                <h3 className="contact-section">Profil</h3>
                <div className="contact-grid">
                  <dl>
                    <dt>Phase</dt>
                    <dd>{LIFECYCLE_LABEL[(c.lifecycle_stage ?? "contact") as LifecycleStage] ?? c.lifecycle_stage}</dd>
                    <dt>Erstkontakt</dt>
                    <dd>
                      {FIRST_CHANNEL_LABEL[(c.first_channel ?? "other") as FirstChannel] ?? c.first_channel}
                      {c.first_seen_at && <span className="small muted"> · {fmt(c.first_seen_at)}</span>}
                    </dd>
                    <dt>Letzte Aktivität</dt>
                    <dd>{c.last_activity_at ? fmt(c.last_activity_at) : "–"}</dd>
                    <dt>Region</dt>
                    <dd>
                      {c.geo_district ? `${c.geo_district}, ${c.geo_state ?? ""}` : "–"}
                      {c.distance_km != null && <span className="small muted"> · ca. {Math.round(c.distance_km)} km Luftlinie</span>}
                      {c.drive_min != null && (
                        <span className="small muted">
                          {" "}
                          · {c.drive_km != null ? `${Math.round(c.drive_km)} km / ` : ""}ca. {Math.round(c.drive_min)} Min. Fahrt
                        </span>
                      )}
                    </dd>
                  </dl>
                  <dl>
                    <dt>E-Mail-Art</dt>
                    <dd>{c.email_type ? EMAIL_TYPE_LABEL[c.email_type as EmailType] : "–"}</dd>
                    <dt>Telefon-Art</dt>
                    <dd>{c.phone_type ? PHONE_TYPE_LABEL[c.phone_type as PhoneType] : "–"}</dd>
                    <dt>Anfragen</dt>
                    <dd>{data.enrichment?.leadCount ?? 0}</dd>
                  </dl>
                </div>
                {data.enrichment?.emailTypo && (
                  <p className="msg warn small">Möglicher Tippfehler in der E-Mail-Adresse – gemeint war vielleicht {data.enrichment.emailTypo}?</p>
                )}
                {!!data.enrichment?.suggestions?.length && (
                  <div className="msg warn small">
                    Abweichende Angaben aus Anfragen (Photovate wird nicht automatisch geändert – bitte dort prüfen):
                    <ul className="plain">
                      {data.enrichment.suggestions.map((x) => (
                        <li key={x.field}>
                          {SUGGESTION_FIELD[x.field] ?? x.field}: <strong>{x.value}</strong> <span className="muted">(Anfrage vom {fmt(x.at)})</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
            {data.grid && <GridOperatorBox contactId={c.id} plz={/^\d{5}$/.test((c.postal_code ?? "").trim()) ? (c.postal_code ?? "").trim() : null} initial={data.grid} />}
            {c.energy_at && <EnergyTypeBox primary={c.energy_type ?? null} secondary={c.energy_type_secondary ?? null} data={c.energy_data ?? null} at={c.energy_at} />}
            <CustomFieldsBox contactId={c.id} />
            <PlantsBox contactId={c.id} />
            <PreferencesBox contactId={c.id} />
            <SurveyBox contactId={c.id} />
            <WebVisitsBox contactId={c.id} />
            <CrmActionsBox contactId={c.id} />

            {data.scoring?.enabled && (
              <>
                <h3 className="contact-section">
                  Lead-Score{" "}
                  <ScoreBadge score={c.score ?? 0} level={c.score_level ?? "cold"} />{" "}
                  <span className="small muted">
                    · {SCORE_LEVEL_LABEL[c.score_level ?? "cold"]} (warm ab {data.scoring.warm}, heiß ab {data.scoring.hot}, letzte {data.scoring.windowDays} Tage)
                  </span>
                </h3>
                {data.scoring.breakdown.length === 0 ? (
                  <p className="small muted">Keine Aktionen im Zeitraum.</p>
                ) : (
                  <table className="compact">
                    <tbody>
                      {data.scoring.breakdown.map((b) => (
                        <tr key={b.rule}>
                          <td>{SCORE_RULE_LABEL[b.rule as ScoreRule]?.label ?? b.rule}</td>
                          <td className="small">{b.count}×</td>
                          <td className="small">
                            {b.points > 0 ? "+" : ""}
                            {b.points} Punkte
                          </td>
                          <td className="small muted">zuletzt {fmt(b.last)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}

            <h3 className="contact-section">Einwilligung (Newsletter)</h3>
            {data.consents.length === 0 ? (
              <p className="small muted">Keine Einträge – ohne Einwilligung bekommt der Kontakt keine Newsletter.</p>
            ) : (
              <ul className="timeline">
                {data.consents.map((x, i) => (
                  <li key={i}>
                    <span className="small muted">{fmt(x.occurred_at)}</span> {CONSENT_ACTION[x.action] ?? x.action}
                    <span className="small muted">
                      {" "}
                      · {CONSENT_METHOD[x.method ?? ""] ?? x.method ?? "–"}
                      {x.source ? ` · ${SOURCE[x.source] ?? x.source}` : ""}
                      {x.evidence === "external" ? " · Nachweis außerhalb von HubSpot" : ""}
                      {x.textVersion ? ` · Einwilligungstext ${x.textVersion}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {data.deals.length > 0 && (
              <>
                <h3 className="contact-section">Projekte (Photovate)</h3>
                <table className="compact">
                  <tbody>
                    {data.deals.map((d, i) => (
                      <tr key={i}>
                        <td>{d.project_type ?? "Projekt"}</td>
                        <td>{d.status_name ?? "–"}</td>
                        <td className="small muted">{d.deal_number ?? ""}</td>
                        <td className="small">{d.amount ? money.format(d.amount) : ""}</td>
                        <td className="small muted">{fmt(d.crm_created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {data.automations && data.automations.filter((r) => !r.is_test).length > 0 && (
              <>
                <h3 className="contact-section">Automationen</h3>
                <ul className="plain small">
                  {data.automations
                    .filter((r) => !r.is_test)
                    .map((r, i) => (
                      <li key={i}>
                        <a href={`#/automationen/${r.automation_id}`}>{r.name}</a> ·{" "}
                        {r.status === "waiting" || r.status === "running"
                          ? `unterwegs${r.next_run_at ? `, nächster Schritt ${fmt(r.next_run_at)}` : ""}`
                          : r.status === "completed"
                            ? "abgeschlossen"
                            : r.status === "failed"
                              ? `Fehler${r.error ? `: ${r.error}` : ""}`
                              : `gestoppt${r.error ? ` (${r.error})` : ""}`}{" "}
                        <span className="muted">· gestartet {fmt(r.started_at)}</span>
                      </li>
                    ))}
                </ul>
              </>
            )}

            <h3 className="contact-section">E-Mails</h3>
            {data.messages.length === 0 ? (
              <p className="small muted">Noch keine E-Mails an diesen Kontakt.</p>
            ) : (
              <table className="compact">
                <tbody>
                  {data.messages.map((m, i) => {
                    const st = MESSAGE_STATUS[m.status] ?? [m.status, "neutral"];
                    return (
                      <tr key={i}>
                        <td className="small muted nowrap">{fmt(m.sent_at ?? m.created_at)}</td>
                        <td className="small">{MESSAGE_KIND[m.kind] ?? m.kind}</td>
                        <td>{m.campaign_name ?? m.subject ?? "–"}</td>
                        <td>
                          <span className={`badge ${st[1]}`}>{st[0]}</span>
                          {m.clicked_at ? (
                            <span className="badge ok" style={{ marginLeft: 4 }} title={`Geklickt ${fmt(m.clicked_at)}`}>geklickt</span>
                          ) : m.opened_at ? (
                            <span className="badge neutral" style={{ marginLeft: 4 }} title={`Geöffnet ${fmt(m.opened_at)}`}>geöffnet</span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {data.leads.length > 0 && (
              <>
                <h3 className="contact-section">Anfragen</h3>
                <ul className="timeline">
                  {data.leads.map((l, i) => (
                    <li key={i}>
                      <span className="small muted">{fmt(l.received_at)}</span> {SOURCE[l.source] ?? l.source}
                      <span className="small muted">
                        {l.form_name ? ` · ${l.form_name}` : ""}
                        {l.campaign_name || l.campaign_id ? ` · Kampagne ${l.campaign_name ?? l.campaign_id}` : ""}
                        {l.click_id_type ? ` · mit ${l.click_id_type}` : ""}
                        {l.is_test ? " · Test" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
