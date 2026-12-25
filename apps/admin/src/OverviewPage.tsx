import { useEffect, useState } from "react";
import { overviewApi, type Overview } from "./api";
import { fmtBerlin } from "./newsletter/Sending";

const num = new Intl.NumberFormat("de-DE");
const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10} %` : "–");

/** Startseite für das Team: wichtigste Zahlen und was als Nächstes ansteht. */
export function OverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    overviewApi
      .get()
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <>
      <div className="row" style={{ alignItems: "center" }}>
        <h1 style={{ flex: 1 }}>Übersicht</h1>
        <a className="button send-button" href="#/newsletter?neu=1">
          + Neuer Newsletter
        </a>
      </div>
      {error && <p className="msg error">Fehler: {error}</p>}
      {!data ? (
        !error && <p>Lade …</p>
      ) : (
        <>
          <div className="kpis">
            <a className="kpi" href="#/kontakte">
              <div className="kpi-value">{num.format(data.contacts.subscribed)}</div>
              <div className="kpi-label">Newsletter-Abonnenten</div>
              <div className={`kpi-sub ${data.last7Days.newSubscribers ? "" : "muted"}`}>
                +{num.format(data.last7Days.newSubscribers)} neu in 7 Tagen
                {data.last7Days.unsubscribed > 0 && ` · −${num.format(data.last7Days.unsubscribed)} abgemeldet`}
              </div>
            </a>
            <a className="kpi" href="#/leads">
              <div className="kpi-value">{num.format(data.last7Days.leads)}</div>
              <div className="kpi-label">Anfragen in 7 Tagen</div>
              <div className="kpi-sub muted">Website, Google, Meta</div>
            </a>
            {data.scoring?.enabled && (
              <a className="kpi" href="#/kontakte?score=hot">
                <div className="kpi-value">{num.format(data.scoring.hot)}</div>
                <div className="kpi-label">heiße Kontakte</div>
                <div className="kpi-sub muted">Lead-Score · {num.format(data.scoring.warm)} warm</div>
              </a>
            )}
            {data.survey && (
              <a className="kpi" href="#/einstellungen/zufriedenheit">
                <div className="kpi-value">{data.survey.nps === null ? "–" : `${data.survey.nps > 0 ? "+" : ""}${data.survey.nps}`}</div>
                <div className="kpi-label">Weiterempfehlung (NPS)</div>
                <div className="kpi-sub muted">
                  {num.format(data.survey.total)} Antworten in 90 Tagen{data.survey.detractors ? ` · ${num.format(data.survey.detractors)} kritisch` : ""}
                </div>
              </a>
            )}
            <a className="kpi" href="#/newsletter">
              <div className="kpi-value">{num.format(data.campaigns.drafts)}</div>
              <div className="kpi-label">Newsletter-Entwürfe</div>
              <div className="kpi-sub muted">
                {data.campaigns.scheduled.length ? `${data.campaigns.scheduled.length} geplant` : "keiner geplant"}
                {data.campaigns.sending ? ` · ${data.campaigns.sending} im Versand` : ""}
              </div>
            </a>
            <a className="kpi" href="#/kontakte">
              <div className="kpi-value">{num.format(data.contacts.pending)}</div>
              <div className="kpi-label">Bestätigung ausstehend</div>
              <div className="kpi-sub muted">Anmeldung, Link noch nicht geklickt</div>
            </a>
            <a className="kpi" href="#/kontakte/sperrliste">
              <div className="kpi-value">{num.format(data.suppressions)}</div>
              <div className="kpi-label">auf der Sperrliste</div>
              <div className="kpi-sub muted">bekommen keine E-Mails</div>
            </a>
          </div>

          <div className="grid">
            <section className="card">
              <h2>Geplant</h2>
              {data.campaigns.scheduled.length === 0 ? (
                <p className="hint">
                  Kein Newsletter geplant. Im Editor über „Versenden …“ → „Später“ einen Zeitpunkt wählen.
                </p>
              ) : (
                <ul className="plain">
                  {data.campaigns.scheduled.map((c) => (
                    <li key={c.id}>
                      <a href={`#/newsletter/${c.id}`}>{c.name}</a>
                      <div className="small muted">{fmtBerlin(c.scheduled_at)}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card">
              <h2>Zuletzt versendet</h2>
              {data.campaigns.recent.length === 0 ? (
                <p className="hint">Noch kein Newsletter versendet.</p>
              ) : (
                <ul className="plain">
                  {data.campaigns.recent.map((c) => (
                    <li key={c.id}>
                      <a href={`#/newsletter/${c.id}`}>{c.name}</a>
                      <div className="small muted">
                        {fmt(c.sent_at)} · {num.format(c.sent)} von {num.format(c.recipients_total ?? c.sent)} zugestellt
                        {c.problems > 0 && ` · ${num.format(c.problems)} unzustellbar/Beschwerde (${pct(c.problems, c.recipients_total ?? c.sent)})`}
                        {c.status !== "sent" && " · läuft noch"}
                      </div>
                      {c.sent > 0 && (
                        <div className="small">
                          Geöffnet <strong>{pct(c.opened ?? 0, c.sent)}</strong> · Geklickt <strong>{pct(c.clicked ?? 0, c.sent)}</strong>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="hint">Details zu Öffnungen, Klicks und Interessen im jeweiligen Newsletter.</p>
            </section>
          </div>
          <p className="hint" style={{ marginTop: 12 }}>
            Photovate-Abgleich: {data.lastSync ? `${fmt(data.lastSync.finished_at ?? data.lastSync.started_at)} (${data.lastSync.status === "success" ? "erfolgreich" : data.lastSync.status === "running" ? "läuft" : "mit Fehlern – siehe Einstellungen"})` : "noch nie"} ·{" "}
            <a href="#/einstellungen">⚙ Einstellungen</a>
          </p>
        </>
      )}
    </>
  );
}
