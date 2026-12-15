import {
  AUTOMATION_TRIGGER_LABEL,
  buildFlow,
  CONDITION_FIELDS,
  OPS_BY_KIND,
  CONDITION_LIMITS,
  flattenSteps,
  isDealTrigger,
  isAnnualTrigger,
  ANNIVERSARY_HOUR,
  type ConditionField,
  type ConditionRule,
  AUTOMATION_TRIGGERS,
  LEAD_SOURCE_LABEL,
  LEAD_SOURCES,
  STEP_LABEL,
  CRM_TASK_PRIORITY_LABEL,
  type CrmTaskPriority,
  type AutomationStep,
  type AutomationStepType,
  type AutomationTrigger,
  type TriggerConfig,
  type CustomField,
  CUSTOM_FIELD_TYPES,
  formatFieldValue,
} from "@pv/shared";
import { useCallback, useEffect, useState } from "react";
import { automationsApi, type AutomationDetail, type AutomationListItem, type LogItem, type RunItem } from "./automationsApi";
import { newsletterApi, type CampaignListItem } from "./newsletter/api";
import { pct } from "./newsletter/Stats";
import { crmWriteApi, request } from "./api";
import { segmentsApi, type SegmentOptions } from "./newsletter/api";
import { customFieldList, fieldMetaOf, RuleRow } from "./SegmentsPage";
import { tagsApi, type TagItem } from "./TagsSettings";

const STATUS: Record<string, [string, string]> = {
  draft: ["Entwurf", "neutral"],
  active: ["aktiv", "ok"],
  paused: ["pausiert", "warn"],
  archived: ["archiviert", "neutral"],
};
const RUN_STATUS: Record<string, [string, string]> = {
  waiting: ["wartet", "warn"],
  running: ["läuft", "warn"],
  completed: ["abgeschlossen", "ok"],
  cancelled: ["gestoppt", "neutral"],
  failed: ["Fehler", "error"],
};
const STEP_ICON: Record<AutomationStepType, string> = { wait: "⏱", email: "✉", notify: "🔔", tag: "🏷", set_field: "✎", crm_note: "📝", crm_task: "☑", condition: "⑂", end: "⏹" };
const CONDITION_ORDER: ConditionField[] = ["subscribed", "email_clicked", "email_opened", "interest", "deal_status", "project_type", "has_deal", "crm_tag", "contact_type", "postal_code", "city", "lead_source", "in_crm", "tag", "score_level", "lifecycle_stage", "active_within", "first_channel", "email_type", "phone_type", "distance_km", "drive_min", "district", "grid_operator", "has_plant", "plant_storage", "plant_kwp", "plant_storage_kwh", "plant_year", "eeg_end", "eeg_end_year", "market_storage_rate", "market_eeg", "score"];

/** Weg zu einer Schrittliste: leer = oberste Ebene, sonst Bedingung + Zweig. */
type BranchPath = { id: string; branch: "yes" | "no" }[];
const pathKey = (p: BranchPath) => p.map((x) => `${x.id}.${x.branch}`).join("/");
function mapList(steps: AutomationStep[], path: BranchPath, fn: (l: AutomationStep[]) => AutomationStep[]): AutomationStep[] {
  if (!path.length) return fn(steps);
  const [h, ...rest] = path;
  return steps.map((s) => (s.id === h!.id && s.type === "condition" ? { ...s, [h!.branch]: mapList(s[h!.branch], rest, fn) } : s));
}
const ERR: Record<string, string> = {
  pause_first: "Bitte die Automation zuerst pausieren.",
  trigger_locked: "Der Auslöser kann nicht mehr geändert werden, weil schon Kontakte durchgelaufen sind.",
  contact_not_found: "Zu dieser E-Mail-Adresse gibt es keinen Kontakt.",
  invalid_email: "Bitte eine gültige E-Mail-Adresse eingeben.",
  no_steps: "Die Automation hat noch keine Schritte.",
  foreign_email: "Eine E-Mail gehört nicht zu dieser Automation.",
};
const errText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return ERR[m] ?? m;
};
const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" }) : "–";
const newStepId = () => Math.random().toString(36).slice(2, 10);

export function AutomationsPage({ id }: { id: string | null }) {
  return id ? <AutomationEditor id={id} /> : <AutomationList />;
}

// ---------------------------------------------------------------------------
// Liste
// ---------------------------------------------------------------------------

function AutomationList() {
  const [items, setItems] = useState<AutomationListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<AutomationTrigger>("lead.received");

  useEffect(() => {
    automationsApi
      .list()
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(errText(e)));
  }, []);

  async function create() {
    try {
      const r = await automationsApi.create(name.trim() || "Neue Automation", trigger);
      window.location.hash = `#/automationen/${r.id}`;
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <>
      <h1>Automationen</h1>
      <p className="muted">
        Automatische Abläufe: ein Auslöser (z. B. neue Anfrage), danach Schritte wie Warten, E-Mail, Team benachrichtigen oder Merkmal setzen.
      </p>
      <section className="card">
        {creating ? (
          <div className="row wrap" style={{ alignItems: "flex-end" }}>
            <label style={{ flex: 2 }}>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Anfrage Website – Bestätigung & Vertrieb" maxLength={120} autoFocus />
            </label>
            <label style={{ flex: 1 }}>
              Auslöser
              <select value={trigger} onChange={(e) => setTrigger(e.target.value as AutomationTrigger)}>
                {AUTOMATION_TRIGGERS.map((t) => (
                  <option key={t} value={t}>
                    {AUTOMATION_TRIGGER_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => void create()}>
              Anlegen
            </button>
            <button type="button" className="secondary" onClick={() => setCreating(false)}>
              Abbrechen
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setCreating(true)}>
            Neue Automation
          </button>
        )}
        {error && <p className="msg error">{error}</p>}
        {!items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint" style={{ marginTop: 12 }}>
            Noch keine Automationen. Ein guter Start: „Neue Anfrage“ → Team benachrichtigen → Eingangsbestätigung an den Interessenten.
          </p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Auslöser</th>
                  <th>Status</th>
                  <th>Gerade unterwegs</th>
                  <th>Durchläufe gesamt</th>
                  <th>Geändert</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <a href={`#/automationen/${a.id}`}>{a.name}</a>
                    </td>
                    <td className="small">{AUTOMATION_TRIGGER_LABEL[a.trigger_type] ?? a.trigger_type}</td>
                    <td>
                      <span className={`badge ${STATUS[a.status]?.[1] ?? "neutral"}`}>{STATUS[a.status]?.[0] ?? a.status}</span>
                    </td>
                    <td>{a.active_runs}</td>
                    <td>{a.total_runs}</td>
                    <td className="small nowrap">{fmt(a.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

/** Mehrfachauswahl mit Häkchen (Photovate-Status/-Projektarten). */
function IdChecklist(props: {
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

function AutomationEditor({ id }: { id: string }) {
  const [data, setData] = useState<AutomationDetail | null>(null);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<AutomationTrigger>("lead.received");
  const [cfg, setCfg] = useState<TriggerConfig>({});
  const [steps, setSteps] = useState<AutomationStep[]>([]);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string; list?: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newsletters, setNewsletters] = useState<CampaignListItem[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [segOptions, setSegOptions] = useState<SegmentOptions | null>(null);
  const [interests, setInterests] = useState<string[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [runsKey, setRunsKey] = useState(0);

  const load = useCallback(async () => {
    const d = await automationsApi.get(id);
    setData(d);
    setName(d.automation.name);
    setTrigger(d.automation.trigger_type);
    setCfg(d.triggerConfig);
    setSteps(d.definition.steps);
    setDirty(false);
  }, [id]);
  useEffect(() => {
    load().catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));
  }, [load]);

  useEffect(() => {
    segmentsApi.options().then(setSegOptions).catch(() => setSegOptions(null));
    tagsApi
      .list()
      .then((r) => setTags(r.items))
      .catch(() => setTags([]));
    request<{ items: string[] }>("/api/admin/interests")
      .then((r) => setInterests(r.items))
      .catch(() => setInterests([]));
  }, []);

  useEffect(() => {
    newsletterApi
      .list()
      .then((r) => setNewsletters(r.items.filter((x) => x.subject)))
      .catch(() => setNewsletters([]));
  }, []);

  async function copyFrom(campaignId: string, sourceId: string, hasContent: boolean) {
    const src = newsletters.find((x) => x.id === sourceId);
    if (!src) return;
    if (hasContent && !window.confirm(`Den bisherigen Inhalt dieser E-Mail durch „${src.name}“ ersetzen?`)) return;
    if (dirty && !(await save(true))) return;
    setBusy(true);
    try {
      await automationsApi.copyEmailFrom(id, campaignId, sourceId);
      await load();
      setMsg({ kind: "ok", text: `Inhalt aus „${src.name}“ übernommen. Mit „E-Mail bearbeiten“ können Sie ihn anpassen – der Newsletter selbst bleibt unverändert.` });
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (!data) return <p>{msg?.text ?? "Lade …"}</p>;
  const a = data.automation;
  const editable = a.status !== "active" && a.status !== "archived";
  const emailById = new Map(data.emails.map((e) => [e.id, e]));

  const change = (fn: (s: AutomationStep[]) => AutomationStep[]) => {
    setSteps(fn);
    setDirty(true);
  };
  const flow = buildFlow(steps);
  const updateIn = (path: BranchPath, i: number, patch: Partial<AutomationStep>) =>
    change((s) => mapList(s, path, (l) => l.map((x, j) => (j === i ? ({ ...x, ...patch } as AutomationStep) : x))));
  // Auswahl für „Hat E-Mail geöffnet/geklickt“: Mails dieser Automation, die VOR der Bedingung kommen, und versendete Newsletter.
  const order = flattenSteps(steps);
  const sentNewsletters = newsletters
    .filter((n) => n.status !== "draft" && n.status !== "scheduled")
    .map((n) => ({ id: n.id, name: `Newsletter: ${n.name}` }));
  const mailOptionsBefore = (conditionId: string) => {
    const at = order.findIndex((x) => x.id === conditionId);
    return [
      ...order.slice(0, Math.max(0, at)).flatMap((st) =>
        st.type === "email" ? [{ id: st.campaignId, name: `Diese Automation, Schritt ${flow.get(st.id)?.label}: ${emailById.get(st.campaignId)?.subject ?? "E-Mail (noch ohne Betreff)"}` }] : [],
      ),
      ...sentNewsletters,
    ];
  };
  const conditionOptions = (conditionId: string) => (f: ConditionField) =>
    f === "email_clicked" || f === "email_opened" ? mailOptionsBefore(conditionId) : f === "interest" ? interests.map((x) => ({ id: x, name: x })) : undefined;

  async function save(quiet = false): Promise<boolean> {
    setBusy(true);
    try {
      await automationsApi.save(id, { name, trigger_type: trigger, trigger_config: cfg, definition: { steps } });
      await load();
      if (!quiet) setMsg({ kind: "ok", text: "Gespeichert." });
      return true;
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addStep(path: BranchPath, at: number, type: AutomationStepType) {
    setAdding(null);
    let step: AutomationStep;
    if (type === "condition") step = { id: newStepId(), type, match: "all", rules: [], yes: [], no: [] };
    else if (type === "end") step = { id: newStepId(), type };
    else if (type === "wait") step = { id: newStepId(), type, amount: 1, unit: "days", businessHours: true };
    else if (type === "notify")
      step = { id: newStepId(), type, to: "", subject: "Neue Anfrage: {{vorname}} {{nachname}}", message: "Bitte innerhalb eines Werktags melden." };
    else if (type === "tag") step = { id: newStepId(), type, action: "add", tag: "" };
    else if (type === "set_field") step = { id: newStepId(), type, fieldId: "", value: null };
    else if (type === "crm_note") step = { id: newStepId(), type, text: "", details: true };
    else if (type === "crm_task")
      step = { id: newStepId(), type, title: "Rückruf: {{vorname}} {{nachname}}", description: "", dueDays: 1, priority: "medium", assignedTo: "", details: true };
    else {
      try {
        const r = await automationsApi.newEmail(id, `${name} – E-Mail ${flattenSteps(steps).filter((s) => s.type === "email").length + 1}`);
        step = { id: newStepId(), type, campaignId: r.id, mode: trigger === "lead.received" ? "lead_reply" : "marketing" };
      } catch (e) {
        setMsg({ kind: "error", text: errText(e) });
        return;
      }
    }
    const next = mapList(steps, path, (l) => [...l.slice(0, at), step, ...l.slice(at)]);
    setSteps(next);
    setDirty(true);
    if (type === "email") {
      // Sofort speichern, damit die neue E-Mail zur Automation gehört.
      setBusy(true);
      try {
        await automationsApi.save(id, { name, trigger_type: trigger, trigger_config: cfg, definition: { steps: next } });
        await load();
      } catch (e) {
        setMsg({ kind: "error", text: errText(e) });
      } finally {
        setBusy(false);
      }
    }
  }

  async function openEmail(campaignId: string) {
    if (dirty && !(await save(true))) return;
    window.location.hash = `#/newsletter/${campaignId}`;
  }

  async function activate() {
    if (dirty && !(await save(true))) return;
    setBusy(true);
    const r = await automationsApi.activate(id);
    setBusy(false);
    if (r.ok) {
      setMsg({ kind: "ok", text: "Aktiviert. Ab jetzt lösen neue Ereignisse die Automation aus (frühere nicht)." });
      await load();
    } else setMsg({ kind: "error", text: "Noch nicht bereit:", list: r.body.problems ?? [errText(new Error(r.body.error ?? "Fehler"))] });
  }

  async function pause() {
    try {
      await automationsApi.pause(id);
      setMsg({ kind: "ok", text: "Pausiert. Wartende Kontakte bleiben stehen und laufen beim erneuten Aktivieren weiter." });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    }
  }

  async function remove() {
    if (!window.confirm(a.status === "draft" ? "Automation löschen?" : "Automation löschen? Wenn schon Kontakte durchgelaufen sind, wird sie stattdessen archiviert (Protokoll bleibt).")) return;
    try {
      const r = await automationsApi.remove(id);
      if (r.archived) window.alert("Die Automation wurde archiviert, weil schon Kontakte durchgelaufen sind.");
      window.location.hash = "#/automationen";
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    }
  }

  const insertButton = (path: BranchPath, at: number) => {
    if (!editable) return null;
    const key = `${pathKey(path)}:${at}`;
    const types = (Object.keys(STEP_LABEL) as AutomationStepType[]).filter(
      (t) => (t !== "condition" || path.length < CONDITION_LIMITS.depth) && (t !== "end" || path.length > 0),
    );
    return (
      <div className="flow-insert">
        {adding === key ? (
          <div className="flow-menu">
            {types.map((t) => (
              <button key={t} type="button" className="secondary small-button" onClick={() => void addStep(path, at, t)}>
                {STEP_ICON[t]} {STEP_LABEL[t]}
              </button>
            ))}
            <button type="button" className="linklike small" onClick={() => setAdding(null)}>
              abbrechen
            </button>
          </div>
        ) : (
          <button type="button" className="flow-plus" onClick={() => setAdding(key)} title="Schritt einfügen">
            +
          </button>
        )}
      </div>
    );
  };

  const renderList = (list: AutomationStep[], path: BranchPath): React.ReactNode => (
    <>
      {insertButton(path, 0)}
      {list.map((s, i) => (
        <div key={s.id}>
          <div className={`flow-card${s.type === "condition" ? " flow-condition" : ""}${s.type === "end" ? " flow-stop" : ""}`}>
            <div className="flow-head">
              <span className="flow-icon">{STEP_ICON[s.type]}</span>
              <strong>
                {flow.get(s.id)?.label}. {STEP_LABEL[s.type]}
              </strong>
              {data.waitingAt[s.id] ? <span className="badge warn" title="Kontakte, für die dieser Schritt als Nächstes ansteht">{data.waitingAt[s.id]} warten auf diesen Schritt</span> : null}
              <span className="spacer" />
              {editable && (
                <>
                  <button type="button" className="secondary small-button" disabled={i === 0} onClick={() => change((x) => mapList(x, path, (l) => swap(l, i, i - 1)))} title="nach oben">
                    ↑
                  </button>
                  <button type="button" className="secondary small-button" disabled={i === list.length - 1} onClick={() => change((x) => mapList(x, path, (l) => swap(l, i, i + 1)))} title="nach unten">
                    ↓
                  </button>
                  <button
                    type="button"
                    className="secondary small-button danger"
                    onClick={() => {
                      if (s.type === "condition" && (s.yes.length || s.no.length) && !window.confirm("Bedingung samt aller Schritte in den Zweigen entfernen?")) return;
                      change((x) => mapList(x, path, (l) => l.filter((_, j) => j !== i)));
                    }}
                    title="Schritt entfernen"
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
            {s.type === "condition" ? (
              <ConditionBody step={s} editable={editable} onChange={(p) => updateIn(path, i, p)} segOptions={segOptions} optionsFor={conditionOptions(s.id)} />
            ) : s.type === "end" ? (
              <p className="hint">Hier endet die Automation für diesen Kontakt. Weitere Schritte danach werden nicht ausgeführt.</p>
            ) : (
              <StepBody
                step={s}
                trigger={trigger}
                editable={editable}
                onChange={(p) => updateIn(path, i, p)}
                email={s.type === "email" ? emailById.get(s.campaignId) : undefined}
                onOpenEmail={(cid) => void openEmail(cid)}
                newsletters={newsletters}
                onCopyFrom={(cid, src, has) => void copyFrom(cid, src, has)}
                defaultNotify={data.defaultNotify}
                tags={tags}
                interests={interests}
                customFields={segOptions?.customFields ?? []}
              />
            )}
          </div>
          {s.type === "condition" && (
            <div className="flow-branches">
              {(["yes", "no"] as const).map((b) => (
                <div key={b} className={`flow-branch flow-branch-${b}`}>
                  <div className="flow-branch-head">{b === "yes" ? "✓ Ja" : "✗ Nein"}</div>
                  {renderList(s[b], [...path, { id: s.id, branch: b }])}
                  {!s[b].some((x) => x.type === "end") && <div className="flow-join">↓ weiter unten</div>}
                </div>
              ))}
            </div>
          )}
          {s.type !== "end" && insertButton(path, i + 1)}
        </div>
      ))}
    </>
  );

  return (
    <div className="automation">
      <div className="nle-top">
        <a href="#/automationen" className="small">
          ← Alle Automationen
        </a>
        <input className="nle-name" value={name} onChange={(e) => (setName(e.target.value), setDirty(true))} disabled={!editable} maxLength={120} aria-label="Name" />
        <span className={`badge ${STATUS[a.status]?.[1] ?? "neutral"}`}>{STATUS[a.status]?.[0]}</span>
        {editable && <span className={`badge ${dirty ? "warn" : "ok"}`}>{dirty ? "nicht gespeichert" : "gespeichert"}</span>}
        <span className="spacer" />
        {editable && (
          <button type="button" className="secondary" onClick={() => void save()} disabled={busy || !dirty}>
            Speichern
          </button>
        )}
        {a.status === "active" ? (
          <button type="button" className="secondary" onClick={() => void pause()}>
            ⏸ Pausieren
          </button>
        ) : a.status !== "archived" ? (
          <button type="button" className="send-button" onClick={() => void activate()} disabled={busy}>
            ▶ Aktivieren
          </button>
        ) : null}
        {a.status !== "active" && (
          <button type="button" className="secondary danger" onClick={() => void remove()}>
            Löschen
          </button>
        )}
      </div>
      {msg && (
        <div className={`msg ${msg.kind}`}>
          {msg.text}
          {msg.list && (
            <ul>
              {msg.list.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {a.status === "active" && <p className="msg info">Die Automation ist aktiv. Zum Bearbeiten bitte pausieren.</p>}

      <div className="automation-grid">
        <div className="flow">
          <div className="flow-card flow-trigger">
            <div className="flow-head">
              <span className="flow-icon">⚡</span>
              <strong>Auslöser</strong>
            </div>
            <select value={trigger} onChange={(e) => (setTrigger(e.target.value as AutomationTrigger), setDirty(true))} disabled={!editable}>
              {AUTOMATION_TRIGGERS.map((t) => (
                <option key={t} value={t}>
                  {AUTOMATION_TRIGGER_LABEL[t]}
                </option>
              ))}
            </select>
            {trigger === "lead.received" && (
              <div className="flow-sources">
                <span className="small muted">Quellen:</span>
                {LEAD_SOURCES.map((s) => (
                  <label key={s} className="check-inline">
                    <input
                      type="checkbox"
                      disabled={!editable}
                      checked={!cfg.sources?.length || cfg.sources.includes(s)}
                      onChange={(e) => {
                        const all = cfg.sources?.length ? cfg.sources : [...LEAD_SOURCES];
                        const next = e.target.checked ? [...new Set([...all, s])] : all.filter((x) => x !== s);
                        setCfg({ ...cfg, sources: next.length === LEAD_SOURCES.length ? [] : next });
                        setDirty(true);
                      }}
                    />
                    {LEAD_SOURCE_LABEL[s]}
                  </label>
                ))}
              </div>
            )}
            {trigger === "contact.interest" && (
              <IdChecklist
                label="Startet bei echtem Klick auf (leer = jedes Interesse):"
                items={interests.map((i) => ({ id: i, name: i }))}
                missingLabel="nicht mehr in der Interessen-Liste"
                emptyLabel="Noch keine Interessen angelegt (Einstellungen → Interessen)."
                value={cfg.interests ?? []}
                disabled={!editable}
                onChange={(v) => (setCfg({ ...cfg, interests: v }), setDirty(true))}
              />
            )}
            {trigger === "plant.anniversary" && <YearsPicker value={cfg.years ?? []} disabled={!editable} onChange={(v) => (setCfg({ ...cfg, years: v }), setDirty(true))} />}
            {isDealTrigger(trigger) && (
              <>
                <IdChecklist
                  label={trigger === "crm.deal.status_changed" ? "Startet, wenn der Projektstatus wechselt auf:" : "Nur Projekte mit Status (leer = jeder):"}
                  items={segOptions?.deal_status ?? []}
                  value={cfg.statuses ?? []}
                  disabled={!editable}
                  onChange={(v) => (setCfg({ ...cfg, statuses: v }), setDirty(true))}
                />
                <IdChecklist
                  label="Nur diese Projektarten (leer = alle):"
                  items={segOptions?.project_type ?? []}
                  value={cfg.projectTypes ?? []}
                  disabled={!editable}
                  onChange={(v) => (setCfg({ ...cfg, projectTypes: v }), setDirty(true))}
                />
              </>
            )}
            <p className="hint">
              {trigger === "lead.received"
                ? "Startet bei jeder neuen (echten) Anfrage. Test-Leads lösen nichts aus. Eine Anfrage ist keine Newsletter-Einwilligung."
                : trigger === "contact.subscribed"
                  ? "Startet, wenn jemand die Newsletter-Anmeldung per Bestätigungslink abschließt (nicht bei Importen)."
                  : trigger === "contact.interest"
                    ? "Startet, wenn ein Kontakt in einem Newsletter oder einer Automations-Mail auf einen Button/ein Bild mit diesem Interesse klickt. Klicks von Virenscannern zählen nicht. Je Kontakt und Interesse einmal. Interessen pflegen Sie unter Einstellungen → Interessen."
                    : trigger === "contact.birthday"
                    ? `Startet jedes Jahr am Geburtstag um ${ANNIVERSARY_HOUR} Uhr (29. Februar: in anderen Jahren am 28.). Geburtsdatum kommt aus Photovate bzw. dem HubSpot-Import – nur Kontakte mit gepflegtem Geburtsdatum. Glückwunsch-Mails sind Werbung: sie gehen nur an Abonnenten. Je Kontakt einmal im Jahr.`
                    : trigger === "plant.anniversary"
                    ? `Startet jedes Jahr am Tag der Inbetriebnahme um ${ANNIVERSARY_HOUR} Uhr, erstmals ein Jahr danach. Das Datum stammt aus dem Marktstammdatenregister bzw. den Registrierungsbestätigungen (PDF) – nur Kontakte mit zugeordneter PV-Anlage (Einstellungen → PV-Anlagen). Platzhalter {{anlage_jahre}} = Jahre in Betrieb. Mails nur an Abonnenten; je Kontakt einmal im Jahr.`
                    : trigger === "contact.score_hot"
                    ? "Startet, wenn ein Kontakt durch eine neue Aktion die Schwelle „heiß“ erreicht (Einstellungen → Lead-Scoring). Ideal mit „Team benachrichtigen“ – die Mail enthält den aktuellen Score. Je Kontakt einmal."
                    : trigger === "crm.deal.status_changed"
                    ? "Der Photovate-Abgleich läuft alle 15 Minuten – so lange kann es dauern, bis die Automation startet. Nur Projekte, deren Kunde hier als Kontakt vorhanden ist. Werbe-Mails gehen nur an Abonnenten; Benachrichtigung und Merkmal funktionieren für alle."
                    : "Startet, wenn in Photovate ein neues Projekt angelegt wird (Abgleich alle 15 Minuten; nicht beim Erstimport). Werbe-Mails gehen nur an Abonnenten; Benachrichtigung und Merkmal funktionieren für alle."}
            </p>
            {!isAnnualTrigger(trigger) && <label className="check-inline">
              <input type="checkbox" disabled={!editable} checked={!!cfg.allowReentry} onChange={(e) => (setCfg({ ...cfg, allowReentry: e.target.checked }), setDirty(true))} />
              {isDealTrigger(trigger)
                ? "Dasselbe Projekt darf mehrfach durchlaufen (z. B. bei erneutem Statuswechsel)"
                : trigger === "contact.interest"
                  ? "Bei jedem erneuten Klick wieder starten"
                  : trigger === "contact.score_hot"
                  ? "Erneut starten, wenn der Kontakt abkühlt und später wieder heiß wird"
                  : "Kontakte dürfen mehrfach durchlaufen"}
            </label>}
          </div>

          {renderList(steps, [])}
          <div className="flow-end">Ende</div>
        </div>

        <aside className="automation-side">
          <section className="card">
            <h3>Durchläufe</h3>
            <div className="stat-grid">
              <div className="stat">
                <div className="stat-value">{(data.runCounts.waiting ?? 0) + (data.runCounts.running ?? 0)}</div>
                <div className="stat-label">gerade unterwegs</div>
              </div>
              <div className="stat">
                <div className="stat-value">{data.runCounts.completed ?? 0}</div>
                <div className="stat-label">abgeschlossen</div>
              </div>
              <div className="stat">
                <div className="stat-value">{data.runCounts.cancelled ?? 0}</div>
                <div className="stat-label">gestoppt (z. B. abgemeldet)</div>
              </div>
              <div className={`stat${data.runCounts.failed ? " warn" : ""}`}>
                <div className="stat-value">{data.runCounts.failed ?? 0}</div>
                <div className="stat-label">mit Fehler</div>
              </div>
            </div>
          </section>
          <TestRun automationId={id} disabled={busy} beforeRun={async () => !dirty || (await save(true))} onDone={() => setRunsKey((k) => k + 1)} />
          {a.status === "draft" && data.problems.length > 0 && (
            <section className="card">
              <h3>Noch zu erledigen</h3>
              <ul className="small">
                {data.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      <Runs automationId={id} steps={steps} key={runsKey} />
    </div>
  );
}

function swap<T>(arr: T[], i: number, j: number): T[] {
  const next = [...arr];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

function ConditionBody({
  step: s,
  editable,
  onChange,
  segOptions,
  optionsFor,
}: {
  step: Extract<AutomationStep, { type: "condition" }>;
  editable: boolean;
  onChange: (p: Partial<AutomationStep>) => void;
  segOptions: SegmentOptions | null;
  optionsFor: (f: ConditionField) => { id: string; name: string }[] | undefined;
}) {
  const setRules = (rules: ConditionRule[]) => onChange({ rules } as Partial<AutomationStep>);
  const metaOf = (f: ConditionField) => fieldMetaOf(f, segOptions, (x) => CONDITION_FIELDS[x as Exclude<ConditionField, `cf:${string}`>]);
  const add = (field: ConditionField) => {
    const kind = metaOf(field).kind;
    setRules([...s.rules, { field, op: OPS_BY_KIND[kind][0]!.op, values: [] }]);
  };
  return (
    <>
      <div className="row" style={{ alignItems: "center", gap: 8 }}>
        <span className="small">Ja, wenn</span>
        <div className="seg">
          <button type="button" disabled={!editable} className={s.match === "all" ? "on" : ""} onClick={() => onChange({ match: "all" } as Partial<AutomationStep>)}>
            alle
          </button>
          <button type="button" disabled={!editable} className={s.match === "any" ? "on" : ""} onClick={() => onChange({ match: "any" } as Partial<AutomationStep>)}>
            mindestens eine
          </button>
        </div>
        <span className="small">Regeln zutreffen:</span>
      </div>
      {s.rules.length === 0 && <p className="hint">Noch keine Regel – unten eine auswählen.</p>}
      {s.rules.map((r, i) => (
        <RuleRow
          key={`${i}-${r.field}`}
          rule={r}
          options={segOptions}
          fieldMeta={metaOf(r.field)}
          optionList={optionsFor(r.field)}
          disabled={!editable}
          joiner={i > 0 ? (s.match === "any" ? "oder" : "und") : null}
          onChange={(nr) => setRules(s.rules.map((x, j) => (j === i ? nr : x)))}
          onRemove={() => setRules(s.rules.filter((_, j) => j !== i))}
        />
      ))}
      {editable && s.rules.length < CONDITION_LIMITS.rules && (
        <select
          value=""
          onChange={(e) => e.target.value && add(e.target.value as ConditionField)}
          style={{ maxWidth: 320 }}
          aria-label="Regel hinzufügen"
        >
          <option value="">+ Regel hinzufügen …</option>
          <optgroup label="Verhalten">
            {CONDITION_ORDER.slice(0, 4).map((f) => (
              <option key={f} value={f}>
                {metaOf(f).label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Photovate & Kontaktdaten">
            {CONDITION_ORDER.slice(4).map((f) => (
              <option key={f} value={f}>
                {metaOf(f).label}
              </option>
            ))}
          </optgroup>
          {customFieldList(segOptions).length > 0 && (
            <optgroup label="Eigene Felder">
              {customFieldList(segOptions).map((f) => (
                <option key={f} value={f}>
                  {metaOf(f).label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
      <p className="hint">Wird geprüft, wenn der Kontakt diesen Schritt erreicht. Tipp: vorher „Warten“ einfügen, damit z. B. Zeit für einen Klick bleibt.</p>
    </>
  );
}

function StepBody({
  step: s,
  trigger,
  editable,
  onChange,
  email,
  onOpenEmail,
  newsletters,
  onCopyFrom,
  defaultNotify,
  tags,
  interests,
  customFields,
}: {
  step: AutomationStep;
  trigger: AutomationTrigger;
  editable: boolean;
  onChange: (p: Partial<AutomationStep>) => void;
  email?: { id: string; subject: string | null; has_content: number; reached: number; opened: number; clicked: number };
  onOpenEmail: (id: string) => void;
  newsletters: CampaignListItem[];
  onCopyFrom: (campaignId: string, sourceId: string, hasContent: boolean) => void;
  defaultNotify: string[];
  tags: TagItem[];
  interests: string[];
  customFields: CustomField[];
}) {
  switch (s.type) {
    case "set_field":
      return <SetFieldBody step={s} editable={editable} onChange={onChange} fields={customFields} />;
    case "wait":
      return (
        <>
          <div className="row" style={{ alignItems: "center" }}>
            <input
              type="number"
              min={1}
              max={365}
              value={s.amount}
              onChange={(e) => onChange({ amount: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
              disabled={!editable}
              style={{ maxWidth: 90, flex: "none", minWidth: 0 }}
            />
            <select value={s.unit} onChange={(e) => onChange({ unit: e.target.value as "minutes" | "hours" | "days" })} disabled={!editable} style={{ maxWidth: 160 }}>
              <option value="minutes">Minuten</option>
              <option value="hours">Stunden</option>
              <option value="days">Tage</option>
            </select>
          </div>
          <label className="check-inline">
            <input type="checkbox" checked={!!s.businessHours} onChange={(e) => onChange({ businessHours: e.target.checked })} disabled={!editable} />
            danach nur Mo–Fr 9–17 Uhr weitermachen (sonst auf den nächsten Werktag verschieben)
          </label>
        </>
      );
    case "email":
      return (
        <>
          <div className="row wrap" style={{ alignItems: "center" }}>
            <select value={s.mode} onChange={(e) => onChange({ mode: e.target.value as "marketing" | "lead_reply" })} disabled={!editable} style={{ maxWidth: 360 }}>
              <option value="marketing">Werbe-Mail (nur an Newsletter-Abonnenten)</option>
              <option value="lead_reply" disabled={trigger !== "lead.received"}>
                Antwort auf die Anfrage (ohne Werbung)
              </option>
            </select>
            <button type="button" className="secondary" onClick={() => onOpenEmail(s.campaignId)}>
              {email?.has_content ? "✎ E-Mail bearbeiten" : "✎ E-Mail gestalten"}
            </button>
          </div>
          {editable && newsletters.length > 0 && (
            <label className="small" style={{ display: "block", marginTop: 8 }}>
              Inhalt aus vorhandenem Newsletter übernehmen
              <select
                value=""
                onChange={(e) => e.target.value && onCopyFrom(s.campaignId, e.target.value, !!email?.has_content)}
                style={{ maxWidth: 520, display: "block" }}
              >
                <option value="">– Newsletter auswählen –</option>
                {(["draft", "sent", "scheduled"] as const).map((st) => {
                  const items = newsletters.filter((n) => (st === "sent" ? n.status !== "draft" && n.status !== "scheduled" : n.status === st));
                  if (!items.length) return null;
                  return (
                    <optgroup key={st} label={st === "draft" ? "Entwürfe" : st === "sent" ? "Versendet" : "Geplant"}>
                      {items.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </label>
          )}
          <p className="small">
            Betreff: {email?.subject ? <strong>{email.subject}</strong> : <span className="muted">noch keiner</span>}
            {!email?.has_content && <span className="badge warn" style={{ marginLeft: 6 }}>noch nicht gestaltet</span>}
          </p>
          {email && email.reached > 0 && (
            <p className="small">
              Verschickt {email.reached}
              {s.mode === "marketing" && (
                <>
                  {" "}
                  · geöffnet {pct(email.opened, email.reached)} · geklickt {pct(email.clicked, email.reached)}
                </>
              )}
            </p>
          )}
          <p className="hint">
            {s.mode === "lead_reply"
              ? "Geht auch ohne Newsletter-Einwilligung raus – darum nur sachliche Antwort (Eingangsbestätigung, Ansprechpartner), keine Werbung. Ohne Öffnungs-/Klickmessung."
              : "Kontakte ohne Newsletter-Einwilligung werden bei diesem Schritt übersprungen. Abgemeldete und gesperrte Adressen stoppen die Automation."}
          </p>
        </>
      );
    case "notify":
      return (
        <>
          <label>
            An (intern)
            <input
              value={s.to}
              onChange={(e) => onChange({ to: e.target.value })}
              disabled={!editable}
              placeholder={defaultNotify.length ? `leer = ${defaultNotify.join(", ")}` : "vertrieb@mueller-systems.eu"}
            />
          </label>
          <label>
            Betreff
            <input value={s.subject} onChange={(e) => onChange({ subject: e.target.value })} disabled={!editable} maxLength={150} />
          </label>
          <label>
            Nachricht
            <textarea value={s.message} onChange={(e) => onChange({ message: e.target.value })} disabled={!editable} maxLength={2000} rows={3} />
          </label>
          <p className="hint">Die Mail enthält automatisch Name, Kontaktdaten und – bei Anfragen – Quelle und Nachricht. Platzhalter wie {"{{name}}"}, {"{{anschrift}}"}, {"{{anlage_kwp}}"}: <a href="#/einstellungen/platzhalter" target="_blank" rel="noreferrer">alle Platzhalter</a>.</p>
        </>
      );
    case "crm_note":
      return (
        <>
          <label>
            Notiz
            <textarea value={s.text} onChange={(e) => onChange({ text: e.target.value })} disabled={!editable} maxLength={4000} rows={3} placeholder="z. B. Hat sich über das Anfrageformular gemeldet." />
          </label>
          <label className="check-inline">
            <input type="checkbox" checked={s.details} onChange={(e) => onChange({ details: e.target.checked })} disabled={!editable} /> Angaben zu Kontakt und Auslöser anhängen
          </label>
          <p className="hint">{CRM_STEP_HINT} Die Notiz landet am Photovate-Kontakt, sonst am Photovate-Lead des Kontakts; gibt es beides nicht, wird der Schritt übersprungen.</p>
        </>
      );
    case "crm_task":
      return (
        <>
          <label>
            Titel
            <input value={s.title} onChange={(e) => onChange({ title: e.target.value })} disabled={!editable} maxLength={200} />
          </label>
          <label>
            Beschreibung
            <textarea value={s.description} onChange={(e) => onChange({ description: e.target.value })} disabled={!editable} maxLength={4000} rows={2} />
          </label>
          <div className="row wrap" style={{ alignItems: "center" }}>
            <label className="check-inline">
              fällig in
              <select value={s.dueDays} onChange={(e) => onChange({ dueDays: Number(e.target.value) })} disabled={!editable}>
                {[0, 1, 2, 3, 5, 10, 20].map((d) => (
                  <option key={d} value={d}>
                    {d === 0 ? "am selben Tag" : `${d} Werktag${d > 1 ? "en" : ""}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="check-inline">
              Priorität
              <select value={s.priority} onChange={(e) => onChange({ priority: e.target.value as CrmTaskPriority })} disabled={!editable}>
                {(Object.keys(CRM_TASK_PRIORITY_LABEL) as CrmTaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {CRM_TASK_PRIORITY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            <EmployeeSelect value={s.assignedTo} disabled={!editable} onChange={(v) => onChange({ assignedTo: v })} />
            <label className="check-inline">
              <input type="checkbox" checked={s.details} onChange={(e) => onChange({ details: e.target.checked })} disabled={!editable} /> Angaben anhängen
            </label>
          </div>
          <p className="hint">
            {CRM_STEP_HINT} Platzhalter wie {"{{name}}"}, {"{{anschrift}}"}, {"{{anlage_kwp}}"}: <a href="#/einstellungen/platzhalter" target="_blank" rel="noreferrer">alle Platzhalter</a>. Aufgaben hängen in Photovate nicht am Kontakt – mit „Angaben anhängen“ stehen Name und
            Kontaktdaten in der Beschreibung. Bei Projekt-Auslösern hängt die Aufgabe am Projekt.
          </p>
        </>
      );
    case "tag":
      return (
        <div className="row wrap" style={{ alignItems: "center" }}>
          <select value={s.action} onChange={(e) => onChange({ action: e.target.value as "add" | "remove" })} disabled={!editable} style={{ maxWidth: 160 }}>
            <option value="add">setzen</option>
            <option value="remove">entfernen</option>
          </select>
          <select value={s.tag} onChange={(e) => onChange({ tag: e.target.value })} disabled={!editable} style={{ maxWidth: 360 }}>
            <option value="">– Merkmal auswählen –</option>
            {s.tag && !tags.some((t) => t.name === s.tag) && !interests.some((i) => `Interesse: ${i}` === s.tag) && (
              <option value={s.tag}>{s.tag} (nicht in der Liste)</option>
            )}
            {tags.length > 0 && (
              <optgroup label="Merkmale">
                {tags.map((t) => (
                  <option key={t.id} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
            )}
            {interests.length > 0 && (
              <optgroup label="Interessen">
                {interests.map((i) => (
                  <option key={i} value={`Interesse: ${i}`}>
                    Interesse: {i}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <a href="#/einstellungen/merkmale" className="small" target="_blank" rel="noreferrer">
            Merkmale verwalten
          </a>
        </div>
      );
  }
}

/** Schritt „Eigenes Feld setzen“: Feld wählen, Wert passend zur Feldart (oder leeren). */
function SetFieldBody({
  step: s,
  editable,
  onChange,
  fields,
}: {
  step: Extract<AutomationStep, { type: "set_field" }>;
  editable: boolean;
  onChange: (p: Partial<AutomationStep>) => void;
  fields: CustomField[];
}) {
  const editableFields = fields.filter((f) => f.type !== "calc");
  const f = fields.find((x) => x.id === s.fieldId);
  const clear = s.value === null;
  const today = () => new Date().toISOString().slice(0, 10);
  const valueInput = () => {
    if (!f || clear) return null;
    const v = s.value ?? "";
    const set = (value: string) => onChange({ value } as Partial<AutomationStep>);
    switch (f.type) {
      case "select":
        return (
          <select value={v} onChange={(e) => set(e.target.value)} disabled={!editable} style={{ maxWidth: 260 }}>
            <option value="">– Wert wählen –</option>
            {f.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        );
      case "boolean":
        return (
          <div className="seg">
            <button type="button" disabled={!editable} className={v === "1" ? "on" : ""} onClick={() => set("1")}>ja</button>
            <button type="button" disabled={!editable} className={v === "0" ? "on" : ""} onClick={() => set("0")}>nein</button>
          </div>
        );
      case "date":
        return (
          <>
            <div className="seg">
              <button type="button" disabled={!editable} className={v === "today" ? "on" : ""} onClick={() => set("today")}>Tag des Durchlaufs</button>
              <button type="button" disabled={!editable} className={v !== "today" ? "on" : ""} onClick={() => set(today())}>festes Datum</button>
            </div>
            {v !== "today" && <input type="date" value={v} onChange={(e) => set(e.target.value)} disabled={!editable} style={{ maxWidth: 180 }} />}
          </>
        );
      default:
        return (
          <input
            value={v}
            onChange={(e) => set(e.target.value)}
            disabled={!editable}
            inputMode={f.type === "number" ? "decimal" : undefined}
            placeholder={f.type === "number" ? `Zahl${f.unit ? ` in ${f.unit}` : ""}` : "Text"}
            style={{ maxWidth: 260 }}
          />
        );
    }
  };
  return (
    <>
      <div className="row wrap" style={{ alignItems: "center", gap: 8 }}>
        <select value={s.fieldId} onChange={(e) => onChange({ fieldId: e.target.value, value: null } as Partial<AutomationStep>)} disabled={!editable} style={{ maxWidth: 280 }}>
          <option value="">– Eigenes Feld wählen –</option>
          {s.fieldId && !f && <option value={s.fieldId}>(gelöschtes Feld)</option>}
          {editableFields.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label} ({CUSTOM_FIELD_TYPES.find((t) => t.id === x.type)?.label})
            </option>
          ))}
        </select>
        {f && (
          <select
            value={clear ? "clear" : "set"}
            onChange={(e) => onChange({ value: e.target.value === "clear" ? null : "" } as Partial<AutomationStep>)}
            disabled={!editable}
            style={{ maxWidth: 140 }}
          >
            <option value="set">setzen auf</option>
            <option value="clear">leeren</option>
          </select>
        )}
        {valueInput()}
        <a href="#/einstellungen/felder" className="small" target="_blank" rel="noreferrer">
          Felder verwalten
        </a>
      </div>
      {editableFields.length === 0 && <p className="hint">Noch keine eigenen Felder – anlegen unter Einstellungen → Eigene Felder.</p>}
      {f && !clear && s.value && (
        <p className="hint">
          Ergebnis im Kontakt: „{s.value === "today" ? "Datum, an dem der Kontakt diesen Schritt erreicht" : formatFieldValue(f, s.value)}“. Ein vorhandener Wert wird überschrieben.
        </p>
      )}
    </>
  );
}

function TestRun({ automationId, disabled, beforeRun, onDone }: { automationId: string; disabled: boolean; beforeRun: () => Promise<boolean>; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; log?: LogItem[]; problems?: string[] } | null>(null);
  async function run() {
    if (!(await beforeRun())) return;
    setBusy(true);
    setResult(null);
    const r = await automationsApi.test(automationId, email.trim());
    setBusy(false);
    if (r.ok) setResult({ ok: true, text: `Testlauf ${r.body.status === "completed" ? "abgeschlossen" : (RUN_STATUS[r.body.status ?? ""]?.[0] ?? r.body.status)}.`, log: r.body.log });
    else setResult({ ok: false, text: ERR[r.body.error ?? ""] ?? (r.body.error === "not_ready" ? "Noch nicht bereit:" : (r.body.error ?? "Fehler")), problems: r.body.problems });
    onDone();
  }
  return (
    <section className="card">
      <h3>Testlauf</h3>
      <p className="hint">Mit einem vorhandenen Kontakt (z. B. Ihre eigene Adresse). Wartezeiten werden übersprungen; Einwilligung und Sperrliste gelten wie im Echtbetrieb.</p>
      <div className="row">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-Mail eines Kontakts" />
        <button type="button" onClick={() => void run()} disabled={disabled || busy || !email.trim()}>
          {busy ? "läuft …" : "Testen"}
        </button>
      </div>
      {result && (
        <div className={`msg ${result.ok ? "ok" : "error"}`} style={{ marginTop: 8 }}>
          {result.text}
          {result.problems && (
            <ul>
              {result.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {result.log && <LogList items={result.log} />}
        </div>
      )}
    </section>
  );
}

/** ISO-Zeitpunkte im Protokoll lesbar machen. */
const niceNote = (n: string | null | undefined) => (n ?? "").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, (iso) => fmt(iso));

function LogList({ items }: { items: LogItem[] }) {
  const steps = items.filter((l) => l.type === "automation.step" || l.type === "automation.cancelled" || l.type === "automation.failed");
  return (
    <ol className="small run-log">
      {steps.map((l, i) => (
        <li key={i}>
          <span className="muted">{fmt(l.occurred_at)}</span>{" "}
          {l.type === "automation.step" ? (
            <>
              {STEP_LABEL[l.data.stepType as AutomationStepType] ?? l.data.stepType}: {niceNote(l.data.note)}
              {l.data.result === "retry" && " (wird wiederholt)"}
            </>
          ) : (
            <strong>{l.type === "automation.cancelled" ? "Gestoppt" : "Fehler"}: {l.data.note}</strong>
          )}
        </li>
      ))}
    </ol>
  );
}

function Runs({ automationId, steps }: { automationId: string; steps: AutomationStep[] }) {
  const [filter, setFilter] = useState("");
  const [items, setItems] = useState<RunItem[] | null>(null);
  const [open, setOpen] = useState<{ run: RunItem; log: LogItem[] } | null>(null);
  const load = useCallback(() => {
    automationsApi
      .runs(automationId, filter || undefined)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [automationId, filter]);
  useEffect(load, [load]);
  const stepName = (id: string | null) => {
    const i = steps.findIndex((s) => s.id === id);
    return i < 0 ? "–" : `${i + 1}. ${STEP_LABEL[steps[i]!.type]}`;
  };
  return (
    <section className="card" style={{ marginTop: 16 }}>
      <div className="row" style={{ alignItems: "center" }}>
        <h2 style={{ flex: 1, margin: 0 }}>Kontakte in dieser Automation</h2>
        <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ maxWidth: 200 }}>
          <option value="">alle</option>
          {Object.entries(RUN_STATUS).map(([k, [l]]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <button type="button" className="secondary small-button" onClick={load}>
          Aktualisieren
        </button>
      </div>
      {!items ? (
        <p>Lade …</p>
      ) : items.length === 0 ? (
        <p className="hint">Noch niemand.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Kontakt</th>
                <th>Status</th>
                <th>Nächster Schritt</th>
                <th>Fällig</th>
                <th>Gestartet</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td>
                    {[r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || "(gelöscht)"}
                    {r.is_test ? <span className="badge neutral" style={{ marginLeft: 6 }}>Test</span> : null}
                    <div className="small muted">{r.email}</div>
                  </td>
                  <td>
                    <span className={`badge ${RUN_STATUS[r.status]?.[1] ?? "neutral"}`}>{RUN_STATUS[r.status]?.[0] ?? r.status}</span>
                    {r.error && <div className="small muted">{r.error}</div>}
                  </td>
                  <td className="small">{r.status === "waiting" || r.status === "running" ? stepName(r.current_step) : "–"}</td>
                  <td className="small nowrap">{r.status === "waiting" ? fmt(r.next_run_at) : "–"}</td>
                  <td className="small nowrap">{fmt(r.started_at)}</td>
                  <td className="nowrap">
                    <button
                      type="button"
                      className="secondary small-button"
                      onClick={async () => setOpen({ run: r, log: (await automationsApi.log(automationId, r.id)).items })}
                    >
                      Verlauf
                    </button>{" "}
                    {(r.status === "waiting" || r.status === "running") && (
                      <button
                        type="button"
                        className="secondary small-button danger"
                        onClick={async () => {
                          if (!window.confirm("Durchlauf für diesen Kontakt beenden?")) return;
                          await automationsApi.cancelRun(automationId, r.id);
                          load();
                        }}
                      >
                        Beenden
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <div className="modal" onClick={() => setOpen(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ alignItems: "center" }}>
              <h3 style={{ flex: 1 }}>Verlauf: {[open.run.first_name, open.run.last_name].filter(Boolean).join(" ") || open.run.email}</h3>
              <button type="button" className="secondary small-button" onClick={() => setOpen(null)}>
                Schließen
              </button>
            </div>
            {open.log.length ? <LogList items={open.log} /> : <p className="hint">Noch keine Schritte ausgeführt.</p>}
          </div>
        </div>
      )}
    </section>
  );
}

const CRM_STEP_HINT = "Wird nur übertragen, wenn unter Einstellungen → Photovate der Bereich eingeschaltet ist; Testläufe schreiben nie nach Photovate.";

let employeesPromise: Promise<{ id: string; name: string }[]> | null = null;

/** Photovate-Mitarbeiter (einmal je Seitenaufruf live geladen). */
function EmployeeSelect({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (v: string) => void }) {
  const [list, setList] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    employeesPromise ??= crmWriteApi.employees().then((r) => r.employees).catch(() => ((employeesPromise = null), []));
    void employeesPromise.then(setList);
  }, []);
  return (
    <label className="check-inline">
      für
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">– niemand –</option>
        {value && list && !list.some((m) => m.id === value) && <option value={value}>(nicht mehr vorhanden)</option>}
        {(list ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Jahrestag der Anlage: jedes Jahr oder nur bestimmte (1, 5, 10 …). */
function YearsPicker({ value, disabled, onChange }: { value: number[]; disabled: boolean; onChange: (v: number[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => setText(value.join(", ")), [value.join(",")]);
  const parse = (t: string) => [...new Set(t.split(/[^0-9]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 60))].sort((a, b) => a - b).slice(0, 20);
  return (
    <div className="flow-sources" style={{ flexDirection: "column", alignItems: "stretch" }}>
      <label className="check-inline">
        <input type="radio" disabled={disabled} checked={!value.length} onChange={() => onChange([])} /> jedes Jahr (ab dem 1. Jahrestag)
      </label>
      <label className="check-inline">
        <input type="radio" disabled={disabled} checked={!!value.length} onChange={() => onChange(parse(text).length ? parse(text) : [1, 5, 10, 15, 20])} /> nur an diesen Jahrestagen:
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
