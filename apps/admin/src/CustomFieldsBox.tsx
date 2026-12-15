import { formatFieldValue, type CustomField } from "@pv/shared";
import { useEffect, useState } from "react";
import { ApiError } from "./api";
import { customFieldsApi, FIELD_ERRORS } from "./CustomFieldsSettings";

/** Kontaktfenster: eigene Felder ansehen und bearbeiten (nur sichtbar, wenn es gepflegte Felder gibt). */
export function CustomFieldsBox({ contactId }: { contactId: string }) {
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    customFieldsApi
      .contact(contactId)
      .then((d) => {
        if (!alive) return;
        setFields(d.fields.filter((f) => f.type !== "calc"));
        setValues(d.values);
      })
      .catch(() => alive && setFields(null));
    return () => {
      alive = false;
    };
  }, [contactId]);

  if (!fields || fields.length === 0) return null;

  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    const changed: Record<string, string | null> = {};
    for (const f of fields!) {
      const v = (draft[f.id] ?? "").trim();
      if (v !== (values[f.id] ?? "")) changed[f.id] = v === "" ? null : v;
    }
    try {
      const r = await customFieldsApi.saveContact(contactId, changed);
      setValues(r.values);
      setDraft(null);
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      if (e instanceof ApiError && e.message === "values_invalid") setMsg({ kind: "error", text: "Ein Wert passt nicht zur Feldart (z. B. Datum oder Zahl prüfen)." });
      else setMsg({ kind: "error", text: e instanceof ApiError ? (FIELD_ERRORS[e.message] ?? e.message) : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const input = (f: CustomField) => {
    const v = draft?.[f.id] ?? "";
    const set = (x: string) => setDraft({ ...draft!, [f.id]: x });
    switch (f.type) {
      case "select":
        return (
          <select value={v} onChange={(e) => set(e.target.value)}>
            <option value="">–</option>
            {v && !f.options.includes(v) && <option value={v}>{v} (nicht mehr in der Auswahl)</option>}
            {f.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        );
      case "boolean":
        return (
          <select value={v} onChange={(e) => set(e.target.value)}>
            <option value="">–</option>
            <option value="1">ja</option>
            <option value="0">nein</option>
          </select>
        );
      case "date":
        return <input type="date" value={v} onChange={(e) => set(e.target.value)} />;
      case "number":
        return <input value={v} inputMode="decimal" onChange={(e) => set(e.target.value)} placeholder={f.unit} />;
      default:
        return <input value={v} maxLength={500} onChange={(e) => set(e.target.value)} />;
    }
  };

  return (
    <>
      <h3 className="contact-section">Eigene Felder</h3>
      {draft ? (
        <form
          className="cf-box"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {fields.map((f) => (
            <label key={f.id} className="cf-box-row">
              <span>{f.label}</span>
              {input(f)}
            </label>
          ))}
          <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <button type="submit" className="small-button" disabled={busy}>
              {busy ? "Speichere …" : "Speichern"}
            </button>
            <button type="button" className="secondary small-button" onClick={() => setDraft(null)}>
              Abbrechen
            </button>
          </div>
        </form>
      ) : (
        <dl className="cf-box">
          {fields.map((f) => (
            <div key={f.id} className="cf-box-row">
              <dt>{f.label}</dt>
              <dd>{formatFieldValue(f, values[f.id]) || <span className="muted">–</span>}</dd>
            </div>
          ))}
          <button type="button" className="secondary small-button" onClick={() => (setDraft({ ...values }), setMsg(null))}>
            Bearbeiten
          </button>
        </dl>
      )}
      {msg && <p className={`msg ${msg.kind} small`}>{msg.text}</p>}
    </>
  );
}
