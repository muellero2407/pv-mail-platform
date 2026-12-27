/**
 * Werbe-Klick merken (Wunsch des Nutzers 2026-12-27).
 *
 * Problem: Die Google-/Meta-Klick-Kennung (gclid/fbclid) und UTM-Angaben stehen nur in der Adresse der ersten Seite
 * nach dem Anzeigen-Klick. Wer danach weiterklickt und erst auf der Kontaktseite anfragt, kommt ohne sie an →
 * die Anfrage lässt sich der Werbung nicht zuordnen.
 *
 * Lösung NUR mit Einwilligung (§ 25 TDDDG): Das Skript /f/a.js wird als Opt-in-Code eines eigenen Borlabs-Dienstes
 * (Standard-ID „mc-werbung“) geladen. Es merkt sich die Kennung im localStorage der Website (Schlüssel mc_ad,
 * höchstens AD_CLICK_DAYS Tage, neuester Klick gewinnt) und gibt sie weiter:
 *   - an eingebettete Cockpit-Formulare (iframe /f/anfrage, /f/energiekonzept) per postMessage – sie fragen mit
 *     {type:"mc-ad-request"} nach, das Skript antwortet {type:"mc-ad", tracking, clickAt} nur an die Cockpit-Adresse;
 *   - an WordPress-Formulare (Contact Form 7) als verstecktes Feld mc_ad (JSON), das der PHP-Schnipsel mitschickt.
 * Gespeichert werden nur Klick-Kennung, UTM-Angaben und der Klick-Zeitpunkt – keine Personendaten.
 * Bei Widerruf (Borlabs-Ereignis ohne Einwilligung bzw. Opt-out-Code) wird mc_ad gelöscht.
 * Die Adresse der aktuellen Seite hat immer Vorrang (sie ist der neueste Klick).
 */
import { AD_CLICK_DAYS, CLICK_ID_KEYS, UTM_KEYS } from "../leads/landingpage.js";

export { AD_CLICK_DAYS };

export const AD_CLICK_STORAGE_KEY = "mc_ad";
export const AD_CLICK_SERVICE_ID = "mc-werbung";
const KEYS = [...CLICK_ID_KEYS, ...UTM_KEYS];

/** Website-Skript (GET /f/a.js). */
export function adClickScript(): string {
  return `/* MC Marketing Cockpit – Werbe-Klick merken (nur nach Einwilligung, höchstens ${AD_CLICK_DAYS} Tage) */
(function () {
  var s = document.currentScript; if (!s || !s.src) return;
  var base = new URL(s.src).origin, KEY = ${JSON.stringify(AD_CLICK_STORAGE_KEY)}, KEYS = ${JSON.stringify(KEYS)};
  var SID = s.getAttribute("data-service") || ${JSON.stringify(AD_CLICK_SERVICE_ID)}, mode = s.getAttribute("data-consent") || "borlabs";
  var MAX = ${AD_CLICK_DAYS} * 86400000;
  function ok() {
    if (mode === "none") return true;
    try { var B = window.BorlabsCookie; return !!(B && B.Consents && B.Consents.hasConsent(SID)); } catch (e) { return false; }
  }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }
  window.addEventListener("borlabs-cookie-consent-saved", function () { if (!ok()) clear(); });
  if (!ok()) return;
  function clean(v) { return typeof v === "string" ? v.replace(/[\\u0000-\\u001f<>"]/g, "").trim().slice(0, 300) : ""; }
  function read() {
    try {
      var d = JSON.parse(localStorage.getItem(KEY) || "null");
      if (!d || typeof d !== "object" || typeof d.t !== "number" || !d.v) return null;
      if (Date.now() - d.t > MAX || d.t > Date.now() + 60000) { clear(); return null; }
      return d;
    } catch (e) { clear(); return null; }
  }
  // Neuer Klick in der Adresse → merken (ersetzt den alten).
  try {
    var p = new URLSearchParams(location.search), v = {}, any = false;
    KEYS.forEach(function (k) { var x = clean(p.get(k)); if (x) { v[k] = x; any = true; } });
    if (any) localStorage.setItem(KEY, JSON.stringify({ v: v, t: Date.now() }));
  } catch (e) {}
  function payload() {
    var d = read(); if (!d) return null;
    var t = {}; KEYS.forEach(function (k) { var x = clean(d.v[k]); if (x) t[k] = x; });
    return { tracking: t, clickAt: d.t };
  }
  function send(win) {
    var d = payload(); if (!d || !win) return;
    try { win.postMessage({ type: "mc-ad", tracking: d.tracking, clickAt: d.clickAt }, base); } catch (e) {}
  }
  // Eingebettete Cockpit-Formulare
  window.addEventListener("message", function (e) {
    if (e.origin === base && e.data && e.data.type === "mc-ad-request" && ok()) send(e.source);
  });
  function frames() {
    var list = document.querySelectorAll("iframe");
    for (var i = 0; i < list.length; i++) { try { if (new URL(list[i].src, location.href).origin === base) send(list[i].contentWindow); } catch (e) {} }
  }
  // WordPress / Contact Form 7: verstecktes Feld mc_ad, kurz vor dem Absenden gesetzt.
  function fill(form) {
    if (!form || !form.matches || !form.matches("form.wpcf7-form, form[data-mc-ad]")) return;
    var d = ok() ? payload() : null;
    var el = form.querySelector('input[name="mc_ad"]');
    if (!d) { if (el) el.value = ""; return; }
    if (!el) { el = document.createElement("input"); el.type = "hidden"; el.name = "mc_ad"; form.appendChild(el); }
    var o = {}; for (var k in d.tracking) o[k] = d.tracking[k];
    o.clickAt = String(d.clickAt); o.stored = "1";
    el.value = JSON.stringify(o);
  }
  document.addEventListener("submit", function (e) { fill(e.target); }, true);
  function all() { var f = document.querySelectorAll("form.wpcf7-form, form[data-mc-ad]"); for (var i = 0; i < f.length; i++) fill(f[i]); frames(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", all); else all();
  window.addEventListener("load", frames);
})();
`;
}

/**
 * Empfangsteil für die Formular-Seiten im iframe (/f/anfrage, /f/energiekonzept): fragt die einbettende Seite nach
 * einem gemerkten Klick und stellt window.mcAdMerge(eigeneAngaben) bereit. Nur Nachrichten der freigegebenen
 * Website-Adressen (origins) vom direkten Elternfenster werden angenommen. Eigene Angaben aus der Adresse gewinnen.
 */
export function adClickReceiverScript(origins: readonly string[]): string {
  return `(function () {
  var ORIGINS = ${JSON.stringify(origins).replace(/</g, "\\u003c")}, KEYS = ${JSON.stringify(KEYS)}, got = null;
  window.addEventListener("message", function (e) {
    if (e.source !== parent || parent === window || ORIGINS.indexOf(e.origin) < 0) return;
    var d = e.data; if (!d || d.type !== "mc-ad" || !d.tracking || typeof d.tracking !== "object") return;
    var t = {}, any = false;
    KEYS.forEach(function (k) { var v = d.tracking[k]; if (typeof v === "string" && v && v.length <= 300) { t[k] = v; any = true; } });
    if (any) got = { tracking: t, clickAt: typeof d.clickAt === "number" ? d.clickAt : null };
  });
  if (parent !== window) { try { parent.postMessage({ type: "mc-ad-request" }, "*"); } catch (e) {} }
  window.mcAdMerge = function (own) {
    own = own || {};
    if (!got || KEYS.some(function (k) { return own[k]; })) return own;
    var r = {}; for (var k in got.tracking) r[k] = got.tracking[k];
    r.stored = "1"; if (got.clickAt) r.clickAt = String(got.clickAt);
    return r;
  };
})();`;
}
