import { useEffect, useMemo, useRef, useState } from "react";
import { BLOG_CATEGORIES, BLOG_LIMITS, blogMissing, renderBlogHtml, type BlogFields, type BlogTextField } from "@pv/shared";
import { ApiError, request, type Account } from "./api";
import { MediaLibrary } from "./newsletter/Editor";
import { uploadImage } from "./newsletter/images";
import { htmlToMarkdown } from "./pasteMarkdown";

interface PostMeta {
  id: string;
  slug: string | null;
  live: boolean;
  /** Seit der letzten Veröffentlichung geändert. */
  changed: boolean;
  published_at: string | null;
  updated_at: string;
}
type Post = BlogFields & PostMeta;
interface BlogList {
  items: (PostMeta & { title: string; category: string; image_url: string })[];
  ai: boolean;
  chatgpt: boolean;
  hook: boolean;
  siteUrl: string;
}
type Provider = "gemini" | "chatgpt";
const PROVIDER: Record<Provider, string> = { gemini: "Gemini", chatgpt: "ChatGPT" };
interface Draft {
  fields: Partial<BlogFields>;
  check: string[];
}
type Build = "started" | "not_configured" | "failed";

const URL_ = "/api/admin/blog";
const send = <T,>(path: string, method: string, body?: unknown) => request<T>(`${URL_}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const ERR: Record<string, string> = {
  ai_not_configured: "Der Gemini-Schlüssel ist noch nicht hinterlegt.",
  ai_key: "Google lehnt den Gemini-Schlüssel ab. Bitte Schlüssel und Zahlungsart in Google AI Studio prüfen.",
  ai_quota: "Google nimmt gerade keine Anfragen an: Guthaben aufgebraucht oder Limit erreicht. Bitte in Google AI Studio nachsehen.",
  ai_blocked: "Gemini hat dazu nichts geliefert. Bitte anders formulieren.",
  ai_failed: "Gemini hat nicht richtig geantwortet. Bitte noch einmal versuchen.",
  ai_daily_limit: "Das Tageslimit für KI-Aufrufe ist erreicht. Morgen geht es weiter.",
  too_short: "Bitte etwas mehr schreiben, damit die KI genug Stoff hat.",
  changed_elsewhere: "Der Beitrag wurde inzwischen an anderer Stelle geändert. Bitte kopieren Sie Ihren Text und laden Sie die Seite neu.",
  is_live: "Der Beitrag ist auf der Website. Bitte zuerst von der Website nehmen.",
  invalid_image: "Dieses Bild liegt nicht in der Mediathek.",
  not_found: "Diesen Beitrag gibt es nicht mehr.",
};
const errText = (e: unknown) => (e instanceof ApiError ? (ERR[e.message] ?? e.detail ?? `Das hat nicht geklappt (Fehler ${e.status}). Ihr Text ist gespeichert, wenn „Speichern“ grau ist.`) : e instanceof Error && e.message ? e.message : "Das hat nicht geklappt.");
const ERR_CHATGPT: Record<string, string> = {
  ai_key: "OpenAI lehnt den Schlüssel ab. Bitte den Schlüssel auf platform.openai.com prüfen.",
  ai_quota: "Bei OpenAI ist das Guthaben aufgebraucht oder ein Limit erreicht. Bitte auf platform.openai.com nachsehen.",
  ai_blocked: "ChatGPT hat dazu nichts geliefert. Bitte anders formulieren.",
  ai_failed: "ChatGPT hat nicht richtig geantwortet. Bitte noch einmal versuchen.",
};
const draftError = (p: Provider, e: unknown) => (p === "chatgpt" && e instanceof ApiError && ERR_CHATGPT[e.message]) || errText(e);
const BUILD: Record<Build, string> = {
  started: "Die Website wird neu aufgebaut. Das dauert etwa ein bis zwei Minuten.",
  not_configured: "Gespeichert. Die Verbindung zur Website fehlt noch, deshalb erscheint die Änderung erst beim nächsten Aufbau der Website.",
  failed: "Gespeichert, aber der Neuaufbau der Website ließ sich nicht starten. Bitte „Website neu aufbauen“ in der Übersicht versuchen.",
};
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium" }) : "");
const can = (a: Account, p: Account["permissions"][number]) => a.permissions.includes(p);

function StatusBadge({ p }: { p: PostMeta }) {
  if (!p.live) return <span className="badge neutral">Entwurf</span>;
  return p.changed ? <span className="badge warn">online, Änderungen offen</span> : <span className="badge ok">online</span>;
}

export function BlogPage({ id, account }: { id: string | null; account: Account }) {
  const [list, setList] = useState<BlogList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    request<BlogList>(URL_)
      .then(setList)
      .catch((e: unknown) => setError(errText(e)));
  }, [id]);
  if (error) return <p className="msg error">{error}</p>;
  if (!list) return <p>Lade …</p>;
  return id ? <BlogEditor key={id} id={id} env={list} account={account} /> : <BlogOverview list={list} account={account} />;
}

function BlogOverview({ list, account }: { list: BlogList; account: Account }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const edit = can(account, "content.edit");
  async function create() {
    setBusy(true);
    try {
      const { id } = await send<{ id: string }>("", "POST", {});
      window.location.hash = `#/blog/${id}`;
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
      setBusy(false);
    }
  }
  async function rebuild() {
    setBusy(true);
    try {
      const { build } = await send<{ build: Build }>("/rebuild", "POST", {});
      setMsg({ kind: build === "started" ? "ok" : "error", text: build === "started" ? BUILD.started : "Der Neuaufbau ließ sich nicht starten." });
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="row wrap blog-head">
        <h1>Blog</h1>
        <span className="spacer" />
        {list.hook && can(account, "newsletter.send") && (
          <button type="button" className="secondary" onClick={() => void rebuild()} disabled={busy}>
            Website neu aufbauen
          </button>
        )}
        {edit && (
          <button type="button" onClick={() => void create()} disabled={busy}>
            + Neuer Beitrag
          </button>
        )}
      </div>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      {(!list.ai || !list.hook) && (
        <div className="msg warn">
          <strong>Noch einzurichten:</strong>
          <ul>
            {!list.ai && <li>Gemini-Schlüssel: Bis dahin schreiben Sie selbst und laden eigene Bilder hoch.</li>}
            {!list.hook && <li>Verbindung zur Website: Bis dahin werden Beiträge gespeichert, erscheinen aber nicht sofort online.</li>}
          </ul>
        </div>
      )}
      {list.items.length === 0 ? (
        <div className="card">
          <h2>Noch keine Beiträge</h2>
          <p className="muted">Legen Sie den ersten an. Sie können einen fertigen Text einfügen oder nur Stichworte geben.</p>
        </div>
      ) : (
        <div className="blog-list">
          {list.items.map((p) => (
            <a key={p.id} href={`#/blog/${p.id}`} className="card blog-item">
              {p.image_url ? <img src={p.image_url} alt="" loading="lazy" /> : <span className="blog-noimg">kein Bild</span>}
              <span>
                <strong>{p.title || "Ohne Überschrift"}</strong>
                <span className="muted small">
                  {[p.category, p.live ? `veröffentlicht ${date(p.published_at)}` : `geändert ${date(p.updated_at)}`].filter(Boolean).join(" · ")}
                </span>
                <StatusBadge p={p} />
              </span>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

const TEXT_FIELDS = Object.keys(BLOG_LIMITS) as BlogTextField[];
const pick = (p: Post): BlogFields => ({ ...(Object.fromEntries(TEXT_FIELDS.map((k) => [k, p[k]])) as Record<BlogTextField, string>), image_ai: p.image_ai });

/** Bild aus der Gemini-Antwort (Base64) als Datei. */
async function geminiImage(prompt: string): Promise<File> {
  const data = await send<{ steps?: { type?: string; content?: { type?: string; data?: string; mime_type?: string }[] }[] }>("/ai/image", "POST", { prompt });
  const img = (data.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === "image" && c.data)
    .at(-1);
  if (!img?.data) throw new Error(ERR.ai_blocked);
  const type = img.mime_type ?? "image/jpeg";
  const bytes = Uint8Array.from(atob(img.data), (ch) => ch.charCodeAt(0));
  return new File([bytes], `KI-Bild.${type === "image/png" ? "png" : "jpg"}`, { type });
}

function BlogEditor({ id, env, account }: { id: string; env: BlogList; account: Account }) {
  const [post, setPost] = useState<Post | null>(null);
  const [f, setF] = useState<BlogFields | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [check, setCheck] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<{ provider: Provider; draft?: Draft; error?: string }[]>([]);
  const [images, setImages] = useState<{ file: File; url: string }[]>([]);
  const [library, setLibrary] = useState(false);
  const [mode, setMode] = useState<"own" | "notes">("own");
  const fileInput = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);
  const edit = can(account, "content.edit");
  const publishRight = can(account, "newsletter.send");

  useEffect(() => {
    request<{ post: Post }>(`${URL_}/${id}`)
      .then(({ post: p }) => {
        setPost(p);
        setF(pick(p));
        if (p.notes) setMode("notes");
      })
      .catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));
    const created = urls.current;
    return () => created.forEach((u) => URL.revokeObjectURL(u));
  }, [id]);

  const dirty = !!post && !!f && JSON.stringify(f) !== JSON.stringify(pick(post));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const html = useMemo(() => renderBlogHtml(f?.body ?? ""), [f?.body]);
  if (!post || !f) return msg ? <p className={`msg ${msg.kind}`}>{msg.text}</p> : <p>Lade …</p>;

  const set = (patch: Partial<BlogFields>) => setF((x) => (x ? { ...x, ...patch } : x));
  const missing = blogMissing(f);
  const liveUrl = post.live && post.slug ? `${env.siteUrl}/blog/${post.slug}/` : null;

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }
  async function save(fields: BlogFields, base: string): Promise<Post> {
    const { post: p } = await send<{ post: Post }>(`/${id}`, "PUT", { ...fields, base });
    setPost(p);
    setF(pick(p));
    return p;
  }

  const providers: Provider[] = [...(env.ai ? (["gemini"] as const) : []), ...(env.chatgpt ? (["chatgpt"] as const) : [])];
  const ask = (provider: Provider, kind: "draft" | "meta") => send<Draft>("/ai/text", "POST", { provider, mode: kind, notes: f.notes, title: f.title, body: f.body });

  const compare = () =>
    void run("Gemini und ChatGPT schreiben je einen Entwurf, das dauert bis zu einer Minute …", async () => {
      setDrafts([]);
      const r = await Promise.allSettled(providers.map((p) => ask(p, "draft")));
      setDrafts(r.map((x, i) => (x.status === "fulfilled" ? { provider: providers[i]!, draft: x.value } : { provider: providers[i]!, error: draftError(providers[i]!, x.reason) })));
    });

  const useDraft = (d: Draft) => {
    if (f.body.trim() && !window.confirm("Der vorhandene Text wird durch diese Variante ersetzt. Fortfahren?")) return;
    void run("Variante wird übernommen …", async () => {
      const patch = { ...d.fields };
      if (f.image_url) delete patch.image_alt;
      const next = { ...f, ...patch };
      setCheck(d.check);
      setF(next);
      await save(next, post.updated_at);
      setDrafts([]);
      setMsg({ kind: "ok", text: "Die Variante ist übernommen und gespeichert. Bitte lesen und prüfen Sie sie." });
    });
  };

  const write = (kind: "draft" | "meta") => {
    if (kind === "draft" && f.body.trim() && !window.confirm("Der vorhandene Text wird durch den neuen Entwurf ersetzt. Fortfahren?")) return;
    void run(kind === "draft" ? "Beitrag wird geschrieben …" : "Felder werden ausgefüllt …", async () => {
      const provider = providers[0]!;
      const r = await ask(provider, kind).catch((e: unknown) => {
        throw new Error(draftError(provider, e));
      });
      const patch = { ...r.fields };
      // Die eigene Überschrift bleibt stehen, die Bildbeschreibung gehört zu einem schon gewählten Bild.
      if (kind === "meta" && f.title.trim()) delete patch.title;
      if (f.image_url) delete patch.image_alt;
      setCheck(r.check);
      const next = { ...f, ...patch };
      setF(next);
      await save(next, post.updated_at);
      setMsg({ kind: "ok", text: kind === "draft" ? "Der Entwurf ist da und gespeichert. Bitte lesen und prüfen Sie ihn." : "Die übrigen Felder sind ausgefüllt und gespeichert." });
    });
  };

  const suggest = () =>
    void run("Bilder werden erzeugt, das dauert bis zu einer Minute …", async () => {
      const r = await Promise.allSettled([1, 2, 3].map(() => geminiImage(f.image_prompt)));
      const ok = r.flatMap((x) => (x.status === "fulfilled" ? [{ file: x.value, url: URL.createObjectURL(x.value) }] : []));
      urls.current.push(...ok.map((x) => x.url));
      if (ok.length) setImages(ok);
      const bad = r.find((x) => x.status === "rejected");
      if (bad && !ok.length) throw bad.reason;
      setMsg(bad ? { kind: "warn", text: `Nur ${ok.length} von 3 Bildern sind fertig geworden.` } : null);
    });

  const useImage = (file: File, ai: boolean) =>
    void run("Bild wird gespeichert …", async () => {
      const { url } = await uploadImage(ai ? new File([file], `KI-Bild ${f.title}`.slice(0, 80), { type: file.type }) : file);
      // Beschreibung des alten Bildes nicht für ein anderes Motiv weiterverwenden.
      const next = { ...f, image_url: url, image_ai: ai, image_alt: !ai && f.image_url ? "" : f.image_alt };
      setF(next);
      await save(next, post.updated_at);
      if (ai) setImages([]);
    });

  const publish = () =>
    void run("Beitrag wird veröffentlicht …", async () => {
      if (dirty) await save(f, post.updated_at);
      const r = await send<{ build: Build; post: Post }>(`/${id}/publish`, "POST", {});
      setPost(r.post);
      setMsg({ kind: r.build === "started" ? "ok" : "warn", text: `${r.build === "started" ? "Veröffentlicht. " : ""}${BUILD[r.build]}` });
    });
  const unpublish = () => {
    if (!window.confirm("Den Beitrag von der Website nehmen? Er bleibt hier als Entwurf erhalten.")) return;
    void run("Beitrag wird von der Website genommen …", async () => {
      const r = await send<{ build: Build; post: Post }>(`/${id}/unpublish`, "POST", {});
      setPost(r.post);
      setMsg({ kind: r.build === "started" ? "ok" : "warn", text: BUILD[r.build] });
    });
  };
  const remove = () => {
    if (!window.confirm("Diesen Entwurf endgültig löschen?")) return;
    void run("Entwurf wird gelöscht …", async () => {
      await send(`/${id}`, "DELETE");
      window.location.hash = "#/blog";
    });
  };

  const paste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const source = e.clipboardData.getData("text/html");
    const md = source ? htmlToMarkdown(source) : "";
    if (!md) return;
    e.preventDefault();
    const t = e.currentTarget;
    const at = t.selectionStart;
    set({ body: (f.body.slice(0, at) + md + f.body.slice(t.selectionEnd)).slice(0, BLOG_LIMITS.body) });
  };

  const input = (key: BlogTextField, label: string, opts: { rows?: number; hint?: string; count?: boolean } = {}) => (
    <label className="blog-field" key={key}>
      <span>
        {label}
        {opts.count && <span className="muted small"> {f[key].length} von {BLOG_LIMITS[key]}</span>}
      </span>
      {opts.rows ? (
        <textarea rows={opts.rows} value={f[key]} maxLength={BLOG_LIMITS[key]} onChange={(e) => set({ [key]: e.target.value })} onPaste={key === "body" ? paste : undefined} />
      ) : (
        <input value={f[key]} maxLength={BLOG_LIMITS[key]} onChange={(e) => set({ [key]: e.target.value })} />
      )}
      {opts.hint && <span className="hint">{opts.hint}</span>}
    </label>
  );

  return (
    <>
      <p>
        <a href="#/blog" onClick={(e) => dirty && !window.confirm("Es gibt ungespeicherte Änderungen. Trotzdem verlassen?") && e.preventDefault()}>
          ← Alle Beiträge
        </a>
      </p>
      <div className="row wrap blog-head">
        <h1>{f.title || "Neuer Beitrag"}</h1>
        <StatusBadge p={post} />
        {liveUrl && (
          <a href={liveUrl} target="_blank" rel="noopener">
            Auf der Website ansehen
          </a>
        )}
      </div>
      {busy && <p className="msg info" role="status">{busy}</p>}
      {msg && <p className={`msg ${msg.kind}`} role="status">{msg.text}</p>}
      {check.length > 0 && (
        <div className="msg warn">
          <strong>Bitte fachlich prüfen:</strong>
          <ul>{check.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
      )}
      <fieldset className="blog-cols" disabled={!edit || !!busy}>
        <div>
          <div className="card">
            <h2>1. Text</h2>
            <div className="chips blog-mode">
              <button type="button" className={`chip ${mode === "own" ? "on" : ""}`} aria-pressed={mode === "own"} onClick={() => setMode("own")}>
                Selbst schreiben
              </button>
              <button type="button" className={`chip ${mode === "notes" ? "on" : ""}`} aria-pressed={mode === "notes"} onClick={() => setMode("notes")}>
                Aus Stichworten
              </button>
            </div>
            {mode === "notes" && (
              <div className="blog-notes">
                {input("notes", "Worum geht es?", { rows: 5, hint: `Ein paar Sätze genügen, am Handy auch diktiert. ${providers.length > 1 ? "Der Text geht an Google und OpenAI" : providers[0] === "chatgpt" ? "Der Text geht an OpenAI" : "Der Text geht an Google"}: bitte keine Namen oder Adressen von Kunden.` })}
                <button type="button" onClick={() => (providers.length > 1 ? compare() : write("draft"))} disabled={!providers.length || f.notes.trim().length < 20}>
                  {providers.length > 1 ? "2 Varianten schreiben lassen" : "Beitrag schreiben lassen"}
                </button>
                {drafts.length > 0 && (
                  <div className="blog-drafts">
                    {drafts.map(({ provider, draft, error }) => (
                      <section key={provider} aria-label={`Variante von ${PROVIDER[provider]}`}>
                        <h3>{PROVIDER[provider]}</h3>
                        {draft ? (
                          <>
                            <div className="blog-draft-text" tabIndex={0}>
                              <strong>{draft.fields.title}</strong>
                              <p>{draft.fields.teaser}</p>
                              <div dangerouslySetInnerHTML={{ __html: renderBlogHtml(draft.fields.body ?? "") }} />
                            </div>
                            <button type="button" onClick={() => useDraft(draft)}>
                              Diese übernehmen
                            </button>
                          </>
                        ) : (
                          <p className="msg error">{error}</p>
                        )}
                      </section>
                    ))}
                  </div>
                )}
              </div>
            )}
            {input("title", "Überschrift")}
            {input("body", "Beitrag", { rows: 16, hint: "Text aus Word oder ChatGPT einfach einfügen, Überschriften und Listen bleiben erhalten. ## macht eine Zwischenüberschrift, - einen Listenpunkt, **fett** Fettdruck." })}
          </div>
          <div className="card">
            <h2>2. Kurztexte</h2>
            <p>
              <button type="button" className="secondary" onClick={() => write("meta")} disabled={!providers.length || f.body.trim().length < 20}>
                Aus dem Beitrag ausfüllen lassen
              </button>
            </p>
            <label className="blog-field">
              <span>Thema</span>
              <select value={f.category} onChange={(e) => set({ category: e.target.value })}>
                <option value="">ohne</option>
                {BLOG_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            {input("teaser", "Kurztext für die Übersicht", { rows: 3 })}
            {input("seo_title", "Titel für Google", { count: true, hint: "Leer = Überschrift" })}
            {input("seo_description", "Beschreibung für Google", { rows: 2, count: true, hint: "Leer = Kurztext" })}
            {input("social_text", "Text für Social Media", { rows: 4 })}
            {f.social_text && (
              <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(f.social_text).then(() => setMsg({ kind: "ok", text: "Text für Social Media kopiert." }))}>
                Text kopieren
              </button>
            )}
          </div>
        </div>
        <div>
          <div className="card">
            <h2>3. Bild</h2>
            {input("image_prompt", "Bildidee", { rows: 3, hint: "Was soll zu sehen sein? Für eigene Projekte und Mitarbeiter bitte echte Fotos verwenden." })}
            <div className="row wrap">
              <button type="button" onClick={suggest} disabled={!env.ai || f.image_prompt.trim().length < 10}>
                3 Bilder vorschlagen
              </button>
              <button type="button" className="secondary" onClick={() => fileInput.current?.click()}>
                Eigenes Foto
              </button>
              <button type="button" className="secondary" onClick={() => setLibrary(true)}>
                Mediathek
              </button>
              <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) useImage(file, false);
              }} />
            </div>
            {env.ai && <p className="hint">Drei Vorschläge kosten bei Google etwa 10 US-Cent.</p>}
            {images.length > 0 && (
              <div className="blog-picks">
                {images.map((x, i) => (
                  <button type="button" key={x.url} onClick={() => useImage(x.file, true)} title="Dieses Bild verwenden">
                    <img src={x.url} alt={`Vorschlag ${i + 1}`} />
                    Verwenden
                  </button>
                ))}
              </div>
            )}
            {f.image_url && (
              <>
                {input("image_alt", "Bildbeschreibung", { hint: "Für Blinde und Suchmaschinen: Was ist auf dem Bild zu sehen?" })}
                <label className="check">
                  <input type="checkbox" checked={f.image_ai} onChange={(e) => set({ image_ai: e.target.checked })} /> Mit KI erzeugt (wird unter dem Bild angegeben)
                </label>
                <button type="button" className="secondary" onClick={() => set({ image_url: "", image_ai: false, image_alt: "" })}>
                  Bild entfernen
                </button>
              </>
            )}
          </div>
          <div className="card blog-preview">
            <h2>Vorschau</h2>
            {f.image_url && <img src={f.image_url} alt={f.image_alt} />}
            {f.image_url && f.image_ai && <p className="hint">Bild mit KI erzeugt</p>}
            <h3>{f.title || "Überschrift"}</h3>
            {f.teaser && <p><strong>{f.teaser}</strong></p>}
            <div dangerouslySetInnerHTML={{ __html: html }} />
          </div>
        </div>
      </fieldset>
      <div className="blog-bar">
        {edit && !post.live && (
          <button type="button" className="secondary danger" onClick={remove} disabled={!!busy}>
            Löschen
          </button>
        )}
        {publishRight && post.live && (
          <button type="button" className="secondary" onClick={unpublish} disabled={!!busy}>
            Von der Website nehmen
          </button>
        )}
        <span className="spacer muted small">{missing.length ? `Es fehlt noch: ${missing.join(", ")}` : dirty ? "Ungespeicherte Änderungen" : ""}</span>
        {edit && (
          <button type="button" className="secondary" onClick={() => void run("Speichere …", async () => { await save(f, post.updated_at); setMsg({ kind: "ok", text: "Gespeichert." }); })} disabled={!dirty || !!busy}>
            Speichern
          </button>
        )}
        {publishRight && (
          <button type="button" onClick={publish} disabled={!!busy || missing.length > 0 || (post.live && !post.changed && !dirty)}>
            {post.live ? "Änderungen veröffentlichen" : "Veröffentlichen"}
          </button>
        )}
      </div>
      {library && (
        <MediaLibrary
          onClose={() => setLibrary(false)}
          onPick={(url) => {
            setLibrary(false);
            set({ image_url: url, image_ai: false, image_alt: "" });
          }}
        />
      )}
    </>
  );
}
