import { CrmWriteCard } from "./CrmWriteCard";
import { LIFECYCLE_LABEL, LIFECYCLE_STAGES, type LifecycleStage } from "@pv/shared";
import { ScoreBadge } from "./ScoreBadge";
import { useCallback, useEffect, useRef, useState } from "react";
import { crmApi, writebackApi, type CrmContactRow, type CrmStatus, type CrmTestResult, type SyncJob, type WritebackCategory, type WritebackItem, type WritebackPreview } from "./api";

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const num = new Intl.NumberFormat("de-DE");
const fmtDate = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "–");

const KIND_LABEL: Record<SyncJob["kind"], string> = { full: "Vollabgleich", incremental: "Änderungsabgleich" };
const STATUS_LABEL: Record<SyncJob["status"], [string, string]> = {
  running: ["läuft", "neutral"],
  success: ["erfolgreich", "ok"],
  partial: ["mit Fehlern", "warn"],
  failed: ["abgebrochen", "error"],
};
const STAGE_LABEL: Record<string, string> = {
  lookups: "Listen (Status, Quellen …)",
  contacts: "Kontakte",
  deals: "Projekte",
  finalize: "Abschluss",
};
export const CONTACT_STATUS: Record<string, string> = {
  none: "keine Einwilligung",
  pending: "Bestätigung ausstehend",
  subscribed: "Abonnent",
  unsubscribed: "abgemeldet",
  bounced: "unzustellbar",
  complained: "Beschwerde",
};
const LOOKUP_LABEL: Record<CrmStatus["lookups"][number]["kind"], string> = {
  deal_status: "Projektstatus",
  source: "Quellen",
  project_type: "Projektarten",
  tag: "Tags",
};

function triggeredBy(v: string | null): string {
  if (!v) return "–";
  if (v === "cron") return "Zeitplan";
  return v.startsWith("admin:") ? v.slice(6) : v;
}

export function PhotovatePage() {
  const [status, setStatus] = useState<CrmStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<CrmTestResult | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await crmApi.status());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const running = status?.jobs.find((j) => j.status === "running") ?? null;

  // Solange ein Lauf läuft und die Seite offen ist: Etappe für Etappe weitertreiben.
  const runningId = running?.id ?? null;
  const stopRef = useRef(false);
  useEffect(() => {
    if (!runningId) return;
    stopRef.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      if (stopRef.current) return;
      try {
        await crmApi.step();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      await load();
      if (!stopRef.current) timer = setTimeout(() => void loop(), 1500);
    };
    timer = setTimeout(() => void loop(), 500);
    return () => {
      stopRef.current = true;
      clearTimeout(timer);
    };
  }, [runningId, load]);

  async function start(kind: "full" | "incremental") {
    setBusy(true);
    setError(null);
    try {
      await crmApi.startSync(kind);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    setTest(null);
    setBusy(true);
    try {
      setTest(await crmApi.test());
    } catch (e) {
      setTest({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!status) {
    return (
      <>
        <h1>Photovate</h1>
        {error ? <p className="msg error">Fehler: {error}</p> : <p>Lade …</p>}
      </>
    );
  }

  if (!status.configured) {
    return (
      <>
        <h1>Photovate</h1>
        <section className="card">
          <p className="msg warn">
            Der Photovate-Zugang ist nicht eingerichtet. Bitte beim Worker <code>pv-mail-platform</code> das Geheimnis{" "}
            <code>PHOTOVATE_API_TOKEN</code> eintragen.
          </p>
        </section>
      </>
    );
  }

  const last = status.jobs[0] ?? null;
  const s = status.stats!;

  return (
    <>
      <h1>Photovate</h1>
      <p className="muted">
        Kontakte und Projekte werden aus Photovate übernommen – nur lesend. Der Einwilligungs-Status wird dabei nie
        verändert: neue Kontakte erhalten „keine Einwilligung“.
      </p>

      <section className="card">
        <h2>Abgleich</h2>
        {running ? (
          <RunningBox job={running} lastFullTotal={status.lastFullTotal} />
        ) : last ? (
          <p>
            Letzter Lauf: <strong>{KIND_LABEL[last.kind]}</strong> am {fmtDate(last.started_at)} –{" "}
            <span className={`badge ${STATUS_LABEL[last.status][1]}`}>{STATUS_LABEL[last.status][0]}</span>
          </p>
        ) : (
          <p>Noch kein Abgleich gelaufen.</p>
        )}
        <div className="row wrap">
          <button type="button" disabled={busy || !!running} onClick={() => void start("full")}>
            Jetzt abgleichen
          </button>
          <button type="button" className="secondary" disabled={busy || !!running} onClick={() => void start("incremental")}>
            Nur Änderungen
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void runTest()}>
            Verbindung testen
          </button>
        </div>
        <p className="hint">
          Automatisch: alle 15 Minuten die Änderungen, nachts zwischen 1 und 5 Uhr ein Vollabgleich. Solange diese Seite bei
          einem laufenden Abgleich geöffnet ist, geht es schneller.
        </p>
        {test &&
          (test.ok ? (
            <p className="msg ok">
              Verbindung OK ({test.ms} ms): {test.counts.dealStatuses} Projektstatus, {test.counts.sources} Quellen,{" "}
              {test.counts.tags} Tags, {test.counts.projectTypes} Projektarten.
            </p>
          ) : (
            <p className="msg error">Verbindung fehlgeschlagen: {test.error}</p>
          ))}
        {error && <p className="msg error">Fehler: {error}</p>}
      </section>

      <section className="card">
        <h2>Bestand</h2>
        <div className="stats">
          <Stat label="Kontakte aus Photovate" value={s.contacts} />
          <Stat label="davon mit E-Mail" value={s.withEmail} />
          <Stat label="Projekte" value={s.deals} />
          <Stat label="Haken „Newsletter“ in Photovate" value={s.newsletterFlag} hint="keine Einwilligung" />
          <Stat label="Newsletter-Abonnenten" value={s.subscribed} />
          <Stat label="archiviert" value={s.archived} />
          <Stat label="in Photovate gelöscht" value={s.deleted} />
        </div>
      </section>

      <section className="card">
        <h2>Protokoll</h2>
        {status.jobs.length === 0 ? (
          <p className="muted">Noch keine Einträge.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Start</th>
                  <th>Art</th>
                  <th>Status</th>
                  <th>Datensätze</th>
                  <th>Fehler</th>
                  <th>Ausgelöst von</th>
                </tr>
              </thead>
              <tbody>
                {status.jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="nowrap">{fmtDate(j.started_at)}</td>
                    <td>{KIND_LABEL[j.kind] ?? j.kind}</td>
                    <td>
                      <span className={`badge ${STATUS_LABEL[j.status]?.[1] ?? "neutral"}`}>{STATUS_LABEL[j.status]?.[0] ?? j.status}</span>
                    </td>
                    <td className="nowrap">
                      {num.format(j.records_ok)}
                      {j.records_failed > 0 && <span className="muted"> / {num.format(j.records_failed)} fehlerhaft</span>}
                    </td>
                    <td className="small">{j.error ?? ""}</td>
                    <td className="small muted">{triggeredBy(j.triggered_by)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CrmWriteCard />
      <WritebackCard refreshKey={last?.finished_at ?? ""} />
      <LookupsCard lookups={status.lookups} />
      <p className="hint">
        Die Kontaktliste steht jetzt im Hauptmenü unter <a href="#/kontakte">Kontakte</a>.
      </p>
    </>
  );
}

function RunningBox({ job, lastFullTotal }: { job: SyncJob; lastFullTotal: number | null }) {
  const pct = job.kind === "full" && lastFullTotal ? Math.min(99, Math.round((job.records_total / lastFullTotal) * 100)) : null;
  return (
    <div className="msg neutral-box">
      <p>
        <strong>{KIND_LABEL[job.kind]} läuft</strong> seit {fmtDate(job.started_at)} – Schritt:{" "}
        {STAGE_LABEL[job.stage ?? ""] ?? "…"}, bisher {num.format(job.records_ok)} Datensätze
        {pct !== null && ` (ca. ${pct} %)`}.
      </p>
      {pct !== null && (
        <div className="progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
      {job.error && <p className="small">Letzter Fehler (wird wiederholt): {job.error}</p>}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{num.format(value)}</div>
      <div className="stat-label">{label}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function LookupsCard({ lookups }: { lookups: CrmStatus["lookups"] }) {
  if (lookups.length === 0) return null;
  const groups = (["deal_status", "project_type", "source", "tag"] as const).map((kind) => ({
    kind,
    items: lookups.filter((l) => l.kind === kind),
  }));
  return (
    <section className="card">
      <h2>Listen aus Photovate</h2>
      <div className="grid">
        {groups
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <div key={g.kind}>
              <h3 className="small">{LOOKUP_LABEL[g.kind]}</h3>
              <ul className="plain">
                {g.items.map((l) => (
                  <li key={l.id}>
                    {l.name}
                    {l.deals !== null && <span className="muted"> · {num.format(l.deals)} Projekte</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </div>
    </section>
  );
}

/** Rückfrage vor dem Löschen: Kontakte nur bei uns werden gelöscht, Photovate-Kontakte verlieren nur die Einwilligung. */
function deleteQuestion(items: { photovate_id: string | null }[]): string {
  const local = items.filter((i) => !i.photovate_id).length;
  const crm = items.length - local;
  const parts: string[] = [];
  if (local)
    parts.push(
      `${local} Kontakt(e), die es nur bei uns gibt, werden endgültig gelöscht – samt gespeicherter Einwilligungen. ` +
        "Das lässt sich nicht rückgängig machen (ein erneuter HubSpot-Import würde sie wieder anlegen).",
    );
  if (crm)
    parts.push(
      `${crm} Kontakt(e) aus Photovate bleiben bestehen (der Abgleich würde sie sonst wieder anlegen). ` +
        "Bei ihnen wird nur die Newsletter-Einwilligung entfernt (Status „keine Einwilligung“). " +
        "Sie kommen nicht auf die Sperrliste und können sich über das Formular wieder anmelden.",
    );
  return `${items.length} Kontakt(e) löschen?\n\n${parts.join("\n\n")}`;
}

export function ContactsCard({ refreshKey, onOpen }: { refreshKey: string; onOpen?: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [scope, setScope] = useState<"" | "crm" | "local">("");
  // #/kontakte?score=hot|warm (z. B. von der Übersicht)
  const [level, setLevel] = useState<"" | "warm" | "hot">(() => {
    const m = /[?&]score=(hot|warm)\b/.exec(window.location.hash);
    return (m?.[1] as "hot" | "warm" | undefined) ?? "";
  });
  const [stage, setStage] = useState("");
  // #/kontakte?grid=SNB… (von Einstellungen → Netzbetreiber)
  const [grid, setGrid] = useState(() => /[?&]grid=(SNB\d+)/.exec(window.location.hash)?.[1] ?? "");
  const [gridName] = useState(() => {
    const m = /[?&]gridName=([^&]+)/.exec(window.location.hash);
    return m ? decodeURIComponent(m[1]!) : "";
  });
  // #/kontakte?plz=12345 (von Einstellungen → PV-Anlagen)
  const [plz, setPlz] = useState(() => /[?&]plz=(\d{5})/.exec(window.location.hash)?.[1] ?? "");
  const [plzName] = useState(() => {
    const m = /[?&]plzName=([^&]+)/.exec(window.location.hash);
    return m ? decodeURIComponent(m[1]!) : "";
  });
  // #/kontakte?plants=linked (von Einstellungen → PV-Anlagen)
  const [plants, setPlants] = useState(() => /[?&]plants=(linked|suggested)/.exec(window.location.hash)?.[1] ?? "");
  const [items, setItems] = useState<CrmContactRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (offset = 0) => {
      setLoading(true);
      try {
        const res = await crmApi.contacts({ q: q.trim(), offset, status, scope, level, stage, grid, plz, plants });
        setItems((prev) => (offset === 0 ? res.items : [...prev, ...res.items]));
        setTotal(res.total);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [q, status, scope, level, stage, grid, plz, plants],
  );

  async function remove(c: CrmContactRow) {
    if (!window.confirm(deleteQuestion([c]))) return;
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    try {
      const r = await writebackApi.remove([c.id]);
      setNotice(
        r.deleted
          ? `${c.email ?? "Kontakt"} gelöscht.`
          : r.consentRemoved
            ? `Einwilligung von ${c.email ?? "Kontakt"} entfernt.`
            : `${c.email ?? "Kontakt"}: keine Einwilligung vorhanden, nichts geändert.`,
      );
      await load(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => void load(0), 400);
    return () => clearTimeout(t);
  }, [load, refreshKey]);

  return (
    <section className="card">
      <div className="row filters">
        <input type="search" placeholder="Name, Firma, E-Mail oder Ort suchen …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Kontakte suchen" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Newsletter-Status">
          <option value="">Alle Status</option>
          {Object.entries(CONTACT_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select value={scope} onChange={(e) => setScope(e.target.value as "" | "crm" | "local")} aria-label="Herkunft">
          <option value="">Photovate und nur bei uns</option>
          <option value="crm">nur aus Photovate</option>
          <option value="local">nur bei uns</option>
        </select>
        <select value={level} onChange={(e) => setLevel(e.target.value as "" | "warm" | "hot")} aria-label="Lead-Score">
          <option value="">Alle Lead-Scores</option>
          <option value="warm">warm und heiß</option>
          <option value="hot">nur heiß</option>
        </select>
        <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Phase">
          <option value="">Alle Phasen</option>
          {LIFECYCLE_STAGES.map((s) => (
            <option key={s} value={s}>
              {LIFECYCLE_LABEL[s]}
            </option>
          ))}
        </select>
        {grid && (
          <button type="button" className="secondary small" onClick={() => setGrid("")} title="Filter aufheben">
            Netzbetreiber: {gridName || grid} ✕
          </button>
        )}
        {plz && (
          <button type="button" className="secondary small" onClick={() => setPlz("")} title="Filter aufheben">
            PLZ: {plzName || plz} ✕
          </button>
        )}
        {plants && (
          <button type="button" className="secondary small" onClick={() => setPlants("")} title="Filter aufheben">
            {plants === "linked" ? "mit zugeordneter PV-Anlage" : "mit offenem Anlagen-Vorschlag"} ✕
          </button>
        )}
      </div>
      {error && <p className="msg error">Fehler: {error}</p>}
      {notice && <p className="msg ok">{notice}</p>}
      <p className="hint">{loading ? "Lade …" : `${num.format(total)} ${total === 1 ? "Kontakt" : "Kontakte"}`}</p>
      {items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name / Firma</th>
                <th>E-Mail</th>
                <th>Ort</th>
                <th>Newsletter</th>
                <th>In Photovate</th>
                <th title="Lead-Score (Einstellungen → Lead-Scoring)">Score</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((c) => {
                const name = [c.first_name, c.last_name].filter(Boolean).join(" ");
                return (
                  <tr key={c.id}>
                    <td>
                      {onOpen ? (
                        <button type="button" className="linklike" onClick={() => onOpen(c.id)}>
                          {name || c.company || c.email || "–"}
                        </button>
                      ) : (
                        name || c.company || <span className="muted">–</span>
                      )}
                      {name && c.company && <div className="small muted">{c.company}</div>}
                      {c.lifecycle_stage && c.lifecycle_stage !== "contact" && (
                        <div className="small muted">{LIFECYCLE_LABEL[c.lifecycle_stage as LifecycleStage] ?? c.lifecycle_stage}</div>
                      )}
                    </td>
                    <td className="address">{c.email ?? <span className="muted">–</span>}</td>
                    <td className="nowrap">{[c.postal_code, c.city].filter(Boolean).join(" ") || "–"}</td>
                    <td className="nowrap">
                      <span className={`badge ${c.status === "subscribed" ? "ok" : "neutral"}`}>{CONTACT_STATUS[c.status] ?? c.status}</span>
                      {c.crm_newsletter_flag === 1 && (
                        <div className="small muted" title="Haken in Photovate – ersetzt keine nachgewiesene Einwilligung">
                          Haken in Photovate
                        </div>
                      )}
                    </td>
                    <td className="small nowrap">
                      {!c.photovate_id ? (
                        <span className="badge neutral">nur bei uns</span>
                      ) : c.crm_deleted_at ? (
                        <span className="badge warn">gelöscht</span>
                      ) : c.crm_archived ? (
                        <span className="badge neutral">archiviert</span>
                      ) : (
                        <span className="muted">geändert {fmtDate(c.crm_updated_at)}</span>
                      )}
                    </td>
                    <td className="nowrap">{c.score ? <ScoreBadge score={c.score} level={c.score_level ?? "cold"} /> : <span className="muted">–</span>}</td>
                    <td>
                      <button type="button" className="secondary danger small-button" disabled={busyId !== null} onClick={() => void remove(c)}>
                        {busyId === c.id ? "…" : "Löschen"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {items.length < total && !loading && (
        <button type="button" className="secondary" onClick={() => void load(items.length)}>
          Weitere laden
        </button>
      )}
    </section>
  );
}

const WB: { key: WritebackCategory; label: string; help: string; cls: string }[] = [
  { key: "set_flag", label: "Haken setzen", help: "In Photovate vorhanden, bei uns angemeldet – Haken „Newsletter“ fehlt.", cls: "ok" },
  { key: "create", label: "Neu in Photovate anlegen", help: "Nur bei uns (z. B. aus HubSpot) und angemeldet.", cls: "ok" },
  { key: "review", label: "Erst prüfen (möglicher Doppelgänger)", help: "Die E-Mail steht in Photovate schon als weitere Adresse eines Kontakts – nicht automatisch anlegen.", cls: "warn" },
  { key: "clear_flag", label: "Haken entfernen", help: "Haken gesetzt, aber bei uns abgemeldet, unzustellbar oder gesperrt.", cls: "warn" },
  { key: "flag_no_consent", label: "Nur Hinweis: Haken ohne Einwilligung", help: "Haken in Photovate gesetzt, bei uns aber keine Einwilligung. Wird nicht geändert.", cls: "neutral" },
  { key: "excluded", label: "Nicht übertragen", help: "Von dir ausgeschlossen – wird nie nach Photovate übertragen. Umkehrbar.", cls: "neutral" },
];

function WritebackCard({ refreshKey }: { refreshKey: string }) {
  const [data, setData] = useState<WritebackPreview | null>(null);
  const [category, setCategory] = useState<WritebackCategory | null>(null);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<WritebackItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (cat: WritebackCategory | null, search: string, offset = 0) => {
    setLoading(true);
    try {
      const res = await writebackApi.preview(cat ?? undefined, offset, search.trim());
      setData(res);
      setItems((prev) => (offset === 0 ? (res.list?.items ?? []) : [...prev, ...(res.list?.items ?? [])]));
      if (offset === 0) setSelected(new Set());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(category, q), 250);
    return () => clearTimeout(t);
  }, [load, category, q, refreshKey]);

  const total = data?.list?.total ?? 0;
  const selectedItems = items.filter((i) => selected.has(i.id));
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function act(kind: "exclude" | "include" | "delete") {
    const ids = selectedItems.map((i) => i.id);
    if (!ids.length) return;
    if (kind === "delete" && !window.confirm(deleteQuestion(selectedItems))) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      let done = 0;
      for (let i = 0; i < ids.length; i += 200) {
        const part = ids.slice(i, i + 200);
        if (kind === "delete") {
          const r = await writebackApi.remove(part);
          done += r.deleted + r.consentRemoved;
        }
        else done += (await writebackApi.exclude(part, kind === "exclude")).changed;
      }
      setNotice(
        kind === "delete"
          ? `${num.format(done)} Kontakt(e) gelöscht bzw. Einwilligung entfernt.`
          : kind === "exclude"
            ? `${num.format(done)} Kontakt(e) werden nicht nach Photovate übertragen.`
            : `${num.format(done)} Kontakt(e) wieder aufgenommen.`,
      );
      await load(category, q);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Abgleich-Listen (Haken und neue Kontakte)</h2>
      <p className="msg neutral-box">
        Übersicht, wo Cockpit und Photovate auseinanderliegen. Den Haken „Newsletter“ setzt bzw. entfernt jetzt die Karte „Nach Photovate
        schreiben“ (oben). <strong>Neue Kontakte werden nicht angelegt</strong> – das Anlegen von Kontakten ist in der Photovate-Schnittstelle
        nicht dokumentiert (Anfrage beim Photovate-Support). Kontakte, die nie übertragen werden sollen, hier auf „nicht übertragen“ setzen.
      </p>
      {data && (
        <p className="small">
          Quelle für neue Kontakte: „{data.sourceName}“{" "}
          {data.source ? <span className="badge ok">in Photovate vorhanden</span> : <span className="badge warn">in Photovate nicht gefunden</span>}
        </p>
      )}
      <div className="stats">
        {WB.map((w) => (
          <button
            key={w.key}
            type="button"
            className={`stat stat-button ${category === w.key ? "active" : ""}`}
            onClick={() => setCategory(category === w.key ? null : w.key)}
            title={w.help}
          >
            <div className="stat-value">{data ? num.format(data.counts[w.key]) : "…"}</div>
            <div className="stat-label">
              <span className={`badge ${w.cls}`}>{w.label}</span>
            </div>
            <div className="hint">{w.help}</div>
          </button>
        ))}
      </div>
      <p className="hint">Auf eine Kachel klicken, um die Kontakte zu sehen und zu bearbeiten.</p>
      {error && <p className="msg error">Fehler: {error}</p>}
      {notice && <p className="msg ok">{notice}</p>}

      {category && (
        <>
          <div className="row filters">
            <input type="search" placeholder="Name, Firma oder E-Mail suchen …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Kontakte suchen" />
          </div>
          <div className="row wrap actionbar">
            <span className="small muted">{selected.size > 0 ? `${num.format(selected.size)} ausgewählt` : loading ? "Lade …" : `${num.format(total)} Kontakte`}</span>
            {category === "excluded" ? (
              <button type="button" className="secondary" disabled={busy || !selected.size} onClick={() => void act("include")}>
                Wieder aufnehmen
              </button>
            ) : category !== "flag_no_consent" ? (
              <button type="button" className="secondary" disabled={busy || !selected.size} onClick={() => void act("exclude")}>
                Nicht übertragen
              </button>
            ) : null}
            <button
              type="button"
              className="secondary danger"
              disabled={busy || !selected.size}
              onClick={() => void act("delete")}
              title="Nur bei uns: Kontakt löschen. Aus Photovate: nur die Einwilligung entfernen."
            >
              Löschen
            </button>
          </div>
          {items.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Alle angezeigten auswählen"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)))}
                      />
                    </th>
                    <th>Name / Firma</th>
                    <th>E-Mail</th>
                    <th>Status bei uns</th>
                    <th>{category === "review" ? "Gefunden in Photovate bei" : category === "excluded" ? "Ausgeschlossen von" : "Herkunft"}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id} className={selected.has(i.id) ? "selected" : ""} onClick={() => toggle(i.id)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label="Auswählen" checked={selected.has(i.id)} onChange={() => toggle(i.id)} />
                      </td>
                      <td>{[i.first_name, i.last_name].filter(Boolean).join(" ") || i.company || "–"}</td>
                      <td className="address">{i.email ?? "–"}</td>
                      <td>
                        <span className={`badge ${i.status === "subscribed" ? "ok" : "neutral"}`}>{CONTACT_STATUS[i.status] ?? i.status}</span>
                      </td>
                      <td className="small">
                        {category === "review"
                          ? (i.matches ?? []).map((m) => m.name || m.photovate_id).join(", ")
                          : category === "excluded"
                            ? `${i.writeback_excluded_by ?? "–"}, ${fmtDate(i.writeback_excluded_at)}`
                            : i.photovate_id
                              ? "Photovate"
                              : i.source === "hubspot"
                                ? "HubSpot"
                                : (i.source ?? "–")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {items.length < total && !loading && (
            <button type="button" className="secondary" onClick={() => void load(category, q, items.length)}>
              Weitere laden
            </button>
          )}
        </>
      )}
    </section>
  );
}
