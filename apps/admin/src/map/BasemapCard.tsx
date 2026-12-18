import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../api";

export interface BasemapInfo {
  ready: {
    version: string;
    build: string;
    bbox: [number, number, number, number];
    maxZoom: number;
    tiles: number;
    bytes: number;
    createdAt: string;
    by: string | null;
  } | null;
  run: { version: string; build: string; startedAt: string; by: string | null; partsDone: number; partsTotal: number; tiles: number; totalBytes: number } | null;
  lastError: { at: string; message: string } | null;
  hasBucket: boolean;
}

const mb = (b: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(b / 1e6)} MB`;
const buildDate = (build: string) => `${build.slice(6, 8)}.${build.slice(4, 6)}.${build.slice(0, 4)}`;

/**
 * Eigene Hintergrundkarte (OpenStreetMap-Daten über Protomaps) einrichten bzw. aktualisieren.
 * Der Worker kopiert den Kartenausschnitt in Etappen nach R2; diese Karte treibt die Etappen an, solange sie offen ist.
 */
export function BasemapCard({ onChange }: { onChange: (info: BasemapInfo) => void }) {
  const [info, setInfo] = useState<BasemapInfo | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const load = async () => {
    const r = await request<BasemapInfo>("/api/admin/map/basemap");
    setInfo(r);
    onChangeRef.current(r);
    return r;
  };

  const drive = async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let i = 0; i < 200; i++) {
        const r = await request<{ result: string; ready: BasemapInfo["ready"]; lastError: BasemapInfo["lastError"] }>("/api/admin/map/basemap/step", {
          method: "POST",
          body: "{}",
        });
        const now = await load();
        if (r.result === "finished" || !now.run) break;
        if (r.result === "failed") await new Promise((res) => setTimeout(res, 3000));
        if (r.result === "locked") await new Promise((res) => setTimeout(res, 2000));
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      running.current = false;
    }
  };

  useEffect(() => {
    load()
      .then((r) => {
        if (r.run) void drive();
      })
      .catch((e: unknown) => {
        setError(e instanceof ApiError ? e.message : String(e));
        onChangeRef.current({ ready: null, run: null, lastError: null, hasBucket: false });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await request("/api/admin/map/basemap/start", { method: "POST", body: JSON.stringify({ confirm: true }) });
      setConfirm(false);
      await load();
      void drive();
    } catch (e) {
      setError(e instanceof ApiError ? (e.detail ?? e.message) : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    await request("/api/admin/map/basemap/cancel", { method: "POST", body: "{}" });
    await load();
  };

  if (!info) return null;
  const { ready, run } = info;

  if (run) {
    const pct = Math.round((100 * run.partsDone) / Math.max(1, run.partsTotal));
    return (
      <div className="map-basemap">
        <strong>Hintergrundkarte wird eingerichtet …</strong>
        <div className="progress">
          <div style={{ width: `${pct}%` }} />
        </div>
        <div className="muted small">
          {pct} % von {mb(run.totalBytes)} · Seite bitte geöffnet lassen (dauert wenige Minuten)
        </div>
        {info.lastError && <div className="error small">Letzter Fehler: {info.lastError.message} – wird wiederholt.</div>}
        <button type="button" className="linklike" onClick={() => void cancel()}>
          Abbrechen
        </button>
      </div>
    );
  }

  if (ready && !open) {
    return (
      <div className="map-basemap muted small">
        Hintergrundkarte: OpenStreetMap, Stand {buildDate(ready.build)} ·{" "}
        <button type="button" className="linklike" onClick={() => setOpen(true)}>
          aktualisieren
        </button>
      </div>
    );
  }

  return (
    <div className="map-basemap card-inset">
      <strong>{ready ? "Hintergrundkarte aktualisieren" : "Hintergrundkarte einrichten"}</strong>
      <p className="small">
        Die Straßenkarte (OpenStreetMap-Daten, aufbereitet von Protomaps) wird einmalig für das Gebiet der Registerdaten
        in Ihren eigenen Cloudflare-Speicher (R2, EU) kopiert – rund 400 MB, im kostenlosen Rahmen von R2.
        Beim Ansehen der Karte gehen danach keine Daten an Dritte.
      </p>
      {!info.hasBucket && <p className="error small">Der Bilder-Speicher (R2) ist nicht verbunden.</p>}
      <label className="check small">
        <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Kartenausschnitt jetzt nach R2 kopieren
      </label>
      <div className="row">
        <button type="button" disabled={!confirm || busy || !info.hasBucket} onClick={() => void start()}>
          {busy ? "Wird vorbereitet …" : ready ? "Aktualisieren" : "Einrichten"}
        </button>
        {ready && (
          <button type="button" className="secondary" onClick={() => setOpen(false)}>
            Abbrechen
          </button>
        )}
      </div>
      {!ready && <p className="muted small">Bis dahin zeigt die Karte die Anlagen ohne Straßen im Hintergrund.</p>}
      {(error || info.lastError) && <p className="error small">{error ?? info.lastError?.message}</p>}
    </div>
  );
}
