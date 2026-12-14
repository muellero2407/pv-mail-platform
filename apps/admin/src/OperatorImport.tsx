import { parseMastrOperatorsCsv, type MastrOperatorParseResult } from "@pv/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { request } from "./api";
import { ContactModal } from "./ContactsPage";

type Status = "suggested" | "review" | "none" | "linked" | "ignored";

interface OperatorItem {
  abr: string;
  name: string;
  plz: string | null;
  city: string | null;
  register_status: string | null;
  contact_id: string | null;
  match_status: Status;
  match_quality: "full" | "multiple" | "lastname" | null;
  candidates: string[];
  plants_linked: number | null;
  updated_at: string;
  updated_by: string;
}

interface ContactInfo {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  street?: string | null;
  postal_code: string | null;
  city: string | null;
  plant_kwp?: number | null;
}

interface ListResponse {
  items: OperatorItem[];
  contacts: Record<string, ContactInfo>;
  counts: Record<Status, number>;
}

const STATUS_LABEL: Record<Status, string> = {
  suggested: "Eindeutiger Vorschlag",
  review: "Zu prüfen",
  none: "Kein Kontakt gefunden",
  linked: "Zugeordnet",
  ignored: "Ignoriert",
};
const QUALITY_HINT: Record<string, string> = {
  multiple: "Name und PLZ passen zu mehreren Kontakten (Dublette?)",
  lastname: "Nur Nachname und PLZ passen (z. B. Ehepartner)",
};
const ORDER: Status[] = ["suggested", "review", "none", "linked", "ignored"];
const num = new Intl.NumberFormat("de-DE");
const BLOCK = 100;

const contactName = (c?: ContactInfo) => (c ? [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || "Kontakt" : "Kontakt");

/** Einstellungen → PV-Anlagen: Anlagenbetreiber aus dem eigenen MaStR-Zugang einlesen und Kontakten zuordnen. */
export function OperatorImport({ onChanged }: { onChanged: () => void }) {
  const [list, setList] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<(MastrOperatorParseResult & { file: string }) | null>(null);
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null);
  const [bulk, setBulk] = useState<{ linked: number; units: number } | null>(null);
  const stop = useRef(false);
  const [tab, setTab] = useState<Status>("suggested");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [searchFor, setSearchFor] = useState<string | null>(null);

  const load = () =>
    request<ListResponse>("/api/admin/mastr/operators")
      .then((l) => {
        setList(l);
        setTab((t) => (l.counts[t] ? t : (ORDER.find((s) => l.counts[s]) ?? t)));
      })
      .catch(() => setError("Betreiberliste konnte nicht geladen werden."));
  useEffect(() => {
    void load();
    return () => {
      stop.current = true;
    };
  }, []);

  async function readFile(f: File) {
    setError(null);
    const r = parseMastrOperatorsCsv(await f.text());
    if (r.error === "missing_columns") setError("Die Datei hat nicht die erwarteten Spalten („MaStR-Nr.“ und „Marktakteur“).");
    else if (!r.rows.length) setError("In der Datei stehen keine Anlagenbetreiber (Nummern ABR…).");
    setParsed({ ...r, file: f.name });
  }

  async function runImport() {
    if (!parsed) return;
    const rows = parsed.rows;
    setImporting({ done: 0, total: rows.length });
    setError(null);
    try {
      for (let i = 0; i < rows.length; i += BLOCK) {
        await request("/api/admin/mastr/operators/import", { method: "POST", body: JSON.stringify({ rows: rows.slice(i, i + BLOCK) }) });
        setImporting({ done: Math.min(i + BLOCK, rows.length), total: rows.length });
      }
      setParsed(null);
    } catch {
      setError("Einlesen unterbrochen – bitte erneut starten (bereits eingelesene Zeilen werden aktualisiert, nichts doppelt).");
    }
    setImporting(null);
    await load();
  }

  async function linkAll() {
    stop.current = false;
    let linked = 0;
    let units = 0;
    setBulk({ linked, units });
    setError(null);
    try {
      for (let i = 0; i < 2000 && !stop.current; i++) {
        const r = await request<{ linked: number; units: number; done: boolean }>("/api/admin/mastr/operators/link-suggested", { method: "POST", body: "{}" });
        linked += r.linked;
        units += r.units;
        setBulk({ linked, units });
        if (r.done) break;
      }
    } catch {
      setError("Übernahme unterbrochen – bitte erneut starten (bereits übernommene bleiben).");
    }
    setBulk(null);
    await load();
    onChanged();
  }

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch {
      setError("Das hat nicht geklappt – bitte erneut versuchen.");
    } finally {
      setBusy(null);
    }
  }
  const link = (abr: string, contactId: string) =>
    act(abr, () => request(`/api/admin/mastr/operators/${encodeURIComponent(abr)}/link`, { method: "POST", body: JSON.stringify({ contactId }) }));
  const unlink = (abr: string) => act(abr, () => request(`/api/admin/mastr/operators/${encodeURIComponent(abr)}/link`, { method: "DELETE" }));
  const ignore = (abr: string, ignored: boolean) =>
    act(abr, () => request(`/api/admin/mastr/operators/${encodeURIComponent(abr)}/ignored`, { method: "PUT", body: JSON.stringify({ ignored }) }));

  const shown = useMemo(() => {
    if (!list) return [];
    const needle = q.trim().toLowerCase();
    return list.items.filter(
      (o) => o.match_status === tab && (!needle || `${o.name} ${o.abr} ${o.plz ?? ""} ${o.city ?? ""}`.toLowerCase().includes(needle)),
    );
  }, [list, tab, q]);

  const total = list ? ORDER.reduce((s, k) => s + (list.counts[k] ?? 0), 0) : 0;

  return (
    <section className="card" id="operator-import">
      <h2>Anlagenbetreiber aus Ihrem MaStR-Zugang</h2>
      <p className="hint">
        Im Marktstammdatenregister die Liste der Marktakteure, die Sie vertreten, als CSV exportieren und hier auswählen. Die Datei wird im Browser
        gelesen; übertragen werden nur Betreibernummer (ABR…), Name, PLZ/Ort und Status. Das Cockpit sucht je Betreiber den Kontakt mit gleichem Namen in
        derselben PLZ. Nach der Zuordnung werden alle Anlagen und Speicher dieses Betreibers aus den Registerdaten verknüpft – auch Kleinanlagen ohne
        Anschrift.
      </p>

      <div className="row" style={{ alignItems: "center" }}>
        <input type="file" accept=".csv,text/csv" aria-label="CSV-Datei der Marktakteure" onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} disabled={!!importing} />
      </div>
      {parsed && parsed.rows.length > 0 && (
        <div className="row" style={{ alignItems: "center" }}>
          <span>
            {parsed.file}: <strong>{num.format(parsed.rows.length)}</strong> Anlagenbetreiber
            {parsed.skipped > 0 && <span className="muted"> · {num.format(parsed.skipped)} Zeilen ohne Betreibernummer übersprungen</span>}
            {parsed.duplicates > 0 && <span className="muted"> · {num.format(parsed.duplicates)} doppelt</span>}
          </span>
          {importing ? (
            <span>
              Lese ein … {num.format(importing.done)} / {num.format(importing.total)}
            </span>
          ) : (
            <button type="button" onClick={() => void runImport()}>
              Einlesen und abgleichen
            </button>
          )}
        </div>
      )}
      {error && <p className="msg error">{error}</p>}

      {list && total > 0 && (
        <>
          <div className="tabs" role="tablist">
            {ORDER.map((s) => (
              <button key={s} type="button" role="tab" aria-selected={tab === s} className={tab === s ? "active" : ""} onClick={() => setTab(s)}>
                {STATUS_LABEL[s]} ({num.format(list.counts[s] ?? 0)})
              </button>
            ))}
          </div>
          <div className="row" style={{ alignItems: "center" }}>
            <input type="search" placeholder="Name, Nummer, PLZ oder Ort …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Betreiber suchen" />
            {tab === "suggested" &&
              list.counts.suggested > 0 &&
              (bulk ? (
                <>
                  <span>
                    Übernehme … {num.format(bulk.linked)} Betreiber, {num.format(bulk.units)} Anlagen verknüpft
                  </span>
                  <button type="button" className="secondary" onClick={() => (stop.current = true)}>
                    Anhalten
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => void linkAll()}>
                  Alle {num.format(list.counts.suggested)} eindeutigen übernehmen
                </button>
              ))}
          </div>
          {tab === "suggested" && (
            <p className="hint">Vor- und Nachname (bzw. Firmenname) und PLZ stimmen mit genau einem Kontakt überein. Stichproben prüfen, dann übernehmen.</p>
          )}
          {!shown.length ? (
            <p className="muted">Keine Einträge.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Betreiber (Register)</th>
                    <th>Kontakt</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((o) => {
                    const linkedContact = o.contact_id ? list.contacts[o.contact_id] : undefined;
                    const cands = o.match_status === "suggested" || o.match_status === "linked" ? [] : o.candidates;
                    return (
                      <tr key={o.abr}>
                        <td>
                          <strong>{o.name}</strong>
                          <div className="small muted">
                            {o.abr} · {[o.plz, o.city].filter(Boolean).join(" ") || "ohne Standort"}
                            {o.register_status && o.register_status !== "Aktiviert" ? ` · ${o.register_status}` : ""}
                          </div>
                        </td>
                        <td>
                          {linkedContact && (
                            <ContactCell c={linkedContact} onOpen={() => setOpen(linkedContact.id)}>
                              {o.match_status === "linked" && (
                                <div className="small muted">
                                  {o.plants_linked ? `${num.format(o.plants_linked)} Anlagen/Speicher verknüpft` : "Keine Anlagen im Datenbestand (Umkreis)"}
                                </div>
                              )}
                            </ContactCell>
                          )}
                          {!!cands.length && (
                            <>
                              {o.match_quality && QUALITY_HINT[o.match_quality] && <div className="small muted">{QUALITY_HINT[o.match_quality]}:</div>}
                              <ul className="plain">
                                {cands.map((id) => (
                                  <li key={id}>
                                    <ContactCell c={list.contacts[id] ?? { id, first_name: null, last_name: null, company: null, postal_code: null, city: null }} onOpen={() => setOpen(id)}>
                                      <button type="button" className="linklike small" disabled={busy === o.abr} onClick={() => void link(o.abr, id)}>
                                        Diesem Kontakt zuordnen
                                      </button>
                                    </ContactCell>
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                          {searchFor === o.abr && (
                            <ContactSearch
                              initial={o.name}
                              onPick={(id) => {
                                setSearchFor(null);
                                void link(o.abr, id);
                              }}
                              onCancel={() => setSearchFor(null)}
                            />
                          )}
                        </td>
                        <td className="small" style={{ whiteSpace: "nowrap" }}>
                          {o.match_status === "suggested" && o.contact_id && (
                            <button type="button" disabled={busy === o.abr} onClick={() => void link(o.abr, o.contact_id!)}>
                              Übernehmen
                            </button>
                          )}
                          {o.match_status === "linked" ? (
                            <button type="button" className="linklike" disabled={busy === o.abr} onClick={() => void unlink(o.abr)}>
                              Zuordnung lösen
                            </button>
                          ) : o.match_status === "ignored" ? (
                            <button type="button" className="linklike" disabled={busy === o.abr} onClick={() => void ignore(o.abr, false)}>
                              Wieder abgleichen
                            </button>
                          ) : (
                            <>
                              <div>
                                <button type="button" className="linklike" onClick={() => setSearchFor(o.abr)}>
                                  Anderen Kontakt suchen …
                                </button>
                              </div>
                              <div>
                                <button type="button" className="linklike" disabled={busy === o.abr} onClick={() => void ignore(o.abr, true)}>
                                  Ignorieren
                                </button>
                              </div>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {open && (
        <ContactModal
          id={open}
          onClose={() => {
            setOpen(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

function ContactCell({ c, onOpen, children }: { c: ContactInfo; onOpen: () => void; children?: React.ReactNode }) {
  const name = contactName(c);
  return (
    <div>
      <button type="button" className="linklike" onClick={onOpen}>
        {name}
      </button>
      {c.company && name !== c.company && <span className="small muted"> · {c.company}</span>}
      <div className="small muted">{[c.street, [c.postal_code, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}</div>
      {children}
    </div>
  );
}

export function ContactSearch({ initial, onPick, onCancel }: { initial: string; onPick: (id: string) => void; onCancel: () => void }) {
  const [q, setQ] = useState(initial.split(" ").slice(-1)[0] ?? "");
  const [items, setItems] = useState<ContactInfo[]>([]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      request<{ items: ContactInfo[] }>(`/api/admin/crm/contacts?q=${encodeURIComponent(term)}&limit=8`)
        .then((r) => setItems(r.items))
        .catch(() => setItems([]));
    }, 400);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="operator-search">
      <div className="row">
        <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Kontakt suchen (Name, E-Mail, Ort) …" aria-label="Kontakt suchen" />
        <button type="button" className="secondary" onClick={onCancel}>
          Abbrechen
        </button>
      </div>
      <ul className="plain">
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" className="linklike" onClick={() => onPick(c.id)}>
              {contactName(c)}
            </button>
            <span className="small muted"> · {[c.postal_code, c.city].filter(Boolean).join(" ")}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
