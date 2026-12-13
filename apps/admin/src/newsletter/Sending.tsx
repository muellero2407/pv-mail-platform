import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "../api";
import { segmentsApi } from "./api";

export interface Progress {
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  suppressed: number;
  bounced: number;
  complained: number;
  failed: number;
}

export interface SendCampaign {
  id: string;
  status: "draft" | "scheduled" | "sending" | "sent" | "paused" | "cancelled";
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  recipients_total: number | null;
  scheduled_by: string | null;
  send_error: string | null;
}

const base = (id: string) => `/api/admin/campaigns/${encodeURIComponent(id)}`;
export const sendApi = {
  send: (id: string, scheduledAt: string | null) =>
    request<{ status: string; recipients?: number; scheduledAt?: string; error?: string }>(`${base(id)}/send`, {
      method: "POST",
      body: JSON.stringify(scheduledAt ? { scheduledAt } : {}),
    }),
  progress: (id: string) => request<{ campaign: SendCampaign; progress: Progress }>(`${base(id)}/progress`),
  action: (id: string, action: "unschedule" | "pause" | "resume" | "cancel") => request<{ ok: true }>(`${base(id)}/${action}`, { method: "POST", body: "{}" }),
};

const ERRORS: Record<string, string> = {
  queue_not_configured: "Die Versand-Warteschlange ist noch nicht eingerichtet.",
  address_missing: "In der Fußzeile fehlt noch die Anschrift (Markenvorlage). Bitte eintragen, dann den Newsletter speichern.",
  no_recipients: "Die gewählte Zielgruppe hat zurzeit keine Empfänger.",
  subject_missing: "Bitte einen Betreff eintragen und speichern.",
  not_saved: "Bitte den Newsletter zuerst speichern.",
  invalid_schedule: "Der Zeitpunkt ist ungültig.",
  schedule_too_far: "Höchstens 60 Tage im Voraus planen.",
  segment_too_complex: "Die Zielgruppe ist zu komplex.",
  not_editable: "Dieser Newsletter ist kein Entwurf mehr.",
  not_cancellable: "Kann nicht mehr abgebrochen werden.",
  not_paused: "Der Versand ist nicht pausiert.",
  not_sending: "Der Versand läuft gerade nicht.",
  not_scheduled: "Der Newsletter ist nicht (mehr) geplant.",
};
const errText = (e: unknown) => (e instanceof ApiError ? ERRORS[e.message] ?? e.message : String(e));
const nf = new Intl.NumberFormat("de-DE");
export const fmtBerlin = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" }) + " Uhr" : "–";

/** Wert für <input type="datetime-local"> (lokale Zeit des Browsers). */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Bestätigungsfenster vor dem Versand. */
export function SendDialog({
  campaignId,
  subject,
  hints,
  ensureSaved,
  onClose,
  onDone,
}: {
  campaignId: string;
  subject: string;
  hints: string[];
  ensureSaved: () => Promise<boolean>;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [recipients, setRecipients] = useState<{ segment: { name: string } | null; count: number } | null>(null);
  const [mode, setMode] = useState<"now" | "later">("now");
  const tomorrow9 = new Date();
  tomorrow9.setDate(tomorrow9.getDate() + 1);
  tomorrow9.setHours(9, 0, 0, 0);
  const [when, setWhen] = useState(localInput(tomorrow9));
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    segmentsApi.campaignRecipients(campaignId).then(setRecipients).catch((e: unknown) => setError(errText(e)));
  }, [campaignId]);

  const blocking = hints.filter((h) => h.startsWith("Betreff") || h.startsWith("Fußzeile"));
  const whenDate = new Date(when);
  const whenValid = mode === "now" || (!Number.isNaN(whenDate.getTime()) && whenDate.getTime() > Date.now());

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (!(await ensureSaved())) return;
      const r = await sendApi.send(campaignId, mode === "later" ? whenDate.toISOString() : null);
      onDone(
        r.status === "scheduled"
          ? `Geplant für ${fmtBerlin(r.scheduledAt ?? null)}.`
          : r.status === "start_delayed"
            ? "Versand wird in Kürze gestartet."
            : `Versand gestartet an ${nf.format(r.recipients ?? 0)} Empfänger.`,
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(560px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Newsletter versenden</h2>
        <table className="compact" style={{ width: "100%", marginBottom: 12 }}>
          <tbody>
            <tr>
              <th style={{ width: 120 }}>Betreff</th>
              <td>{subject || <span className="muted">–</span>}</td>
            </tr>
            <tr>
              <th>Empfänger</th>
              <td>
                {recipients ? (
                  <>
                    <strong>{nf.format(recipients.count)}</strong> · {recipients.segment ? `Zielgruppe „${recipients.segment.name}“` : "alle Abonnenten"}
                  </>
                ) : (
                  "Zähle …"
                )}
              </td>
            </tr>
          </tbody>
        </table>

        <div className="seg" style={{ marginBottom: 10 }}>
          <button type="button" className={mode === "now" ? "on" : ""} onClick={() => setMode("now")}>Jetzt senden</button>
          <button type="button" className={mode === "later" ? "on" : ""} onClick={() => setMode("later")}>Später senden</button>
        </div>
        {mode === "later" && (
          <div className="sfield">
            <div className="sfield-label">Zeitpunkt</div>
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            {!whenValid && <div className="hint" style={{ color: "#b91c1c" }}>Bitte einen Zeitpunkt in der Zukunft wählen.</div>}
          </div>
        )}

        {blocking.length > 0 && (
          <ul className="msg error nl-hints">
            {blocking.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        )}
        <label className="check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>Ich habe die Testmail geprüft (Inhalt, Links, Bilder, Darstellung am Handy).</span>
        </label>
        <p className="hint">
          Es erhalten nur Kontakte mit bestätigter Einwilligung, die nicht auf der Sperrliste stehen – geprüft wird beim Versand jeder einzelnen Mail. Nach dem Start lässt sich der
          Newsletter nicht mehr ändern, der Versand aber pausieren oder abbrechen.
        </p>
        {error && <p className="msg error">{error}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="button" onClick={() => void go()} disabled={busy || !checked || !recipients?.count || blocking.length > 0 || !whenValid}>
            {busy
              ? "Bitte warten …"
              : mode === "now"
                ? `Jetzt an ${recipients ? nf.format(recipients.count) : "…"} Empfänger senden`
                : "Versand planen"}
          </button>
        </div>
      </div>
    </div>
  );
}

const STATUS: Record<SendCampaign["status"], string> = {
  draft: "Entwurf",
  scheduled: "geplant",
  sending: "wird versendet",
  sent: "versendet",
  paused: "pausiert",
  cancelled: "abgebrochen",
};

/** Versandstatus mit Fortschritt (ersetzt im Editor die Einstellungen, sobald der Newsletter kein Entwurf mehr ist). */
export function SendStatus({ campaignId, onChanged }: { campaignId: string; onChanged: () => void }) {
  const [data, setData] = useState<{ campaign: SendCampaign; progress: Progress } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    sendApi.progress(campaignId).then(setData).catch((e: unknown) => setError(errText(e)));
  }, [campaignId]);
  useEffect(() => {
    load();
  }, [load]);
  const status = data?.campaign.status;
  useEffect(() => {
    if (status !== "sending" && status !== "scheduled") return;
    const t = setInterval(load, status === "sending" ? 4000 : 30000);
    return () => clearInterval(t);
  }, [status, load]);

  async function act(action: "unschedule" | "pause" | "resume" | "cancel", confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    try {
      await sendApi.action(campaignId, action);
      load();
      onChanged();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p>{error ?? "Lade …"}</p>;
  const { campaign: c, progress: p } = data;
  const done = p.total - p.queued;
  const pct = p.total ? Math.round((done / p.total) * 100) : 0;
  return (
    <>
      <h3>Versand</h3>
      <p>
        <span className={`badge ${c.status === "sent" ? "ok" : c.status === "cancelled" ? "error" : "warn"}`}>{STATUS[c.status]}</span>
      </p>
      {c.status === "scheduled" && (
        <>
          <p>
            Geplant für <strong>{fmtBerlin(c.scheduled_at)}</strong>
            {c.scheduled_by && <span className="hint"> · von {c.scheduled_by}</span>}
          </p>
          <p className="hint">Die Empfänger werden erst zum Versandzeitpunkt ermittelt.</p>
          <button type="button" className="secondary" disabled={busy} onClick={() => void act("unschedule")}>
            Planung aufheben (zurück zum Entwurf)
          </button>
        </>
      )}
      {c.status !== "scheduled" && (
        <>
          <div className="progress" style={{ margin: "8px 0" }}>
            <div style={{ width: `${pct}%` }} />
          </div>
          <p className="small">
            <strong>{nf.format(done)}</strong> von {nf.format(p.total)} bearbeitet ({pct} %)
          </p>
          <ul className="plain small">
            <li>✔ verschickt: <strong>{nf.format(p.sent + p.delivered + p.bounced + p.complained)}</strong></li>
            {p.bounced > 0 && <li>↩ unzustellbar: {nf.format(p.bounced)}</li>}
            {p.complained > 0 && <li>⚠ als Spam gemeldet: {nf.format(p.complained)}</li>}
            <li>⊘ übersprungen (inzwischen abgemeldet/gesperrt): {nf.format(p.suppressed)}</li>
            {p.failed > 0 && <li>✖ fehlgeschlagen/abgebrochen: {nf.format(p.failed)}</li>}
            {p.queued > 0 && <li>⏳ wartend: {nf.format(p.queued)}</li>}
          </ul>
          <p className="hint">
            Gestartet: {fmtBerlin(c.started_at)}
            {c.finished_at && (
              <>
                <br />
                Beendet: {fmtBerlin(c.finished_at)}
              </>
            )}
          </p>
          <div className="row wrap">
            {c.status === "sending" && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void act("pause")}>
                ⏸ Pausieren
              </button>
            )}
            {c.status === "paused" && (
              <button type="button" disabled={busy} onClick={() => void act("resume")}>
                ▶ Fortsetzen
              </button>
            )}
            {(c.status === "sending" || c.status === "paused") && (
              <button type="button" className="secondary danger" disabled={busy} onClick={() => void act("cancel", "Versand endgültig abbrechen? Noch nicht verschickte Mails werden nicht mehr gesendet.")}>
                Abbrechen
              </button>
            )}
          </div>
        </>
      )}
      {c.send_error && <p className="msg warn small">Hinweis beim Start: {ERRORS[c.send_error] ?? c.send_error} – wird automatisch erneut versucht.</p>}
      {error && <p className="msg error small">{error}</p>}
    </>
  );
}
