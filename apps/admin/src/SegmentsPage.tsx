import { EMPTY_SEGMENT, SEGMENT_FIELDS, SEGMENT_LIMITS, splitValues, type SegmentDefinition, type SegmentField, type SegmentRule } from "@pv/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "./api";
import { segmentsApi, type SegmentListItem, type SegmentOptions, type SegmentPreview } from "./newsletter/api";

const ERRORS: Record<string, string> = {
  segment_too_complex: "Zu viele Bedingungen bzw. Werte – bitte vereinfachen.",
  name_missing: "Bitte einen Namen eingeben.",
  segment_in_use: "Diese Zielgruppe wurde schon für einen versendeten Newsletter verwendet und kann nicht gelöscht werden.",
};
const errorText = (e: unknown) => (e instanceof ApiError ? ERRORS[e.message] ?? e.message : String(e));
const nf = new Intl.NumberFormat("de-DE");

export const FIELD_ORDER: SegmentField[] = ["distance", "drive_time", "district", "grid_operator", "has_plant", "plant_storage", "eeg_end", "market_storage_rate", "market_eeg", "lifecycle_stage", "active_within", "crm_tag", "contact_type", "deal_status", "project_type", "has_deal", "postal_code", "city", "lead_source", "source", "in_crm", "tag", "score_level", "first_channel", "email_type", "phone_type"];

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
                    <td className="small">{i.definition.rules.length ? i.definition.rules.map((r) => SEGMENT_FIELDS[r.field].label).join(i.definition.match === "any" ? " oder " : " und ") : "alle Abonnenten"}</td>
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

function SegmentEditor({ id }: { id: string | null }) {
  const [name, setName] = useState("");
  const [def, setDef] = useState<SegmentDefinition>(EMPTY_SEGMENT);
  const [options, setOptions] = useState<SegmentOptions | null>(null);
  const [preview, setPreview] = useState<SegmentPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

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

  // Live-Zählung (verzögert, damit nicht jeder Tastendruck eine Abfrage auslöst).
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(() => {
      segmentsApi
        .preview(def)
        .then((p) => {
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e: unknown) => setPreviewError(errorText(e)));
    }, 400);
    return () => clearTimeout(t);
  }, [def, loading]);

  const change = (d: SegmentDefinition) => {
    setDef(d);
    setDirty(true);
  };
  const setRule = (i: number, r: SegmentRule) => change({ ...def, rules: def.rules.map((x, j) => (j === i ? r : x)) });
  const addRule = (field: SegmentField) =>
    change({ ...def, rules: [...def.rules, { field, op: SEGMENT_FIELDS[field].kind === "boolean" ? "yes" : "any", values: [] }] });

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const clean = { ...def, rules: def.rules.filter((r) => SEGMENT_FIELDS[r.field].kind === "boolean" || r.values.length) };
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
            <input value={name} onChange={(e) => (setName(e.target.value), setDirty(true))} maxLength={SEGMENT_LIMITS.nameLength} placeholder="z. B. Kunden Großraum Nürnberg" />
          </label>

          <div className="row" style={{ alignItems: "center", gap: 8, margin: "12px 0" }}>
            <span>Kontakte, die</span>
            <div className="seg">
              <button type="button" className={def.match === "all" ? "on" : ""} onClick={() => change({ ...def, match: "all" })}>alle</button>
              <button type="button" className={def.match === "any" ? "on" : ""} onClick={() => change({ ...def, match: "any" })}>mindestens eine</button>
            </div>
            <span>Bedingungen erfüllen:</span>
          </div>

          {def.rules.length === 0 && <p className="hint">Keine Bedingung = alle Abonnenten. Füge unten eine Bedingung hinzu.</p>}
          {def.rules.map((r, i) => (
            <RuleRow
              key={i}
              rule={r}
              options={options}
              onChange={(nr) => setRule(i, nr)}
              onRemove={() => change({ ...def, rules: def.rules.filter((_, j) => j !== i) })}
              joiner={i > 0 ? (def.match === "any" ? "oder" : "und") : null}
            />
          ))}

          {def.rules.length < SEGMENT_LIMITS.rules && (
            <div className="row wrap" style={{ marginTop: 12, alignItems: "center" }}>
              <span className="small muted">+ Bedingung:</span>
              {FIELD_ORDER.filter((f) => f !== "tag" || (options?.tag.length ?? 0) > 0).map((f) => (
                <button key={f} type="button" className="secondary small-button" onClick={() => addRule(f)}>
                  {SEGMENT_FIELDS[f].label}
                </button>
              ))}
            </div>
          )}
          <p className="hint" style={{ marginTop: 14 }}>
            Immer automatisch: nur Kontakte mit bestätigter Einwilligung („angemeldet“), mit E-Mail-Adresse und nicht auf der Sperrliste. Die Zielgruppe wird beim Versand neu
            ermittelt – wer sich bis dahin an- oder abmeldet, wird berücksichtigt.
          </p>
        </section>

        <aside className="card seg-preview">
          <h2>Empfänger</h2>
          {previewError ? (
            <p className="msg error">{previewError}</p>
          ) : !preview ? (
            <p>Zähle …</p>
          ) : (
            <>
              <div className="seg-count">{nf.format(preview.count)}</div>
              <p className="hint" style={{ marginTop: 0 }}>von {nf.format(preview.allSubscribers)} Abonnenten</p>
              {preview.sample.length > 0 && (
                <>
                  <h3>Beispiele</h3>
                  <ul className="plain small">
                    {preview.sample.map((s) => (
                      <li key={s.id}>
                        <strong>{[s.first_name, s.last_name].filter(Boolean).join(" ") || s.company || s.email}</strong>
                        <br />
                        <span className="muted">
                          {s.email}
                          {s.postal_code || s.city ? ` · ${[s.postal_code, s.city].filter(Boolean).join(" ")}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </>
  );
}

export interface RuleLike {
  field: string;
  op: SegmentRule["op"];
  values: string[];
}

/** Eine Bedingungszeile (Zielgruppen und Automationen). */
export function RuleRow<R extends RuleLike>({
  rule: r,
  options,
  onChange,
  onRemove,
  joiner,
  fieldMeta,
  optionList,
  disabled,
}: {
  rule: R;
  options: SegmentOptions | null;
  onChange: (r: R) => void;
  onRemove: () => void;
  joiner: string | null;
  fieldMeta?: { label: string; kind: "options" | "text" | "boolean"; hint?: string };
  optionList?: { id: string; name: string }[];
  disabled?: boolean;
}) {
  const meta = fieldMeta ?? SEGMENT_FIELDS[r.field as SegmentField];
  const opts = meta.kind === "options" ? (optionList ?? options?.[r.field as keyof SegmentOptions] ?? []) : [];
  const [text, setText] = useState(r.values.join(", "));
  const toggle = (v: string) => onChange({ ...r, values: r.values.includes(v) ? r.values.filter((x) => x !== v) : [...r.values, v] });

  return (
    <fieldset className="seg-rule" disabled={disabled}>
      {joiner && <div className="seg-joiner">{joiner}</div>}
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ flex: "0 0 auto" }}>{meta.label}</strong>
        {meta.kind === "boolean" ? (
          <div className="seg">
            <button type="button" className={r.op === "yes" ? "on" : ""} onClick={() => onChange({ ...r, op: "yes" })}>ja</button>
            <button type="button" className={r.op === "no" ? "on" : ""} onClick={() => onChange({ ...r, op: "no" })}>nein</button>
          </div>
        ) : (
          <div className="seg">
            <button type="button" className={r.op === "any" ? "on" : ""} onClick={() => onChange({ ...r, op: "any" })}>
              {r.field === "postal_code" ? "beginnt mit" : "ist eins von"}
            </button>
            <button type="button" className={r.op === "none" ? "on" : ""} onClick={() => onChange({ ...r, op: "none" })}>
              {r.field === "postal_code" ? "beginnt nicht mit" : "ist keins von"}
            </button>
          </div>
        )}
        <span className="spacer" />
        <button type="button" className="secondary small-button danger" onClick={onRemove} title="Bedingung entfernen">✕</button>
      </div>
      {meta.kind === "options" &&
        (opts.length === 0 ? (
          <p className="hint">{options ? "Noch keine Werte vorhanden." : "Lade …"}</p>
        ) : (
          <div className="chips">
            {opts.map((o) => (
              <button key={o.id} type="button" className={`chip ${r.values.includes(o.id) ? "on" : ""}`} onClick={() => toggle(o.id)}>
                {o.name}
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
          placeholder={meta.hint}
          style={{ marginTop: 8, width: "100%" }}
        />
      )}
      {meta.hint && meta.kind !== "text" && <div className="hint">{meta.hint}</div>}
    </fieldset>
  );
}
