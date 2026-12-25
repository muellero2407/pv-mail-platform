import {
  allRules,
  customFieldId,
  customFieldMeta,
  defaultOp,
  isCustomFieldRef,
  EMPTY_SEGMENT,
  hasConditions,
  OPS_BY_KIND,
  opLabel,
  ruleComplete,
  SEGMENT_CATEGORIES,
  SEGMENT_FIELDS,
  SEGMENT_LIMITS,
  splitValues,
  type SegmentCategory,
  type SegmentDefinition,
  type SegmentField,
  type SegmentFieldMeta,
  type SegmentGroup,
  type SegmentRule,
  type CustomFieldRef,
} from "@pv/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "./api";
import { segmentsApi, type SegmentAnalysis, type SegmentListItem, type SegmentOptions } from "./newsletter/api";

const ERRORS: Record<string, string> = {
  segment_too_complex: "Zu viele Bedingungen bzw. Werte – bitte vereinfachen.",
  segment_cycle: "Diese Zielgruppe verweist (auch über Umwege) auf sich selbst – bitte die Bedingung „Ist in Zielgruppe“ ändern.",
  segment_referenced: "Diese Zielgruppe wird in einer anderen Zielgruppe („Ist in Zielgruppe“) oder als Auslöser einer Automation verwendet und kann nicht gelöscht werden.",
  name_missing: "Bitte einen Namen eingeben.",
  segment_in_use: "Diese Zielgruppe wurde schon für einen versendeten Newsletter verwendet und kann nicht gelöscht werden.",
};
const errorText = (e: unknown) => (e instanceof ApiError ? ERRORS[e.message] ?? e.message : String(e));
const nf = new Intl.NumberFormat("de-DE");

/** Felder, die zur Auswahl angeboten werden (ohne alte Varianten), in sinnvoller Reihenfolge. */
export const FIELD_ORDER: SegmentField[] = [
  "postal_code",
  "city",
  "contact_type",
  "lifecycle_stage",
  "source",
  "lead_source",
  "first_channel",
  "email_type",
  "energy_type",
  "nps_category",
  "phone_type",
  "distance_km",
  "drive_min",
  "district",
  "grid_operator",
  "market_storage_rate",
  "market_eeg",
  "has_plant",
  "plant_kwp",
  "plant_storage",
  "plant_storage_kwh",
  "plant_year",
  "eeg_end",
  "eeg_end_year",
  "in_crm",
  "has_deal",
  "deal_status",
  "project_type",
  "crm_tag",
  "tag",
  "active_within",
  "score_level",
  "score",
  "in_segment",
];
/** Anzeige-Angaben eines Feldes – feste Felder aus SEGMENT_FIELDS, eigene Felder (cf:<ID>) aus den Optionen. */
export function fieldMetaOf(field: string, options: SegmentOptions | null | undefined, fallback?: (f: string) => SegmentFieldMeta | undefined): SegmentFieldMeta {
  if (isCustomFieldRef(field)) {
    const all = options?.customFields ?? [];
    const f = all.find((x) => x.id === customFieldId(field));
    if (!f) return { label: options ? "Gelöschtes eigenes Feld" : "Eigenes Feld …", kind: "options", cat: "custom", src: "eigenes Feld" };
    const src = f.calc?.source ?? "";
    const srcLabel = isCustomFieldRef(src) ? all.find((x) => x.id === customFieldId(src))?.label : SEGMENT_FIELDS[src as SegmentField]?.label;
    return customFieldMeta(f, srcLabel);
  }
  return fallback?.(field) ?? SEGMENT_FIELDS[field as SegmentField] ?? { label: field, kind: "options" };
}

/** Eigene Felder als Feld-Kennungen für die Feldauswahl. */
export const customFieldList = (options: SegmentOptions | null | undefined): CustomFieldRef[] => (options?.customFields ?? []).map((f) => `cf:${f.id}` as CustomFieldRef);

/** Für Bedingungen an Newsletter-Bausteinen (ohne „Ist in Zielgruppe“). */
export const AUDIENCE_FIELD_ORDER = FIELD_ORDER.filter((f) => !SEGMENT_FIELDS[f].segmentsOnly);

export function SegmentsPage({ id }: { id: string | null }) {
  return id ? <SegmentEditor id={id === "neu" ? null : id} /> : <SegmentList />;
}

function SegmentList() {
  const [data, setData] = useState<{ items: SegmentListItem[]; allSubscribers: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    segmentsApi
      .list()
      .then(setData)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  async function remove(item: SegmentListItem) {
    if (!window.confirm(`Zielgruppe „${item.name}“ löschen?${item.campaigns ? " Newsletter-Entwürfe, die sie nutzen, gehen dann an alle Abonnenten." : ""}`)) return;
    try {
      await segmentsApi.remove(item.id);
      load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <>
      <h1>Zielgruppen</h1>
      <section className="card">
        <p className="hint" style={{ marginTop: 0 }}>
          Eine Zielgruppe legt fest, wer einen Newsletter bekommt – z. B. „Kunden im PLZ-Bereich 9“ oder „Interessenten ohne Projekt“. Es zählen immer nur Kontakte mit
          bestätigter Newsletter-Einwilligung, die nicht auf der Sperrliste stehen.
        </p>
        <div className="row wrap actionbar">
          <a href="#/zielgruppen/neu" className="button">Neue Zielgruppe</a>
          {data && <span className="muted">Alle Abonnenten: <strong>{nf.format(data.allSubscribers)}</strong></span>}
        </div>
        {error && <p className="msg error">{error}</p>}
        {!data ? (
          <p>Lade …</p>
        ) : data.items.length === 0 ? (
          <p className="hint">Noch keine Zielgruppen angelegt.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Empfänger</th>
                  <th>Bedingungen</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <a href={`#/zielgruppen/${i.id}`}>{i.name}</a>
                    </td>
                    <td className="nowrap">{i.count === null ? "–" : nf.format(i.count)}</td>
                    <td className="small">{describeDefinition(i.definition, null)}</td>
                    <td className="nowrap">
                      <button type="button" className="secondary small-button danger" onClick={() => void remove(i)}>
                        Löschen
                      </button>
                    </td>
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

// ---------- Beschreibung in Worten ----------

type OptionLists = Record<string, { id: string; name: string }[]> | null;

const germanDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join(".") : (v ?? "…"));

export function describeRule(r: { field: string; op: SegmentRule["op"]; values: string[] }, options: OptionLists, meta: SegmentFieldMeta = fieldMetaOf(r.field, options as SegmentOptions | null)): string {
  if (meta.kind === "boolean") return `${meta.label}: ${r.op === "yes" ? "ja" : "nein"}`;
  const op = opLabel(r.field, r.op, meta.kind);
  if (meta.kind === "date") {
    if (r.op === "set" || r.op === "empty") return `${meta.label} ${op}`;
    if (r.op === "within" || r.op === "next" || r.op === "older") return `${meta.label} ${op.replace("…", r.values[0] ?? "…")}`;
    if (r.op === "between") return `${meta.label} zwischen ${germanDate(r.values[0])} und ${germanDate(r.values[1])}`;
    return `${meta.label} ${op} ${germanDate(r.values[0])}`;
  }
  if (meta.kind === "number") {
    if (r.op === "set" || r.op === "empty") return `${meta.label} ${op}`;
    const unit = meta.unit ? ` ${meta.unit}` : "";
    if (r.op === "between") return `${meta.label} zwischen ${r.values[0] ?? "…"} und ${r.values[1] ?? "…"}${unit}`;
    return `${meta.label} ${op} ${r.values[0] ?? "…"}${unit}`;
  }
  const list = options?.[r.field] ?? [];
  const names = r.values.map((v) => list.find((o) => o.id === v)?.name ?? v);
  if (meta.kind === "segment") return `${op} Zielgruppe „${names[0] ?? "…"}“`;
  const shown = names.length > 4 ? `${names.slice(0, 4).join(", ")} +${names.length - 4}` : names.join(", ");
  return `${meta.label} ${op} ${shown || "…"}`;
}

export function describeDefinition(def: SegmentDefinition, options: OptionLists): string {
  if (!hasConditions(def)) return "alle Abonnenten";
  const join = def.match === "any" ? " ODER " : " UND ";
  const parts = [
    ...def.rules.map((r) => describeRule(r, options)),
    ...(def.groups ?? []).map((g) => `(${g.rules.map((r) => describeRule(r, options)).join(g.match === "any" ? " ODER " : " UND ")})`),
  ];
  return parts.join(join);
}

// ---------- Werte-Zählung (je Feld zwischengespeichert) ----------

type ValueInfo = { counts?: Record<string, number>; range?: { min: number | string | null; max: number | string | null; withValue: number } };
const valueCache = new Map<string, Promise<ValueInfo>>();
function useValueInfo(field: string, kind: string, ids: string[], enabled: boolean): ValueInfo | null {
  const [info, setInfo] = useState<ValueInfo | null>(null);
  const key = `${field}|${ids.length}`;
  useEffect(() => {
    if (!enabled || !(kind === "number" || kind === "date" || (kind === "options" && ids.length > 0 && ids.length <= 60))) return;
    let p = valueCache.get(key);
    if (!p) {
      p = segmentsApi.values(field, ids).catch(() => ({}));
      valueCache.set(key, p);
    }
    let live = true;
    void p.then((v) => live && setInfo(v));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return info;
}

// ---------- Editor ----------

type Path = { group: number | null; index: number };

function SegmentEditor({ id }: { id: string | null }) {
  const [name, setName] = useState("");
  const [def, setDef] = useState<SegmentDefinition>(EMPTY_SEGMENT);
  const [options, setOptions] = useState<SegmentOptions | null>(null);
  const [analysis, setAnalysis] = useState<SegmentAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [picker, setPicker] = useState<null | ((f: SegmentRule["field"]) => void)>(null);
  const [openSample, setOpenSample] = useState<string | null>(null);

  useEffect(() => {
    segmentsApi.options().then(setOptions).catch((e: unknown) => setMsg({ kind: "error", text: errorText(e) }));
    if (id)
      segmentsApi
        .get(id)
        .then((s) => {
          setName(s.name);
          setDef(s.definition);
        })
        .catch((e: unknown) => setMsg({ kind: "error", text: errorText(e) }))
        .finally(() => setLoading(false));
  }, [id]);

  // Nur vollständige Regeln zählen; Struktur (Regeln, dann Gruppen) bleibt gleich, damit die Zählung je Zeile passt.
  const done = useCallback((r: SegmentRule) => ruleComplete(r, fieldMetaOf(r.field, options).kind), [options]);
  const complete = useMemo<SegmentDefinition>(
    () => ({
      version: 1,
      match: def.match,
      rules: def.rules.filter(done),
      groups: (def.groups ?? []).map((g) => ({ match: g.match, rules: g.rules.filter(done) })).filter((g) => g.rules.length),
    }),
    [def, done],
  );
  const key = JSON.stringify(complete);

  // Auswertung (verzögert, damit nicht jeder Tastendruck eine Abfrage auslöst).
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(() => {
      segmentsApi
        .analyze(complete, id)
        .then((a) => {
          setAnalysis(a);
          setAnalysisError(null);
        })
        .catch((e: unknown) => setAnalysisError(errorText(e)));
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loading]);

  const change = (d: SegmentDefinition) => {
    setDef(d);
    setDirty(true);
  };
  const groups = def.groups ?? [];
  const setGroups = (gs: SegmentGroup[]) => change({ ...def, groups: gs });
  const setRuleAt = (p: Path, r: SegmentRule | null) => {
    if (p.group === null) change({ ...def, rules: r ? def.rules.map((x, j) => (j === p.index ? r : x)) : def.rules.filter((_, j) => j !== p.index) });
    else
      setGroups(
        groups
          .map((g, gi) => (gi !== p.group ? g : { ...g, rules: r ? g.rules.map((x, j) => (j === p.index ? r : x)) : g.rules.filter((_, j) => j !== p.index) }))
          .filter((g) => g.rules.length > 0),
      );
  };
  const newRule = (field: SegmentRule["field"]): SegmentRule => ({ field, op: defaultOp(field, fieldMetaOf(field, options).kind), values: [] });
  const addRule = (group: number | null) =>
    setPicker(() => (f: SegmentRule["field"]) => {
      if (group === null) change({ ...def, rules: [...def.rules, newRule(f)] });
      else setGroups(groups.map((g, gi) => (gi === group ? { ...g, rules: [...g.rules, newRule(f)] } : g)));
    });
  const addGroup = () =>
    setPicker(() => (f: SegmentRule["field"]) => setGroups([...groups, { match: def.match === "all" ? "any" : "all", rules: [newRule(f)] }]));

  // Zeilen-Index für die Zählung: erst vollständige Regeln, dann Gruppen mit vollständigen Regeln.
  const countFor = (p: Path, r: SegmentRule | null): { alone: number; after: number | null } | null => {
    if (!analysis) return null;
    if (p.group === null) {
      if (!r || !done(r)) return null;
      const idx = def.rules.slice(0, p.index + 1).filter(done).length - 1;
      return analysis.items[idx] ?? null;
    }
    const g = groups[p.group];
    if (!g || !g.rules.some(done)) return null;
    const idx = complete.rules.length + groups.slice(0, p.group + 1).filter((x) => x.rules.some(done)).length - 1;
    return analysis.items[idx] ?? null;
  };

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const clean = complete;
      if (id) await segmentsApi.save(id, name.trim(), clean);
      else {
        const r = await segmentsApi.create(name.trim(), clean);
        window.location.hash = `#/zielgruppen/${r.id}`;
      }
      setDef(clean);
      setDirty(false);
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p>Lade …</p>;

  const optionLists = options as OptionLists;
  const segOptions = (options?.in_segment ?? []).filter((s) => s.id !== id);
  const leaves = allRules(complete);
  const totalRules = def.rules.length + groups.reduce((n, g) => n + g.rules.length, 0);

  const ruleRow = (r: SegmentRule, p: Path, joiner: string | null) => (
    <RuleRow
      key={`${p.group ?? "r"}-${p.index}-${r.field}`}
      rule={r}
      options={options}
      optionList={r.field === "in_segment" ? segOptions : undefined}
      fieldMeta={fieldMetaOf(r.field, options)}
      joiner={joiner}
      withCounts
      count={p.group === null ? countFor(p, r) : null}
      onChange={(nr) => setRuleAt(p, nr)}
      onRemove={() => setRuleAt(p, null)}
      onPickField={() => setPicker(() => (f: SegmentRule["field"]) => setRuleAt(p, newRule(f)))}
    />
  );

  return (
    <>
      <p className="small">
        <a href="#/zielgruppen">← Alle Zielgruppen</a>
      </p>
      <div className="row wrap actionbar">
        <h1 style={{ margin: 0, flex: 1 }}>{id ? name || "Zielgruppe" : "Neue Zielgruppe"}</h1>
        <span className={`badge ${dirty ? "warn" : "ok"}`}>{dirty ? "nicht gespeichert" : "gespeichert"}</span>
        <button type="button" onClick={() => void save()} disabled={saving || !name.trim()}>
          {saving ? "Speichere …" : "Speichern"}
        </button>
      </div>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}

      <div className="seg-grid">
        <section className="card">
          <label className="field">
            Name
            <input value={name} onChange={(e) => (setName(e.target.value), setDirty(true))} maxLength={SEGMENT_LIMITS.nameLength} placeholder="z. B. Speicher-Nachrüstung Rhön-Grabfeld" />
          </label>

          <div className="seg-words">
            <strong>In Worten:</strong> Abonnenten{hasConditions(complete) ? ", " : ""}
            {hasConditions(complete) ? describeDefinition(complete, optionLists) : " – ohne weitere Bedingung"}.
          </div>
          <p className="hint" style={{ margin: "0 0 10px" }}>
            🔒 Immer automatisch: nur Kontakte mit bestätigter Einwilligung („Abonnent“), mit E-Mail-Adresse und nicht auf der Sperrliste. Die Zielgruppe wird beim Versand
            neu ermittelt.
          </p>

          <div className="seg-group top">
            <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              <span>Kontakte, die</span>
              <div className="seg">
                <button type="button" className={def.match === "all" ? "on" : ""} onClick={() => change({ ...def, match: "all" })}>ALLE</button>
                <button type="button" className={def.match === "any" ? "on" : ""} onClick={() => change({ ...def, match: "any" })}>MINDESTENS EINE</button>
              </div>
              <span>dieser Bedingungen erfüllen:</span>
            </div>

            {!hasConditions(def) && <p className="hint">Keine Bedingung = alle Abonnenten. Unten eine Bedingung hinzufügen.</p>}
            {def.rules.map((r, i) => ruleRow(r, { group: null, index: i }, i > 0 ? (def.match === "any" ? "ODER" : "UND") : null))}
            {groups.map((g, gi) => {
              const c = countFor({ group: gi, index: 0 }, null);
              return (
                <div key={gi} className="seg-group sub">
                  {(def.rules.length > 0 || gi > 0) && <div className="seg-joiner">{def.match === "any" ? "ODER" : "UND"}</div>}
                  <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                    <span className="small">Gruppe: Kontakte, die</span>
                    <div className="seg">
                      <button type="button" className={g.match === "all" ? "on" : ""} onClick={() => setGroups(groups.map((x, j) => (j === gi ? { ...x, match: "all" } : x)))}>ALLE</button>
                      <button type="button" className={g.match === "any" ? "on" : ""} onClick={() => setGroups(groups.map((x, j) => (j === gi ? { ...x, match: "any" } : x)))}>MINDESTENS EINE</button>
                    </div>
                    <span className="small">erfüllen</span>
                    <span className="seg-rule-end">
                      {c && <RowCount c={c} />}
                      <button type="button" className="secondary small-button danger" title="Gruppe entfernen" onClick={() => setGroups(groups.filter((_, j) => j !== gi))}>✕</button>
                    </span>
                  </div>
                  {g.rules.map((r, i) => ruleRow(r, { group: gi, index: i }, i > 0 ? (g.match === "any" ? "ODER" : "UND") : null))}
                  {g.rules.length < SEGMENT_LIMITS.groupRules && (
                    <button type="button" className="secondary small-button dashed" onClick={() => addRule(gi)}>+ Bedingung in dieser Gruppe</button>
                  )}
                </div>
              );
            })}

            <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
              {def.rules.length < SEGMENT_LIMITS.rules && (
                <button type="button" className="secondary small-button dashed" onClick={() => addRule(null)}>+ Bedingung</button>
              )}
              {groups.length < SEGMENT_LIMITS.groups && (
                <button type="button" className="secondary small-button dashed" onClick={addGroup} title="Mehrere Bedingungen, die zusammen gelten – z. B. (A und B) oder (C und D)">
                  + Gruppe ({def.match === "all" ? "mit ODER" : "mit UND"})
                </button>
              )}
            </div>
          </div>
          {totalRules > leaves.length && (
            <p className="hint">Unvollständige Bedingungen (ohne Auswahl) werden beim Speichern weggelassen.</p>
          )}
        </section>

        <aside className="card seg-preview">
          <h2>Empfänger</h2>
          {analysisError ? (
            <p className="msg error">{analysisError}</p>
          ) : !analysis ? (
            <p>Zähle …</p>
          ) : (
            <>
              <div className="seg-count">{nf.format(analysis.total)}</div>
              <p className="hint" style={{ marginTop: 0 }}>von {nf.format(analysis.all)} Abonnenten</p>
              <Funnel def={complete} analysis={analysis} options={optionLists} />
              {analysis.sample.length > 0 && (
                <>
                  <h3>Beispiele</h3>
                  <p className="hint" style={{ marginTop: 0 }}>Antippen zeigt, warum der Kontakt dabei ist.</p>
                  <ul className="plain small seg-sample">
                    {analysis.sample.map((s) => (
                      <li key={s.id} onClick={() => setOpenSample(openSample === s.id ? null : s.id)}>
                        <strong>{[s.first_name, s.last_name].filter(Boolean).join(" ") || s.company || s.email}</strong>
                        <br />
                        <span className="muted">
                          {s.email}
                          {s.postal_code || s.city ? ` · ${[s.postal_code, s.city].filter(Boolean).join(" ")}` : ""}
                        </span>
                        {openSample === s.id && (
                          <div className="seg-why">
                            {!s.checks ? (
                              <span className="muted">Zu viele Werte für die Einzelprüfung.</span>
                            ) : leaves.length === 0 ? (
                              <span className="muted">Keine Bedingung – alle Abonnenten.</span>
                            ) : (
                              leaves.map((r, i) => (
                                <div key={i} className={s.checks![i] ? "why-yes" : "why-no"}>
                                  {s.checks![i] ? "✓" : "✗"} {describeRule(r, optionLists)}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </aside>
      </div>
      {picker && (
        <FieldPicker
          fields={[...FIELD_ORDER.filter((f) => (f !== "tag" || (options?.tag.length ?? 0) > 0) && (f !== "in_segment" || segOptions.length > 0)), ...customFieldList(options)]}
          meta={(f) => fieldMetaOf(f, options)}
          onPick={(f) => {
            picker(f);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}

function RowCount({ c }: { c: { alone: number; after: number | null } }) {
  return (
    <span className={`seg-rowcount ${(c.after ?? c.alone) === 0 ? "zero" : ""}`} title={c.after !== null ? `${nf.format(c.alone)} erfüllen diese Zeile allein` : undefined}>
      <strong>{nf.format(c.after ?? c.alone)}</strong>
      <small>{c.after !== null ? "übrig" : "erfüllen"}</small>
    </span>
  );
}

function Funnel({ def, analysis, options }: { def: SegmentDefinition; analysis: SegmentAnalysis; options: OptionLists }) {
  const labels = [...def.rules.map((r) => describeRule(r, options)), ...(def.groups ?? []).map((g) => `(${g.rules.map((r) => describeRule(r, options)).join(g.match === "any" ? " ODER " : " UND ")})`)];
  if (!labels.length) return null;
  const pct = (n: number) => (analysis.all ? Math.max(1, Math.round((n / analysis.all) * 100)) : 0);
  const rows = def.match === "all" ? [{ label: "Alle Abonnenten", n: analysis.all }, ...labels.map((l, i) => ({ label: l, n: analysis.items[i]?.after ?? 0 }))] : labels.map((l, i) => ({ label: l, n: analysis.items[i]?.alone ?? 0 }));
  return (
    <div className="seg-funnel">
      {def.match === "any" && <div className="hint" style={{ marginTop: 0 }}>MINDESTENS EINE: so viele bringt jede Zeile mit</div>}
      {rows.map((r, i) => (
        <div key={i} className="seg-frow">
          <div>
            {r.label}
            <div className="seg-bar">
              <i style={{ width: `${r.n ? pct(r.n) : 0}%` }} />
            </div>
          </div>
          <strong>{nf.format(r.n)}</strong>
        </div>
      ))}
    </div>
  );
}

// ---------- Feldauswahl ----------

export function FieldPicker({
  fields,
  meta = (f) => SEGMENT_FIELDS[f as SegmentField],
  onPick,
  onClose,
}: {
  fields: string[];
  meta?: (f: string) => SegmentFieldMeta;
  onPick: (f: SegmentRule["field"]) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const cats = SEGMENT_CATEGORIES.filter((c) => c.id === "custom" || fields.some((f) => (meta(f).cat ?? "contact") === c.id));
  const [cat, setCat] = useState<SegmentCategory>(cats[0]?.id ?? "contact");
  const needle = q.trim().toLowerCase();
  const shown = fields.filter((f) => {
    const m = meta(f);
    return needle ? `${m.label} ${m.hint ?? ""} ${m.src ?? ""}`.toLowerCase().includes(needle) : (m.cat ?? "contact") === cat;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const kindName: Record<string, string> = { options: "Auswahl", text: "Text", boolean: "Ja/Nein", number: "Zahl", date: "Datum", segment: "Zielgruppe" };
  return (
    <div className="modal-backdrop seg-picker-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="seg-picker" role="dialog" aria-label="Feld auswählen">
        <div className="seg-picker-top">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Feld suchen … z. B. Speicher, PLZ, Netzbetreiber, Klick" />
          <button type="button" className="secondary small-button" onClick={onClose}>✕</button>
        </div>
        <div className="seg-picker-body">
          <div className="seg-picker-cats">
            {cats.map((c) => (
              <button key={c.id} type="button" className={!needle && c.id === cat ? "on" : ""} onClick={() => (setCat(c.id), setQ(""))}>
                {c.label}
              </button>
            ))}
          </div>
          <div className="seg-picker-list">
            {shown.map((f) => {
              const m = meta(f);
              return (
                <button key={f} type="button" className="seg-picker-item" onClick={() => onPick(f as SegmentRule["field"])}>
                  {m.src && <span className="src">{m.src}</span>}
                  <strong>{m.label}</strong> <span className="kind">{kindName[m.kind]}</span>
                  {m.hint && <p>{m.hint}</p>}
                </button>
              );
            })}
            {shown.length === 0 && (
              <p className="hint">
                {!needle && cat === "custom" ? "Noch keine eigenen Felder – anlegen unter Einstellungen → Eigene Felder." : "Kein Feld gefunden."}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- Bedingungszeile ----------

export interface RuleLike {
  field: string;
  op: SegmentRule["op"];
  values: string[];
}

/** Eine Bedingungszeile (Zielgruppen, Automationen, Bausteine): Feld · Vergleich · Werte · Anzahl. */
export function RuleRow<R extends RuleLike>({
  rule: r,
  options,
  onChange,
  onRemove,
  joiner,
  fieldMeta,
  optionList,
  disabled,
  count,
  withCounts,
  onPickField,
}: {
  rule: R;
  options: SegmentOptions | null;
  onChange: (r: R) => void;
  onRemove: () => void;
  joiner: string | null;
  fieldMeta?: SegmentFieldMeta;
  optionList?: { id: string; name: string }[];
  disabled?: boolean;
  /** Zählung dieser Zeile (nur im Zielgruppen-Editor). */
  count?: { alone: number; after: number | null } | null;
  /** Anzahl Abonnenten je Wert bzw. Wertebereich anzeigen. */
  withCounts?: boolean;
  /** Feld wechseln (öffnet die Feldauswahl). */
  onPickField?: () => void;
}) {
  const meta = fieldMeta ?? fieldMetaOf(r.field, options);
  const opts = meta.kind === "options" || meta.kind === "segment" ? (optionList ?? (options as OptionLists)?.[r.field] ?? []) : [];
  const [text, setText] = useState(r.values.join(", "));
  const info = useValueInfo(r.field, meta.kind, meta.kind === "options" ? opts.map((o) => o.id) : [], !!withCounts && !disabled);
  const isDays = r.op === "within" || r.op === "next" || r.op === "older";
  const toggle = (v: string) => onChange({ ...r, values: r.values.includes(v) ? r.values.filter((x) => x !== v) : [...r.values, v] });
  const ops = OPS_BY_KIND[meta.kind];
  const label = (op: SegmentRule["op"]) => opLabel(r.field, op, meta.kind);
  const numberInput = (i: number, ph: string) => (
    <input
      type="text"
      inputMode="decimal"
      className="seg-num"
      value={r.values[i] ?? ""}
      placeholder={ph}
      onChange={(e) => {
        const next = [...r.values];
        next[i] = e.target.value.trim();
        onChange({ ...r, values: next.slice(0, r.op === "between" ? 2 : 1).map((x) => x ?? "") });
      }}
    />
  );

  return (
    <fieldset className="seg-rule" disabled={disabled}>
      {joiner && <div className="seg-joiner">{joiner}</div>}
      <div className="seg-rule-head">
        {onPickField ? (
          <button type="button" className="seg-fieldbtn" onClick={onPickField} title="Anderes Feld wählen">
            {meta.label}
            {meta.src && <small>{meta.src}</small>}
          </button>
        ) : (
          <strong>{meta.label}</strong>
        )}
        {meta.kind === "boolean" ? (
          <div className="seg">
            <button type="button" className={r.op === "yes" ? "on" : ""} onClick={() => onChange({ ...r, op: "yes" })}>ja</button>
            <button type="button" className={r.op === "no" ? "on" : ""} onClick={() => onChange({ ...r, op: "no" })}>nein</button>
          </div>
        ) : (
          <select
            value={r.op}
            onChange={(e) => {
              const op = e.target.value as SegmentRule["op"];
              const days = (o: SegmentRule["op"]) => o === "within" || o === "next" || o === "older";
              let values = r.values;
              if (meta.kind === "number") values = op === "set" || op === "empty" ? [] : r.values.slice(0, op === "between" ? 2 : 1);
              // Datum: Wechsel zwischen „Tage“ und „Datum“ leert die Eingabe.
              if (meta.kind === "date") values = op === "set" || op === "empty" || days(op) !== days(r.op) ? [] : r.values.slice(0, op === "between" ? 2 : 1);
              onChange({ ...r, op, values });
            }}
            aria-label="Vergleich"
          >
            {ops.map((o) => (
              <option key={o.op} value={o.op}>
                {label(o.op)}
              </option>
            ))}
          </select>
        )}
        <span className="seg-rule-end">
          {count && <RowCount c={count} />}
          <button type="button" className="secondary small-button danger" onClick={onRemove} title="Bedingung entfernen">✕</button>
        </span>
      </div>
      {meta.kind === "number" && r.op !== "set" && r.op !== "empty" && (
        <div className="row" style={{ alignItems: "center", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          {r.op === "between" ? (
            <>
              {numberInput(0, "von")} und {numberInput(1, "bis")}
            </>
          ) : (
            numberInput(0, "Wert")
          )}
          {meta.unit && <span className="muted">{meta.unit}</span>}
          {info?.range && info.range.min !== null && (
            <span className="hint" style={{ margin: 0 }}>
              Im Bestand: {nf.format(Number(info.range.min))} – {nf.format(Number(info.range.max ?? info.range.min))} {meta.unit ?? ""} ({nf.format(info.range.withValue)} mit Wert)
            </span>
          )}
        </div>
      )}
      {meta.kind === "date" && r.op !== "set" && r.op !== "empty" && (
        <div className="row" style={{ alignItems: "center", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          {isDays ? (
            <>
              <input
                type="text"
                inputMode="numeric"
                className="seg-num"
                value={r.values[0] ?? ""}
                placeholder="z. B. 365"
                onChange={(e) => onChange({ ...r, values: [e.target.value.replace(/\D/g, "").slice(0, 5)] })}
              />
              <span className="muted">Tage</span>
            </>
          ) : (
            [0, ...(r.op === "between" ? [1] : [])].map((i) => (
              <span key={i} className="row" style={{ alignItems: "center", gap: 6 }}>
                {i === 1 && "und"}
                <input
                  type="date"
                  value={r.values[i] ?? ""}
                  onChange={(e) => {
                    const next = [...r.values];
                    next[i] = e.target.value;
                    onChange({ ...r, values: next.slice(0, r.op === "between" ? 2 : 1).map((x) => x ?? "") });
                  }}
                />
              </span>
            ))
          )}
          {info?.range && info.range.min !== null && (
            <span className="hint" style={{ margin: 0 }}>
              Im Bestand: {germanDate(String(info.range.min))} – {germanDate(String(info.range.max ?? info.range.min))} ({nf.format(info.range.withValue)} mit Wert)
            </span>
          )}
        </div>
      )}
      {meta.kind === "segment" &&
        (opts.length === 0 ? (
          <p className="hint">{options ? "Noch keine andere Zielgruppe gespeichert." : "Lade …"}</p>
        ) : (
          <select value={r.values[0] ?? ""} onChange={(e) => onChange({ ...r, values: e.target.value ? [e.target.value] : [] })} style={{ marginTop: 8 }}>
            <option value="">Zielgruppe wählen …</option>
            {opts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        ))}
      {meta.kind === "options" &&
        (opts.length === 0 ? (
          <p className="hint">{options ? "Noch keine Werte vorhanden." : "Lade …"}</p>
        ) : (
          <div className="chips">
            {opts.map((o) => (
              <button key={o.id} type="button" className={`chip ${r.values.includes(o.id) ? "on" : ""}`} onClick={() => toggle(o.id)}>
                {o.name}
                {info?.counts?.[o.id] !== undefined && <em className="chip-n">{nf.format(info.counts[o.id]!)}</em>}
              </button>
            ))}
          </div>
        ))}
      {meta.kind === "text" && (
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange({ ...r, values: splitValues(e.target.value) });
          }}
          placeholder={meta.hint ?? "mehrere mit Komma trennen"}
          style={{ marginTop: 8, width: "100%" }}
        />
      )}
      {meta.hint && meta.kind !== "text" && <div className="hint">{meta.hint}</div>}
    </fieldset>
  );
}
