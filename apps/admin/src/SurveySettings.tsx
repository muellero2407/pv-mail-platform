import { NPS_CATEGORY_LABEL, type NpsCategory } from "@pv/shared";
import { useEffect, useState } from "react";
import { request } from "./api";
import { ContactModal } from "./ContactsPage";

interface Settings {
  reviewUrl: string;
  thanksPromoter: string;
  thanksPassive: string;
  thanksDetractor: string;
}
interface Group {
  promoter: number;
  passive: number;
  detractor: number;
  total: number;
  nps: number | null;
}
interface Response {
  id: string;
  score: number;
  category: NpsCategory;
  comment: string | null;
  created_at: string;
  contact_id: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  campaign_name: string | null;
  campaign_subject: string | null;
}
interface Overview {
  days: number;
  scores: number[];
  counts: { promoter: number; passive: number; detractor: number };
  total: number;
  nps: number | null;
  byCampaign: (Group & { campaign_id: string | null; name: string | null; subject: string | null; automation_id: string | null; reached: number })[];
  byProjectType: (Group & { id: string | null; name: string | null })[];
  recent: Response[];
}

const nf = new Intl.NumberFormat("de-DE");
const COLOR: Record<NpsCategory, string> = { promoter: "#4f9a14", passive: "#8a8a8a", detractor: "#c0392b" };
const catOf = (s: number): NpsCategory => (s >= 9 ? "promoter" : s >= 7 ? "passive" : "detractor");
const fmtNps = (n: number | null) => (n === null ? "–" : `${n > 0 ? "+" : ""}${n}`);
const DAY_OPTIONS: [number, string][] = [
  [30, "30 Tage"],
  [90, "90 Tage"],
  [180, "6 Monate"],
  [365, "12 Monate"],
  [3650, "alle"],
];

/** Einstellungen → Zufriedenheit: Auswertung der Zufriedenheitsfrage (NPS), Antworten, Google-Bewertungslink. */
export function SurveySettings() {
  const [days, setDays] = useState(365);
  const [data, setData] = useState<{ settings: Settings; overview: Overview } | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [filter, setFilter] = useState<NpsCategory | "comment" | "all">("all");
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    request<{ settings: Settings; overview: Overview }>(`/api/admin/survey?days=${days}`)
      .then((d) => {
        setData(d);
        setForm((f) => f ?? d.settings);
      })
      .catch(() => setMsg({ kind: "error", text: "Auswertung konnte nicht geladen werden." }));
  useEffect(() => {
    void load();
  }, [days]);

  async function save() {
    setMsg(null);
    try {
      const r = await request<{ settings: Settings }>("/api/admin/survey/settings", { method: "PUT", body: JSON.stringify(form) });
      setForm(r.settings);
      setData((d) => (d ? { ...d, settings: r.settings } : d));
      setMsg({ kind: "ok", text: "Gespeichert." });
    } catch (e) {
      const code = (e as { message?: string }).message;
      setMsg({ kind: "error", text: code === "invalid_review_url" ? "Der Bewertungslink muss mit https:// beginnen." : "Speichern fehlgeschlagen." });
    }
  }

  if (!data || !form) return <p>{msg?.text ?? "Lade …"}</p>;
  const o = data.overview;
  const max = Math.max(1, ...o.scores);
  const dirty = JSON.stringify(form) !== JSON.stringify(data.settings);
  const list = o.recent.filter((r) => (filter === "all" ? true : filter === "comment" ? !!r.comment : r.category === filter));

  return (
    <>
      <h1>Zufriedenheit (NPS)</h1>
      <p className="muted">
        Fügen Sie in eine Mail den Baustein <strong>„⭐ Zufriedenheit“</strong> ein. Empfänger klicken eine Zahl von 0 bis 10 und können einen Kommentar schreiben. Typisch: eine
        Automation mit Auslöser „Photovate: Projektstatus geändert“ (z. B. Inbetriebnahme), Wartezeit von ein paar Tagen, dann die Umfrage-Mail. Auf Antworten reagieren Sie mit
        dem Auslöser „Zufriedenheitsumfrage beantwortet“ – etwa „kritisch → Aufgabe in Photovate“.
      </p>

      <section className="card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Auswertung</h2>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Zeitraum">
            {DAY_OPTIONS.map(([d, l]) => (
              <option key={d} value={d}>
                {l}
              </option>
            ))}
          </select>
        </div>
        {o.total === 0 ? (
          <p className="muted">Noch keine Antworten in diesem Zeitraum.</p>
        ) : (
          <>
            <div className="stats">
              <div className="stat">
                <div className="stat-value">{fmtNps(o.nps)}</div>
                <div className="stat-label">NPS (−100 bis +100)</div>
              </div>
              <div className="stat">
                <div className="stat-value">{nf.format(o.total)}</div>
                <div className="stat-label">Antworten</div>
              </div>
              {(["promoter", "passive", "detractor"] as NpsCategory[]).map((k) => (
                <div className="stat" key={k}>
                  <div className="stat-value">{Math.round((o.counts[k] / o.total) * 100)} %</div>
                  <div className="stat-label">
                    <span className="nps-dot" style={{ background: COLOR[k] }} /> {NPS_CATEGORY_LABEL[k]} ({nf.format(o.counts[k])})
                  </div>
                </div>
              ))}
            </div>
            <div className="nps-bars" role="img" aria-label="Verteilung der Antworten 0 bis 10">
              {o.scores.map((n, s) => (
                <div key={s} className="nps-bar" title={`${s}: ${n} Antworten`}>
                  <span className="count">{n || ""}</span>
                  <span className="bar" style={{ height: `${Math.round((n / max) * 80)}px`, background: COLOR[catOf(s)] }} />
                  <span className="label">{s}</span>
                </div>
              ))}
            </div>
            <p className="hint">NPS = Anteil Begeisterte (9–10) minus Anteil Kritische (0–6). Über 0 ist gut, über 50 sehr gut.</p>

            {o.byProjectType.length > 0 && (
              <>
                <h3>Nach Projektart</h3>
                <GroupTable rows={o.byProjectType.map((r) => ({ ...r, key: r.id ?? "none", name: r.name ?? "ohne Projektart" }))} />
                <p className="hint">Nur Antworten aus Automationen mit Photovate-Auslöser (dort ist das Projekt bekannt).</p>
              </>
            )}
            <h3>Nach E-Mail</h3>
            <GroupTable
              rows={o.byCampaign.map((r) => ({
                ...r,
                key: r.campaign_id ?? "none",
                name: `${r.automation_id ? "Automation: " : ""}${r.subject || r.name || "(ohne Betreff)"}`,
                extra: r.reached ? `${Math.round((r.total / r.reached) * 100)} % geantwortet` : "",
              }))}
            />
          </>
        )}
      </section>

      {o.total > 0 && (
        <section className="card">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0 }}>Antworten</h2>
            <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter">
              <option value="all">alle</option>
              <option value="comment">nur mit Kommentar</option>
              <option value="detractor">{NPS_CATEGORY_LABEL.detractor}</option>
              <option value="passive">{NPS_CATEGORY_LABEL.passive}</option>
              <option value="promoter">{NPS_CATEGORY_LABEL.promoter}</option>
            </select>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Datum</th>
                  <th>Wert</th>
                  <th>Kontakt</th>
                  <th>Kommentar</th>
                  <th>E-Mail</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const name = [r.first_name, r.last_name].filter(Boolean).join(" ") || r.company || r.email || "(gelöscht)";
                  return (
                    <tr key={r.id}>
                      <td className="nowrap">{new Date(r.created_at).toLocaleDateString("de-DE")}</td>
                      <td>
                        <span className="nps-score" style={{ background: COLOR[r.category] }}>
                          {r.score}
                        </span>
                      </td>
                      <td>
                        {r.contact_id ? (
                          <button type="button" className="linklike" onClick={() => setOpen(r.contact_id)}>
                            {name}
                          </button>
                        ) : (
                          name
                        )}
                      </td>
                      <td style={{ whiteSpace: "pre-wrap", maxWidth: 420 }}>{r.comment ?? <span className="muted">–</span>}</td>
                      <td className="small muted">{r.campaign_subject || r.campaign_name || ""}</td>
                    </tr>
                  );
                })}
                {list.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      Keine Antworten für diesen Filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {o.recent.length >= 300 && <p className="hint">Es werden die letzten 300 Antworten angezeigt.</p>}
        </section>
      )}

      <section className="card">
        <h2>Antwortseite</h2>
        <label className="field">
          <span>Link „Bewertung auf Google schreiben“</span>
          <input
            value={form.reviewUrl}
            onChange={(e) => setForm({ ...form, reviewUrl: e.target.value })}
            placeholder="https://g.page/r/…/review"
            maxLength={500}
          />
        </label>
        <p className="hint">
          Den Link finden Sie im Google-Unternehmensprofil unter „Rezensionen erhalten“ bzw. „Nach Rezensionen fragen“. Leer = keine Bitte um eine Bewertung. Die Bitte erscheint
          nach dem Absenden bei <strong>allen</strong> Antworten – Google untersagt, gezielt nur zufriedene Kunden um Bewertungen zu bitten („Review Gating“). Gute Bewertungen
          können Sie danach unter Einstellungen → Kundenstimmen übernehmen.
        </p>
        <label className="field">
          <span>Dank bei 9–10 (begeistert)</span>
          <input value={form.thanksPromoter} onChange={(e) => setForm({ ...form, thanksPromoter: e.target.value })} maxLength={300} />
        </label>
        <label className="field">
          <span>Dank bei 7–8 (zufrieden)</span>
          <input value={form.thanksPassive} onChange={(e) => setForm({ ...form, thanksPassive: e.target.value })} maxLength={300} />
        </label>
        <label className="field">
          <span>Dank bei 0–6 (kritisch)</span>
          <input value={form.thanksDetractor} onChange={(e) => setForm({ ...form, thanksDetractor: e.target.value })} maxLength={300} />
        </label>
        <p className="hint">
          Verspricht der Text einen Rückruf, legen Sie dazu eine Automation „Zufriedenheitsumfrage beantwortet → kritisch“ mit Photovate-Aufgabe oder Benachrichtigung an.
        </p>
        <div className="row" style={{ alignItems: "center" }}>
          <button type="button" onClick={() => void save()} disabled={!dirty}>
            Speichern
          </button>
          {msg && <span className={`msg ${msg.kind}`}>{msg.text}</span>}
        </div>
      </section>

      <section className="card">
        <h2>Rechtliches</h2>
        <p className="small">
          Zufriedenheitsumfragen per E-Mail gelten als Werbung (BGH, Urteil vom 10.07.2018 – VI ZR 225/17). Das Cockpit verschickt sie darum nur an Abonnenten bzw. – wenn
          am E-Mail-Schritt erlaubt – an gekennzeichnete Bestandskunden mit Widerspruchshinweis. Antworten werden mit dem Kontakt gespeichert; erwähnen Sie die Umfrage in der
          Datenschutzerklärung (Zweck: Qualitätssicherung).
        </p>
      </section>

      {open && <ContactModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function GroupTable({ rows }: { rows: (Group & { key: string; name: string; extra?: string })[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th></th>
            <th className="num">Antworten</th>
            <th className="num">NPS</th>
            <th>Verteilung</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                {r.name}
                {r.extra && <div className="small muted">{r.extra}</div>}
              </td>
              <td className="num">{nf.format(r.total)}</td>
              <td className="num">
                <strong>{fmtNps(r.nps)}</strong>
              </td>
              <td style={{ minWidth: 160 }}>
                <div className="nps-split" title={`${r.promoter} begeistert · ${r.passive} zufrieden · ${r.detractor} kritisch`}>
                  {(["promoter", "passive", "detractor"] as NpsCategory[]).map((k) =>
                    r[k] ? <span key={k} style={{ flex: r[k], background: COLOR[k] }} /> : null,
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Kontaktfenster: Antworten auf die Zufriedenheitsfrage (nur wenn vorhanden). */
export function SurveyBox({ contactId }: { contactId: string }) {
  const [items, setItems] = useState<{ id: string; score: number; category: NpsCategory; comment: string | null; created_at: string; campaign_subject: string | null; campaign_name: string | null }[]>([]);
  useEffect(() => {
    request<{ items: typeof items }>(`/api/admin/survey/contacts/${encodeURIComponent(contactId)}`).then(
      (r) => setItems(r.items),
      () => setItems([]),
    );
  }, [contactId]);
  if (!items.length) return null;
  return (
    <>
      <h3 className="contact-section">Zufriedenheit</h3>
      <ul className="plain">
        {items.map((r) => (
          <li key={r.id} style={{ marginBottom: 6 }}>
            <span className="nps-score" style={{ background: COLOR[r.category] }}>
              {r.score}
            </span>{" "}
            {NPS_CATEGORY_LABEL[r.category]} · {new Date(r.created_at).toLocaleDateString("de-DE")}
            {(r.campaign_subject || r.campaign_name) && <span className="small muted"> · {r.campaign_subject || r.campaign_name}</span>}
            {r.comment && <div style={{ whiteSpace: "pre-wrap", marginTop: 2 }}>„{r.comment}“</div>}
          </li>
        ))}
      </ul>
    </>
  );
}
