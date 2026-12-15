import { useState } from "react";
import { PLACEHOLDERS, placeholderToken, type PlaceholderGroup } from "@pv/shared";

const GROUPS: PlaceholderGroup[] = ["Person", "Kontakt & Anschrift", "PV-Anlage", "Region"];

/** Einstellungen → Platzhalter: Übersicht aller Platzhalter zum Nachschlagen und Kopieren. */
export function PlaceholdersSettings() {
  const [copied, setCopied] = useState("");
  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(token);
      setTimeout(() => setCopied((c) => (c === token ? "" : c)), 1500);
    } catch {
      window.prompt("Zum Kopieren markieren:", token);
    }
  };

  return (
    <>
      <h1>Platzhalter</h1>
      <p className="muted">
        Platzhalter werden beim Versand durch die Angaben des jeweiligen Empfängers ersetzt. Sie funktionieren in Newslettern und Automations-Mails (Text, Überschriften,
        Buttons, Betreff, Vorschautext), in Benachrichtigungen ans Team sowie in Photovate-Notizen und -Aufgaben aus Automationen. Im Editor fügen Sie sie über
        „{"{ }"} Platzhalter“ in der Textleiste bzw. neben dem Betreff ein. Zusätzlich gibt es für jedes gepflegte{" "}
        <a href="#/einstellungen/felder">eigene Feld</a> einen Platzhalter (Name steht dort in der Liste).
      </p>
      <div className="card">
        <h3>So funktioniert der Ersatztext</h3>
        <p>
          Fehlt eine Angabe beim Kontakt, bleibt die Stelle leer – außer Sie geben nach einem senkrechten Strich einen Ersatztext an:
          <br />
          <code>{"{{briefanrede|Sehr geehrte Damen und Herren}}"}</code> → „Sehr geehrte Frau Musterfrau“ bzw. „Sehr geehrte Damen und Herren“
          <br />
          <code>{"{{speicher_kwh|noch ohne Speicher}}"}</code> → „10 kWh“ bzw. „noch ohne Speicher“
        </p>
        <p className="hint">
          Groß-/Kleinschreibung des Namens ist egal. Ein falsch geschriebener Platzhalter bleibt unverändert in der Mail stehen – der Editor warnt davor. Testmails
          verwenden die Angaben des Kontakts mit der Test-Adresse (sonst bleiben sie leer); die Vorschau zeigt Beispielwerte.
        </p>
      </div>
      {GROUPS.map((g) => (
        <div className="card" key={g}>
          <h3>{g}</h3>
          <table className="table">
            <thead>
              <tr>
                <th>Platzhalter</th>
                <th>Bedeutung</th>
                <th>Beispiel</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {PLACEHOLDERS.filter((p) => p.group === g).map((p) => {
                const token = placeholderToken(p);
                return (
                  <tr key={p.key}>
                    <td>
                      <code>{token}</code>
                    </td>
                    <td>
                      <strong>{p.label}</strong>
                      <div className="hint">{p.hint}</div>
                    </td>
                    <td>{p.example}</td>
                    <td>
                      <button type="button" className="linklike" onClick={() => copy(token)}>
                        {copied === token ? "kopiert ✓" : "kopieren"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      <div className="card">
        <h3>Hinweise zu den Daten</h3>
        <ul>
          <li>
            <strong>Anrede und Titel</strong> kommen aus Photovate (bei Kontakten, die nur bei uns sind, z. B. aus Anfragen, fehlen sie → Ersatztext verwenden). Bitte
            in Photovate prüfen, ob die Anrede gepflegt ist – ein falsches „Herr“ wirkt schlechter als „Sehr geehrte Damen und Herren“.
          </li>
          <li>
            <strong>PV-Anlage</strong> ist nur gefüllt, wenn dem Kontakt eine Anlage aus dem Marktstammdatenregister zugeordnet ist (Kontaktfenster → PV-Anlagen).
          </li>
          <li>
            <strong>Netzbetreiber, Landkreis, Entfernung</strong> werden aus der PLZ ermittelt (Richtwerte). Fahrzeit nur, wenn die Fahrzeit-Berechnung eingerichtet ist.
          </li>
          <li>
            Der Abmeldelink <code>{"{{unsubscribe_url}}"}</code> wird automatisch gesetzt und steht in der Fußzeile der Markenvorlage.
          </li>
        </ul>
      </div>
    </>
  );
}
