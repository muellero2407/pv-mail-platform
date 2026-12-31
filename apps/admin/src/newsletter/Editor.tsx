import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ApiError, request } from "../api";
import { DEFAULT_AB, type AbConfig, type Testimonial } from "@pv/shared";
import { ProjectTypePicker } from "./ProjectTypePicker";
import { assetsApi, newsletterApi, savedBlocksApi, segmentsApi, type AssetItem, type CampaignRecipients, type CampaignDetail, type SavedBlockItem, type SegmentListItem } from "./api";
import {
  BLOCK_ICON,
  BLOCK_LABEL,
  defaultDesign,
  fontFaceCss,
  fontStack,
  socialLinks,
  logoUrl,
  migrateDesign,
  newBlock,
  newBlockId,
  normalizeLink,
  previewPersonalize,
  hasAudience,
  designAudiences,
  eventDateParts,
  textOn,
  MAX_CARDS,
  newCard,
  tint,
  type CardItem,
  safeImageUrl,
  safeUrl,
  toMjml,
  toText,
  warnings,
  type Align,
  type Block,
  type BlockType,
  type BrandContext,
  type Design,
} from "./design";
import { createVideoThumbnail, uploadImage, UPLOAD_ERRORS } from "./images";
import { PlainEditable, RichText } from "./RichText";
import { insertIntoInput, PlaceholderMenu } from "./PlaceholderMenu";
import { SendDialog, SendStatus } from "./Sending";
import { PreviewModal } from "./PreviewModal";
import { AudienceEditor, audienceSummary, loadSegmentOptions } from "./AudienceEditor";
import type { SegmentOptions } from "./api";
import { CampaignStatsPanel } from "./Stats";
import { AbTestPanel } from "./AbTest";
import { AiImageDialog, type ChosenImage } from "./AiImage";
import { AiDraftDialog, loadAiSetup, RewriteBox, SubjectIdeas, type AiSetup } from "./AiNewsletter";

const ERRORS: Record<string, string> = {
  ...UPLOAD_ERRORS,
  unsubscribe_link_missing: "Der Abmeldelink fehlt.",
  too_large: "Zu groß (zu viel Inhalt bzw. Bild über 5 MB).",
  not_editable: "Dieser Newsletter ist kein Entwurf mehr und kann nicht geändert werden.",
  not_saved: "Bitte zuerst speichern.",
  not_deletable: "Nur Entwürfe ohne Versand können gelöscht werden.",
  subject_missing: "Bitte einen Betreff eintragen und speichern.",
  invalid_email: "Mindestens eine Adresse ist ungültig.",
  too_many_recipients: "Höchstens 5 Testadressen.",
  project_type_not_found: "Diese Projektart gibt es in Photovate nicht (mehr). Seite neu laden.",
  too_many_project_types: "Zu viele Projektarten ausgewählt.",
};
export const errorText = (e: unknown) => (e instanceof ApiError ? ERRORS[e.message] ?? e.message : e instanceof Error ? e.message : String(e));

const MIME_NEW = "application/x-pv-new-block";
const MIME_MOVE = "application/x-pv-move-block";
const MIME_SAVED = "application/x-pv-saved-block";
/** Automatisch speichern höchstens alle 15 Sekunden (Wunsch des Nutzers). */
const AUTOSAVE_MS = 15_000;
const PALETTE_ORDER: BlockType[] = ["text", "heading", "image", "button", "video", "columns", "cards", "infobox", "quote", "event", "nps", "social", "divider", "spacer"];

/** Bild in einen Baustein eintragen (bei „Spalten“ in Karte `card`). */
function withImage(b: Block, url: string, card?: number, alt = ""): Block {
  if (b.type === "cards" && card !== undefined)
    return { ...b, items: b.items.map((it, i) => (i === card ? { ...it, src: url, alt: it.alt || alt } : it)) };
  if (b.type === "image" || b.type === "columns") return { ...b, src: url, alt: b.alt || alt };
  if (b.type === "quote") return { ...b, src: url };
  return b;
}
const AI_NOTE = "<p><em>Bild mit KI erzeugt</em></p>";
const isAiNote = (b?: Block) => b?.type === "text" && b.html.includes(AI_NOTE);
/** Neues Bild nach dem markierten Baustein (samt KI-Hinweis darunter), sonst ganz oben. */
const imagePosition = (blocks: Block[], selected: string | null) => {
  const at = selected ? blocks.findIndex((b) => b.id === selected) + 1 : 0;
  return at > 0 && isAiNote(blocks[at]) ? at + 1 : at;
};
const busyKey = (bid: string, card?: number) => (card === undefined ? bid : `${bid}#${card}`);

type Compiled = { html: string; errors: string[]; mjml: string; htmlB: string | null; mjmlB: string };
type Msg = { kind: "ok" | "error" | "warn"; text: string } | null;

const hasType = (e: DragEvent, t: string) => Array.from(e.dataTransfer.types).includes(t);
const isOurDrag = (e: DragEvent) => hasType(e, MIME_NEW) || hasType(e, MIME_MOVE) || hasType(e, MIME_SAVED) || hasType(e, "Files");

/** Kopie gespeicherter Bausteine mit neuen IDs (ohne Bedingungen). */
const cloneSaved = (blocks: Block[]): Block[] => blocks.map((b) => ({ ...structuredClone(b), id: newBlockId(), audience: undefined }) as Block);
const imageFiles = (e: DragEvent) => Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));

export function NewsletterEditor({ id }: { id: string }) {
  const [data, setData] = useState<CampaignDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [design, setDesign] = useState<Design | null>(null);
  const [ab, setAb] = useState<AbConfig | null>(null);
  const [dirty, setDirty] = useState(false);
  const [compiled, setCompiled] = useState<Compiled | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Msg>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(false);
  const [segOptions, setSegOptions] = useState<SegmentOptions | null>(null);
  const [library, setLibrary] = useState<((url: string) => void) | null>(null);
  const history = useRef<Design[]>([]);
  const [sendOpen, setSendOpen] = useState(false);
  const [saved, setSaved] = useState<SavedBlockItem[]>([]);
  const [saveBlockFrom, setSaveBlockFrom] = useState<number | null>(null);
  const [ai, setAi] = useState<AiSetup | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  /** Ziel für das Bild-Fenster: vorhandener Baustein oder null = neuer Bild-Baustein. */
  const [imageFor, setImageFor] = useState<{ bid: string | null; card?: number } | undefined>();
  const [aiCheck, setAiCheck] = useState<string[]>([]);
  const [autoSave, setAutoSave] = useState<{ at: Date | null; error: string | null }>({ at: null, error: null });
  const rev = useRef(0);
  const saveRef = useRef<(opts?: { quiet?: boolean }) => Promise<boolean>>(async () => false);

  const reload = useCallback(() => {
    newsletterApi
      .get(id)
      .then((d) => {
        setData(d);
        setName(d.campaign.name);
        setSubject(d.campaign.subject ?? "");
        setAb(d.campaign.ab_config ?? null);
        setDesign(d.design ? migrateDesign(d.design) : defaultDesign());
        setDirty(!d.design);
      })
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, [id]);
  useEffect(reload, [reload]);
  useEffect(() => {
    savedBlocksApi.list().then((r) => setSaved(r.items), () => {});
    loadAiSetup().then(setAi, () => {});
  }, []);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Optionen (Namen) für die Kennzeichen „Nur für …“, sobald ein Baustein eine Bedingung hat.
  const anyAudience = !!design?.blocks.some(hasAudience);
  useEffect(() => {
    if (anyAudience && !segOptions) loadSegmentOptions().then(setSegOptions, () => {});
  }, [anyAudience, segOptions]);

  const ctx: BrandContext | null = useMemo(
    () => (data ? { brand: data.brand, builtinLogoUrl: data.builtinLogoUrl, companyName: data.companyName } : null),
    [data],
  );
  const mjml = useMemo(() => (design && ctx ? toMjml(design, subject, ctx) : ""), [design, subject, ctx]);
  // A/B-Test mit eigenem Vorschautext: zweite Fassung (nur der Vorschautext unterscheidet sich).
  const mjmlB = useMemo(
    () => (design && ctx && ab?.preheaderB.trim() ? toMjml({ ...design, preheader: ab.preheaderB }, ab.subjectB || subject, ctx) : ""),
    [design, subject, ctx, ab],
  );

  // MJML im Browser umwandeln (Bibliothek wird erst hier geladen).
  useEffect(() => {
    if (!mjml) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void import("mjml-browser").then(({ default: mjml2html }) => {
        if (cancelled) return;
        const r = mjml2html(mjml, { validationLevel: "soft", fonts: {} });
        const htmlB = mjmlB ? mjml2html(mjmlB, { validationLevel: "soft", fonts: {} }).html : null;
        setCompiled({ html: r.html, errors: r.errors.map((e) => e.formattedMessage), mjml, htmlB, mjmlB });
      });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [mjml, mjmlB]);

  // Jede Änderung zählt mit (für „während des Speicherns geändert“).
  useEffect(() => {
    rev.current++;
  }, [design, subject, name, ab]);

  // Automatisch speichern: höchstens alle 15 s – 15 s nach der ersten ungespeicherten Änderung (Weitertippen verschiebt das nicht),
  // sobald das HTML zur aktuellen Fassung passt.
  const editableNow = data?.campaign.status === "draft";
  const dirtySince = useRef<number | null>(null);
  useEffect(() => {
    if (!dirty) dirtySince.current = null;
    else if (dirtySince.current === null) dirtySince.current = Date.now();
  }, [dirty]);
  useEffect(() => {
    if (!dirty || saving || !compiled || compiled.mjml !== mjml || compiled.mjmlB !== mjmlB || !editableNow) return;
    const due = (dirtySince.current ?? Date.now()) + AUTOSAVE_MS;
    const t = window.setTimeout(() => {
      dirtySince.current = Date.now(); // falls währenddessen weiter geändert wird: nächste Runde wieder in 15 s
      void saveRef.current({ quiet: true });
    }, Math.max(500, due - Date.now()));
    return () => window.clearTimeout(t);
  }, [dirty, saving, compiled, mjml, mjmlB, editableNow]);

  const editable = data?.campaign.status === "draft";

  const update = useCallback((fn: (d: Design) => Design, snapshot = true) => {
    setDesign((d) => {
      if (!d) return d;
      if (snapshot) history.current = [...history.current.slice(-49), d];
      return fn(d);
    });
    setDirty(true);
  }, []);
  const updateBlock = useCallback(
    (bid: string, patch: Partial<Block>, snapshot = false) =>
      update((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === bid ? ({ ...b, ...patch } as Block) : b)) }), snapshot),
    [update],
  );
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (prev) {
      setDesign(prev);
      setDirty(true);
    }
  }, []);

  // Strg+Z außerhalb von Textfeldern = Rückgängig; Entf = markierten Baustein löschen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected && editable) {
        e.preventDefault();
        update((d) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== selected) }));
        setSelected(null);
      } else if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, selected, editable, update]);

  const setBusyFor = (bid: string, text: string | null) =>
    setBusy((b) => {
      const n = { ...b };
      if (text) n[bid] = text;
      else delete n[bid];
      return n;
    });

  /** Bild hochladen und in den Baustein eintragen. */
  const uploadInto = useCallback(
    async (bid: string, file: File, card?: number) => {
      const key = busyKey(bid, card);
      setBusyFor(key, "Bild wird hochgeladen …");
      try {
        const { url } = await uploadImage(file);
        const alt = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").slice(0, 120);
        setDesign((d) => (d ? { ...d, blocks: d.blocks.map((b) => (b.id === bid ? withImage(b, url, card, alt) : b)) } : d));
        setDirty(true);
      } catch (e) {
        setMessage({ kind: "error", text: errorText(e) });
      } finally {
        setBusyFor(key, null);
      }
    },
    [],
  );
  /** Bild aus dem Bild-Fenster einsetzen; KI-Bilder bekommen den Hinweis darunter. */
  async function placeImage({ file, alt, ai: made }: ChosenImage, bid: string | null, card?: number) {
    setImageFor(undefined);
    let target = bid;
    if (!target) {
      const block: Block = { id: newBlockId(), type: "image", src: "", alt: "", href: "", width: 100, align: "center" };
      const at = imagePosition(design!.blocks, selected);
      insertAt(at, [block]);
      target = block.id;
    }
    const key = busyKey(target, card);
    setBusyFor(key, "Bild wird gespeichert …");
    try {
      const { url } = await uploadImage(made ? new File([file], `KI-Bild ${alt}`.slice(0, 80), { type: file.type }) : file);
      const note = (h: string) => (made && !h.includes(AI_NOTE) ? `${h}${AI_NOTE}` : h);
      const apply = (d: Design): Design => ({
        ...d,
        blocks: d.blocks.flatMap((b, i): Block[] => {
          if (b.id !== target) return [b];
          if (b.type === "cards") return [{ ...b, items: b.items.map((it, n) => (n === card ? { ...it, src: url, alt, html: note(it.html) } : it)) }];
          if (b.type === "columns") return [{ ...b, src: url, alt, html: note(b.html) }];
          if (b.type !== "image") return [b];
          return [{ ...b, src: url, alt }, ...(made && !isAiNote(d.blocks[i + 1]) ? [{ id: newBlockId(), type: "text", html: AI_NOTE, align: "center" } as Block] : [])];
        }),
      });
      if (bid) update(apply);
      else update(apply, false);
      setMessage({ kind: "ok", text: made ? "Das KI-Bild ist eingesetzt. Bitte prüfen Sie, ob die Technik darauf richtig aussieht." : "Das Bild ist eingesetzt." });
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusyFor(key, null);
    }
  }

  const libraryInto = (bid: string, card?: number) =>
    setLibrary(() => (url: string) => update((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === bid ? withImage(b, url, card) : b)) })));

  const insertAt = (index: number, blocks: Block[]) => {
    update((d) => {
      const next = [...d.blocks];
      next.splice(index, 0, ...blocks);
      return { ...d, blocks: next };
    });
    if (blocks[0]) setSelected(blocks[0].id);
  };

  const onDropAt = (index: number, e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!editable) return;
    const moveId = e.dataTransfer.getData(MIME_MOVE);
    const newType = e.dataTransfer.getData(MIME_NEW) as BlockType;
    const savedId = e.dataTransfer.getData(MIME_SAVED);
    const savedItem = savedId ? saved.find((x) => x.id === savedId) : undefined;
    if (savedItem) {
      insertAt(index, cloneSaved(savedItem.blocks));
    } else if (moveId) {
      update((d) => {
        const from = d.blocks.findIndex((b) => b.id === moveId);
        if (from < 0) return d;
        const next = [...d.blocks];
        const [b] = next.splice(from, 1);
        next.splice(from < index ? index - 1 : index, 0, b!);
        return { ...d, blocks: next };
      });
      setSelected(moveId);
    } else if (newType && newType in BLOCK_LABEL) {
      insertAt(index, [newBlock(newType)]);
    } else {
      const files = imageFiles(e);
      if (!files.length) return;
      const blocks = files.map(() => newBlock("image"));
      insertAt(index, blocks);
      files.forEach((f, i) => void uploadInto(blocks[i]!.id, f));
    }
  };

  /**
   * Speichern. `quiet` = automatisches Speichern: keine Erfolgsmeldung, Fehler nur im Kennzeichen oben.
   * Änderungen, die während des Speicherns passieren, bleiben „nicht gespeichert“ und werden beim nächsten Mal mitgenommen.
   */
  async function save(opts: { quiet?: boolean } = {}): Promise<boolean> {
    if (!design || !compiled || !ctx) return false;
    if (Object.keys(busy).length) {
      if (!opts.quiet) setMessage({ kind: "warn", text: "Bitte warten, bis alle Bilder hochgeladen sind." });
      return false;
    }
    const startRev = rev.current;
    setSaving(true);
    if (!opts.quiet) setMessage(null);
    try {
      const abPart = data?.automation ? {} : { ab, html_b: ab ? compiled.htmlB : null };
      await newsletterApi.save(id, { name, subject, design, mjml, html: compiled.html, text: toText(design, ctx), ...abPart });
      if (rev.current === startRev) setDirty(false);
      setAutoSave({ at: new Date(), error: null });
      if (!opts.quiet) setMessage({ kind: "ok", text: "Gespeichert." });
      return true;
    } catch (e) {
      if (opts.quiet) setAutoSave({ at: null, error: errorText(e) });
      else setMessage({ kind: "error", text: errorText(e) });
      return false;
    } finally {
      setSaving(false);
    }
  }
  saveRef.current = save;

  if (loadError) return <p className="msg error">{loadError}</p>;
  if (!data || !design || !ctx) return <p>Lade …</p>;

  const brand = ctx.brand;
  const sel = design.blocks.find((b) => b.id === selected) ?? null;
  const hints = [...warnings(design, subject, ctx), ...abHints(ab, subject)];
  const logo = logoUrl(ctx);
  const fontCss = fontFaceCss(ctx);
  const social = socialLinks(ctx);
  const canvasStyle: CSSProperties = { fontFamily: fontStack(brand.font), color: brand.textColor, background: brand.contentBackground };

  return (
    <div className="nle" onDragEnd={() => setDragging(false)}>
      <div className="nle-top">
        {data.automation ? (
          <a href={`#/automationen/${data.automation.id}`} className="small">← Automation „{data.automation.name}“</a>
        ) : (
          <a href="#/newsletter" className="small">← Alle Newsletter</a>
        )}
        <input
          className="nle-name"
          value={name}
          onChange={(e) => (setName(e.target.value), setDirty(true))}
          disabled={!editable}
          maxLength={200}
          aria-label="Name (intern)"
          title="Name (nur intern sichtbar)"
        />
        <SaveBadge dirty={dirty} saving={saving} autoSave={autoSave} editable={editable} />
        <span className="spacer" />
        {editable && ai && ai.providers.length > 0 && (
          <button type="button" className="secondary" onClick={() => setAiOpen(true)}>
            ✨ Mit KI schreiben
          </button>
        )}
        {editable && ai && (
          <button type="button" className="secondary" onClick={() => setImageFor({ bid: null })}>
            🖼 Bild einfügen
          </button>
        )}
        {editable && (
          <button type="button" className="secondary" onClick={undo} disabled={!history.current.length} title="Rückgängig (Strg+Z)">
            ↶ Rückgängig
          </button>
        )}
        <button type="button" className="secondary" onClick={() => setPreview(true)} disabled={!compiled}>
          👁 Vorschau
        </button>
        {editable && (
          <button type="button" className="secondary" onClick={() => void save()} disabled={saving || !compiled}>
            {saving ? "Speichere …" : "Speichern"}
          </button>
        )}
        {editable && !data.automation && (
          <button type="button" className="send-button" onClick={() => setSendOpen(true)} disabled={saving || !compiled}>
            ✉ Versenden …
          </button>
        )}
      </div>
      {message && <p className={`msg ${message.kind}`}>{message.text}</p>}
      {aiCheck.length > 0 && (
        <div className="msg warn">
          <strong>Bitte vor dem Versand fachlich prüfen:</strong>
          <ul>
            {aiCheck.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <button type="button" className="secondary small-button" onClick={() => setAiCheck([])}>
            Geprüft
          </button>
        </div>
      )}
      {data.automation && (
        <p className="msg info">
          Diese E-Mail gehört zur Automation „{data.automation.name}“ und wird von dort verschickt. Änderungen gelten nach dem Speichern für alle
          künftigen Versände.
        </p>
      )}
      {!editable && (
        <p className="msg warn">
          Dieser Newsletter ist geplant oder versendet und kann nicht mehr geändert werden.
          {data.campaign.status === "scheduled" ? " Zum Ändern rechts „Planung aufheben“." : " Mit „Duplizieren“ in der Liste erstellst du eine bearbeitbare Kopie."}
        </p>
      )}

      <div className="nle-grid">
        {/* Bausteine */}
        <aside className="nle-palette">
          <h3>Bausteine</h3>
          <p className="hint">In den Newsletter ziehen – oder anklicken, um sie unten anzufügen.</p>
          {PALETTE_ORDER.map((t) => (
            <div
              key={t}
              className={`nle-tile ${editable ? "" : "disabled"}`}
              draggable={editable}
              onDragStart={(e) => {
                e.dataTransfer.setData(MIME_NEW, t);
                e.dataTransfer.effectAllowed = "copy";
                setDragging(true);
              }}
              onClick={() => editable && insertAt(sel ? design.blocks.indexOf(sel) + 1 : design.blocks.length, [newBlock(t)])}
              role="button"
              tabIndex={0}
            >
              <span className="nle-tile-icon">{BLOCK_ICON[t]}</span>
              {BLOCK_LABEL[t]}
            </div>
          ))}
          <h3 style={{ marginTop: 18 }}>Eigene Bausteine</h3>
          {saved.length === 0 ? (
            <p className="hint">Noch keine. Einen Baustein im Newsletter anklicken und am Rand auf ★ klicken, um ihn hier abzulegen.</p>
          ) : (
            saved.map((x) => (
              <div
                key={x.id}
                className={`nle-tile saved ${editable ? "" : "disabled"}`}
                draggable={editable}
                title={`${x.blocks.length} Baustein(e) – gespeichert von ${x.createdBy}`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(MIME_SAVED, x.id);
                  e.dataTransfer.effectAllowed = "copy";
                  setDragging(true);
                }}
                onClick={() => editable && insertAt(sel ? design.blocks.indexOf(sel) + 1 : design.blocks.length, cloneSaved(x.blocks))}
                role="button"
                tabIndex={0}
              >
                <span className="nle-tile-icon">★</span>
                <span className="nle-tile-name">{x.name}</span>
                <button
                  type="button"
                  className="nle-tile-x"
                  title="Umbenennen"
                  onClick={async (e) => {
                    e.stopPropagation();
                    const name = window.prompt("Neuer Name:", x.name)?.trim();
                    if (!name || name === x.name) return;
                    try {
                      const r = await savedBlocksApi.rename(x.id, name);
                      setSaved((l) => l.map((y) => (y.id === x.id ? r.item : y)));
                    } catch (err) {
                      setMessage({ kind: "error", text: errorText(err) });
                    }
                  }}
                >
                  ✎
                </button>
                <button
                  type="button"
                  className="nle-tile-x"
                  title="Aus der Liste löschen"
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!window.confirm(`Eigenen Baustein „${x.name}“ löschen? Newsletter, in die er schon eingefügt wurde, bleiben unverändert.`)) return;
                    try {
                      await savedBlocksApi.remove(x.id);
                      setSaved((l) => l.filter((y) => y.id !== x.id));
                    } catch (err) {
                      setMessage({ kind: "error", text: errorText(err) });
                    }
                  }}
                >
                  ✕
                </button>
              </div>
            ))
          )}
          <p className="hint" style={{ marginTop: 12 }}>
            Tipp: Bilder können Sie auch direkt vom Computer in den Newsletter ziehen.
          </p>
        </aside>

        {/* Arbeitsfläche */}
        <main
          className={`nle-canvas-wrap ${dragging ? "dragging" : ""}`}
          style={{ background: brand.background }}
          onClick={() => setSelected(null)}
          onDragOver={(e) => {
            if (isOurDrag(e) && editable) {
              e.preventDefault();
              if (!dragging) setDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragging(false);
          }}
          onDrop={(e) => onDropAt(design.blocks.length, e)}
        >
          <div className="nle-canvas" style={canvasStyle}>
            {fontCss && <style>{fontCss}</style>}
            {design.header && (
              <div style={{ background: brand.headerBackground ?? brand.contentBackground }}>
                <div className={`nle-header ${brand.headerDivider === false ? "no-divider" : ""}`} style={{ borderBottomColor: brand.primaryColor }}>
                  {logo ? <img src={logo} alt="Logo" style={{ width: brand.logoWidth, maxWidth: "100%" }} /> : <span className="hint">Logo</span>}
                </div>
              </div>
            )}
            {design.blocks.length === 0 && (
              <div className="nle-empty">Zieh einen Baustein von links hierher, um zu beginnen.</div>
            )}
            {design.blocks.map((b, i) => (
              <div key={b.id}>
                <DropZone active={dragging} onDrop={(e) => onDropAt(i, e)} />
                <div
                  className={`nle-block ${selected === b.id ? "selected" : ""} ${hasAudience(b) ? "conditional" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected(b.id);
                  }}
                >
                  {hasAudience(b) && (
                    <div className="nle-aud-badge" title="Diesen Baustein sehen nur Empfänger, auf die die Bedingung zutrifft. Klicken zum Bearbeiten.">
                      👥 Nur für: {audienceSummary(b.audience, segOptions)}
                    </div>
                  )}
                  {editable && selected === b.id && (
                    <div className="nle-block-tools" onClick={(e) => e.stopPropagation()}>
                      <span
                        className="nle-grip"
                        draggable
                        title={`${BLOCK_LABEL[b.type]} – zum Verschieben ziehen`}
                        onDragStart={(e) => {
                          e.dataTransfer.setData(MIME_MOVE, b.id);
                          e.dataTransfer.effectAllowed = "move";
                          const blockEl = (e.currentTarget as HTMLElement).closest(".nle-block");
                          if (blockEl) e.dataTransfer.setDragImage(blockEl, 20, 20);
                          setDragging(true);
                        }}
                      >
                        ⠿
                      </span>
                      <button type="button" title="nach oben" disabled={i === 0} onClick={() => update((d) => ({ ...d, blocks: swap(d.blocks, i, i - 1) }))}>↑</button>
                      <button type="button" title="nach unten" disabled={i === design.blocks.length - 1} onClick={() => update((d) => ({ ...d, blocks: swap(d.blocks, i, i + 1) }))}>↓</button>
                      <button type="button" title="Duplizieren" onClick={() => insertAt(i + 1, [{ ...structuredClone(b), id: newBlockId() }])}>⧉</button>
                      <button type="button" title="Als eigenen Baustein speichern (für andere Newsletter)" onClick={() => setSaveBlockFrom(i)}>★</button>
                      <button
                        type="button"
                        title="Löschen (Entf)"
                        className="danger"
                        onClick={() => {
                          update((d) => ({ ...d, blocks: d.blocks.filter((x) => x.id !== b.id) }));
                          setSelected(null);
                        }}
                      >
                        🗑
                      </button>
                    </div>
                  )}
                  <BlockView
                    block={b}
                    ctx={ctx}
                    editable={editable}
                    active={selected === b.id}
                    busy={busy[b.id]}
                    busyAll={busy}
                    onChange={(p, snap) => updateBlock(b.id, p, snap)}
                    onUpload={(f, card) => void uploadInto(b.id, f, card)}
                    onLibrary={(card) => libraryInto(b.id, card)}
                    onIdeas={ai ? (card) => setImageFor({ bid: b.id, card }) : undefined}
                    onVideo={async (url) => {
                      setBusyFor(b.id, "Vorschaubild wird erstellt …");
                      try {
                        const v = await createVideoThumbnail(url);
                        updateBlock(b.id, { url: v.url, thumb: v.thumb, title: v.title } as Partial<Block>, true);
                      } catch (e) {
                        setMessage({ kind: "error", text: errorText(e) });
                      } finally {
                        setBusyFor(b.id, null);
                      }
                    }}
                  />
                </div>
              </div>
            ))}
            <DropZone active={dragging} last onDrop={(e) => onDropAt(design.blocks.length, e)} />
            <div className="nle-footer" title="Die Fußzeile kommt aus der Markenvorlage." style={{ background: brand.footerBackground ?? "#F8F8F8", color: brand.footerTextColor ?? "#6B6B6B" }}>
              {brand.footerLogoUrl && <img src={brand.footerLogoUrl} alt="" style={{ width: brand.footerLogoWidth, maxWidth: "100%", display: "block", margin: "0 auto 12px" }} />}
              {social.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  {social.map((x) => (
                    <img key={x.network} src={x.icon} alt={x.network} style={{ width: 32, height: 32, margin: "0 8px" }} />
                  ))}
                </div>
              )}
              {brand.footer.split("\n").map((l, i) => (
                <div key={i}>{l}</div>
              ))}
              <div style={{ marginTop: 8 }}>
                <u>Newsletter-Einstellungen ändern oder abmelden</u>
              </div>
              <a href="#/einstellungen/marke" className="nle-footer-edit" onClick={(e) => e.stopPropagation()}>
                Fußzeile in der Markenvorlage ändern
              </a>
            </div>
          </div>
        </main>

        {/* Einstellungen */}
        <aside className="nle-settings">
          {!editable ? (
            <>
              <SendStatus campaignId={id} onChanged={reload} />
              {data.campaign.ab_state && <AbTestPanel campaignId={id} onChanged={reload} />}
              {data.campaign.status !== "scheduled" && <CampaignStatsPanel campaignId={id} />}
              <CampaignProjectTypes campaignId={id} options={data.projectTypes ?? []} initial={data.campaign.project_types ?? []} />
            </>
          ) : sel ? (
            <>
              <div className="row" style={{ alignItems: "center" }}>
                <h3 style={{ flex: 1 }}>{BLOCK_LABEL[sel.type]}</h3>
                <button type="button" className="secondary small-button" onClick={() => setSelected(null)}>
                  Fertig
                </button>
              </div>
              <BlockSettings
                interests={data.interests ?? []}
                block={sel}
                ctx={ctx}
                disabled={!editable}
                onChange={(p, snap) => updateBlock(sel.id, p, snap)}
                onUpload={(f, card) => void uploadInto(sel.id, f, card)}
                onLibrary={(card) => libraryInto(sel.id, card)}
                onIdeas={ai && sel.type !== "quote" ? (card) => setImageFor({ bid: sel.id, card }) : undefined}
              />
              {editable && ai && ai.providers.length > 0 && (
                <>
                  {(sel.type === "text" || sel.type === "infobox" || sel.type === "columns") && (
                    <RewriteBox key={sel.id} setup={ai} value={sel.html} onUse={(html) => updateBlock(sel.id, { html }, true)} />
                  )}
                  {sel.type === "cards" &&
                    sel.items.map((it, i) => (
                      <RewriteBox
                        key={`${sel.id}#${i}`}
                        setup={ai}
                        label={`Karte ${i + 1} mit KI überarbeiten`}
                        value={it.html}
                        onUse={(html) => updateBlock(sel.id, { items: sel.items.map((x, j) => (j === i ? { ...x, html } : x)) }, true)}
                      />
                    ))}
                </>
              )}
              <AudienceEditor
                campaignId={id}
                blockId={sel.id}
                value={sel.audience}
                disabled={!editable}
                automationMail={!!data.automation}
                onChange={(v) => updateBlock(sel.id, { audience: v } as Partial<Block>, true)}
              />
            </>
          ) : (
            <NewsletterSettings
              id={id}
              ctx={ctx}
              subject={subject}
              setSubject={(s) => (setSubject(s), setDirty(true))}
              ab={data.automation ? undefined : ab}
              setAb={(v) => (setAb(v), setDirty(true))}
              design={design}
              update={update}
              editable={editable}
              hints={hints}
              compileErrors={compiled?.errors ?? []}
              dirty={dirty}
              save={save}
              setMessage={setMessage}
              ai={ai}
              automationMail={!!data.automation}
              projectPicker={data.automation ? null : <CampaignProjectTypes campaignId={id} options={data.projectTypes ?? []} initial={data.campaign.project_types ?? []} />}
              brandPicker={
                data.brandTemplates && data.brandTemplates.length > 1 ? (
                  <div className="nle-recipients">
                    <div className="sfield-label">Markenvorlage</div>
                    <select
                      value={data.brandTemplate?.id ?? ""}
                      disabled={!editable || saving}
                      onChange={async (e) => {
                        const chosen = data.brandTemplates!.find((t) => t.id === e.target.value);
                        try {
                          await newsletterApi.setBrand(id, chosen?.isDefault ? null : e.target.value);
                          const d = await newsletterApi.get(id);
                          // Nur Vorlage übernehmen – ungespeicherte Änderungen am Inhalt bleiben erhalten.
                          setData(d);
                          setDirty(true);
                        } catch (err) {
                          setMessage({ kind: "error", text: errorText(err) });
                        }
                      }}
                    >
                      {data.brandTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.isDefault && t.name !== "Standard" ? " (Standard)" : ""}
                        </option>
                      ))}
                    </select>
                    <div className="hint">
                      Farben, Schriften, Logo und Fußzeile. <a href="#/einstellungen/marke">Vorlagen verwalten</a>
                    </div>
                  </div>
                ) : null
              }
            />
          )}
        </aside>
      </div>

      {imageFor && ai && (
        <AiImageDialog
          setup={ai}
          text={() => toText({ ...design, blocks: design.blocks.filter((b) => b.type !== "quote" && !isAiNote(b)) }, ctx)}
          onClose={() => setImageFor(undefined)}
          onUse={(x) => void placeImage(x, imageFor.bid, imageFor.card)}
          onLibrary={() => {
            const { bid, card } = imageFor;
            setImageFor(undefined);
            if (bid) return libraryInto(bid, card);
            const at = imagePosition(design.blocks, selected);
            setLibrary(() => (url: string) => insertAt(at, [{ id: newBlockId(), type: "image", src: url, alt: "", href: "", width: 100, align: "center" }]));
          }}
        />
      )}
      {aiOpen && ai && (
        <AiDraftDialog
          setup={ai}
          design={design}
          onClose={() => setAiOpen(false)}
          onUse={(d) => {
            setSubject(d.subject);
            update((old) => ({ ...old, preheader: d.preheader, blocks: d.blocks }));
            setSelected(null);
            setAiCheck(d.check);
            setAiOpen(false);
            setMessage({ kind: "ok", text: "Der Entwurf steht im Newsletter. Bitte lesen und anpassen Sie ihn. „Rückgängig“ holt den vorherigen Inhalt zurück." });
          }}
        />
      )}
      {sendOpen && (
        <SendDialog
          campaignId={id}
          subject={subject}
          ab={ab}
          setAb={(v) => (setAb(v), setDirty(true))}
          hints={hints}
          ensureSaved={save}
          onClose={() => setSendOpen(false)}
          onDone={(text) => {
            setSendOpen(false);
            setMessage({ kind: "ok", text });
            reload();
          }}
        />
      )}
      {preview && compiled && <PreviewModal campaignId={id} audiences={designAudiences(design)} audienceLabels={Object.fromEntries(design.blocks.map((b, i) => [b.id, `${i + 1}. ${BLOCK_LABEL[b.type]}`]))} sender={data.companyName} html={compiled.html} subject={subject} preheader={design.preheader} onClose={() => setPreview(false)} />}
      {saveBlockFrom !== null && (
        <SaveBlockDialog
          blocks={design.blocks}
          from={saveBlockFrom}
          onClose={() => setSaveBlockFrom(null)}
          onSaved={(item) => {
            setSaved((l) => [...l, item]);
            setSaveBlockFrom(null);
            setMessage({ kind: "ok", text: `„${item.name}“ steht jetzt links unter „Eigene Bausteine“ – in jedem Newsletter.` });
          }}
        />
      )}
      {library && (
        <MediaLibrary
          onClose={() => setLibrary(null)}
          onPick={(url) => {
            library(url);
            setLibrary(null);
          }}
        />
      )}
    </div>
  );
}

/** Fenster „Als eigenen Baustein speichern“: Name und Umfang (dieser und ggf. die folgenden Bausteine). */
function SaveBlockDialog({ blocks, from, onClose, onSaved }: { blocks: Block[]; from: number; onClose: () => void; onSaved: (item: SavedBlockItem) => void }) {
  const [name, setName] = useState("");
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const max = Math.min(20, blocks.length - from);
  const chosen = blocks.slice(from, from + count);
  const label = (b: Block) => {
    const t = b.type === "heading" ? b.text : b.type === "text" || b.type === "infobox" ? b.html.replace(/<[^>]+>/g, " ") : b.type === "button" ? b.label : b.type === "event" ? b.title : b.type === "quote" ? b.name : "";
    return `${BLOCK_LABEL[b.type]}${t.trim() ? ` – ${t.replace(/\s+/g, " ").trim().slice(0, 40)}` : ""}`;
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Als eigenen Baustein speichern</h3>
        <p className="hint">Danach steht er links unter „Eigene Bausteine“ und lässt sich in jeden Newsletter und jede Automations-Mail einfügen. Bedingungen „nur für bestimmte Empfänger“ werden nicht mitgespeichert.</p>
        <div className="sfield">
          <div className="sfield-label">Name</div>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="z. B. Wärmepumpen-Angebot" />
        </div>
        {max > 1 && (
          <div className="sfield">
            <div className="sfield-label">Umfang</div>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {Array.from({ length: max }, (_, k) => k + 1).map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "nur dieser Baustein" : `dieser und die nächsten ${n - 1} (zusammen ${n})`}
                </option>
              ))}
            </select>
          </div>
        )}
        <ol className="nle-save-list">
          {chosen.map((b) => (
            <li key={b.id}>{label(b)}</li>
          ))}
        </ol>
        {error && <p className="msg error">{error}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const r = await savedBlocksApi.create(name.trim(), chosen);
                onSaved(r.item);
              } catch (e) {
                setError(e instanceof ApiError && e.message === "name_taken" ? "Diesen Namen gibt es schon." : e instanceof ApiError && e.message === "too_many" ? "Höchstens 60 eigene Bausteine – bitte zuerst alte löschen." : errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Speichere …" : "Speichern"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Kennzeichen oben: speichert … / gespeichert 14:32 / Fehler beim automatischen Speichern. */
function SaveBadge({ dirty, saving, autoSave, editable }: { dirty: boolean; saving: boolean; autoSave: { at: Date | null; error: string | null }; editable: boolean }) {
  if (!editable) return null;
  if (saving) return <span className="badge neutral">speichert …</span>;
  if (autoSave.error)
    return (
      <span className="badge danger" title={autoSave.error}>
        ⚠ Automatisch speichern fehlgeschlagen – {autoSave.error}
      </span>
    );
  if (dirty) return <span className="badge warn" title="Wird automatisch spätestens 15 Sekunden nach der ersten Änderung gespeichert.">● ungespeichert</span>;
  const time = autoSave.at?.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return <span className="badge ok">✓ gespeichert{time ? ` ${time}` : ""}</span>;
}

function swap<T>(arr: T[], a: number, b: number): T[] {
  if (b < 0 || b >= arr.length) return arr;
  const next = [...arr];
  [next[a], next[b]] = [next[b]!, next[a]!];
  return next;
}

function DropZone({ active, onDrop, last }: { active: boolean; onDrop: (e: DragEvent) => void; last?: boolean }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`nle-drop ${active ? "active" : ""} ${over ? "over" : ""} ${last ? "last" : ""}`}
      onDragOver={(e) => {
        if (!isOurDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!over) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.stopPropagation();
        setOver(false);
        onDrop(e);
      }}
    >
      {over && <span>Hier ablegen</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Darstellung der Bausteine in der Arbeitsfläche (nah an der fertigen Mail)
// ---------------------------------------------------------------------------

function ImageDrop({ busy, editable, onUpload, onLibrary, onIdeas, compact }: { busy?: string; editable: boolean; onUpload: (f: File) => void; onLibrary: () => void; onIdeas?: () => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  if (busy) return <div className={`nle-imgdrop ${compact ? "compact" : ""}`}>⏳ {busy}</div>;
  return (
    <div
      className={`nle-imgdrop ${over ? "over" : ""} ${compact ? "compact" : ""}`}
      onDragOver={(e) => {
        if (hasType(e, "Files") && editable) {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!hasType(e, "Files")) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const f = imageFiles(e)[0];
        if (f) onUpload(f);
      }}
    >
      <div>🖼</div>
      <div>Bild hierher ziehen</div>
      {editable && (
        <div className="row wrap" style={{ justifyContent: "center", marginTop: 8 }}>
          <button type="button" className="small-button" onClick={(e) => (e.stopPropagation(), input.current?.click())}>
            Vom Computer
          </button>
          <button type="button" className="secondary small-button" onClick={(e) => (e.stopPropagation(), onLibrary())}>
            Mediathek
          </button>
          {onIdeas && (
            <button type="button" className="secondary small-button" onClick={(e) => (e.stopPropagation(), onIdeas())}>
              ✨ KI oder Produktbild
            </button>
          )}
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onUpload(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function BlockView({
  block: b,
  ctx,
  editable,
  active,
  busy,
  busyAll,
  onChange,
  onUpload,
  onLibrary,
  onIdeas,
  onVideo,
}: {
  block: Block;
  ctx: BrandContext;
  editable: boolean;
  active: boolean;
  busy?: string;
  busyAll: Record<string, string>;
  onChange: (p: Partial<Block>, snapshot?: boolean) => void;
  onUpload: (f: File, card?: number) => void;
  onLibrary: (card?: number) => void;
  onIdeas?: (card?: number) => void;
  onVideo: (url: string) => Promise<void>;
}) {
  const brand = ctx.brand;
  switch (b.type) {
    case "heading":
      return (
        <div style={{ textAlign: b.align, padding: "14px 24px 6px" }}>
          <PlainEditable
            value={b.text}
            disabled={!editable}
            onChange={(text) => onChange({ text })}
            style={{
              fontFamily: fontStack(brand.headingFont),
              fontSize: b.size === "large" ? 28 : 21,
              fontWeight: 700,
              lineHeight: 1.2,
              color: b.color ?? brand.headingColor,
              textTransform: brand.headingUppercase ? "uppercase" : "none",
              letterSpacing: brand.headingUppercase ? ".02em" : undefined,
            }}
          />
        </div>
      );
    case "text":
      return (
        <div style={{ padding: "6px 24px", textAlign: b.align, ["--pv-link" as string]: brand.primaryColor }}>
          <RichText value={b.html} onChange={(html) => onChange({ html })} disabled={!editable} active={active} />
        </div>
      );
    case "image":
      return (
        <div style={{ padding: "8px 24px", textAlign: b.align }}>
          {b.src && !busy ? (
            <img src={b.src} alt={b.alt} style={{ width: `${b.width}%`, display: "inline-block" }} />
          ) : (
            <ImageDrop busy={busy} editable={editable} onUpload={(f) => onUpload(f)} onLibrary={() => onLibrary()} onIdeas={onIdeas && (() => onIdeas())} />
          )}
        </div>
      );
    case "button":
      return (
        <div style={{ padding: "14px 24px", textAlign: b.align }}>
          <span
            className="nle-button"
            style={{ background: b.color ?? brand.primaryColor, color: brand.buttonTextColor, borderRadius: brand.buttonRadius }}
          >
            <PlainEditable value={b.label} disabled={!editable} onChange={(label) => onChange({ label })} />
          </span>
          {!safeUrl(b.href) && <div className="nle-warn">Link fehlt – rechts eintragen</div>}
        </div>
      );
    case "video":
      return (
        <div style={{ padding: "8px 24px" }}>
          {busy ? (
            <div className="nle-imgdrop">⏳ {busy}</div>
          ) : b.thumb ? (
            <img src={b.thumb} alt={b.title} style={{ width: "100%", display: "block" }} />
          ) : (
            <VideoInput disabled={!editable} onSubmit={onVideo} />
          )}
        </div>
      );
    case "columns": {
      const image = b.src && !busy ? <img src={b.src} alt={b.alt} style={{ width: "100%", display: "block" }} /> : (
        <ImageDrop compact busy={busy} editable={editable} onUpload={(f) => onUpload(f)} onLibrary={() => onLibrary()} onIdeas={onIdeas && (() => onIdeas())} />
      );
      return (
        <div className="nle-columns" style={{ flexDirection: b.imageSide === "right" ? "row-reverse" : "row", ["--pv-link" as string]: brand.primaryColor }}>
          <div style={{ flex: "0 0 45%" }}>{image}</div>
          <div style={{ flex: 1 }}>
            <RichText value={b.html} onChange={(html) => onChange({ html })} disabled={!editable} active={active} />
          </div>
        </div>
      );
    }
    case "cards":
      return <CardsView block={b} ctx={ctx} editable={editable} active={active} busyAll={busyAll} onChange={onChange} onUpload={onUpload} onLibrary={onLibrary} onIdeas={onIdeas} />;
    case "quote":
      return (
        <div style={{ padding: "8px 24px" }}>
          <div className="nle-quote" style={{ background: tint(brand.primaryColor, 0.14, brand.contentBackground), color: textOn(tint(brand.primaryColor, 0.14, brand.contentBackground), brand.textColor), borderLeftColor: brand.primaryColor }}>
            {b.src && <img src={b.src} alt={b.name} />}
            <div>
              {!!b.rating && (
                <div className="nle-quote-stars">
                  {"★".repeat(b.rating)}
                  <span style={{ opacity: 0.35 }}>{"★".repeat(5 - b.rating)}</span>
                </div>
              )}
              <div className="nle-quote-text">„{b.text || "Text der Kundenstimme rechts eintragen"}“</div>
              <div className="nle-quote-name">
                <strong>{b.name}</strong>
                {(b.info || b.source === "google") && <span>{[b.info, b.source === "google" ? "Google-Bewertung" : ""].filter(Boolean).join(" · ")}</span>}
              </div>
            </div>
          </div>
        </div>
      );
    case "infobox": {
      const bg = b.color ?? tint(brand.primaryColor, 0.16, brand.contentBackground);
      const fg = textOn(bg, brand.textColor);
      return (
        <div style={{ padding: "8px 24px" }}>
          <div className="nle-infobox" style={{ background: bg, color: fg, ["--pv-link" as string]: bg.toUpperCase() === brand.primaryColor.toUpperCase() ? fg : brand.primaryColor }}>
            <RichText value={b.html} onChange={(html) => onChange({ html })} disabled={!editable} active={active} />
          </div>
        </div>
      );
    }
    case "social": {
      const links = socialLinks(ctx, brand.contentBackground);
      return (
        <div style={{ padding: "10px 24px", textAlign: b.align }}>
          {links.length ? (
            links.map((x) => <img key={x.network} src={x.icon} alt={x.network} style={{ width: 32, height: 32, margin: "0 8px" }} />)
          ) : (
            <div className="nle-warn">Keine Social-Media-Links in der Markenvorlage – rechts mehr dazu.</div>
          )}
        </div>
      );
    }
    case "nps":
      return (
        <div style={{ padding: "8px 24px 12px" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>{b.question || "Frage fehlt"}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(11, 1fr)", gap: 4 }}>
            {Array.from({ length: 11 }, (_, n) => (
              <div key={n} style={{ border: `1px solid ${brand.primaryColor}`, borderRadius: 4, textAlign: "center", fontWeight: 700, lineHeight: "34px", fontSize: 15 }}>
                {n}
              </div>
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, opacity: 0.75, marginTop: 2 }}>
            <span>0 = {b.low}</span>
            <span>10 = {b.high}</span>
          </div>
        </div>
      );
    case "event": {
      const dp = eventDateParts(b.date);
      return (
        <div className="nle-event">
          <div className="nle-event-date" style={{ background: brand.primaryColor, color: brand.buttonTextColor }}>
            {dp ? (
              <>
                <div className="wd">{dp.weekday.toUpperCase()}</div>
                <div className="day">{dp.day}</div>
                <div className="mon">
                  {dp.month} {dp.year}
                </div>
              </>
            ) : (
              <div className="mon">Datum?</div>
            )}
          </div>
          <div style={{ flex: 1 }}>
            <div
              style={{
                fontFamily: fontStack(brand.headingFont),
                fontSize: 21,
                fontWeight: 700,
                lineHeight: 1.2,
                color: brand.headingColor,
                textTransform: brand.headingUppercase ? "uppercase" : "none",
              }}
            >
              {b.title || "Titel des Termins"}
            </div>
            <div style={{ fontSize: 15, margin: "4px 0 8px" }}>
              {dp ? dp.long : ""}
              {b.time && `, ${b.time}`}
              {b.place && (
                <>
                  <br />
                  {b.place}
                </>
              )}
            </div>
            {b.label && (
              <span className="nle-button" style={{ background: brand.primaryColor, color: brand.buttonTextColor, borderRadius: brand.buttonRadius, fontSize: 15, padding: "11px 22px" }}>
                {b.label}
              </span>
            )}
            {b.label && !safeUrl(b.href) && <div className="nle-warn">Link fehlt – rechts eintragen (sonst ohne Button)</div>}
          </div>
        </div>
      );
    }
    case "divider":
      return (
        <div style={{ padding: "14px 24px" }}>
          <div style={{ borderTop: `2px solid ${brand.primaryColor}` }} />
        </div>
      );
    case "spacer":
      return <div className="nle-spacer" style={{ height: b.height }} />;
  }
}

/** Baustein „Spalten“: 2–3 Karten nebeneinander (auf dem Handy untereinander). */
function CardsView({
  block: b,
  ctx,
  editable,
  active,
  busyAll,
  onChange,
  onUpload,
  onLibrary,
  onIdeas,
}: {
  block: Extract<Block, { type: "cards" }>;
  ctx: BrandContext;
  editable: boolean;
  active: boolean;
  busyAll: Record<string, string>;
  onChange: (p: Partial<Block>, snapshot?: boolean) => void;
  onUpload: (f: File, card?: number) => void;
  onLibrary: (card?: number) => void;
  onIdeas?: (card?: number) => void;
}) {
  const [focus, setFocus] = useState(0);
  const brand = ctx.brand;
  const setItem = (i: number, patch: Partial<CardItem>) => onChange({ items: b.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) } as Partial<Block>);
  return (
    <div className="nle-cards" style={{ ["--pv-link" as string]: brand.primaryColor }}>
      {b.items.slice(0, MAX_CARDS).map((it, i) => {
        const busy = busyAll[busyKey(b.id, i)];
        return (
          <div key={i} className="nle-card" onFocusCapture={() => setFocus(i)} onClick={() => setFocus(i)}>
            {it.src && !busy ? (
              <img src={it.src} alt={it.alt} style={{ width: "100%", display: "block" }} />
            ) : busy || active ? (
              <ImageDrop compact busy={busy} editable={editable} onUpload={(f) => onUpload(f, i)} onLibrary={() => onLibrary(i)} onIdeas={onIdeas && (() => onIdeas(i))} />
            ) : null}
            <div style={{ fontSize: 15 }}>
              <RichText value={it.html} onChange={(html) => setItem(i, { html })} disabled={!editable} active={active && focus === i} />
            </div>
            {it.label.trim() && (
              <span className="nle-button" style={{ background: brand.primaryColor, color: brand.buttonTextColor, borderRadius: brand.buttonRadius, fontSize: 14, padding: "10px 18px" }}>
                {it.label}
              </span>
            )}
            {it.label.trim() && !safeUrl(it.href) && <div className="nle-warn">Link fehlt (sonst ohne Button)</div>}
          </div>
        );
      })}
    </div>
  );
}

function VideoInput({ disabled, onSubmit }: { disabled: boolean; onSubmit: (url: string) => Promise<void> }) {
  const [url, setUrl] = useState("");
  return (
    <div className="nle-imgdrop" onClick={(e) => e.stopPropagation()}>
      <div>▶</div>
      <div>YouTube- oder Vimeo-Link einfügen</div>
      <div className="row" style={{ marginTop: 8 }}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" disabled={disabled} />
        <button type="button" className="small-button" disabled={disabled || !url.trim()} onClick={() => void onSubmit(normalizeLink(url))}>
          Übernehmen
        </button>
      </div>
      <p className="hint" style={{ margin: "8px 0 0" }}>
        E-Mail-Programme spielen keine Videos ab. Es erscheint ein Vorschaubild mit Play-Symbol, das zum Video führt.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Einstellungen (rechte Spalte)
// ---------------------------------------------------------------------------

function AlignButtons({ value, onChange, disabled }: { value: Align; onChange: (a: Align) => void; disabled: boolean }) {
  const opts: [Align, string][] = [
    ["left", "links"],
    ["center", "mittig"],
    ["right", "rechts"],
  ];
  return (
    <div className="seg">
      {opts.map(([v, l]) => (
        <button key={v} type="button" className={value === v ? "on" : ""} onClick={() => onChange(v)} disabled={disabled}>
          {l}
        </button>
      ))}
    </div>
  );
}

function ColorChoice({ value, onChange, ctx, disabled, defaultLabel }: { value: string | null; onChange: (c: string | null) => void; ctx: BrandContext; disabled: boolean; defaultLabel: string }) {
  return (
    <div className="swatches">
      <button type="button" className={`swatch default ${value === null ? "on" : ""}`} onClick={() => onChange(null)} disabled={disabled} title="Farbe aus der Markenvorlage">
        {defaultLabel}
      </button>
      {ctx.brand.palette.map((c) => (
        <button key={c} type="button" className={`swatch ${value?.toUpperCase() === c ? "on" : ""}`} style={{ background: c }} onClick={() => onChange(c)} disabled={disabled} title={c} />
      ))}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="sfield">
      <div className="sfield-label">{label}</div>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function LinkInput({ value, onChange, disabled, placeholder }: { value: string; onChange: (v: string) => void; disabled: boolean; placeholder?: string }) {
  const valid = !value.trim() || !!safeUrl(value);
  return (
    <>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => e.target.value.trim() && onChange(normalizeLink(e.target.value))}
        disabled={disabled}
        placeholder={placeholder ?? "https://…"}
        className={valid ? "" : "invalid"}
      />
      {!valid && <div className="hint" style={{ color: "#b91c1c" }}>Bitte eine vollständige Adresse eingeben (https://…).</div>}
    </>
  );
}

function BlockSettings({
  block: b,
  ctx,
  disabled,
  onChange,
  onUpload,
  onLibrary,
  onIdeas,
  interests,
}: {
  interests: string[];
  block: Block;
  ctx: BrandContext;
  disabled: boolean;
  onChange: (p: Partial<Block>, snapshot?: boolean) => void;
  onUpload: (f: File, card?: number) => void;
  onLibrary: (card?: number) => void;
  onIdeas?: (card?: number) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<number | undefined>(undefined);
  const fileInput = (
    <input
      ref={file}
      type="file"
      hidden
      accept="image/jpeg,image/png,image/gif,image/webp"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) onUpload(f, target.current);
        e.target.value = "";
      }}
    />
  );
  const imageButtonsFor = (card?: number, label = "Bild hochladen") => (
    <div className="row wrap">
      <button type="button" className="small-button" onClick={() => ((target.current = card), file.current?.click())} disabled={disabled}>
        {label}
      </button>
      <button type="button" className="secondary small-button" onClick={() => onLibrary(card)} disabled={disabled}>
        Mediathek
      </button>
      {onIdeas && (
        <button type="button" className="secondary small-button" onClick={() => onIdeas(card)} disabled={disabled}>
          ✨ KI oder Produktbild
        </button>
      )}
    </div>
  );
  const imageButtons = (
    <>
      {imageButtonsFor()}
      {fileInput}
    </>
  );
  switch (b.type) {
    case "heading":
      return (
        <>
          <p className="hint">Den Text direkt im Newsletter anklicken und tippen.</p>
          <Field label="Größe">
            <div className="seg">
              <button type="button" className={b.size === "large" ? "on" : ""} onClick={() => onChange({ size: "large" }, true)} disabled={disabled}>groß</button>
              <button type="button" className={b.size === "medium" ? "on" : ""} onClick={() => onChange({ size: "medium" }, true)} disabled={disabled}>mittel</button>
            </div>
          </Field>
          <Field label="Ausrichtung">
            <AlignButtons value={b.align} onChange={(align) => onChange({ align }, true)} disabled={disabled} />
          </Field>
          <Field label="Farbe">
            <ColorChoice value={b.color} onChange={(color) => onChange({ color }, true)} ctx={ctx} disabled={disabled} defaultLabel="Standard" />
          </Field>
        </>
      );
    case "text":
      return (
        <>
          <p className="hint">
            Text direkt im Newsletter bearbeiten. Wörter markieren und mit der Leiste darüber <strong>fett</strong>, <em>kursiv</em> oder zum Link machen (Strg+K).
          </p>
          <Field label="Ausrichtung">
            <AlignButtons value={b.align} onChange={(align) => onChange({ align }, true)} disabled={disabled} />
          </Field>
          <PlaceholderHint />
        </>
      );
    case "image":
      return (
        <>
          {imageButtons}
          <Field label="Bildbeschreibung" hint="Wird angezeigt, wenn das E-Mail-Programm Bilder blockiert.">
            <input value={b.alt} onChange={(e) => onChange({ alt: e.target.value })} disabled={disabled} maxLength={200} />
          </Field>
          <Field label="Link beim Klick (optional)">
            <LinkInput value={b.href} onChange={(href) => onChange({ href })} disabled={disabled} />
          </Field>
          <InterestField value={b.interest} href={b.href} onChange={(interest) => onChange({ interest })} disabled={disabled} interestChoices={interests} />
          <Field label={`Breite: ${b.width} %`}>
            <input type="range" min={20} max={100} step={5} value={b.width} onChange={(e) => onChange({ width: Number(e.target.value) })} disabled={disabled} />
          </Field>
          <Field label="Ausrichtung">
            <AlignButtons value={b.align} onChange={(align) => onChange({ align }, true)} disabled={disabled} />
          </Field>
        </>
      );
    case "button":
      return (
        <>
          <Field label="Beschriftung">
            <input value={b.label} onChange={(e) => onChange({ label: e.target.value })} disabled={disabled} maxLength={80} />
          </Field>
          <Field label="Link">
            <LinkInput value={b.href} onChange={(href) => onChange({ href })} disabled={disabled} />
          </Field>
          <InterestField value={b.interest} href={b.href} onChange={(interest) => onChange({ interest })} disabled={disabled} interestChoices={interests} />
          <Field label="Ausrichtung">
            <AlignButtons value={b.align} onChange={(align) => onChange({ align }, true)} disabled={disabled} />
          </Field>
          <Field label="Farbe">
            <ColorChoice value={b.color} onChange={(color) => onChange({ color }, true)} ctx={ctx} disabled={disabled} defaultLabel="Grün" />
          </Field>
        </>
      );
    case "video":
      return (
        <>
          {b.url ? (
            <>
              <Field label="Video">
                <a href={b.url} target="_blank" rel="noreferrer" className="small">{b.title || b.url}</a>
              </Field>
              <button type="button" className="secondary small-button" onClick={() => onChange({ url: "", thumb: "", title: "" }, true)} disabled={disabled}>
                Anderes Video wählen
              </button>
            </>
          ) : (
            <p className="hint">Den Link zum YouTube- oder Vimeo-Video im Baustein einfügen.</p>
          )}
          <p className="hint">
            Videos lassen sich in E-Mails nicht abspielen. Wir zeigen ein Vorschaubild mit Play-Symbol; ein Klick öffnet das Video. Das Vorschaubild liegt bei uns, beim Öffnen der Mail werden keine Daten an YouTube übertragen.
          </p>
        </>
      );
    case "columns":
      return (
        <>
          {imageButtons}
          <Field label="Bild-Seite">
            <div className="seg">
              <button type="button" className={b.imageSide === "left" ? "on" : ""} onClick={() => onChange({ imageSide: "left" }, true)} disabled={disabled}>links</button>
              <button type="button" className={b.imageSide === "right" ? "on" : ""} onClick={() => onChange({ imageSide: "right" }, true)} disabled={disabled}>rechts</button>
            </div>
          </Field>
          <Field label="Bildbeschreibung">
            <input value={b.alt} onChange={(e) => onChange({ alt: e.target.value })} disabled={disabled} maxLength={200} />
          </Field>
          <Field label="Link beim Klick aufs Bild (optional)">
            <LinkInput value={b.href} onChange={(href) => onChange({ href })} disabled={disabled} />
          </Field>
          <InterestField value={b.interest} href={b.href} onChange={(interest) => onChange({ interest })} disabled={disabled} interestChoices={interests} />
          <p className="hint">Auf dem Handy stehen Bild und Text untereinander.</p>
        </>
      );
    case "cards": {
      const setItem = (i: number, patch: Partial<CardItem>, snap = false) => onChange({ items: b.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) } as Partial<Block>, snap);
      const setCount = (n: number) =>
        onChange({ items: n > b.items.length ? [...b.items, ...Array.from({ length: n - b.items.length }, (_, k) => newCard(b.items.length + k + 1))] : b.items.slice(0, n) } as Partial<Block>, true);
      return (
        <>
          {fileInput}
          <Field label="Anzahl Spalten">
            <div className="seg">
              {[2, 3].map((n) => (
                <button key={n} type="button" className={b.items.length === n ? "on" : ""} onClick={() => setCount(n)} disabled={disabled}>
                  {n}
                </button>
              ))}
            </div>
          </Field>
          <p className="hint">Text direkt im Newsletter bearbeiten. Auf dem Handy stehen die Spalten untereinander.</p>
          {b.items.slice(0, MAX_CARDS).map((it, i) => (
            <details key={i} className="nle-card-settings" open={i === 0}>
              <summary>Spalte {i + 1}</summary>
              {imageButtonsFor(i, it.src ? "Bild ersetzen" : "Bild hochladen")}
              {it.src && (
                <>
                  <Field label="Bildbeschreibung">
                    <input value={it.alt} onChange={(e) => setItem(i, { alt: e.target.value })} disabled={disabled} maxLength={200} />
                  </Field>
                  <button type="button" className="secondary small-button" onClick={() => setItem(i, { src: "", alt: "" }, true)} disabled={disabled}>
                    Bild entfernen
                  </button>
                </>
              )}
              <Field label="Button-Beschriftung" hint="Leer lassen = ohne Button.">
                <input value={it.label} onChange={(e) => setItem(i, { label: e.target.value })} disabled={disabled} maxLength={60} />
              </Field>
              {it.label.trim() && (
                <>
                  <Field label="Link (Button und Bild)">
                    <LinkInput value={it.href} onChange={(href) => setItem(i, { href })} disabled={disabled} />
                  </Field>
                  <InterestField value={it.interest} href={it.href} onChange={(interest) => setItem(i, { interest })} disabled={disabled} interestChoices={interests} />
                </>
              )}
            </details>
          ))}
        </>
      );
    }
    case "quote":
      return (
        <>
          <TestimonialPicker
            disabled={disabled}
            onPick={(t) => onChange({ text: t.text, name: t.name, info: t.info, rating: t.rating, source: t.source === "google" ? "google" : null }, true)}
          />
          <Field label="Sterne">
            <select value={b.rating ?? ""} onChange={(e) => onChange({ rating: e.target.value ? Number(e.target.value) : null }, true)} disabled={disabled}>
              <option value="">keine</option>
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {"★".repeat(n) + "☆".repeat(5 - n)}
                </option>
              ))}
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={b.source === "google"} onChange={(e) => onChange({ source: e.target.checked ? "google" : null }, true)} disabled={disabled} />
            Als „Google-Bewertung“ kennzeichnen
          </label>
          <Field label="Zitat">
            <textarea rows={4} value={b.text} onChange={(e) => onChange({ text: e.target.value })} disabled={disabled} maxLength={600} />
          </Field>
          <Field label="Name">
            <input value={b.name} onChange={(e) => onChange({ name: e.target.value })} disabled={disabled} maxLength={80} />
          </Field>
          <Field label="Zusatz (optional)" hint="z. B. Ort oder „PV-Anlage mit Speicher, 2026“.">
            <input value={b.info} onChange={(e) => onChange({ info: e.target.value })} disabled={disabled} maxLength={100} />
          </Field>
          <Field label="Foto (optional)" hint="Wird rund angezeigt. Nur mit Einverständnis der Person verwenden.">
            {imageButtonsFor(undefined, b.src ? "Foto ersetzen" : "Foto hochladen")}
            {b.src && (
              <button type="button" className="secondary small-button" style={{ marginTop: 6 }} onClick={() => onChange({ src: "" }, true)} disabled={disabled}>
                Foto entfernen
              </button>
            )}
          </Field>
          {fileInput}
        </>
      );
    case "infobox":
      return (
        <>
          <p className="hint">Text direkt im Newsletter bearbeiten – für Hinweise, Fristen oder Angebote.</p>
          <Field label="Hintergrund">
            <ColorChoice value={b.color} onChange={(color) => onChange({ color }, true)} ctx={ctx} disabled={disabled} defaultLabel="Hell" />
          </Field>
          <PlaceholderHint />
        </>
      );
    case "social":
      return (
        <>
          <Field label="Ausrichtung">
            <AlignButtons value={b.align} onChange={(align) => onChange({ align }, true)} disabled={disabled} />
          </Field>
          <p className="hint">
            Die Symbole und Links kommen aus der Markenvorlage. <a href="#/einstellungen/marke">Social-Media-Links ändern</a>
          </p>
        </>
      );
    case "event":
      return (
        <>
          <Field label="Titel">
            <input value={b.title} onChange={(e) => onChange({ title: e.target.value })} disabled={disabled} maxLength={100} />
          </Field>
          <Field label="Datum">
            <input type="date" value={b.date} onChange={(e) => onChange({ date: e.target.value })} disabled={disabled} />
          </Field>
          <Field label="Uhrzeit (optional)" hint="z. B. „18:00 Uhr“ oder „18–20 Uhr“.">
            <input value={b.time} onChange={(e) => onChange({ time: e.target.value })} disabled={disabled} maxLength={40} />
          </Field>
          <Field label="Ort (optional)">
            <input value={b.place} onChange={(e) => onChange({ place: e.target.value })} disabled={disabled} maxLength={120} />
          </Field>
          <Field label="Button-Beschriftung" hint="Leer lassen = ohne Button.">
            <input value={b.label} onChange={(e) => onChange({ label: e.target.value })} disabled={disabled} maxLength={60} />
          </Field>
          {b.label.trim() && (
            <>
              <Field label="Link (z. B. Anmeldeseite)">
                <LinkInput value={b.href} onChange={(href) => onChange({ href })} disabled={disabled} />
              </Field>
              <InterestField value={b.interest} href={b.href} onChange={(interest) => onChange({ interest })} disabled={disabled} interestChoices={interests} />
            </>
          )}
        </>
      );
    case "nps":
      return (
        <>
          <Field label="Frage">
            <textarea rows={3} value={b.question} onChange={(e) => onChange({ question: e.target.value })} disabled={disabled} maxLength={300} />
          </Field>
          <Field label="Beschriftung bei 0">
            <input value={b.low} onChange={(e) => onChange({ low: e.target.value })} disabled={disabled} maxLength={40} />
          </Field>
          <Field label="Beschriftung bei 10">
            <input value={b.high} onChange={(e) => onChange({ high: e.target.value })} disabled={disabled} maxLength={40} />
          </Field>
          <p className="hint">
            Jede Zahl führt auf eine persönliche Antwortseite: Die Zahl ist dort vorausgewählt, dazu ein freiwilliges Kommentarfeld. Gespeichert wird erst beim Absenden (Virenscanner
            lösen nichts aus). Testmails speichern nichts. Auswertung und Google-Bewertungslink: <a href="#/einstellungen/zufriedenheit">Einstellungen → Zufriedenheit</a>.
          </p>
          <p className="hint">
            Umfrage-Mails gelten als Werbung: Sie gehen nur an Abonnenten bzw. – wenn erlaubt – an gekennzeichnete Bestandskunden. Für eine Umfrage nach der Inbetriebnahme: Automation
            mit Auslöser „Photovate: Projektstatus geändert“ und dieser Mail.
          </p>
        </>
      );
    case "divider":
      return <p className="hint">Trennlinie in der Hausfarbe.</p>;
    case "spacer":
      return (
        <Field label={`Höhe: ${b.height} px`}>
          <input type="range" min={8} max={96} step={4} value={b.height} onChange={(e) => onChange({ height: Number(e.target.value) })} disabled={disabled} />
        </Field>
      );
  }
}

/** Auswahl aus Einstellungen → Kundenstimmen (Inhalt wird in den Baustein kopiert). */
function TestimonialPicker({ disabled, onPick }: { disabled: boolean; onPick: (t: Testimonial) => void }) {
  const [items, setItems] = useState<Testimonial[] | null>(null);
  useEffect(() => {
    request<{ items: Testimonial[] }>("/api/admin/testimonials").then((r) => setItems(r.items), () => setItems([]));
  }, []);
  if (!items) return null;
  return (
    <Field
      label="Aus Kundenstimmen übernehmen"
      hint={items.length ? "Füllt Text, Name, Zusatz und Sterne. Danach hier frei änderbar." : undefined}
    >
      {items.length ? (
        <select
          className="tm-pick"
          value=""
          disabled={disabled}
          onChange={(e) => {
            const t = items.find((x) => x.id === e.target.value);
            if (t) onPick(t);
          }}
        >
          <option value="">– Kundenstimme wählen ({items.length}) –</option>
          {items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.rating ? `${"★".repeat(t.rating)} ` : ""}
              {t.name}: {t.text.length > 60 ? `${t.text.slice(0, 60)} …` : t.text}
            </option>
          ))}
        </select>
      ) : (
        <div className="hint">
          Noch keine Kundenstimmen gespeichert. <a href="#/einstellungen/kundenstimmen">Google-Rezensionen unter Einstellungen → Kundenstimmen hinterlegen</a>
        </div>
      )}
    </Field>
  );
}

/** Auswahl „Interesse bei Klick“ – nur Einträge aus Einstellungen → Interessen. */
function InterestField({
  value,
  href,
  onChange,
  disabled,
  interestChoices,
}: {
  value: string | undefined;
  href: string;
  onChange: (v: string) => void;
  disabled: boolean;
  interestChoices: string[];
}) {
  if (!href.trim()) return null;
  const current = value?.trim() ?? "";
  const options = current && !interestChoices.includes(current) ? [...interestChoices, current] : interestChoices;
  return (
    <Field label="Interesse bei Klick (optional)" hint={'Wer hier klickt, bekommt das Merkmal „Interesse: …“ (nutzbar in Zielgruppen). Auswahl unter Einstellungen → Interessen.'}>
      <select value={current} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">– kein Interesse –</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
            {interestChoices.includes(o) ? "" : " (nicht mehr in der Auswahl)"}
          </option>
        ))}
      </select>
    </Field>
  );
}

function PlaceholderHint() {
  return (
    <p className="hint">
      Persönliche Angaben (Briefanrede, Name, Anschrift, Anlagengröße …) über „{"{ }"} Platzhalter“ einfügen, z. B. <code>{"{{briefanrede|Sehr geehrte Damen und Herren}}"}</code>.
      Fehlt die Angabe, erscheint der Text nach dem Strich. <a href="#/einstellungen/platzhalter" target="_blank" rel="noreferrer">Alle Platzhalter</a>
    </p>
  );
}

function NewsletterSettings({
  id,
  ctx,
  subject,
  setSubject,
  design,
  update,
  editable,
  hints,
  compileErrors,
  dirty,
  save,
  setMessage,
  brandPicker,
  projectPicker,
  automationMail,
  ab,
  setAb,
  ai,
}: {
  ai: AiSetup | null;
  automationMail?: boolean;
  /** undefined = kein A/B-Test möglich (Automations-Mail) */
  ab?: AbConfig | null;
  setAb: (v: AbConfig | null) => void;
  id: string;
  ctx: BrandContext;
  subject: string;
  setSubject: (s: string) => void;
  design: Design;
  update: (fn: (d: Design) => Design, snapshot?: boolean) => void;
  editable: boolean;
  hints: string[];
  compileErrors: string[];
  dirty: boolean;
  save: () => Promise<boolean>;
  setMessage: (m: Msg) => void;
  brandPicker?: ReactNode;
  projectPicker?: ReactNode;
}) {
  const subjectRef = useRef<HTMLInputElement>(null);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);

  async function sendTest() {
    if (dirty && !(await save())) return;
    setTesting(true);
    setMessage(null);
    try {
      const to = testTo.split(/[,;\s]+/).filter(Boolean);
      const r = await newsletterApi.test(id, to);
      const failed = r.results.filter((x) => x.status !== "sent");
      setMessage(
        failed.length
          ? { kind: "warn", text: `Nicht verschickt: ${failed.map((f) => `${f.to} (${f.status === "suppressed" ? "auf der Sperrliste" : f.error ?? f.status})`).join(", ")}` }
          : { kind: "ok", text: `Testmail verschickt an ${r.results.map((x) => x.to).join(", ")}.` },
      );
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setTesting(false);
    }
  }

  const problems = [...hints, ...compileErrors];
  return (
    <>
      <h3>{automationMail ? "E-Mail der Automation" : "Newsletter"}</h3>
      {problems.length > 0 ? (
        <ul className="msg warn nl-hints nl-check" aria-label="Noch zu erledigen">
          {problems.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      ) : (
        <p className="nl-ready">✓ Alles ausgefüllt – bereit für Testmail und Versand.</p>
      )}

      <SideSection id="inbox" title="Betreff & Posteingang">
        <Field label="Betreff">
          <input ref={subjectRef} value={subject} onChange={(e) => setSubject(e.target.value)} disabled={!editable} maxLength={300} placeholder="z. B. {{vorname|Hallo}}, Neues zur Förderung 2027" />
          <div className="nl-field-foot">
            {editable ? <PlaceholderMenu className="linklike" label="Platzhalter einfügen" onInsert={(t) => insertIntoInput(subjectRef, subject, t, setSubject)} /> : <span />}
            <LengthHint text={subject} good={50} max={70} />
          </div>
        </Field>
        <Field label="Vorschautext">
          <input
            value={design.preheader}
            onChange={(e) => update((d) => ({ ...d, preheader: e.target.value }), false)}
            disabled={!editable}
            maxLength={200}
            placeholder="z. B. Jetzt Förderung sichern – nur bis 31. März"
          />
          <div className="nl-field-foot">
            <span className="hint">Kurzer Satz, der neben dem Betreff erscheint.</span>
            <LengthHint text={design.preheader} good={90} max={140} />
          </div>
        </Field>
        {editable && ai && ai.providers.length > 0 && (
          <SubjectIdeas
            setup={ai}
            subject={subject}
            text={() => toText({ ...design, blocks: design.blocks.filter((b) => b.type !== "quote") }, ctx)}
            isUsed={(x) => x.subject === subject && x.preheader === design.preheader}
            isUsedB={(x) => x.subject === ab?.subjectB && x.preheader === ab.preheaderB}
            onUse={(x) => {
              setSubject(x.subject);
              update((d) => ({ ...d, preheader: x.preheader }));
            }}
            onUseB={ab === undefined ? undefined : (x) => setAb({ ...(ab ?? DEFAULT_AB), subjectB: x.subject, preheaderB: x.preheader })}
          />
        )}
        <InboxPreview subject={subject} preheader={design.preheader} fallbackText={toText(design, ctx)} sender={ctx.companyName} />
        {ab !== undefined && <AbSubjectFields ab={ab} setAb={setAb} subject={subject} preheader={design.preheader} editable={editable} ctx={ctx} fallbackText={toText(design, ctx)} />}
      </SideSection>

      {(!automationMail || projectPicker) && (
        <SideSection id="audience" title={automationMail ? "Einordnung" : "Empfänger"}>
          {!automationMail && <Recipients campaignId={id} editable={editable} />}
          {projectPicker}
        </SideSection>
      )}

      <SideSection id="design" title="Gestaltung" defaultOpen={false}>
        {brandPicker}
        <label className="check-inline" style={{ marginBottom: 8 }}>
          <input type="checkbox" checked={design.header} onChange={(e) => update((d) => ({ ...d, header: e.target.checked }))} disabled={!editable} />
          Logo-Kopf anzeigen
        </label>
        <p className="hint">
          Farben, Schriften, Logo und Fußzeile kommen aus der gewählten <a href="#/einstellungen/marke">Markenvorlage</a>.
        </p>
      </SideSection>

      <SideSection id="test" title="Testversand">
        <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="leer = an Ihre eigene Adresse" aria-label="Testadressen" />
        <button type="button" style={{ marginTop: 8, width: "100%" }} onClick={() => void sendTest()} disabled={testing}>
          {testing ? "Sende …" : "Testmail senden"}
        </button>
        <p className="hint">Bis zu 5 Adressen, mit Komma getrennt. Betreff mit „[Test]“. Ungespeicherte Änderungen werden vorher gespeichert.</p>
      </SideSection>

      <SideSection id="help" title="Tipps" defaultOpen={false}>
        <p className="hint">Klicken Sie auf einen Baustein im Newsletter, um ihn zu bearbeiten.</p>
        <PlaceholderHint />
      </SideSection>
    </>
  );
}

/** Aufklappbarer Abschnitt der rechten Spalte; offen/zu wird im Browser gemerkt. */
function SideSection({ id, title, defaultOpen = true, children }: { id: string; title: string; defaultOpen?: boolean; children: ReactNode }) {
  const key = `pv.nleSection.${id}`;
  const [open, setOpen] = useState(() => {
    const v = localStorage.getItem(key);
    return v === null ? defaultOpen : v === "1";
  });
  return (
    <details
      className="nle-section"
      open={open}
      onToggle={(e) => {
        const now = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(now);
        localStorage.setItem(key, now ? "1" : "0");
      }}
    >
      <summary>{title}</summary>
      <div className="nle-section-body">{children}</div>
    </details>
  );
}

/** Zeichenzähler mit Ampel: bis `good` gut, bis `max` wird am Handy evtl. gekürzt, darüber sicher gekürzt. */
function LengthHint({ text, good, max }: { text: string; good: number; max: number }) {
  const n = previewPersonalize(text).length;
  if (!n) return null;
  const level = n <= good ? "ok" : n <= max ? "mid" : "long";
  const title =
    level === "ok" ? "Gute Länge – wird auch am Handy meist vollständig angezeigt." : level === "mid" ? "Am Handy wird das Ende wahrscheinlich abgeschnitten." : "Zu lang – wird in fast allen Postfächern gekürzt.";
  return (
    <span className={`nl-len len-${level}`} title={title}>
      {n} Zeichen{level === "ok" ? "" : level === "mid" ? " · am Handy evtl. gekürzt" : " · wird gekürzt"}
    </span>
  );
}

/** So erscheint die Mail in der Liste des Posteingangs (Beispieldaten für Platzhalter). */
/** Hinweise zum A/B-Test (Betreff B fehlt bzw. gleich A) – „Betreff …“ sperrt den Versand. */
function abHints(ab: AbConfig | null, subject: string): string[] {
  if (!ab) return [];
  if (!ab.subjectB.trim()) return ["Betreff B für den A/B-Test fehlt (oder Häkchen „Zwei Betreffzeilen testen“ entfernen)."];
  if (ab.subjectB.trim().toLowerCase() === subject.trim().toLowerCase()) return ["Betreff B ist gleich Betreff A – bitte eine andere Formulierung testen."];
  return [];
}

/** Häkchen „Zwei Betreffzeilen testen“ mit Betreff B und optionalem Vorschautext B. */
function AbSubjectFields({
  ab,
  setAb,
  subject,
  preheader,
  editable,
  ctx,
  fallbackText,
}: {
  ab: AbConfig | null;
  setAb: (v: AbConfig | null) => void;
  subject: string;
  preheader: string;
  editable: boolean;
  ctx: BrandContext;
  fallbackText: string;
}) {
  const refB = useRef<HTMLInputElement>(null);
  return (
    <div className="ab-box">
      <label className="check-inline">
        <input type="checkbox" checked={!!ab} disabled={!editable} onChange={(e) => setAb(e.target.checked ? { ...DEFAULT_AB } : null)} />
        <span>
          <strong>Zwei Betreffzeilen testen</strong> (A/B-Test)
        </span>
      </label>
      {ab && (
        <>
          <p className="hint" style={{ marginTop: 4 }}>
            Ein Teil der Empfänger bekommt Betreff A (oben), ein gleich großer Teil Betreff B. Nach der Testzeit geht der bessere Betreff automatisch an alle übrigen.
            Testgruppe, Dauer und Kennzahl wählen Sie beim Versenden. Die Testmail kommt zweimal (A und B).
          </p>
          <Field label="Betreff B">
            <input
              ref={refB}
              value={ab.subjectB}
              onChange={(e) => setAb({ ...ab, subjectB: e.target.value })}
              disabled={!editable}
              maxLength={300}
              placeholder="andere Formulierung, z. B. als Frage"
            />
            <div className="nl-field-foot">
              {editable ? (
                <PlaceholderMenu className="linklike" label="Platzhalter einfügen" onInsert={(t) => insertIntoInput(refB, ab.subjectB, t, (v) => setAb({ ...ab, subjectB: v }))} />
              ) : (
                <span />
              )}
              <LengthHint text={ab.subjectB} good={50} max={70} />
            </div>
          </Field>
          <Field label="Vorschautext B (optional)">
            <input
              value={ab.preheaderB}
              onChange={(e) => setAb({ ...ab, preheaderB: e.target.value })}
              disabled={!editable}
              maxLength={200}
              placeholder="leer = gleicher Vorschautext wie A"
            />
          </Field>
          <InboxPreview subject={ab.subjectB || subject} preheader={ab.preheaderB.trim() ? ab.preheaderB : preheader} fallbackText={fallbackText} sender={ctx.companyName} label="B" />
        </>
      )}
    </div>
  );
}

function InboxPreview({ subject, preheader, fallbackText, sender, label }: { subject: string; preheader: string; fallbackText: string; sender: string; label?: string }) {
  const subj = previewPersonalize(subject).trim();
  const pre = previewPersonalize(preheader).trim();
  // Ohne Vorschautext zeigen Postfächer den Anfang des Mailtextes.
  const auto = previewPersonalize(fallbackText)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^https?:\/\//.test(l) && !/^-+$/.test(l))
    .join(" ")
    .slice(0, 160);
  const now = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="inbox-preview" aria-label="Vorschau im Posteingang">
      <div className="inbox-label">{label ? `Variante ${label} im Posteingang` : "So sieht es im Posteingang aus (Handy)"}</div>
      <div className="inbox-row">
        <div className="inbox-avatar" aria-hidden>
          {(sender.trim()[0] ?? "M").toUpperCase()}
        </div>
        <div className="inbox-main">
          <div className="inbox-top">
            <strong>{sender}</strong>
            <span>{now}</span>
          </div>
          <div className={`inbox-subject ${subj ? "" : "empty"}`}>{subj || "(kein Betreff)"}</div>
          <div className={`inbox-pre ${pre ? "" : "auto"}`}>{pre || auto || "…"}</div>
        </div>
      </div>
      {!pre && auto && <div className="hint">Ohne Vorschautext zeigt das Postfach den Anfang des Textes – ein eigener Satz wirkt meist besser.</div>}
      <div className="hint">Platzhalter mit Beispieldaten (Erika).</div>
    </div>
  );
}

const nf = new Intl.NumberFormat("de-DE");

/** Kennzeichnung mit Photovate-Projektarten (sofort gespeichert, auch nach dem Versand änderbar). */
function CampaignProjectTypes({ campaignId, options, initial }: { campaignId: string; options: { id: string; name: string }[]; initial: string[] }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const initialKey = initial.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei inhaltlicher Änderung übernehmen
  useEffect(() => setValue(initial), [initialKey]);
  return (
    <div className="nle-recipients">
      <div className="sfield-label">Projektart</div>
      <ProjectTypePicker
        options={options}
        value={value}
        onChange={async (ids) => {
          setError(null);
          try {
            setValue((await newsletterApi.setProjectTypes(campaignId, ids)).project_types);
          } catch (e) {
            setError(errorText(e));
          }
        }}
      />
      <div className="hint">Ordnet den Newsletter ein; die Empfänger ändern sich dadurch nicht.</div>
      {error && <div className="small" style={{ color: "#b91c1c" }}>{error}</div>}
    </div>
  );
}

/** Empfänger-Auswahl: alle Abonnenten oder eine Zielgruppe (wird sofort gespeichert). */
function Recipients({ campaignId, editable }: { campaignId: string; editable: boolean }) {
  const [segments, setSegments] = useState<{ items: SegmentListItem[]; allSubscribers: number } | null>(null);
  const [current, setCurrent] = useState<CampaignRecipients | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    segmentsApi.campaignRecipients(campaignId).then(setCurrent).catch((e: unknown) => setError(errorText(e)));
  }, [campaignId]);
  useEffect(() => {
    load();
    segmentsApi.list().then(setSegments).catch((e: unknown) => setError(errorText(e)));
  }, [load]);

  async function choose(value: string) {
    setBusy(true);
    setError(null);
    try {
      await segmentsApi.setCampaignSegment(campaignId, value || null);
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function chooseTopic(value: string) {
    setBusy(true);
    setError(null);
    try {
      await segmentsApi.setCampaignTopic(campaignId, value || null);
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleCustomers(enabled: boolean) {
    if (enabled && !window.confirm("Auch an Bestandskunden senden?\n\nNur erlaubt für Werbung zu eigenen, ähnlichen Angeboten (PV, Speicher, Wallbox, Wärmepumpe, Wartung). Bestandskunden bekommen automatisch den Hinweis auf ihr Widerspruchsrecht.")) return;
    setBusy(true);
    setError(null);
    try {
      await segmentsApi.setIncludeCustomers(campaignId, enabled);
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="nle-recipients">
      <div className="sfield-label">Empfänger</div>
      <select value={current?.segment?.id ?? ""} onChange={(e) => void choose(e.target.value)} disabled={!editable || busy || !segments}>
        <option value="">Alle Abonnenten{segments ? ` (${nf.format(segments.allSubscribers)})` : ""}</option>
        {segments?.items.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.count !== null ? ` (${nf.format(s.count)})` : ""}
          </option>
        ))}
      </select>
      {current && (
        <div className="small" style={{ marginTop: 6 }}>
          <strong>{nf.format(current.count)}</strong> Empfänger zurzeit
          {current.includeCustomers && current.customers !== undefined && (
            <> ({nf.format(current.subscribers ?? 0)} Abonnenten + {nf.format(current.customers)} Bestandskunden)</>
          )}{" "}
          · <a href={current.segment ? `#/zielgruppen/${current.segment.id}` : "#/zielgruppen"}>Zielgruppen verwalten</a>
          {!!current.excludedByPreferences && (
            <div className="muted" title="Diese Empfänger haben das Thema abgewählt, möchten seltener Post oder pausieren gerade.">
              {nf.format(current.excludedByPreferences)} weitere diesmal nicht dabei (eigene Newsletter-Einstellungen)
            </div>
          )}
        </div>
      )}
      {current?.topics && current.topics.length > 0 && (
        <>
          <div className="sfield-label" style={{ marginTop: 12 }}>Thema</div>
          <select value={current.topicId ?? ""} onChange={(e) => void chooseTopic(e.target.value)} disabled={!editable || busy}>
            <option value="">Allgemein (an alle)</option>
            {current.topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <div className="hint">
            Wer dieses Thema abgewählt hat, bekommt den Newsletter nicht. <a href="#/einstellungen/themen">Themen verwalten</a>
          </div>
        </>
      )}
      {current && (
        <label className="check-inline" style={{ marginTop: 8 }} title="Kunden ohne Newsletter-Einwilligung nach § 7 Abs. 3 UWG – nur für Werbung zu eigenen, ähnlichen Angeboten">
          <input type="checkbox" checked={!!current.includeCustomers} onChange={(e) => void toggleCustomers(e.target.checked)} disabled={!editable || busy} />
          Auch an Bestandskunden (§ 7 Abs. 3 UWG)
        </label>
      )}
      {current?.includeCustomers && (
        <p className="hint">
          Bestandskunden bekommen vor dem Abmeldelink automatisch den Hinweis auf ihr Widerspruchsrecht. Kennzeichnung unter{" "}
          <a href="#/einstellungen/bestandskunden">Einstellungen → Bestandskunden</a>.
        </p>
      )}
      {error && <div className="small" style={{ color: "#b91c1c" }}>{error}</div>}
    </div>
  );
}

/** Mediathek: als Fenster im Editor (Bild auswählen) oder `inline` als eigene Seite unter Einstellungen (ansehen, hochladen, löschen). */
export function MediaLibrary({ onClose, onPick, inline }: { onClose?: () => void; onPick?: (url: string) => void; inline?: boolean }) {
  const [items, setItems] = useState<AssetItem[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    assetsApi
      .list()
      .then((r) => {
        setItems(r.items);
        setConfigured(r.configured);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  const pick = (url: string) => (onPick ? onPick(url) : window.open(url, "_blank", "noopener"));
  const content = (
    <>
        <div className="row" style={{ alignItems: "center", marginBottom: 8 }}>
          <h2 style={{ margin: 0, flex: 1 }}>{inline ? "Bilder" : "Mediathek"}</h2>
          <button type="button" onClick={() => file.current?.click()} disabled={uploading || !configured}>
            {uploading ? "Lade hoch …" : "Neues Bild hochladen"}
          </button>
          {onClose && (
            <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
          )}
          <input
            ref={file}
            type="file"
            hidden
            accept="image/jpeg,image/png,image/gif,image/webp"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              setUploading(true);
              try {
                const { url } = await uploadImage(f);
                if (onPick) onPick(url);
                else setItems(await assetsApi.list().then((r) => r.items));
              } catch (err) {
                setError(errorText(err));
              } finally {
                setUploading(false);
              }
            }}
          />
        </div>
        {error && <p className="msg error">{error}</p>}
        {!configured && <p className="msg warn">{UPLOAD_ERRORS.storage_not_configured}</p>}
        {!items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint">Noch keine Bilder hochgeladen.</p>
        ) : (
          <div className="media-grid">
            {items.map((i) => (
              <div key={i.id} className="media-item">
                <button type="button" className="media-pick" onClick={() => pick(i.url)} title={i.name ?? ""}>
                  <img src={i.url} alt={i.name ?? ""} loading="lazy" />
                  <span>{i.name}</span>
                </button>
                <button
                  type="button"
                  className="media-delete"
                  title="Bild löschen"
                  aria-label={`Bild ${i.name ?? ""} löschen`}
                  onClick={async () => {
                    setError(null);
                    try {
                      let r = await assetsApi.remove(i.id);
                      if ("error" in r && r.error === "in_use_drafts") {
                        if (!window.confirm(`Das Bild steckt in ${r.drafts} Newsletter-Entwurf/Entwürfen. Trotzdem löschen? Dort fehlt es dann.`)) return;
                        r = await assetsApi.remove(i.id, true);
                      }
                      if ("error" in r) {
                        setError(
                          r.error === "in_use_locked"
                            ? r.brand
                              ? "Dieses Bild wird in einer Markenvorlage verwendet (z. B. als Logo) und kann nicht gelöscht werden."
                              : r.savedBlock
                              ? "Dieses Bild steckt in einem eigenen Baustein – zuerst den Baustein links unter „Eigene Bausteine“ löschen."
                              : r.blog
                              ? "Dieses Bild wird in einem Blogbeitrag verwendet und bleibt deshalb erhalten."
                              : `Dieses Bild steckt in ${r.sent} geplanten oder versendeten Newsletter(n) – es bleibt erhalten, damit es in verschickten Mails weiter angezeigt wird.`
                            : r.error,
                        );
                        return;
                      }
                      setItems((list) => (list ?? []).filter((x) => x.id !== i.id));
                    } catch (err) {
                      setError(errorText(err));
                    }
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
    </>
  );
  if (inline) return <section className="card">{content}</section>;
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        {content}
      </div>
    </div>
  );
}
