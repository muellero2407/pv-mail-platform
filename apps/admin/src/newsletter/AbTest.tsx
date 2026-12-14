import { useCallback, useEffect, useState } from "react";
import { AB_METRIC_LABEL, abRate, type AbVariantResult } from "@pv/shared";
import { ApiError } from "../api";
import { newsletterApi, type AbInfo } from "./api";
import { fmtBerlin } from "./Sending";

const nf = new Intl.NumberFormat("de-DE");
const pct = (x: number) => `${x.toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`;

/** A/B-Test: Betreff A und B nebeneinander, während des Tests mit Entscheidung von Hand. */
export function AbTestPanel({ campaignId, onChanged }: { campaignId: string; onChanged: () => void }) {
  const [info, setInfo] = useState<AbInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    newsletterApi.stats(campaignId).then((r) => setInfo(r.ab ?? null), () => {});
  }, [campaignId]);
  useEffect(load, [load]);
  const testing = info?.state.phase === "testing";
  useEffect(() => {
    if (!testing) return;
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [testing, load]);

  if (!info) return null;
  const { config, state } = info;
  // Nach der Entscheidung die festgehaltenen Zahlen zeigen (danach zählen späte Klicks weiter – „aktuell“ in Klammern).
  const shown = state.phase === "decided" && state.result ? state.result : info.live;
  const metric = config.metric;

  async function decide(winner: "a" | "b") {
    if (!window.confirm(`Test jetzt beenden und Betreff ${winner.toUpperCase()} an alle übrigen Empfänger senden?`)) return;
    setBusy(true);
    setError(null);
    try {
      await newsletterApi.decideAb(campaignId, winner);
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError && e.message === "not_testing" ? "Der Test ist bereits entschieden." : String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  const card = (key: "a" | "b", subject: string, v: AbVariantResult) => {
    const win = state.phase === "decided" && state.winner === key;
    return (
      <div key={key} className={`ab-card ${win ? "ab-win" : ""}`}>
        <div className="ab-card-head">
          <span className="ab-letter">{key.toUpperCase()}</span>
          <span className="ab-subj">{subject}</span>
          {win && <span className="badge ok">Gewinner</span>}
        </div>
        <div className="ab-nums">
          <span>
            erreicht <strong>{nf.format(v.reached)}</strong>
          </span>
          <span className={metric === "opens" ? "ab-metric" : ""}>
            geöffnet <strong>{pct(abRate(v, "opens"))}</strong>
          </span>
          <span className={metric === "clicks" ? "ab-metric" : ""}>
            geklickt <strong>{pct(abRate(v, "clicks"))}</strong>
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="ab-panel">
      <h3>A/B-Test Betreff</h3>
      {card("a", info.subjectA ?? "", shown.a)}
      {card("b", config.subjectB, shown.b)}
      <p className="hint">
        Testgruppe {config.percent} % · {config.hours} Std. · Gewinner nach {AB_METRIC_LABEL[metric]}
        {config.preheaderB && " · B mit eigenem Vorschautext"}
      </p>
      {testing ? (
        <>
          <p className="small">
            Entscheidung automatisch am <strong>{fmtBerlin(state.decideAt)}</strong>. Liegt B dann nicht mindestens 1 Prozentpunkt vorn, bleibt es bei A.
          </p>
          <div className="row wrap">
            <button type="button" className="secondary" disabled={busy} onClick={() => void decide("a")}>
              Jetzt A senden
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => void decide("b")}>
              Jetzt B senden
            </button>
          </div>
        </>
      ) : (
        <p className="small">
          Gewinner: <strong>Betreff {state.winner?.toUpperCase()}</strong> – {state.reason}
          {state.decidedAt && <span className="hint"> · {fmtBerlin(state.decidedAt)}{state.decidedBy && state.decidedBy !== "system" ? ` · ${state.decidedBy}` : ""}</span>}
          {state.result && (
            <span className="hint">
              {" "}
              (Zahlen zum Entscheidungszeitpunkt; aktuell {AB_METRIC_LABEL[metric]} A {pct(abRate(info.live.a, metric))}, B {pct(abRate(info.live.b, metric))})
            </span>
          )}
        </p>
      )}
      {error && <p className="msg error small">{error}</p>}
    </div>
  );
}
