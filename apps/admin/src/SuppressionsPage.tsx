import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Suppression, type SuppressionReason } from "./api";

const REASON_LABELS: Record<SuppressionReason, string> = {
  hard_bounce: "Unzustellbar (Hardbounce)",
  complaint: "Spam-Beschwerde",
  unsubscribe: "Abgemeldet",
  manual: "Manuell gesperrt",
};

const REASON_CLASS: Record<SuppressionReason, string> = {
  hard_bounce: "warn",
  complaint: "error",
  unsubscribe: "neutral",
  manual: "neutral",
};

const dateFmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });

export function SuppressionsPage() {
  const [q, setQ] = useState("");
  const [reason, setReason] = useState("");
  const [items, setItems] = useState<Suppression[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (offset = 0) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listSuppressions({ q: q.trim(), reason, offset });
        setItems((prev) => (offset === 0 ? res.items : [...prev, ...res.items]));
        setTotal(res.total);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [q, reason],
  );

  // Suche mit kurzer Verzögerung, damit nicht jeder Tastendruck eine Anfrage auslöst.
  useEffect(() => {
    const t = setTimeout(() => void load(0), 250);
    return () => clearTimeout(t);
  }, [load]);

  async function release(item: Suppression) {
    const ok = window.confirm(
      item.own && !["hard_bounce", "manual"].includes(item.reason)
        ? `Deine eigene Adresse ${item.address} wieder freigeben?\n\n` +
            "Damit nimmst du deine Abmeldung zurück. Das wird mit deinem Namen protokolliert."
        : `${item.address} wirklich aus der Sperrliste entfernen?\n\n` +
            "Nur tun, wenn die Adresse nachweislich wieder funktioniert (z. B. Postfach war voll oder Tippfehler korrigiert). " +
            "Wiederholte Bounces schaden dem Ruf beim Mailversand.\n\n" +
            "Newsletter erhält der Kontakt trotzdem nur, wenn er angemeldet ist.",
    );
    if (!ok) return;
    setNotice(null);
    setError(null);
    try {
      await api.releaseSuppression(item.id);
      setNotice(item.own ? `${item.address} ist wieder aktiv.` : `${item.address} wurde freigegeben.`);
      await load(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <h1>Sperrliste</h1>
      <p className="muted">
        An diese Adressen verschickt die Plattform keine E-Mails – weder Newsletter noch Automationen noch Testmails.
      </p>

      <AddSuppressionCard
        onAdded={(address) => {
          setNotice(`${address} wurde gesperrt.`);
          void load(0);
        }}
      />

      <section className="card">
        <div className="row filters">
          <input
            type="search"
            placeholder="Adresse suchen …"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Adresse suchen"
          />
          <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Grund">
            <option value="">Alle Gründe</option>
            {Object.entries(REASON_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        {notice && <p className="msg ok">{notice}</p>}
        {error && <p className="msg error">Fehler: {error}</p>}

        <p className="hint">{loading ? "Lade …" : `${total} ${total === 1 ? "Eintrag" : "Einträge"}`}</p>

        {items.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Adresse</th>
                  <th>Grund</th>
                  <th>Seit</th>
                  <th>Hinweis</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="address">
                      {item.address}
                      {item.own && <span className="badge neutral own">du</span>}
                    </td>
                    <td>
                      <span className={`badge ${REASON_CLASS[item.reason]}`}>{REASON_LABELS[item.reason] ?? item.reason}</span>
                    </td>
                    <td className="nowrap">{dateFmt.format(new Date(item.created_at))}</td>
                    <td className="muted small">
                      {item.details.note ?? ""}
                      {item.details.by ? ` (${item.details.by})` : ""}
                    </td>
                    <td className="nowrap">
                      {item.releasable ? (
                        <button type="button" className="secondary" onClick={() => void release(item)}>
                          {item.own ? "Reaktivieren" : "Freigeben"}
                        </button>
                      ) : (
                        <span
                          className="muted small"
                          title="Abmeldungen und Spam-Beschwerden dürfen nur durch eine neue Einwilligung des Empfängers aufgehoben werden."
                        >
                          gesperrt (DSGVO)
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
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
    </>
  );
}

function AddSuppressionCard({ onAdded }: { onAdded: (address: string) => void }) {
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addSuppression(address.trim(), note.trim());
      onAdded(address.trim().toLowerCase());
      setAddress("");
      setNote("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg === "already_suppressed" ? "Diese Adresse steht bereits auf der Sperrliste." : msg === "invalid_email" ? "Keine gültige E-Mail-Adresse." : msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Adresse sperren</h2>
      <form onSubmit={submit} className="row wrap">
        <input type="email" required placeholder="name@beispiel.de" value={address} onChange={(e) => setAddress(e.target.value)} aria-label="E-Mail-Adresse" />
        <input placeholder="Hinweis (optional), z. B. „Wunsch am Telefon“" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-label="Hinweis" />
        <button type="submit" disabled={busy}>{busy ? "Sperre …" : "Sperren"}</button>
      </form>
      {error && <p className="msg error">{error}</p>}
    </section>
  );
}
