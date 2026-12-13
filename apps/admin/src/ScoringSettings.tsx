import { useEffect, useState } from "react";
import { SCORE_RULE_LABEL, SCORE_RULES, type ScoreLevel, type ScoringSettings as Settings } from "@pv/shared";
import { request } from "./api";
import { ContactModal } from "./ContactsPage";
import { ScoreBadge } from "./ScoreBadge";

interface TopContact {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  city: string | null;
  status: string;
  score: number;
  score_level: ScoreLevel;
  score_hot_at: string | null;
  last_activity: string | null;
  has_deal: number;
}

interface ScoringData {
  settings: Settings;
  defaults: Settings;
  counts: { hot: number; warm: number };
  pending: number;
  catchingUp: string | null;
  top: TopContact[];
}

const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–");

/** Einstellungen → Lead-Scoring. */
export function ScoringSettings() {
  const [data, setData] = useState<ScoringData | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    request<ScoringData>("/api/admin/scoring")
      .then((d) => {
        setData(d);
        setS((cur) => cur ?? d.settings);
      })
      .catch(() => setMsg({ kind: "error", text: "Einstellungen konnten nicht geladen werden." }));
  useEffect(() => {
    void load();
  }, []);

  if (!data || !s) return <p>{msg?.text ?? "Lade …"}</p>;
  const dirty = JSON.stringify(s) !== JSON.stringify(data.settings);

  async function save(next: Settings) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ settings: Settings }>("/api/admin/scoring", { method: "PUT", body: JSON.stringify({ settings: next }) });
      setS(r.settings);
      setData((d) => (d ? { ...d, settings: r.settings } : d));
      setMsg({ kind: "ok", text: r.settings.enabled ? "Gespeichert. Die Punkte werden in den nächsten Minuten neu berechnet." : "Gespeichert." });
      void load();
    } catch {
      setMsg({ kind: "error", text: "Speichern fehlgeschlagen." });
    } finally {
      setBusy(false);
    }
  }

  const num = (v: string) => (v.trim() === "" || v === "-" ? 0 : Number(v));

  return (
    <>
      <h1>Lead-Scoring</h1>
      <p className="muted">
        Jeder Kontakt sammelt Punkte für seine Aktionen – Anfragen, echte Klicks in E-Mails, Interessen, Anmeldungen. Punkte zählen nur für einen
        Zeitraum und verfallen danach von selbst. Wer die Schwelle „heiß“ erreicht, ist ein guter Moment für den Vertrieb.
      </p>

      <section className="card">
        <label className="check-inline scoring-check">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
          <strong>Lead-Scoring eingeschaltet</strong>
        </label>
        {!data.settings.enabled && (
          <p className="hint">Beim ersten Einschalten werden die Aktionen der letzten {s.windowDays} Tage nachgeholt (dauert je nach Menge einige Minuten).</p>
        )}
        {data.catchingUp && <p className="hint">Nachholen läuft – Stand: {fmtDate(data.catchingUp)}.</p>}
        {data.pending > 0 && !data.catchingUp && <p className="hint">{data.pending} Kontakt(e) werden gerade neu berechnet …</p>}
      </section>

      <section className="card">
        <h2>Punkte je Aktion</h2>
        <table className="scoring-rules">
          <tbody>
            {SCORE_RULES.map((r) => (
              <tr key={r}>
                <td>
                  <strong>{SCORE_RULE_LABEL[r].label}</strong>
                  <div className="small muted">{SCORE_RULE_LABEL[r].hint}</div>
                </td>
                <td style={{ width: 110 }}>
                  <input
                    type="number"
                    min={-100}
                    max={100}
                    value={s.points[r]}
                    onChange={(e) => setS({ ...s, points: { ...s.points, [r]: num(e.target.value) } })}
                    aria-label={`Punkte für ${SCORE_RULE_LABEL[r].label}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="scoring-grid">
          <label>
            Punkte zählen (Tage)
            <input type="number" min={7} max={365} value={s.windowDays} onChange={(e) => setS({ ...s, windowDays: num(e.target.value) })} />
          </label>
          <label>
            „Warm“ ab Punkten
            <input type="number" min={1} max={1000} value={s.warm} onChange={(e) => setS({ ...s, warm: num(e.target.value) })} />
          </label>
          <label>
            „Heiß“ ab Punkten
            <input type="number" min={2} max={1000} value={s.hot} onChange={(e) => setS({ ...s, hot: num(e.target.value) })} />
          </label>
        </div>
        <label className="check-inline scoring-check">
          <input type="checkbox" checked={s.skipWithDeal} onChange={(e) => setS({ ...s, skipWithDeal: e.target.checked })} />
          Kontakte mit Projekt in Photovate nicht als „heiß“ melden (sind schon beim Vertrieb)
        </label>
        <p className="hint">
          Beispiel mit den Standardwerten: Anfrage (30) + Klick (5) + Interesse (10) = 45 Punkte → heiß. Geänderte Punktwerte gelten sofort auch für
          bisherige Aktionen.
        </p>
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <button type="button" onClick={() => void save(s)} disabled={!dirty || busy}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
          {dirty && (
            <button type="button" className="secondary" onClick={() => setS(data.settings)}>
              Verwerfen
            </button>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => setS({ ...data.defaults, enabled: s.enabled })}
            disabled={busy}
            title="Punktwerte und Schwellen auf Standard setzen (noch nicht gespeichert)"
          >
            Standardwerte
          </button>
          {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
        </div>
      </section>

      <section className="card">
        <h2>Benachrichtigung, wenn jemand heiß wird</h2>
        <p className="muted">
          Legen Sie unter <a href="#/automationen">Automationen</a> eine Automation mit dem Auslöser „Lead-Score: Kontakt wird heiß“ an und fügen Sie den
          Schritt „Team benachrichtigen“ hinzu. Die Mail enthält Name, Kontaktdaten und den aktuellen Score. Gemeldet werden nur neue Aktionen – nicht das
          Nachholen alter Daten und nicht das Ändern der Schwellen.
        </p>
        <p className="hint">Die Stufe (heiß/warm/kalt) steht außerdem in Zielgruppen und in Automations-Bedingungen zur Auswahl („Lead-Score-Stufe“).</p>
      </section>

      <section className="card">
        <h2>
          Höchste Scores{" "}
          <span className="small muted">
            · {data.counts.hot} heiß · {data.counts.warm} warm
          </span>
        </h2>
        {data.top.length === 0 ? (
          <p className="muted">{data.settings.enabled ? "Noch keine Punkte vergeben." : "Lead-Scoring ist ausgeschaltet."}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Score</th>
                <th>Kontakt</th>
                <th>Ort</th>
                <th>Letzte Aktion</th>
                <th>Photovate</th>
              </tr>
            </thead>
            <tbody>
              {data.top.map((t) => (
                <tr key={t.id}>
                  <td>
                    <ScoreBadge score={t.score} level={t.score_level} />
                  </td>
                  <td>
                    <button type="button" className="linklike" onClick={() => setOpen(t.id)}>
                      {[t.first_name, t.last_name].filter(Boolean).join(" ") || t.company || t.email || "(ohne Namen)"}
                    </button>
                    {t.email && <div className="small muted">{t.email}</div>}
                  </td>
                  <td>{t.city ?? "–"}</td>
                  <td>{fmtDate(t.last_activity)}</td>
                  <td>{t.has_deal ? "hat Projekt" : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {open && <ContactModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
