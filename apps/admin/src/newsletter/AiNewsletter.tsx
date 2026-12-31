import { useState } from "react";
import { renderBlogHtml } from "@pv/shared";
import { AI_ERRORS, AI_ERRORS_CHATGPT, PROVIDER, type Provider } from "../ai";
import { ApiError, request } from "../api";
import { htmlToMarkdown } from "../pasteMarkdown";
import { defaultDesign, newBlockId, normalizeLink, previewPersonalize, safeImageUrl, safeUrl, sanitizeHtml, type Block, type Design } from "./design";

/** Newsletter mit KI: Entwurf aus Stichworten oder Blogbeitrag, Vorschläge für den Betreff. Es wird nichts verschickt. */
interface Post {
  id: string;
  title: string;
  url: string;
  image: { url: string; alt: string; ai: boolean } | null;
}
export interface AiSetup {
  providers: Provider[];
  posts: Post[];
}
interface Idea {
  subject: string;
  preheader: string;
}
interface MailDraft extends Idea {
  headline: string;
  intro: string;
  sections: { heading: string; text: string }[];
  closing: string;
  button: string;
  check: string[];
}
type Result<T> = { provider: Provider; value?: T; error?: string };

const URL_ = "/api/admin/newsletter-ai";
const post = <T,>(path: string, body: unknown) => request<T>(`${URL_}${path}`, { method: "POST", body: JSON.stringify(body) });

export const loadAiSetup = (): Promise<AiSetup> =>
  request<{ gemini: boolean; chatgpt: boolean; posts: Post[] }>(URL_).then((r) => ({
    providers: [...(r.gemini ? (["gemini"] as const) : []), ...(r.chatgpt ? (["chatgpt"] as const) : [])],
    posts: r.posts,
  }));

const ERR: Record<string, string> = {
  ...AI_ERRORS,
  too_short: "Bitte zuerst etwas mehr Text schreiben, damit die KI genug Stoff hat.",
  too_long: "Dieser Text ist zu lang. Bitte auf mehrere Textbausteine aufteilen.",
  post_not_found: "Dieser Beitrag ist nicht mehr veröffentlicht. Bitte laden Sie die Seite neu.",
};
function errText(p: Provider, e: unknown): string {
  if (!(e instanceof ApiError)) return "Keine Verbindung. Bitte noch einmal versuchen.";
  return (p === "chatgpt" && AI_ERRORS_CHATGPT[e.message]) || ERR[e.message] || `Das hat nicht geklappt (Fehler ${e.status}).`;
}
/** Alle eingerichteten Anbieter gleichzeitig fragen; fällt einer aus, bleibt der andere nutzbar. */
const askAll = <T,>(providers: Provider[], ask: (p: Provider) => Promise<T>): Promise<Result<T>[]> =>
  Promise.all(providers.map((provider) => ask(provider).then((value) => ({ provider, value }), (e: unknown) => ({ provider, error: errText(provider, e) }))));
const goesTo = (p: Provider[]) => p.map((x) => (x === "gemini" ? "Google" : "OpenAI")).join(" und ");

const html = (markdown: string) => sanitizeHtml(renderBlogHtml(markdown));
const GREETING = "<p>Hallo {{vorname|liebe Leserin, lieber Leser}},</p>";

export function draftBlocks(d: MailDraft, href: string, image: Post["image"]): Block[] {
  const text = (h: string): Block => ({ id: newBlockId(), type: "text", html: h, align: "left" });
  const heading = (t: string, size: "large" | "medium"): Block => ({ id: newBlockId(), type: "heading", text: t, align: "left", size, color: null });
  return [
    ...(image && safeImageUrl(image.url)
      ? [{ id: newBlockId(), type: "image", src: image.url, alt: image.alt, href, width: 100, align: "center" } as Block, ...(image.ai ? [text("<p><em>Bild mit KI erzeugt</em></p>")] : [])]
      : []),
    ...(d.headline ? [heading(d.headline, "large")] : []),
    text(GREETING + html(d.intro)),
    ...d.sections.flatMap((s) => [...(s.heading ? [heading(s.heading, "medium")] : []), text(html(s.text))]),
    ...(d.closing ? [text(html(d.closing))] : []),
    { id: newBlockId(), type: "button", label: d.button || "Mehr erfahren", href, align: "center", color: null },
  ];
}

const content = (d: Design) => JSON.stringify(d.blocks.map((b) => ({ ...b, id: "" })));

export function AiDraftDialog({ setup, design, onClose, onUse }: { setup: AiSetup; design: Design; onClose: () => void; onUse: (d: Idea & { blocks: Block[]; check: string[] }) => void }) {
  const [from, setFrom] = useState<"notes" | "post">("notes");
  const [notes, setNotes] = useState("");
  const [postId, setPostId] = useState(setup.posts[0]?.id ?? "");
  const [link, setLink] = useState("https://mueller-systems.eu/");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<(Result<MailDraft> & { post: Post | null })[]>([]);
  const chosen = from === "post" ? (setup.posts.find((p) => p.id === postId) ?? null) : null;
  const two = setup.providers.length > 1;
  const linkOk = !!safeUrl(normalizeLink(link));

  async function write() {
    setBusy(true);
    setResults([]);
    const r = await askAll(setup.providers, (provider) => post<MailDraft>("/draft", { provider, ...(chosen ? { postId: chosen.id } : { notes }) }));
    setResults(r.map((x) => ({ ...x, post: chosen })));
    setBusy(false);
  }
  function use(d: MailDraft, p: Post | null) {
    if (content(design) !== content(defaultDesign()) && !window.confirm("Der bisherige Inhalt und Betreff werden durch diesen Entwurf ersetzt. Fortfahren?")) return;
    onUse({ subject: d.subject, preheader: d.preheader, check: d.check, blocks: draftBlocks(d, p ? p.url : normalizeLink(link), p?.image ?? null) });
  }

  return (
    <div className="modal">
      <div className="modal-box" role="dialog" aria-label="Newsletter mit KI schreiben">
        <div className="row">
          <h3 style={{ flex: 1, margin: 0 }}>Newsletter mit KI schreiben</h3>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Schließen" title="Schließen">
            ✕
          </button>
        </div>
        <div className="blog-mode" style={{ marginTop: 14 }}>
          <button type="button" className={`chip ${from === "notes" ? "on" : ""}`} aria-pressed={from === "notes"} onClick={() => setFrom("notes")} disabled={busy}>
            Aus Stichworten
          </button>{" "}
          <button type="button" className={`chip ${from === "post" ? "on" : ""}`} aria-pressed={from === "post"} onClick={() => setFrom("post")} disabled={busy || !setup.posts.length}>
            Aus Blogbeitrag
          </button>
        </div>
        {from === "notes" ? (
          <>
            <label className="blog-field">
              <span>Worum geht es, für wen und was sollen die Leser tun?</span>
              <textarea rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={5000} placeholder="z. B. Speicher nachrüsten, für Bestandskunden mit älterer Anlage, sollen eine Beratung anfragen" />
              <span className="hint">Der Text geht an {goesTo(setup.providers)}: bitte keine Namen oder Adressen von Kunden.</span>
            </label>
            <label className="blog-field">
              <span>Wohin führt der Knopf?</span>
              <input value={link} onChange={(e) => setLink(e.target.value)} inputMode="url" />
              {!linkOk && <span className="hint">Bitte eine vollständige Internetadresse eintragen.</span>}
            </label>
          </>
        ) : (
          <label className="blog-field">
            <span>Blogbeitrag</span>
            <select value={postId} onChange={(e) => setPostId(e.target.value)}>
              {setup.posts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <span className="hint">Bild und Link zum Beitrag kommen automatisch mit.</span>
          </label>
        )}
        <button type="button" onClick={() => void write()} disabled={busy || (from === "notes" ? notes.trim().length < 20 || !linkOk : !chosen)}>
          {busy ? "Schreibt … bis zu einer Minute" : two ? "2 Varianten schreiben lassen" : "Newsletter schreiben lassen"}
        </button>
        <p className="hint"><a href="#/einstellungen/ki" target="_blank" rel="noopener">Modell und Schreibstil</a></p>
        {results.length > 0 && (
          <div className="blog-drafts">
            {results.map(({ provider, value, error, post: p }) => (
              <section key={provider} aria-label={`Entwurf von ${PROVIDER[provider]}`}>
                <h3>{PROVIDER[provider]}</h3>
                {value ? (
                  <>
                    <div className="blog-draft-text" tabIndex={0}>
                      <p>
                        <strong>Betreff:</strong> {value.subject}
                        <br />
                        <span className="muted">{value.preheader}</span>
                      </p>
                      <h2>{value.headline}</h2>
                      <div dangerouslySetInnerHTML={{ __html: html(value.intro) }} />
                      {value.sections.map((s, i) => (
                        <div key={i}>
                          <h3>{s.heading}</h3>
                          <div dangerouslySetInnerHTML={{ __html: html(s.text) }} />
                        </div>
                      ))}
                      <div dangerouslySetInnerHTML={{ __html: html(value.closing) }} />
                      <p>
                        <strong>Knopf:</strong> {value.button}
                      </p>
                    </div>
                    <button type="button" onClick={() => use(value, p)}>
                      Diesen übernehmen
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
    </div>
  );
}

export function SubjectIdeas({ setup, subject, text, isUsed, isUsedB, onUse, onUseB }: { setup: AiSetup; subject: string; text: () => string; isUsed: (x: Idea) => boolean; isUsedB?: (x: Idea) => boolean; onUse: (x: Idea) => void; onUseB?: (x: Idea) => void }) {
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result<Idea[]>[]>([]);
  async function load() {
    setBusy(true);
    setResults([]);
    const body = { text: text(), subject };
    setResults(await askAll(setup.providers, (provider) => post<{ ideas: Idea[] }>("/subjects", { provider, ...body }).then((r) => r.ideas)));
    setBusy(false);
  }
  return (
    <div className="nl-ideas">
      <button type="button" className="secondary" onClick={() => void load()} disabled={busy}>
        {busy ? "Überlegt …" : "✨ Betreffzeilen vorschlagen"}
      </button>
      <p className="hint">Der Newsletter-Text geht dafür an {goesTo(setup.providers)}, ohne Empfänger und Kundenstimmen.</p>
      {results.map((r) => (
        <div key={r.provider}>
          {setup.providers.length > 1 && <div className="sfield-label">{PROVIDER[r.provider]}</div>}
          {r.error && <p className="msg error">{r.error}</p>}
          {r.value?.map((x) => (
            <div key={x.subject} className="nl-idea">
              <strong>{x.subject}</strong>
              <span className="muted small">{x.preheader}</span>
              <div className="row wrap">
                <button type="button" className="secondary small-button" aria-pressed={isUsed(x)} onClick={() => onUse(x)}>
                  {isUsed(x) ? "✓ Als Betreff übernommen" : "Als Betreff"}
                </button>
                {onUseB && (
                  <button type="button" className="secondary small-button" aria-pressed={!!isUsedB?.(x)} onClick={() => onUseB(x)}>
                    {isUsedB?.(x) ? "✓ Als Betreff B übernommen" : "Als Betreff B testen"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const LINK = "https://link.invalid/";

/** Links und Platzhalter durch Nummern ersetzen: Die KI sieht weder Adressen noch Platzhalter und kann sie nicht verändern. */
export function maskText(source: string) {
  const links: string[] = [];
  const tokens: string[] = [];
  const masked = source.replace(/href="([^"]*)"/g, (_, h: string) => `href="${LINK}${links.push(h)}"`).replace(/\{\{[^}]*\}\}/g, (t) => `⟦${tokens.push(t)}⟧`);
  const text = htmlToMarkdown(masked).replace(/\]\(https:\/\/link\.invalid\/(\d+)\)/g, "](link-$1)");
  const restore = (answer: string) => {
    const seen = new Set<string>();
    const prepared = answer.replace(/\[([^\]\n]*)\]\(([^)\n]*)\)/g, (_, label: string, to: string) => {
      const n = /^link-(\d+)$/.exec(to.trim())?.[1];
      return n && links[Number(n) - 1] !== undefined ? `[${label}](${LINK}${n})` : label;
    });
    const out = html(prepared)
      .replace(/href="https:\/\/link\.invalid\/(\d+)"/g, (_, n: string) => (seen.add(`l${n}`), `href="${links[Number(n) - 1]}"`))
      .replace(/⟦(\d+)⟧/g, (_, n: string) => (seen.add(`t${n}`), tokens[Number(n) - 1] ?? ""));
    return { html: out, complete: links.every((_, i) => seen.has(`l${i + 1}`)) && tokens.every((_, i) => seen.has(`t${i + 1}`)) };
  };
  return { text, restore };
}

const STYLES = [
  ["shorter", "Kürzer"],
  ["simpler", "Einfacher"],
  ["rephrase", "Anders formulieren"],
] as const;

/** Einen Textbaustein überarbeiten lassen. Der Vorschlag erscheint zuerst hier und ersetzt den Text erst auf Klick. */
export function RewriteBox({ setup, value, label, onUse }: { setup: AiSetup; value: string; label?: string; onUse: (html: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [found, setFound] = useState<{ source: string; results: Result<{ html: string; complete: boolean }>[] } | null>(null);
  const enough = maskText(value).text.trim().length >= 20;

  async function run(style: string) {
    setBusy(style);
    setFound(null);
    const m = maskText(value);
    const results = await askAll(setup.providers, (provider) => post<{ text: string }>("/rewrite", { provider, style, text: m.text }).then((r) => m.restore(r.text)));
    setFound({ source: value, results });
    setBusy(null);
  }
  function use(h: string) {
    // Safari lässt den Cursor beim Tippen auf einen Knopf im Text stehen, das Textfeld übernähme die Änderung dann nicht.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setFound(null);
    onUse(h);
  }

  return (
    <div className="nl-ideas">
      <div className="sfield-label">{label ?? "Mit KI überarbeiten"}</div>
      <div className="row wrap">
        {STYLES.map(([key, name]) => (
          <button key={key} type="button" className="secondary small-button" onClick={() => void run(key)} disabled={!!busy || !enough}>
            {busy === key ? "Schreibt …" : name}
          </button>
        ))}
      </div>
      <p className="hint">Dieser Text geht an {goesTo(setup.providers)}: bitte ohne Namen oder Adressen von Kunden.</p>
      {found && found.source !== value && <p className="msg warn">Der Text wurde inzwischen geändert. Bitte noch einmal überarbeiten lassen.</p>}
      {found?.source === value &&
        found.results.map((r) => (
          <div key={r.provider} className="nl-idea">
            {setup.providers.length > 1 && <strong>{PROVIDER[r.provider]}</strong>}
            {r.error && <p className="msg error">{r.error}</p>}
            {r.value && (
              <>
                <div className="nl-rewrite" dangerouslySetInnerHTML={{ __html: previewPersonalize(r.value.html) }} />
                {!r.value.complete && <p className="msg warn">Im Vorschlag fehlt ein Link oder Platzhalter. Bitte nach dem Übernehmen ergänzen.</p>}
                <div className="row wrap">
                  <button type="button" className="small-button" onClick={() => use(r.value!.html)}>
                    Übernehmen
                  </button>
                  <button type="button" className="secondary small-button" onClick={() => setFound(null)}>
                    Verwerfen
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
    </div>
  );
}
