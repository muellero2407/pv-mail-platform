import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "./api";
import { newsletterApi, type CampaignDetail, type CampaignListItem } from "./newsletter/api";
import {
  BLOCK_LABEL,
  defaultDesign,
  newBlock,
  previewPersonalize,
  toMjml,
  toText,
  warnings,
  type Align,
  type Block,
  type BlockType,
  type Design,
} from "./newsletter/design";

const STATUS_LABEL: Record<string, string> = {
  draft: "Entwurf",
  scheduled: "geplant",
  sending: "wird versendet",
  sent: "versendet",
  paused: "pausiert",
  cancelled: "abgebrochen",
};

const ERRORS: Record<string, string> = {
  unsubscribe_link_missing: "Der Abmeldelink fehlt.",
  too_large: "Der Newsletter ist zu groß (zu viel Inhalt).",
  not_editable: "Dieser Newsletter ist kein Entwurf mehr und kann nicht geändert werden.",
  not_deletable: "Nur Entwürfe ohne Versand können gelöscht werden.",
  not_saved: "Bitte zuerst speichern.",
  subject_missing: "Bitte einen Betreff eintragen und speichern.",
  invalid_email: "Mindestens eine Adresse ist ungültig.",
  too_many_recipients: "Höchstens 5 Testadressen.",
};
const errorText = (e: unknown) => (e instanceof ApiError ? ERRORS[e.message] ?? e.message : String(e));

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" }) : "–";

export function NewsletterPage({ id }: { id: string | null }) {
  return id ? <NewsletterEditor id={id} /> : <NewsletterList />;
}

function NewsletterList() {
  const [items, setItems] = useState<CampaignListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    newsletterApi
      .list()
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  async function create() {
    const name = window.prompt("Name des Newsletters (nur intern sichtbar):", "Newsletter " + new Date().toLocaleDateString("de-DE", { month: "long", year: "numeric" }));
    if (name === null) return;
    setBusy(true);
    try {
      const { id } = await newsletterApi.create(name);
      window.location.hash = `#/newsletter/${id}`;
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(id: string) {
    setBusy(true);
    try {
      const r = await newsletterApi.duplicate(id);
      window.location.hash = `#/newsletter/${r.id}`;
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: CampaignListItem) {
    if (!window.confirm(`Entwurf „${item.name}“ wirklich löschen?`)) return;
    try {
      await newsletterApi.remove(item.id);
      load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <>
      <h1>Newsletter</h1>
      <section className="card">
        <div className="row wrap actionbar">
          <button type="button" onClick={() => void create()} disabled={busy}>
            Neuer Newsletter
          </button>
        </div>
        {error && <p className="msg error">{error}</p>}
        {!items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint">Noch keine Newsletter. Leg den ersten mit „Neuer Newsletter“ an.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Betreff</th>
                  <th>Status</th>
                  <th>Geändert</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <a href={`#/newsletter/${i.id}`}>{i.name}</a>
                    </td>
                    <td className="small">{i.subject || <span className="muted">–</span>}</td>
                    <td>
                      <span className={`badge ${i.status === "sent" ? "ok" : "neutral"}`}>{STATUS_LABEL[i.status] ?? i.status}</span>
                    </td>
                    <td className="small nowrap">{fmt(i.updated_at)}</td>
                    <td className="nowrap">
                      <button type="button" className="secondary small-button" onClick={() => void duplicate(i.id)} disabled={busy}>
                        Duplizieren
                      </button>{" "}
                      {i.status === "draft" && i.messages === 0 && (
                        <button type="button" className="secondary small-button danger" onClick={() => void remove(i)}>
                          Löschen
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

type Compiled = { html: string; errors: string[] };

function NewsletterEditor({ id }: { id: string }) {
  const [data, setData] = useState<CampaignDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [design, setDesign] = useState<Design | null>(null);
  const [dirty, setDirty] = useState(false);
  const [compiled, setCompiled] = useState<Compiled | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const [mobile, setMobile] = useState(false);
  const dragIndex = useRef<number | null>(null);

  useEffect(() => {
    newsletterApi
      .get(id)
      .then((d) => {
        setData(d);
        setName(d.campaign.name);
        setSubject(d.campaign.subject ?? "");
        setDesign(d.design ?? defaultDesign(d.assets.companyName));
        setDirty(!d.design);
      })
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, [id]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const mjml = useMemo(() => (design && data ? toMjml(design, subject, data.assets) : ""), [design, subject, data]);

  // MJML im Browser umwandeln (Bibliothek wird erst hier geladen).
  useEffect(() => {
    if (!mjml) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void import("mjml-browser").then(({ default: mjml2html }) => {
        if (cancelled) return;
        const r = mjml2html(mjml, { validationLevel: "soft" });
        setCompiled({ html: r.html, errors: r.errors.map((e) => e.formattedMessage) });
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [mjml]);

  if (loadError) return <p className="msg error">{loadError}</p>;
  if (!data || !design) return <p>Lade …</p>;
  const editable = data.campaign.status === "draft";

  const update = (fn: (d: Design) => Design) => {
    setDesign((d) => (d ? fn(d) : d));
    setDirty(true);
  };
  const updateBlock = (bid: string, patch: Partial<Block>) =>
    update((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === bid ? ({ ...b, ...patch } as Block) : b)) }));
  const move = (from: number, to: number) =>
    update((d) => {
      if (to < 0 || to >= d.blocks.length || from === to) return d;
      const blocks = [...d.blocks];
      const [b] = blocks.splice(from, 1);
      blocks.splice(to, 0, b!);
      return { ...d, blocks };
    });
  const add = (type: BlockType) => update((d) => ({ ...d, blocks: [...d.blocks, newBlock(type)] }));
  const removeBlock = (bid: string) => update((d) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== bid) }));

  const hints = warnings(design, subject);

  async function save(): Promise<boolean> {
    if (!design || !compiled) return false;
    setSaving(true);
    setMessage(null);
    try {
      await newsletterApi.save(id, { name, subject, design, mjml, html: compiled.html, text: toText(design) });
      setDirty(false);
      setMessage({ kind: "ok", text: "Gespeichert." });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
      return false;
    } finally {
      setSaving(false);
    }
  }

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

  return (
    <>
      <p className="small">
        <a href="#/newsletter">← Alle Newsletter</a>
      </p>
      <div className="row wrap actionbar">
        <h1 style={{ margin: 0, flex: 1 }}>{name || "Newsletter"}</h1>
        <span className={`badge ${dirty ? "warn" : "ok"}`}>{dirty ? "nicht gespeichert" : "gespeichert"}</span>
        {editable && (
          <button type="button" onClick={() => void save()} disabled={saving || !compiled}>
            {saving ? "Speichere …" : "Speichern"}
          </button>
        )}
      </div>
      {message && <p className={`msg ${message.kind}`}>{message.text}</p>}
      {!editable && <p className="msg warn">Dieser Newsletter ist kein Entwurf mehr und kann nicht mehr geändert werden. Mit „Duplizieren“ in der Liste erstellst du eine bearbeitbare Kopie.</p>}

      <div className="nl-editor">
        <div className="nl-left">
          <section className="card">
            <label className="field">
              Name (intern)
              <input value={name} onChange={(e) => (setName(e.target.value), setDirty(true))} disabled={!editable} maxLength={200} />
            </label>
            <label className="field">
              Betreff
              <input value={subject} onChange={(e) => (setSubject(e.target.value), setDirty(true))} disabled={!editable} maxLength={300} placeholder="z. B. {{vorname|Hallo}}, Neues zur Förderung 2027" />
            </label>
            <label className="field">
              Vorschautext <span className="hint">(erscheint im Posteingang neben dem Betreff)</span>
              <input value={design.preheader} onChange={(e) => update((d) => ({ ...d, preheader: e.target.value }))} disabled={!editable} maxLength={200} />
            </label>
            <p className="hint">
              Platzhalter: <code>{"{{vorname}}"}</code>, <code>{"{{nachname}}"}</code> – mit Ersatz, falls unbekannt:{" "}
              <code>{"{{vorname|liebe Leserin, lieber Leser}}"}</code>
            </p>
          </section>

          <section className="card">
            <h2>Inhalt</h2>
            {design.blocks.length === 0 && <p className="hint">Noch keine Bausteine – unten hinzufügen.</p>}
            {design.blocks.map((b, i) => (
              <div
                key={b.id}
                className="nl-block"
                draggable={editable}
                onDragStart={() => (dragIndex.current = i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex.current !== null) move(dragIndex.current, i);
                  dragIndex.current = null;
                }}
              >
                <div className="nl-block-head">
                  <span className="nl-handle" title="Zum Verschieben ziehen">⠿</span>
                  <strong>{BLOCK_LABEL[b.type]}</strong>
                  <span className="spacer" />
                  {editable && (
                    <>
                      <button type="button" className="secondary small-button" onClick={() => move(i, i - 1)} disabled={i === 0} title="nach oben">↑</button>
                      <button type="button" className="secondary small-button" onClick={() => move(i, i + 1)} disabled={i === design.blocks.length - 1} title="nach unten">↓</button>
                      <button type="button" className="secondary small-button danger" onClick={() => removeBlock(b.id)} title="entfernen">✕</button>
                    </>
                  )}
                </div>
                <BlockFields block={b} onChange={(p) => updateBlock(b.id, p)} disabled={!editable} hasLogo={!!data.assets.logoUrl} />
              </div>
            ))}
            {editable && (
              <div className="row wrap nl-add">
                {(Object.keys(BLOCK_LABEL) as BlockType[]).map((t) => (
                  <button key={t} type="button" className="secondary small-button" onClick={() => add(t)}>
                    + {BLOCK_LABEL[t]}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <h2>Gestaltung &amp; Fußzeile</h2>
            <div className="row wrap">
              <label className="field color">
                Hauptfarbe
                <input type="color" value={design.brandColor} onChange={(e) => update((d) => ({ ...d, brandColor: e.target.value }))} disabled={!editable} />
              </label>
              <label className="field color">
                Textfarbe
                <input type="color" value={design.textColor} onChange={(e) => update((d) => ({ ...d, textColor: e.target.value }))} disabled={!editable} />
              </label>
              <label className="field color">
                Hintergrund
                <input type="color" value={design.background} onChange={(e) => update((d) => ({ ...d, background: e.target.value }))} disabled={!editable} />
              </label>
            </div>
            <label className="field">
              Fußzeile <span className="hint">(Firma und Anschrift sind Pflicht; der Abmeldelink wird immer automatisch angehängt)</span>
              <textarea rows={4} value={design.footer} onChange={(e) => update((d) => ({ ...d, footer: e.target.value }))} disabled={!editable} />
            </label>
          </section>

          <section className="card">
            <h2>Testversand</h2>
            <div className="row wrap">
              <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="leer = an dich selbst; bis zu 5 Adressen, mit Komma getrennt" />
              <button type="button" onClick={() => void sendTest()} disabled={testing || saving}>
                {testing ? "Sende …" : "Testmail senden"}
              </button>
            </div>
            <p className="hint">Die Testmail geht nur an diese Adressen (Betreff mit „[Test]“). Ungespeicherte Änderungen werden vorher gespeichert.</p>
          </section>
        </div>

        <div className="nl-right">
          <div className="nl-preview-bar">
            <strong>Vorschau</strong>
            <span className="spacer" />
            <button type="button" className={`secondary small-button ${!mobile ? "active" : ""}`} onClick={() => setMobile(false)}>Desktop</button>
            <button type="button" className={`secondary small-button ${mobile ? "active" : ""}`} onClick={() => setMobile(true)}>Handy</button>
          </div>
          {hints.length > 0 && (
            <ul className="msg warn nl-hints">
              {hints.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          )}
          {compiled?.errors.length ? <p className="msg error small">{compiled.errors.join(" · ")}</p> : null}
          <iframe
            title="Vorschau"
            className="nl-preview"
            style={{ width: mobile ? 375 : "100%" }}
            sandbox=""
            srcDoc={compiled ? previewPersonalize(compiled.html) : "<p style='font-family:sans-serif'>Vorschau wird erstellt …</p>"}
          />
          <p className="hint">Vorschau mit Beispieldaten (Vorname „Erika“).</p>
        </div>
      </div>
    </>
  );
}

function AlignSelect({ value, onChange, disabled }: { value: Align; onChange: (a: Align) => void; disabled: boolean }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Align)} disabled={disabled} aria-label="Ausrichtung">
      <option value="left">links</option>
      <option value="center">mittig</option>
      <option value="right">rechts</option>
    </select>
  );
}

function BlockFields({ block: b, onChange, disabled, hasLogo }: { block: Block; onChange: (p: Partial<Block>) => void; disabled: boolean; hasLogo: boolean }) {
  switch (b.type) {
    case "logo":
      return (
        <div className="row wrap">
          <AlignSelect value={b.align} onChange={(align) => onChange({ align })} disabled={disabled} />
          {!hasLogo && <span className="hint">Logo-Adresse unbekannt (PUBLIC_BASE_URL fehlt).</span>}
        </div>
      );
    case "heading":
      return (
        <div className="row wrap">
          <input value={b.text} onChange={(e) => onChange({ text: e.target.value })} disabled={disabled} maxLength={200} />
          <AlignSelect value={b.align} onChange={(align) => onChange({ align })} disabled={disabled} />
        </div>
      );
    case "text":
      return (
        <>
          <textarea className="nl-text" rows={6} value={b.text} onChange={(e) => onChange({ text: e.target.value })} disabled={disabled} />
          <p className="hint">**fett** · [Linktext](https://…) · Zeilen mit „- “ = Aufzählung · Leerzeile = neuer Absatz</p>
        </>
      );
    case "image":
      return (
        <>
          <input value={b.src} onChange={(e) => onChange({ src: e.target.value })} disabled={disabled} placeholder="Bild-Adresse (https://…), z. B. von eurer Website" />
          <div className="row wrap" style={{ marginTop: 6 }}>
            <input value={b.alt} onChange={(e) => onChange({ alt: e.target.value })} disabled={disabled} placeholder="Bildbeschreibung (für Barrierefreiheit)" />
            <input value={b.href} onChange={(e) => onChange({ href: e.target.value })} disabled={disabled} placeholder="Link beim Klick (optional)" />
            <label className="field inline">
              Breite
              <input type="number" min={50} max={600} value={b.width} onChange={(e) => onChange({ width: Number(e.target.value) })} disabled={disabled} />
            </label>
          </div>
        </>
      );
    case "button":
      return (
        <div className="row wrap">
          <input value={b.label} onChange={(e) => onChange({ label: e.target.value })} disabled={disabled} placeholder="Beschriftung" maxLength={80} />
          <input value={b.href} onChange={(e) => onChange({ href: e.target.value })} disabled={disabled} placeholder="https://…" />
          <AlignSelect value={b.align} onChange={(align) => onChange({ align })} disabled={disabled} />
        </div>
      );
    case "spacer":
      return (
        <label className="field inline">
          Höhe (Pixel)
          <input type="number" min={4} max={120} value={b.height} onChange={(e) => onChange({ height: Number(e.target.value) })} disabled={disabled} />
        </label>
      );
    case "divider":
      return null;
  }
}
