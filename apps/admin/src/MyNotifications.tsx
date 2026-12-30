import { useEffect, useState } from "react";
import { WA_MESSAGE_MAIL_GAP_MIN, type UserPrefs } from "@pv/shared";
import { request } from "./api";

/** Einstellungen → Meine Benachrichtigungen: jede Person entscheidet selbst, welche Mails sie bekommt. */
export function MyNotifications() {
  const [email, setEmail] = useState("");
  const [prefs, setPrefs] = useState<UserPrefs | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    request<{ email: string; prefs: UserPrefs }>("/api/admin/me/preferences")
      .then((r) => {
        setEmail(r.email);
        setPrefs(r.prefs);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const change = async (patch: Partial<UserPrefs>) => {
    if (!prefs) return;
    const before = prefs;
    setPrefs({ ...prefs, ...patch });
    setError(null);
    try {
      const r = await request<{ prefs: UserPrefs }>("/api/admin/me/preferences", { method: "PUT", body: JSON.stringify(patch) });
      setPrefs(r.prefs);
      setSaved(new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }));
    } catch (e) {
      setPrefs(before);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <h1>Meine Benachrichtigungen</h1>
      <p className="muted">
        Diese Einstellungen gelten nur für Sie{email ? ` (${email})` : ""}. Jede Person im Team stellt sie für sich selbst ein.
      </p>
      {error && <p className="error">{error}</p>}
      {prefs && (
        <section className="card">
          <h2>WhatsApp</h2>
          <label className="check">
            <input type="checkbox" checked={prefs.waAssignedMail} onChange={(e) => void change({ waAssignedMail: e.target.checked })} />
            <span>
              <strong>Mail, wenn mir ein Gespräch zugewiesen wird</strong>
              <br />
              <span className="hint">Kommt nicht, wenn Sie sich ein Gespräch selbst zuweisen.</span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={prefs.waMessageMail} onChange={(e) => void change({ waMessageMail: e.target.checked })} />
            <span>
              <strong>Mail bei neuer Nachricht in meinen Gesprächen</strong>
              <br />
              <span className="hint">
                Nur für Gespräche, die Ihnen zugewiesen sind. Höchstens eine Mail je Gespräch alle {WA_MESSAGE_MAIL_GAP_MIN} Minuten. Haben Sie das Gespräch
                gerade offen und die Nachricht innerhalb einer Minute gesehen, kommt keine Mail.
              </span>
            </span>
          </label>
          {saved && <p className="hint" style={{ marginTop: 12 }}>✓ gespeichert {saved}</p>}
        </section>
      )}
    </>
  );
}
