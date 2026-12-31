import { CRM_WRITE_KIND_LABEL, type CrmWriteSettings } from "@pv/shared";
import { useCallback, useEffect, useState } from "react";
import { crmWriteApi, type CrmWriteEntry, type CrmWriteOverview } from "./api";

const num = new Intl.NumberFormat("de-DE");
const time = (iso: string) => new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const WRITE_STATUS_LABEL: Record<CrmWriteEntry["status"], string> = {
  pending: "wartet",
  done: "erledigt",
  failed: "fehlgeschlagen",
  skipped: "übersprungen",
  cancelled: "abgebrochen",
};

const personName = (p: { first_name?: string | null; last_name?: string | null; company?: string | null; email?: string | null }) =>
  [p.first_name, p.last_name].filter(Boolean).join(" ") || p.company || p.email || "–";

/** Ergebnis eines Einzelvorgangs als kurzer Satz. */
export function writeOutcome(w: CrmWriteEntry): string {
  if (w.status === "done") return w.last_error ?? "erledigt";
  if (w.status === "pending") return `Photovate hat noch nicht geantwortet – neuer Versuch folgt automatisch${w.last_error ? ` (${w.last_error})` : ""}.`;
  return `${WRITE_STATUS_LABEL[w.status]}: ${w.last_error ?? "–"}`;
}

/**
 * Einstellungen → Photovate: Schreiben nach Photovate (Anfragen als Lead, Newsletter-Haken, Notizen, Aufgaben).
 * Jeder Bereich einzeln; Standard aus. Einzelübertragungen hier gehen auch bei ausgeschaltetem Bereich.
 */
export function CrmWriteCard() {
  const [data, setData] = useState<CrmWriteOverview | null>(null);
  const [draft, setDraft] = useState<CrmWriteSettings | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await crmWriteApi.overview();
      setData(d);
      setDraft((prev) => prev ?? d.settings);
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (!data || !draft) return <section className="card"><h2>Nach Photovate schreiben</h2><p className="muted">Wird geladen …</p></section>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(data.settings);
  const set = (patch: (d: CrmWriteSettings) => CrmWriteSettings) => setDraft((d) => (d ? patch(structuredClone(d)) : d));

  async function save() {
    if (!draft) return;
    const turnedOn = (["leads", "newsletter", "notes", "tasks"] as const).filter((k) => draft[k].enabled && !data!.settings[k].enabled);
    if (turnedOn.length && !window.confirm("Ab jetzt schreibt das Cockpit automatisch nach Photovate (eingeschaltete Bereiche). Fortfahren?")) return;
    setBusy("save");
    try {
      const r = await crmWriteApi.saveSettings(draft);
      setDraft(r.settings);
      setMsg({ kind: "ok", text: "Gespeichert." });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function run(key: string, question: string, fn: () => Promise<{ write?: CrmWriteEntry }>) {
    if (!window.confirm(question)) return;
    setBusy(key);
    setMsg(null);
    try {
      const r = await fn();
      if (r.write) setMsg({ kind: r.write.status === "done" ? "ok" : "error", text: writeOutcome(r.write) });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const count = (status: string) => data.counts.filter((c) => c.status === status).reduce((s, c) => s + c.n, 0);
  const activeSources = data.sources.filter((s) => !s.deleted);

  return (
    <section className="card">
      <h2>Nach Photovate schreiben</h2>
      {!data.configured && <p className="msg error">Photovate ist nicht verbunden (Schlüssel fehlt) – Schreiben nicht möglich.</p>}
      <p className="small">
        Jeder Bereich lässt sich einzeln einschalten. Ausgeschaltet wird nichts automatisch übertragen; die Knöpfe „Jetzt übertragen“
        funktionieren trotzdem – gut für einen ersten Test mit einem einzelnen Datensatz. Alles wird unten protokolliert.
      </p>
      <p className="small muted">
        Letzte 30 Tage: {num.format(count("done"))} erledigt · {num.format(count("pending"))} wartend · {num.format(count("failed"))} fehlgeschlagen ·{" "}
        {num.format(count("skipped"))} übersprungen
      </p>

      <div className="crm-write-grid">
        <fieldset className="crm-write-box">
          <legend>
            <label className="check">
              <input type="checkbox" checked={draft.leads.enabled} onChange={(e) => set((d) => ((d.leads.enabled = e.target.checked), d))} />
              Neue Anfragen als Photovate-Lead anlegen
            </label>
          </legend>
          <p className="hint">
            Legt Person, Anschrift und Lead (Status „offen“) an, dazu eine Notiz mit Nachricht, Interessen und Herkunft. Ist der Kontakt schon in
            Photovate, gibt es stattdessen eine Notiz am Kontakt; hat er einen offenen Lead aus einer früheren Anfrage, eine Notiz an diesem Lead.
            Beim Einschalten werden nur neue Anfragen übertragen, ältere einzeln über die Liste unten.
          </p>
          {(["landingpage", "google_ads", "meta_ads", "whatsapp"] as const).map((k) => (
            <label key={k} className="inline-label">
              Quelle für „{data.leadSourceLabels[k] ?? k}“
              <select value={draft.leads.sources[k] ?? ""} onChange={(e) =>
                  set((d) => {
                    if (e.target.value) d.leads.sources[k] = e.target.value;
                    else delete d.leads.sources[k];
                    return d;
                  })
                }>
                <option value="">– keine –</option>
                {activeSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="check">
            <input type="checkbox" checked={draft.leads.noteForExisting} onChange={(e) => set((d) => ((d.leads.noteForExisting = e.target.checked), d))} />
            Bestandskontakt: Notiz am Photovate-Kontakt
          </label>
        </fieldset>

        <fieldset className="crm-write-box">
          <legend>
            <label className="check">
              <input type="checkbox" checked={draft.newsletter.enabled} onChange={(e) => set((d) => ((d.newsletter.enabled = e.target.checked), d))} />
              Newsletter-Haken in Photovate pflegen
            </label>
          </legend>
          <p className="hint">
            Abonnent bei uns → Haken setzen; abgemeldet, unzustellbar oder Beschwerde → Haken entfernen. Kontakte ohne Einwilligung bleiben unverändert.
            Ausgeschlossene Kontakte (Liste „nicht übertragen“) werden nie geändert. Etwa 5 Kontakte je Minute.
          </p>
          <p className="small">
            <strong>{num.format(data.flagDue)}</strong> Kontakt(e) weichen derzeit ab.
          </p>
        </fieldset>

        <fieldset className="crm-write-box">
          <legend>
            <label className="check">
              <input type="checkbox" checked={draft.notes.enabled} onChange={(e) => set((d) => ((d.notes.enabled = e.target.checked), d))} />
              Notizen aus Automationen
            </label>
          </legend>
          <p className="hint">Für den Automationsschritt „Notiz in Photovate“. Notizen von Hand: im Kontaktfenster.</p>
        </fieldset>

        <fieldset className="crm-write-box">
          <legend>
            <label className="check">
              <input type="checkbox" checked={draft.whatsapp.enabled} onChange={(e) => set((d) => ((d.whatsapp.enabled = e.target.checked), d))} />
              WhatsApp-Nachrichten als Notiz (von Hand)
            </label>
          </legend>
          <p className="hint">
            Im WhatsApp-Postfach erscheint der Knopf „↗ Photovate“: Nachrichten auswählen → sie landen als Notiz am Photovate-Kontakt (mit Datum,
            Uhrzeit und wer geschrieben hat). Nur auf Klick, nie automatisch; schon übertragene Nachrichten sind markiert und kommen nicht doppelt.
            Bilder und Dokumente stehen mit ihrem Dateinamen in der Notiz – die Dateien selbst lädt „⤓ Dateien“ als ZIP herunter.
          </p>
        </fieldset>

        <fieldset className="crm-write-box">
          <legend>
            <label className="check">
              <input type="checkbox" checked={draft.tasks.enabled} onChange={(e) => set((d) => ((d.tasks.enabled = e.target.checked), d))} />
              Aufgaben aus Automationen
            </label>
          </legend>
          <p className="hint">
            Für den Automationsschritt „Aufgabe in Photovate“ (z. B. Rückruf nach neuer Anfrage). Aufgaben hängen in Photovate nicht am Kontakt –
            Name und Kontaktdaten stehen darum in der Beschreibung; bei Projekt-Auslösern hängt die Aufgabe am Projekt.
          </p>
        </fieldset>
      </div>

      <div className="row">
        <button type="button" onClick={() => void save()} disabled={!dirty || busy !== null}>
          Speichern
        </button>
        {dirty && <span className="small muted">nicht gespeichert</span>}
      </div>
      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}

      <h3>Anfragen der letzten 30 Tage, noch nicht in Photovate</h3>
      {data.openLeads.length === 0 ? (
        <p className="small muted">Keine.</p>
      ) : (
        <div className="table-wrap"><table>
          <thead>
            <tr>
              <th>Eingang</th>
              <th>Kontakt</th>
              <th>Herkunft</th>
              <th>Hinweis</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.openLeads.map((l) => (
              <tr key={l.id}>
                <td>{time(l.received_at)}</td>
                <td>
                  {personName(l)}
                  {l.email && <div className="small muted">{l.email}</div>}
                </td>
                <td>
                  {data.leadSourceLabels[l.source] ?? l.source}
                  {l.form_name && <div className="small muted">{l.form_name}</div>}
                </td>
                <td className="small">
                  {l.photovate_id ? "schon in Photovate → Notiz am Kontakt" : "neuer Photovate-Lead"}
                  {l.write_status && l.write_status !== "done" && <div className="muted">letzter Versuch: {WRITE_STATUS_LABEL[l.write_status as CrmWriteEntry["status"]] ?? l.write_status}</div>}
                </td>
                <td>
                  <button
                    type="button"
                    className="secondary small-button"
                    disabled={!data.configured || busy !== null}
                    onClick={() =>
                      void run(
                        `lead:${l.id}`,
                        l.photovate_id
                          ? `Anfrage von ${personName(l)} jetzt als Notiz am Photovate-Kontakt speichern?`
                          : `Anfrage von ${personName(l)} jetzt als Lead in Photovate anlegen?`,
                        () => crmWriteApi.transferLead(l.id),
                      )
                    }
                  >
                    {busy === `lead:${l.id}` ? "…" : "Jetzt übertragen"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}

      <h3>Newsletter-Haken: abweichende Kontakte</h3>
      {data.flagSample.length === 0 ? (
        <p className="small muted">Keine – Photovate und Cockpit stimmen überein.</p>
      ) : (
        <>
          <p className="small muted">Die ersten {data.flagSample.length} von {num.format(data.flagDue)}.</p>
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>Kontakt</th>
                <th>Status bei uns</th>
                <th>Haken in Photovate</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.flagSample.map((c) => (
                <tr key={c.id}>
                  <td>
                    {personName(c)}
                    {c.email && <div className="small muted">{c.email}</div>}
                  </td>
                  <td>{c.status === "subscribed" ? "Abonnent" : c.status === "unsubscribed" ? "abgemeldet" : c.status === "bounced" ? "unzustellbar" : "Beschwerde"}</td>
                  <td>{c.crm_newsletter_flag ? "gesetzt → entfernen" : "fehlt → setzen"}</td>
                  <td>
                    <button
                      type="button"
                      className="secondary small-button"
                      disabled={!data.configured || busy !== null}
                      onClick={() =>
                        void run(`flag:${c.id}`, `Haken „Newsletter“ bei ${personName(c)} in Photovate jetzt ${c.crm_newsletter_flag ? "entfernen" : "setzen"}?`, () =>
                          crmWriteApi.syncFlag(c.id),
                        )
                      }
                    >
                      {busy === `flag:${c.id}` ? "…" : "Jetzt angleichen"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}

      <h3>Protokoll</h3>
      <WriteLog entries={data.log} busy={busy} onAction={(key, q, fn) => void run(key, q, fn)} withContact />
    </section>
  );
}

export function WriteLog({
  entries,
  busy,
  onAction,
  withContact,
}: {
  entries: CrmWriteEntry[];
  busy: string | null;
  onAction: (key: string, question: string, fn: () => Promise<{ write?: CrmWriteEntry }>) => void;
  withContact?: boolean;
}) {
  if (!entries.length) return <p className="small muted">Noch nichts übertragen.</p>;
  return (
    <div className="table-wrap"><table>
      <thead>
        <tr>
          <th>Zeit</th>
          <th>Art</th>
          {withContact && <th>Kontakt</th>}
          <th>Status</th>
          <th>Ergebnis</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {entries.map((w) => (
          <tr key={w.id}>
            <td>
              {time(w.created_at)}
              <div className="small muted">{w.created_by === "auto" ? "automatisch" : w.created_by}</div>
            </td>
            <td>{CRM_WRITE_KIND_LABEL[w.kind]}</td>
            {withContact && <td>{personName(w)}</td>}
            <td>
              <span className={`badge ${w.status === "done" ? "ok" : w.status === "failed" ? "error" : ""}`}>{WRITE_STATUS_LABEL[w.status]}</span>
            </td>
            <td className="small">{w.last_error ?? "–"}</td>
            <td>
              {(w.status === "failed" || w.status === "skipped" || w.status === "cancelled") && (
                <button
                  type="button"
                  className="secondary small-button"
                  disabled={busy !== null}
                  onClick={() => onAction(`retry:${w.id}`, "Diesen Vorgang erneut an Photovate senden?", () => crmWriteApi.retry(w.id))}
                >
                  Erneut
                </button>
              )}
              {(w.status === "pending" || w.status === "failed") && (
                <button
                  type="button"
                  className="secondary small-button"
                  disabled={busy !== null}
                  onClick={() => onAction(`cancel:${w.id}`, "Vorgang abbrechen (wird nicht übertragen)?", async () => (await crmWriteApi.cancel(w.id), {}))}
                >
                  Abbrechen
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
