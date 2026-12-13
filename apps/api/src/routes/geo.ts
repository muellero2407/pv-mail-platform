import { Hono } from "hono";
import { loadOrigin, saveOriginPlz } from "../enrichment/engine.js";
import { countPendingRoutes, loadRoutingState } from "../enrichment/routing.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Umkreis & Regionen: Firmensitz und Verteilung der Kontakte (nur Zählungen). */
export function geoRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const origin0 = await loadOrigin(db);
    const [origin, rings, districts, pending, routing, routePending] = await Promise.all([
      loadOrigin(db),
      db
        .prepare(
          `SELECT SUM(CASE WHEN distance_km <= 25 THEN 1 ELSE 0 END) AS km25,
                  SUM(CASE WHEN distance_km <= 50 THEN 1 ELSE 0 END) AS km50,
                  SUM(CASE WHEN distance_km <= 100 THEN 1 ELSE 0 END) AS km100,
                  SUM(CASE WHEN distance_km IS NOT NULL THEN 1 ELSE 0 END) AS known,
                  SUM(CASE WHEN distance_km IS NULL THEN 1 ELSE 0 END) AS unknown,
                  SUM(CASE WHEN distance_km <= 50 AND status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed50,
                  SUM(CASE WHEN drive_min <= 30 THEN 1 ELSE 0 END) AS min30,
                  SUM(CASE WHEN drive_min <= 60 THEN 1 ELSE 0 END) AS min60,
                  SUM(CASE WHEN drive_min IS NOT NULL THEN 1 ELSE 0 END) AS routed
           FROM contacts`,
        )
        .first<Record<string, number | null>>(),
      db
        .prepare(
          `SELECT geo_district AS name, geo_state AS state, COUNT(*) AS n, SUM(CASE WHEN status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed,
                  ROUND(AVG(distance_km)) AS km, ROUND(AVG(drive_min)) AS min
           FROM contacts WHERE geo_district_code IS NOT NULL GROUP BY geo_district_code ORDER BY n DESC LIMIT 15`,
        )
        .all(),
      db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE enriched_at IS NULL`).first<{ n: number }>(),
      loadRoutingState(db),
      origin0 ? countPendingRoutes(db, origin0.plz) : Promise.resolve(0),
    ]);
    return c.json({
      origin,
      rings: Object.fromEntries(Object.entries(rings ?? {}).map(([k, v]) => [k, v ?? 0])),
      districts: districts.results,
      pending: pending?.n ?? 0,
      routing: { configured: !!c.env.ORS_API_KEY?.trim(), pendingPlz: routePending, ...routing },
      attribution: "PLZ-Daten: GeoNames (www.geonames.org), Lizenz CC BY 4.0 · Fahrstrecken: openrouteservice.org / HeiGIT, Kartendaten © OpenStreetMap-Mitwirkende",
    });
  });

  app.put("/", async (c) => {
    const body = await c.req.json<{ originPostalCode?: unknown }>().catch(() => ({}) as { originPostalCode?: unknown });
    const plz = typeof body.originPostalCode === "string" ? body.originPostalCode.trim() : "";
    if (!/^\d{5}$/.test(plz)) return c.json({ error: "invalid_postal_code" }, 400);
    if (!(await saveOriginPlz(c.env.DB, plz, c.get("user").email))) return c.json({ error: "unknown_postal_code" }, 400);
    return c.json({ origin: await loadOrigin(c.env.DB) });
  });

  return app;
}
