import { SOCIAL_LABEL, SOCIAL_NETWORKS, type Brand, type FontChoice } from "@pv/shared";
import { useEffect, useMemo, useState } from "react";
import { brandApi } from "./newsletter/api";
import { toMjml, previewPersonalize, newBlockId, isDark, normalizeLink, type Design } from "./newsletter/design";
import { errorText, MediaLibrary } from "./newsletter/Editor";
import { uploadImage } from "./newsletter/images";

const FONT_LABEL: Record<FontChoice, string> = {
  lato: "Lato (wie bisher in HubSpot; Ersatz: Tahoma)",
  arial: "Arial",
  "arial-narrow": "Arial Narrow (schmal, wie im CI)",
  helvetica: "Helvetica",
  verdana: "Verdana",
  tahoma: "Tahoma",
  trebuchet: "Trebuchet MS",
  georgia: "Georgia (Serifen)",
};

const COLOR_FIELDS: [keyof Brand, string, string][] = [
  ["primaryColor", "Hauptfarbe", "Buttons, Links, Trennlinien"],
  ["textColor", "Textfarbe", "Fließtext"],
  ["headingColor", "Überschriften", ""],
  ["buttonTextColor", "Button-Schrift", ""],
  ["contentBackground", "Inhaltsfläche", "hinter Text und Bildern"],
  ["background", "Hintergrund", "Fläche rund um den Newsletter"],
  ["headerBackground", "Kopfbereich", "hinter dem Logo"],
  ["footerBackground", "Fußzeile", "Hintergrund"],
  ["footerTextColor", "Fußzeile Schrift", "Anschrift, Abmeldelink"],
];

/**
 * Stil der bisherigen HubSpot-Newsletter (Export „Benziner vs. E-Auto“, Dezember 2026):
 * dunkelgraue Flächen mit weißer Schrift, grüne Überschriften, runde grüne Buttons,
 * Hintergrund #ECECEC, Fußzeile #181818 mit Social-Media-Symbolen, Schrift Lato.
 */
const HUBSPOT_STYLE: Partial<Brand> = {
  primaryColor: "#6FC724",
  textColor: "#FFFFFF",
  headingColor: "#6FC724",
  buttonTextColor: "#FFFFFF",
  contentBackground: "#404040",
  background: "#ECECEC",
  headerBackground: "#404040",
  headerDivider: false,
  footerBackground: "#181818",
  footerTextColor: "#FFFFFE",
  font: "lato",
  headingFont: "lato",
  headingUppercase: false,
  buttonRadius: 24,
  logoWidth: 230,
  footer: "Müller systems GmbH · Hoher Markstein 8 · 97631 Bad Königshofen\nTelefon 09761 77996-0 · info@mueller-systems.eu",
  social: {
    facebook: "https://www.facebook.com/muellersystems/",
    youtube: "https://www.youtube.com/@MuellersystemsGmbH",
    instagram: "https://www.instagram.com/muellersystems/",
    tiktok: "https://www.tiktok.com/@muellersystems",
  },
  palette: ["#6FC724", "#404040", "#181818", "#FFFFFF", "#ECECEC", "#000000"],
};

const SAMPLE: Design = {
  version: 2,
  preheader: "",
  header: true,
  blocks: [
    { id: newBlockId(), type: "heading", text: "Beispiel-Überschrift", align: "left", size: "large", color: null },
    {
      id: newBlockId(),
      type: "text",
      html: '<p>Hallo {{vorname}},</p><p>so sieht Fließtext mit einem <a href="https://mueller-systems.eu/">Link</a> aus.</p>',
      align: "left",
    },
    { id: newBlockId(), type: "button", label: "Mehr erfahren", href: "https://mueller-systems.eu/", align: "center", color: null },
    { id: newBlockId(), type: "divider" },
  ],
};

export function BrandPage() {
  const [brand, setBrand] = useState<Brand | null>(null);
  const [defaults, setDefaults] = useState<Brand | null>(null);
  const [builtinLogo, setBuiltinLogo] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [preview, setPreview] = useState<string>("");
  const [library, setLibrary] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [newColor, setNewColor] = useState("#6FC724");
  const [footerLibrary, setFooterLibrary] = useState(false);

  useEffect(() => {
    brandApi
      .get()
      .then((r) => {
        setBrand(r.brand);
        setDefaults(r.defaults);
        setBuiltinLogo(r.builtinLogoUrl);
        setCompanyName(r.companyName);
      })
      .catch((e: unknown) => setMsg({ kind: "error", text: errorText(e) }));
  }, []);

  const mjml = useMemo(() => (brand ? toMjml(SAMPLE, "Vorschau", { brand, builtinLogoUrl: builtinLogo, companyName }) : ""), [brand, builtinLogo, companyName]);
  useEffect(() => {
    if (!mjml) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void import("mjml-browser").then(({ default: mjml2html }) => {
        if (!cancelled) setPreview(mjml2html(mjml, { validationLevel: "soft" }).html);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [mjml]);

  if (!brand || !defaults) return msg ? <p className={`msg ${msg.kind}`}>{msg.text}</p> : <p>Lade …</p>;

  const set = <K extends keyof Brand>(k: K, v: Brand[K]) => {
    setBrand({ ...brand, [k]: v });
    setDirty(true);
  };

  async function save() {
    if (!brand) return;
    setSaving(true);
    setMsg(null);
    try {
      const r = await brandApi.save(brand);
      setBrand(r.brand);
      setDirty(false);
      setMsg({ kind: "ok", text: "Gespeichert. Gilt ab sofort für alle Newsletter-Entwürfe (beim nächsten Öffnen und Speichern)." });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <p className="small">
        <a href="#/newsletter">← Newsletter</a>
      </p>
      <div className="row wrap actionbar">
        <h1 style={{ margin: 0, flex: 1 }}>Markenvorlage (CI)</h1>
        <span className={`badge ${dirty ? "warn" : "ok"}`}>{dirty ? "nicht gespeichert" : "gespeichert"}</span>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (window.confirm("Aussehen der bisherigen HubSpot-Newsletter übernehmen (dunkle Flächen, grüne Überschriften, Lato, Social-Media-Symbole, Anschrift)? Erst mit „Speichern“ wirksam.")) {
              setBrand({ ...brand, ...HUBSPOT_STYLE });
              setDirty(true);
            }
          }}
        >
          Stil wie HubSpot-Newsletter
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (window.confirm("Farben und Schriften auf die Vorgaben des CI-Handbuchs zurücksetzen? Logos, Fußzeile und Social-Media-Links bleiben.")) {
              setBrand({ ...defaults, logoUrl: brand.logoUrl, logoWidth: brand.logoWidth, footer: brand.footer, footerLogoUrl: brand.footerLogoUrl, footerLogoWidth: brand.footerLogoWidth, social: brand.social });
              setDirty(true);
            }
          }}
        >
          CI-Vorgaben wiederherstellen
        </button>
        <button type="button" onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? "Speichere …" : "Speichern"}
        </button>
      </div>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <p className="hint">Diese Einstellungen gelten für jeden Newsletter. Vorgaben aus dem CI-Handbuch: Energiegrün #6FC724, Dunkelgrau #404040, Überschriften fett, schmal und in Großbuchstaben. „Stil wie HubSpot-Newsletter“ übernimmt das Aussehen der bisherigen Newsletter.</p>

      <div className="brand-grid">
        <div>
          <section className="card">
            <h2>Logo</h2>
            <div className="brand-logo" style={{ background: brand.headerBackground }}>
              <img src={brand.logoUrl ?? builtinLogo ?? ""} alt="Logo" style={{ width: Math.min(brand.logoWidth, 320) }} />
            </div>
            <div className="row wrap">
              <label className="button secondary-link" style={{ cursor: uploading ? "wait" : "pointer" }}>
                {uploading ? "Lade hoch …" : "Anderes Logo hochladen"}
                <input
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  disabled={uploading}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    setUploading(true);
                    try {
                      const { url } = await uploadImage(f, "logo");
                      set("logoUrl", url);
                    } catch (err) {
                      setMsg({ kind: "error", text: errorText(err) });
                    } finally {
                      setUploading(false);
                    }
                  }}
                />
              </label>
              <button type="button" className="secondary" onClick={() => setLibrary(true)}>Aus Mediathek</button>
              {brand.logoUrl && (
                <button type="button" className="secondary" onClick={() => set("logoUrl", null)}>
                  Standard-Logo verwenden
                </button>
              )}
            </div>
            <div className="sfield">
              <div className="sfield-label">Breite im Newsletter: {brand.logoWidth} px</div>
              <input type="range" min={100} max={400} step={10} value={brand.logoWidth} onChange={(e) => set("logoWidth", Number(e.target.value))} />
            </div>
            <label className="check-inline">
              <input type="checkbox" checked={brand.headerDivider} onChange={(e) => set("headerDivider", e.target.checked)} />
              Linie in der Hauptfarbe unter dem Logo
            </label>
            {!brand.logoUrl && isDark(brand.headerBackground) && (
              <p className="msg warn small">Der Kopfbereich ist dunkel – das Standard-Logo hat dunkle Schrift. Bitte das helle (negative) Logo hochladen.</p>
            )}
          </section>

          <section className="card">
            <h2>Farben</h2>
            <div className="brand-colors">
              {COLOR_FIELDS.map(([k, label, hint]) => (
                <label key={k} className="brand-color">
                  <input type="color" value={brand[k] as string} onChange={(e) => set(k, e.target.value.toUpperCase() as never)} />
                  <span>
                    <strong>{label}</strong>
                    <br />
                    <span className="hint">
                      {(brand[k] as string).toUpperCase()}
                      {hint ? ` · ${hint}` : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="sfield" style={{ marginTop: 12 }}>
              <div className="sfield-label">Farbpalette im Editor</div>
              <div className="hint">Nur diese Farben stehen im Editor für Überschriften und Buttons zur Auswahl – so bleibt alles im CI.</div>
              <div className="swatches" style={{ marginTop: 6 }}>
                {brand.palette.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="swatch"
                    style={{ background: c }}
                    title={`${c} – zum Entfernen klicken`}
                    onClick={() => brand.palette.length > 1 && set("palette", brand.palette.filter((p) => p !== c))}
                  />
                ))}
                <input type="color" value={newColor} onChange={(e) => setNewColor(e.target.value.toUpperCase())} title="Farbe wählen" style={{ width: 40, height: 30, padding: 0, flex: "none" }} />
                <button type="button" className="secondary small-button" onClick={() => !brand.palette.includes(newColor) && set("palette", [...brand.palette, newColor].slice(0, 12))}>
                  + hinzufügen
                </button>
              </div>
            </div>
          </section>

          <section className="card">
            <h2>Schrift &amp; Buttons</h2>
            <div className="sfield">
              <div className="sfield-label">Fließtext</div>
              <select value={brand.font} onChange={(e) => set("font", e.target.value as FontChoice)}>
                {Object.entries(FONT_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            <div className="sfield">
              <div className="sfield-label">Überschriften</div>
              <select value={brand.headingFont} onChange={(e) => set("headingFont", e.target.value as FontChoice)}>
                {Object.entries(FONT_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            <label className="check-inline" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={brand.headingUppercase} onChange={(e) => set("headingUppercase", e.target.checked)} />
              Überschriften in GROSSBUCHSTABEN
            </label>
            <div className="sfield">
              <div className="sfield-label">Button-Ecken: {brand.buttonRadius} px</div>
              <input type="range" min={0} max={30} value={brand.buttonRadius} onChange={(e) => set("buttonRadius", Number(e.target.value))} />
            </div>
            <p className="hint">Viele E-Mail-Programme kennen nur Standardschriften. Lato wird von unserem Server mitgeliefert (Apple Mail, iPhone, Thunderbird zeigen sie; Gmail und Outlook nehmen Tahoma). Arial Narrow kommt der schmalen CI-Schrift am nächsten.</p>
          </section>

          <section className="card">
            <h2>Fußzeile</h2>
            <p className="hint">Pflichtangaben: Firmenname und vollständige Anschrift. Der Abmeldelink wird immer automatisch darunter gesetzt.</p>
            <textarea rows={4} value={brand.footer} onChange={(e) => set("footer", e.target.value)} className="nl-text" maxLength={1000} />
            {brand.footer.includes("[") && <p className="msg warn small">Bitte „[Anschrift ergänzen]“ durch eure Anschrift ersetzen.</p>}

            <div className="sfield" style={{ marginTop: 14 }}>
              <div className="sfield-label">Zeichen über der Fußzeile (optional)</div>
              {brand.footerLogoUrl && (
                <div className="brand-logo" style={{ background: brand.footerBackground }}>
                  <img src={brand.footerLogoUrl} alt="" style={{ width: brand.footerLogoWidth }} />
                </div>
              )}
              <div className="row wrap">
                <label className="button secondary-link" style={{ cursor: uploading ? "wait" : "pointer" }}>
                  {uploading ? "Lade hoch …" : "Bild hochladen"}
                  <input
                    type="file"
                    hidden
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    disabled={uploading}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      setUploading(true);
                      try {
                        const { url } = await uploadImage(f, "logo");
                        set("footerLogoUrl", url);
                      } catch (err) {
                        setMsg({ kind: "error", text: errorText(err) });
                      } finally {
                        setUploading(false);
                      }
                    }}
                  />
                </label>
                <button type="button" className="secondary" onClick={() => setFooterLibrary(true)}>Aus Mediathek</button>
                {brand.footerLogoUrl && (
                  <button type="button" className="secondary" onClick={() => set("footerLogoUrl", null)}>Entfernen</button>
                )}
              </div>
              {brand.footerLogoUrl && (
                <>
                  <div className="sfield-label" style={{ marginTop: 8 }}>Breite: {brand.footerLogoWidth} px</div>
                  <input type="range" min={40} max={300} step={10} value={brand.footerLogoWidth} onChange={(e) => set("footerLogoWidth", Number(e.target.value))} />
                </>
              )}
            </div>

            <div className="sfield" style={{ marginTop: 14 }}>
              <div className="sfield-label">Social Media</div>
              <div className="hint">Symbole erscheinen in der Fußzeile. Leer lassen = nicht anzeigen. Die Symbole kommen von unserem Server, nicht von den Netzwerken.</div>
              {SOCIAL_NETWORKS.map((n) => (
                <div key={n} className="row" style={{ marginTop: 6 }}>
                  <span style={{ width: 90 }} className="small">{SOCIAL_LABEL[n]}</span>
                  <input
                    type="url"
                    placeholder="https://…"
                    value={brand.social[n] ?? ""}
                    onChange={(e) => set("social", { ...brand.social, [n]: e.target.value })}
                    onBlur={(e) => {
                      const v = normalizeLink(e.target.value);
                      const next = { ...brand.social };
                      if (v.startsWith("https://")) next[n] = v;
                      else delete next[n];
                      set("social", next);
                    }}
                    style={{ flex: 1 }}
                  />
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="brand-preview">
          <h3>Vorschau</h3>
          <iframe title="Vorschau Markenvorlage" className="nl-preview" sandbox="" srcDoc={preview ? previewPersonalize(preview) : ""} />
        </div>
      </div>

      {footerLibrary && (
        <MediaLibrary
          onClose={() => setFooterLibrary(false)}
          onPick={(url) => {
            set("footerLogoUrl", url);
            setFooterLibrary(false);
          }}
        />
      )}
      {library && (
        <MediaLibrary
          onClose={() => setLibrary(false)}
          onPick={(url) => {
            set("logoUrl", url);
            setLibrary(false);
          }}
        />
      )}
    </>
  );
}
