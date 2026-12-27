import { InsightsView } from "./newsletter/Insights";
import { pct } from "./newsletter/Stats";
import { fmtBerlin } from "./newsletter/Sending";
import { useCallback, useEffect, useState } from "react";
import { newsletterApi, type CampaignListItem } from "./newsletter/api";
import { errorText, NewsletterEditor } from "./newsletter/Editor";
import { ProjectTypePicker, type ProjectTypeOption } from "./newsletter/ProjectTypePicker";

const STATUS_LABEL: Record<string, string> = {
  draft: "Entwurf",
  scheduled: "geplant",
  sending: "wird versendet",
  sent: "versendet",
  paused: "pausiert",
  cancelled: "abgebrochen",
};

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" }) : "–";

export function NewsletterPage({ id }: { id: string | null }) {
  return id ? <NewsletterEditor id={id} /> : <NewsletterList />;
}

type ListTab = "draft" | "scheduled" | "sent" | "insights";
const TAB_OF: Record<string, ListTab> = { draft: "draft", scheduled: "scheduled", sending: "sent", paused: "sent", sent: "sent", cancelled: "sent" };
const TABS: { id: ListTab; label: string }[] = [
  { id: "draft", label: "Entwürfe" },
  { id: "scheduled", label: "Geplant" },
  { id: "sent", label: "Versendet" },
  { id: "insights", label: "Auswertung" },
];
const TAB_KEY = "pv.newsletterTab";

function NewsletterList() {
  const [items, setItems] = useState<CampaignListItem[] | null>(null);
  // Reiter und Suche bleiben beim Zurückkehren aus dem Editor erhalten (nur in diesem Tab des Browsers).
  const [tab, setTab] = useState<ListTab>(() => (sessionStorage.getItem(TAB_KEY) as ListTab | null) ?? "draft");
  const [search, setSearch] = useState(() => sessionStorage.getItem(TAB_KEY + ".q") ?? "");
  const [projectTypes, setProjectTypes] = useState<ProjectTypeOption[]>([]);
  const [filter, setFilter] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);

  const load = useCallback(() => {
    newsletterApi
      .list()
      .then((r) => {
        setItems(r.items);
        setProjectTypes(r.projectTypes ?? []);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    sessionStorage.setItem(TAB_KEY, tab);
    sessionStorage.setItem(TAB_KEY + ".q", search);
  }, [tab, search]);
  // „+ Neuer Newsletter“ von der Übersicht
  useEffect(() => {
    if (window.location.hash === "#/newsletter?neu=1") {
      window.history.replaceState(null, "", "#/newsletter");
      setStarting(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur einmal beim Öffnen
  }, []);

  async function create(name: string) {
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

  async function tag(item: CampaignListItem, ids: string[]) {
    setError(null);
    try {
      const r = await newsletterApi.setProjectTypes(item.id, ids);
      setItems((list) => list?.map((x) => (x.id === item.id ? { ...x, project_types: r.project_types } : x)) ?? null);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Filter: Newsletter mit mindestens einer der gewählten Projektarten.
  const needle = search.trim().toLowerCase();
  const matches = (i: CampaignListItem) =>
    (!filter.length || (i.project_types ?? []).some((p) => filter.includes(p))) &&
    (!needle || i.name.toLowerCase().includes(needle) || (i.subject ?? "").toLowerCase().includes(needle));
  const counts = { draft: 0, scheduled: 0, sent: 0, insights: 0 } as Record<ListTab, number>;
  for (const i of items ?? []) if (matches(i)) counts[TAB_OF[i.status] ?? "sent"]++;
  const shown = items
    ? items
        .filter((i) => (TAB_OF[i.status] ?? "sent") === tab && matches(i))
        // Geplante nach Termin, sonst zuletzt geändert zuerst (kommt so vom Server)
        .sort((a, b) => (tab === "scheduled" ? (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? "") : 0))
    : items;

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
      {starting && (
        <NewNewsletterDialog
          items={items ?? []}
          busy={busy}
          onClose={() => setStarting(false)}
          onCreate={(name) => void create(name)}
          onCopy={(id) => void duplicate(id)}
        />
      )}
      <section className="card">
        <div className="row wrap actionbar">
          <button type="button" onClick={() => setStarting(true)} disabled={busy}>
            + Neuer Newsletter
          </button>
          <a href="#/einstellungen/marke" className="button secondary-link">Markenvorlage (CI)</a>
          <div className="row" style={{ alignItems: "center", gap: 6, marginLeft: "auto" }}>
            <input type="search" className="nl-search" placeholder="Name oder Betreff suchen …" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Newsletter suchen" />
            {projectTypes.length > 0 && <ProjectTypePicker compact options={projectTypes} value={filter} onChange={setFilter} placeholder="Alle Projektarten" />}
          </div>
        </div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <a
              key={t.id}
              href="#/newsletter"
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? "active" : ""}
              onClick={(e) => {
                e.preventDefault();
                setTab(t.id);
              }}
            >
              {t.label}
              {t.id !== "insights" && <span className="count">{counts[t.id]}</span>}
            </a>
          ))}
        </div>
        {error && <p className="msg error">{error}</p>}
        {tab === "insights" ? (
          <InsightsView />
        ) : !items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint">Noch keine Newsletter. Leg den ersten mit „Neuer Newsletter“ an.</p>
        ) : shown!.length === 0 ? (
          <p className="hint">
            {needle || filter.length
              ? "Kein Newsletter passt zu Suche bzw. Projektart."
              : tab === "scheduled"
                ? "Nichts geplant. Im Editor über „Versenden …“ → „Später“ einen Zeitpunkt wählen."
                : tab === "sent"
                  ? "Noch nichts versendet."
                  : "Keine Entwürfe."}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Betreff</th>
                  <th>Empfänger</th>
                  <th>Projektart</th>
                  <th>Status</th>
                  {tab === "sent" && <th title="Anteil der erreichten Empfänger">Geöffnet</th>}
                  {tab === "sent" && <th title="Anteil der erreichten Empfänger">Geklickt</th>}
                  <th>{tab === "sent" ? "Versendet" : "Geändert"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown!.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <a href={`#/newsletter/${i.id}`}>{i.name}</a>
                    </td>
                    <td className="small">{i.subject || <span className="muted">–</span>}</td>
                    <td className="small">{i.segment_name ?? "alle Abonnenten"}</td>
                    <td>
                      <ProjectTypePicker compact options={projectTypes} value={i.project_types ?? []} onChange={(ids) => tag(i, ids)} placeholder="–" />
                    </td>
                    <td>
                      <span className={`badge ${i.status === "sent" ? "ok" : "neutral"}`}>{STATUS_LABEL[i.status] ?? i.status}</span>
                      {i.status === "scheduled" && i.scheduled_at && <div className="small muted">{fmtBerlin(i.scheduled_at)}</div>}
                    </td>
                    {tab === "sent" && <td className="small nowrap">{rate(i.opened, i.reached)}</td>}
                    {tab === "sent" && <td className="small nowrap">{rate(i.clicked, i.reached)}</td>}
                    <td className="small nowrap">{fmt(tab === "sent" ? (i.finished_at ?? i.updated_at) : i.updated_at)}</td>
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

function rate(n: number | undefined, of: number | undefined) {
  if (!of) return <span className="muted">–</span>;
  return (
    <>
      <strong>{pct(n ?? 0, of)}</strong> <span className="muted">({n ?? 0})</span>
    </>
  );
}

/** „Neuer Newsletter“: leer mit Markenvorlage beginnen oder einen vorhandenen als Vorlage kopieren. */
function NewNewsletterDialog({
  items,
  busy,
  onClose,
  onCreate,
  onCopy,
}: {
  items: CampaignListItem[];
  busy: boolean;
  onClose: () => void;
  onCreate: (name: string) => void;
  onCopy: (id: string) => void;
}) {
  const [name, setName] = useState("Newsletter " + new Date().toLocaleDateString("de-DE", { month: "long", year: "numeric" }));
  const [copyId, setCopyId] = useState("");
  // Zuletzt versendete zuerst, danach Entwürfe – höchstens 30.
  const sources = [...items.filter((i) => i.status === "sent"), ...items.filter((i) => i.status !== "sent")].slice(0, 30);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ width: "min(720px, 100%)" }} role="dialog" aria-label="Neuer Newsletter">
        <h2 style={{ marginTop: 0 }}>Neuer Newsletter</h2>
        <p className="muted small">Danach geht es im Editor weiter: rechts oben steht, was noch fehlt (Betreff, Empfänger, Testmail, Versand).</p>
        <div className="tpl-grid">
          <div className="tpl">
            <div className="em" aria-hidden="true">📄</div>
            <b>Leer mit Markenvorlage</b>
            <div className="flow">Kopf, Fußzeile, Farben und Schriften sind schon da.</div>
            <label className="small">
              Name (nur intern)
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
            </label>
            <button type="button" disabled={busy || !name.trim()} onClick={() => onCreate(name.trim())}>
              Anlegen
            </button>
          </div>
          <div className="tpl">
            <div className="em" aria-hidden="true">📋</div>
            <b>Vorhandenen kopieren</b>
            <div className="flow">Inhalt, Gestaltung, Empfänger und Einstellungen werden übernommen – das Original bleibt unverändert.</div>
            <label className="small">
              Vorlage
              <select value={copyId} onChange={(e) => setCopyId(e.target.value)}>
                <option value="">– wählen –</option>
                {sources.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                    {i.status === "sent" ? " (versendet)" : " (Entwurf)"}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" disabled={busy || !copyId} onClick={() => onCopy(copyId)}>
              Kopie anlegen
            </button>
          </div>
        </div>
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
          <button type="button" className="secondary" onClick={onClose}>
            Abbrechen
          </button>
        </div>
      </div>
    </div>
  );
}
