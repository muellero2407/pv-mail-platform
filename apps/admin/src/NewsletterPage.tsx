import { fmtBerlin } from "./newsletter/Sending";
import { useCallback, useEffect, useState } from "react";
import { newsletterApi, type CampaignListItem } from "./newsletter/api";
import { errorText, NewsletterEditor } from "./newsletter/Editor";
import { BundleImport } from "./newsletter/BundleImport";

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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showImport, setShowImport] = useState(false);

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
          <a href="#/marke" className="button secondary-link">Markenvorlage (CI)</a>
          <button type="button" className="secondary" onClick={() => setShowImport((v) => !v)}>
            Entwürfe aus Datei anlegen
          </button>
        </div>
        {showImport && <BundleImport existingNames={(items ?? []).map((i) => i.name)} onDone={load} />}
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
                  <th>Empfänger</th>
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
                    <td className="small">{i.segment_name ?? "alle Abonnenten"}</td>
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
