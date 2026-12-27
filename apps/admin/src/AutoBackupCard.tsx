import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./api";

interface BackupItem {
  id: string;
  complete: boolean;
  trigger?: "nightly" | "manual";
  finishedAt?: string;
  rows?: number;
  bytes?: number;
  tables?: number;
  pinned?: { at: string; by: string | null; note: string } | null;
}

interface Overview {
  available: boolean;
  enabled: boolean;
  retentionDays: number;
  hour: number;
  limits: { min: number; max: number };
  pinnedCount: number;
  maxPinned: number;
  pinNoteMax: number;
  last: { id: string; finishedAt: string; rows: number; bytes: number; tables: number } | null;
  lastError: { at: string; message: string } | null;
  run: { id: string; trigger: string; startedAt: string; tablesDone: number; tablesTotal: number; rows: number } | null;
  backups: BackupItem[];
}

interface Manifest {
  id: string;
  startedAt: string;
  finishedAt: string;
  tables: { name: string; rows: number; parts: number }[];
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
const fmtMb = (bytes: number) => `${(bytes / 1_048_576).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
/** „2026-12-16-0205“ → „16.12.2026, 02:05“ */
const idLabel = (id: string) => `${id.slice(8, 10)}.${id.slice(5, 7)}.${id.slice(0, 4)}, ${id.slice(11, 13)}:${id.slice(13, 15)} Uhr`;

/** Speichert ein Objekt als JSON-Datei im Browser. */
export function saveJsonFile(data: unknown, name: string): number {
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return blob.size;
}

/** Einstellungen → System: nächtliche Sicherung in den eigenen EU-Speicher (R2). */
export function AutoBackupCard() {
  const [data, setData] = useState<Overview | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [download, setDownload] = useState<{ id: string; pct: number } | null>(null);
  const [retention, setRetention] = useState("");
  const stepping = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const o = await request<Overview>("/api/admin/backup/auto");
      setData(o);
      setRetention((r) => r || String(o.retentionDays));
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Läuft eine Sicherung, treibt die geöffnete Seite sie voran (sonst nur über den Minuten-Takt).
  const runId = data?.run?.id ?? null;
  useEffect(() => {
    if (!runId || stepping.current) return;
    stepping.current = true;
    void (async () => {
      try {
        for (let i = 0; i < 200 && mounted.current; i++) {
          const r = await request<{ result: string }>("/api/admin/backup/auto/step", { method: "POST" });
          if (r.result === "finished" || r.result === "idle") break;
          if (r.result === "failed") {
            await new Promise((res) => setTimeout(res, 5000));
          }
          if (r.result === "locked") await new Promise((res) => setTimeout(res, 3000));
          if (i % 2 === 1) await load();
        }
      } catch {
        // Weiter über den Minuten-Takt.
      } finally {
        stepping.current = false;
        if (mounted.current) await load();
      }
    })();
  }, [runId, load]);

  async function save(patch: { enabled?: boolean; retentionDays?: number }) {
    setBusy("save");
    setMsg(null);
    try {
      await request("/api/admin/backup/auto", { method: "PUT", body: JSON.stringify(patch) });
      await load();
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function runNow() {
    setBusy("run");
    setMsg(null);
    try {
      await request("/api/admin/backup/auto/run", { method: "POST" });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function downloadBackup(id: string) {
    setMsg(null);
    setDownload({ id, pct: 0 });
    try {
      const m = await request<Manifest>(`/api/admin/backup/auto/${id}/manifest?start=1`);
      const totalParts = m.tables.reduce((n, t) => n + t.parts, 0) || 1;
      let doneParts = 0;
      const tables: Record<string, { rows: unknown[] }> = {};
      for (const t of m.tables) {
        const rows: unknown[] = [];
        for (let p = 0; p < t.parts; p++) {
          const r = await request<{ rows: unknown[] }>(`/api/admin/backup/auto/${id}/part?table=${encodeURIComponent(t.name)}&part=${p}`);
          rows.push(...r.rows);
          doneParts++;
          setDownload({ id, pct: Math.round((doneParts / totalParts) * 100) });
        }
        tables[t.name] = { rows };
      }
      // Gleiches Dateiformat wie „Datensicherung herunterladen“.
      const size = saveJsonFile({ format: "mc-marketing-cockpit-backup", version: 1, createdAt: m.startedAt, finishedAt: m.finishedAt, tables }, `mc-sicherung-${id}.json`);
      setMsg({ kind: "ok", text: `Sicherung vom ${idLabel(id)} heruntergeladen (${fmtMb(size)}).` });
    } catch (e) {
      setMsg({ kind: "error", text: `Herunterladen fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setDownload(null);
    }
  }

  async function setPinned(id: string, pinned: boolean) {
    let note = "";
    if (pinned) {
      const answer = window.prompt(
        `Sicherung vom ${idLabel(id)} dauerhaft behalten.\n\nKurze Notiz (freiwillig), z. B. „Stand vor WhatsApp-Umstellung“:`,
        "",
      );
      if (answer === null) return;
      note = answer.slice(0, data?.pinNoteMax ?? 200);
    } else if (!window.confirm(`Sicherung vom ${idLabel(id)} nicht mehr dauerhaft behalten? Sie wird dann nach ${data?.retentionDays ?? 30} Tagen wie alle anderen gelöscht.`)) {
      return;
    }
    setBusy(`pin:${id}`);
    setMsg(null);
    try {
      await request(`/api/admin/backup/auto/${id}/pin`, { method: "PUT", body: JSON.stringify({ pinned, note }) });
      await load();
      setMsg({ kind: "ok", text: pinned ? `Sicherung vom ${idLabel(id)} wird dauerhaft behalten.` : "Markierung entfernt." });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(`Sicherung vom ${idLabel(id)} endgültig löschen?`)) return;
    setBusy(`del:${id}`);
    setMsg(null);
    try {
      await request(`/api/admin/backup/auto/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!data) {
    return (
      <section className="card">
        <h2>Automatische Sicherung</h2>
        {msg ? <p className={`msg ${msg.kind}`}>{msg.text}</p> : <p className="hint">Lädt …</p>}
      </section>
    );
  }

  if (!data.available) {
    return (
      <section className="card">
        <h2>Automatische Sicherung</h2>
        <p className="msg warn">
          Der Sicherungsspeicher ist noch nicht eingerichtet. Im Cloudflare-Dashboard unter R2 einen Bucket namens <code>pv-mail-backups</code> mit
          Gerichtsbarkeit <strong>EU</strong> anlegen; nach dem nächsten Deploy erscheint hier die nächtliche Sicherung.
        </p>
      </section>
    );
  }

  const complete = data.backups.filter((b) => b.complete);
  const totalBytes = complete.reduce((n, b) => n + (b.bytes ?? 0), 0);
  const retentionNum = Number(retention);
  const retentionValid = Number.isInteger(retentionNum) && retentionNum >= data.limits.min && retentionNum <= data.limits.max;

  return (
    <section className="card">
      <h2>Automatische Sicherung</h2>
      <p>
        Jede Nacht ab {data.hour} Uhr wird der komplette Datenbestand in einen eigenen Speicher bei Cloudflare (R2, Rechenzentren in der EU, nicht
        öffentlich erreichbar) geschrieben. Sicherungen älter als {data.retentionDays} Tage werden automatisch gelöscht, die jüngste bleibt immer. Mit
        „📌 Dauerhaft behalten“ markierte Sicherungen werden nie automatisch gelöscht (z. B. als Stand vor einer großen Änderung).
      </p>

      <div className="row" style={{ gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={data.enabled} disabled={busy !== null} onChange={(e) => void save({ enabled: e.target.checked })} />
          Jede Nacht sichern
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Aufbewahren
          <input
            type="number"
            min={data.limits.min}
            max={data.limits.max}
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
            style={{ width: 70 }}
          />
          Tage
        </label>
        {retentionNum !== data.retentionDays && (
          <button type="button" disabled={!retentionValid || busy !== null} onClick={() => void save({ retentionDays: retentionNum })}>
            Speichern
          </button>
        )}
        <button type="button" className="secondary" disabled={busy !== null || Boolean(data.run)} onClick={() => void runNow()}>
          {busy === "run" ? "Starte …" : "Jetzt sichern"}
        </button>
      </div>
      {!retentionValid && (
        <p className="hint">
          Zwischen {data.limits.min} und {data.limits.max} Tagen.
        </p>
      )}

      {data.run && (
        <p className="msg ok">
          Sicherung läuft ({data.run.trigger === "manual" ? "von Hand" : "nächtlich"}): Tabelle {data.run.tablesDone} von {data.run.tablesTotal},{" "}
          {data.run.rows.toLocaleString("de-DE")} Zeilen …
        </p>
      )}
      {data.lastError && <p className="msg error">Letzter Fehler ({fmtDate(data.lastError.at)}): {data.lastError.message} – wird automatisch erneut versucht.</p>}
      {!data.enabled && <p className="msg warn">Die nächtliche Sicherung ist ausgeschaltet.</p>}
      {data.enabled && !data.last && !data.run && <p className="hint">Noch keine Sicherung – die erste entsteht heute Nacht oder mit „Jetzt sichern“.</p>}

      {data.backups.length > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: "12px 0 0" }}>
          {data.backups.map((b) => (
            <li key={b.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 0", borderTop: "1px solid #e5e5e5" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>
                  <strong>{idLabel(b.id)}</strong>
                  {b.pinned && (
                    <span className="badge neutral" style={{ marginLeft: 8 }} title={`markiert am ${fmtDate(b.pinned.at)}${b.pinned.by ? ` von ${b.pinned.by}` : ""}`}>
                      📌 dauerhaft
                    </span>
                  )}
                </div>
                {b.pinned?.note && (
                  <div style={{ fontSize: "0.9em" }}>
                    „{b.pinned.note}“
                  </div>
                )}
                <div className="hint" style={{ margin: 0 }}>
                  {b.complete
                    ? `${b.trigger === "manual" ? "von Hand" : "nächtlich"} · ${fmtMb(b.bytes ?? 0)} · ${(b.rows ?? 0).toLocaleString("de-DE")} Zeilen`
                    : "unvollständig (wird aufgeräumt)"}
                </div>
              </div>
              {b.complete && (
                <button type="button" className="secondary" disabled={download !== null} onClick={() => void downloadBackup(b.id)}>
                  {download?.id === b.id ? `${download.pct} %` : "Herunterladen"}
                </button>
              )}
              {b.complete && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy !== null || (!b.pinned && data.pinnedCount >= data.maxPinned)}
                  onClick={() => void setPinned(b.id, !b.pinned)}
                  title={b.pinned ? "Markierung entfernen – dann wird sie nach der Aufbewahrungszeit gelöscht" : "Nie automatisch löschen"}
                >
                  {b.pinned ? "Nicht mehr behalten" : "📌 Dauerhaft behalten"}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy !== null || download !== null || Boolean(b.pinned)}
                onClick={() => void remove(b.id)}
                title={b.pinned ? "Dauerhaft behaltene Sicherungen erst entmarkieren" : "Löschen"}
                aria-label="Löschen"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {complete.length > 0 && (
        <p className="hint">
          {complete.length} vollständige Sicherung{complete.length === 1 ? "" : "en"}, zusammen {fmtMb(totalBytes)} (gepackt). Eine Sicherung entsteht über
          einige Minuten; für einen exakten Zeitpunkt lässt sich die Datenbank bei Cloudflare zusätzlich auf jeden Moment der letzten 30 Tage zurücksetzen
          (Time Travel).
        </p>
      )}
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
    </section>
  );
}
