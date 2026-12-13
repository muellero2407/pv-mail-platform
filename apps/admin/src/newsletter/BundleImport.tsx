/**
 * Einmaliger Import der HubSpot-Newsletter (Dezember 2026).
 * Liest eine vorbereitete Datei (kind "pv-newsletter-import"), übernimmt die Bilder serverseitig
 * in unseren Speicher und legt je Eintrag einen gespeicherten Entwurf an.
 * Nach Abschluss des Imports samt Route /api/admin/assets/import-url wieder entfernen.
 */
import { useState } from "react";
import { request } from "../api";
import { brandApi, newsletterApi } from "./api";
import { errorText } from "./Editor";
import { migrateDesign, toMjml, toText, type BrandContext, type Design } from "./design";

interface BundleItem {
  name: string;
  subject: string;
  design: unknown;
}
interface Bundle {
  kind: "pv-newsletter-import";
  version: 1;
  items: BundleItem[];
}

type Row = { name: string; state: "wartet" | "läuft" | "angelegt" | "übersprungen" | "Fehler"; info?: string; id?: string };

function parseBundle(text: string): Bundle {
  const raw = JSON.parse(text) as Partial<Bundle>;
  if (raw.kind !== "pv-newsletter-import" || raw.version !== 1 || !Array.isArray(raw.items)) throw new Error("Das ist keine Import-Datei für Newsletter.");
  for (const it of raw.items) {
    if (!it || typeof it.name !== "string" || typeof it.subject !== "string" || !it.design) throw new Error("Import-Datei ist unvollständig.");
  }
  return raw as Bundle;
}

const importImage = (url: string) => request<{ url: string }>("/api/admin/assets/import-url", { method: "POST", body: JSON.stringify({ url }) });

/** Ersetzt fremde Bildadressen (HubSpot) durch Kopien in unserem Speicher. */
async function localizeImages(design: Design, ownBase: string | null, cache: Map<string, string>): Promise<Design> {
  const blocks = [];
  for (const b of design.blocks) {
    if ((b.type === "image" || b.type === "columns") && b.src && !(ownBase && b.src.startsWith(ownBase))) {
      let local = cache.get(b.src);
      if (!local) {
        local = (await importImage(b.src)).url;
        cache.set(b.src, local);
      }
      blocks.push({ ...b, src: local });
    } else blocks.push(b);
  }
  return { ...design, blocks };
}

export function BundleImport({ existingNames, onDone }: { existingNames: string[]; onDone: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(file: File) {
    setError(null);
    let bundle: Bundle;
    try {
      bundle = parseBundle(await file.text());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    const list: Row[] = bundle.items.map((i) => ({ name: i.name, state: existingNames.includes(i.name) ? "übersprungen" : "wartet", info: existingNames.includes(i.name) ? "gibt es schon" : undefined }));
    setRows([...list]);
    if (!window.confirm(`${list.filter((r) => r.state === "wartet").length} Newsletter-Entwürfe anlegen und ihre Bilder von HubSpot übernehmen?`)) {
      setRows(null);
      return;
    }
    setRunning(true);
    try {
      const b = await brandApi.get();
      const ctx: BrandContext = { brand: b.brand, builtinLogoUrl: b.builtinLogoUrl, companyName: b.companyName };
      const ownBase = b.builtinLogoUrl ? b.builtinLogoUrl.replace(/\/f\/logo\.png$/, "/f/img/") : null;
      const { default: mjml2html } = await import("mjml-browser");
      const cache = new Map<string, string>();
      for (let i = 0; i < bundle.items.length; i++) {
        const row = list[i]!;
        if (row.state !== "wartet") continue;
        const item = bundle.items[i]!;
        row.state = "läuft";
        setRows([...list]);
        try {
          const design = await localizeImages(migrateDesign(item.design), ownBase, cache);
          const mjml = toMjml(design, item.subject, ctx);
          const html = mjml2html(mjml, { validationLevel: "soft" }).html;
          const { id } = await newsletterApi.create(item.name);
          await newsletterApi.save(id, { name: item.name, subject: item.subject, design, mjml, html, text: toText(design, ctx) });
          row.state = "angelegt";
          row.id = id;
        } catch (e) {
          row.state = "Fehler";
          row.info = errorText(e);
        }
        setRows([...list]);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
      onDone();
    }
  }

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h3 style={{ marginTop: 0 }}>Entwürfe aus Datei anlegen (einmaliger HubSpot-Import)</h3>
      <p className="hint">
        Datei auswählen, die Claude vorbereitet hat. Die Bilder werden dabei von HubSpot in unseren Speicher kopiert – deshalb solange HubSpot noch läuft. Bereits vorhandene Newsletter
        (gleicher Name) werden übersprungen; ein erneuter Lauf ist also unschädlich.
      </p>
      <label className="button secondary-link" style={{ cursor: running ? "wait" : "pointer" }}>
        {running ? "Import läuft …" : "Import-Datei wählen"}
        <input
          type="file"
          hidden
          accept="application/json,.json"
          disabled={running}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void run(f);
          }}
        />
      </label>
      {error && <p className="msg error">{error}</p>}
      {rows && (
        <>
          <p className="small" style={{ marginTop: 10 }}>
            {rows.filter((r) => r.state === "angelegt").length} angelegt · {rows.filter((r) => r.state === "übersprungen").length} übersprungen ·{" "}
            {rows.filter((r) => r.state === "Fehler").length} Fehler · {rows.length} gesamt
          </p>
          <table className="compact">
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="small">{r.id ? <a href={`#/newsletter/${r.id}`}>{r.name}</a> : r.name}</td>
                  <td className="small nowrap">
                    <span className={`badge ${r.state === "angelegt" ? "ok" : r.state === "Fehler" ? "warn" : "neutral"}`}>{r.state}</span>
                  </td>
                  <td className="small">{r.info}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
