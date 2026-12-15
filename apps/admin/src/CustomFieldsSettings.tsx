import {
  CUSTOM_FIELD_TYPES,
  describeBands,
  parseCsv,
  suggestFieldKey,
  type CalcBand,
  type CustomField,
  type CustomFieldType,
} from "@pv/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, request } from "./api";
import { loadCustomPlaceholders } from "./newsletter/customPlaceholders";

export interface CustomFieldItem extends CustomField {
  count: number | null;
}
interface Overview {
  fields: CustomFieldItem[];
  sources: { id: string; label: string; unit: string }[];
}
interface ImportResult {
  rows: number;
  matched: number;
  changed: number;
  errors: { row: number; error: string; fieldId?: string }[];
}

export const customFieldsApi = {
  list: () => request<Overview>("/api/admin/custom-fields"),
  create: (body: unknown) => request<{ id: string; key: string }>("/api/admin/custom-fields", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string, body: unknown) => request<{ ok: true }>(`/api/admin/custom-fields/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  order: (ids: string[]) => request<{ ok: true }>("/api/admin/custom-fields/order", { method: "PUT", body: JSON.stringify({ ids }) }),
  contact: (id: string) => request<{ fields: CustomField[]; values: Record<string, string> }>(`/api/admin/custom-fields/contacts/${encodeURIComponent(id)}`),
  saveContact: (id: string, values: Record<string, string | null>) =>
    request<{ ok: true; values: Record<string, string> }>(`/api/admin/custom-fields/contacts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ values }) }),
  import: (rows: unknown[], dryRun: boolean) => request<ImportResult>("/api/admin/custom-fields/import", { method: "POST", body: JSON.stringify({ rows, dryRun }) }),
};

export const FIELD_ERRORS: Record<string, string> = {
  label_missing: "Bitte eine Bezeichnung eingeben.",
  label_taken: "Ein Feld mit dieser Bezeichnung gibt es schon.",
  key_invalid: "Platzhalter-Name: nur Kleinbuchstaben, Ziffern und _ (2–30 Zeichen, Anfang mit Buchstabe).",
  key_reserved: "Dieser Platzhalter-Name ist schon vergeben (eingebauter Platzhalter).",
  key_taken: "Dieser Platzhalter-Name ist schon vergeben.",
  type_invalid: "Bitte eine Feldart wählen.",
  options_missing: "Bitte mindestens einen Auswahlwert eingeben.",
  calc_source_invalid: "Bitte eine Zahl als Grundlage wählen.",
  calc_bands_invalid: "Stufen prüfen: mindestens zwei, jede mit Namen (verschieden), Obergrenzen aufsteigend.",
  too_many_fields: "Höchstens 50 eigene Felder.",
  field_in_use: "Das Feld wird noch verwendet.",
  value_invalid: "Wert passt nicht zur Feldart.",
  option_unknown: "Wert steht nicht in der Auswahl.",
  not_editable: "Berechnete Felder lassen sich nicht setzen.",
  contact_not_found: "Kein Kontakt gefunden.",
  email_ambiguous: "E-Mail gehört zu mehreren Kontakten.",
  no_key: "Weder Photovate-ID noch E-Mail.",
  field_unknown: "Feld unbekannt.",
};
const errText = (e: unknown) => (e instanceof ApiError ? (FIELD_ERRORS[e.message] ?? e.message) : String(e));
const typeLabel = (t: CustomFieldType) => CUSTOM_FIELD_TYPES.find((x) => x.id === t)?.label ?? t;

interface Draft {
  id: string | null;
  label: string;
  key: string;
  keyTouched: boolean;
  type: CustomFieldType;
  options: string;
  unit: string;
  hint: string;
  source: string;
  bands: { label: string; max: string }[];
}
const emptyDraft = (): Draft => ({
  id: null,
  label: "",
  key: "",
  keyTouched: false,
  type: "select",
  options: "",
  unit: "",
  hint: "",
  source: "plant_kwp",
  bands: [
    { label: "klein", max: "10" },
    { label: "mittel", max: "30" },
    { label: "groß", max: "" },
  ],
});
const draftOf = (f: CustomField): Draft => ({
  id: f.id,
  label: f.label,
  key: f.key,
  keyTouched: true,
  type: f.type,
  options: f.options.join("\n"),
  unit: f.unit,
  hint: f.hint,
  source: f.calc?.source ?? "plant_kwp",
  bands: (f.calc?.bands ?? []).map((b) => ({ label: b.label, max: b.max === null ? "" : String(b.max).replace(".", ",") })),
});

export function CustomFieldsSettings() {
  const [data, setData] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    customFieldsApi.list().then(setData, (e: unknown) => setMsg({ kind: "error", text: errText(e) }));
  }, []);
  useEffect(load, [load]);

  const numberFields = (data?.fields ?? []).filter((f) => f.type === "number" && f.id !== draft?.id);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    const body = {
      label: draft.label,
      key: draft.key,
      type: draft.type,
      options: draft.options.split("\n").map((x) => x.trim()).filter(Boolean),
      unit: draft.unit,
      hint: draft.hint,
      calc:
        draft.type === "calc"
          ? { source: draft.source, bands: draft.bands.map((b, i) => ({ label: b.label, max: i === draft.bands.length - 1 ? null : b.max.replace(",", ".") })) }
          : null,
    };
    try {
      if (draft.id) await customFieldsApi.update(draft.id, body);
      else await customFieldsApi.create(body);
      setMsg({ kind: "ok", text: `„${draft.label.trim()}“ gespeichert.` });
      setDraft(null);
      load();
      void loadCustomPlaceholders(true);
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(f: CustomFieldItem) {
    if (!window.confirm(`Feld „${f.label}“ löschen?${f.count ? ` Die Werte bei ${f.count} Kontakt(en) gehen verloren.` : ""}`)) return;
    const res = await fetch(`/api/admin/custom-fields/${f.id}`, { method: "DELETE" });
    const body = (await res.json().catch(() => ({}))) as { error?: string; usedBy?: string[] };
    if (res.status === 409) setMsg({ kind: "error", text: `Noch in Verwendung: ${(body.usedBy ?? []).join(", ")}. Erst dort entfernen.` });
    else if (!res.ok) setMsg({ kind: "error", text: FIELD_ERRORS[body.error ?? ""] ?? body.error ?? "Fehler" });
    else {
      setMsg({ kind: "ok", text: `„${f.label}“ gelöscht.` });
      load();
    }
  }

  async function move(i: number, dir: -1 | 1) {
    if (!data) return;
    const ids = data.fields.map((f) => f.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await customFieldsApi.order(ids).catch(() => undefined);
    load();
  }

  const sourceLabel = (src: string) => data?.sources.find((s) => s.id === src)?.label ?? data?.fields.find((f) => `cf:${f.id}` === src)?.label ?? src;

  return (
    <>
      <h1>Eigene Felder</h1>
      <p className="muted">
        Felder, die Photovate und das Register nicht liefern – z. B. „Wartungsvertrag“, „Dachart“ oder „Letzte Wartung“. Werte pflegen Sie im Kontaktfenster, per CSV-Import (unten)
        oder mit dem Automationsschritt „Eigenes Feld setzen“. <strong>Berechnete Felder</strong> bilden Stufen aus einer Zahl (z. B. Anlagenklasse aus der Anlagenleistung) und
        rechnen immer mit dem aktuellen Stand. Alle Felder stehen in Zielgruppen und Bedingungen unter „Eigene Felder“; gepflegte Felder auch als Platzhalter in E-Mails.
      </p>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <section className="card">
        <div className="row wrap actionbar">
          <h2 style={{ margin: 0, flex: 1 }}>Felder</h2>
          {!draft && (
            <button type="button" onClick={() => setDraft(emptyDraft())}>
              Neues Feld
            </button>
          )}
        </div>
        {draft && (
          <FieldEditor
            draft={draft}
            setDraft={setDraft}
            sources={data?.sources ?? []}
            numberFields={numberFields}
            busy={busy}
            onSave={() => void save()}
            onCancel={() => setDraft(null)}
          />
        )}
        {!data ? (
          <p>Lade …</p>
        ) : data.fields.length === 0 ? (
          <p className="hint">Noch keine eigenen Felder.</p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Feld</th>
                  <th>Art</th>
                  <th>Platzhalter</th>
                  <th className="num">Kontakte mit Wert</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.fields.map((f, i) => (
                  <tr key={f.id}>
                    <td>
                      <strong>{f.label}</strong>
                      <div className="small muted">
                        {f.type === "select"
                          ? f.options.join(" · ")
                          : f.type === "calc" && f.calc
                            ? `aus ${sourceLabel(f.calc.source)}: ${describeBands(f.calc.bands)}`
                            : f.unit
                              ? `Einheit: ${f.unit}`
                              : f.hint}
                      </div>
                    </td>
                    <td className="nowrap">{typeLabel(f.type)}</td>
                    <td className="nowrap">{f.type === "calc" ? <span className="muted">–</span> : <code>{`{{${f.key}}}`}</code>}</td>
                    <td className="num">{f.count === null ? <span className="muted">berechnet</span> : f.count.toLocaleString("de-DE")}</td>
                    <td className="nowrap" style={{ textAlign: "right" }}>
                      <button type="button" className="secondary small-button" disabled={i === 0} onClick={() => void move(i, -1)} title="nach oben">
                        ↑
                      </button>{" "}
                      <button type="button" className="secondary small-button" disabled={i === data.fields.length - 1} onClick={() => void move(i, 1)} title="nach unten">
                        ↓
                      </button>{" "}
                      <button type="button" className="secondary small-button" onClick={() => setDraft(draftOf(f))}>
                        Bearbeiten
                      </button>{" "}
                      <button type="button" className="secondary small-button danger" onClick={() => void remove(f)}>
                        Löschen
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">Feldart und Platzhalter-Name lassen sich nach dem Anlegen nicht mehr ändern. Ein Feld, das in Zielgruppen oder Automationen verwendet wird, lässt sich erst löschen, wenn es dort entfernt ist.</p>
      </section>

      {data && data.fields.some((f) => f.type !== "calc") && <FieldImport fields={data.fields.filter((f) => f.type !== "calc")} onDone={load} />}
    </>
  );
}

function FieldEditor({
  draft: d,
  setDraft,
  sources,
  numberFields,
  busy,
  onSave,
  onCancel,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  sources: Overview["sources"];
  numberFields: CustomField[];
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const set = (p: Partial<Draft>) => setDraft({ ...d, ...p });
  const isNew = !d.id;
  const unit = sources.find((s) => s.id === d.source)?.unit ?? numberFields.find((f) => `cf:${f.id}` === d.source)?.unit ?? "";
  const preview = useMemo(() => {
    const bands: CalcBand[] = d.bands.map((b, i) => ({ label: b.label || "…", max: i === d.bands.length - 1 ? null : Number(b.max.replace(",", ".")) || 0 }));
    return bands.length ? describeBands(bands) : "";
  }, [d.bands]);
  return (
    <form
      className="cf-editor"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <h3 style={{ marginTop: 0 }}>{isNew ? "Neues Feld" : `„${d.label}“ bearbeiten`}</h3>
      <div className="row wrap" style={{ gap: 12 }}>
        <label className="field" style={{ flex: "2 1 240px" }}>
          Bezeichnung
          <input
            value={d.label}
            maxLength={60}
            autoFocus
            placeholder="z. B. Wartungsvertrag"
            onChange={(e) => set({ label: e.target.value, ...(isNew && !d.keyTouched ? { key: suggestFieldKey(e.target.value) } : {}) })}
          />
        </label>
        {isNew && d.type !== "calc" && (
          <label className="field" style={{ flex: "1 1 180px" }}>
            Platzhalter-Name
            <input value={d.key} maxLength={30} onChange={(e) => set({ key: e.target.value.toLowerCase(), keyTouched: true })} />
          </label>
        )}
      </div>
      {isNew ? (
        <div className="cf-types">
          {CUSTOM_FIELD_TYPES.map((t) => (
            <label key={t.id} className={`cf-type ${d.type === t.id ? "on" : ""}`}>
              <input type="radio" name="cf-type" checked={d.type === t.id} onChange={() => set({ type: t.id })} />
              <strong>{t.label}</strong>
              <small>{t.hint}</small>
            </label>
          ))}
        </div>
      ) : (
        <p className="small muted">Feldart: {typeLabel(d.type)}</p>
      )}
      {d.type === "select" && (
        <label className="field">
          Auswahlwerte (einer je Zeile)
          <textarea rows={5} value={d.options} onChange={(e) => set({ options: e.target.value })} placeholder={"Ziegel\nBlech\nFlachdach"} />
          {!isNew && <small className="muted">Entfernte Werte bleiben bei Kontakten stehen, werden aber nicht mehr angeboten.</small>}
        </label>
      )}
      {d.type === "number" && (
        <label className="field" style={{ maxWidth: 200 }}>
          Einheit (optional)
          <input value={d.unit} maxLength={12} onChange={(e) => set({ unit: e.target.value })} placeholder="z. B. kWh" />
        </label>
      )}
      {d.type === "calc" && (
        <div className="cf-calc">
          <label className="field" style={{ maxWidth: 360 }}>
            Grundlage (Zahl)
            <select value={d.source} onChange={(e) => set({ source: e.target.value })}>
              <optgroup label="Vorhandene Zahlen">
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                    {s.unit ? ` (${s.unit})` : ""}
                  </option>
                ))}
              </optgroup>
              {numberFields.length > 0 && (
                <optgroup label="Eigene Zahlenfelder">
                  {numberFields.map((f) => (
                    <option key={f.id} value={`cf:${f.id}`}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <div className="small" style={{ margin: "6px 0" }}>
            Stufen (von klein nach groß):
          </div>
          {d.bands.map((b, i) => {
            const last = i === d.bands.length - 1;
            return (
              <div key={i} className="row" style={{ alignItems: "center", gap: 6, marginBottom: 6 }}>
                <input
                  value={b.label}
                  maxLength={60}
                  placeholder="Name der Stufe"
                  style={{ maxWidth: 200 }}
                  onChange={(e) => set({ bands: d.bands.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })}
                />
                {last ? (
                  <span className="muted">{i === 0 ? "alle" : "alles darüber"}</span>
                ) : (
                  <>
                    <span className="muted">bis einschließlich</span>
                    <input
                      className="seg-num"
                      inputMode="decimal"
                      value={b.max}
                      onChange={(e) => set({ bands: d.bands.map((x, j) => (j === i ? { ...x, max: e.target.value } : x)) })}
                    />
                    <span className="muted">{unit}</span>
                  </>
                )}
                {d.bands.length > 2 && (
                  <button type="button" className="secondary small-button danger" onClick={() => set({ bands: d.bands.filter((_, j) => j !== i) })} title="Stufe entfernen">
                    ✕
                  </button>
                )}
              </div>
            );
          })}
          {d.bands.length < 10 && (
            <button
              type="button"
              className="secondary small-button dashed"
              onClick={() => set({ bands: [...d.bands.slice(0, -1), { label: "", max: "" }, d.bands[d.bands.length - 1]!] })}
            >
              + Stufe
            </button>
          )}
          <p className="hint">Vorschau: {preview}. Kontakte ohne Wert in der Grundlage haben keine Stufe.</p>
        </div>
      )}
      <label className="field">
        Erklärung (optional, erscheint in der Feldauswahl)
        <input value={d.hint} maxLength={300} onChange={(e) => set({ hint: e.target.value })} placeholder="z. B. Vertrag über jährliche Wartung abgeschlossen" />
      </label>
      <div className="row" style={{ gap: 8 }}>
        <button type="submit" disabled={busy || !d.label.trim()}>
          {busy ? "Speichere …" : "Speichern"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

// ---------- CSV-Import ----------

const KEY_COLUMNS = { photovate: ["photovate-id", "photovate id", "photovate_id", "kunden-id", "kontakt-id", "id"], email: ["e-mail", "email", "e-mail-adresse", "mail"] };
const norm = (s: string) => s.trim().toLowerCase();

function FieldImport({ fields, onDone }: { fields: CustomFieldItem[]; onDone: () => void }) {
  const [table, setTable] = useState<{ name: string; header: string[]; rows: string[][] } | null>(null);
  const [keyCol, setKeyCol] = useState<{ photovate: number; email: number }>({ photovate: -1, email: -1 });
  const [map, setMap] = useState<Record<number, string>>({});
  const [result, setResult] = useState<(ImportResult & { done: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function readFile(file: File) {
    setResult(null);
    setError(null);
    const all = parseCsv(await file.text()).filter((r) => r.some((c) => c.trim()));
    if (all.length < 2) return setError("Die Datei enthält keine Datenzeilen.");
    const header = all[0]!.map((h) => h.trim());
    const find = (names: string[]) => header.findIndex((h) => names.includes(norm(h)));
    setKeyCol({ photovate: find(KEY_COLUMNS.photovate), email: find(KEY_COLUMNS.email) });
    const m: Record<number, string> = {};
    header.forEach((h, i) => {
      const f = fields.find((x) => norm(x.label) === norm(h) || x.key === norm(h));
      if (f) m[i] = f.id;
    });
    setMap(m);
    setTable({ name: file.name, header, rows: all.slice(1) });
  }

  const payload = () =>
    table!.rows.map((r) => ({
      photovateId: keyCol.photovate >= 0 ? (r[keyCol.photovate] ?? "").trim() : undefined,
      email: keyCol.email >= 0 ? (r[keyCol.email] ?? "").trim() : undefined,
      values: Object.fromEntries(Object.entries(map).filter(([, id]) => id).map(([col, id]) => [id, (r[Number(col)] ?? "").trim()])),
    }));

  async function run(dryRun: boolean) {
    if (!table) return;
    setBusy(true);
    setError(null);
    try {
      const rows = payload();
      const total: ImportResult = { rows: 0, matched: 0, changed: 0, errors: [] };
      for (let i = 0; i < rows.length; i += 200) {
        const r = await customFieldsApi.import(rows.slice(i, i + 200), dryRun);
        total.rows += r.rows;
        total.matched += r.matched;
        total.changed += r.changed;
        total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i })));
      }
      setResult({ ...total, done: !dryRun });
      if (!dryRun) onDone();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const mapped = Object.values(map).filter(Boolean).length;
  const fieldName = (id?: string) => fields.find((f) => f.id === id)?.label ?? "";
  return (
    <section className="card">
      <h2>Werte per CSV importieren</h2>
      <p className="hint" style={{ marginTop: 0 }}>
        Eine Zeile je Kontakt. Zuordnung über die <strong>Photovate-ID</strong> (Spalte „Photovate-ID“) oder die <strong>E-Mail-Adresse</strong>. Spalten mit dem Namen eines
        Feldes werden automatisch zugeordnet. Leere Zellen ändern nichts. Ja/Nein: „ja“, „x“, „1“ bzw. „nein“, „0“; Datum: TT.MM.JJJJ; Zahlen mit Komma. Die Datei wird nur im
        Browser gelesen – übertragen werden nur die zugeordneten Spalten.
      </p>
      <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} />
      {error && <p className="msg error">{error}</p>}
      {table && (
        <>
          <p className="small">
            <strong>{table.name}</strong>: {table.rows.length.toLocaleString("de-DE")} Zeilen
          </p>
          <div className="row wrap" style={{ gap: 12 }}>
            <label className="field" style={{ maxWidth: 260 }}>
              Spalte Photovate-ID
              <select value={keyCol.photovate} onChange={(e) => setKeyCol({ ...keyCol, photovate: Number(e.target.value) })}>
                <option value={-1}>– keine –</option>
                {table.header.map((h, i) => (
                  <option key={i} value={i}>
                    {h || `Spalte ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ maxWidth: 260 }}>
              Spalte E-Mail
              <select value={keyCol.email} onChange={(e) => setKeyCol({ ...keyCol, email: Number(e.target.value) })}>
                <option value={-1}>– keine –</option>
                {table.header.map((h, i) => (
                  <option key={i} value={i}>
                    {h || `Spalte ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Spalte in der Datei</th>
                  <th>Beispiel</th>
                  <th>→ Feld</th>
                </tr>
              </thead>
              <tbody>
                {table.header.map((h, i) =>
                  i === keyCol.photovate || i === keyCol.email ? null : (
                    <tr key={i}>
                      <td>{h || `Spalte ${i + 1}`}</td>
                      <td className="small muted">{table.rows.find((r) => r[i]?.trim())?.[i]?.slice(0, 40) ?? ""}</td>
                      <td>
                        <select value={map[i] ?? ""} onChange={(e) => setMap({ ...map, [i]: e.target.value })}>
                          <option value="">– nicht übernehmen –</option>
                          {fields.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label} ({typeLabel(f.type)})
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            <button type="button" className="secondary" disabled={busy || !mapped || (keyCol.photovate < 0 && keyCol.email < 0)} onClick={() => void run(true)}>
              {busy ? "Prüfe …" : "Prüfen (ändert nichts)"}
            </button>
            {result && !result.done && (
              <button type="button" disabled={busy || !result.changed} onClick={() => void run(false)}>
                {result.changed.toLocaleString("de-DE")} Kontakte übernehmen
              </button>
            )}
          </div>
          {result && (
            <div className={`msg ${result.done ? "ok" : ""}`} style={{ marginTop: 10 }}>
              {result.done ? "Übernommen: " : "Probelauf: "}
              {result.matched.toLocaleString("de-DE")} von {result.rows.toLocaleString("de-DE")} Zeilen einem Kontakt zugeordnet, {result.changed.toLocaleString("de-DE")} mit
              Werten{result.done ? " gespeichert" : ""}.
              {result.errors.length > 0 && (
                <ul className="small" style={{ margin: "6px 0 0" }}>
                  {result.errors.slice(0, 20).map((e, i) => (
                    <li key={i}>
                      Zeile {e.row + 2}
                      {e.fieldId ? ` (${fieldName(e.fieldId)})` : ""}: {FIELD_ERRORS[e.error] ?? e.error}
                    </li>
                  ))}
                  {result.errors.length > 20 && <li>… und {result.errors.length - 20} weitere</li>}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
