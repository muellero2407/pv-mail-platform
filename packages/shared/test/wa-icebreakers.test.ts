import { describe, expect, it } from "vitest";
import { iceBreakerReplyText, matchIceBreaker, normalizeWaIceBreakers } from "../src/wa-icebreakers.js";

describe("WhatsApp-Eisbrecher", () => {
  it("prüft Länge, Emojis, Dubletten und Höchstzahl", () => {
    const long = "x".repeat(81);
    const r = normalizeWaIceBreakers({
      items: [{ text: "PV-Anlage" }, { text: "pv-anlage!" }, { text: long }, { text: "Hallo 👋" }, { text: "A" }, { text: "B" }, { text: "", reply: "" }],
    });
    expect(r.errors.map((e) => e.index)).toEqual([1, 2, 3, 4]);
    expect(normalizeWaIceBreakers({ items: [{ text: "Rückruf", notifyTo: "a@b.de; kaputt, c@d.de" }] }).settings.items[0]!.notifyTo).toBe("a@b.de, c@d.de");
  });

  it("erkennt angetippte Texte und hängt außerhalb der Geschäftszeit den Zusatz an", () => {
    const { settings } = normalizeWaIceBreakers({ items: [{ id: "abcd1", text: "Bitte um Rückruf", reply: "Gern!" }], afterHoursNote: "Morgen." });
    expect(matchIceBreaker("  bitte um  rückruf. ", settings.items)?.id).toBe("abcd1");
    expect(matchIceBreaker("Bitte um Rückruf morgen", settings.items)).toBeNull();
    expect(iceBreakerReplyText(settings.items[0]!, settings.afterHoursNote, true)).toBe("Gern!");
    expect(iceBreakerReplyText(settings.items[0]!, settings.afterHoursNote, false)).toBe("Gern!\n\nMorgen.");
  });
});
