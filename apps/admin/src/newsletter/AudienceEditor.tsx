import { useEffect, useState } from "react";
import { SEGMENT_FIELDS, SEGMENT_LIMITS, type SegmentDefinition, type SegmentField, type SegmentRule } from "@pv/shared";
import { FIELD_ORDER, RuleRow } from "../SegmentsPage";
import { newsletterApi, segmentsApi, type SegmentOptions } from "./api";

let optionsCache: Promise<SegmentOptions> | null = null;
export const loadSegmentOptions = () => (optionsCache ??= segmentsApi.options().catch((e: unknown) => ((optionsCache = null), Promise.reject(e))));

const nf = new Intl.NumberFormat("de-DE");

/** Kurzfassung einer Bedingung für das Kennzeichen auf der Arbeitsfläche. */
export function audienceSummary(def: SegmentDefinition, options: SegmentOptions | null): string {
  const parts = def.rules.map((r) => {
    const meta = SEGMENT_FIELDS[r.field];
    if (meta.kind === "boolean") return `${meta.label}: ${r.op === "yes" ? "ja" : "nein"}`;
    const list = (options as Record<string, { id: string; name: string }[]> | null)?.[r.field] ?? [];
    const names = r.values.map((v) => list.find((o) => o.id === v)?.name ?? v);
    const shown = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
    return `${meta.label} ${r.op === "none" ? "nicht " : ""}${shown}`;
  });
  return parts.join(def.match === "any" ? " oder " : " und ");
}

/**
 * Einstellung „Nur für bestimmte Empfänger zeigen“ eines Bausteins: Regeln wie bei Zielgruppen,
 * dazu laufende Zählung „sehen N von M Empfängern“.
 */
export function AudienceEditor({
  campaignId,
  blockId,
  value,
  onChange,
  disabled,
  automationMail,
}: {
  campaignId: string;
  blockId: string;
  value: SegmentDefinition | null | undefined;
  onChange: (v: SegmentDefinition | null) => void;
  disabled: boolean;
  automationMail: boolean;
}) {
  const [options, setOptions] = useState<SegmentOptions | null>(null);
  const [count, setCount] = useState<{ n: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = !!value;
  const def = value ?? { version: 1 as const, match: "all" as const, rules: [] };

  useEffect(() => {
    if (!on) return;
    loadSegmentOptions().then(setOptions, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [on]);

  // Zählung (verzögert, nur vollständige Regeln)
  const complete = def.rules.filter((r) => SEGMENT_FIELDS[r.field].kind === "boolean" || r.values.length);
  const key = JSON.stringify({ m: def.match, r: complete });
  useEffect(() => {
    if (!on || !complete.length) {
      setCount(null);
      return;
    }
    let stale = false;
    const t = window.setTimeout(() => {
      newsletterApi
        .audienceCheck(campaignId, { [blockId]: { ...def, rules: complete } })
        .then((r) => !stale && setCount({ n: r.counts[blockId] ?? 0, total: r.total }))
        .catch(() => !stale && setCount(null));
    }, 400);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` fasst def zusammen
  }, [on, key, campaignId, blockId]);

  const setRules = (rules: SegmentRule[]) => onChange({ ...def, rules });
  const addRule = (field: SegmentField) => setRules([...def.rules, { field, op: SEGMENT_FIELDS[field].kind === "boolean" ? "yes" : "any", values: [] }]);

  return (
    <div className={`aud ${on ? "on" : ""}`}>
      <label className="check-inline">
        <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked ? def : null)} />
        <strong>Nur für bestimmte Empfänger zeigen</strong>
      </label>
      {!on && <p className="hint">z. B. ein Speicher-Angebot nur für Kontakte mit PV-Anlage ohne Speicher. Alle anderen sehen diesen Baustein nicht.</p>}
      {on && (
        <>
          {def.rules.length > 1 && (
            <div className="row" style={{ alignItems: "center", gap: 6, margin: "8px 0", flexWrap: "wrap" }}>
              <span className="small">Zeigen, wenn</span>
              <div className="seg seg-small">
                <button type="button" disabled={disabled} className={def.match === "all" ? "on" : ""} onClick={() => onChange({ ...def, match: "all" })}>
                  alle
                </button>
                <button type="button" disabled={disabled} className={def.match === "any" ? "on" : ""} onClick={() => onChange({ ...def, match: "any" })}>
                  eine
                </button>
              </div>
              <span className="small">Bedingungen passen:</span>
            </div>
          )}
          {def.rules.map((r, i) => (
            <RuleRow
              key={`${i}-${r.field}`}
              rule={r}
              options={options}
              disabled={disabled}
              onChange={(nr) => setRules(def.rules.map((x, j) => (j === i ? nr : x)))}
              onRemove={() => setRules(def.rules.filter((_, j) => j !== i))}
              joiner={i > 0 ? (def.match === "any" ? "oder" : "und") : null}
            />
          ))}
          {def.rules.length < SEGMENT_LIMITS.rules && !disabled && (
            <select
              className="aud-add"
              value=""
              onChange={(e) => e.target.value && addRule(e.target.value as SegmentField)}
              aria-label="Bedingung hinzufügen"
            >
              <option value="">+ Bedingung hinzufügen …</option>
              {FIELD_ORDER.filter((f) => f !== "tag" || (options?.tag.length ?? 0) > 0).map((f) => (
                <option key={f} value={f}>
                  {SEGMENT_FIELDS[f].label}
                </option>
              ))}
            </select>
          )}
          {error && <p className="msg error">{error}</p>}
          {def.rules.length === 0 ? (
            <p className="hint">Noch keine Bedingung – bis dahin sehen alle Empfänger diesen Baustein.</p>
          ) : count ? (
            <p className="aud-count">
              👥 sehen <strong>{nf.format(count.n)}</strong> von {nf.format(count.total)} {automationMail ? "Kontakten mit E-Mail" : "Empfängern"}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
