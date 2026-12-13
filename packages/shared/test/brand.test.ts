import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND, normalizeBrand } from "../src/brand";

const BASE = "https://pv-mail-public.example.workers.dev";

describe("normalizeBrand", () => {
  it("behält bei älteren Vorlagen das bisherige Aussehen (Kopf = Inhaltsfläche, Fuß = Hintergrund)", () => {
    const b = normalizeBrand({ contentBackground: "#fafafa", background: "#eeeeee" }, BASE);
    expect(b.headerBackground).toBe("#FAFAFA");
    expect(b.footerBackground).toBe("#EEEEEE");
    expect(b.headerDivider).toBe(true);
    expect(b.social).toEqual({});
    expect(b.footerLogoUrl).toBeNull();
  });

  it("übernimmt nur https-Social-Links bekannter Netzwerke und nur eigene Bilder als Fußzeilen-Logo", () => {
    const b = normalizeBrand(
      {
        social: { facebook: " https://www.facebook.com/muellersystems/ ", instagram: "http://insecure.example", youtube: 'https://x.example/"><script>', myspace: "https://myspace.com/x" },
        footerLogoUrl: "https://evil.example/logo.png",
        font: "lato",
        headerDivider: false,
      },
      BASE,
    );
    expect(b.social).toEqual({ facebook: "https://www.facebook.com/muellersystems/" });
    expect(b.footerLogoUrl).toBeNull();
    expect(b.font).toBe("lato");
    expect(b.headerDivider).toBe(false);
    expect(normalizeBrand({ footerLogoUrl: `${BASE}/f/img/01JTEST0000000000000000001.png` }, BASE).footerLogoUrl).toBe(`${BASE}/f/img/01JTEST0000000000000000001.png`);
    expect(normalizeBrand({}, BASE).footerTextColor).toBe(DEFAULT_BRAND.footerTextColor);
  });
});
