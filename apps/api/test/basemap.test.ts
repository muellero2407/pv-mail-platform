import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { zxyToTileId } from "pmtiles";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  bboxAround,
  buildPart,
  deserializeDirectory,
  loadBasemapState,
  tileIdsInBbox,
  targetOffsets,
  type BasemapPlan,
} from "../src/map/basemap.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}

const e = env as unknown as Env;

// ---------- kleine PMTiles-Datei nach Spezifikation v3 bauen ----------

function varint(n: number, out: number[]): void {
  while (n >= 0x80) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
}

interface E {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

function serializeDirectory(entries: E[]): Uint8Array {
  const out: number[] = [];
  varint(entries.length, out);
  let last = 0;
  for (const en of entries) {
    varint(en.tileId - last, out);
    last = en.tileId;
  }
  for (const en of entries) varint(en.runLength, out);
  for (const en of entries) varint(en.length, out);
  entries.forEach((en, i) => {
    const prev = entries[i - 1];
    if (i > 0 && prev && en.offset === prev.offset + prev.length) varint(0, out);
    else varint(en.offset + 1, out);
  });
  return new Uint8Array(out);
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([data]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Archiv mit Kacheln (Inhalt = gzip von „tile z/x/y“), Wurzel verweist auf ein Blatt-Verzeichnis. */
async function buildArchive(tiles: { z: number; x: number; y: number }[], sharedId?: number): Promise<{ bytes: Uint8Array; contents: Map<number, Uint8Array> }> {
  const sorted = tiles.map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
  const contents = new Map<number, Uint8Array>();
  const chunks: Uint8Array[] = [];
  const entries: E[] = [];
  let off = 0;
  let sharedOffset: { offset: number; length: number } | null = null;
  for (const t of sorted) {
    if (sharedId !== undefined && t.id === sharedId && sharedOffset) {
      // gleicher Inhalt wie eine frühere Kachel (Protomaps legt z. B. Meer-Kacheln nur einmal ab)
      entries.push({ tileId: t.id, offset: sharedOffset.offset, length: sharedOffset.length, runLength: 1 });
      contents.set(t.id, contents.get(sorted[0]!.id)!);
      continue;
    }
    const data = await gzip(new TextEncoder().encode(`tile ${t.z}/${t.x}/${t.y} `.repeat(50)));
    contents.set(t.id, data);
    entries.push({ tileId: t.id, offset: off, length: data.length, runLength: 1 });
    if (!sharedOffset) sharedOffset = { offset: off, length: data.length };
    chunks.push(data);
    off += data.length;
  }
  const leaf = await gzip(serializeDirectory(entries));
  const root = await gzip(serializeDirectory([{ tileId: 0, offset: 0, length: leaf.length, runLength: 0 }]));
  const tileData = new Uint8Array(off);
  let p = 0;
  for (const ch of chunks) {
    tileData.set(ch, p);
    p += ch.length;
  }
  const rootOffset = 127;
  const tileDataOffset = rootOffset + root.length;
  const leafOffset = tileDataOffset + tileData.length;
  const total = leafOffset + leaf.length;
  const bytes = new Uint8Array(total);
  const dv = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PMTiles"), 0);
  bytes[7] = 3;
  const u64 = (pos: number, v: number) => {
    dv.setUint32(pos, v % 2 ** 32, true);
    dv.setUint32(pos + 4, Math.floor(v / 2 ** 32), true);
  };
  u64(8, rootOffset);
  u64(16, root.length);
  u64(24, total);
  u64(32, 0);
  u64(40, leafOffset);
  u64(48, leaf.length);
  u64(56, tileDataOffset);
  u64(64, tileData.length);
  u64(72, entries.length);
  u64(80, entries.length);
  u64(88, chunks.length);
  bytes[96] = 1; // clustered
  bytes[97] = 2; // internal gzip
  bytes[98] = 2; // tiles gzip
  bytes[99] = 1; // mvt
  bytes[100] = 0;
  bytes[101] = 14;
  dv.setInt32(102, -180e7, true);
  dv.setInt32(106, -85e7, true);
  dv.setInt32(110, 180e7, true);
  dv.setInt32(114, 85e7, true);
  bytes.set(root, rootOffset);
  bytes.set(tileData, tileDataOffset);
  bytes.set(leaf, leafOffset);
  return { bytes, contents };
}

function fakeSource(archive: Uint8Array, build: string) {
  const calls: string[] = [];
  const fetcher = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push(input);
    if (input === "https://build-metadata.protomaps.dev/builds.json") {
      return Response.json([
        { key: "20261210.pmtiles", version: "4.15.0" },
        { key: build, version: "4.15.2" },
        { key: "20991231.pmtiles", version: "5.0.0" },
      ]);
    }
    if (input !== `https://build.protomaps.com/${build}`) return new Response("nope", { status: 404 });
    const range = new Headers(init?.headers).get("Range");
    const m = range && /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!m) return new Response(archive);
    const a = Number(m[1]);
    const b = Number(m[2]);
    return new Response(archive.slice(a, b + 1), { status: 206 });
  };
  return { fetcher, calls };
}

describe("eigene Hintergrundkarte", () => {
  it("bestimmt die Kacheln im Gebiet", () => {
    const bbox = bboxAround(50.3008, 10.4689, 100);
    expect(bbox[0]).toBeLessThan(10.4689);
    expect(bbox[3]).toBeGreaterThan(50.3008);
    const ids = tileIdsInBbox(bbox, 6);
    expect(ids).toContain(zxyToTileId(0, 0, 0));
    expect(ids).toContain(zxyToTileId(6, 33, 21)); // Kachel um Bad Königshofen
    expect(ids).not.toContain(zxyToTileId(6, 0, 0));
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });

  it("liest Verzeichnisse und setzt Teile byte-genau zusammen", async () => {
    const entries = [
      { tileId: 5, offset: 0, length: 10, runLength: 1 },
      { tileId: 6, offset: 10, length: 20, runLength: 2 },
      { tileId: 9, offset: 100, length: 5, runLength: 0 },
    ];
    expect(deserializeDirectory(serializeDirectory(entries))).toEqual(entries);

    const src = new Uint8Array(1000).map((_, i) => i % 251);
    const plan: BasemapPlan = {
      srcOffsets: new Float64Array([10, 50, 400, 700]),
      lengths: new Uint32Array([30, 7, 100, 3]),
      tileIds: new Uint32Array([1, 2, 3, 4]),
      contentIdx: new Uint32Array([0, 1, 2, 3]),
    };
    const fetcher = (async (_u: string, init?: RequestInit) => {
      const m = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("Range") ?? "")!;
      return new Response(src.slice(Number(m[1]), Number(m[2]) + 1), { status: 206 });
    }) as unknown as typeof fetch;
    const expected = new Uint8Array([...src.slice(10, 40), ...src.slice(50, 57), ...src.slice(400, 500), ...src.slice(700, 703)]);
    expect(targetOffsets(plan.lengths)[4]).toBe(expected.length);
    const parts: number[] = [];
    for (let p = 0; p * 32 < expected.length; p++) parts.push(...(await buildPart(fetcher, "x", plan, p, 32)));
    expect(new Uint8Array(parts)).toEqual(expected);
  });

  it("kopiert den Ausschnitt nach R2 und liefert Kacheln aus", async () => {
    const build = "20261217.pmtiles";
    const inside = [
      { z: 0, x: 0, y: 0 },
      { z: 5, x: 16, y: 10 },
      { z: 10, x: 541, y: 345 },
      { z: 14, x: 8668, y: 5533 },
    ];
    const outside = { z: 10, x: 10, y: 10 };
    const { bytes, contents } = await buildArchive([...inside, outside]);
    const { fetcher } = fakeSource(bytes, build);
    const app = createApp({ accessKeys: () => keys, mapFetch: fetcher });
    const h = await auth();

    expect((await app.request("/api/admin/map/basemap/start", { method: "POST", headers: h, body: "{}" }, e)).status).toBe(400);
    const start = await app.request("/api/admin/map/basemap/start", { method: "POST", headers: h, body: JSON.stringify({ confirm: true }) }, e);
    expect(start.status).toBe(200);
    let state = await loadBasemapState(e.DB);
    expect(state.run?.build).toBe(build);
    expect(state.run?.tiles).toBe(4); // Kachel außerhalb des Gebiets nicht dabei

    let result = "";
    for (let i = 0; i < 5 && result !== "finished"; i++) {
      const r = await app.request("/api/admin/map/basemap/step", { method: "POST", headers: h, body: "{}" }, e);
      result = ((await r.json()) as { result: string }).result;
    }
    expect(result).toBe("finished");
    state = await loadBasemapState(e.DB);
    expect(state.run).toBeNull();
    const version = state.ready!.version;
    expect(state.ready!.tiles).toBe(4);

    for (const t of inside) {
      const r = await app.request(`/api/admin/map/tiles/${version}/${t.z}/${t.x}/${t.y}.mvt`, { headers: h }, e);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-encoding")).toBe("gzip");
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(contents.get(zxyToTileId(t.z, t.x, t.y)));
    }
    const missing = await app.request(`/api/admin/map/tiles/${version}/${outside.z}/${outside.x}/${outside.y}.mvt`, { headers: h }, e);
    expect(missing.status).toBe(204);
    const bad = await app.request(`/api/admin/map/tiles/../0/0/0`, { headers: h }, e);
    expect(bad.status).toBe(404);

    // Aktualisieren: neue Fassung ersetzt die alte, alte Dateien werden gelöscht
    await app.request("/api/admin/map/basemap/start", { method: "POST", headers: h, body: JSON.stringify({ confirm: true }) }, e);
    for (let i = 0; i < 5; i++) {
      const r = await app.request("/api/admin/map/basemap/step", { method: "POST", headers: h, body: "{}" }, e);
      if (((await r.json()) as { result: string }).result === "finished") break;
    }
    const next = (await loadBasemapState(e.DB)).ready!.version;
    expect(next).not.toBe(version);
    const left = await e.IMAGES!.list({ prefix: `basemap/${version}/` });
    expect(left.objects.length).toBe(0);
    const files = await e.IMAGES!.list({ prefix: `basemap/${next}/` });
    expect(files.objects.map((o) => o.key.split("/").pop()).sort()).toEqual(["index.bin", "tiles.bin"]);
  });

  it("verlangt einen Login", async () => {
    const app = createApp({ accessKeys: () => keys });
    const r = await app.request("/api/admin/map/basemap", {}, e);
    expect(r.status).toBe(401);
  });
});
