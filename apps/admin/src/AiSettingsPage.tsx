import { AI_ADDRESS, AI_LENGTH, AI_MODELS, AI_RULES_MAX, AI_SAMPLE_MAX, AI_TEXTS_PER_DAY, AI_TONE, isExpensive, normalizeAiSettings, type AiSettings, type AiStyle } from "@pv/shared";
import { useEffect, useState } from "react";
import { PROVIDER, type Provider } from "./ai";
import { request } from "./api";

const URL_ = "/api/admin/ai-settings";
const cents = (n: number) => `etwa ${n.toLocaleString("de-DE")} US-Cent je Text`;

function Choice<K extends string>({ label, options, value, onChange }: { label: string; options: Record<K, string>; value: K; onChange: (v: K) => void }) {
  return (
    <div className="sfield" role="group" aria-label={label}>
      <div className="sfield-label">{label}</div>
      <div className="seg">
        {(Object.entries(options) as [K, string][]).map(([k, name]) => (
          <button key={k} type="button" className={value === k ? "on" : ""} aria-pressed={value === k} onClick={() => onChange(k)}>
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Einstellungen → KI-Texte: Modelle und Schreibstil, gemeinsam für Blog und Newsletter. */
export function AiSettingsPage() {
  const [saved, setSaved] = useState<AiSettings | null>(null);
  const [form, setForm] = useState<AiSettings | null>(null);
  const [keys, setKeys] = useState<Record<Provider, boolean>>({ gemini: false, chatgpt: false });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  useEffect(() => {
    request<{ settings: AiSettings; keys: Record<Provider, boolean> }>(URL_)
      .then((r) => {
        setSaved(r.settings);
        setForm(r.settings);
        setKeys(r.keys);
      })
      .catch(() => setMsg({ kind: "error", text: "Die Einstellungen konnten nicht geladen werden." }));
  }, []);
  const dirty = !!form && JSON.stringify(form) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (!form) return <p>{msg?.text ?? "Lade …"}</p>;

  const change = (f: AiSettings) => (setForm(f), setMsg(null));
  const style = (patch: Partial<AiStyle>) => change({ ...form, style: { ...form.style, ...patch } });
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ settings: AiSettings }>(URL_, { method: "PUT", body: JSON.stringify(form) });
      setSaved(r.settings);
      setForm(r.settings);
      setMsg({ kind: "ok", text: "Gespeichert. Gilt ab dem nächsten Text in Blog und Newsletter." });
    } catch {
      setMsg({ kind: "error", text: "Speichern fehlgeschlagen. Bitte noch einmal versuchen." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>KI-Texte</h1>
      <p className="muted">Gilt für alle Texte, die Gemini und ChatGPT im Blog und im Newsletter schreiben. Vorhandene Texte ändern sich nicht.</p>

      <section className="card">
        <h2>Modelle</h2>
        {(Object.keys(AI_MODELS) as Provider[]).map((p) => {
          const m = AI_MODELS[p].find((x) => x.id === form.models[p])!;
          const base = AI_MODELS[p][0]!;
          const expensive = isExpensive(m);
          return (
            <label key={p} className="blog-field">
              <span>{PROVIDER[p]}</span>
              <select className={expensive ? "ai-expensive" : ""} value={m.id} onChange={(e) => change({ ...form, models: { ...form.models, [p]: e.target.value } })}>
                {AI_MODELS[p].map((x) => (
                  <option key={x.id} value={x.id}>
                    {`${isExpensive(x) ? "⚠ " : ""}${x.label}, ca. ${x.cents.toLocaleString("de-DE")} US-Cent${isExpensive(x) ? ", teuer" : ""} (${x.hint})`}
                  </option>
                ))}
              </select>
              {expensive && (
                <span className="msg error" role="alert">
                  <strong>⚠ Teures Modell:</strong> {cents(m.cents)}, rund {(m.cents / base.cents).toLocaleString("de-DE", { maximumFractionDigits: 1 })}-mal so viel wie {base.label}. Wird das Tageslimit von {AI_TEXTS_PER_DAY} Texten
                  ausgeschöpft, sind das bis zu {((m.cents * AI_TEXTS_PER_DAY) / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} US-Dollar am Tag. Für normale Texte reicht {base.label}.
                </span>
              )}
              <span className="hint">
                {cents(m.cents)}, geschätzt.{!keys[p] && " Der Schlüssel dafür ist noch nicht hinterlegt."}
              </span>
            </label>
          );
        })}
      </section>

      <section className="card">
        <h2>Schreibstil</h2>
        <Choice label="Anrede" options={AI_ADDRESS} value={form.style.address} onChange={(address) => style({ address })} />
        <Choice label="Ton" options={AI_TONE} value={form.style.tone} onChange={(tone) => style({ tone })} />
        <Choice label="Länge" options={AI_LENGTH} value={form.style.length} onChange={(length) => style({ length })} />
        <label className="blog-field">
          <span>Eigene Vorgaben</span>
          <textarea
            rows={5}
            value={form.style.rules}
            maxLength={AI_RULES_MAX}
            onChange={(e) => style({ rules: e.target.value })}
            placeholder={"z. B.\nImmer „Stromspeicher“ statt „Batterie“\nUnsere Module sind von AIKO\nKeine Fragen als Überschrift"}
          />
          <span className="hint">Wörter, die Sie mögen oder nicht mögen, und feste Angaben zum Betrieb. Eine Vorgabe je Zeile.</span>
        </label>
        <label className="blog-field">
          <span>So klingen wir</span>
          <textarea rows={7} value={form.style.sample} maxLength={AI_SAMPLE_MAX} onChange={(e) => style({ sample: e.target.value })} placeholder="Fügen Sie einen eigenen Text ein, der Ihnen gut gefällt." />
          <span className="hint">Die KI übernimmt den Klang, nicht den Inhalt. Vorgaben und Beispiel gehen bei jedem Text an Google und OpenAI: bitte keine Namen oder Adressen von Kunden.</span>
        </label>
      </section>

      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <div className="row wrap">
        <button type="button" onClick={() => void save()} disabled={busy || !dirty}>
          {busy ? "Speichere …" : "Speichern"}
        </button>
        <button type="button" className="secondary" onClick={() => change(normalizeAiSettings(null))} disabled={busy}>
          Vorgaben wiederherstellen
        </button>
      </div>
    </>
  );
}
