import { useEffect, useState } from "react";
import { request, type ContactGrid } from "./api";

interface SearchItem {
  mastr_id: string;
  name: string;
  city: string | null;
  share: number | null;
}

const pct = (n: number) => `${Math.round(n)} %`;

/** Kontaktfenster: zuständiger Netzbetreiber (Strom) mit Hinweis auf Sicherheit, Alternativen und Handzuordnung. */
export function GridOperatorBox({ contactId, plz, initial }: { contactId: string; plz: string | null; initial: ContactGrid }) {
  const [grid, setGrid] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<SearchItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setGrid(initial), [initial]);

  useEffect(() => {
    if (!editing) return;
    const t = setTimeout(() => {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (plz) qs.set("plz", plz);
      request<{ items: SearchItem[] }>(`/api/admin/grid/search?${qs}`)
        .then((r) => setItems(r.items))
        .catch(() => setItems([]));
    }, 250);
    return () => clearTimeout(t);
  }, [editing, q, plz]);

  async function set(mastrId: string | null) {
    setBusy(true);
    setError(null);
    try {
      const r = await request<{ grid: ContactGrid }>(`/api/admin/grid/contacts/${encodeURIComponent(contactId)}`, {
        method: "PUT",
        body: JSON.stringify({ mastrId }),
      });
      setGrid(r.grid);
      setEditing(false);
      setQ("");
    } catch {
      setError("Konnte nicht gespeichert werden.");
    } finally {
      setBusy(false);
    }
  }

  const op = grid.operator;
  const others = grid.inPostalCode.filter((x) => x.mastr_id !== op?.mastr_id);
  const unsure = !grid.manual && grid.share !== null && grid.share < 80 && !grid.byPlace;
  const portal = op?.notes?.portal_url || op?.portal_url;

  return (
    <>
      <h3 className="contact-section">Netzbetreiber (Strom)</h3>
      {!op ? (
        <p className="small muted">
          {grid.manual ? "Von Hand entfernt." : plz ? "Für diese PLZ liegen keine Daten vor." : "Keine deutsche PLZ – keine Zuordnung möglich."}{" "}
          {!editing && (
            <button type="button" className="linklike" onClick={() => setEditing(true)}>
              Von Hand wählen
            </button>
          )}
        </p>
      ) : (
        <div className="contact-grid">
          <dl>
            <dt>Netzbetreiber</dt>
            <dd>
              <strong>{op.name}</strong>
              {op.active === 0 && <span className="badge warn small"> laut Register nicht mehr tätig</span>}
              <div className="small muted">
                {grid.manual
                  ? "von Hand zugeordnet"
                  : grid.byPlace
                    ? `aus PLZ und Ort (${grid.share !== null ? pct(grid.share) : "–"} der PV-Anlagen im Ort)`
                    : `aus der PLZ (${grid.share !== null ? pct(grid.share) : "–"} der PV-Anlagen dieser PLZ)`}
              </div>
            </dd>
            <dt>Kontakt</dt>
            <dd className="small">
              {[op.street, [op.postal_code, op.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "–"}
              {op.phone && <div>Tel. {op.phone}</div>}
              {op.email && <div>{op.email}</div>}
              {op.website && (
                <div>
                  <a href={op.website.startsWith("http") ? op.website : `https://${op.website}`} target="_blank" rel="noreferrer noopener">
                    {op.website}
                  </a>
                </div>
              )}
            </dd>
          </dl>
          <dl>
            {portal && (
              <>
                <dt>Anmeldeportal</dt>
                <dd className="small">
                  <a href={portal.startsWith("http") ? portal : `https://${portal}`} target="_blank" rel="noreferrer noopener">
                    {portal}
                  </a>
                </dd>
              </>
            )}
            {op.notes && (op.notes.contact_name || op.notes.email || op.notes.phone || op.notes.notes) && (
              <>
                <dt>Unser Ansprechpartner</dt>
                <dd className="small">
                  {op.notes.contact_name && <div>{op.notes.contact_name}</div>}
                  {op.notes.phone && <div>Tel. {op.notes.phone}</div>}
                  {op.notes.email && <div>{op.notes.email}</div>}
                  {op.notes.notes && <div className="muted pre-wrap">{op.notes.notes}</div>}
                </dd>
              </>
            )}
          </dl>
        </div>
      )}
      {unsure && others.length > 0 && (
        <p className="msg warn small">
          In dieser PLZ gibt es mehrere Netzgebiete – bitte prüfen. Ebenfalls hier:{" "}
          {others.map((o, i) => (
            <span key={o.mastr_id}>
              {i > 0 && ", "}
              <button type="button" className="linklike" disabled={busy} onClick={() => void set(o.mastr_id)} title="Diesen Netzbetreiber übernehmen">
                {o.name}
              </button>{" "}
              ({pct(o.share)})
            </span>
          ))}
        </p>
      )}
      {op && !editing && (
        <p className="small">
          <button type="button" className="linklike" onClick={() => setEditing(true)}>
            Anderen Netzbetreiber wählen
          </button>
          {grid.manual && (
            <>
              {" · "}
              <button type="button" className="linklike" disabled={busy} onClick={() => void set(null)}>
                Wieder automatisch zuordnen
              </button>
            </>
          )}
        </p>
      )}
      {editing && (
        <div className="grid-pick">
          <div className="row" style={{ alignItems: "center" }}>
            <input type="search" autoFocus placeholder="Netzbetreiber suchen (Name oder Ort) …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Netzbetreiber suchen" />
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              Abbrechen
            </button>
          </div>
          <ul className="plain grid-pick-list">
            {items.map((x) => (
              <li key={x.mastr_id}>
                <button type="button" className="linklike" disabled={busy} onClick={() => void set(x.mastr_id)}>
                  {x.name}
                </button>
                <span className="small muted">
                  {x.city ? ` · ${x.city}` : ""}
                  {x.share !== null ? ` · ${pct(x.share)} der PV-Anlagen in dieser PLZ` : ""}
                </span>
              </li>
            ))}
            {!items.length && <li className="small muted">{q.trim().length >= 2 ? "Kein Treffer." : "Mindestens 2 Zeichen eingeben."}</li>}
          </ul>
        </div>
      )}
      {error && <p className="msg error small">{error}</p>}
      <p className="small muted">
        Richtwert aus dem Marktstammdatenregister (welcher Netzbetreiber die PV-Anlagen in PLZ/Ort angeschlossen hat). Verbindlich ist die Auskunft des
        Netzbetreibers zur Adresse.
      </p>
    </>
  );
}
