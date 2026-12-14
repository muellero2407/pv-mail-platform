import { describe, expect, it } from "vitest";
import { cleanTestimonials, shortenName } from "../src/testimonials.js";

describe("Kundenstimmen", () => {
  it("kürzt Nachnamen, lässt Firmen und Einzelnamen", () => {
    expect(shortenName("Michael Schmidt")).toBe("Michael S.");
    expect(shortenName("  Anna  Maria Müller ")).toBe("Anna Maria M.");
    expect(shortenName("Michael S.")).toBe("Michael S.");
    expect(shortenName("Sonnig")).toBe("Sonnig");
    expect(shortenName("Müller Solar GmbH")).toBe("Müller Solar GmbH");
  });

  it("prüft und bereinigt die Liste", () => {
    const r = cleanTestimonials([{ id: "abcd1", name: " Eva K. ", text: " Super! ", rating: 5, date: "2026-11-02", source: "google", info: "", consent: true, extra: 1 }]);
    expect(r).toEqual({ list: [{ id: "abcd1", name: "Eva K.", text: "Super!", rating: 5, date: "2026-11-02", source: "google", info: "", consent: true }] });
    expect(cleanTestimonials([{ id: "abcd1", name: "Eva", text: "x", rating: 7, date: "gestern" }])).toEqual({
      list: [{ id: "abcd1", name: "Eva", text: "x", rating: null, date: null, source: "other", info: "", consent: false }],
    });
    expect(cleanTestimonials([{ id: "abcd1", name: "Eva", text: "" }])).toEqual({ error: "text_missing" });
    expect(cleanTestimonials([{ id: "abcd1", name: "A", text: "x" }, { id: "abcd1", name: "B", text: "y" }])).toEqual({ error: "invalid" });
    expect(cleanTestimonials("x")).toEqual({ error: "invalid" });
  });
});
