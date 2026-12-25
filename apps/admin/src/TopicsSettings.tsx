import { useEffect, useState } from "react";
import { request } from "./api";

interface Topic {
  id?: string;
  name: string;
  description: string;
}
interface Stats {
  days: number;
  topicsOff: Record<string, number>;
  frequency: Record<string, number>;
  paused: number;
  unsubscribeReasons: Record<string, number>;
  keptByPreferences: number;
}
interface TopicData {
  items: Topic[];
  defaults: Topic[];
  max: number;
  stats: Stats;
}

const ERR: Record<string, string> = {
  duplicate: "Ein Thema steht doppelt in der Liste.",
  too_many: "Zu viele Themen (höchstens 12).",
  invalid: "Ungültige Eingabe.",
};
const REASONS: Record<string, string> = {
  too_many: "Zu viele E-Mails",
  not_relevant: "Inhalte passen nicht",
  never_signed_up: "Nie angemeldet",
  other: "Anderer Grund",
  none: "Ohne Angabe",
};
const nf = new Intl.NumberFormat("de-DE");

/** Einstellungen → Newsletter-Themen: Themen, die Empfänger auf der Abmeldeseite abwählen können, und Zahlen dazu. */
export function TopicsSettings() {
  const [data, setData] = useState<TopicData | null>(null);
  const [items, setItems] = useState<Topic[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    request<TopicData>("/api/admin/newsletter-topics")
      .then((d) => {
        setData(d);
        setItems(d.items);
      })
      .catch(() => setMsg({ kind: "error", text: "Themen konnten nicht geladen werden." }));
  useEffect(() => {
    void load();
  }, []);

  const dirty = !!data && JSON.stringify(items) !== JSON.stringify(data.items);

  async function save() {
    const removed = data!.items.filter((t) => !items.some((i) => i.id === t.id) && data!.stats.topicsOff[t.id!]);
    if (removed.length && !window.confirm(`Entfernte Themen: ${removed.map((t) => t.name).join(", ")}.\n\nDie Abwahlen der Empfänger dazu werden gelöscht. Fortfahren?`)) return;
    setBusy(true);
    setMsg(null);
    try {
      await request("/api/admin/newsletter-topics", { method: "PUT", body: JSON.stringify({ items }) });
      await load();
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({ kind: "error", text: ERR[code] ?? "Speichern fehlgeschlagen." });
    } finally {
      setBusy(false);
    }
  }

  const update = (i: number, patch: Partial<Topic>) => setItems(items.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setItems(next);
  };

  if (!data) return <p>{msg?.text ?? "Lade …"}</p>;
  const s = data.stats;
  const reasonTotal = Object.values(s.unsubscribeReasons).reduce((a, b) => a + b, 0);
  return (
    <>
      <h1>Newsletter-Themen</h1>
      <p className="muted">
        Wer im Newsletter auf den Link „Newsletter-Einstellungen ändern oder abmelden“ (früher „Vom Newsletter abmelden“) klickt, sieht zuerst seine Einstellungen: Themen abwählen, seltener Post bekommen (höchstens
        monatlich oder quartalsweise) oder 3 Monate pausieren. Ganz abmelden geht weiterhin mit einem Klick. Im Editor ordnen Sie jedem Newsletter ein
        Thema zu (rechts unter „Empfänger“); wer das Thema abgewählt hat, bekommt ihn nicht. Automations-Mails sind davon nicht betroffen.
      </p>

      <section className="card">
        <h2>Wirkung (letzte {s.days} Tage)</h2>
        <div className="stats">
          <div className="stat">
            <div className="stat-value">{nf.format(s.keptByPreferences)}</div>
            <div className="stat-label">haben Einstellungen gespeichert und sind noch dabei</div>
          </div>
          <div className="stat">
            <div className="stat-value">{nf.format(s.frequency.monthly ?? 0)}</div>
            <div className="stat-label">höchstens monatlich</div>
          </div>
          <div className="stat">
            <div className="stat-value">{nf.format(s.frequency.quarterly ?? 0)}</div>
            <div className="stat-label">höchstens quartalsweise</div>
          </div>
          <div className="stat">
            <div className="stat-value">{nf.format(s.paused)}</div>
            <div className="stat-label">pausieren gerade</div>
          </div>
          <div className="stat">
            <div className="stat-value">{nf.format(reasonTotal)}</div>
            <div className="stat-label">Abmeldungen</div>
          </div>
        </div>
        {reasonTotal > 0 && (
          <>
            <h3>Gründe der Abmeldung</h3>
            <ul className="plain">
              {Object.entries(s.unsubscribeReasons)
                .sort((a, b) => b[1] - a[1])
                .map(([k, n]) => (
                  <li key={k}>
                    {REASONS[k] ?? k}: <strong>{nf.format(n)}</strong>
                  </li>
                ))}
            </ul>
            <p className="hint">„Ohne Angabe“ enthält auch Abmeldungen direkt aus dem Mailprogramm (Abmelde-Knopf von Gmail, Apple Mail usw.).</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Themen</h2>
        <ul className="interest-list">
          {items.map((t, i) => (
            <li key={t.id ?? `neu-${i}`} style={{ flexWrap: "wrap" }}>
              <input value={t.name} onChange={(e) => update(i, { name: e.target.value })} maxLength={60} aria-label="Name des Themas" style={{ flex: "1 1 200px" }} />
              <input
                value={t.description}
                onChange={(e) => update(i, { description: e.target.value })}
                maxLength={120}
                placeholder="Kurze Erklärung für Empfänger"
                aria-label="Erklärung"
                style={{ flex: "2 1 260px" }}
              />
              <span className="small muted" style={{ flex: "0 0 150px" }}>{t.id && s.topicsOff[t.id] ? `${nf.format(s.topicsOff[t.id]!)} abgewählt` : "von niemandem abgewählt"}</span>
              <button type="button" className="secondary small-button" onClick={() => move(i, -1)} disabled={i === 0} title="nach oben">
                ↑
              </button>
              <button type="button" className="secondary small-button" onClick={() => move(i, 1)} disabled={i === items.length - 1} title="nach unten">
                ↓
              </button>
              <button type="button" className="secondary small-button danger" onClick={() => setItems(items.filter((_, j) => j !== i))}>
                Entfernen
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="muted">Keine Themen – Empfänger können dann nur Häufigkeit und Pause wählen.</li>}
        </ul>
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <button type="button" className="secondary" onClick={() => setItems([...items, { name: "", description: "" }])} disabled={items.length >= data.max}>
            Thema hinzufügen
          </button>
          <button type="button" onClick={() => void save()} disabled={!dirty || busy}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
          {dirty && (
            <button type="button" className="secondary" onClick={() => setItems(data.items)}>
              Verwerfen
            </button>
          )}
          {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
        </div>
        <p className="hint">
          Umbenennen behält die Abwahlen der Empfänger. Wird ein Thema entfernt, verfallen die Abwahlen dazu, und Entwürfe mit diesem Thema gehen wieder
          an alle.
        </p>
      </section>
    </>
  );
}

const FREQ: Record<string, string> = { all: "jeden Newsletter", monthly: "höchstens monatlich", quarterly: "höchstens quartalsweise" };

/** Kontaktfenster: Newsletter-Einstellungen des Kontakts (nur anzeigen, wenn etwas abweicht; Team kann zurücksetzen). */
export function PreferencesBox({ contactId }: { contactId: string }) {
  const [d, setD] = useState<{ preferences: { topicsOff: string[]; frequency: string; pausedUntil: string | null; updatedAt: string | null }; topics: Topic[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    request<typeof d>(`/api/admin/newsletter-topics/contacts/${encodeURIComponent(contactId)}`)
      .then(setD)
      .catch(() => setD(null));
  useEffect(() => {
    void load();
  }, [contactId]);
  if (!d) return null;
  const p = d.preferences;
  if (!p.topicsOff.length && p.frequency === "all" && !p.pausedUntil) return null;
  const name = (id: string) => d.topics.find((t) => t.id === id)?.name ?? id;
  async function reset() {
    if (!window.confirm("Newsletter-Einstellungen dieses Kontakts zurücksetzen (alle Themen, jeder Newsletter, keine Pause)?\n\nNur auf ausdrücklichen Wunsch des Kontakts.")) return;
    setBusy(true);
    try {
      await request(`/api/admin/newsletter-topics/contacts/${encodeURIComponent(contactId)}`, { method: "PUT", body: JSON.stringify({ topicsOff: [], frequency: "all", pause: false }) });
      await load();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3 className="contact-section">Newsletter-Einstellungen</h3>
      <ul className="plain small">
        {p.topicsOff.length > 0 && <li>Abgewählt: {p.topicsOff.map(name).join(", ")}</li>}
        {p.frequency !== "all" && <li>Häufigkeit: {FREQ[p.frequency] ?? p.frequency}</li>}
        {p.pausedUntil && <li>Pausiert bis {new Date(p.pausedUntil).toLocaleDateString("de-DE")}</li>}
        {p.updatedAt && <li className="muted">Zuletzt geändert {new Date(p.updatedAt).toLocaleString("de-DE")}</li>}
      </ul>
      <button type="button" className="secondary small-button" onClick={() => void reset()} disabled={busy}>
        Zurücksetzen
      </button>
    </>
  );
}
