import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "../api";
import { AB_LIMITS, AB_METRIC_LABEL, WEEKDAY_LONG, describeSlot, nextSlotDate, type AbConfig, type AbState, type SendTimeRecommendation } from "@pv/shared";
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
  ab_config?: AbConfig | null;
  ab_state?: AbState | null;
}

const base = (id: string) => `/api/admin/campaigns/${encodeURIComponent(id)}`;
export const sendApi = {
  send: (id: string, scheduledAt: string | null, ab?: Pick<AbConfig, "percent" | "hours" | "metric"> | null) =>
    request<{ status: string; recipients?: number; scheduledAt?: string; error?: string }>(`${base(id)}/send`, {
      method: "POST",
      body: JSON.stringify({ ...(scheduledAt ? { scheduledAt } : {}), ...(ab ? { ab } : {}) }),
    }),
  sendTime: () => request<SendTimeRecommendation>(`/api/admin/campaigns/send-time`),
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
  ab_subject_missing: "Für den A/B-Test fehlt Betreff B.",
  ab_same_subject: "Betreff B ist gleich Betreff A.",
  ab_too_few: `Für einen A/B-Test braucht es mindestens ${AB_LIMITS.minRecipients} Empfänger. Bitte das Häkchen „Zwei Betreffzeilen testen“ entfernen.`,
  not_testing: "Der A/B-Test ist bereits entschieden.",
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
  ab,
  setAb,
  hints,
  ensureSaved,
  onClose,
  onDone,
}: {
  campaignId: string;
  subject: string;
  ab: AbConfig | null;
  setAb: (v: AbConfig) => void;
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

  const [sendTime, setSendTime] = useState<SendTimeRecommendation | null>(null);

  useEffect(() => {
    segmentsApi.campaignRecipients(campaignId).then(setRecipients).catch((e: unknown) => setError(errText(e)));
    // Empfehlung ist nur ein Hinweis – Fehler beim Laden stören den Versand nicht.
    sendApi.sendTime().then(setSendTime).catch(() => undefined);
  }, [campaignId]);

  function planFor(slot: { weekday: number; hour: number }) {
    setMode("later");
    setWhen(localInput(nextSlotDate(slot, new Date())));
  }

  const group = recipients ? Math.max(1, Math.floor((recipients.count * (ab?.percent ?? 0)) / 200)) : 0;
  const abTooFew = !!ab && !!recipients && recipients.count < AB_LIMITS.minRecipients;
  const blocking = hints.filter((h) => h.startsWith("Betreff") || h.startsWith("Fußzeile"));
  const whenDate = new Date(when);
  const whenValid = mode === "now" || (!Number.isNaN(whenDate.getTime()) && whenDate.getTime() > Date.now());

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (!(await ensureSaved())) return;
      const r = await sendApi.send(campaignId, mode === "later" ? whenDate.toISOString() : null, ab ? { percent: ab.percent, hours: ab.hours, metric: ab.metric } : null);
      onDone(
        r.status === "scheduled"
          ? `Geplant für ${fmtBerlin(r.scheduledAt ?? null)}.`
          : r.status === "start_delayed"
            ? "Versand wird in Kürze gestartet."
            : ab
              ? `A/B-Test gestartet: je ${nf.format(group)} Empfänger bekommen Betreff A bzw. B, die übrigen folgen nach ${ab.hours} Std.`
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
              <th style={{ width: 120 }}>{ab ? "Betreff A" : "Betreff"}</th>
              <td>{subject || <span className="muted">–</span>}</td>
            </tr>
            {ab && (
              <tr>
                <th>Betreff B</th>
                <td>{ab.subjectB || <span className="muted">–</span>}</td>
              </tr>
            )}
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

        {sendTime && <SendTimeHint rec={sendTime} whenValue={mode === "later" ? when : null} onPick={planFor} />}

        {ab && (
          <div className="ab-send">
            <div className="sfield-label">A/B-Test</div>
            <div className="ab-send-grid">
              <label>
                Testgruppe
                <select value={ab.percent} onChange={(e) => setAb({ ...ab, percent: Number(e.target.value) })}>
                  {[10, 20, 30, 40, 50].map((p) => (
                    <option key={p} value={p}>
                      {p} %
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Testdauer
                <select value={ab.hours} onChange={(e) => setAb({ ...ab, hours: Number(e.target.value) })}>
                  {[1, 2, 4, 8, 12, 24, 48].map((h) => (
                    <option key={h} value={h}>
                      {h} Std.
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Gewinner nach
                <select value={ab.metric} onChange={(e) => setAb({ ...ab, metric: e.target.value === "opens" ? "opens" : "clicks" })}>
                  <option value="clicks">Klicks</option>
                  <option value="opens">Öffnungen</option>
                </select>
              </label>
            </div>
            {recipients && !abTooFew && (
              <p className="hint">
                Je <strong>{nf.format(group)}</strong> Empfänger ({ab.percent / 2} %) bekommen Betreff A bzw. B (zufällig gewählt). Nach {ab.hours} Std. geht der Betreff mit der höheren{" "}
                {AB_METRIC_LABEL[ab.metric]} an die übrigen {nf.format(Math.max(0, recipients.count - 2 * group))}. Liegt B nicht mindestens 1 Prozentpunkt vorn, bleibt es bei A.
                {ab.metric === "opens" ? " Öffnungen sind wegen Apple Mail ungenauer als Klicks." : " Klicks sind die verlässlichste Kennzahl."}
              </p>
            )}
            {abTooFew && <p className="msg error small">{ERRORS.ab_too_few}</p>}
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
          <button type="button" onClick={() => void go()} disabled={busy || !checked || !recipients?.count || blocking.length > 0 || !whenValid || abTooFew}>
            {busy
              ? "Bitte warten …"
              : mode === "now"
                ? ab
                  ? "A/B-Test jetzt starten"
                  : `Jetzt an ${recipients ? nf.format(recipients.count) : "…"} Empfänger senden`
                : "Versand planen"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Vorschlag für die Versandzeit aus der Auswertung (Öffnungen/Klicks je Wochentag und Uhrzeit). */
function SendTimeHint({ rec, whenValue, onPick }: { rec: SendTimeRecommendation; whenValue: string | null; onPick: (slot: { weekday: number; hour: number }) => void }) {
  const [open, setOpen] = useState(false);
  const best = rec.slots[0];
  if (!best) return null;
  const chosen = whenValue ? new Date(whenValue) : null;
  const isChosen = (s: { weekday: number; hour: number }) =>
    !!chosen && !Number.isNaN(chosen.getTime()) && (chosen.getDay() + 6) % 7 === s.weekday && chosen.getHours() === s.hour && chosen.getMinutes() === 0;
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const fmtDay = (s: { weekday: number; hour: number }) =>
    nextSlotDate(s, new Date()).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="sendtime">
      <div className="sendtime-head">
        <span aria-hidden>🕘</span>
        <div style={{ flex: 1 }}>
          <strong>Empfohlene Versandzeit: {describeSlot(best)}</strong>
          <div className="hint" style={{ margin: 0 }}>
            {rec.basis === "own"
              ? `Hier haben Ihre Empfänger in den letzten 180 Tagen am meisten geöffnet und geklickt (${pct(best.share)} aller Reaktionen zwischen 6 und 22 Uhr).`
              : `Allgemeiner Erfahrungswert – für eine eigene Empfehlung fehlen noch Daten (bisher ${rec.campaigns} gemessene${rec.campaigns === 1 ? "r" : ""} Newsletter, ${nf.format(rec.opens)} Öffnungen, ${nf.format(rec.clicks)} Klicks).`}
          </div>
        </div>
      </div>
      <div className="sendtime-slots">
        {rec.slots.map((s, i) => (
          <button key={`${s.weekday}-${s.hour}`} type="button" className={`secondary${isChosen(s) ? " on" : ""}`} onClick={() => onPick(s)} title={`Für ${fmtDay(s)} Uhr planen`}>
            {i === 0 ? "★ " : ""}
            {describeSlot(s, false)}
            {rec.basis === "own" ? ` · ${pct(s.share)}` : ""}
            <span className="sendtime-date">{fmtDay(s)}</span>
          </button>
        ))}
      </div>
      {rec.biased && rec.usualSlot && (
        <p className="hint" style={{ marginBottom: 0 }}>
          Hinweis: Die meisten bisherigen Newsletter gingen {WEEKDAY_LONG[rec.usualSlot.weekday]} zwischen {rec.usualSlot.hour} und {rec.usualSlot.hour + 3} Uhr raus. Viele lesen
          direkt nach dem Eingang – die Empfehlung spiegelt deshalb vor allem diese Zeit. Probieren Sie ruhig einmal einen anderen Tag, dann wird sie genauer.
        </p>
      )}
      <button type="button" className="linklike" onClick={() => setOpen(!open)}>
        {open ? "Weniger" : "Wie wird das berechnet?"}
      </button>
      {open && (
        <p className="hint" style={{ marginBottom: 0 }}>
          Gezählt werden echte Öffnungen und Klicks der letzten 180 Tage nach Wochentag und Uhrzeit (deutsche Zeit) – ohne automatische Öffnungen durch Apple Mail und
          ohne Klicks von Virenscannern. Ein Klick zählt dreifach, weil er verlässlicher ist. Bewertet werden 3-Stunden-Fenster zwischen 6 und 22 Uhr; vorgeschlagen wird der
          Beginn des Fensters, damit die Mail zur aktivsten Zeit im Postfach liegt. Ein Klick auf einen Vorschlag stellt „Später senden“ auf den nächsten passenden Termin.
        </p>
      )}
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
          {c.ab_state?.phase === "testing" && (
            <p className="msg warn small">
              <strong>A/B-Test läuft</strong> bis {fmtBerlin(c.ab_state.decideAt)}. Verschickt wird zunächst nur an die Testgruppe; die übrigen{" "}
              {nf.format(Math.max(0, (c.recipients_total ?? 0) - p.total))} Empfänger folgen mit dem besseren Betreff.
            </p>
          )}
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
