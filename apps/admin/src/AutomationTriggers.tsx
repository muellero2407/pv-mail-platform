/**
 * Auslöser der Automationen: Auswahl (Themen mit Erklärung), Einstellungen je Auslöser, Vorschau.
 */
import {
  ANNIVERSARY_HOUR,
  AUTOMATION_TRIGGER_LABEL,
  DATE_LIMITS,
  DATE_SOURCE_HINT,
  DATE_SOURCE_LABEL,
  DATE_UNIT_LABEL,
  DEFAULT_DATE_TRIGGER,
  describeDateTrigger,
  isCustomFieldRef,
  isDealTrigger,
  LEAD_SOURCE_LABEL,
  LEAD_SOURCES,
  LEGACY_TRIGGERS,
  isNpsCategory,
  NPS_CATEGORIES,
  NPS_CATEGORY_LABEL,
  TRIGGER_GROUPS,
  TRIGGER_INFO,
  WEB_VISIT_TRIGGER_LIMITS,
  type AutomationTrigger,
  type CustomField,
  type DateTriggerConfig,
  type DateUnit,
  type TriggerConfig,
} from "@pv/shared";
import { useEffect, useState } from "react";
import { automationsApi, type TriggerPreview } from "./automationsApi";
import type { CampaignListItem, SegmentListItem, SegmentOptions } from "./newsletter/api";

// ---------------------------------------------------------------------------
// Kleine Bausteine
// ---------------------------------------------------------------------------

export function IdChecklist(props: {
  label: string;
  items: { id: string; name: string }[];
  value: string[];
  disabled: boolean;
  onChange: (v: string[]) => void;
  missingLabel?: string;
  emptyLabel?: string;
}) {
  const known = new Set(props.items.map((i) => i.id));
  const missing = props.value.filter((v) => !known.has(v));
  return (
    <fieldset className="id-checklist">
      <legend className="small muted">{props.label}</legend>
      {!props.items.length && <span className="small muted">{props.emptyLabel ?? "Noch keine Werte aus Photovate geladen."}</span>}
      <div className="id-checklist-items">
        {props.items.map((i) => (
          <label key={i.id} className="check-inline">
            <input
              type="checkbox"
              disabled={props.disabled}
              checked={props.value.includes(i.id)}
              onChange={(e) => props.onChange(e.target.checked ? [...props.value, i.id] : props.value.filter((x) => x !== i.id))}
            />
            {i.name}
          </label>
        ))}
        {missing.map((m) => (
          <label key={m} className="check-inline warn-text">
            <input type="checkbox" disabled={props.disabled} checked onChange={() => props.onChange(props.value.filter((x) => x !== m))} />
            ({props.missingLabel ?? "in Photovate nicht mehr vorhanden"}: {m})
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Jahrestag: jedes Jahr oder nur bestimmte (1, 5, 10 …). */
export function YearsPicker({ value, disabled, onChange, label = "Jahrestag" }: { value: number[]; disabled: boolean; onChange: (v: number[]) => void; label?: string }) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => setText(value.join(", ")), [value.join(",")]);
  const parse = (t: string) => [...new Set(t.split(/[^0-9]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 60))].sort((a, b) => a - b).slice(0, 20);
  return (
    <div className="flow-sources" style={{ flexDirection: "column", alignItems: "stretch" }}>
      <label className="check-inline">
        <input type="radio" disabled={disabled} checked={!value.length} onChange={() => onChange([])} /> jedes Jahr (ab dem 1. {label})
      </label>
      <label className="check-inline">
        <input type="radio" disabled={disabled} checked={!!value.length} onChange={() => onChange(parse(text).length ? parse(text) : [1, 5, 10, 15, 20])} /> nur an diesen
        Jahrestagen:
        <input
          style={{ width: 160, marginLeft: 6 }}
          value={value.length ? text : ""}
          placeholder="z. B. 1, 5, 10, 20"
          disabled={disabled || !value.length}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = parse(text);
            onChange(v.length ? v : [1]);
          }}
        />
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Auswahl
// ---------------------------------------------------------------------------

export function TriggerPicker({ current, onPick, onClose }: { current?: AutomationTrigger; onPick: (t: AutomationTrigger) => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const groups = current && LEGACY_TRIGGERS.includes(current) ? [...TRIGGER_GROUPS, { label: "Bisherige Auslöser", triggers: [current] }] : TRIGGER_GROUPS;
  return (
    <div className="modal-backdrop seg-picker-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="seg-picker trigger-picker" role="dialog" aria-label="Auslöser wählen">
        <div className="seg-picker-top">
          <strong style={{ flex: 1, alignSelf: "center" }}>Wann soll die Automation starten?</strong>
          <button type="button" className="secondary small-button" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="trigger-picker-body">
          {groups.map((g) => (
            <section key={g.label}>
              <h4>{g.label}</h4>
              <div className="trigger-grid">
                {g.triggers.map((t) => (
                  <button key={t} type="button" className={`trigger-tile${t === current ? " on" : ""}`} onClick={() => onPick(t)}>
                    <span className="trigger-icon">{TRIGGER_INFO[t].icon}</span>
                    <strong>{AUTOMATION_TRIGGER_LABEL[t]}</strong>
                    <span className="small">{TRIGGER_INFO[t].text}</span>
                    <span className="small muted">z. B. {TRIGGER_INFO[t].example}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Kopf der Auslöser-Karte bzw. Auswahl beim Anlegen. */
export function TriggerChooser({ value, disabled, onChange }: { value: AutomationTrigger; disabled?: boolean; onChange: (t: AutomationTrigger) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="trigger-current" disabled={disabled} onClick={() => setOpen(true)}>
        <span className="trigger-icon">{TRIGGER_INFO[value].icon}</span>
        <span>
          <strong>{AUTOMATION_TRIGGER_LABEL[value]}</strong>
          <span className="small muted"> – {TRIGGER_INFO[value].text}</span>
        </span>
        {!disabled && <span className="small trigger-change">ändern</span>}
      </button>
      {open && (
        <TriggerPicker
          current={value}
          onClose={() => setOpen(false)}
          onPick={(t) => {
            setOpen(false);
            onChange(t);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Einstellungen je Auslöser
// ---------------------------------------------------------------------------

export interface TriggerContext {
  segOptions: SegmentOptions | null;
  segments: SegmentListItem[];
  interests: string[];
  newsletters: CampaignListItem[];
  /** Mails dieser Automation (für „Klick in E-Mail“). */
  ownEmails: { id: string; subject: string | null }[];
}

const UNITS: DateUnit[] = ["days", "weeks", "months", "years"];

function SegmentSelect({ value, segments, disabled, onChange, emptyLabel }: { value?: string; segments: SegmentListItem[]; disabled: boolean; onChange: (v: string | undefined) => void; emptyLabel: string }) {
  const known = !value || segments.some((s) => s.id === value);
  return (
    <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || undefined)} style={{ maxWidth: 420 }}>
      <option value="">{emptyLabel}</option>
      {segments.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
      {!known && <option value={value}>(Zielgruppe gelöscht)</option>}
    </select>
  );
}

function DateEditor({ cfg, setCfg, disabled, customFields, segments }: { cfg: TriggerConfig; setCfg: (c: TriggerConfig) => void; disabled: boolean; customFields: CustomField[]; segments: SegmentListItem[] }) {
  const d: DateTriggerConfig = cfg.date ?? DEFAULT_DATE_TRIGGER;
  const set = (p: Partial<DateTriggerConfig>) => {
    const next = { ...d, ...p };
    if (next.source === "eeg_end") next.repeat = "once";
    next.amount = Math.min(Math.max(0, Math.round(next.amount || 0)), DATE_LIMITS[next.unit]);
    setCfg({ ...cfg, date: next, years: next.repeat === "yearly" ? cfg.years : undefined });
  };
  const dateFields = customFields.filter((f) => f.type === "date");
  const fieldLabel = isCustomFieldRef(d.source) ? (dateFields.find((f) => `cf:${f.id}` === d.source)?.label ?? "gelöschtes Feld") : null;
  const timing = d.amount === 0 ? "on" : d.direction;
  return (
    <div className="trigger-form">
      <div className="row wrap" style={{ alignItems: "center", gap: 8 }}>
        <select value={timing} disabled={disabled} onChange={(e) => (e.target.value === "on" ? set({ amount: 0 }) : set({ direction: e.target.value as "before" | "after", amount: d.amount || 1 }))} style={{ width: "auto" }}>
          <option value="before">vor dem Datum</option>
          <option value="on">am Datum selbst</option>
          <option value="after">nach dem Datum</option>
        </select>
        {timing !== "on" && (
          <>
            <input type="number" min={1} max={DATE_LIMITS[d.unit]} value={d.amount} disabled={disabled} onChange={(e) => set({ amount: Number(e.target.value) || 1 })} style={{ width: 80, flex: "0 0 80px", minWidth: 0 }} />
            <select value={d.unit} disabled={disabled} onChange={(e) => set({ unit: e.target.value as DateUnit })} style={{ width: "auto" }}>
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {DATE_UNIT_LABEL[u][1]}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      <label className="small">
        Datum
        <select value={d.source} disabled={disabled} onChange={(e) => set({ source: e.target.value as DateTriggerConfig["source"] })} style={{ display: "block", maxWidth: 420 }}>
          {(["eeg_end", "plant_commissioned", "birth_date"] as const).map((s) => (
            <option key={s} value={s}>
              {DATE_SOURCE_LABEL[s]}
            </option>
          ))}
          {dateFields.length > 0 && (
            <optgroup label="Eigene Datumsfelder">
              {dateFields.map((f) => (
                <option key={f.id} value={`cf:${f.id}`}>
                  {f.label}
                </option>
              ))}
            </optgroup>
          )}
          {fieldLabel === "gelöschtes Feld" && <option value={d.source}>(gelöschtes Feld)</option>}
        </select>
      </label>
      <p className="hint" style={{ margin: 0 }}>
        {isCustomFieldRef(d.source) ? "Eigenes Datumsfeld – pflegen im Kontaktfenster, per CSV-Import oder mit dem Schritt „Eigenes Feld setzen“." : DATE_SOURCE_HINT[d.source]}
      </p>
      {d.source !== "eeg_end" && (
        <div className="row wrap" style={{ gap: 14 }}>
          <label className="check-inline">
            <input type="radio" disabled={disabled} checked={d.repeat === "once"} onChange={() => set({ repeat: "once" })} /> einmalig je Datum
          </label>
          <label className="check-inline">
            <input type="radio" disabled={disabled} checked={d.repeat === "yearly"} onChange={() => set({ repeat: "yearly" })} /> jedes Jahr (Jahrestag)
          </label>
        </div>
      )}
      {d.repeat === "yearly" && <YearsPicker value={cfg.years ?? []} disabled={disabled} onChange={(v) => setCfg({ ...cfg, years: v })} />}
      <label className="small">
        Nur Kontakte in Zielgruppe
        <div>
          <SegmentSelect value={cfg.segmentId} segments={segments} disabled={disabled} onChange={(v) => setCfg({ ...cfg, segmentId: v })} emptyLabel="– alle Kontakte mit diesem Datum –" />
        </div>
      </label>
      <p className="trigger-summary">
        Startet <strong>{describeDateTrigger(d, fieldLabel ? `„${fieldLabel}“` : undefined)}</strong>
        {cfg.segmentId ? ", nur für Kontakte der gewählten Zielgruppe" : ""} – jeden Morgen ab {ANNIVERSARY_HOUR} Uhr geprüft.
      </p>
    </div>
  );
}

function WebVisitEditor({ cfg, setCfg, disabled }: { cfg: TriggerConfig; setCfg: (c: TriggerConfig) => void; disabled: boolean }) {
  const [text, setText] = useState((cfg.pages ?? []).join(", "));
  useEffect(() => setText((cfg.pages ?? []).join(", ")), [(cfg.pages ?? []).join(",")]);
  const pages = (t: string) => t.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, WEB_VISIT_TRIGGER_LIMITS.pages);
  return (
    <div className="trigger-form">
      <label className="small">
        Seiten-Adresse enthält (mehrere mit Komma; leer = jede Seite)
        <input value={text} disabled={disabled} placeholder="z. B. waermepumpe, speicher" onChange={(e) => setText(e.target.value)} onBlur={() => setCfg({ ...cfg, pages: pages(text) })} />
      </label>
      <div className="row wrap" style={{ alignItems: "center", gap: 8 }}>
        <span className="small">mindestens</span>
        <input type="number" min={1} max={WEB_VISIT_TRIGGER_LIMITS.minVisits} value={cfg.minVisits ?? 1} disabled={disabled} onChange={(e) => setCfg({ ...cfg, minVisits: Math.max(1, Number(e.target.value) || 1) })} style={{ width: 70, flex: "0 0 70px", minWidth: 0 }} />
        <span className="small">Aufrufe innerhalb von</span>
        <input type="number" min={1} max={WEB_VISIT_TRIGGER_LIMITS.withinDays} value={cfg.withinDays ?? 14} disabled={disabled} onChange={(e) => setCfg({ ...cfg, withinDays: Math.max(1, Number(e.target.value) || 14) })} style={{ width: 70, flex: "0 0 70px", minWidth: 0 }} />
        <span className="small">Tagen</span>
      </div>
    </div>
  );
}

function FieldSetEditor({ cfg, setCfg, disabled, customFields }: { cfg: TriggerConfig; setCfg: (c: TriggerConfig) => void; disabled: boolean; customFields: CustomField[] }) {
  const fields = customFields.filter((f) => f.type !== "calc");
  const f = fields.find((x) => x.id === cfg.fieldId);
  const choices = f?.type === "select" ? f.options.map((o) => ({ id: o, name: o })) : f?.type === "boolean" ? [{ id: "1", name: "Ja" }, { id: "0", name: "Nein" }] : null;
  return (
    <div className="trigger-form">
      <select value={cfg.fieldId ?? ""} disabled={disabled} onChange={(e) => setCfg({ ...cfg, fieldId: e.target.value || undefined, fieldValues: [] })} style={{ maxWidth: 420 }}>
        <option value="">– Feld wählen –</option>
        {fields.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      {!fields.length && <p className="hint">Noch keine eigenen Felder – anlegen unter Einstellungen → Eigene Felder.</p>}
      {choices && (
        <IdChecklist
          label="Nur bei diesem neuen Wert (leer = jede Änderung):"
          items={choices}
          value={(cfg.fieldValues ?? []).map((v) => choices.find((c) => c.id.toLowerCase() === v.toLowerCase())?.id ?? v)}
          disabled={disabled}
          missingLabel="nicht mehr in der Auswahl"
          onChange={(v) => setCfg({ ...cfg, fieldValues: v })}
        />
      )}
    </div>
  );
}

export function TriggerConfigEditor({ trigger, cfg, setCfg, editable, ctx }: { trigger: AutomationTrigger; cfg: TriggerConfig; setCfg: (c: TriggerConfig) => void; editable: boolean; ctx: TriggerContext }) {
  const disabled = !editable;
  const customFields = ctx.segOptions?.customFields ?? [];
  switch (trigger) {
    case "lead.received":
      return (
        <div className="flow-sources">
          <span className="small muted">Quellen:</span>
          {LEAD_SOURCES.map((s) => (
            <label key={s} className="check-inline">
              <input
                type="checkbox"
                disabled={disabled}
                checked={!cfg.sources?.length || cfg.sources.includes(s)}
                onChange={(e) => {
                  const all = cfg.sources?.length ? cfg.sources : [...LEAD_SOURCES];
                  const next = e.target.checked ? [...new Set([...all, s])] : all.filter((x) => x !== s);
                  setCfg({ ...cfg, sources: next.length === LEAD_SOURCES.length ? [] : next });
                }}
              />
              {LEAD_SOURCE_LABEL[s]}
            </label>
          ))}
        </div>
      );
    case "contact.interest":
      return (
        <IdChecklist
          label="Startet bei echtem Klick auf (leer = jedes Interesse):"
          items={ctx.interests.map((i) => ({ id: i, name: i }))}
          missingLabel="nicht mehr in der Interessen-Liste"
          emptyLabel="Noch keine Interessen angelegt (Einstellungen → Interessen)."
          value={cfg.interests ?? []}
          disabled={disabled}
          onChange={(v) => setCfg({ ...cfg, interests: v })}
        />
      );
    case "plant.anniversary":
      return <YearsPicker value={cfg.years ?? []} disabled={disabled} onChange={(v) => setCfg({ ...cfg, years: v })} />;
    case "crm.deal.status_changed":
    case "crm.deal.created":
      return (
        <>
          <IdChecklist
            label={trigger === "crm.deal.status_changed" ? "Startet, wenn der Projektstatus wechselt auf:" : "Nur Projekte mit Status (leer = jeder):"}
            items={ctx.segOptions?.deal_status ?? []}
            value={cfg.statuses ?? []}
            disabled={disabled}
            onChange={(v) => setCfg({ ...cfg, statuses: v })}
          />
          <IdChecklist label="Nur diese Projektarten (leer = alle):" items={ctx.segOptions?.project_type ?? []} value={cfg.projectTypes ?? []} disabled={disabled} onChange={(v) => setCfg({ ...cfg, projectTypes: v })} />
        </>
      );
    case "date.reached":
      return <DateEditor cfg={cfg} setCfg={setCfg} disabled={disabled} customFields={customFields} segments={ctx.segments} />;
    case "segment.entered":
      return (
        <div className="trigger-form">
          <SegmentSelect value={cfg.segmentId} segments={ctx.segments} disabled={disabled} onChange={(v) => setCfg({ ...cfg, segmentId: v })} emptyLabel="– Zielgruppe wählen –" />
          <label className="check-inline">
            <input type="checkbox" disabled={disabled} checked={!!cfg.startExisting} onChange={(e) => setCfg({ ...cfg, startExisting: e.target.checked })} />
            Wer beim Aktivieren schon in der Zielgruppe ist, startet ebenfalls (sonst nur neu Hinzukommende)
          </label>
        </div>
      );
    case "email.clicked": {
      const items = [
        ...ctx.ownEmails.map((e) => ({ id: e.id, name: `Diese Automation: ${e.subject || "E-Mail ohne Betreff"}` })),
        ...ctx.newsletters.filter((n) => n.status !== "draft").map((n) => ({ id: n.id, name: `Newsletter: ${n.name}` })),
      ];
      return (
        <IdChecklist
          label="Klick in diesen E-Mails (leer = jeder Newsletter und jede Automations-Mail):"
          items={items}
          value={cfg.campaignIds ?? []}
          disabled={disabled}
          missingLabel="E-Mail nicht mehr vorhanden"
          emptyLabel="Noch keine versendeten Newsletter."
          onChange={(v) => setCfg({ ...cfg, campaignIds: v })}
        />
      );
    }
    case "web.visit":
      return <WebVisitEditor cfg={cfg} setCfg={setCfg} disabled={disabled} />;
    case "contact.field_set":
      return <FieldSetEditor cfg={cfg} setCfg={setCfg} disabled={disabled} customFields={customFields} />;
    case "survey.answered":
      return (
        <IdChecklist
          label="Nur bei diesen Antworten (leer = jede Antwort):"
          items={NPS_CATEGORIES.map((id) => ({ id, name: NPS_CATEGORY_LABEL[id] }))}
          value={cfg.npsCategories ?? []}
          disabled={disabled}
          onChange={(v) => setCfg({ ...cfg, npsCategories: v.filter(isNpsCategory) })}
        />
      );
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Vorschau
// ---------------------------------------------------------------------------

const MONTH = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("de-DE", { month: "short", year: "2-digit" });
const DAY = (d: string) => d.split("-").reverse().join(".");

export function TriggerPreviewBox({ trigger, cfg }: { trigger: AutomationTrigger; cfg: TriggerConfig }) {
  const [p, setP] = useState<TriggerPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify([trigger, cfg.date, cfg.segmentId, cfg.years]);
  const relevant = trigger === "date.reached" || (trigger === "segment.entered" && !!cfg.segmentId);
  useEffect(() => {
    if (!relevant) return setP(null);
    let stale = false;
    setBusy(true);
    const t = setTimeout(() => {
      automationsApi
        .preview(trigger, cfg)
        .then((r) => !stale && setP(r.preview))
        .catch(() => !stale && setP(null))
        .finally(() => !stale && setBusy(false));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [key, relevant]);
  if (!relevant) return null;
  if (!p) return <p className="small muted">{busy ? "Zähle Kontakte …" : ""}</p>;
  const others = p.total - p.subscribers - p.customers;
  const max = Math.max(1, ...(p.months ?? []).map((m) => m.count));
  return (
    <div className={`trigger-preview${busy ? " busy" : ""}`}>
      <p className="small" style={{ margin: 0 }}>
        {trigger === "date.reached" ? (
          <>
            <strong>{p.total.toLocaleString("de-DE")}</strong> Kontakte haben dieses Datum
          </>
        ) : (
          <>
            <strong>{p.total.toLocaleString("de-DE")}</strong> Kontakte sind jetzt in der Zielgruppe
          </>
        )}
        : {p.subscribers.toLocaleString("de-DE")} Abonnenten, {p.customers.toLocaleString("de-DE")} gekennzeichnete Bestandskunden, {others.toLocaleString("de-DE")} ohne Einwilligung
        {others > 0 && " (bekommen keine Werbe-Mail; Benachrichtigung, Merkmal und Photovate-Schritte gehen)"}.
      </p>
      {p.months && (
        <>
          <p className="small muted" style={{ margin: "6px 0 2px" }}>
            Startet in den nächsten 12 Monaten:
          </p>
          <div className="trigger-months" role="img" aria-label="Starts je Monat">
            {p.months.map((m) => (
              <div key={m.month} className="trigger-month" title={`${MONTH(m.month)}: ${m.count} Kontakte`}>
                <span className="count">{m.count || ""}</span>
                <span className="bar" style={{ height: `${Math.round((m.count / max) * 48)}px` }} />
                <span className="label">{MONTH(m.month)}</span>
              </div>
            ))}
          </div>
          {!!p.next?.length && (
            <p className="small muted" style={{ margin: "4px 0 0" }}>
              Nächste Termine: {p.next.map((n) => `${DAY(n.day)} (${n.count})`).join(" · ")}
            </p>
          )}
          {!!p.past && <p className="small muted" style={{ margin: "2px 0 0" }}>{p.past.toLocaleString("de-DE")} Kontakte: Termin schon vorbei – lösen nicht mehr aus.</p>}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hinweise
// ---------------------------------------------------------------------------

export function triggerHint(t: AutomationTrigger): string {
  switch (t) {
    case "lead.received":
      return "Startet bei jeder neuen (echten) Anfrage. Test-Leads lösen nichts aus. Eine Anfrage ist keine Newsletter-Einwilligung.";
    case "contact.subscribed":
      return "Startet, wenn jemand die Newsletter-Anmeldung per Bestätigungslink abschließt (nicht bei Importen).";
    case "contact.interest":
      return "Startet, wenn ein Kontakt in einem Newsletter oder einer Automations-Mail auf einen Button/ein Bild mit diesem Interesse klickt. Klicks von Virenscannern zählen nicht. Je Kontakt und Interesse einmal.";
    case "contact.birthday":
      return `Startet jedes Jahr am Geburtstag um ${ANNIVERSARY_HOUR} Uhr. Für neue Automationen bitte „Stichtag“ verwenden (dort auch „1 Woche vorher“ usw.).`;
    case "plant.anniversary":
      return `Startet jedes Jahr am Tag der Inbetriebnahme um ${ANNIVERSARY_HOUR} Uhr, erstmals ein Jahr danach. Für neue Automationen bitte „Stichtag“ verwenden.`;
    case "contact.score_hot":
      return "Startet, wenn ein Kontakt durch eine neue Aktion die Schwelle „heiß“ erreicht (Einstellungen → Lead-Scoring). Je Kontakt einmal.";
    case "crm.deal.status_changed":
      return "Der Photovate-Abgleich läuft alle 15 Minuten – so lange kann es dauern. Nur Projekte, deren Kunde hier als Kontakt vorhanden ist.";
    case "crm.deal.created":
      return "Startet, wenn in Photovate ein neues Projekt angelegt wird (Abgleich alle 15 Minuten; nicht beim Erstimport).";
    case "date.reached":
      return "Je Kontakt und Termin genau einmal. Ändert sich das Datum (z. B. neue Wartung eingetragen), gibt es einen neuen Termin. Werbe-Mails gehen an Abonnenten – und an Bestandskunden, wenn das am E-Mail-Schritt erlaubt ist.";
    case "segment.entered":
      return "Stündliche Prüfung: Wer neu auf die Bedingungen der Zielgruppe passt, startet. Gezählt werden alle Kontakte (auch ohne Einwilligung); E-Mails gehen trotzdem nur an Abonnenten bzw. erlaubte Bestandskunden.";
    case "email.clicked":
      return "Nur echte Klicks (keine Virenscanner), Start ca. 15 Sekunden nach dem Klick. Je Kontakt und E-Mail einmal.";
    case "web.visit":
      return "Nur bekannte Kontakte mit Cookie-Einwilligung (Einstellungen → Website-Besuche). Gezählt werden Seitenaufrufe, deren Adresse den Text enthält.";
    case "survey.answered":
      return "Startet, sobald jemand die Zufriedenheitsfrage (Baustein „Zufriedenheit“) beantwortet – je Kontakt einmal. Wichtig: Eine Bitte um eine Google-Bewertung nicht nur an Begeisterte schicken; Google untersagt, gezielt nur zufriedene Kunden zu fragen. Die Antwortseite bittet ohnehin alle um eine Bewertung.";
    case "contact.field_set":
      return "Startet, wenn das Feld von Hand, per Import oder durch eine andere Automation gesetzt wird. Änderungen durch diese Automation selbst lösen sie nicht erneut aus.";
  }
}

/** Beschriftung „mehrfach durchlaufen“ – null = gibt es bei diesem Auslöser nicht. */
export function reentryLabel(t: AutomationTrigger): string | null {
  if (t === "contact.birthday" || t === "plant.anniversary" || t === "date.reached") return null;
  if (isDealTrigger(t)) return "Dasselbe Projekt darf mehrfach durchlaufen (z. B. bei erneutem Statuswechsel)";
  if (t === "contact.interest") return "Bei jedem erneuten Klick wieder starten";
  if (t === "email.clicked") return "Bei jedem erneuten Klick wieder starten";
  if (t === "contact.score_hot") return "Erneut starten, wenn der Kontakt abkühlt und später wieder heiß wird";
  if (t === "segment.entered") return "Erneut starten, wenn der Kontakt herausfällt und später wieder hineinkommt";
  if (t === "web.visit") return "Erneut starten (höchstens einmal je Zeitraum)";
  if (t === "contact.field_set") return "Bei jeder passenden Änderung wieder starten";
  if (t === "survey.answered") return "Bei jeder weiteren Umfrage-Antwort wieder starten";
  return "Kontakte dürfen mehrfach durchlaufen";
}
