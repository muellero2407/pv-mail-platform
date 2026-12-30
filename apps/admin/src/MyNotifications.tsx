import { useEffect, useState } from "react";
import { MAX_QUICK_REPLIES, MAX_SIGNATURE_LENGTH, START_PAGES, WA_MESSAGE_MAIL_GAP_MIN, withWaSignature, type UserPrefs } from "@pv/shared";
import { request } from "./api";

interface PrefsResponse {
  email: string;
  prefs: UserPrefs;
  team: { email: string; name: string | null; awayUntil?: string | null }[];
  interests: string[];
  sources: { id: string; label: string }[];
  canAlerts: boolean;
  adminLinks: boolean;
}

const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
const todayIso = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

/** Persönliche Einstellungen – gelten nur für die angemeldete Person. Wird nach jeder Änderung sofort gespeichert. */
export function MyNotifications() {
  const [data, setData] = useState<PrefsResponse | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    request<PrefsResponse>("/api/admin/me/preferences")
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const change = async (patch: Partial<UserPrefs>) => {
    if (!data) return;
    const before = data.prefs;
    setData({ ...data, prefs: { ...before, ...patch } });
    setError(null);
    try {
      const r = await request<{ prefs: UserPrefs }>("/api/admin/me/preferences", { method: "PUT", body: JSON.stringify(patch) });
      setData((d) => (d ? { ...d, prefs: r.prefs } : d));
      setSaved(new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }));
      // Andere Seiten (z. B. WhatsApp-Postfach) lesen die Einstellungen neu.
      window.dispatchEvent(new CustomEvent("pv-prefs-changed", { detail: r.prefs }));
    } catch (e) {
      setData((d) => (d ? { ...d, prefs: before } : d));
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Lädt …</p>;
  const p = data.prefs;
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const away = p.awayFrom && p.awayUntil && p.awayUntil >= todayIso();

  return (
    <div className="my-prefs">
      <h1>Meine Benachrichtigungen</h1>
      <p className="muted">
        Diese Einstellungen gelten nur für Sie ({data.email}). Jede Person im Team stellt sie für sich selbst ein. Änderungen werden sofort gespeichert
        {saved ? <> – ✓ gespeichert {saved}</> : null}.
      </p>
      {error && <p className="error">{error}</p>}
      {!data.adminLinks && <p className="hint">Hinweis: Ohne ADMIN_BASE_URL enthalten die Mails keinen Link ins Cockpit.</p>}

      <section className="card">
        <h2>Mails bei Ereignissen</h2>
        <label className="check">
          <input type="checkbox" checked={p.leadMail} onChange={(e) => void change({ leadMail: e.target.checked })} />
          <span>
            <strong>Neue Anfrage</strong>
            <br />
            <span className="hint">Zusätzlich zur Team-Mail an die Sammeladresse. Mit den Filtern bekommen Sie nur die Anfragen, die Sie betreffen.</span>
          </span>
        </label>
        {p.leadMail && (
          <div className="pref-sub">
            <div className="pref-label">Nur aus diesen Quellen {p.leadSources.length === 0 && <span className="hint">(keine gewählt = alle)</span>}</div>
            <div className="chips">
              {data.sources.map((s) => (
                <button key={s.id} type="button" className={`chip${p.leadSources.includes(s.id) ? " on" : ""}`} onClick={() => void change({ leadSources: toggle(p.leadSources, s.id) })}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="pref-label">Nur mit diesen Interessen {p.leadInterests.length === 0 && <span className="hint">(keine gewählt = alle)</span>}</div>
            <div className="chips">
              {data.interests.map((s) => (
                <button key={s} type="button" className={`chip${p.leadInterests.includes(s) ? " on" : ""}`} onClick={() => void change({ leadInterests: toggle(p.leadInterests, s) })}>
                  {s}
                </button>
              ))}
            </div>
            <div className="pref-label">Entfernung</div>
            <select value={p.leadMaxKm ?? ""} onChange={(e) => void change({ leadMaxKm: e.target.value ? Number(e.target.value) : null })}>
              <option value="">egal</option>
              {[25, 50, 75, 100, 150, 200].map((k) => (
                <option key={k} value={k}>
                  bis {k} km (Luftlinie)
                </option>
              ))}
            </select>
            <span className="hint"> Anfragen ohne Postleitzahl kommen immer.</span>
          </div>
        )}
        <label className="check">
          <input type="checkbox" checked={p.hotMail} onChange={(e) => void change({ hotMail: e.target.checked })} />
          <span>
            <strong>Kontakt wird „heiß“</strong>
            <br />
            <span className="hint">Wenn das Lead-Scoring einen Kontakt durch frische Aktionen als heiß einstuft (nur bei eingeschaltetem Lead-Scoring).</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={p.npsMail} onChange={(e) => void change({ npsMail: e.target.checked })} />
          <span>
            <strong>Kritische Bewertung</strong>
            <br />
            <span className="hint">Jemand bewertet in der Zufriedenheitsumfrage mit 0 bis 6 – mit Kommentar und Telefonnummer.</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={p.newsletterMail} onChange={(e) => void change({ newsletterMail: e.target.checked })} />
          <span>
            <strong>Newsletter fertig versendet / A/B-Test entschieden</strong>
          </span>
        </label>
        {data.canAlerts && (
          <label className="check">
            <input type="checkbox" checked={p.alertMail} onChange={(e) => void change({ alertMail: e.target.checked })} />
            <span>
              <strong>Störungen</strong>
              <br />
              <span className="hint">Photovate-Abgleich oder -Übertragung, Datensicherung, Werbekonten, Conversions fehlgeschlagen – je Störung eine Mail.</span>
            </span>
          </label>
        )}
      </section>

      <section className="card">
        <h2>WhatsApp</h2>
        <label className="check">
          <input type="checkbox" checked={p.waAssignedMail} onChange={(e) => void change({ waAssignedMail: e.target.checked })} />
          <span>
            <strong>Mail, wenn mir ein Gespräch zugewiesen wird</strong>
            <br />
            <span className="hint">Kommt nicht, wenn Sie sich ein Gespräch selbst zuweisen.</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={p.waMessageMail} onChange={(e) => void change({ waMessageMail: e.target.checked })} />
          <span>
            <strong>Mail bei neuer Nachricht in meinen Gesprächen</strong>
            <br />
            <span className="hint">
              Nur für Gespräche, die Ihnen zugewiesen sind. Höchstens eine Mail je Gespräch alle {WA_MESSAGE_MAIL_GAP_MIN} Minuten. Haben Sie die Nachricht innerhalb
              einer Minute gelesen, kommt keine Mail.
            </span>
          </span>
        </label>
        <div className="pref-label">Unterschrift unter meinen Antworten</div>
        <TextOnBlur value={p.waSignature} max={MAX_SIGNATURE_LENGTH} placeholder="z. B. Sabine, Müller systems" onSave={(v) => change({ waSignature: v })} />
        <label className="check" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={p.waSignatureAuto} disabled={!p.waSignature} onChange={(e) => void change({ waSignatureAuto: e.target.checked })} />
          <span>
            Automatisch anhängen <span className="hint">(im Postfach pro Nachricht abwählbar)</span>
            {p.waSignature && (
              <>
                <br />
                <span className="hint">Beispiel: „{withWaSignature("Gerne, ich rufe Sie morgen an.", p.waSignature).replace("\n\n", " ⏎ ")}“</span>
              </>
            )}
          </span>
        </label>
        <div className="pref-label">Postfach öffnet mit</div>
        <select value={p.waStartFilter} onChange={(e) => void change({ waStartFilter: e.target.value as UserPrefs["waStartFilter"] })}>
          <option value="open">Offen (alle)</option>
          <option value="mine">Meine Gespräche</option>
        </select>
        <QuickReplies items={p.waQuickReplies} onSave={(list) => change({ waQuickReplies: list })} />
      </section>

      <section className="card">
        <h2>Tageszusammenfassung</h2>
        <p className="hint">Eine Mail mit „Heute zu tun“: neue Anfragen, ungelesene WhatsApp-Gespräche, heiße Kontakte, geplante Newsletter, offene Prüfungen. Kommt nur, wenn etwas ansteht.</p>
        <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
          <select value={p.digest} onChange={(e) => void change({ digest: e.target.value as UserPrefs["digest"] })}>
            <option value="off">Aus</option>
            <option value="weekdays">Montag bis Freitag</option>
            <option value="daily">Jeden Tag</option>
          </select>
          {p.digest !== "off" && (
            <label className="check-inline">
              um
              <select value={p.digestHour} onChange={(e) => void change({ digestHour: Number(e.target.value) })}>
                {[5, 6, 7, 8, 9, 10, 11].map((h) => (
                  <option key={h} value={h}>
                    {h}:00 Uhr
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Abwesenheit &amp; Ruhezeit</h2>
        <div className="pref-label">Urlaub / abwesend</div>
        <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
          <label className="check-inline">
            von
            <input type="date" value={p.awayFrom ?? ""} onChange={(e) => void change({ awayFrom: e.target.value || null, awayUntil: e.target.value ? (p.awayUntil && p.awayUntil >= e.target.value ? p.awayUntil : e.target.value) : null })} />
          </label>
          <label className="check-inline">
            bis einschließlich
            <input type="date" value={p.awayUntil ?? ""} min={p.awayFrom ?? undefined} onChange={(e) => void change({ awayUntil: e.target.value || null, awayFrom: p.awayFrom ?? (e.target.value || null) })} />
          </label>
          {(p.awayFrom || p.awayUntil) && (
            <button type="button" className="secondary small-button" onClick={() => void change({ awayFrom: null, awayUntil: null })}>
              Abwesenheit löschen
            </button>
          )}
        </div>
        <div className="pref-label">Vertretung</div>
        <select value={p.deputy ?? ""} onChange={(e) => void change({ deputy: e.target.value || null })}>
          <option value="">keine – Mails entfallen während der Abwesenheit</option>
          {data.team.map((m) => (
            <option key={m.email} value={m.email}>
              {m.name || m.email}
              {m.awayUntil ? ` (selbst abwesend bis ${fmtDate(m.awayUntil)})` : ""}
            </option>
          ))}
        </select>
        <p className="hint">
          {away
            ? `Abwesend ${fmtDate(p.awayFrom!)} bis ${fmtDate(p.awayUntil!)}. `
            : ""}
          Während der Abwesenheit gehen Ihre Mails (auch zu Ihren WhatsApp-Gesprächen) an die Vertretung, mit dem Hinweis „Vertretung für …“. Im WhatsApp-Postfach
          steht bei Ihrem Namen „im Urlaub“. Keine Tageszusammenfassung in der Zeit.
        </p>

        <label className="check" style={{ marginTop: 16 }}>
          <input type="checkbox" checked={p.quietEnabled} onChange={(e) => void change({ quietEnabled: e.target.checked })} />
          <span>
            <strong>Ruhezeit</strong> – keine Mails in dieser Zeit; was anfällt, kommt danach gesammelt in einer Mail
          </span>
        </label>
        {p.quietEnabled && (
          <div className="pref-sub row wrap" style={{ gap: 12, alignItems: "center" }}>
            <label className="check-inline">
              von
              <input type="time" value={p.quietStart} onChange={(e) => e.target.value && void change({ quietStart: e.target.value })} />
            </label>
            <label className="check-inline">
              bis
              <input type="time" value={p.quietEnd} onChange={(e) => e.target.value && void change({ quietEnd: e.target.value })} />
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={p.quietWeekends} onChange={(e) => void change({ quietWeekends: e.target.checked })} />
              auch Samstag und Sonntag ganztägig
            </label>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Bedienung</h2>
        <div className="pref-label">Seite nach dem Anmelden</div>
        <select value={p.startPage} onChange={(e) => void change({ startPage: e.target.value as UserPrefs["startPage"] })}>
          {START_PAGES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <p className="hint">Gilt, wenn Sie das Cockpit über die normale Adresse öffnen (ohne Link auf eine bestimmte Seite).</p>
      </section>
    </div>
  );
}

function TextOnBlur({ value, max, placeholder, onSave }: { value: string; max: number; placeholder?: string; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      type="text"
      value={v}
      maxLength={max}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && void onSave(v.trim())}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      style={{ maxWidth: 420 }}
    />
  );
}

function QuickReplies({ items, onSave }: { items: string[]; onSave: (list: string[]) => Promise<void> }) {
  const [draft, setDraft] = useState("");
  return (
    <>
      <div className="pref-label">Meine Schnellantworten ({items.length}/{MAX_QUICK_REPLIES})</div>
      <p className="hint">Im Postfach über den Knopf ⚡ neben dem Eingabefeld einfügen. Platzhalter {"{vorname}"} wird durch den Vornamen ersetzt, falls bekannt.</p>
      {items.length > 0 && (
        <ul className="quick-list">
          {items.map((q, i) => (
            <li key={i}>
              <span>{q}</span>
              <button type="button" className="linklike muted" title="Entfernen" onClick={() => void onSave(items.filter((_, j) => j !== i))}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length < MAX_QUICK_REPLIES && (
        <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
          <textarea rows={2} value={draft} placeholder="z. B. Guten Tag {vorname}, danke für Ihre Nachricht! Ich melde mich heute noch bei Ihnen." onChange={(e) => setDraft(e.target.value)} style={{ flex: 1 }} />
          <button
            type="button"
            disabled={!draft.trim()}
            onClick={() => {
              void onSave([...items, draft.trim()]);
              setDraft("");
            }}
          >
            Hinzufügen
          </button>
        </div>
      )}
    </>
  );
}
