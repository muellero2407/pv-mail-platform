import { useState } from "react";
import { request } from "./api";
import { ContactModal } from "./ContactsPage";
import { describe, type Plant } from "./PlantsBox";

export interface Suggestion {
  contact_id: string;
  mastr_nr: string;
  kind: Plant["kind"];
  data: Plant["data"];
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
}

const date = (d?: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE") : null);

/** Offene Vorschläge aus dem Adressabgleich: je Kontakt die gefundenen Anlagen mit Übernehmen / Nicht zugehörig. */
export function PlantSuggestions({ items, onChanged }: { items: Suggestion[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const groups: { id: string; first: Suggestion; plants: Suggestion[] }[] = [];
  for (const s of items) {
    const g = groups[groups.length - 1];
    if (g && g.id === s.contact_id) g.plants.push(s);
    else groups.push({ id: s.contact_id, first: s, plants: [s] });
  }

  async function decide(s: Suggestion, status: "linked" | "rejected") {
    setBusy(`${s.contact_id}|${s.mastr_nr}`);
    setError(null);
    try {
      await request(`/api/admin/mastr/contacts/${encodeURIComponent(s.contact_id)}/plants/${encodeURIComponent(s.mastr_nr)}`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      onChanged();
    } catch {
      setError("Das hat nicht geklappt – bitte erneut versuchen.");
    } finally {
      setBusy(null);
    }
  }

  if (!groups.length) return <p className="muted">Keine offenen Vorschläge.</p>;
  return (
    <>
      {error && <p className="msg error">{error}</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kontakt</th>
              <th>Anschrift</th>
              <th>Im Register an dieser Anschrift</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(({ id, first: c, plants }) => {
              const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || "Kontakt";
              return (
                <tr key={id}>
                  <td>
                    <button type="button" className="linklike" onClick={() => setOpen(id)}>
                      {name}
                    </button>
                    {c.company && name !== c.company && <div className="small muted">{c.company}</div>}
                  </td>
                  <td>
                    {c.street}
                    <div className="small muted">
                      {c.postal_code} {c.city}
                    </div>
                  </td>
                  <td>
                    <ul className="plain plant-list">
                      {plants.map((p) => {
                        const key = `${p.contact_id}|${p.mastr_nr}`;
                        const since = date(p.data.d);
                        return (
                          <li key={p.mastr_nr}>
                            <strong>{p.kind === "pv" ? "PV-Anlage" : "Speicher"}</strong> {describe(p)}
                            {since && <span className="muted"> · seit {since}</span>}
                            <div className="small">
                              <button type="button" className="linklike" disabled={busy === key} onClick={() => void decide(p, "linked")}>
                                Übernehmen
                              </button>
                              {" · "}
                              <button type="button" className="linklike" disabled={busy === key} onClick={() => void decide(p, "rejected")}>
                                Nicht zugehörig
                              </button>
                              <span className="muted"> · {p.mastr_nr}</span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {items.length >= 500 && <p className="hint">Es werden die ersten 500 Vorschläge angezeigt.</p>}
      {open && (
        <ContactModal
          id={open}
          onClose={() => {
            setOpen(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}
