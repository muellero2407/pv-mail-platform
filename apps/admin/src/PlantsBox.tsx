import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./api";
import { registrationError, unitSummary, uploadRegistration } from "./RegistrationUpload";

interface Unit {
  s?: "b" | "p" | "v";
  d?: string;
  kwp?: number;
  kw?: number;
  kwh?: number;
  mod?: number;
  art?: string;
  ein?: string;
  ori?: string;
  sp?: 1;
  tech?: string;
  kop?: string;
  ort?: string;
}

export interface Plant {
  mastr_nr: string;
  kind: "pv" | "storage";
  plz: string;
  status: "linked" | "suggested";
  source: "manual" | "address" | "operator" | "registration";
  data: Unit;
  data_as_of: string | null;
  updated_by: string;
}

export interface Market {
  pv_units: number;
  pv_kwp: number;
  pv_with_storage: number;
  pv_eeg_ended: number;
  pv_eeg_ending: number;
  pv_new_12m: number;
  sp_units: number;
  sp_kwh: number;
}

interface PlantsData {
  data: { asOf: string; radiusKm: number; originPostalCode: string } | null;
  plants: Plant[];
  market: Market | null;
  plz: string | null;
  operators?: { abr: string; name: string }[];
  attribution: string;
}

const num = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const STATUS: Record<string, string> = { b: "in Betrieb", p: "in Planung", v: "vorübergehend stillgelegt" };
const date = (d?: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE") : "–");

export function eegEnd(d?: string): { year: number; label: string; soon: boolean } | null {
  if (!d) return null;
  const year = Number(d.slice(0, 4)) + 20;
  const now = new Date().getFullYear();
  return { year, label: year < now ? `EEG-Vergütung seit 31.12.${year} ausgelaufen` : `EEG-Vergütung bis 31.12.${year}`, soon: year <= now + 2 };
}

export function describe(p: Pick<Plant, "kind" | "data">): string {
  const u = p.data;
  if (p.kind === "pv") {
    return [
      u.kwp != null ? `${num.format(u.kwp)} kWp` : null,
      u.mod ? `${u.mod} Module` : null,
      u.ori ? `Ausrichtung ${u.ori}` : null,
      u.ein ?? null,
      u.art ?? null,
      u.sp ? "mit Speicher" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return [u.kwh != null ? `${num.format(u.kwh)} kWh nutzbar` : null, u.kw != null ? `${num.format(u.kw)} kW` : null, u.tech ?? null, u.kop ?? null].filter(Boolean).join(" · ");
}

export function marketLine(m: Market): string {
  const rate = m.pv_units ? Math.round((m.pv_with_storage * 100) / m.pv_units) : 0;
  return `${num.format(m.pv_units)} PV-Anlagen (${num.format(m.pv_kwp / 1000)} MWp), ${rate} % mit Speicher, ${num.format(m.pv_eeg_ended + m.pv_eeg_ending)} mit auslaufender EEG-Vergütung, ${num.format(m.pv_new_12m)} neu in 12 Monaten`;
}

/** Kontaktfenster: PV-Anlage/Speicher aus dem Marktstammdatenregister. */
const PLANT_ERRORS: Record<string, string> = {
  invalid_number: "Bitte die MaStR-Nummer der Einheit (SEE…) oder des Betreibers (ABR…) eingeben.",
  unit_not_found: "Diese Nummer gibt es in dieser PLZ nicht. Liegt die Anlage an einer anderen Anschrift? Dann deren PLZ angeben.",
  plz_not_in_data: "Für diese PLZ liegen keine Anlagendaten vor (nur im Umkreis des Firmensitzes).",
  plz_required: "Für diese PLZ liegen keine Anlagendaten vor (nur im Umkreis des Firmensitzes).",
  operator_not_found: "Zu dieser Betreibernummer gibt es keine Anlagen im Datenbestand (nur Umkreis des Firmensitzes).",
  operator_too_many: "Dieser Betreiber hat Anlagen an mehr als 6 Orten – bitte die Anlagen einzeln per SEE-Nummer zuordnen.",
  operator_data_missing: "Das Betreiber-Verzeichnis fehlt noch im Datenbestand.",
};

export function PlantsBox({ contactId }: { contactId: string }) {
  const [data, setData] = useState<PlantsData | null>(null);
  const [nr, setNr] = useState("");
  const [plz, setPlz] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const pdfInput = useRef<HTMLInputElement>(null);

  async function uploadPdf(file: File) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await uploadRegistration(file, contactId);
      setMsg({ kind: "ok", text: `${unitSummary(r.registration)} zugeordnet (${r.registration.see}).` });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: registrationError(e) });
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(
    () =>
      request<PlantsData>(`/api/admin/mastr/contacts/${encodeURIComponent(contactId)}`)
        .then(setData)
        .catch(() => setMsg({ kind: "error", text: "Anlagendaten konnten nicht geladen werden." })),
    [contactId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ kind: "ok", text: ok });
      await load();
      return true;
    } catch (e) {
      const code = (e as { message?: string }).message ?? "";
      setMsg({ kind: "error", text: PLANT_ERRORS[code] ?? "Das hat nicht geklappt." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const base = `/api/admin/mastr/contacts/${encodeURIComponent(contactId)}/plants`;
  const add = () =>
    act(() => request(base, { method: "POST", body: JSON.stringify({ nr, plz: plz.trim() || undefined }) }), nr.trim().toUpperCase().startsWith("ABR") ? "Anlagen des Betreibers zugeordnet." : "Anlage zugeordnet.").then((ok) => {
      if (ok) {
        setNr("");
        setPlz("");
        setAdding(false);
      }
    });

  if (!data) return msg ? <p className="msg error small">{msg.text}</p> : null;
  if (!data.data) return null; // Register-Daten noch nicht eingespielt
  const linked = data.plants.filter((p) => p.status === "linked");
  const suggested = data.plants.filter((p) => p.status === "suggested");

  return (
    <>
      <h3 className="contact-section">PV-Anlage (Marktstammdatenregister)</h3>
      {!!data.operators?.length && (
        <p className="small muted">
          Anlagenbetreiber: {data.operators.map((o) => `${o.name} (${o.abr})`).join(", ")} – zugeordnet unter Einstellungen → PV-Anlagen
        </p>
      )}
      {linked.length === 0 && suggested.length === 0 && <p className="small muted">Keine Anlage zugeordnet.</p>}
      {linked.length > 0 && (
        <ul className="plain plant-list">
          {linked.map((p) => {
            const eeg = p.kind === "pv" ? eegEnd(p.data.d) : null;
            return (
              <li key={p.mastr_nr}>
                <strong>{p.kind === "pv" ? "PV-Anlage" : "Batteriespeicher"}</strong> {describe(p)}
                <div className="small muted">
                  {STATUS[p.data.s ?? ""] ?? ""}
                  {p.data.d && ` seit ${date(p.data.d)}`}
                  {eeg && <span className={eeg.soon ? "eeg-soon" : ""}> · {eeg.label}</span>} · {p.mastr_nr}
                  {p.source === "address"
                    ? " · aus Adressabgleich"
                    : p.source === "operator"
                      ? " · über Betreibernummer"
                      : p.source === "registration"
                        ? " · aus Registrierungsbestätigung"
                        : ""}
                  {" · "}
                  <button type="button" className="linklike" disabled={busy} onClick={() => void act(() => request(`${base}/${p.mastr_nr}`, { method: "DELETE" }))}>
                    entfernen
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {suggested.length > 0 && (
        <div className="msg warn small">
          An dieser Anschrift im Register gemeldet – gehört das zu diesem Kontakt?
          <ul className="plain plant-list">
            {suggested.map((p) => (
              <li key={p.mastr_nr}>
                <strong>{p.kind === "pv" ? "PV-Anlage" : "Batteriespeicher"}</strong> {describe(p)} <span className="muted">({p.data.d ? `seit ${date(p.data.d)}` : STATUS[p.data.s ?? ""]})</span>{" "}
                <button type="button" className="linklike" disabled={busy} onClick={() => void act(() => request(`${base}/${p.mastr_nr}`, { method: "PUT", body: JSON.stringify({ status: "linked" }) }))}>
                  Übernehmen
                </button>
                {" · "}
                <button type="button" className="linklike" disabled={busy} onClick={() => void act(() => request(`${base}/${p.mastr_nr}`, { method: "PUT", body: JSON.stringify({ status: "rejected" }) }))}>
                  Nicht zugehörig
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {adding ? (
        <form
          className="row plant-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input value={nr} onChange={(e) => setNr(e.target.value)} placeholder="SEE… (Einheit) oder ABR… (Betreiber)" aria-label="MaStR-Nummer der Einheit oder des Betreibers" autoFocus />
          <input value={plz} onChange={(e) => setPlz(e.target.value)} placeholder={`PLZ der Anlage${data.plz ? ` (sonst ${data.plz})` : ""}`} inputMode="numeric" maxLength={5} aria-label="PLZ der Anlage" />
          <button type="submit" disabled={busy || !nr.trim()}>
            Zuordnen
          </button>
          <button type="button" className="secondary" onClick={() => setAdding(false)}>
            Abbrechen
          </button>
        </form>
      ) : (
        <p className="small">
          <button
            type="button"
            className="linklike"
            title="Einheit (SEE…) aus der Registrierungsbestätigung bzw. Netzanmeldung – oder Betreibernummer (ABR…): dann werden alle Anlagen dieses Betreibers zugeordnet, auch Kleinanlagen ohne Anschrift."
            onClick={() => setAdding(true)}
          >
            Anlage per MaStR-Nummer zuordnen
          </button>
          {" · "}
          <button type="button" className="linklike" disabled={busy} title="Registrierungsbestätigung der Bundesnetzagentur als PDF – die Anlage wird diesem Kontakt zugeordnet." onClick={() => pdfInput.current?.click()}>
            Registrierungsbestätigung (PDF) hochladen
          </button>
          <input
            ref={pdfInput}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void uploadPdf(f);
            }}
          />
        </p>
      )}
      {msg && <p className={`msg ${msg.kind} small`}>{msg.text}</p>}
    </>
  );
}
