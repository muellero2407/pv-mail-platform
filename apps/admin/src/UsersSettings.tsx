import { useCallback, useEffect, useState } from "react";
import type { Area, Extra, Level, RoleDef } from "@pv/shared";
import { ApiError, request } from "./api";

interface AdminUser {
  email: string;
  name: string | null;
  role: string;
  active: boolean;
  created_at: string;
  created_by: string | null;
  last_seen_at: string | null;
}

type RoleInfo = RoleDef & { fixed: boolean; users: number };

interface UsersResponse {
  items: AdminUser[];
  setup: boolean;
  me: string;
  roles: RoleInfo[];
  areas: { id: Area; label: string; hint: string }[];
  extras: { id: Extra; label: string }[];
  levels: Record<Level, string>;
  maxRoles: number;
}

const ERR: Record<string, string> = {
  invalid_email: "Bitte eine gültige E-Mail-Adresse eingeben.",
  invalid_role: "Bitte eine Rolle wählen bzw. einen Namen eingeben.",
  user_exists: "Diese Adresse ist schon eingetragen.",
  last_admin: "Es muss mindestens ein aktiver Administrator bleiben.",
  not_found: "Nicht gefunden.",
  name_required: "Bitte einen Namen für die Rolle eingeben.",
  role_name_taken: "Eine Rolle mit diesem Namen gibt es schon.",
  role_fixed: "Die Rolle Administrator lässt sich nicht ändern.",
  too_many_roles: "Es sind schon zu viele Rollen angelegt.",
};

const errText = (e: unknown) => (e instanceof ApiError ? ERR[e.message] ?? e.detail ?? e.message : String(e));
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–");
const path = (email: string) => `/api/admin/users/${encodeURIComponent(email)}`;
const LEVEL_ICON: Record<Level, string> = { none: "–", view: "👁", edit: "✎" };

/** Einstellungen → Benutzer: wer darf was im Cockpit, mit frei anlegbaren Rollen. */
export function UsersSettings() {
  const [data, setData] = useState<UsersResponse | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [form, setForm] = useState({ email: "", name: "", role: "" });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    request<UsersResponse>("/api/admin/users")
      .then((d) => {
        setData(d);
        setForm((f) => (f.role && d.roles.some((r) => r.id === f.role) ? f : { ...f, role: d.roles.find((r) => !r.fixed)?.id ?? "admin" }));
      })
      .catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));
  }, []);
  useEffect(load, [load]);

  const roleName = (id: string) => data?.roles.find((r) => r.id === id)?.name ?? `${id} (gelöscht)`;

  async function add() {
    if (data?.setup) {
      const ok = window.confirm(
        `Mit dem ersten Eintrag wird die Benutzerverwaltung eingeschaltet.\n\nSie selbst (${data.me}) werden automatisch als Administrator eingetragen. Wer danach nicht in der Liste steht, kommt nicht mehr ins Cockpit.\n\nFortfahren?`,
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      await request("/api/admin/users", { method: "POST", body: JSON.stringify(form) });
      setMsg({ kind: "ok", text: `${form.email} als ${roleName(form.role)} eingetragen. Die Person meldet sich mit dieser Adresse an.` });
      setForm({ email: "", name: "", role: form.role });
      load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function update(u: AdminUser, change: Partial<Pick<AdminUser, "role" | "active" | "name">>, text: string) {
    try {
      await request(path(u.email), { method: "PUT", body: JSON.stringify(change) });
      setMsg({ kind: "ok", text });
      load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    }
  }

  async function remove(u: AdminUser) {
    if (!window.confirm(`${u.email} aus der Liste entfernen? Die Person kommt danach nicht mehr ins Cockpit.`)) return;
    try {
      await request(path(u.email), { method: "DELETE" });
      setMsg({ kind: "ok", text: `${u.email} entfernt.` });
      load();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    }
  }

  const editRole = data?.roles.find((r) => r.id === editing) ?? null;

  return (
    <>
      <h1>Benutzer & Rollen</h1>
      <p className="muted">
        Wer das Cockpit nutzen darf und was die Person sieht. Die Anmeldung läuft weiter über Cloudflare Access (Einmal-Code an die E-Mail-Adresse). Jede Änderung wird
        protokolliert.
      </p>

      {data?.setup && (
        <p className="msg warn">
          Die Benutzerverwaltung ist noch nicht eingeschaltet: Zurzeit hat jede Adresse, die Cloudflare Access hereinlässt, vollen Zugriff. Sobald Sie den ersten Benutzer
          eintragen, gilt die Liste – Sie selbst werden dabei automatisch Administrator.
        </p>
      )}

      <section className="card">
        <h2>Benutzer hinzufügen</h2>
        <form
          className="row wrap"
          style={{ alignItems: "center" }}
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@mueller-systems.eu" style={{ maxWidth: 280 }} aria-label="E-Mail-Adresse" />
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name (optional)" maxLength={80} style={{ maxWidth: 200 }} aria-label="Name" />
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} style={{ width: "auto" }} aria-label="Rolle">
            {data?.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button type="submit" disabled={busy || !form.email.trim()}>
            Hinzufügen
          </button>
        </form>
        <p className="hint">
          Nur Adressen, die Cloudflare Access zulässt (zurzeit @mueller-systems.eu), können sich überhaupt anmelden. Das Postfach muss existieren, weil der Anmelde-Code dorthin
          geschickt wird.
        </p>
        {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}

        {!data ? (
          <p>Lade …</p>
        ) : data.items.length === 0 ? (
          <p className="hint">Noch keine Benutzer eingetragen.</p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Benutzer</th>
                  <th>Rolle</th>
                  <th>Status</th>
                  <th>Zuletzt aktiv</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => (
                  <tr key={u.email} style={u.active ? undefined : { opacity: 0.6 }}>
                    <td>
                      <strong>{u.name ?? u.email}</strong>
                      {u.email === data.me && <span className="badge neutral" style={{ marginLeft: 6 }}>Sie</span>}
                      {u.name && <div className="small muted">{u.email}</div>}
                    </td>
                    <td>
                      <select
                        className="small-select"
                        value={u.role}
                        onChange={(e) => void update(u, { role: e.target.value }, `${u.email} hat jetzt die Rolle ${roleName(e.target.value)}.`)}
                        aria-label={`Rolle von ${u.email}`}
                      >
                        {!data.roles.some((r) => r.id === u.role) && <option value={u.role}>{roleName(u.role)} – bitte neu wählen</option>}
                        {data.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{u.active ? <span className="badge ok">aktiv</span> : <span className="badge error">gesperrt</span>}</td>
                    <td className="small">{fmt(u.last_seen_at)}</td>
                    <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                      <button
                        type="button"
                        className="secondary small-button"
                        onClick={() => void update(u, { active: !u.active }, u.active ? `${u.email} gesperrt.` : `${u.email} wieder freigeschaltet.`)}
                      >
                        {u.active ? "Sperren" : "Freischalten"}
                      </button>{" "}
                      <button type="button" className="secondary small-button" onClick={() => void remove(u)}>
                        Entfernen
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data && (
        <section className="card">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0 }}>Rollen</h2>
            <button type="button" onClick={() => setCreating(true)} disabled={data.roles.length - 1 >= data.maxRoles}>
              + Neue Rolle
            </button>
          </div>
          <p className="small muted">
            Je Bereich: <b>– Unsichtbar</b> (nicht im Menü, keine Daten), <b>👁 Ansehen</b> oder <b>✎ Bearbeiten</b>. Dazu Sonderrechte. Klicken Sie auf eine Rolle, um sie
            zu bearbeiten.
          </p>
          <div className="table-wrap">
            <table className="role-matrix">
              <thead>
                <tr>
                  <th />
                  {data.roles.map((r) => (
                    <th key={r.id}>
                      <button type="button" className={`role-head ${editing === r.id ? "active" : ""}`} onClick={() => setEditing(editing === r.id ? null : r.id)} title={r.description}>
                        {r.name}
                        <span className="small muted">
                          {r.users} {r.users === 1 ? "Person" : "Personen"}
                        </span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.areas.map((a) => (
                  <tr key={a.id}>
                    <td title={a.hint}>{a.label}</td>
                    {data.roles.map((r) => (
                      <td key={r.id} className={`lvl lvl-${r.areas[a.id]}`} title={data.levels[r.areas[a.id]]}>
                        {LEVEL_ICON[r.areas[a.id]]}
                      </td>
                    ))}
                  </tr>
                ))}
                {data.extras.map((x) => (
                  <tr key={x.id} className="extra-row">
                    <td>{x.label}</td>
                    {data.roles.map((r) => (
                      <td key={r.id} className={`lvl ${r.extras.includes(x.id) ? "lvl-edit" : "lvl-none"}`}>
                        {r.extras.includes(x.id) ? "✓" : "–"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {creating && (
            <NewRole
              roles={data.roles}
              onClose={() => setCreating(false)}
              onCreated={(id, name) => {
                setCreating(false);
                setEditing(id);
                setMsg({ kind: "ok", text: `Rolle „${name}“ angelegt – jetzt die Bereiche einstellen.` });
                load();
              }}
            />
          )}
          {editRole && (
            <RoleEditor
              key={editRole.id}
              role={editRole}
              data={data}
              onClose={() => setEditing(null)}
              onSaved={(text) => {
                setMsg({ kind: "ok", text });
                load();
              }}
              onDeleted={(text) => {
                setEditing(null);
                setMsg({ kind: "ok", text });
                load();
              }}
            />
          )}
        </section>
      )}
    </>
  );
}

function NewRole({ roles, onClose, onCreated }: { roles: RoleInfo[]; onClose: () => void; onCreated: (id: string, name: string) => void }) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState("viewer");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="role-editor">
      <h3>Neue Rolle</h3>
      <div className="row wrap" style={{ alignItems: "flex-end", gap: 10 }}>
        <label className="field" style={{ margin: 0 }}>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="z. B. Innendienst" autoFocus />
        </label>
        <label className="field" style={{ margin: 0 }}>
          Rechte übernehmen von
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">– nichts (alles unsichtbar) –</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !name.trim()}
          onClick={() => {
            setBusy(true);
            setErr(null);
            request<{ role: RoleDef }>("/api/admin/users/roles", { method: "POST", body: JSON.stringify({ name, from: from || undefined }) })
              .then((r) => onCreated(r.role.id, r.role.name))
              .catch((e: unknown) => {
                setErr(errText(e));
                setBusy(false);
              });
          }}
        >
          Anlegen
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Abbrechen
        </button>
      </div>
      {err && <p className="msg error small">{err}</p>}
    </div>
  );
}

function RoleEditor({
  role,
  data,
  onClose,
  onSaved,
  onDeleted,
}: {
  role: RoleInfo;
  data: UsersResponse;
  onClose: () => void;
  onSaved: (text: string) => void;
  onDeleted: (text: string) => void;
}) {
  const [draft, setDraft] = useState<RoleDef>({ ...role, areas: { ...role.areas }, extras: [...role.extras] });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify({ id: role.id, name: role.name, description: role.description, areas: role.areas, extras: role.extras });
  const fixed = role.fixed;
  const setAll = (level: Level) => setDraft({ ...draft, areas: Object.fromEntries(data.areas.map((a) => [a.id, level])) as Record<Area, Level> });

  const save = () => {
    setBusy(true);
    setErr(null);
    request(`/api/admin/users/roles/${encodeURIComponent(role.id)}`, {
      method: "PUT",
      body: JSON.stringify({ name: draft.name, description: draft.description, areas: draft.areas, extras: draft.extras }),
    })
      .then(() => onSaved(`Rolle „${draft.name}“ gespeichert. Gilt sofort (spätestens beim nächsten Neuladen der Seite).`))
      .catch((e: unknown) => setErr(errText(e)))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    if (!window.confirm(`Rolle „${role.name}“ löschen?`)) return;
    request(`/api/admin/users/roles/${encodeURIComponent(role.id)}`, { method: "DELETE" })
      .then(() => onDeleted(`Rolle „${role.name}“ gelöscht.`))
      .catch((e: unknown) => setErr(errText(e)));
  };

  return (
    <div className="role-editor">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0 }}>Rolle „{role.name}“ {fixed ? "(fest)" : "bearbeiten"}</h3>
        <button type="button" className="secondary small-button" onClick={onClose}>
          Schließen
        </button>
      </div>
      {fixed ? (
        <p className="small muted">{role.description}</p>
      ) : (
        <div className="row wrap" style={{ gap: 10, marginTop: 8 }}>
          <label className="field" style={{ margin: 0, minWidth: 200 }}>
            Name
            <input value={draft.name} maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="field" style={{ margin: 0, flex: 1, minWidth: 260 }}>
            Beschreibung
            <input value={draft.description} maxLength={200} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Wofür ist die Rolle gedacht?" />
          </label>
        </div>
      )}

      {!fixed && (
        <div className="row wrap small" style={{ gap: 6, margin: "10px 0 4px" }}>
          Alle Bereiche:
          {(["none", "view", "edit"] as Level[]).map((l) => (
            <button key={l} type="button" className="secondary small-button" onClick={() => setAll(l)}>
              {data.levels[l]}
            </button>
          ))}
        </div>
      )}
      <div className="role-areas">
        {data.areas.map((a) => (
          <div key={a.id} className="role-area">
            <div>
              <strong>{a.label}</strong>
              <div className="small muted">{a.hint}</div>
            </div>
            <div className="seg" role="radiogroup" aria-label={a.label}>
              {(["none", "view", "edit"] as Level[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={draft.areas[a.id] === l}
                  disabled={fixed}
                  className={draft.areas[a.id] === l ? `on lvl-${l}` : ""}
                  onClick={() => setDraft({ ...draft, areas: { ...draft.areas, [a.id]: l } })}
                >
                  {data.levels[l]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <h4 style={{ margin: "14px 0 6px" }}>Sonderrechte</h4>
      {data.extras.map((x) => (
        <label key={x.id} className="check">
          <input
            type="checkbox"
            disabled={fixed}
            checked={draft.extras.includes(x.id)}
            onChange={(e) => setDraft({ ...draft, extras: e.target.checked ? [...draft.extras, x.id] : draft.extras.filter((y) => y !== x.id) })}
          />
          <span>{x.label}</span>
        </label>
      ))}
      {err && <p className="msg error small">{err}</p>}
      {!fixed && (
        <div className="row" style={{ justifyContent: "space-between", marginTop: 12, gap: 8 }}>
          <button type="button" className="secondary danger" onClick={remove} disabled={role.users > 0} title={role.users > 0 ? "Erst allen Personen eine andere Rolle geben" : undefined}>
            Rolle löschen
          </button>
          <button type="button" disabled={busy || !dirty || !draft.name.trim()} onClick={save}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
        </div>
      )}
    </div>
  );
}
