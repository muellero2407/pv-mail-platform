import { useEffect, useState } from "react";
import { request } from "./api";

interface Summary {
  enabled: boolean;
  visits14: number;
  pages14: number;
  lastVisitAt: string | null;
  topPages: { host: string; path: string; title: string | null; count: number }[];
  recent: { host: string; path: string; title: string | null; referrerHost: string | null; sessionStart: boolean; at: string }[];
}

const fmt = (s: string) => new Date(s).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });

/** Kontaktfenster: Website-Besuche (nur sichtbar, wenn eingeschaltet oder Daten vorhanden). */
export function WebVisitsBox({ contactId }: { contactId: string }) {
  const [data, setData] = useState<Summary | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let alive = true;
    request<Summary>(`/api/admin/web-visits/contacts/${contactId}`)
      .then((d) => alive && setData(d))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [contactId]);

  if (!data || (!data.enabled && data.recent.length === 0)) return null;
  const shown = all ? data.recent : data.recent.slice(0, 5);
  return (
    <>
      <h3 className="contact-section">Website-Besuche</h3>
      {data.recent.length === 0 ? (
        <p className="small muted">Noch keine Besuche erkannt (erst nach Klick in einer Mail oder Anfrage und Zustimmung im Cookie-Banner).</p>
      ) : (
        <>
          <p className="small">
            <strong>{data.visits14}</strong> Besuch{data.visits14 === 1 ? "" : "e"} mit <strong>{data.pages14}</strong> Seitenaufruf
            {data.pages14 === 1 ? "" : "en"} in 14 Tagen · zuletzt {data.lastVisitAt ? fmt(data.lastVisitAt) : "–"}
          </p>
          {data.topPages.length > 0 && (
            <p className="small">
              Am häufigsten:{" "}
              {data.topPages.map((p, i) => (
                <span key={p.host + p.path}>
                  {i > 0 && " · "}
                  {p.title || p.path} ({p.count}×)
                </span>
              ))}
            </p>
          )}
          <ul className="web-visit-list small">
            {shown.map((v, i) => (
              <li key={i} className={v.sessionStart ? "session" : ""}>
                <span className="muted">{fmt(v.at)}</span> {v.title || v.path}
                <span className="muted">
                  {" "}
                  – {v.host}
                  {v.path}
                  {v.sessionStart && v.referrerHost ? ` · über ${v.referrerHost}` : ""}
                </span>
              </li>
            ))}
          </ul>
          {data.recent.length > 5 && (
            <button type="button" className="link small" onClick={() => setAll(!all)}>
              {all ? "Weniger anzeigen" : `Alle ${data.recent.length} letzten Aufrufe`}
            </button>
          )}
        </>
      )}
    </>
  );
}
