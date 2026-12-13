import { useEffect, useState } from "react";
import { request } from "./api";

interface OperatorRow {
  mastr_id: string;
  name: string;
  city: string | null;
  website: string | null;
  portal_url: string | null;
  active: number | null;
  contacts: number;
  subscribed: number;
  customers: number;
  unsure: number;
  note_contact_name: string | null;
  note_email: string | null;
  note_phone: string | null;
  note_portal_url: string | null;
  note_notes: string | null;
  note_updated_at: string | null;
  note_updated_by: string | null;
}

interface GridData {
  data: { asOf: string; plz: number; mixed: number; units: number } | null;
  counts: { with_plz: number; assigned: number; manual: number; unsure: number };
  operators: OperatorRow[];
  attribution: string;
}

const num = new Intl.NumberFormat("de-DE");
const NOTE_FIELDS = [
  ["contact_name", "Ansprechpartner"],
  ["phone", "Telefon"],
  ["email", "E-Mail"],
  ["portal_url", "Anmeldeportal (https://…)"],
] as const;

/** Einstellungen → Netzbetreiber. */
export function GridSettings() {
  const [data, setData] = useState<GridData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    request<GridData>("/api/admin/grid")
      .then(setData)
      .catch(() => setError("Daten konnten nicht geladen werden."));
  useEffect(() => {
    void load();
  }, []);

  if (!data) return <p>{error ?? "Lade …"}</p>;
  const k = data.counts;
  return (
    <>
      <h1>Netzbetreiber</h1>
      <p className="muted">
        Für jeden Kontakt mit deutscher PLZ ermittelt das Cockpit den zuständigen Stromnetzbetreiber – aus dem Marktstammdatenregister der Bundesnetzagentur:
        Welcher Netzbetreiber hat die PV-Anlagen in dieser PLZ (bei gemischten PLZ: in diesem Ort) angeschlossen? Das ist ein guter Richtwert, aber keine
        verbindliche Auskunft – im Kontaktfenster lässt sich der Netzbetreiber von Hand ändern. Nutzbar in Zielgruppen und Automationen („Netzbetreiber
        (Strom)“). Es werden keine Daten an Dritte übertragen.
      </p>

      <section className="card">
        <h2>Zuordnung</h2>
        {!data.data ? (
          <p className="msg warn">Die Netzbetreiber-Daten sind noch nicht eingespielt.</p>
        ) : (
          <p className="small muted">
            Datenstand {new Date(data.data.asOf).toLocaleDateString("de-DE")}: {num.format(data.data.units)} PV-Anlagen in {num.format(data.data.plz)} PLZ, davon{" "}
            {num.format(data.data.mixed)} PLZ mit mehreren Netzgebieten.
          </p>
        )}
        <div className="kpis">
          <div className="kpi">
            <div className="kpi-value">{num.format(k.assigned)}</div>
            <div className="kpi-label">Kontakte zugeordnet</div>
            <div className="kpi-sub muted">von {num.format(k.with_plz)} mit PLZ</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(k.unsure)}</div>
            <div className="kpi-label">unsicher</div>
            <div className="kpi-sub muted">unter 80 % der Anlagen – bitte prüfen</div>
          </div>
          <div className="kpi">
            <div className="kpi-value">{num.format(k.manual)}</div>
            <div className="kpi-label">von Hand gesetzt</div>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Netzbetreiber Ihrer Kontakte</h2>
        <p className="small muted">
          Unter „Unsere Angaben“ kann das Team Ansprechpartner und Anmeldeportal je Netzbetreiber hinterlegen – sie erscheinen im Kontaktfenster und bleiben bei
          Datenaktualisierungen erhalten.
        </p>
        {!data.operators.length ? (
          <p className="muted">Noch keine Kontakte zugeordnet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Netzbetreiber</th>
                <th>Kontakte</th>
                <th>Abonnenten</th>
                <th>Kunden</th>
                <th>unsicher</th>
                <th>Unsere Angaben</th>
              </tr>
            </thead>
            <tbody>
              {data.operators.map((o) => (
                <OperatorRows key={o.mastr_id} o={o} open={open === o.mastr_id} onToggle={() => setOpen(open === o.mastr_id ? null : o.mastr_id)} onSaved={load} />
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="small muted">{data.attribution}</p>
    </>
  );
}

function OperatorRows({ o, open, onToggle, onSaved }: { o: OperatorRow; open: boolean; onToggle: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({
    contact_name: o.note_contact_name ?? "",
    phone: o.note_phone ?? "",
    email: o.note_email ?? "",
    portal_url: o.note_portal_url ?? "",
    notes: o.note_notes ?? "",
  });
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const hasNotes = !!(o.note_contact_name || o.note_phone || o.note_email || o.note_portal_url || o.note_notes);
  const portal = o.note_portal_url || o.portal_url;

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await request(`/api/admin/grid/operators/${encodeURIComponent(o.mastr_id)}/notes`, { method: "PUT", body: JSON.stringify(form) });
      setMsg({ kind: "ok", text: "Gespeichert." });
      await onSaved();
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({
        kind: "error",
        text: code === "invalid_url" ? "Das Anmeldeportal muss mit https:// beginnen." : code === "invalid_email" ? "Die E-Mail-Adresse ist ungültig." : "Konnte nicht gespeichert werden.",
      });
    } finally {
      setBusy(false);
    }
  }

  const contactsHref = `#/kontakte?grid=${encodeURIComponent(o.mastr_id)}&gridName=${encodeURIComponent(o.name)}`;
  return (
    <>
      <tr>
        <td>
          <strong>{o.name}</strong>
          {o.active === 0 && <span className="badge warn small"> nicht mehr tätig</span>}
          <div className="small muted">
            {o.city ?? ""}
            {portal && (
              <>
                {o.city ? " · " : ""}
                <a href={portal.startsWith("http") ? portal : `https://${portal}`} target="_blank" rel="noreferrer noopener">
                  Anmeldeportal
                </a>
              </>
            )}
          </div>
        </td>
        <td>
          <a href={contactsHref}>{num.format(o.contacts)}</a>
        </td>
        <td>{num.format(o.subscribed)}</td>
        <td>{num.format(o.customers)}</td>
        <td>{o.unsure ? num.format(o.unsure) : "–"}</td>
        <td>
          <button type="button" className="linklike" onClick={onToggle}>
            {open ? "Schließen" : hasNotes ? "Bearbeiten" : "Hinzufügen"}
          </button>
          {hasNotes && !open && <div className="small muted">{o.note_contact_name ?? "hinterlegt"}</div>}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <div className="grid-notes">
                {NOTE_FIELDS.map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} maxLength={key === "portal_url" ? 300 : 200} />
                  </label>
                ))}
                <label className="wide">
                  Notizen (z. B. Besonderheiten bei der Netzanmeldung)
                  <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={2000} />
                </label>
              </div>
              <div className="row" style={{ alignItems: "center" }}>
                <button type="submit" disabled={busy}>
                  {busy ? "Speichert …" : "Speichern"}
                </button>
                {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
                {o.note_updated_at && (
                  <span className="small muted">
                    zuletzt {new Date(o.note_updated_at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })} von {o.note_updated_by}
                  </span>
                )}
              </div>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}
