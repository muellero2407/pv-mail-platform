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

function NewsletterList() {
  const [items, setItems] = useState<CampaignListItem[] | null>(null);
  const [projectTypes, setProjectTypes] = useState<ProjectTypeOption[]>([]);
  const [filter, setFilter] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
  const shown = items && filter.length ? items.filter((i) => (i.project_types ?? []).some((p) => filter.includes(p))) : items;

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
          <a href="#/einstellungen/marke" className="button secondary-link">Markenvorlage (CI)</a>
          {projectTypes.length > 0 && (
            <div className="row" style={{ alignItems: "center", gap: 6, marginLeft: "auto" }}>
              <span className="small muted">Filter:</span>
              <ProjectTypePicker compact options={projectTypes} value={filter} onChange={setFilter} placeholder="Alle Projektarten" />
            </div>
          )}
        </div>
        {error && <p className="msg error">{error}</p>}
        {!items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint">Noch keine Newsletter. Leg den ersten mit „Neuer Newsletter“ an.</p>
        ) : shown!.length === 0 ? (
          <p className="hint">Kein Newsletter mit dieser Projektart.</p>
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
                  <th>Geändert</th>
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
