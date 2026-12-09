import { HUBSPOT_DOI_CONFIRMED, HUBSPOT_MARKED_CONFIRMED, parseHubspotCsv, type HubspotParseResult, type HubspotRow } from "@pv/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { importApi, type ImportAction, type ImportHistoryItem, type ImportRowResult } from "./api";

const CHUNK = 100;
const num = new Intl.NumberFormat("de-DE");
const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });

/** Reihenfolge und Erklärung der Ergebnisse. */
const ACTIONS: { action: ImportAction; label: string; help: string; cls: string }[] = [
  { action: "subscribe_new", label: "Neu angelegt + angemeldet", help: "Double-Opt-in in HubSpot (bzw. externer Nachweis), noch nicht bei uns.", cls: "ok" },
  { action: "subscribe_existing", label: "Vorhanden (z. B. aus Photovate) + angemeldet", help: "Double-Opt-in in HubSpot (bzw. externer Nachweis); Stammdaten aus Photovate bleiben.", cls: "ok" },
  { action: "already_subscribed", label: "Bereits angemeldet", help: "Schon aus einem früheren Import übernommen – keine Änderung.", cls: "neutral" },
  { action: "unsubscribe", label: "Abgemeldet → Sperrliste", help: "In HubSpot abgemeldet oder Werbe-Mails abgelehnt.", cls: "warn" },
  { action: "bounce", label: "Unzustellbar → Sperrliste", help: "Hardbounce, Quarantäne oder ungültige Adresse in HubSpot.", cls: "warn" },
  { action: "blocked", label: "Gesperrt – bleibt gesperrt", help: "Bei uns abgemeldet, unzustellbar oder auf der Sperrliste.", cls: "error" },
  { action: "no_consent_skipped", label: "Ohne DOI-Nachweis – nicht übernommen", help: "Z. B. „Customer marked confirmed“ oder leer.", cls: "neutral" },
  { action: "no_consent_new", label: "Ohne DOI-Nachweis – angelegt, keine Einwilligung", help: "Erhält keinen Newsletter.", cls: "neutral" },
  { action: "no_consent_existing", label: "Ohne DOI-Nachweis – vorhanden, unverändert", help: "Nur HubSpot-Kennung ergänzt; keine Einwilligung.", cls: "neutral" },
];

type Phase = "idle" | "previewing" | "previewed" | "importing" | "done";

export function ImportPage() {
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<HubspotParseResult | null>(null);
  const [includeNoConsent, setIncludeNoConsent] = useState(false);
  const [useExternal, setUseExternal] = useState(false);
  const [evidence, setEvidence] = useState("");
  const evidenceOk = !useExternal || evidence.trim().length >= 10;
  const options = { includeNoConsent, externalEvidence: useExternal ? evidence.trim() : null };
  const resetPreview = () => {
    setResults([]);
    setPhase("idle");
  };
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<ImportRowResult[]>([]);
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ImportHistoryItem[]>([]);

  const loadHistory = useCallback(() => {
    importApi
      .history()
      .then((h) => setHistory(h.items))
      .catch(() => undefined);
  }, []);
  useEffect(loadHistory, [loadHistory]);

  async function onFile(file: File | undefined) {
    setError(null);
    setResults([]);
    setPhase("idle");
    setParsed(null);
    if (!file) return;
    setFileName(file.name);
    try {
      setParsed(parseHubspotCsv(await file.text()));
    } catch (e) {
      setError(`Datei konnte nicht gelesen werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const byStatus = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of parsed?.rows ?? []) m.set(r.confirmationStatus ?? "(leer)", (m.get(r.confirmationStatus ?? "(leer)") ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [parsed]);

  async function runChunks(send: (rows: HubspotRow[]) => Promise<{ results: ImportRowResult[]; failed?: number }>) {
    const rows = parsed!.rows;
    const all: ImportRowResult[] = [];
    let failedRows = 0;
    setProgress(0);
    for (let i = 0; i < rows.length; i += CHUNK) {
      const res = await send(rows.slice(i, i + CHUNK));
      all.push(...res.results);
      failedRows += res.failed ?? 0;
      setProgress(Math.min(rows.length, i + CHUNK));
    }
    setResults(all);
    setFailed(failedRows);
  }

  async function preview() {
    setError(null);
    setPhase("previewing");
    try {
      await runChunks((rows) => importApi.preview(rows, options));
      setPhase("previewed");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("idle");
    }
  }

  async function runImport() {
    const subscribe = (counts.subscribe_new ?? 0) + (counts.subscribe_existing ?? 0);
    const ok = window.confirm(
      `Import jetzt ausführen?\n\n` +
        `${num.format(subscribe)} Kontakte werden als angemeldet übernommen (mit Einwilligungs-Protokoll).\n` +
        (useExternal ? `Darunter alle Kontakte ohne Double-Opt-in in HubSpot – Nachweis: „${evidence.trim()}“.\n` : "") +
        `${num.format((counts.unsubscribe ?? 0) + (counts.bounce ?? 0))} Adressen kommen auf die Sperrliste.\n\n` +
        `Es werden keine E-Mails verschickt.`,
    );
    if (!ok) return;
    setError(null);
    setPhase("importing");
    let importId: string | null = null;
    try {
      importId = (await importApi.start(fileName, parsed!.rows.length, options)).importId;
      const id = importId;
      await runChunks((rows) => importApi.commit(id, rows));
      await importApi.finish(id);
      setPhase("done");
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : String(e)} – Der Import wurde unterbrochen. Bereits übernommene Zeilen bleiben erhalten; ` +
          `einfach die Vorschau neu berechnen und erneut importieren (nichts wird doppelt angelegt).`,
      );
      if (importId) await importApi.finish(importId, true).catch(() => undefined);
      setPhase("previewed");
    } finally {
      loadHistory();
    }
  }

  const counts = useMemo(() => {
    const c: Partial<Record<ImportAction, number>> = {};
    for (const r of results) c[r.action] = (c[r.action] ?? 0) + 1;
    return c;
  }, [results]);

  const rowByLine = useMemo(() => new Map((parsed?.rows ?? []).map((r) => [r.line, r])), [parsed]);
  const busy = phase === "previewing" || phase === "importing";
  const total = parsed?.rows.length ?? 0;

  return (
    <>
      <h1>HubSpot-Import</h1>
      <p className="muted">
        Übernimmt Newsletter-Abonnenten aus einem HubSpot-Export. Angemeldet wird nur, wer in HubSpot selbst den
        Bestätigungslink geklickt hat („{HUBSPOT_DOI_CONFIRMED}“) – oder, wenn du es unten ankreuzt, alle übrigen Kontakte mit einem dokumentierten Nachweis außerhalb von HubSpot. Die Datei wird in diesem Browser gelesen; an den Server gehen
        nur die benötigten Felder.
      </p>

      <section className="card">
        <h2>1. Datei wählen</h2>
        <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => void onFile(e.target.files?.[0])} aria-label="CSV-Datei" />
        <p className="hint">
          HubSpot → Kontakte → Ansicht „Marketingkontakte“ → Exportieren → CSV, „Alle Eigenschaften“. Die Spaltennamen müssen
          englisch sein.
        </p>
        {parsed && parsed.missingColumns.length > 0 && (
          <p className="msg error">
            In der Datei fehlen Pflichtspalten: {parsed.missingColumns.join(", ")}. Bitte mit „Alle Eigenschaften“ und englischen
            Spaltennamen exportieren.
          </p>
        )}
        {parsed && parsed.missingColumns.length === 0 && (
          <>
            <p>
              <strong>{num.format(parsed.total)}</strong> Zeilen gelesen: {num.format(total)} mit gültiger E-Mail
              {parsed.invalid.length > 0 && `, ${num.format(parsed.invalid.length)} ohne/mit ungültiger E-Mail (werden übersprungen)`}
              {parsed.duplicates.length > 0 && `, ${num.format(parsed.duplicates.length)} doppelte E-Mail (nur die erste zählt)`}.
            </p>
            <table className="compact">
              <thead>
                <tr>
                  <th>Marketing email confirmation status</th>
                  <th>Anzahl</th>
                </tr>
              </thead>
              <tbody>
                {byStatus.map(([status, n]) => (
                  <tr key={status}>
                    <td>
                      {status}
                      {status === HUBSPOT_DOI_CONFIRMED ? (
                        <span className="badge ok own">DOI-Nachweis</span>
                      ) : useExternal ? (
                        <span className="badge ok own">Nachweis extern</span>
                      ) : (
                        <span className="badge neutral own">kein Nachweis</span>
                      )}
                    </td>
                    <td>{num.format(n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {error && <p className="msg error">{error}</p>}
      </section>

      {parsed && parsed.missingColumns.length === 0 && total > 0 && (
        <section className="card">
          <h2>2. Vorschau</h2>
          <label className="check">
            <input type="checkbox" checked={useExternal} disabled={busy} onChange={(e) => { setUseExternal(e.target.checked); resetPreview(); }} />
            <span>
              Alle übrigen Kontakte der Datei ebenfalls anmelden („{HUBSPOT_MARKED_CONFIRMED}“ und ohne Status) – die
              Einwilligung ist durch einen Nachweis außerhalb von HubSpot belegt. Gilt für alle auf einmal; Abmeldungen,
              Bounces und die Sperrliste bleiben ausgenommen.
            </span>
          </label>
          {useExternal && (
            <div className="evidence">
              <label htmlFor="evidence">Welcher Nachweis liegt vor und wo ist er abgelegt? (Pflicht, wird zu jeder Anmeldung gespeichert)</label>
              <textarea
                id="evidence"
                rows={3}
                maxLength={500}
                disabled={busy}
                placeholder="z. B. „Anmeldung über Newsletter-Formular der Website mit Häkchen, 2021–2024; Formulareinträge in HubSpot“"
                value={evidence}
                onChange={(e) => { setEvidence(e.target.value); resetPreview(); }}
              />
              <p className="hint">
                Bitte nur ankreuzen, wenn ihr die Einwilligung für diese Kontakte im Streitfall vorlegen könnt (DSGVO Art. 7 Abs. 1).
                Abmeldungen und Bounces aus HubSpot gehen weiterhin auf die Sperrliste.
              </p>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={includeNoConsent} disabled={busy} onChange={(e) => { setIncludeNoConsent(e.target.checked); resetPreview(); }} />
            Kontakte ohne DOI-Nachweis trotzdem anlegen (ohne Einwilligung – sie erhalten keinen Newsletter)
          </label>
          <div className="row">
            <button type="button" disabled={busy || !evidenceOk} onClick={() => void preview()}>
              {phase === "previewing" ? "Berechne …" : "Vorschau berechnen"}
            </button>
          </div>
          <p className="hint">Die Vorschau speichert nichts.</p>
          {busy && <Progress done={progress} total={total} label={phase === "importing" ? "Importiere" : "Prüfe"} />}

          {results.length > 0 && !busy && (
            <>
              <table>
                <thead>
                  <tr>
                    <th>{phase === "done" ? "Ergebnis" : "Geplant"}</th>
                    <th>Anzahl</th>
                  </tr>
                </thead>
                <tbody>
                  {ACTIONS.filter((a) => (counts[a.action] ?? 0) > 0).map((a) => (
                    <tr key={a.action}>
                      <td>
                        <span className={`badge ${a.cls}`}>{a.label}</span>
                        <div className="small muted">{a.help}</div>
                      </td>
                      <td>{num.format(counts[a.action] ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Details results={results} rowByLine={rowByLine} />
            </>
          )}
        </section>
      )}

      {(phase === "previewed" || phase === "importing" || phase === "done") && (
        <section className="card">
          <h2>3. Importieren</h2>
          {phase === "done" ? (
            <p className={`msg ${failed > 0 ? "warn" : "ok"}`}>
              Import abgeschlossen. {failed > 0 ? `${num.format(failed)} Zeilen konnten nicht gespeichert werden – bitte erneut importieren.` : "Alle Zeilen übernommen."}
            </p>
          ) : (
            <>
              <p>
                Es werden <strong>keine E-Mails verschickt</strong>. Jede Anmeldung wird mit Herkunft HubSpot, Art des Nachweises
                (Double-Opt-in bzw. dein externer Nachweis), deinem Namen und den HubSpot-Angaben protokolliert. Ein erneuter Import derselben Datei legt nichts doppelt an.
              </p>
              <button type="button" disabled={busy || !evidenceOk} onClick={() => void runImport()}>
                {phase === "importing" ? "Importiere …" : "Jetzt importieren"}
              </button>
            </>
          )}
        </section>
      )}

      {history.length > 0 && (
        <section className="card">
          <h2>Bisherige Importe</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Start</th>
                  <th>Datei</th>
                  <th>Status</th>
                  <th>Angemeldet</th>
                  <th>Sperrliste</th>
                  <th>Von</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="nowrap">{dateFmt.format(new Date(h.started_at))}</td>
                    <td className="small">
                      {h.fileName ?? "–"}
                      {h.externalEvidence && <div className="muted" title={h.externalEvidence}>mit externem Nachweis</div>}
                    </td>
                    <td>
                      <span className={`badge ${h.status === "success" ? "ok" : h.status === "running" ? "neutral" : "warn"}`}>
                        {{ success: "erfolgreich", partial: "mit Fehlern", failed: "abgebrochen", running: "läuft" }[h.status]}
                      </span>
                    </td>
                    <td>{num.format((h.counts.subscribe_new ?? 0) + (h.counts.subscribe_existing ?? 0))}</td>
                    <td>{num.format((h.counts.unsubscribe ?? 0) + (h.counts.bounce ?? 0))}</td>
                    <td className="small muted">{h.triggered_by?.replace(/^admin:/, "") ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="msg neutral-box">
      <p>
        {label} … {num.format(done)} von {num.format(total)} ({pct} %). Bitte die Seite offen lassen.
      </p>
      <div className="progress">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Einzelne Zeilen für die Fälle, die man sich ansehen sollte. */
function Details({ results, rowByLine }: { results: ImportRowResult[]; rowByLine: Map<number, HubspotRow> }) {
  const [show, setShow] = useState<ImportAction | "">("");
  const interesting = ACTIONS.filter((a) => ["blocked", "unsubscribe", "bounce", "no_consent_skipped", "no_consent_new", "subscribe_existing"].includes(a.action))
    .map((a) => ({ ...a, n: results.filter((r) => r.action === a.action).length }))
    .filter((a) => a.n > 0);
  if (!interesting.length) return null;
  const list = show ? results.filter((r) => r.action === show).slice(0, 300) : [];
  return (
    <div className="details">
      <div className="row wrap">
        <span className="small muted">Einzelne Zeilen ansehen:</span>
        {interesting.map((a) => (
          <button key={a.action} type="button" className={`secondary ${show === a.action ? "active" : ""}`} onClick={() => setShow(show === a.action ? "" : a.action)}>
            {a.label} ({num.format(a.n)})
          </button>
        ))}
      </div>
      {list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Zeile</th>
                <th>E-Mail</th>
                <th>Name</th>
                <th>Bestätigungsstatus</th>
                <th>Hinweis</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const row = rowByLine.get(r.line);
                return (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td className="address">{row?.email}</td>
                    <td>{[row?.firstName, row?.lastName].filter(Boolean).join(" ") || "–"}</td>
                    <td className="small">{row?.confirmationStatus ?? "(leer)"}</td>
                    <td className="small muted">{r.note ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {results.filter((r) => r.action === show).length > 300 && <p className="hint">Nur die ersten 300 Zeilen angezeigt.</p>}
        </div>
      )}
    </div>
  );
}
