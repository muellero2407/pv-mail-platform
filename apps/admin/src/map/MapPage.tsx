import { useEffect, useMemo, useRef, useState } from "react";
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent, Popup as MlPopup } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { layers, namedFlavor } from "@protomaps/basemaps";
// MapLibre lädt seine Rechenhilfe (Web Worker) als eigene Datei – Vite muss sie mit ausliefern.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { ApiError, request } from "../api";
import { ContactModal } from "../ContactsPage";
import { MarketUnitsModal } from "../MarketUnits";
import { BasemapCard, type BasemapInfo } from "./BasemapCard";
import { UnitRegister } from "./UnitDetail";

/**
 * Karte der PV-Anlagen (Wunsch des Nutzers 2026-12-18).
 * - Registerdaten: /data/mastr/map.json.gz (Admin-Assets, erzeugt mit apps/api/scripts/build_mastr_map.py)
 * - Anlagen mit veröffentlichten Koordinaten (meist > 30 kW) als Punkt, alle anderen gesammelt je PLZ-Mittelpunkt
 * - eigene Anlagen (am Kontakt bestätigt) grün
 * - Hintergrundkarte aus dem eigenen R2-Speicher (keine Abrufe bei Dritten)
 */

type Unit = [see: number, plzIdx: number, kwp: number, ym: number, flags: number, lat: number | null, lon: number | null];
interface MapData {
  asOf: string;
  origin: { plz: string; lat: number; lon: number };
  radiusKm: number;
  plz: [plz: string, lat: number, lon: number, place: string][];
  units: Unit[];
}
interface OurPlant {
  see: string;
  plz: string;
  kwp: number | null;
  contactId: string;
  name: string;
}

const F_STORAGE = 1;
const F_PLANNED = 2;
const F_IDLE = 4;
const F_GROUND = 8;
const F_BALCONY = 16;
const F_FULLFEED = 32;
const F_OTHER = 64;

const SIZES = [
  { id: "balcony", label: "Balkonkraftwerk" },
  { id: "s10", label: "bis 10 kWp" },
  { id: "s30", label: "10–30 kWp" },
  { id: "s100", label: "30–100 kWp" },
  { id: "s1000", label: "100–1.000 kWp" },
  { id: "big", label: "über 1.000 kWp" },
] as const;
type SizeId = (typeof SIZES)[number]["id"];

function sizeOf(kwp: number, flags: number): SizeId {
  if (flags & F_BALCONY) return "balcony";
  if (kwp <= 10) return "s10";
  if (kwp <= 30) return "s30";
  if (kwp <= 100) return "s100";
  if (kwp <= 1000) return "s1000";
  return "big";
}

interface Filters {
  show: "all" | "ours" | "others";
  sizes: SizeId[];
  storage: "any" | "yes" | "no";
  status: "operating" | "planned" | "all";
  mount: ("building" | "ground" | "other")[];
  yearFrom: string;
  yearTo: string;
  eeg: "any" | "ended" | "soon";
  metric: "count" | "kwp";
}

const DEFAULT_FILTERS: Filters = {
  show: "all",
  sizes: ["s10", "s30", "s100", "s1000", "big"],
  storage: "any",
  status: "operating",
  mount: ["building", "ground", "other"],
  yearFrom: "",
  yearTo: "",
  eeg: "any",
  metric: "count",
};
const FILTER_KEY = "pv.mapFilters";

function loadFilters(): Filters {
  try {
    const v = JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? "null") as Partial<Filters> | null;
    return v ? { ...DEFAULT_FILTERS, ...v } : DEFAULT_FILTERS;
  } catch {
    return DEFAULT_FILTERS;
  }
}

const C_OTHERS = "#2f6db3";
const C_OURS = "#3f8a10";
const fmt = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const fmt1 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const seeText = (n: number) => `SEE${String(n).padStart(12, "0")}`;
const ymText = (ym: number) => (ym ? `${String(ym % 100).padStart(2, "0")}/${Math.floor(ym / 100)}` : "unbekannt");

async function loadMapData(): Promise<MapData | null> {
  const res = await fetch("/data/mastr/map.json.gz", { credentials: "same-origin" });
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  let text: string;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    text = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  } else {
    text = new TextDecoder().decode(buf);
  }
  return text.startsWith("{") ? (JSON.parse(text) as MapData) : null;
}

function matches(u: Unit, f: Filters, asOfYear: number, ours: boolean): boolean {
  const [, , kwp, ym, flags] = u;
  if (f.show === "ours" && !ours) return false;
  if (f.show === "others" && ours) return false;
  const planned = (flags & F_PLANNED) !== 0;
  if (f.status === "operating" && (planned || flags & F_IDLE)) return false;
  if (f.status === "planned" && !planned) return false;
  if (!f.sizes.includes(sizeOf(kwp, flags))) return false;
  if (f.storage === "yes" && !(flags & F_STORAGE)) return false;
  if (f.storage === "no" && flags & F_STORAGE) return false;
  if (!(flags & F_BALCONY)) {
    const mount = flags & F_GROUND ? "ground" : flags & F_OTHER ? "other" : "building";
    if (!f.mount.includes(mount)) return false;
  }
  const year = Math.floor(ym / 100);
  if (f.yearFrom && (!year || year < Number(f.yearFrom))) return false;
  if (f.yearTo && (!year || year > Number(f.yearTo))) return false;
  if (f.eeg !== "any") {
    if (!year || planned) return false;
    const end = year + 20;
    if (f.eeg === "ended" && end >= asOfYear) return false;
    if (f.eeg === "soon" && (end < asOfYear || end > asOfYear + 2)) return false;
  }
  return true;
}

interface PlzAgg {
  idx: number;
  n: number;
  kwp: number;
  storage: number;
  ours: number;
  oursKwp: number;
  points: number;
}

export function MapPage() {
  const [data, setData] = useState<MapData | null | undefined>(undefined);
  const [ours, setOurs] = useState<OurPlant[]>([]);
  const [basemap, setBasemap] = useState<BasemapInfo | null>(null);
  const [filters, setFilters] = useState<Filters>(loadFilters);
  const [selected, setSelected] = useState<{ kind: "plz"; idx: number } | { kind: "unit"; unit: Unit } | null>(null);
  const [openContact, setOpenContact] = useState<string | null>(null);
  const [marketPlz, setMarketPlz] = useState<{ plz: string; place: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const popupRef = useRef<MlPopup | null>(null);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify(filters));
  }, [filters]);

  useEffect(() => {
    loadMapData()
      .then(setData)
      .catch(() => setData(null));
    request<{ plants: OurPlant[] }>("/api/admin/map/our-plants")
      .then((r) => setOurs(r.plants))
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : String(e)));
  }, []);

  const asOfYear = data ? Number(data.asOf.slice(0, 4)) : new Date().getFullYear();
  const ourBySee = useMemo(() => {
    const m = new Map<number, OurPlant[]>();
    for (const p of ours) {
      const n = Number(p.see.replace(/^SEE/, ""));
      if (!Number.isFinite(n)) continue;
      m.set(n, [...(m.get(n) ?? []), p]);
    }
    return m;
  }, [ours]);

  /** Gefilterte Anlagen: Punkte (mit Koordinaten) und Summen je PLZ (ohne Koordinaten). */
  const view = useMemo(() => {
    if (!data) return null;
    const agg = new Map<number, PlzAgg>();
    const points: Unit[] = [];
    let n = 0;
    let kwp = 0;
    let withCoords = 0;
    let oursShown = 0;
    for (const u of data.units) {
      const isOurs = ourBySee.has(u[0]);
      if (!matches(u, filters, asOfYear, isOurs)) continue;
      n++;
      kwp += u[2];
      if (isOurs) oursShown++;
      const a = agg.get(u[1]) ?? { idx: u[1], n: 0, kwp: 0, storage: 0, ours: 0, oursKwp: 0, points: 0 };
      if (u[5] !== null && u[6] !== null) {
        points.push(u);
        withCoords++;
        a.points++;
      } else {
        a.n++;
        a.kwp += u[2];
        if (u[4] & F_STORAGE) a.storage++;
        if (isOurs) {
          a.ours++;
          a.oursKwp += u[2];
        }
      }
      agg.set(u[1], a);
    }
    return { agg, points, n, kwp, withCoords, oursShown };
  }, [data, filters, ourBySee, asOfYear]);

  /** Eigene Anlagen, die nicht im Registerauszug stehen (neuer als der Export oder außerhalb des Umkreises). */
  const oursMissing = useMemo(() => {
    if (!data) return [];
    const seen = new Set(data.units.map((u) => u[0]));
    return ours.filter((p) => !seen.has(Number(p.see.replace(/^SEE/, ""))));
  }, [data, ours]);

  // Karte anlegen, sobald Daten und Stand der Hintergrundkarte bekannt sind (neu, wenn eine neue Fassung fertig ist).
  const basemapKey = basemap === null ? undefined : (basemap.ready?.version ?? "none");
  const basemapRef = useRef<BasemapInfo | null>(null);
  basemapRef.current = basemap;
  useEffect(() => {
    if (!data || basemapKey === undefined || !mapEl.current) return;
    let cancelled = false;
    let created: MlMap | null = null;
    void import("maplibre-gl").then((ml) => {
      if (cancelled || !mapEl.current) return;
      ml.setWorkerUrl(workerUrl);
      const origin = window.location.origin;
      const ready = basemapRef.current?.ready ?? null;
      const map = new ml.Map({
        container: mapEl.current,
        style: {
          version: 8,
          glyphs: `${origin}/map/fonts/{fontstack}/{range}.pbf`,
          sprite: `${origin}/map/sprites/light`,
          sources: ready
            ? {
                protomaps: {
                  type: "vector",
                  tiles: [`${origin}/api/admin/map/tiles/${ready.version}/{z}/{x}/{y}.mvt`],
                  maxzoom: ready.maxZoom,
                  bounds: ready.bbox,
                  attribution:
                    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>-Mitwirkende · Protomaps · Anlagen: Marktstammdatenregister (dl-de/by-2-0)',
                },
              }
            : {},
          layers: ready
            ? layers("protomaps", namedFlavor("light"), { lang: "de" })
            : [{ id: "background", type: "background", paint: { "background-color": "#f2f2ee" } }],
        },
        center: [data.origin.lon, data.origin.lat],
        zoom: 8,
        minZoom: 6,
        maxZoom: 17,
        maxBounds: ready
          ? [
              [ready.bbox[0] - 0.5, ready.bbox[1] - 0.3],
              [ready.bbox[2] + 0.5, ready.bbox[3] + 0.3],
            ]
          : undefined,
        attributionControl: { compact: true },
      });
      created = map;
      map.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
      map.addControl(new ml.ScaleControl({ unit: "metric" }), "bottom-left");
      popupRef.current = new ml.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "map-tip" });
      map.on("load", () => {
        if (cancelled) return;
        map.addSource("plz", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        map.addSource("units", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        const sized = (field: string, lo: number, hi: number) =>
          ["interpolate", ["linear"], ["zoom"], 7, ["*", ["sqrt", ["get", field]], lo], 13, ["*", ["sqrt", ["get", field]], hi]] as unknown as number;
        map.addLayer({
          id: "plz-others",
          type: "circle",
          source: "plz",
          filter: [">", ["get", "v"], 0],
          paint: {
            "circle-radius": sized("v", 0.4, 2.6),
            "circle-color": C_OTHERS,
            "circle-opacity": 0.22,
            "circle-stroke-color": C_OTHERS,
            "circle-stroke-width": 1,
            "circle-stroke-opacity": 0.45,
          },
        });
        map.addLayer({
          id: "plz-ours",
          type: "circle",
          source: "plz",
          filter: [">", ["get", "ov"], 0],
          paint: {
            "circle-radius": sized("ov", 1.2, 4),
            "circle-color": C_OURS,
            "circle-opacity": 0.75,
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 2,
          },
        });
        map.addLayer({
          id: "units",
          type: "circle",
          source: "units",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, ["case", ["get", "ours"], 3.5, 1.4], 11, ["case", ["get", "ours"], 6, 3.5], 14, ["case", ["get", "ours"], 9, 7]] as unknown as number,
            "circle-color": ["case", ["get", "ours"], C_OURS, "#1d3f6e"] as unknown as string,
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, ["case", ["get", "ours"], 1.5, 0], 12, 2] as unknown as number,
          },
        });
        map.addLayer({
          id: "unit-selected",
          type: "circle",
          source: "units",
          filter: ["==", ["get", "see"], -1],
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, 6, 14, 13] as unknown as number,
            "circle-color": "rgba(0,0,0,0)",
            "circle-stroke-color": "#e0a100",
            "circle-stroke-width": 3,
          },
        });
        mapRef.current = map;
        setMapReady(true);
      });
    });
    return () => {
      cancelled = true;
      popupRef.current?.remove();
      created?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [data, basemapKey]);

  // Daten in die Karte schreiben, wenn sich Filter oder Daten ändern.
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !data || !view) return;
    const kwpMetric = filters.metric === "kwp";
    const plzFeatures = [...view.agg.values()]
      .filter((a) => a.n > 0)
      .map((a) => {
        const [plz, lat, lon, place] = data.plz[a.idx]!;
        const othersN = a.n - a.ours;
        const othersKwp = a.kwp - a.oursKwp;
        return {
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: [lon, lat] },
          properties: {
            idx: a.idx,
            plz,
            place,
            n: a.n,
            kwp: a.kwp,
            ours: a.ours,
            // Kreisgröße: Fläche ∝ Anzahl bzw. Leistung (kWp / 10, damit Kreise vergleichbar groß bleiben)
            v: kwpMetric ? (filters.show === "ours" ? 0 : othersKwp / 10) : filters.show === "ours" ? 0 : othersN,
            ov: kwpMetric ? a.oursKwp / 10 : a.ours,
          },
        };
      });
    const unitFeatures = view.points.map((u) => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [u[6]!, u[5]!] },
      properties: { see: u[0], ours: ourBySee.has(u[0]) },
    }));
    (map.getSource("plz") as GeoJSONSource).setData({ type: "FeatureCollection", features: plzFeatures });
    (map.getSource("units") as GeoJSONSource).setData({ type: "FeatureCollection", features: unitFeatures });
  }, [mapReady, data, view, filters.metric, filters.show, ourBySee]);

  // Ausgewählte Anlage hervorheben.
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !map.getLayer("unit-selected")) return;
    map.setFilter("unit-selected", ["==", ["get", "see"], selected?.kind === "unit" ? selected.unit[0] : -1]);
  }, [mapReady, selected]);

  // Hinweis beim Überfahren, Auswahl beim Klick.
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !data) return;
    const unitBySee = new Map(data.units.map((u) => [u[0], u]));
    const onMove = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      map.getCanvas().style.cursor = "pointer";
      const p = f.properties as Record<string, unknown>;
      let html: string;
      if (f.layer.id === "units") {
        const u = unitBySee.get(Number(p.see));
        if (!u) return;
        const owner = ourBySee.get(u[0]);
        html = `<strong>${fmt1.format(u[2])} kWp</strong> · ${ymText(u[3])}${owner ? `<br><span class="map-tip-ours">Unsere Anlage: ${escapeHtml(owner[0]!.name)}</span>` : ""}<br><span class="map-tip-hint">Klicken für Details</span>`;
      } else {
        html = `<strong>${escapeHtml(String(p.plz))} ${escapeHtml(String(p.place))}</strong><br>${fmt.format(Number(p.n))} Anlagen · ${fmt.format(Number(p.kwp))} kWp${Number(p.ours) ? `<br><span class="map-tip-ours">davon unsere: ${fmt.format(Number(p.ours))}</span>` : ""}`;
      }
      popupRef.current?.setLngLat(e.lngLat).setHTML(html).addTo(map);
    };
    const onLeave = () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    };
    const onClick = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties as Record<string, unknown>;
      // Das Detailfenster liegt links oben über der Karte – angeklickte Stelle notfalls daneben schieben.
      if (e.point.x < 400 && map.getCanvas().clientWidth > 800) map.panBy([e.point.x - 560, 0], { duration: 400 });
      if (f.layer.id === "units") {
        const u = unitBySee.get(Number(p.see));
        if (u) setSelected({ kind: "unit", unit: u });
      } else {
        setSelected({ kind: "plz", idx: Number(p.idx) });
      }
    };
    const ids = ["units", "plz-ours", "plz-others"];
    for (const id of ids) {
      map.on("mousemove", id, onMove);
      map.on("mouseleave", id, onLeave);
      map.on("click", id, onClick);
    }
    return () => {
      for (const id of ids) {
        map.off("mousemove", id, onMove);
        map.off("mouseleave", id, onLeave);
        map.off("click", id, onClick);
      }
    };
  }, [mapReady, data, ourBySee]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const toggle = <K extends "sizes" | "mount">(k: K, v: Filters[K][number]) =>
    setFilters((f) => {
      const list = f[k] as string[];
      return { ...f, [k]: list.includes(v) ? list.filter((x) => x !== v) : [...list, v] };
    });

  if (data === null) {
    return (
      <div className="card">
        <h1>Karte</h1>
        <p className="muted">Die Kartendaten aus dem Marktstammdatenregister fehlen noch (Datei /data/mastr/map.json.gz).</p>
      </div>
    );
  }

  const sel = selected;
  return (
    <div className="map-page">
      <aside className="map-side">
        <h1>Karte</h1>
        <BasemapCard onChange={setBasemap} />
        {error && <p className="error">{error}</p>}

        <section className="map-filter">
          <h3>Anlagen</h3>
          <div className="seg">
            {(
              [
                ["all", "Alle"],
                ["ours", "Nur unsere"],
                ["others", "Ohne unsere"],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" className={filters.show === id ? "on" : ""} onClick={() => set("show", id)}>
                {label}
              </button>
            ))}
          </div>
          <h3>Größe</h3>
          {SIZES.map((s) => (
            <label key={s.id} className="check">
              <input type="checkbox" checked={filters.sizes.includes(s.id)} onChange={() => toggle("sizes", s.id)} /> {s.label}
            </label>
          ))}
          <h3>Speicher</h3>
          <select value={filters.storage} onChange={(e) => set("storage", e.target.value as Filters["storage"])}>
            <option value="any">egal</option>
            <option value="yes">mit Speicher</option>
            <option value="no">ohne Speicher</option>
          </select>
          <h3>Inbetriebnahme</h3>
          <div className="map-years">
            <input inputMode="numeric" placeholder="von Jahr" value={filters.yearFrom} onChange={(e) => set("yearFrom", e.target.value.replace(/\D/g, "").slice(0, 4))} />
            <span>–</span>
            <input inputMode="numeric" placeholder="bis Jahr" value={filters.yearTo} onChange={(e) => set("yearTo", e.target.value.replace(/\D/g, "").slice(0, 4))} />
          </div>
          <h3>EEG-Vergütung</h3>
          <select value={filters.eeg} onChange={(e) => set("eeg", e.target.value as Filters["eeg"])}>
            <option value="any">egal</option>
            <option value="ended">bereits ausgelaufen</option>
            <option value="soon">endet bis Ende {asOfYear + 2}</option>
          </select>
          <h3>Bauart</h3>
          {(
            [
              ["building", "Dach / Gebäude"],
              ["ground", "Freifläche"],
              ["other", "sonstige"],
            ] as const
          ).map(([id, label]) => (
            <label key={id} className="check">
              <input type="checkbox" checked={filters.mount.includes(id)} onChange={() => toggle("mount", id)} /> {label}
            </label>
          ))}
          <h3>Status</h3>
          <select value={filters.status} onChange={(e) => set("status", e.target.value as Filters["status"])}>
            <option value="operating">in Betrieb</option>
            <option value="planned">in Planung</option>
            <option value="all">alle</option>
          </select>
          <h3>Kreisgröße nach</h3>
          <div className="seg">
            <button type="button" className={filters.metric === "count" ? "on" : ""} onClick={() => set("metric", "count")}>
              Anzahl
            </button>
            <button type="button" className={filters.metric === "kwp" ? "on" : ""} onClick={() => set("metric", "kwp")}>
              Leistung
            </button>
          </div>
          <button type="button" className="linklike" onClick={() => setFilters(DEFAULT_FILTERS)}>
            Filter zurücksetzen
          </button>
        </section>

        {view && (
          <section className="map-sum">
            <div>
              <strong>{fmt.format(view.n)}</strong> Anlagen · <strong>{fmt.format(view.kwp)}</strong> kWp
            </div>
            <div className="muted">
              {fmt.format(view.withCoords)} mit genauem Standort, {fmt.format(view.n - view.withCoords)} nur je PLZ
            </div>
            <div className="muted">davon unsere: {fmt.format(view.oursShown)}</div>
            {oursMissing.length > 0 && filters.show !== "others" && (
              <div className="muted">
                {oursMissing.length} eigene Anlage(n) nicht im Registerauszug (neuer als der Datenstand oder außerhalb des Gebiets)
              </div>
            )}
          </section>
        )}

        <section className="map-legend">
          <div>
            <span className="dot" style={{ background: C_OTHERS, opacity: 0.5 }} /> Anlagen je PLZ (ohne veröffentlichten Standort)
          </div>
          <div>
            <span className="dot small" style={{ background: "#1d3f6e" }} /> Anlage mit genauem Standort
          </div>
          <div>
            <span className="dot" style={{ background: C_OURS }} /> unsere Anlagen
          </div>
          <p className="muted small">
            Kleine Anlagen veröffentlicht das Register ohne Standort – sie stehen gesammelt in der Mitte ihrer PLZ.
            Stand der Registerdaten: {data ? new Date(`${data.asOf}T12:00:00Z`).toLocaleDateString("de-DE") : "…"}.
          </p>
        </section>

      </aside>
      <div className="map-main">
        <div className="map-canvas" ref={mapEl}>
          {data === undefined && <div className="map-loading">Karte wird geladen …</div>}
        </div>
        {sel && data && <Detail sel={sel} data={data} view={view} ourBySee={ourBySee} ours={ours} onContact={setOpenContact} onMarket={setMarketPlz} onClose={() => setSelected(null)} />}
      </div>
      {openContact && <ContactModal id={openContact} onClose={() => setOpenContact(null)} />}
      {marketPlz && <MarketUnitsModal plz={marketPlz.plz} place={marketPlz.place} filter="all" onClose={() => setMarketPlz(null)} />}
    </div>
  );
}

function Detail(props: {
  sel: { kind: "plz"; idx: number } | { kind: "unit"; unit: Unit };
  data: MapData;
  view: { agg: Map<number, PlzAgg> } | null;
  ourBySee: Map<number, OurPlant[]>;
  ours: OurPlant[];
  onContact: (id: string) => void;
  onMarket: (p: { plz: string; place: string }) => void;
  onClose: () => void;
}) {
  const { sel, data } = props;
  if (sel.kind === "unit") {
    const u = sel.unit;
    const [plz, , , place] = data.plz[u[1]]!;
    const owners = props.ourBySee.get(u[0]) ?? [];
    const f = u[4];
    return (
      <section className="map-detail">
        <button type="button" className="map-detail-close" onClick={props.onClose} aria-label="Schließen">
          ✕
        </button>
        <h3>
          {fmt1.format(u[2])} kWp <span className="muted">· {ymText(u[3])}</span>
        </h3>
        <p className="muted small">
          {plz} {place} · {f & F_BALCONY ? "Balkonkraftwerk" : f & F_GROUND ? "Freifläche" : f & F_OTHER ? "sonstige Bauart" : "Dach / Gebäude"}
          {f & F_PLANNED ? " · geplant" : ""}
        </p>
        <UnitRegister see={seeText(u[0])} plz={plz} />
        {owners.map((o) => (
          <button key={o.contactId} type="button" className="linklike" onClick={() => props.onContact(o.contactId)}>
            Unsere Anlage: {o.name}
          </button>
        ))}
        <div>
          <button type="button" className="secondary" onClick={() => props.onMarket({ plz, place })}>
            Alle Anlagen in {plz} ansehen
          </button>
        </div>
      </section>
    );
  }
  const [plz, , , place] = data.plz[sel.idx]!;
  const a = props.view?.agg.get(sel.idx);
  const ourHere = props.ours.filter((p) => p.plz === plz);
  return (
    <section className="map-detail">
      <button type="button" className="map-detail-close" onClick={props.onClose} aria-label="Schließen">
        ✕
      </button>
      <h3>
        {plz} {place}
      </h3>
      {a ? (
        <p>
          {fmt.format(a.n)} Anlagen ohne genauen Standort ({fmt.format(a.kwp)} kWp, {fmt.format(a.storage)} mit Speicher)
          {a.points > 0 && <>, dazu {fmt.format(a.points)} mit Standort</>} – nach den aktuellen Filtern.
        </p>
      ) : (
        <p className="muted">Keine Anlagen nach den aktuellen Filtern.</p>
      )}
      <button type="button" className="secondary" onClick={() => props.onMarket({ plz, place })}>
        Alle Anlagen dieser PLZ ansehen
      </button>
      {ourHere.length > 0 && (
        <>
          <h4>Unsere Anlagen in {plz}</h4>
          <ul className="map-ours">
            {ourHere.map((o) => (
              <li key={`${o.contactId}-${o.see}`}>
                <button type="button" className="linklike" onClick={() => props.onContact(o.contactId)}>
                  {o.name}
                </button>{" "}
                <span className="muted">{o.kwp !== null ? `${fmt1.format(o.kwp)} kWp` : o.see}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
