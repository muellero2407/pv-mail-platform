import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "./api";

export interface TagItem {
  id: string;
  name: string;
  contacts: number;
}

export const tagsApi = {
  list: () => request<{ items: TagItem[] }>("/api/admin/tags"),
};

const ERR: Record<string, string> = {
  invalid_name: "Bitte einen Namen mit mindestens 2 Zeichen eingeben (Interessen werden unter Einstellungen → Interessen gepflegt).",
  duplicate: "Dieses Merkmal gibt es schon.",
  in_use: "Das Merkmal wird noch in einer Automation verwendet.",
};

/** Einstellungen → Merkmale: feste Liste, aus der Automationen wählen. */
export function TagsSettings() {
  const [items, setItems] = useState<TagItem[] | null>(null);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(() => {
    tagsApi
      .list()
      .then((r) => setItems(r.items))
      .catch(() => setMsg({ kind: "error", text: "Merkmale konnten nicht geladen werden." }));
  }, []);
  useEffect(load, [load]);

  const fail = (e: unknown) => {
    const code = e instanceof ApiError ? e.message : String(e);
    setMsg({ kind: "error", text: ERR[code] ?? code });
  };

  async function add() {
    setBusy(true);
    try {
      const r = await request<{ name: string }>("/api/admin/tags", { method: "POST", body: JSON.stringify({ name }) });
      setName("");
      setMsg({ kind: "ok", text: `„${r.name}“ angelegt.` });
      load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function rename(t: TagItem, newName: string, merge = false): Promise<void> {
    const res = await fetch(`/api/admin/tags/${encodeURIComponent(t.id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newName, merge }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; existing?: { name: string }; merged?: boolean; name?: string };
    if (res.status === 409 && body.error === "exists") {
      const ok = window.confirm(
        `Das Merkmal „${body.existing?.name}“ gibt es schon.\n\n„${t.name}“ damit zusammenführen? Alle ${t.contacts} Kontakte bekommen dann „${body.existing?.name}“, und Automationen werden angepasst. „${t.name}“ verschwindet.`,
      );
      if (ok) return rename(t, newName, true);
      return;
    }
    if (!res.ok) {
      setMsg({ kind: "error", text: ERR[body.error ?? ""] ?? body.error ?? "Fehler" });
      return;
    }
    setEditing(null);
    setMsg({ kind: "ok", text: body.merged ? `Zusammengeführt mit „${body.name}“.` : `Umbenannt in „${body.name}“ (auch in Automationen).` });
    load();
  }

  async function remove(t: TagItem) {
    if (!window.confirm(`Merkmal „${t.name}“ löschen?${t.contacts ? ` ${t.contacts} Kontakt(e) verlieren es.` : ""}`)) return;
    const res = await fetch(`/api/admin/tags/${encodeURIComponent(t.id)}`, { method: "DELETE" });
    const body = (await res.json().catch(() => ({}))) as { error?: string; automations?: string[] };
    if (res.status === 409) setMsg({ kind: "error", text: `Noch in Verwendung: ${body.automations?.join(", ")}. Erst dort entfernen.` });
    else if (!res.ok) setMsg({ kind: "error", text: body.error ?? "Fehler" });
    else {
      setMsg({ kind: "ok", text: `„${t.name}“ gelöscht.` });
      load();
    }
  }

  return (
    <>
      <h1>Merkmale</h1>
      <p className="muted">
        Eigene Merkmale für Kontakte, z. B. „Rückruf gewünscht“ oder „Bestandskunde Speicher“. Automationen können nur Merkmale aus dieser Liste setzen oder entfernen – so
        entstehen keine Schreibvarianten. In Zielgruppen und Bedingungen unter „Eigenes Merkmal“ auswählbar. Interessen aus Klicks pflegen Sie unter{" "}
        <a href="#/einstellungen/interessen">Interessen</a>.
      </p>
      <section className="card">
        <form
          className="row wrap"
          style={{ alignItems: "center" }}
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Neues Merkmal, z. B. Rückruf gewünscht" style={{ maxWidth: 360 }} />
          <button type="submit" disabled={busy || name.trim().length < 2}>
            Hinzufügen
          </button>
        </form>
        {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
        {!items ? (
          <p>Lade …</p>
        ) : items.length === 0 ? (
          <p className="hint">Noch keine Merkmale.</p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Merkmal</th>
                  <th className="num">Kontakte</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <td>
                      {editing?.id === t.id ? (
                        <form
                          className="row"
                          style={{ alignItems: "center", gap: 6 }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void rename(t, editing.name);
                          }}
                        >
                          <input value={editing.name} onChange={(e) => setEditing({ id: t.id, name: e.target.value })} maxLength={60} autoFocus />
                          <button type="submit" className="small-button">
                            Speichern
                          </button>
                          <button type="button" className="secondary small-button" onClick={() => setEditing(null)}>
                            Abbrechen
                          </button>
                        </form>
                      ) : (
                        t.name
                      )}
                    </td>
                    <td className="num">{t.contacts.toLocaleString("de-DE")}</td>
                    <td className="nowrap" style={{ textAlign: "right" }}>
                      {editing?.id !== t.id && (
                        <>
                          <button type="button" className="secondary small-button" onClick={() => setEditing({ id: t.id, name: t.name })}>
                            Umbenennen
                          </button>{" "}
                          <button type="button" className="secondary small-button danger" onClick={() => void remove(t)}>
                            Löschen
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          Doppelte oder falsch geschriebene Merkmale aufräumen: „Umbenennen“ auf den richtigen Namen – dann werden beide zusammengeführt (Kontakte und Automationen werden
          angepasst).
        </p>
      </section>
    </>
  );
}
