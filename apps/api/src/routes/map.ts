import { Hono } from "hono";
import type { AppDeps, AppEnv } from "../types.js";
import { cancelBasemap, isBasemapVersion, loadBasemapState, readTile, startBasemap, stepBasemap } from "../map/basemap.js";

/**
 * Karte der PV-Anlagen (Wunsch des Nutzers 2026-12-18): eigene Hintergrundkarte in R2 und eigene Anlagen.
 * Die Registerdaten selbst lädt der Browser als Datei aus den Admin-Assets (/data/mastr/map.json.gz).
 */
export function mapRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const fetcher = (deps.mapFetch ?? fetch) as typeof fetch;

  app.get("/basemap", async (c) => {
    const state = await loadBasemapState(c.env.DB);
    return c.json({
      ready: state.ready,
      run: state.run
        ? {
            version: state.run.version,
            build: state.run.build,
            startedAt: state.run.startedAt,
            by: state.run.by,
            partsDone: state.run.parts.length,
            partsTotal: state.run.partsTotal,
            tiles: state.run.tiles,
            totalBytes: state.run.totalBytes,
          }
        : null,
      lastError: state.lastError,
      hasBucket: !!c.env.IMAGES,
    });
  });

  /** Karte einrichten bzw. aktualisieren (lädt rund 400 MB freie OpenStreetMap-Daten von Protomaps nach R2). */
  app.post("/basemap/start", async (c) => {
    const body = await c.req.json<{ confirm?: unknown }>().catch(() => ({}) as { confirm?: unknown });
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    if (!c.env.IMAGES) return c.json({ error: "no_bucket" }, 503);
    try {
      const state = await startBasemap(c.env, c.get("user").email, fetcher);
      return c.json({ ok: true, version: state.run?.version ?? null });
    } catch (e) {
      return c.json({ error: "basemap_failed", message: e instanceof Error ? e.message : String(e) }, 502);
    }
  });

  /** Ein Teil kopieren (die geöffnete Seite ruft das wiederholt auf). */
  app.post("/basemap/step", async (c) => {
    const result = await stepBasemap(c.env, fetcher);
    const state = await loadBasemapState(c.env.DB);
    return c.json({
      result,
      partsDone: state.run?.parts.length ?? null,
      partsTotal: state.run?.partsTotal ?? null,
      ready: state.ready,
      lastError: state.lastError,
    });
  });

  app.post("/basemap/cancel", async (c) => {
    await cancelBasemap(c.env, c.get("user").email);
    return c.json({ ok: true });
  });

  /** Vektorkachel (gzip-komprimiert, so wie gespeichert). Die Fassung steht in der Adresse → unveränderlich. */
  app.get("/tiles/:version/:z/:x/:y", async (c) => {
    const { version } = c.req.param();
    const z = Number(c.req.param("z"));
    const x = Number(c.req.param("x"));
    const y = Number(c.req.param("y").replace(/\.(mvt|pbf)$/, ""));
    if (!c.env.IMAGES || !isBasemapVersion(version) || ![z, x, y].every(Number.isInteger)) return c.body(null, 404);
    const body = await readTile(c.env.IMAGES, version, z, x, y);
    if (!body) return new Response(null, { status: 204, headers: { "cache-control": "private, max-age=86400" } });
    return new Response(body, {
      headers: {
        "content-type": "application/vnd.mapbox-vector-tile",
        "content-encoding": "gzip",
        "cache-control": "private, max-age=31536000, immutable",
      },
      encodeBody: "manual",
    });
  });

  /** Eigene Anlagen: bestätigte PV-Einheiten an Kontakten (nur Nummer, PLZ, Leistung und Name für die Karte). */
  app.get("/our-plants", async (c) => {
    const r = await c.env.DB.prepare(
      `SELECT p.mastr_nr, p.plz, p.data, c.id AS contact_id, c.first_name, c.last_name, c.company
       FROM contact_plants p JOIN contacts c ON c.id = p.contact_id
       WHERE p.status = 'linked' AND p.kind = 'pv'`,
    ).all<{ mastr_nr: string; plz: string; data: string; contact_id: string; first_name: string | null; last_name: string | null; company: string | null }>();
    const plants = r.results.map((p) => {
      let kwp: number | null = null;
      try {
        const d = JSON.parse(p.data) as { kwp?: unknown };
        kwp = typeof d.kwp === "number" ? d.kwp : null;
      } catch {
        /* ohne Leistung */
      }
      const name = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.company || "(ohne Namen)";
      return { see: p.mastr_nr, plz: p.plz, kwp, contactId: p.contact_id, name };
    });
    return c.json({ plants });
  });

  return app;
}
