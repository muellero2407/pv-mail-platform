import { useEffect, useMemo, useRef, useState } from "react";
import { applyAudience, PLACEHOLDER_RE, placeholderValue, type SegmentDefinition } from "@pv/shared";
import { examplePerson, placeholderLabel } from "./customPlaceholders";
import { newsletterApi, type PreviewPerson } from "./api";
import { previewPersonalize } from "./design";

const nf = new Intl.NumberFormat("de-DE");

/** Verwendete Platzhalter mit ihren Ersatztexten (ein Name kann mehrmals mit unterschiedlichem Ersatz vorkommen). */
function usedPlaceholders(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of text.matchAll(new RegExp(PLACEHOLDER_RE.source, "g"))) {
    const key = m[1]!.toLowerCase();
    if (!placeholderLabel(key)) continue;
    const set = out.get(key) ?? new Set<string>();
    set.add((m[2] ?? "").trim());
    out.set(key, set);
  }
  return out;
}

/** Fertige Mail ansehen – mit Beispieldaten oder als ein echter Empfänger; dazu: bei wie vielen Empfängern fehlt eine Angabe. */
export function PreviewModal({
  campaignId,
  html,
  subject,
  preheader,
  sender,
  audiences,
  audienceLabels,
  onClose,
}: {
  sender: string;
  audiences: Record<string, SegmentDefinition>;
  audienceLabels: Record<string, string>;
  campaignId: string;
  html: string;
  subject: string;
  preheader: string;
  onClose: () => void;
}) {
  const [mobile, setMobile] = useState(false);
  const [person, setPerson] = useState<PreviewPerson | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PreviewPerson[] | null>(null);
  const [scope, setScope] = useState<"recipients" | "contacts">("recipients");
  const [error, setError] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<{ total: number; missing: Record<string, number> } | null>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const audienceIds = Object.keys(audiences);
  const audKey = JSON.stringify(audiences);
  const [audCounts, setAudCounts] = useState<{ total: number; counts: Record<string, number> } | null>(null);
  const [audVisible, setAudVisible] = useState<Record<string, boolean> | null>(null);

  // Bedingte Bausteine: Zählung je Baustein und – bei echtem Kontakt – ob er sie sieht.
  useEffect(() => {
    if (!audienceIds.length) return;
    let stale = false;
    setAudVisible(null);
    newsletterApi
      .audienceCheck(campaignId, audiences, person?.id)
      .then((r) => {
        if (stale) return;
        setAudCounts({ total: r.total, counts: r.counts });
        setAudVisible(r.visible ?? null);
      })
      .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- audKey fasst audiences zusammen
  }, [campaignId, audKey, person?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (results ? setResults(null) : onClose());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, results]);

  const used = useMemo(() => usedPlaceholders(`${subject}\n${preheader}\n${html}`), [subject, preheader, html]);
  const usedKeys = useMemo(() => [...used.keys()].sort(), [used]);

  useEffect(() => {
    if (!usedKeys.length) return;
    let stale = false;
    newsletterApi
      .placeholderCoverage(campaignId, usedKeys)
      .then((r) => {
        if (stale) return;
        setCoverage(r);
        setScope(r.scope);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [campaignId, usedKeys]);

  // Suche mit kurzer Verzögerung
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults(null);
      return;
    }
    let stale = false;
    const t = window.setTimeout(() => {
      newsletterApi
        .previewPeople(campaignId, { q: term })
        .then((r) => {
          if (stale) return;
          setResults(r.items);
          setScope(r.scope);
        })
        .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)));
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [campaignId, q]);

  useEffect(() => {
    if (!results) return;
    const close = (e: MouseEvent) => !searchBox.current?.contains(e.target as Node) && setResults(null);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [results]);

  const randomPerson = async () => {
    setError(null);
    try {
      const r = await newsletterApi.previewPeople(campaignId, { random: true });
      setScope(r.scope);
      if (r.items[0]) setPerson(r.items[0]);
      else setError(r.scope === "recipients" ? "Die Zielgruppe hat zurzeit keine Empfänger." : "Keine Kontakte gefunden.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const data = person?.data ?? examplePerson();
  // Beispieldaten: alle Bausteine zeigen. Echter Kontakt: nur seine Fassung (bis die Prüfung da ist, ebenfalls alle).
  const shownHtml = applyAudience(html, person && audVisible ? (id) => audVisible[id] ?? true : null);
  const hiddenHere = person && audVisible ? audienceIds.filter((id) => audVisible[id] === false) : [];
  const who = scope === "recipients" ? "Empfänger" : "Kontakte";
  const missingHere = usedKeys.filter((k) => !placeholderValue(k, data));

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box wide pv-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pv-bar">
          <div className="pv-as">
            <span className="pv-as-label">Ansehen als</span>
            <span className={`pv-person ${person ? "real" : ""}`}>
              {person ? (
                <>
                  <strong>{person.name}</strong> <span className="muted">{person.data.email}</span>
                </>
              ) : (
                <>
                  <strong>Beispiel: Erika Musterfrau</strong> <span className="muted">erfundene Daten</span>
                </>
              )}
            </span>
          </div>
          <div className="pv-search" ref={searchBox}>
            <input
              type="search"
              placeholder={`${who} suchen (Name, E-Mail, Firma) …`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label={`${who} für die Vorschau suchen`}
            />
            {results && (
              <div className="pv-results" role="listbox">
                {results.length ? (
                  results.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      role="option"
                      aria-selected={person?.id === r.id}
                      onClick={() => {
                        setPerson(r);
                        setResults(null);
                        setQ("");
                      }}
                    >
                      <strong>{r.name}</strong>
                      <small>
                        {r.data.email}
                        {r.data.city ? ` · ${r.data.city}` : ""}
                      </small>
                    </button>
                  ))
                ) : (
                  <div className="pv-empty">Keine passenden {who}{scope === "recipients" ? " in der gewählten Zielgruppe" : ""}.</div>
                )}
              </div>
            )}
          </div>
          <button type="button" className="secondary" onClick={() => void randomPerson()} title={`Einen zufälligen ${scope === "recipients" ? "Empfänger dieses Newsletters" : "Kontakt"} zeigen`}>
            🎲 Zufällig
          </button>
          {person && (
            <button type="button" className="secondary" onClick={() => setPerson(null)}>
              Beispieldaten
            </button>
          )}
          <span className="pv-spacer" />
          <div className="seg">
            <button type="button" className={!mobile ? "on" : ""} onClick={() => setMobile(false)}>
              Desktop
            </button>
            <button type="button" className={mobile ? "on" : ""} onClick={() => setMobile(true)}>
              Handy
            </button>
          </div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}

        <div className="pv-inbox">
          <span className="pv-from">{sender}</span>
          <strong>{previewPersonalize(subject, data) || "(ohne Betreff)"}</strong>
          {preheader && <span className="muted"> – {previewPersonalize(preheader, data)}</span>}
        </div>

        <div className="pv-body">
          <div className={`pv-frame ${mobile ? "mobile" : ""}`}>
            <iframe title="Vorschau" className="nl-preview" sandbox="" srcDoc={previewPersonalize(shownHtml, data)} />
          </div>
          {(usedKeys.length > 0 || audienceIds.length > 0) && (
            <aside className="pv-side">
              {audienceIds.length > 0 && (
                <div className="pv-aud">
                  <h4>Nur für bestimmte Empfänger</h4>
                  {!person ? (
                    <p className="small muted">Mit Beispieldaten werden alle Bausteine gezeigt. Wählen Sie oben einen echten Empfänger, um seine Fassung zu sehen.</p>
                  ) : audVisible ? (
                    <p className="pv-note">
                      {hiddenHere.length
                        ? `${person.name} sieht ${hiddenHere.length === 1 ? "einen Baustein" : `${hiddenHere.length} Bausteine`} nicht: ${hiddenHere.map((id) => audienceLabels[id] ?? id).join(", ")}.`
                        : `${person.name} sieht alle Bausteine.`}
                    </p>
                  ) : null}
                  <ul className="pv-cov">
                    {audienceIds.map((id) => {
                      const n = audCounts?.counts[id];
                      return (
                        <li key={id}>
                          <div className="pv-cov-head">
                            <strong>{audienceLabels[id] ?? id}</strong>
                            {n !== undefined && audCounts && <span className="pv-ok">sehen {nf.format(n)}</span>}
                          </div>
                          {n !== undefined && audCounts && audCounts.total > 0 && (
                            <div className="pv-meter" title={`${nf.format(n)} von ${nf.format(audCounts.total)} ${who}`}>
                              <span style={{ width: `${(n / audCounts.total) * 100}%` }} />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {usedKeys.length > 0 && <h4>Platzhalter in dieser Mail</h4>}
              {person && missingHere.length > 0 && (
                <p className="pv-note">
                  Bei {person.name} fehlt: {missingHere.map((k) => placeholderLabel(k)).join(", ")} – dort steht der Ersatztext.
                </p>
              )}
              <ul className="pv-cov">
                {usedKeys.map((k) => {
                  const n = coverage?.missing[k];
                  const fallbacks = [...used.get(k)!];
                  const noFallback = fallbacks.includes("");
                  return (
                    <li key={k}>
                      <div className="pv-cov-head">
                        <strong>{placeholderLabel(k)}</strong>
                        {n !== undefined && (
                          <span className={n ? "pv-miss" : "pv-ok"}>
                            {n ? `fehlt bei ${nf.format(n)}` : "bei allen vorhanden"}
                          </span>
                        )}
                      </div>
                      {coverage && coverage.total > 0 && n !== undefined && (
                        <div className="pv-meter" title={`${nf.format(coverage.total - (n ?? 0))} von ${nf.format(coverage.total)} ${who} haben diese Angabe`}>
                          <span style={{ width: `${((coverage.total - (n ?? 0)) / coverage.total) * 100}%` }} />
                        </div>
                      )}
                      <div className="small muted">
                        {fallbacks.filter(Boolean).map((f) => (
                          <div key={f}>sonst: „{f}“</div>
                        ))}
                        {noFallback && (n ?? 0) > 0 && <div className="pv-warn">Ohne Ersatztext – bleibt dort leer.</div>}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {coverage && (
                <p className="small muted">
                  Gezählt über {nf.format(coverage.total)} {scope === "recipients" ? "Empfänger der gewählten Zielgruppe (Stand jetzt)" : "Kontakte mit E-Mail"}.
                </p>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
