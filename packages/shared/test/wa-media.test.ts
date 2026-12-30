import { describe, expect, it } from "vitest";
import { normalizeWaMediaSettings, waDownloadName, waMediaInfo } from "../src/whatsapp.js";

describe("WhatsApp-Dateien", () => {
  it("erkennt erlaubte Dateiarten auch mit Zusätzen", () => {
    expect(waMediaInfo("audio/ogg; codecs=opus")).toEqual({ kind: "audio", ext: "ogg" });
    expect(waMediaInfo("application/x-msdownload")).toBeNull();
  });
  it("baut Dateinamen aus Name/Telefon, Eingang (dt. Zeit) und Originalname", () => {
    expect(waDownloadName({ name: "Jürgen Weiß", at: "2026-12-30T13:32:00Z", kind: "image", ext: "jpg" })).toBe("Juergen-Weiss_2026-12-30_14-32_Bild.jpg");
    expect(waDownloadName({ name: "", phone: "+491701234567", at: "2026-07-01T07:05:00Z", kind: "document", ext: "pdf", originalName: "Rechnung März.pdf" })).toBe(
      "+491701234567_2026-07-01_09-05_Rechnung-Maerz.pdf",
    );
    expect(waDownloadName({ at: "2026-12-30T10:00:00Z", kind: "audio", ext: "ogg", originalName: "../../etc/passwd" })).toBe("WhatsApp_2026-12-30_11-00_etc-passwd.ogg");
  });
  it("Aufbewahrung 30–3650 Tage", () => {
    expect(normalizeWaMediaSettings({ retentionDays: 5 }).retentionDays).toBe(30);
    expect(normalizeWaMediaSettings({}).retentionDays).toBe(365);
  });
});
