import { useEffect, useRef, useState, type DragEvent } from "react";
import type { MastrRegistration } from "@pv/shared";
import { ApiError, request } from "./api";
import { ContactModal } from "./ContactsPage";
import { ContactSearch } from "./OperatorImport";

type State = "linked" | "review" | "none" | "ignored";

interface RegistrationItem extends MastrRegistration {
  state: State;
  contact: { id: string; name: string } | null;
  reason: string | null;
  candidates: { id: string; name: string; street: string | null; city: string | null }[];
  source: "upload" | "contact" | "bot" | "photovate";
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

interface PullState {
  configured: boolean;
  webhookUrl: string | null;
  enabled: boolean;
  cursor: { createdAt: string; id: string } | null;
  lastRunAt: string | null;
  lastError: string | null;
  processed: number;
  linked: number;
  review: number;
  skipped: number;
}

interface UploadResult {
  registration: MastrRegistration;
  status: State;
  contactId: string | null;
  reason: string | null;
  candidates: string[];
  plant: "register" | "document" | "unknown_kind" | null;
  known: boolean;
}

const ERRORS: Record<string, string> = {
  not_pdf: "keine PDF-Datei",
  too_large: "Datei größer als 5 MB",
  pdf_unreadable: "PDF lässt sich nicht lesen (beschädigt oder geschützt?)",
  not_registration: "keine Registrierungsbestätigung des Marktstammdatenregisters erkannt",
  contact_not_found: "Kontakt nicht gefunden",
  json_required: "Upload abgelehnt",
};
const REASON: Record<string, string> = {
  manual: "im Kontakt hochgeladen",
  photovate_order: "über den Auftrag in Photovate",
  plant: "Einheit war schon verknüpft",
  operator: "Betreibernummer bekannt",
  name_address: "Name und Anschrift stimmen überein",
  confirmed: "von Hand zugeordnet",
};
const TABS: { key: State; label: string }[] = [
  { key: "review", label: "Zu prüfen" },
  { key: "none", label: "Kein Kontakt gefunden" },
  { key: "linked", label: "Zugeordnet" },
  { key: "ignored", label: "Ignoriert" },
];
const num = new Intl.NumberFormat("de-DE");
const fmt = (n: number | null, unit: string) => (n === null ? null : `${n.toLocaleString("de-DE")} ${unit}`);
const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE") : null);

/** PDF als Rohdaten hochladen; contactId = fest diesem Kontakt zuordnen. */
export async function uploadRegistration(file: File, contactId?: string): Promise<UploadResult> {
  const res = await fetch(`/api/admin/mastr/registrations${contactId ? `?contact=${encodeURIComponent(contactId)}` : ""}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/pdf", "x-pv-upload": "1" },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as UploadResult & { error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText);
  return body;
}
export const registrationError = (e: unknown) => (e instanceof ApiError ? (ERRORS[e.message] ?? e.message) : "Upload fehlgeschlagen");

/** Kurzbeschreibung der Einheit (ohne Personendaten). */
export function unitSummary(r: MastrRegistration): string {
  return [
    r.kind === "storage" ? "Speicher" : r.kind === "pv" ? "PV-Anlage" : "Einheit",
    r.kind === "storage" ? fmt(r.kwh, "kWh") : fmt(r.kw, "kW"),
    r.commissioned ? `in Betrieb seit ${fmtDate(r.commissioned)}` : r.status,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Einstellungen → PV-Anlagen: Registrierungsbestätigungen (PDF) hochladen und zuordnen. */
export function RegistrationUpload({ onChanged }: { onChanged: () => void }) {
  const [list, setList] = useState<{ items: RegistrationItem[]; counts: Partial<Record<State, number>> } | null>(null);
  const [tab, setTab] = useState<State>("review");
  const [log, setLog] = useState<{ file: string; text: string; kind: "ok" | "warn" | "error" }[]>([]);
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [searchFor, setSearchFor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [pull, setPull] = useState<PullState | null>(null);
  const [pulling, setPulling] = useState<{ processed: number; linked: number; review: number; skipped: number } | null>(null);
  const stopPull = useRef(false);
  const loadPull = () => request<PullState>("/api/admin/mastr/registrations/photovate").then(setPull, () => {});
  useEffect(() => {
    void loadPull();
    return () => {
      stopPull.current = true;
    };
  }, []);

  async function setPullEnabled(enabled: boolean) {
    try {
      await request("/api/admin/mastr/registrations/photovate", { method: "PUT", body: JSON.stringify({ enabled }) });
    } catch {
      setError("Einstellung konnte nicht gespeichert werden.");
    }
    await loadPull();
  }

  async function pullNow() {
    stopPull.current = false;
    const sum = { processed: 0, linked: 0, review: 0, skipped: 0 };
    setPulling({ ...sum });
    setError(null);
    try {
      for (let i = 0; i < 400 && !stopPull.current; i++) {
        const r = await request<{ processed: number; linked: number; review: number; skipped: number; done: boolean; error: string | null }>(
          "/api/admin/mastr/registrations/photovate/step",
          { method: "POST", body: "{}" },
        );
        sum.processed += r.processed;
        sum.linked += r.linked;
        sum.review += r.review;
        sum.skipped += r.skipped;
        setPulling({ ...sum });
        if (r.error) {
          setError(`Photovate: ${r.error} – später erneut versuchen.`);
          break;
        }
        if (r.done) break;
      }
    } catch {
      setError("Abruf unterbrochen – bitte erneut starten (bereits geholte werden nicht doppelt geholt).");
    }
    setPulling(null);
    setLog((l) => [
      ...l,
      {
        file: "Photovate",
        kind: "ok",
        text: `${num.format(sum.processed)} Bestätigungen gelesen: ${num.format(sum.linked)} zugeordnet, ${num.format(sum.review)} zu prüfen, ${num.format(sum.skipped)} übersprungen (keine Bestätigung)`,
      },
    ]);
    await Promise.all([load(), loadPull()]);
    onChanged();
  }

  const load = () =>
    request<{ items: RegistrationItem[]; counts: Partial<Record<State, number>> }>("/api/admin/mastr/registrations")
      .then(setList)
      .catch(() => setError("Liste konnte nicht geladen werden."));
  useEffect(() => {
    void load();
  }, []);

  async function uploadAll(files: File[]) {
    const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return;
    setRunning({ done: 0, total: pdfs.length });
    const out: typeof log = [];
    for (const [i, f] of pdfs.entries()) {
      try {
        const r = await uploadRegistration(f);
        out.push({
          file: f.name,
          kind: r.status === "linked" ? "ok" : "warn",
          text:
            r.status === "linked"
              ? `${r.registration.see}: zugeordnet (${REASON[r.reason ?? ""] ?? r.reason})${r.plant === "document" ? " – Einheit noch nicht in den Registerdaten, Angaben aus der PDF übernommen" : ""}`
              : r.status === "review"
                ? `${r.registration.see}: bitte prüfen – ${r.candidates.length} mögliche Kontakte`
                : r.status === "ignored"
                  ? `${r.registration.see}: ist als „ignoriert“ markiert`
                  : `${r.registration.see}: kein passender Kontakt gefunden`,
        });
      } catch (e) {
        out.push({ file: f.name, kind: "error", text: registrationError(e) });
      }
      setRunning({ done: i + 1, total: pdfs.length });
      setLog([...out]);
    }
    setRunning(null);
    await load();
    onChanged();
    if (out.some((o) => o.kind === "warn")) setTab("review");
  }

  async function act(see: string, fn: () => Promise<unknown>) {
    setBusy(see);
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
  const link = (see: string, contactId: string) =>
    act(see, () => request(`/api/admin/mastr/registrations/${encodeURIComponent(see)}/link`, { method: "POST", body: JSON.stringify({ contactId }) }));
  const ignore = (see: string, ignored: boolean) =>
    act(see, () => request(`/api/admin/mastr/registrations/${encodeURIComponent(see)}/ignored`, { method: "PUT", body: JSON.stringify({ ignored }) }));
  const remove = (see: string) => act(see, () => request(`/api/admin/mastr/registrations/${encodeURIComponent(see)}`, { method: "DELETE" }));

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void uploadAll(Array.from(e.dataTransfer.files));
  };
  const shown = list?.items.filter((i) => i.state === tab) ?? [];

  return (
    <section className="card" id="registrations">
      <h2>Registrierungsbestätigungen (PDF)</h2>
      <p className="hint">
        PDFs der Bundesnetzagentur („Registrierungsbestätigung für …“) hier ablegen – auch mehrere auf einmal. Das Cockpit liest MaStR-Nummer, Betreiber, Standort,
        Leistung und Inbetriebnahme aus und ordnet die Anlage zu: über die Betreibernummer, wenn sie schon bekannt ist, sonst über Name und Anschrift in derselben PLZ.
        Unklare Fälle landen unten zur Prüfung. Die PDF selbst wird nicht gespeichert.
      </p>
      <div
        className={`pdf-drop ${over ? "over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
      >
        {running ? (
          <span>
            Lese {num.format(running.done)} von {num.format(running.total)} …
          </span>
        ) : (
          <span>
            <strong>PDFs hierher ziehen</strong> oder klicken zum Auswählen
          </span>
        )}
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          onChange={(e) => {
            void uploadAll(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>
      {pull && (
        <div className="pdf-sources">
          <div>
            <strong>Aus Photovate holen</strong>
            <p className="hint">
              PDFs in den Photovate-Dokumenten, deren Dateiname mit <code>SEE</code> beginnt (z. B. unter Dokumente → EVU). Nur lesend. Hängt das Dokument an einem
              Auftrag, wird es dem Kunden dieses Auftrags zugeordnet.
              {pull.lastRunAt && (
                <>
                  {" "}
                  Zuletzt {new Date(pull.lastRunAt).toLocaleString("de-DE")} · bisher {num.format(pull.processed)} gelesen, {num.format(pull.linked)} zugeordnet
                  {pull.skipped ? `, ${num.format(pull.skipped)} übersprungen` : ""}.
                </>
              )}
            </p>
            {pull.lastError && <p className="msg warn small">Letzter Fehler: {pull.lastError}</p>}
            {!pull.configured ? (
              <p className="small muted">Photovate-Zugang ist nicht eingerichtet.</p>
            ) : (
              <div className="row wrap" style={{ alignItems: "center" }}>
                <label className="check-inline">
                  <input type="checkbox" checked={pull.enabled} onChange={(e) => void setPullEnabled(e.target.checked)} />
                  <span>Automatisch einmal am Tag (ab 6 Uhr) neue holen</span>
                </label>
                {pulling ? (
                  <>
                    <span className="small">
                      Hole … {num.format(pulling.processed)} gelesen, {num.format(pulling.linked)} zugeordnet
                    </span>
                    <button type="button" className="secondary" onClick={() => (stopPull.current = true)}>
                      Anhalten
                    </button>
                  </>
                ) : (
                  <button type="button" className="secondary" onClick={() => void pullNow()}>
                    {pull.cursor ? "Neue jetzt holen" : "Jetzt alle holen"}
                  </button>
                )}
              </div>
            )}
          </div>
          <details>
            <summary>
              <strong>Empfang von n8n oder anderen Diensten</strong>
            </summary>
            <ol className="small">
              <li>
                Im Cloudflare-Dashboard beim Worker <code>pv-mail-public</code> unter Einstellungen → Variablen und Geheimnisse ein Geheimnis{" "}
                <code>MASTR_UPLOAD_KEY</code> anlegen (langer Zufallswert, mindestens 16 Zeichen).
              </li>
              <li>
                In n8n einen Knoten „HTTP Request“: Methode <code>POST</code>, URL <code>{pull.webhookUrl ?? "https://<öffentliche Adresse>/webhooks/mastr/registration"}</code>
              </li>
              <li>
                Header <code>x-mastr-key</code> = derselbe Wert (in n8n als Zugangsdaten „Header Auth“ speichern).
              </li>
              <li>
                Body: „n8n Binary File“ (die PDF, Content-Type <code>application/pdf</code>) oder „Form-Data“ mit der Datei als Feld.
              </li>
            </ol>
            <p className="hint">
              Antwort: MaStR-Nummer und Ergebnis (zugeordnet, zu prüfen, kein Kontakt) – ohne Namen oder Anschrift. Die PDF wird nicht gespeichert. Die PDF bitte
              nicht über einen KI-Baustein laufen lassen (Personendaten).
            </p>
          </details>
        </div>
      )}
      {log.length > 0 && (
        <ul className="plain small pdf-log">
          {log.map((l, i) => (
            <li key={i} className={l.kind}>
              {l.kind === "ok" ? "✓" : l.kind === "warn" ? "!" : "✕"} <span className="muted">{l.file}:</span> {l.text}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="msg error">{error}</p>}

      {list && Object.values(list.counts).some(Boolean) && (
        <>
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
                {t.label} ({num.format(list.counts[t.key] ?? 0)})
              </button>
            ))}
          </div>
          {!shown.length ? (
            <p className="muted">Keine Einträge.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Bestätigung</th>
                    <th>Kontakt</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.see}>
                      <td>
                        <strong>{r.operatorName ?? "(ohne Namen)"}</strong>
                        <div className="small muted">{[r.street, [r.plz, r.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}</div>
                        <div className="small muted">
                          {r.see}
                          {r.abr && ` · ${r.abr}`} · {unitSummary(r)}
                        </div>
                      </td>
                      <td>
                        {r.contact && (
                          <>
                            <button type="button" className="linklike" onClick={() => setOpen(r.contact!.id)}>
                              {r.contact.name}
                            </button>
                            <div className="small muted">{REASON[r.reason ?? ""] ?? r.reason}</div>
                          </>
                        )}
                        {r.state !== "linked" && r.candidates.length > 0 && (
                          <ul className="plain">
                            {r.candidates.map((c) => (
                              <li key={c.id}>
                                <button type="button" className="linklike" onClick={() => setOpen(c.id)}>
                                  {c.name}
                                </button>
                                <span className="small muted"> · {[c.street, c.city].filter(Boolean).join(", ")}</span>{" "}
                                <button type="button" className="linklike small" disabled={busy === r.see} onClick={() => void link(r.see, c.id)}>
                                  Zuordnen
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {searchFor === r.see && (
                          <ContactSearch
                            initial={r.operatorName ?? ""}
                            onPick={(id) => {
                              setSearchFor(null);
                              void link(r.see, id);
                            }}
                            onCancel={() => setSearchFor(null)}
                          />
                        )}
                      </td>
                      <td className="small" style={{ whiteSpace: "nowrap" }}>
                        {r.state === "linked" || r.state === "ignored" ? (
                          <>
                            {r.state === "ignored" && (
                              <div>
                                <button type="button" className="linklike" disabled={busy === r.see} onClick={() => void ignore(r.see, false)}>
                                  Wieder prüfen
                                </button>
                              </div>
                            )}
                            <div>
                              <button type="button" className="linklike" disabled={busy === r.see} onClick={() => void remove(r.see)}>
                                Aus Liste entfernen
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              <button type="button" className="linklike" onClick={() => setSearchFor(r.see)}>
                                Kontakt suchen …
                              </button>
                            </div>
                            <div>
                              <button type="button" className="linklike" disabled={busy === r.see} onClick={() => void ignore(r.see, true)}>
                                Ignorieren
                              </button>
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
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
