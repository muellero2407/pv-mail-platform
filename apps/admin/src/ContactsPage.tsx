import { ContactsCard } from "./PhotovatePage";
import { SuppressionsPage } from "./SuppressionsPage";

export type ContactsTab = "alle" | "sperrliste";

/** Kontakte (alle, auch „nur bei uns“) und Sperrliste unter einem Menüpunkt. */
export function ContactsPage({ tab }: { tab: ContactsTab }) {
  return (
    <>
      <div className="tabs" role="tablist">
        <a href="#/kontakte" role="tab" aria-selected={tab === "alle"} className={tab === "alle" ? "active" : ""}>
          Alle Kontakte
        </a>
        <a href="#/kontakte/sperrliste" role="tab" aria-selected={tab === "sperrliste"} className={tab === "sperrliste" ? "active" : ""}>
          Sperrliste
        </a>
      </div>
      {tab === "sperrliste" ? (
        <SuppressionsPage />
      ) : (
        <>
          <h1>Kontakte</h1>
          <ContactsCard refreshKey="" />
        </>
      )}
    </>
  );
}
