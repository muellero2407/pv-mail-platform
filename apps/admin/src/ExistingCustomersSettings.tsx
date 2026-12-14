import { useEffect, useState } from "react";
import type { ExistingCustomerSettings } from "@pv/shared";
import { request } from "./api";

interface Data {
  settings: ExistingCustomerSettings;
  counts: { marked: number; markedActive: number; toMark: number; subscribedCustomers: number };
  notice: string;
}

const num = new Intl.NumberFormat("de-DE");
const fmt = (s: string) => new Date(s).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });

/** Einstellungen → Bestandskunden (§ 7 Abs. 3 UWG). */
export function ExistingCustomersSettings() {
  const [data, setData] = useState<Data | null>(null);
  const [evidence, setEvidence] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function load() {
    try {
      const d = await request<Data>("/api/admin/existing-customers");
      setData(d);
      setEvidence(d.settings.evidence);
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function mark() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ marked: number; settings: ExistingCustomerSettings; counts: Data["counts"] }>("/api/admin/existing-customers/mark", {
        method: "POST",
        body: JSON.stringify({ evidence, confirm: true }),
      });
      setData((d) => (d ? { ...d, settings: r.settings, counts: r.counts } : d));
      setConfirm(false);
      setMsg({ kind: "ok", text: `${num.format(r.marked)} Kunden gekennzeichnet.` });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function unmark() {
    if (!window.confirm("Kennzeichnung „Bestandskunde“ bei ALLEN Kontakten entfernen? Newsletter mit „auch an Bestandskunden“ erreichen sie dann nicht mehr.")) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await request<{ removed: number; counts: Data["counts"] }>("/api/admin/existing-customers/unmark", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      setData((d) => (d ? { ...d, counts: r.counts } : d));
      setMsg({ kind: "ok", text: `Kennzeichnung bei ${num.format(r.removed)} Kontakten entfernt.` });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!data) return msg ? <p className={msg.kind}>{msg.text}</p> : <p className="muted">Lädt …</p>;
  const c = data.counts;
  const evidenceOk = evidence.trim().length >= 10;

  return (
    <>
      <h1>Bestandskunden</h1>
      <p className="muted">
        Kunden dürfen ohne Newsletter-Einwilligung Werbung per E-Mail für <strong>eigene, ähnliche Angebote</strong> bekommen (§ 7 Abs. 3 UWG),
        wenn ihre Adresse beim Kauf erhoben wurde, sie dabei auf ihr Widerspruchsrecht hingewiesen wurden, sie nicht widersprochen haben und{" "}
        <strong>jede Mail den Hinweis wiederholt</strong>. Das ist keine Einwilligung: Die Kontakte bleiben „ohne Einwilligung“ und werden
        nur gesondert gekennzeichnet.
      </p>

      <section className="card">
        <h2>Stand</h2>
        <ul>
          <li>
            <strong>{num.format(c.markedActive)}</strong> gekennzeichnete Bestandskunden erreichbar
            {c.marked > c.markedActive && <span className="muted"> ({num.format(c.marked - c.markedActive)} weitere inzwischen abgemeldet, gesperrt oder kein Kunde mehr)</span>}
          </li>
          <li>
            <strong>{num.format(c.toMark)}</strong> Kunden noch nicht gekennzeichnet
          </li>
          <li>
            <strong>{num.format(c.subscribedCustomers)}</strong> Kunden sind ohnehin Abonnenten (brauchen keine Kennzeichnung)
          </li>
        </ul>
        {data.settings.markedAt && (
          <p className="hint">
            Zuletzt gekennzeichnet am {fmt(data.settings.markedAt)}
            {data.settings.markedBy ? ` von ${data.settings.markedBy}` : ""}. Nachweis: „{data.settings.evidence}“
          </p>
        )}
      </section>

      <section className="card">
        <h2>Kunden kennzeichnen</h2>
        <p className="hint">
          Gekennzeichnet werden Kontakte, die in Photovate als <strong>Kunde</strong> geführt sind, eine E-Mail-Adresse haben, nicht auf der
          Sperrliste stehen und sich nie abgemeldet haben (auch keine Bounces oder Beschwerden). Ansprechpartner, Hersteller und reine
          Interessenten werden nicht gekennzeichnet. Neue Kunden kommen nicht automatisch dazu – einfach später erneut kennzeichnen.
        </p>
        <label style={{ display: "block", marginTop: 8 }}>
          Nachweis (wo wurde auf das Widerspruchsrecht hingewiesen?)
          <textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} rows={2} style={{ display: "block", width: "100%" }} maxLength={500} />
        </label>
        <label className="check-inline" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          Ich bestätige: Diese Kunden wurden beim Erheben der E-Mail-Adresse auf ihr Widerspruchsrecht hingewiesen.
        </label>
        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button type="button" onClick={() => void mark()} disabled={busy || !confirm || !evidenceOk || c.toMark === 0}>
            {c.toMark === 0 ? "Alle Kunden sind gekennzeichnet" : `${num.format(c.toMark)} Kunden kennzeichnen`}
          </button>
          {c.marked > 0 && (
            <button type="button" className="secondary" onClick={() => void unmark()} disabled={busy}>
              Kennzeichnung bei allen entfernen
            </button>
          )}
        </div>
        {msg && <p className={`msg ${msg.kind}`}>{msg.text}</p>}
      </section>

      <section className="card">
        <h2>So wird versendet</h2>
        <ul>
          <li>
            Im Newsletter-Editor unter <strong>Empfänger</strong> das Häkchen „Auch an Bestandskunden“ setzen. Ohne Häkchen gehen Newsletter wie
            bisher nur an Abonnenten.
          </li>
          <li>Nur Werbung für eigene, ähnliche Angebote: PV, Speicher, Wallbox, Wärmepumpe, Wartung & Service. Keine Fremdwerbung.</li>
          <li>Wer sich abmeldet, bekommt keine Werbe-Mails mehr – wie bei Abonnenten. Automationen schreiben Bestandskunden nicht an.</li>
          <li>
            Bestandskunden bekommen vor dem Abmeldelink automatisch diesen Hinweis:
            <blockquote className="hint" style={{ margin: "6px 0 0", paddingLeft: 10, borderLeft: "3px solid #ccc" }}>
              {data.notice}
            </blockquote>
          </li>
        </ul>
      </section>
    </>
  );
}
