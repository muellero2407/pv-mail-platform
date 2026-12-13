import { Hono } from "hono";
import { BRAND_PRESETS, type BrandPreset } from "@pv/shared";
import { DEFAULT_BRAND, loadBrandTemplates, MAX_BRAND_TEMPLATES, newTemplateId, normalizeBrand, saveBrandTemplates } from "../brand/settings.js";
import { newId } from "../lib/ids.js";
import type { AppDeps, AppEnv } from "../types.js";

export const MAX_UPLOAD = 5 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
const KINDS = new Set(["image", "video_thumbnail", "logo"]);

export const imageUrl = (base: string | undefined, key: string) => `${(base ?? "").replace(/\/+$/, "")}/f/${key}`;

/**
 * Einmaliger HubSpot-Import (Dezember 2026): Bilder dürfen nur von diesen Hosts übernommen werden.
 * Nach Abschluss des Imports mitsamt Route `/import-url` und Admin-Knopf entfernen.
 */
export function isImportableImageHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "info.mueller-systems.eu" || /(^|\.)hubspotusercontent(-[a-z0-9]+)?\.net$/.test(h) || /(^|\.)hubspot\.net$/.test(h) || /(^|\.)hubspot\.com$/.test(h);
}

/** Holt ein Bild von einem erlaubten Host (https, höchstens 3 Weiterleitungen zu erlaubten Hosts, ≤ 5 MB). */
export async function fetchImportImage(fetchFn: (input: string, init?: RequestInit) => Promise<Response>, raw: string): Promise<{ bytes: ArrayBuffer; type: string; name: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid_url");
  }
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" || !isImportableImageHost(url.hostname)) throw new Error("host_not_allowed");
    const res = await fetchFn(url.toString(), { redirect: "manual", headers: { accept: "image/*" } });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("bad_redirect");
      url = new URL(loc, url);
      continue;
    }
    if (!res.ok) throw new Error(`http_${res.status}`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!TYPES[type]) throw new Error("unsupported_type");
    const bytes = await res.arrayBuffer();
    if (!bytes.byteLength) throw new Error("empty");
    if (bytes.byteLength > MAX_UPLOAD) throw new Error("too_large");
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "").slice(0, 200) || "hubspot-bild";
    return { bytes, type, name };
  }
  throw new Error("too_many_redirects");
}

/** Video-Adresse → Vorschaubild-Quelle. Nur YouTube und Vimeo (feste Hosts). */
export function videoSource(raw: string): { provider: "youtube" | "vimeo"; id: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let yt: string | null = null;
  if (host === "youtu.be") yt = u.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") yt = u.searchParams.get("v");
    else yt = /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null;
  }
  if (yt && /^[\w-]{6,20}$/.test(yt)) return { provider: "youtube", id: yt, url: `https://www.youtube.com/watch?v=${yt}` };
  if (host === "vimeo.com") {
    const id = /^\/(\d{4,12})(?:\/|$)/.exec(u.pathname)?.[1];
    if (id) return { provider: "vimeo", id, url: `https://vimeo.com/${id}` };
  }
  return null;
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Lädt das Vorschaubild serverseitig (keine Daten der Empfänger an YouTube/Vimeo). */
export async function fetchVideoThumbnail(fetchFn: Fetcher, src: NonNullable<ReturnType<typeof videoSource>>): Promise<{ bytes: ArrayBuffer; type: string; title: string | null }> {
  const get = async (url: string) => {
    const res = await fetchFn(url, { redirect: "manual" });
    if (!res.ok) throw new Error(`Abruf fehlgeschlagen (${res.status})`);
    return res;
  };
  if (src.provider === "youtube") {
    let res: Response;
    try {
      res = await get(`https://img.youtube.com/vi/${src.id}/maxresdefault.jpg`);
    } catch {
      res = await get(`https://img.youtube.com/vi/${src.id}/hqdefault.jpg`);
    }
    return { bytes: await res.arrayBuffer(), type: "image/jpeg", title: null };
  }
  const meta = (await (await get(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(src.url)}&width=1280`)).json()) as {
    thumbnail_url?: string;
    title?: string;
  };
  const thumb = meta.thumbnail_url ?? "";
  if (!/^https:\/\/i\.vimeocdn\.com\//.test(thumb)) throw new Error("Kein Vorschaubild gefunden");
  const res = await get(thumb);
  return { bytes: await res.arrayBuffer(), type: res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg", title: meta.title ?? null };
}

export function brandRoutes() {
  const app = new Hono<AppEnv>();
  const now = () => new Date().toISOString();

  /** Alle Vorlagen, Standard-Vorlage (brand), Ausgangspunkte und Nutzung durch Entwürfe. */
  app.get("/", async (c) => {
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    const usage = await c.env.DB.prepare(`SELECT coalesce(brand_id, ?) AS id, COUNT(*) AS n FROM campaigns WHERE status = 'draft' GROUP BY 1`)
      .bind(t.defaultId)
      .all<{ id: string; n: number }>();
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    return c.json({
      brand: t.items.find((i) => i.id === t.defaultId)!.brand,
      templates: t,
      drafts: Object.fromEntries(usage.results.map((r) => [r.id, r.n])),
      presets: BRAND_PRESETS,
      defaults: DEFAULT_BRAND,
      builtinLogoUrl: base ? `${base}/f/logo.png` : null,
      companyName: c.env.MAIL_FROM_NAME ?? "",
    });
  });

  /** Neue Vorlage: Kopie einer bestehenden (from = Vorlagen-ID) oder eines Ausgangspunkts (preset). */
  app.post("/templates", async (c) => {
    const body = await c.req.json<{ name?: unknown; from?: unknown; preset?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    if (t.items.length >= MAX_BRAND_TEMPLATES) return c.json({ error: "too_many_templates" }, 400);
    const source =
      typeof body.preset === "string" && body.preset in BRAND_PRESETS
        ? BRAND_PRESETS[body.preset as BrandPreset].brand
        : (t.items.find((i) => i.id === body.from) ?? t.items.find((i) => i.id === t.defaultId)!).brand;
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : "Neue Vorlage";
    if (t.items.some((i) => i.name.toLowerCase() === name.toLowerCase())) return c.json({ error: "name_taken" }, 409);
    const id = newTemplateId();
    t.items.push({ id, name, brand: normalizeBrand(source, c.env.PUBLIC_BASE_URL) });
    await saveBrandTemplates(c.env.DB, t, c.get("user").email, now());
    return c.json({ id }, 201);
  });

  /** Vorlage ändern (Name und/oder Inhalt). */
  app.put("/templates/:id", async (c) => {
    const body = await c.req.json<{ name?: unknown; brand?: unknown }>().catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    const item = t.items.find((i) => i.id === c.req.param("id"));
    if (!item) return c.json({ error: "not_found" }, 404);
    if (typeof body.name === "string") {
      const name = body.name.trim().slice(0, 80);
      if (!name) return c.json({ error: "name_missing" }, 400);
      if (t.items.some((i) => i.id !== item.id && i.name.toLowerCase() === name.toLowerCase())) return c.json({ error: "name_taken" }, 409);
      item.name = name;
    }
    if (body.brand) item.brand = normalizeBrand(body.brand, c.env.PUBLIC_BASE_URL);
    await saveBrandTemplates(c.env.DB, t, c.get("user").email, now());
    return c.json({ id: item.id, name: item.name, brand: item.brand });
  });

  app.post("/templates/:id/default", async (c) => {
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    if (!t.items.some((i) => i.id === c.req.param("id"))) return c.json({ error: "not_found" }, 404);
    t.defaultId = c.req.param("id");
    await saveBrandTemplates(c.env.DB, t, c.get("user").email, now());
    return c.json({ ok: true });
  });

  /** Löschen: nicht die Standard-Vorlage; Entwürfe damit wechseln auf den Standard. Versendete Newsletter bleiben unverändert. */
  app.delete("/templates/:id", async (c) => {
    const id = c.req.param("id");
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    if (!t.items.some((i) => i.id === id)) return c.json({ error: "not_found" }, 404);
    if (id === t.defaultId) return c.json({ error: "is_default" }, 409);
    t.items = t.items.filter((i) => i.id !== id);
    await saveBrandTemplates(c.env.DB, t, c.get("user").email, now());
    await c.env.DB.prepare(`UPDATE campaigns SET brand_id = NULL WHERE brand_id = ? AND status = 'draft'`).bind(id).run();
    return c.json({ ok: true });
  });

  /** Ältere Schnittstelle: Standard-Vorlage speichern. */
  app.put("/", async (c) => {
    const body = await c.req.json<{ brand?: unknown }>().catch(() => null);
    if (!body?.brand) return c.json({ error: "invalid_json" }, 400);
    const t = await loadBrandTemplates(c.env.DB, c.env.PUBLIC_BASE_URL);
    const item = t.items.find((i) => i.id === t.defaultId)!;
    item.brand = normalizeBrand(body.brand, c.env.PUBLIC_BASE_URL);
    await saveBrandTemplates(c.env.DB, t, c.get("user").email, now());
    return c.json({ brand: item.brand });
  });
  return app;
}

export function assetRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const offset = Math.max(0, Number(c.req.query("offset")) || 0);
    const rows = await c.env.DB.prepare(
      `SELECT id, object_key, content_type, size, width, height, name, kind, created_at FROM assets
       WHERE kind IN ('image','logo') ORDER BY created_at DESC, id DESC LIMIT 60 OFFSET ?`,
    )
      .bind(offset)
      .all<{ object_key: string }>();
    return c.json({
      configured: !!c.env.IMAGES,
      items: rows.results.map((r) => ({ ...r, url: imageUrl(c.env.PUBLIC_BASE_URL, r.object_key) })),
    });
  });

  /** Upload als Rohdaten (Content-Type image/*, Header x-pv-upload: 1). Bilder werden im Browser vorher verkleinert. */
  app.post("/", async (c) => {
    if (!c.env.IMAGES) return c.json({ error: "storage_not_configured" }, 503);
    const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const ext = TYPES[type];
    if (!ext) return c.json({ error: "unsupported_type" }, 415);
    const length = Number(c.req.header("content-length") ?? "0");
    if (length > MAX_UPLOAD) return c.json({ error: "too_large" }, 413);
    const bytes = await c.req.arrayBuffer();
    if (!bytes.byteLength) return c.json({ error: "empty" }, 400);
    if (bytes.byteLength > MAX_UPLOAD) return c.json({ error: "too_large" }, 413);

    const dim = (h: string) => {
      const n = Number(c.req.header(h));
      return Number.isInteger(n) && n > 0 && n < 20000 ? n : null;
    };
    let name: string | null = null;
    try {
      name = decodeURIComponent(c.req.header("x-asset-name") ?? "").slice(0, 200) || null;
    } catch {
      name = null;
    }
    const kindHeader = c.req.header("x-asset-kind") ?? "image";
    const kind = KINDS.has(kindHeader) ? kindHeader : "image";
    const id = newId();
    const key = `img/${id}.${ext}`;
    await c.env.IMAGES.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
    const now = new Date().toISOString();
    await c.env.DB.prepare(
      `INSERT INTO assets (id, object_key, content_type, size, width, height, name, kind, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, key, type, bytes.byteLength, dim("x-image-width"), dim("x-image-height"), name, kind, now, c.get("user").email)
      .run();
    return c.json({ id, url: imageUrl(c.env.PUBLIC_BASE_URL, key), width: dim("x-image-width"), height: dim("x-image-height") }, 201);
  });

  /**
   * Bild aus der Mediathek löschen. Gesperrt, wenn ein geplanter/versendeter Newsletter oder eine Markenvorlage es nutzt
   * (sonst fehlt es in bereits verschickten Mails). Nutzen Entwürfe es, nur mit ?force=1 (Rückfrage im Browser).
   */
  app.delete("/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return c.json({ error: "not_found" }, 404);
    const db = c.env.DB;
    const asset = await db.prepare(`SELECT id, object_key FROM assets WHERE id = ?`).bind(id).first<{ id: string; object_key: string }>();
    if (!asset) return c.json({ error: "not_found" }, 404);
    const use = await db
      .prepare(
        `SELECT sum(CASE WHEN c.status = 'draft' THEN 1 ELSE 0 END) AS drafts, sum(CASE WHEN c.status <> 'draft' THEN 1 ELSE 0 END) AS sent
         FROM campaigns c JOIN templates t ON t.id = c.template_id
         WHERE instr(coalesce(t.design_json, ''), ?) > 0 OR instr(coalesce(t.html, ''), ?) > 0`,
      )
      .bind(id, id)
      .first<{ drafts: number | null; sent: number | null }>();
    const brand = await db.prepare(`SELECT 1 AS x FROM settings WHERE key IN ('brand', 'brand_templates') AND instr(value, ?) > 0`).bind(id).first();
    const drafts = use?.drafts ?? 0;
    const sent = use?.sent ?? 0;
    if (sent > 0 || brand) return c.json({ error: "in_use_locked", sent, brand: !!brand, drafts }, 409);
    if (drafts > 0 && c.req.query("force") !== "1") return c.json({ error: "in_use_drafts", drafts }, 409);
    if (c.env.IMAGES) await c.env.IMAGES.delete(asset.object_key);
    await db.prepare(`DELETE FROM assets WHERE id = ?`).bind(id).run();
    return c.json({ ok: true });
  });

  /** Einmaliger HubSpot-Import: Bild von erlaubtem Host übernehmen. Body: { url }. */
  app.post("/import-url", async (c) => {
    if (!c.env.IMAGES) return c.json({ error: "storage_not_configured" }, 503);
    const body = await c.req.json<{ url?: unknown }>().catch(() => ({}) as { url?: unknown });
    if (typeof body.url !== "string" || body.url.length > 2000) return c.json({ error: "invalid_url" }, 400);
    let img: Awaited<ReturnType<typeof fetchImportImage>>;
    try {
      img = await fetchImportImage(deps.videoFetch ?? ((i, init) => fetch(i, init)), body.url);
    } catch (err) {
      const code = err instanceof Error ? err.message : "fetch_failed";
      return c.json({ error: code }, code === "host_not_allowed" || code === "invalid_url" ? 400 : 502);
    }
    const id = newId();
    const key = `img/${id}.${TYPES[img.type]}`;
    await c.env.IMAGES.put(key, img.bytes, { httpMetadata: { contentType: img.type, cacheControl: "public, max-age=31536000, immutable" } });
    await c.env.DB.prepare(
      `INSERT INTO assets (id, object_key, content_type, size, width, height, name, kind, created_at, created_by) VALUES (?, ?, ?, ?, NULL, NULL, ?, 'image', ?, ?)`,
    )
      .bind(id, key, img.type, img.bytes.byteLength, img.name, new Date().toISOString(), c.get("user").email)
      .run();
    return c.json({ id, url: imageUrl(c.env.PUBLIC_BASE_URL, key) }, 201);
  });

  /** Vorschaubild eines YouTube-/Vimeo-Videos (Rohbild; das Play-Symbol setzt der Browser darauf, dann normaler Upload). */
  app.get("/video-thumbnail", async (c) => {
    const src = videoSource(c.req.query("url") ?? "");
    if (!src) return c.json({ error: "unsupported_video" }, 400);
    try {
      const thumb = await fetchVideoThumbnail(deps.videoFetch ?? ((i, init) => fetch(i, init)), src);
      c.header("Content-Type", thumb.type);
      c.header("Cache-Control", "no-store");
      c.header("X-Video-Url", src.url);
      if (thumb.title) c.header("X-Video-Title", encodeURIComponent(thumb.title.slice(0, 200)));
      return c.body(thumb.bytes);
    } catch (err) {
      console.warn("Video-Vorschaubild:", err instanceof Error ? err.message : err);
      return c.json({ error: "thumbnail_failed" }, 502);
    }
  });

  return app;
}
