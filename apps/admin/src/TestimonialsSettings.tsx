import { useEffect, useState } from "react";
import { shortenName, MAX_TESTIMONIALS, type Testimonial } from "@pv/shared";
import { request } from "./api";

const ERR: Record<string, string> = {
  text_missing: "Bei einer Kundenstimme fehlt der Text.",
  name_missing: "Bei einer Kundenstimme fehlt der Name.",
  too_many: `Höchstens ${MAX_TESTIMONIALS} Kundenstimmen.`,
  invalid: "Ungültige Eingabe.",
};

const newId = () => Math.random().toString(36).slice(2, 12);
const empty = (): Testimonial => ({ id: newId(), name: "", text: "", rating: 5, date: null, source: "google", info: "", consent: false });

export const stars = (n: number | null) => (n ? "★".repeat(n) + "☆".repeat(5 - n) : "");

/** Einstellungen → Kundenstimmen: Google-Rezensionen u. a. für den Newsletter-Baustein „Kundenstimme“. */
export function TestimonialsSettings() {
  const [saved, setSaved] = useState<Testimonial[] | null>(null);
  const [items, setItems] = useState<Testimonial[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    request<{ items: Testimonial[] }>("/api/admin/testimonials")
      .then((d) => {
        setSaved(d.items);
        setItems(d.items);
      })
      .catch(() => setMsg({ kind: "error", text: "Liste konnte nicht geladen werden." }));
  }, []);

  const dirty = !!saved && JSON.stringify(items) !== JSON.stringify(saved);
  const set = (id: string, patch: Partial<Testimonial>) => setItems((l) => l.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const move = (i: number, d: number) =>
    setItems((l) => {
      const j = i + d;
      if (j < 0 || j >= l.length) return l;
      const n = [...l];
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ items: Testimonial[] }>("/api/admin/testimonials", { method: "PUT", body: JSON.stringify({ items }) });
      setSaved(r.items);
      setItems(r.items);
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({ kind: "error", text: ERR[code] ?? "Speichern fehlgeschlagen." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Kundenstimmen</h1>
      <p className="muted">
        Ihre besten Google-Rezensionen und andere Kundenstimmen. Im Newsletter-Editor wählen Sie sie im Baustein „Kundenstimme“ aus. Der Text wird dabei in den
        Newsletter kopiert; spätere Änderungen hier verändern bereits gestaltete Newsletter nicht.
      </p>
      <div className="msg info">
        <strong>So übernehmen Sie eine Google-Rezension:</strong> Ihr Unternehmensprofil in Google Maps öffnen → Rezensionen → Text markieren und kopieren → hier
        einfügen, Sterne und Datum ergänzen.
        <br />
        <strong>Datenschutz:</strong> Name und Text sind Personendaten, ein Newsletter ist Werbung. Den Namen deshalb verkürzen („Michael S.“) und am besten die
        Person kurz um ihr Einverständnis bitten. Das Häkchen „Einverständnis liegt vor“ dient nur Ihrer Übersicht.
      </div>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      <div className="row" style={{ margin: "12px 0" }}>
        <button type="button" onClick={() => setItems((l) => [empty(), ...l])} disabled={items.length >= MAX_TESTIMONIALS}>
          + Kundenstimme hinzufügen
        </button>
        <span className="spacer" />
        {dirty && <span className="badge warn">● ungespeichert</span>}
        <button type="button" onClick={() => void save()} disabled={!dirty || busy}>
          {busy ? "Speichere …" : "Speichern"}
        </button>
      </div>
      {saved && items.length === 0 && <p className="muted">Noch keine Kundenstimmen.</p>}
      <div className="tm-list">
        {items.map((t, i) => (
          <div key={t.id} className="card tm-card">
            <div className="tm-row">
              <label>
                Quelle
                <select value={t.source} onChange={(e) => set(t.id, { source: e.target.value === "google" ? "google" : "other" })}>
                  <option value="google">Google-Bewertung</option>
                  <option value="other">andere Kundenstimme</option>
                </select>
              </label>
              <label>
                Sterne
                <select value={t.rating ?? ""} onChange={(e) => set(t.id, { rating: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">keine</option>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {stars(n)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Datum
                <input type="date" value={t.date ?? ""} onChange={(e) => set(t.id, { date: e.target.value || null })} />
              </label>
              <span className="spacer" />
              <button type="button" className="secondary small-button" title="nach oben" disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" className="secondary small-button" title="nach unten" disabled={i === items.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button
                type="button"
                className="secondary small-button danger"
                onClick={() => window.confirm("Diese Kundenstimme löschen? Newsletter, in denen sie schon steht, bleiben unverändert.") && setItems((l) => l.filter((x) => x.id !== t.id))}
              >
                Löschen
              </button>
            </div>
            <div className="tm-row">
              <label style={{ flex: 1 }}>
                Name (wie im Newsletter)
                <div className="row">
                  <input value={t.name} maxLength={80} onChange={(e) => set(t.id, { name: e.target.value })} placeholder="z. B. Michael S." />
                  {shortenName(t.name) !== t.name.trim() && (
                    <button type="button" className="secondary small-button" title="Nachnamen abkürzen" onClick={() => set(t.id, { name: shortenName(t.name) })}>
                      → {shortenName(t.name)}
                    </button>
                  )}
                </div>
              </label>
              <label style={{ flex: 1 }}>
                Zusatz (optional)
                <input value={t.info} maxLength={100} onChange={(e) => set(t.id, { info: e.target.value })} placeholder="z. B. PV-Anlage mit Speicher" />
              </label>
            </div>
            <label>
              Text
              <textarea rows={3} value={t.text} maxLength={1500} onChange={(e) => set(t.id, { text: e.target.value })} placeholder="Text der Rezension hier einfügen" />
            </label>
            <label className="check">
              <input type="checkbox" checked={t.consent} onChange={(e) => set(t.id, { consent: e.target.checked })} /> Einverständnis der Person liegt vor
            </label>
          </div>
        ))}
      </div>
    </>
  );
}
