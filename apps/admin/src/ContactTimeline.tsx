/**
 * Gemeinsamer Verlauf im Kontaktfenster (Idee 3 der HubSpot-Ideenliste): eine Zeitleiste aus Anfragen,
 * E-Mails, Klicks/Interessen, Website-Besuchen, Photovate-Projekten, Einwilligung und Umfrage.
 * Oben „In den letzten 90 Tagen“ als Kurzfassung für den Vertrieb vor dem Anruf.
 */
import { useEffect, useMemo, useState } from "react";
import { crmApi, type TimelineGroup, type TimelineItem } from "./api";
import { LeadModal } from "./LeadModal";

const FILTERS: { id: "all" | TimelineGroup | "sales"; label: string; groups?: TimelineGroup[] }[] = [
  { id: "all", label: "Alles" },
  { id: "sales", label: "Anfragen & Projekte", groups: ["lead", "crm"] },
  { id: "email", label: "E-Mails", groups: ["email"] },
  { id: "chat", label: "WhatsApp", groups: ["chat"] },
  { id: "web", label: "Website", groups: ["web"] },
  { id: "consent", label: "Einwilligung", groups: ["consent"] },
  { id: "other", label: "Sonstiges", groups: ["other"] },
];

const ICON: Record<string, string> = {
  lead: "📝",
  "email.sent": "✉️",
  "email.problem": "⚠️",
  "email.open": "👁",
  "email.click": "🖱",
  "whatsapp.in": "💬",
  "whatsapp.out": "💬",
  "contact.interest": "💡",
  "email.unsubscribed": "🚫",
  "web.visit": "🌐",
  "crm.deal.created": "📁",
  "crm.deal.status": "🔄",
  "crm.write": "📤",
  "consent.confirmed": "✅",
  "consent.requested": "⏳",
  "consent.revoked": "🚫",
  "contact.preferences": "⚙️",
  "contact.score_hot": "🔥",
  "contact.fields": "✏️",
  "contact.created": "➕",
  survey: "⭐",
  automation: "⚡",
};

const DAY = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" });
const TIME = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

const PAGE = 50;
const INITIAL_VISIBLE = 12;

export function ContactTimeline({ contactId, onOpenContact }: { contactId: string; onOpenContact?: (id: string) => void }) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [showOpens, setShowOpens] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [lead, setLead] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setItems([]);
    setExpanded(false);
    crmApi
      .timeline(contactId, null, PAGE)
      .then((p) => {
        if (!alive) return;
        setItems(p.items);
        setNext(p.nextBefore);
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [contactId]);

  const more = () => {
    if (!next) return;
    setLoading(true);
    crmApi
      .timeline(contactId, next, PAGE)
      .then((p) => {
        setItems((old) => [...old, ...p.items]);
        setNext(p.nextBefore);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };

  const summary = useMemo(() => recentSummary(items), [items]);

  const f = FILTERS.find((x) => x.id === filter)!;
  const filtered = items.filter((i) => (!f.groups || f.groups.includes(i.group)) && (showOpens || i.kind !== "email.open"));
  const visible = expanded ? filtered : filtered.slice(0, INITIAL_VISIBLE);
  const hiddenOpens = showOpens ? 0 : items.filter((i) => i.kind === "email.open" && (!f.groups || f.groups.includes("email"))).length;

  const days: { key: string; label: string; items: TimelineItem[] }[] = [];
  for (const it of visible) {
    const k = dayKey(it.at);
    const last = days[days.length - 1];
    if (last && last.key === k) last.items.push(it);
    else days.push({ key: k, label: DAY.format(new Date(it.at)), items: [it] });
  }

  return (
    <>
      <h3 className="contact-section">Verlauf</h3>
      {summary.length > 0 && (
        <p className="ctl-summary">
          <span className="small muted">Letzte 90 Tage: </span>
          {summary.map((s, i) => (
            <span key={i} className={`ctl-chip${s.strong ? " strong" : ""}`}>
              {s.text}
            </span>
          ))}
        </p>
      )}
      <div className="ctl-filters" role="toolbar" aria-label="Verlauf filtern">
        {FILTERS.map((x) => (
          <button key={x.id} type="button" className={`ctl-filter${filter === x.id ? " active" : ""}`} aria-pressed={filter === x.id} onClick={() => setFilter(x.id)}>
            {x.label}
          </button>
        ))}
        <label className="small ctl-opens">
          <input type="checkbox" checked={showOpens} onChange={(e) => setShowOpens(e.target.checked)} /> Öffnungen zeigen
          {hiddenOpens > 0 && <span className="muted"> ({hiddenOpens})</span>}
        </label>
      </div>
      {error && <p className="msg error">{error}</p>}
      {!loading && filtered.length === 0 && !error && <p className="small muted">Noch keine Einträge{filter !== "all" ? " in diesem Bereich" : ""}.</p>}
      <div className="ctl">
        {days.map((d) => (
          <div key={d.key} className="ctl-day">
            <div className="ctl-date">{d.label}</div>
            <ul>
              {d.items.map((it, i) => (
                <li key={`${it.at}-${it.kind}-${i}`} className={`ctl-item g-${it.group}${it.highlight ? " hl" : ""}`}>
                  <span className="ctl-time">{TIME.format(new Date(it.at))}</span>
                  <span className="ctl-icon" aria-hidden="true">
                    {ICON[it.kind] ?? "•"}
                  </span>
                  <span className="ctl-body">
                    <span className="ctl-title">
                      {it.ref ? (
                        it.ref.type === "lead" ? (
                          <button type="button" className="linklike" onClick={() => setLead(it.ref!.id)}>
                            {it.title}
                          </button>
                        ) : (
                          <a href={it.ref.type === "campaign" ? `#/newsletter/${it.ref.id}` : `#/automationen/${it.ref.id}`}>{it.title}</a>
                        )
                      ) : (
                        it.title
                      )}
                    </span>
                    {it.detail && <span className="ctl-detail">{it.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="row" style={{ gap: 8, marginTop: 6 }}>
        {!expanded && filtered.length > INITIAL_VISIBLE && (
          <button type="button" className="secondary" onClick={() => setExpanded(true)}>
            Alle {filtered.length} Einträge zeigen
          </button>
        )}
        {(expanded || filtered.length <= INITIAL_VISIBLE) && next && (
          <button type="button" className="secondary" disabled={loading} onClick={more}>
            {loading ? "Lade …" : "Ältere Einträge laden"}
          </button>
        )}
        {loading && items.length === 0 && <span className="small muted">Lade Verlauf …</span>}
      </div>
      {lead && (
        <LeadModal
          id={lead}
          onClose={() => setLead(null)}
          onChanged={() => undefined}
          onOpenContact={(id) => {
            setLead(null);
            if (id !== contactId) onOpenContact?.(id);
          }}
        />
      )}
    </>
  );
}

/** Kurzfassung der letzten 90 Tage aus den geladenen Einträgen (jüngste Seite reicht dafür meist aus). */
function recentSummary(items: TimelineItem[]): { text: string; strong?: boolean }[] {
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const recent = items.filter((i) => i.at >= since);
  if (!recent.length) return [];
  const count = (k: string) => recent.filter((i) => i.kind === k).length;
  const out: { text: string; strong?: boolean }[] = [];
  const leads = count("lead");
  if (leads) out.push({ text: `${leads} ${leads === 1 ? "Anfrage" : "Anfragen"}`, strong: true });
  const interests = [...new Set(recent.filter((i) => i.kind === "contact.interest").map((i) => i.title.replace(/^Interesse gezeigt: /, "")))];
  if (interests.length) out.push({ text: `Interesse: ${interests.join(", ")}`, strong: true });
  const clicks = count("email.click");
  if (clicks) out.push({ text: `${clicks} ${clicks === 1 ? "Klick" : "Klicks"} in E-Mails` });
  const visits = count("web.visit");
  if (visits) out.push({ text: `${visits} Website-${visits === 1 ? "Besuch" : "Besuche"}` });
  const deals = count("crm.deal.created");
  if (deals) out.push({ text: `${deals} ${deals === 1 ? "neues Projekt" : "neue Projekte"}`, strong: true });
  if (count("contact.score_hot")) out.push({ text: "Lead-Score heiß 🔥", strong: true });
  const mails = count("email.sent");
  if (mails) out.push({ text: `${mails} ${mails === 1 ? "E-Mail" : "E-Mails"} erhalten` });
  return out;
}
