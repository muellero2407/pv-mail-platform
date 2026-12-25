import { useCallback, useEffect, useState } from "react";
import { PERMISSIONS, ROLE_LABELS, type Permission, type Role } from "@pv/shared";
import { ApiError, request } from "./api";

interface AdminUser {
  email: string;
  name: string | null;
  role: Role;
  active: boolean;
  created_at: string;
  created_by: string | null;
  last_seen_at: string | null;
}

interface UsersResponse {
  items: AdminUser[];
  setup: boolean;
  me: string;
  roles: { id: Role; label: string; description: string; permissions: Permission[] }[];
  permissions: Record<Permission, string>;
}

const ERR: Record<string, string> = {
  invalid_email: "Bitte eine gültige E-Mail-Adresse eingeben.",
  invalid_role: "Bitte eine Rolle wählen.",
  user_exists: "Diese Adresse ist schon eingetragen.",
  last_admin: "Es muss mindestens ein aktiver Administrator bleiben.",
  not_found: "Benutzer nicht gefunden.",
};

const errText = (e: unknown) => (e instanceof ApiError ? ERR[e.message] ?? e.detail ?? e.message : String(e));
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–");
const path = (email: string) => `/api/admin/users/${encodeURIComponent(email)}`;

/** Einstellungen → Benutzer: wer darf was im Cockpit. */
export function UsersSettings() {
  const [data, setData] = useState<UsersResponse | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [form, setForm] = useState({ email: "", name: "", role: "marketing" as Role });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    request<UsersResponse>("/api/admin/users")
      .then(setData)
      .catch((e: unknown) => setMsg({ kind: "error", text: errText(e) }));
  }, []);
  useEffect(load, [load]);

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
      setMsg({ kind: "ok", text: `${form.email} als ${ROLE_LABELS[form.role]} eingetragen. Die Person meldet sich mit dieser Adresse an.` });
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

  return (
    <>
      <h1>Benutzer</h1>
      <p className="muted">
        Wer das Cockpit nutzen darf und mit welchen Rechten. Die Anmeldung läuft weiter über Cloudflare Access (Einmal-Code an die E-Mail-Adresse); hier legen Sie fest, was
        die Person danach darf. Jede Änderung wird protokolliert.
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
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} style={{ width: "auto" }} aria-label="Rolle">
            {data?.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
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
                        onChange={(e) => void update(u, { role: e.target.value as Role }, `${u.email} ist jetzt ${ROLE_LABELS[e.target.value as Role]}.`)}
                        aria-label={`Rolle von ${u.email}`}
                      >
                        {data.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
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
          <h2>Was die Rollen dürfen</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th />
                  {data.roles.map((r) => (
                    <th key={r.id} style={{ textAlign: "center" }}>
                      {r.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSIONS.map((p) => (
                  <tr key={p}>
                    <td>{data.permissions[p]}</td>
                    {data.roles.map((r) => (
                      <td key={r.id} style={{ textAlign: "center" }}>
                        {r.permissions.includes(p) ? "✓" : <span className="muted">–</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="small muted">
            {data.roles.map((r) => (
              <li key={r.id}>
                <strong>{r.label}:</strong> {r.description}
              </li>
            ))}
          </ul>
          <p className="hint">
            Systemeinstellungen = Photovate, Importe, Lead-Scoring, Eigene Felder, Bestandskunden, Website-Besuche, Werbekonten, Auswertung, Kontakte löschen und Sperren aufheben.
          </p>
        </section>
      )}
    </>
  );
}
