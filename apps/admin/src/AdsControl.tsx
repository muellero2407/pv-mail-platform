import { useEffect, useState } from "react";
import { ApiError, request } from "./api";
import { PLATFORM_LABEL, type AdPlatform } from "./AdsPage";

interface LiveCampaign {
  platform: AdPlatform;
  campaignId: string;
  name: string | null;
  status: "active" | "paused" | "removed" | "other";
  statusLabel: string;
  currency: string;
  budget: { kind: "daily" | "lifetime" | "custom" | "adset" | "none"; amount: number | null; shared: boolean; sharedCount: number };
}

interface Preview {
  token: string;
  change: { action: "pause" | "enable" | "budget"; from: string; to: string; warnings: string[] };
}

export interface AdChange {
  id: string;
  platform: AdPlatform;
  campaign_id: string;
  campaign_name: string | null;
  action: "pause" | "enable" | "budget";
  old_value: string | null;
  new_value: string | null;
  status: "pending" | "done" | "failed";
  error: string | null;
  requested_by: string | null;
  created_at: string;
}

export const controlApi = {
  live: (p: AdPlatform, id: string) => request<{ live: LiveCampaign; account: { name: string | null; external_id: string } }>(`/api/admin/ads/campaigns/${p}/${id}`),
  preview: (p: AdPlatform, id: string, action: Preview["change"]["action"], dailyBudget?: number) =>
    request<Preview>(`/api/admin/ads/campaigns/${p}/${id}/preview`, { method: "POST", body: JSON.stringify({ action, dailyBudget }) }),
  apply: (token: string) => request<{ ok: true }>("/api/admin/ads/changes/apply", { method: "POST", body: JSON.stringify({ token, confirm: true }) }),
  changes: () => request<{ items: AdChange[] }>("/api/admin/ads/changes"),
};

const ACTION_LABEL = { pause: "Pausieren", enable: "Aktivieren", budget: "Tagesbudget ändern" } as const;
const errText = (e: unknown) => (e instanceof ApiError && e.detail ? `${e.message}: ${e.detail}` : e instanceof Error ? e.message : String(e));

/** Fenster „Kampagne steuern“: live lesen → Änderung prüfen lassen → ausdrücklich bestätigen → ausführen. */
export function CampaignControl({ platform, campaignId, name, onClose, onChanged }: { platform: AdPlatform; campaignId: string; name: string; onClose: () => void; onChanged: () => void }) {
  const [live, setLive] = useState<LiveCampaign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ack, setAck] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = () => {
    setError(null);
    setLive(null);
    controlApi
      .live(platform, campaignId)
      .then((r) => {
        setLive(r.live);
        setBudget(r.live.budget.amount !== null ? String(r.live.budget.amount).replace(".", ",") : "");
      })
      .catch((e: unknown) => setError(errText(e)));
  };
  useEffect(load, [platform, campaignId]);

  const money = (n: number) => new Intl.NumberFormat("de-DE", { style: "currency", currency: live?.currency ?? "EUR" }).format(n);

  const check = async (action: Preview["change"]["action"]) => {
    setBusy(true);
    setError(null);
    setAck(false);
    try {
      const amount = action === "budget" ? Number(budget.replace(/\./g, "").replace(",", ".")) : undefined;
      if (action === "budget" && !(amount! > 0)) throw new Error("Bitte ein gültiges Tagesbudget eingeben, z. B. 25,00.");
      setPreview(await controlApi.preview(platform, campaignId, action, amount));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await controlApi.apply(preview.token);
      setDone(`${ACTION_LABEL[preview.change.action]}: ${preview.change.from} → ${preview.change.to} – ausgeführt.`);
      setPreview(null);
      onChanged();
      load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box ads-control" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Kampagne steuern: ${name}`}>
        <div className="row" style={{ alignItems: "baseline" }}>
          <h2 style={{ flex: 1, margin: 0 }}>Kampagne steuern</h2>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        <p className="muted">
          <span className="badge neutral">{PLATFORM_LABEL[platform]}</span> {live?.name ?? name}
        </p>

        {done && <p className="msg ok">{done}</p>}
        {error && <p className="msg error">{error}</p>}
        {!live && !error && <p className="muted">Lese aktuellen Stand bei {PLATFORM_LABEL[platform]} …</p>}

        {live && !preview && (
          <>
            <table className="kv">
              <tbody>
                <tr>
                  <th>Status (live)</th>
                  <td>
                    <strong>{live.statusLabel}</strong>
                  </td>
                </tr>
                <tr>
                  <th>Budget (live)</th>
                  <td>
                    {live.budget.kind === "daily" && live.budget.amount !== null && <>{money(live.budget.amount)} je Tag</>}
                    {(live.budget.kind === "lifetime" || live.budget.kind === "custom") && live.budget.amount !== null && <>{money(live.budget.amount)} Laufzeitbudget</>}
                    {live.budget.kind === "adset" && <>bei den Anzeigengruppen</>}
                    {live.budget.kind === "none" && <>nicht lesbar</>}
                    {live.budget.shared && live.budget.sharedCount > 1 && <span className="muted small"> · gemeinsam mit {live.budget.sharedCount - 1} weiteren Kampagne(n)</span>}
                  </td>
                </tr>
              </tbody>
            </table>

            <div className="ads-control-actions">
              {live.status === "active" && (
                <button type="button" disabled={busy} onClick={() => check("pause")}>
                  Pausieren …
                </button>
              )}
              {live.status === "paused" && (
                <button type="button" disabled={busy} onClick={() => check("enable")}>
                  Aktivieren …
                </button>
              )}
              {live.status !== "active" && live.status !== "paused" && <p className="muted">Status kann hier nicht geändert werden.</p>}
            </div>

            {live.budget.kind === "daily" && live.status !== "removed" ? (
              <div className="ads-control-budget">
                <label>
                  Neues Tagesbudget ({live.currency})
                  <input inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} style={{ maxWidth: 140 }} />
                </label>
                <button type="button" disabled={busy} onClick={() => check("budget")}>
                  Budget prüfen …
                </button>
              </div>
            ) : (
              <p className="hint">
                {live.budget.kind === "adset"
                  ? "Das Budget liegt bei den Anzeigengruppen – bitte im Meta-Werbeanzeigenmanager ändern."
                  : live.budget.kind === "lifetime" || live.budget.kind === "custom"
                    ? "Laufzeitbudgets bitte direkt bei der Plattform ändern."
                    : null}
              </p>
            )}
            <p className="hint">
              Nichts wird sofort geändert: Zuerst prüft {PLATFORM_LABEL[platform]} die Änderung, dann bestätigen Sie sie ausdrücklich. Jede Änderung steht im Protokoll.
            </p>
          </>
        )}

        {live && preview && (
          <div className="ads-confirm">
            <h3>Bitte bestätigen</h3>
            <p className="ads-confirm-change">
              {ACTION_LABEL[preview.change.action]}: <span className="muted">{preview.change.from}</span> → <strong>{preview.change.to}</strong>
            </p>
            <p className="muted small">Von {PLATFORM_LABEL[platform]} geprüft: Die Änderung ist zulässig.</p>
            {preview.change.warnings.length > 0 && (
              <ul className="msg warn">
                {preview.change.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <label className="check">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Ich habe die Änderung geprüft und möchte sie jetzt bei {PLATFORM_LABEL[platform]} ausführen.
            </label>
            <div className="row">
              <button type="button" disabled={!ack || busy} onClick={apply}>
                {busy ? "Wird ausgeführt …" : "Jetzt ausführen"}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(null)}>
                Abbrechen
              </button>
            </div>
            <p className="hint">Die Bestätigung gilt 10 Minuten. Hat sich die Kampagne inzwischen anderweitig geändert, wird nichts ausgeführt.</p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Protokoll der letzten Änderungen. */
export function ChangeLog({ refresh }: { refresh: number }) {
  const [items, setItems] = useState<AdChange[] | null>(null);
  useEffect(() => {
    controlApi
      .changes()
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [refresh]);
  if (!items?.length) return null;
  return (
    <details className="card">
      <summary>Änderungsprotokoll ({items.length})</summary>
      <table>
        <thead>
          <tr>
            <th>Zeitpunkt</th>
            <th>Kampagne</th>
            <th>Änderung</th>
            <th>Von</th>
            <th>Ergebnis</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td>{new Date(i.created_at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}</td>
              <td>
                <span className="badge neutral">{PLATFORM_LABEL[i.platform]}</span> {i.campaign_name ?? i.campaign_id}
              </td>
              <td>
                {ACTION_LABEL[i.action]}: {i.old_value} → {i.new_value}
              </td>
              <td className="small">{i.requested_by}</td>
              <td>{i.status === "done" ? <span className="badge ok">ausgeführt</span> : i.status === "failed" ? <span className="badge error" title={i.error ?? ""}>nicht ausgeführt</span> : <span className="badge neutral">läuft</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
