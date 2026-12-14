import { CRM_TASK_PRIORITY_LABEL, CRM_WRITE_KIND_LABEL, type CrmTaskPriority } from "@pv/shared";
import { useCallback, useEffect, useState } from "react";
import { crmWriteApi, type CrmWriteContactInfo, type CrmWriteEntry } from "./api";
import { WRITE_STATUS_LABEL, writeOutcome } from "./CrmWriteCard";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const time = (iso: string) => new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });

/** Kontaktfenster: Notiz/Aufgabe in Photovate anlegen, Newsletter-Haken angleichen (schlank: Formulare erst auf Klick). */
export function CrmActionsBox({ contactId }: { contactId: string }) {
  const [info, setInfo] = useState<CrmWriteContactInfo | null>(null);
  const [open, setOpen] = useState<"note" | "task" | null>(null);
  const [text, setText] = useState("");
  const [task, setTask] = useState({ title: "", description: "", dueDays: 1, priority: "medium" as CrmTaskPriority, assignedTo: "" });
  const [employees, setEmployees] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    crmWriteApi
      .contact(contactId)
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [contactId]);
  useEffect(load, [load]);

  useEffect(() => {
    if (open !== "task" || employees) return;
    crmWriteApi
      .employees()
      .then((r) => setEmployees(r.employees))
      .catch(() => setEmployees([]));
  }, [open, employees]);

  if (!info || !info.configured) return null;

  async function submit(fn: () => Promise<{ write?: CrmWriteEntry }>) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      if (r.write) setMsg({ kind: r.write.status === "done" ? "ok" : "error", text: writeOutcome(r.write) });
      if (r.write?.status === "done") {
        setOpen(null);
        setText("");
        setTask((t) => ({ ...t, title: "", description: "" }));
      }
      load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const flagMismatch = info.flag.target !== null && info.flag.target !== info.flag.current;
  const where = info.target === "contact" ? "Kontakt in Photovate" : info.target === "lead" ? "nur als Photovate-Lead (Notizen gehen an den Lead)" : null;

  return (
    <div className="crm-actions">
      <div className="row wrap" style={{ alignItems: "center" }}>
        <strong>Photovate</strong>
        <span className="small muted">{where ?? "nicht in Photovate – Aufgaben gehen trotzdem (mit Kontaktdaten in der Beschreibung)"}</span>
        <span style={{ flex: 1 }} />
        {where && (
          <button type="button" className="secondary small-button" onClick={() => setOpen(open === "note" ? null : "note")}>
            Notiz …
          </button>
        )}
        <button type="button" className="secondary small-button" onClick={() => setOpen(open === "task" ? null : "task")}>
          Aufgabe …
        </button>
        {flagMismatch && (
          <button
            type="button"
            className="secondary small-button"
            disabled={busy}
            title="Haken „Newsletter“ in Photovate an den Status hier angleichen"
            onClick={() =>
              window.confirm(`Haken „Newsletter“ in Photovate jetzt ${info.flag.target ? "setzen" : "entfernen"}?`) && void submit(() => crmWriteApi.syncFlag(contactId))
            }
          >
            Haken {info.flag.target ? "setzen" : "entfernen"}
          </button>
        )}
      </div>

      {open === "note" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void submit(() => crmWriteApi.note(contactId, text));
          }}
        >
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder="Notiz für Photovate …" autoFocus />
          <div className="row">
            <button type="submit" disabled={busy || !text.trim()}>
              In Photovate speichern
            </button>
          </div>
        </form>
      )}

      {open === "task" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (task.title.trim()) void submit(() => crmWriteApi.task(contactId, task));
          }}
        >
          <input value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} maxLength={200} placeholder="Titel, z. B. Rückruf wegen Angebot" autoFocus />
          <textarea rows={2} value={task.description} onChange={(e) => setTask({ ...task, description: e.target.value })} maxLength={4000} placeholder="Beschreibung (optional)" />
          <div className="row wrap" style={{ alignItems: "center" }}>
            <label className="check-inline">
              fällig in
              <select value={task.dueDays} onChange={(e) => setTask({ ...task, dueDays: Number(e.target.value) })}>
                {[0, 1, 2, 3, 5, 10].map((d) => (
                  <option key={d} value={d}>
                    {d === 0 ? "heute" : `${d} Werktag${d > 1 ? "en" : ""}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="check-inline">
              Priorität
              <select value={task.priority} onChange={(e) => setTask({ ...task, priority: e.target.value as CrmTaskPriority })}>
                {(Object.keys(CRM_TASK_PRIORITY_LABEL) as CrmTaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {CRM_TASK_PRIORITY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="check-inline">
              für
              <select value={task.assignedTo} onChange={(e) => setTask({ ...task, assignedTo: e.target.value })}>
                <option value="">– niemand –</option>
                {(employees ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy || !task.title.trim()}>
              In Photovate anlegen
            </button>
          </div>
        </form>
      )}

      {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      {info.writes.length > 0 && (
        <ul className="small muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {info.writes.slice(0, 3).map((w) => (
            <li key={w.id}>
              {time(w.created_at)} · {CRM_WRITE_KIND_LABEL[w.kind]} · {WRITE_STATUS_LABEL[w.status]}
              {w.last_error ? ` – ${w.last_error}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
