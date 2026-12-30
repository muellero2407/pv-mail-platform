import { useEffect, useRef, useState } from "react";
import { AI_ERRORS, AI_ERRORS_CHATGPT, geminiImage, type Provider } from "../ai";
import { ApiError, request } from "../api";
import type { AiSetup } from "./AiNewsletter";

/** Bild für den Newsletter: mit Gemini erzeugen oder das Originalbild eines Produkts beim Hersteller suchen und hochladen. */
interface Ideas {
  ideas: { motif: string; alt: string }[];
  products: string[];
}
export interface ChosenImage {
  file: File;
  alt: string;
  ai: boolean;
}

/** Hersteller mit bekannter eigener Website: Dort wird zuerst gesucht. */
const MAKERS: [RegExp, string, string][] = [
  [/\bmy-?pv\b|\bac elwa\b|\bac.?thor\b/i, "my-PV", "my-pv.com"],
  [/\baiko\b/i, "AIKO", "aikosolar.com"],
  [/\bsma\b/i, "SMA", "sma.de"],
  [/\bvictron\b/i, "Victron", "victronenergy.de"],
  [/\bsolaredge\b/i, "SolarEdge", "solaredge.com"],
  [/\bloxone\b/i, "Loxone", "loxone.com"],
  [/\bdyness\b/i, "Dyness", "dyness.com"],
  [/\btesvolt\b/i, "Tesvolt", "tesvolt.com"],
  [/\bibc\b/i, "IBC Solar", "ibc-solar.de"],
];
const makerOf = (product: string) => MAKERS.find(([re]) => re.test(product));
const imageSearch = (q: string) => `https://www.google.com/search?udm=2&q=${encodeURIComponent(q)}`;

const message = (e: unknown, p?: Provider) => {
  if (e instanceof ApiError)
    return (p === "chatgpt" && AI_ERRORS_CHATGPT[e.message]) || AI_ERRORS[e.message] || (e.message === "too_short" ? "Dafür steht noch zu wenig Text im Newsletter. Beschreiben Sie das Bild einfach selbst." : `Das hat nicht geklappt (Fehler ${e.status}).`);
  return e instanceof Error && e.message ? e.message : "Das hat nicht geklappt.";
};

export function AiImageDialog({ setup, text, onClose, onUse, onLibrary }: { setup: AiSetup; text: () => string; onClose: () => void; onUse: (x: ChosenImage) => void; onLibrary: () => void }) {
  const canMake = setup.providers.includes("gemini");
  const [tab, setTab] = useState<"ai" | "product">(canMake ? "ai" : "product");
  const [found, setFound] = useState<Ideas | null>(null);
  const [motif, setMotif] = useState("");
  const [product, setProduct] = useState("");
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState<"ideas" | "images" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<{ file: File; url: string; alt: string }[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  async function readText() {
    setBusy("ideas");
    setError(null);
    // Ein Anbieter genügt; der zweite springt ein, wenn der erste ausfällt.
    let last: unknown;
    let who: Provider | undefined;
    for (const provider of setup.providers) {
      try {
        const r = await request<Ideas>("/api/admin/newsletter-ai/image-ideas", { method: "POST", body: JSON.stringify({ provider, text: text() }) });
        setFound(r);
        setMotif((m) => m || r.ideas[0]!.motif);
        setProduct((p) => p || (r.products[0] ?? ""));
        setBusy(null);
        return;
      } catch (e) {
        last = e;
        who = provider;
        if (e instanceof ApiError && (e.message === "too_short" || e.message === "ai_daily_limit")) break;
      }
    }
    setError(message(last, who));
    setBusy(null);
  }

  async function make() {
    setBusy("images");
    setError(null);
    setImages([]);
    const alt = found?.ideas.find((x) => x.motif === motif)?.alt || motif.trim().slice(0, 150);
    const r = await Promise.allSettled([1, 2, 3].map(() => geminiImage(motif.trim())));
    const ok = r.flatMap((x) => (x.status === "fulfilled" ? [{ file: x.value, url: URL.createObjectURL(x.value), alt }] : []));
    urls.current.push(...ok.map((x) => x.url));
    setImages(ok);
    const bad = r.find((x) => x.status === "rejected");
    if (bad) setError(ok.length ? `Nur ${ok.length} von 3 Bildern sind fertig geworden.` : message(bad.reason));
    setBusy(null);
  }

  const maker = makerOf(product);
  const name = product.trim();
  const readButton = (
    <button type="button" className="secondary" onClick={() => void readText()} disabled={!!busy}>
      {busy === "ideas" ? "Liest den Newsletter …" : tab === "ai" ? "✨ Bildideen aus dem Text" : "✨ Produkte im Text finden"}
    </button>
  );

  return (
    <div className="modal">
      <div className="modal-box" role="dialog" aria-label="Bild für den Newsletter">
        <div className="row">
          <h3 style={{ flex: 1, margin: 0 }}>Bild für den Newsletter</h3>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        <div className="blog-mode" style={{ marginTop: 14 }}>
          {canMake && (
            <>
              <button type="button" className={`chip ${tab === "ai" ? "on" : ""}`} aria-pressed={tab === "ai"} onClick={() => setTab("ai")}>
                KI-Bild
              </button>{" "}
            </>
          )}
          <button type="button" className={`chip ${tab === "product" ? "on" : ""}`} aria-pressed={tab === "product"} onClick={() => setTab("product")}>
            Produktbild vom Hersteller
          </button>{" "}
          <button type="button" className="chip" onClick={onLibrary}>
            Mediathek
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}

        {tab === "ai" ? (
          <>
            {readButton}
            {found && (
              <div className="nl-ideas" role="group" aria-label="Bildideen">
                {found.ideas.map((x) => (
                  <button key={x.motif} type="button" className={`nl-motif ${motif === x.motif ? "on" : ""}`} aria-pressed={motif === x.motif} onClick={() => setMotif(x.motif)}>
                    {x.motif}
                  </button>
                ))}
              </div>
            )}
            <label className="blog-field" style={{ marginTop: 12 }}>
              <span>Was soll zu sehen sein?</span>
              <textarea rows={3} value={motif} maxLength={500} onChange={(e) => setMotif(e.target.value)} placeholder="z. B. Heizungskeller mit Warmwasserspeicher, aufgeräumt und hell" />
            </label>
            <button type="button" onClick={() => void make()} disabled={!!busy || motif.trim().length < 10}>
              {busy === "images" ? "Bilder entstehen … bis zu einer Minute" : "3 Bilder vorschlagen"}
            </button>
            <p className="hint">Drei Vorschläge kosten bei Google etwa 10 US-Cent. Für ein bestimmtes Produkt nehmen Sie bitte das Herstellerbild: Die KI kennt das genaue Aussehen nicht.</p>
            {images.length > 0 && (
              <div className="blog-picks">
                {images.map((x, i) => (
                  <button type="button" key={x.url} onClick={() => onUse({ file: x.file, alt: x.alt, ai: true })}>
                    <img src={x.url} alt={`Vorschlag ${i + 1}`} />
                    Verwenden
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            {setup.providers.length > 0 && readButton}
            {found && (
              <div className="nl-ideas">
                {found.products.length ? (
                  <div className="row wrap">
                    {found.products.map((p) => (
                      <button key={p} type="button" className={`chip ${product === p ? "on" : ""}`} aria-pressed={product === p} onClick={() => setProduct(p)}>
                        {p}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="hint">Im Text ist kein bestimmtes Produkt genannt.</p>
                )}
              </div>
            )}
            <label className="blog-field" style={{ marginTop: 12 }}>
              <span>1. Produkt</span>
              <input value={product} maxLength={80} onChange={(e) => setProduct(e.target.value)} placeholder="z. B. my-PV AC ELWA 2" />
            </label>
            <div className="sfield-label">2. Bild suchen und auf dem Gerät speichern</div>
            {name.length > 1 ? (
              <div className="row wrap">
                {maker && (
                  <a className="nl-search" href={imageSearch(`${name} site:${maker[2]}`)} target="_blank" rel="noopener noreferrer">
                    Bilder auf {maker[2]}
                  </a>
                )}
                <a className="nl-search" href={imageSearch(`${name} Pressebild Hersteller`)} target="_blank" rel="noopener noreferrer">
                  Pressebilder in Google
                </a>
              </div>
            ) : (
              <p className="hint">Tragen Sie oben ein Produkt ein.</p>
            )}
            <div className="sfield-label" style={{ marginTop: 14 }}>3. Bild einsetzen</div>
            <label className="check">
              <input type="checkbox" checked={allowed} onChange={(e) => setAllowed(e.target.checked)} /> Wir dürfen dieses Bild in unserer Werbung verwenden
            </label>
            <p className="hint">Bilder aus der Google-Suche sind fast immer geschützt. Sicher sind Bilder aus dem Presse- oder Partnerbereich des Herstellers, wenn er die Nutzung für Händlerwerbung erlaubt. Im Zweifel kurz beim Hersteller nachfragen.</p>
            <button type="button" onClick={() => input.current?.click()} disabled={!allowed}>
              Gespeichertes Bild hochladen
            </button>
            <input
              ref={input}
              type="file"
              hidden
              accept="image/jpeg,image/png,image/gif,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) onUse({ file: name ? new File([file], `Produktbild ${name}`, { type: file.type }) : file, alt: name, ai: false });
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}
