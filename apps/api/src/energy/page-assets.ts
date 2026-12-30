// Aussehen und Bedienung der Seite /f/energiekonzept (wird vom Worker als Inline-Stil/-Skript mit Nonce ausgeliefert).
// Bewusst ohne Build-Schritt: reines Browser-JavaScript in einem Template-String – daher sind ` und ${ maskiert (\` bzw. \${).
// Die Auswertung (Profil, Empfehlungen, Zusammenfassung) rechnet der Server (POST /f/energiekonzept/auswertung);
// der interne Beratungstyp wird nie an den Browser gegeben.

export const ENERGY_PAGE_CSS = `/* ============================================================
   Energiekonzept-Konfigurator /f/energiekonzept im Stil von mueller-systems.eu
   Dunkelgrau #404040, Energiegrün #6FC724, Weiß · Barlow / Barlow Condensed (SIL OFL, eingebettet)
   ============================================================ */
@font-face{font-family:'Barlow';font-weight:400;font-style:normal;font-display:swap;src:url(/f/fonts/barlow-400.woff2) format('woff2')}
@font-face{font-family:'Barlow';font-weight:600;font-style:normal;font-display:swap;src:url(/f/fonts/barlow-600.woff2) format('woff2')}
@font-face{font-family:'Barlow Condensed';font-weight:600;font-style:normal;font-display:swap;src:url(/f/fonts/barlow-condensed-600.woff2) format('woff2')}
@font-face{font-family:'Barlow Condensed';font-weight:800;font-style:normal;font-display:swap;src:url(/f/fonts/barlow-condensed-800.woff2) format('woff2')}
:root {
  --green: #6FC724; --green-dark: #5aa81a; --ink: #404040; --ink-deep: #353535; --white: #fff;
  --text-on-dark: #f2f2f2; --muted-dark: #c9c9c9; --muted: #6b6b6b; --line: #e2e2e2;
  --cond: "Barlow Condensed", "Arial Narrow", Arial, sans-serif;
  --body: Barlow, "Segoe UI", Arial, sans-serif;
}
* { box-sizing: border-box; }
html { font-size: 18px; }
body { margin: 0; font-family: var(--body); color: var(--text-on-dark); background: var(--ink); line-height: 1.55; -webkit-font-smoothing: antialiased; }
/* feine Mittellinie wie auf der Website */
body::before { content: ""; position: fixed; top: 0; bottom: 0; left: 50%; width: 1px; background: rgba(255,255,255,.09); pointer-events: none; z-index: 0; }
button { font: inherit; cursor: pointer; color: inherit; }
:focus-visible { outline: 3px solid #fff; outline-offset: 3px; }
a { color: inherit; }

header.top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; padding: 14px clamp(16px, 4vw, 40px); background: var(--ink); border-bottom: 1px solid rgba(255,255,255,.1); position: sticky; top: 0; z-index: 5; }
.top-left { font-family: var(--cond); font-weight: 600; text-transform: uppercase; letter-spacing: .08em; font-size: .85rem; color: var(--green); }
.logo { display: block; height: 46px; }
.logo img { height: 100%; width: auto; display: block; }
.top-right { justify-self: end; font-size: .8rem; color: var(--muted-dark); }
@media (max-width: 600px) { .top-right, .top-left { visibility: hidden; } .logo { height: 40px; } }

main { max-width: 980px; margin: 0 auto; padding: clamp(20px, 4vw, 44px) clamp(16px, 4vw, 32px) 90px; position: relative; z-index: 1; }
.screen { animation: enter .35s ease both; }
@keyframes enter { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .screen, .bar-fill, .opt { animation: none !important; transition: none !important; } }

/* Überschriften wie auf der Website: schmal, fett, Großbuchstaben, unterstrichen */
.h-under { font-family: var(--cond); font-weight: 800; text-transform: uppercase; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 7px; line-height: 1.08; letter-spacing: -.005em; margin: 0 0 18px; color: #fff; }
.h-under em { font-style: normal; color: var(--green); }
.kicker { font-family: var(--cond); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: #fff; font-size: clamp(1.1rem, 2.6vw, 1.7rem); display: block; line-height: 1; }
.outline-title { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: clamp(3rem, 9vw, 5.6rem); line-height: .95; display: block; letter-spacing: .01em; }
.outline-title .fill { color: var(--green); }
.outline-title .stroke { color: transparent; -webkit-text-stroke: 2px var(--green); }

/* Start */
.hero-photo { position: relative; margin: calc(-1 * clamp(20px, 4vw, 44px)) calc(-1 * clamp(16px, 4vw, 32px)) 34px; overflow: hidden; }
.hero-photo img { width: 100%; height: clamp(260px, 46vw, 460px); object-fit: cover; display: block; }
.hero-photo::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(64,64,64,0) 35%, rgba(64,64,64,.92) 100%); }
.hero-overlay { position: absolute; left: clamp(16px, 4vw, 32px); bottom: 18px; z-index: 1; }
.start h1.h-under { font-size: clamp(2.2rem, 6vw, 3.6rem); }
.lead { font-size: 1.15rem; color: var(--muted-dark); margin: 0 0 28px; max-width: 40em; }
.benefit-cards { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin: 0 0 34px; }
.bcard { background: #fff; color: var(--ink); padding: 22px 12px 18px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.bcard:nth-child(even) { background: var(--green); }
.bcard svg { width: 44px; height: 44px; }
.bcard span { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 1rem; line-height: 1.1; }
@media (max-width: 820px) { .benefit-cards { grid-template-columns: 1fr 1fr; } .bcard:last-child { grid-column: 1 / -1; } }
.btn { display: inline-flex; align-items: center; gap: 12px; border: 0; border-radius: 0; padding: 18px 32px; background: var(--green); color: var(--ink-deep); font-family: var(--cond); font-weight: 800; text-transform: uppercase; letter-spacing: .03em; font-size: 1.25rem; transition: background .15s, transform .15s; }
.btn:hover { background: #7ed534; transform: translateY(-1px); }
.btn:disabled { opacity: .4; cursor: not-allowed; transform: none; }
.btn.secondary { background: transparent; color: #fff; box-shadow: inset 0 0 0 2px #fff; }
.btn.secondary:hover { box-shadow: inset 0 0 0 2px var(--green); color: var(--green); }
.btn.small { padding: 12px 22px; font-size: 1.05rem; }
.hint { font-size: .85rem; color: var(--muted-dark); }
.trust { margin-top: 18px; display: flex; gap: 20px; flex-wrap: wrap; font-size: .88rem; color: var(--muted-dark); }

/* Fortschritt */
.progress-wrap { margin-bottom: 30px; }
.progress-meta { display: flex; justify-content: space-between; font-size: .88rem; color: var(--muted-dark); margin-bottom: 8px; }
.progress-meta strong { color: #fff; }
.progress { height: 6px; background: rgba(255,255,255,.15); overflow: hidden; }
.progress > div { height: 100%; background: var(--green); transition: width .35s ease; }
.sections { display: flex; gap: 6px; margin-top: 10px; }
.sections span { flex: 1; font-family: var(--cond); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; font-size: .78rem; color: var(--muted-dark); text-align: center; padding-top: 5px; border-top: 3px solid rgba(255,255,255,.15); }
.sections span.done { border-color: var(--green); color: var(--green); }
.sections span.cur { border-color: #fff; color: #fff; }

/* Frage */
.q-icon { width: 58px; height: 58px; margin-bottom: 14px; color: var(--green); }
.q-icon svg { width: 58px; height: 58px; }
.q-title { font-family: var(--cond); font-weight: 600; font-size: clamp(1.7rem, 4vw, 2.3rem); line-height: 1.18; margin: 0 0 12px; color: #fff; }
.q-help { color: var(--muted-dark); margin: 0 0 8px; max-width: 46em; font-size: 1.05rem; }
details.explain { margin: 0 0 22px; font-size: .95rem; }
details.explain summary { color: var(--green); cursor: pointer; font-weight: 600; }
details.explain p { margin: 8px 0 0; background: rgba(255,255,255,.07); border-left: 3px solid var(--green); padding: 12px 14px; }
.opts { display: grid; gap: 10px; margin-top: 20px; }
.opts.grid2 { grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); }
.opt { display: flex; align-items: center; gap: 14px; text-align: left; background: #fff; color: var(--ink); border: 0; border-radius: 0; padding: 16px 18px; min-height: 66px; font-size: 1.02rem; transition: background .15s, transform .12s; position: relative; }
.opt:hover { background: #f1f8e9; }
.opt:active { transform: scale(.99); }
.opt.on { background: var(--green); color: var(--ink-deep); font-weight: 600; }
.opt .o-icon { width: 40px; height: 40px; display: grid; place-items: center; flex: none; color: var(--ink); }
.opt .o-icon svg { width: 32px; height: 32px; }
.opt .o-text { flex: 1; }
.opt .o-sub { display: block; font-size: .85rem; color: var(--muted); font-weight: 400; }
.opt.on .o-sub { color: #2f4a14; }
.opt .o-check { width: 26px; height: 26px; border: 2px solid #bdbdbd; display: grid; place-items: center; flex: none; color: var(--ink-deep); font-weight: 800; font-size: .9rem; }
.opt.on .o-check { background: #fff; border-color: #fff; }
.opt.radio .o-check { border-radius: 50%; }

/* Skala */
.scale { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-top: 22px; }
.scale .opt { flex-direction: column; justify-content: center; text-align: center; gap: 10px; padding: 18px 8px; min-height: 124px; }
.scale .dots { display: flex; gap: 4px; }
.scale .dots i { width: 10px; height: 10px; background: #d6d6d6; }
.scale .dots i.f { background: var(--green); }
.scale .opt.on .dots i.f { background: var(--ink); }
.scale .opt.on .dots i { background: rgba(255,255,255,.55); }
.scale .opt.on .dots i.f { background: var(--ink); }
.scale .opt .lbl { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 1.02rem; line-height: 1.1; }
@media (max-width: 680px) {
  .scale { grid-template-columns: 1fr; gap: 8px; }
  .scale .opt { flex-direction: row; justify-content: flex-start; min-height: 60px; text-align: left; padding: 12px 18px; }
  .scale .dots { order: 2; margin-left: auto; }
}
.unsure { margin-top: 16px; background: none; border: 0; color: var(--muted-dark); text-decoration: underline; padding: 6px 0; font-size: .95rem; }
.unsure.on { color: var(--green); font-weight: 600; }

/* Technik-Raster */
.techgrid { display: grid; gap: 8px; margin-top: 20px; }
.trow { display: grid; grid-template-columns: 1fr auto; gap: 12px; align-items: center; background: #fff; color: var(--ink); padding: 10px 12px 10px 16px; }
.trow .t-name { display: flex; align-items: center; gap: 12px; font-weight: 600; }
.trow .t-name svg { width: 28px; height: 28px; }
.seg { display: inline-flex; background: #f0f0f0; padding: 3px; }
.seg button { border: 0; background: none; padding: 9px 14px; font-size: .88rem; color: var(--muted); white-space: nowrap; }
.seg button.on { background: var(--ink); color: #fff; font-weight: 600; }
.seg button.on.present { background: var(--green); color: var(--ink-deep); }
@media (max-width: 600px) { .trow { grid-template-columns: 1fr; } .seg { width: 100%; } .seg button { flex: 1; padding: 9px 4px; } }

.nav { display: flex; justify-content: space-between; align-items: center; margin-top: 32px; gap: 12px; }
.back { background: none; border: 0; color: var(--muted-dark); padding: 10px 4px; font-size: 1rem; }
.back:hover { color: #fff; }
.optional-tag { display: inline-block; font-family: var(--body); font-size: .72rem; font-weight: 600; color: var(--ink); background: var(--green); padding: 2px 10px; margin-left: 10px; vertical-align: middle; text-transform: uppercase; letter-spacing: .05em; }

/* Ergebnis */
.result-hero { padding: 8px 0 30px; margin-bottom: 10px; }
.result-hero p { margin: 14px 0 0; color: var(--muted-dark); font-size: 1.12rem; }
.panel { background: #fff; color: var(--ink); padding: clamp(20px, 3.5vw, 34px); margin-bottom: 18px; }
.panel h2 { font-family: var(--cond); font-weight: 800; text-transform: uppercase; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 6px; margin: 0 0 8px; font-size: 1.7rem; line-height: 1.1; }
.panel .sub { color: var(--muted); margin: 0 0 20px; font-size: .98rem; }
.panel.green { background: var(--green); color: var(--ink-deep); }
.panel.green .disclaimer { color: #2f4a14; }
.panel.dark { background: var(--ink-deep); color: #fff; box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
.panel.dark .sub { color: var(--muted-dark); }
.bars { display: grid; gap: 13px; }
.bar-row { display: grid; grid-template-columns: 230px 1fr 90px; gap: 14px; align-items: center; }
.bar-row .b-name { display: flex; gap: 10px; align-items: center; font-weight: 600; font-size: 1rem; }
.bar-row .b-name svg { width: 24px; height: 24px; flex: none; }
.bar-track { height: 12px; background: #ececec; overflow: hidden; }
.bar-fill { height: 100%; background: var(--green); width: 0; transition: width .8s cubic-bezier(.2,.7,.2,1); }
.bar-fill.low { background: #b5e08c; }
.bar-val { font-family: var(--cond); font-weight: 600; text-transform: uppercase; font-size: .9rem; color: var(--muted); text-align: right; white-space: nowrap; }
@media (max-width: 600px) { .bar-row { grid-template-columns: 1fr auto; } .bar-row .bar-track { grid-column: 1 / -1; grid-row: 2; } }
.reco-group h3 { font-family: var(--cond); font-weight: 800; font-size: 1.05rem; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 24px 0 10px; }
.reco { display: flex; gap: 16px; padding: 16px 18px; background: #f4f4f4; margin-bottom: 8px; align-items: flex-start; }
.reco.t1 { background: var(--ink); color: #fff; }
.reco.t1 p { color: var(--muted-dark); }
.reco .r-icon { width: 46px; height: 46px; display: grid; place-items: center; flex: none; color: var(--ink); }
.reco.t1 .r-icon { color: var(--green); }
.reco .r-icon svg { width: 36px; height: 36px; }
.reco h4 { margin: 0 0 3px; font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 1.18rem; line-height: 1.15; }
.reco p { margin: 0; font-size: .96rem; color: #5a5a5a; }
.summary-text { font-size: 1.12rem; line-height: 1.65; margin: 0; }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.action { border: 0; padding: 20px; background: #fff; color: var(--ink); text-align: left; display: flex; flex-direction: column; gap: 8px; }
.action:nth-child(2) { background: var(--green); }
.action:hover { outline: 3px solid var(--green); outline-offset: -3px; }
.action:nth-child(2):hover { outline-color: #fff; }
.action strong { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 1.2rem; line-height: 1.1; }
.action span { font-size: .9rem; color: #555; }
.action svg { width: 38px; height: 38px; }
.disclaimer { font-size: .84rem; color: var(--muted); margin-top: 16px; }

/* Formular */
form.contact { display: grid; gap: 14px; }
.frow { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
@media (max-width: 600px) { .frow { grid-template-columns: 1fr; } }
label.f { display: grid; gap: 6px; font-weight: 600; font-size: .95rem; }
label.f input { font: inherit; font-weight: 400; padding: 14px 16px; border: 2px solid #cfcfcf; border-radius: 0; background: #fff; color: var(--ink); }
label.f input:focus { border-color: var(--green); outline: none; }
label.f .opt-l { font-weight: 400; color: var(--muted); }
label.ck { display: flex; gap: 12px; align-items: flex-start; font-size: .92rem; background: #f4f4f4; padding: 14px 16px; }
label.ck input { width: 22px; height: 22px; margin: 1px 0 0; accent-color: var(--green-dark); flex: none; }
.privacy { font-size: .84rem; color: var(--muted); border-left: 3px solid var(--green); padding: 4px 14px; }
.err { color: #b42318; font-size: .9rem; font-weight: 600; }
.ok-box h2 { margin-bottom: 12px; }

/* Bericht (PDF-Vorschau) */
.modal { position: fixed; inset: 0; background: rgba(20, 20, 20, .7); display: grid; place-items: center; padding: 20px; z-index: 50; overflow: auto; }
.modal-box { background: #fff; color: var(--ink); max-width: 860px; width: 100%; max-height: calc(100vh - 40px); overflow: auto; position: relative; }
.modal-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 12px 16px; background: var(--ink); color: #fff; position: sticky; top: 0; z-index: 2; flex-wrap: wrap; }
.modal-head strong { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 1.15rem; }
.paper-wrap { background: #e6e6e6; padding: 22px; }
.paper { background: #fff; width: 100%; max-width: 760px; margin: 0 auto; box-shadow: 0 4px 24px rgba(0,0,0,.15); font-family: var(--body); font-size: 14px; line-height: 1.55; color: var(--ink); }
.paper .p-band { background: var(--ink); color: #fff; padding: 26px 44px 22px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 6px solid var(--green); }
.paper .p-band img { height: 46px; }
.paper .p-band .p-kicker { font-family: var(--cond); font-weight: 600; letter-spacing: .1em; font-size: 12px; text-transform: uppercase; color: var(--green); }
.paper .p-band h1 { font-family: var(--cond); font-weight: 800; text-transform: uppercase; font-size: 30px; line-height: 1; margin: 4px 0 6px; }
.paper .p-body { padding: 26px 44px 34px; }
.paper h2 { font-family: var(--cond); font-weight: 800; font-size: 18px; text-transform: uppercase; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 4px; margin: 24px 0 10px; }
.paper .p-bar { display: grid; grid-template-columns: 150px 1fr 40px; gap: 10px; align-items: center; margin-bottom: 5px; font-size: 13px; }
.paper .p-bar div { height: 9px; background: #eee; overflow: hidden; }
.paper .p-bar div i { display: block; height: 100%; background: var(--green); }
.paper table { width: 100%; border-collapse: collapse; font-size: 13px; }
.paper td { padding: 6px 8px; border-bottom: 1px solid #eee; vertical-align: top; }
.paper td:first-child { width: 34%; color: #666; }
.paper .p-foot { margin-top: 28px; font-size: 11px; color: #777; border-top: 1px solid #ddd; padding-top: 10px; display: flex; justify-content: space-between; gap: 12px; }

@media print {
  body { background: #fff; }
  body::before { display: none; }
  body * { visibility: hidden !important; }
  .paper, .paper * { visibility: visible !important; }
  .paper { position: absolute; left: 0; top: 0; box-shadow: none; max-width: none; }
  .modal, .paper-wrap { background: none; padding: 0; }
  .paper .p-band { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}

.hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
.ok-box p { margin: 0 0 8px; }
/* Kompakt: Start und Fragen passen ohne Scrollen auf einen Bildschirm */
.start { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, .9fr); grid-template-areas: "text photo" "benefits benefits"; gap: 26px 34px; align-items: center; }
.start-text { grid-area: text; }
.start-photo { grid-area: photo; align-self: stretch; min-height: 300px; position: relative; }
.start-photo img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.start .kicker { font-size: 1.25rem; }
.start .outline-title { font-size: clamp(2.6rem, 6vw, 4.2rem); margin: 2px 0 16px; }
.start h1.h-under { font-size: clamp(1.6rem, 3vw, 2.2rem); text-decoration-thickness: 2px; text-underline-offset: 5px; margin-bottom: 12px; }
.start .lead { font-size: 1rem; margin: 0 0 20px; }
.start-cta { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.start-cta .unsure { margin: 0; }
.start .trust { margin-top: 14px; gap: 6px 18px; font-size: .82rem; }
.start .benefit-cards { grid-area: benefits; margin: 0; gap: 8px; }
.start .bcard { flex-direction: row; text-align: left; padding: 12px 14px; gap: 10px; }
.start .bcard svg { width: 28px; height: 28px; flex: none; }
.start .bcard span { font-size: .88rem; }
@media (max-width: 820px) {
  .start { grid-template-columns: 1fr; grid-template-areas: "photo" "text" "benefits"; gap: 18px; }
  .start-photo { min-height: 0; height: 150px; margin: -16px -16px 0; }
  .start .outline-title { font-size: 2.9rem; margin-bottom: 12px; }
  .start .benefit-cards { grid-template-columns: 1fr 1fr; }
  .start .bcard { padding: 9px 10px; }
  .start .bcard svg { width: 22px; height: 22px; }
  .start .bcard span { font-size: .8rem; }
  .start .btn { width: 100%; justify-content: center; padding: 14px 12px; font-size: 1.02rem; white-space: nowrap; }
}
@media (max-width: 680px) {
  html { font-size: 17px; }
  .progress-wrap { margin-bottom: 16px; }
  .sections { display: none; }
  .q-icon, .q-icon svg { width: 34px; height: 34px; margin-bottom: 6px; }
  .q-title { font-size: 1.45rem; margin-bottom: 6px; }
  .q-help { font-size: .95rem; line-height: 1.45; }
  details.explain { margin-bottom: 10px; }
  .opts, .scale, .techgrid { margin-top: 12px; }
  .opts { gap: 6px; }
  .opt { min-height: 50px; padding: 10px 14px; }
  .scale { gap: 6px; }
  .scale .opt { min-height: 46px; padding: 8px 14px; }
  .unsure { margin-top: 8px; }
  .nav { margin-top: 16px; }
  .btn { padding: 14px 24px; font-size: 1.1rem; }
  main { padding-bottom: 24px; }
}
@media (min-width: 681px) { main { padding-bottom: 40px; } }
body.embed header.top { display: none; }
body.embed main { padding-top: 16px; }
body.embed .hero-photo { margin-top: -16px; }
@media (max-width: 820px) { body.embed .start-photo { margin-top: -16px; } }
`;

export const ENERGY_PAGE_SCRIPT = `(() => {
  "use strict";
  const CFG = JSON.parse(document.getElementById("ec-config").textContent);
  const SCREENS = CFG.screens, SECTIONS = CFG.sections, PROFILE = CFG.profile, SCALE_LABELS = CFG.scaleLabels;
  const UNKNOWN = "unknown";
  const STORE_KEY = "mc-energiekonzept-v1";

  const ICONS = {
    sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M5.3 18.7 7 17M17 7l1.7-1.7"/>',
    plug: '<path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8zM12 16v5"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.3 7.5 9.5 4.3-1.2 7.5-4.9 7.5-9.5V6L12 3z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    roof: '<path d="M3 12 12 4l9 8"/><path d="M6 10.5V20h12v-9.5"/><path d="M8.5 13.5h7M8.5 16.5h7"/>',
    euro: '<path d="M17 6.5A6.5 6.5 0 1 0 17 17.5"/><path d="M5 10.5h8M5 13.5h8"/>',
    battery: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M10 2.5h4M9 14h6M9 10.5h6"/>',
    spark: '<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6l1-8z"/>',
    brain: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.2 2.2M16.5 16.5l2.2 2.2M5.3 18.7l2.2-2.2M16.5 7.5l2.2-2.2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    leaf: '<path d="M20 4C9 4 4 9 4 16c0 1.5.3 2.8.8 4C6 14 10 10 15 8c-4 3-7 7-8 12 9 0 13-6 13-16z"/>',
    medal: '<circle cx="12" cy="15" r="5.5"/><path d="M8.5 10.5 6 3h4l2 4 2-4h4l-2.5 7.5"/>',
    expand: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><path d="M14 4h6v6M20 4l-7 7M4 14v6h6"/>',
    auto: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    house: '<path d="M3 11 12 3.5 21 11"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-6h4v6"/>',
    car: '<path d="M4 16v-3.5L6 8h12l2 4.5V16"/><path d="M3 16h18v2.5H3z"/><circle cx="7.5" cy="16" r="1.6"/><circle cx="16.5" cy="16" r="1.6"/>',
    heat: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="12" cy="12" r="4"/><path d="M12 9.5v5M9.5 12h5"/>',
    snow: '<path d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9"/>',
    water: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    home2: '<path d="M3 11 12 3.5 21 11"/><path d="M5.5 9.5V20h13V9.5"/><circle cx="12" cy="14" r="2.2"/>',
    people: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.4"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 20c0-2.6 1.6-4.6 4-4.6S22 17 22 19"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 7 8.5-7"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  };
  const icon = (k) => \`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">\${ICONS[k] || ""}</svg>\`;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fresh = () => ({ pos: -1, a: {}, view: "flow", result: null, submitted: null, contactDraft: {} });
  let state = load() || fresh();
  function load() { try { const s = JSON.parse(sessionStorage.getItem(STORE_KEY)); return s && typeof s === "object" && s.a ? s : null; } catch (e) { return null; } }
  function save() { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* Speicher gesperrt (z. B. im iframe) */ } }

  const app = document.getElementById("app");
  const topLeft = document.getElementById("topLeft");

  /* ---------- Einbettung (iframe): Höhe und Sprung nach oben an die Website melden ---------- */
  const inFrame = window.parent !== window;
  const post = (msg) => { if (inFrame) try { window.parent.postMessage(msg, "*"); } catch (e) { /* egal */ } };
  const reportHeight = () => post({ type: "pv-anfrage-height", height: document.documentElement.scrollHeight });
  window.addEventListener("load", reportHeight);
  if (window.ResizeObserver) new ResizeObserver(reportHeight).observe(document.body);
  const toTop = () => { window.scrollTo({ top: 0, behavior: "smooth" }); post({ type: "pv-anfrage-top" }); };

  /* ---------- Ablauf ---------- */
  function shown(s, a) {
    if (!s.showIf) return true;
    const v = a[s.showIf.q];
    if (v === undefined) return false;
    return s.showIf.min === undefined || (typeof v === "number" && v >= s.showIf.min);
  }
  const flow = () => SCREENS.filter((s) => shown(s, state.a));
  function prune() { for (let i = 0; i < 3; i++) for (const s of SCREENS) if (state.a[s.id] !== undefined && !shown(s, state.a)) delete state.a[s.id]; }

  function render() {
    save();
    if (state.view === "result") return renderResult();
    if (state.pos < 0) return renderStart();
    const list = flow();
    if (state.pos >= list.length) { state.view = "result"; state.result = null; return render(); }
    renderScreen(list[state.pos], list);
  }
  function go(pos) { state.pos = pos; render(); toTop(); }

  function renderStart() {
    topLeft.textContent = "";
    const benefits = [["target", "Persönliche Anlagen&shy;empfehlung"], ["chart", "Individuelles Energieprofil"], ["medal", "Kostenlos &amp; unverbindlich"], ["clock", "Nur wenige Minuten"], ["people", "Ohne Vorkenntnisse"]];
    const resume = Object.keys(state.a).length > 0;
    app.innerHTML = \`<div class="screen start">
      <div class="start-text">
        <span class="kicker">Ihr persönliches</span><span class="outline-title"><span class="fill">Energie</span><span class="stroke">konzept</span></span>
        <h1 class="h-under">Welche Photovoltaikanlage passt zu <em>Ihrem Leben?</em></h1>
        <p class="lead">Jedes Zuhause ist anders. Finden Sie heraus, welche Funktionen Ihre persönliche Photovoltaikanlage besitzen sollte und wie Sie Ihre Energiezukunft optimal gestalten können.</p>
        <div class="start-cta"><button class="btn" data-act="start">\${resume ? "Weiter, wo ich aufgehört habe" : "Jetzt mein Energiekonzept erstellen"} <span aria-hidden="true">→</span></button>
        \${resume ? \`<button class="unsure" data-act="reset">Von vorne beginnen</button>\` : ""}</div>
        <div class="trust"><span>⏱ ca. 3–5 Minuten</span><span>🔒 Ergebnis sofort, ohne Anmeldung</span><span>📍 Ihr Fachbetrieb aus Bad Königshofen</span></div>
      </div>
      <div class="start-photo"><img src="/f/ek/haus.jpg" alt="Firmensitz der Müller systems GmbH in Bad Königshofen" width="1222" height="680"></div>
      <div class="benefit-cards">\${benefits.map(([i, t]) => \`<div class="bcard">\${icon(i)}<span>\${t}</span></div>\`).join("")}</div>
    </div>\`;
  }

  function progressHtml(screen, list) {
    const i = state.pos, n = list.length;
    const cur = SECTIONS.findIndex((s) => s.id === screen.section);
    return \`<div class="progress-wrap">
      <div class="progress-meta"><span>Schritt <strong>\${i + 1}</strong> von \${n}</span><span>noch ca. \${Math.max(1, Math.round(((n - i) * 9) / 60))} Min.</span></div>
      <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="\${n}" aria-valuenow="\${i}"><div style="width:\${(i / n) * 100}%"></div></div>
      <div class="sections">\${SECTIONS.map((s, k) => \`<span class="\${k < cur ? "done" : k === cur ? "cur" : ""}">\${esc(s.label)}</span>\`).join("")}</div>
    </div>\`;
  }

  function renderScreen(s, list) {
    const sec = SECTIONS.find((x) => x.id === s.section);
    topLeft.textContent = sec ? sec.label : "";
    const a = state.a;
    let body = "";
    if (s.kind === "scale") {
      const labels = s.scaleLabels || SCALE_LABELS;
      body = \`<div class="scale" role="radiogroup" aria-label="\${esc(s.title)}">\${[1, 2, 3, 4, 5].map((v) => \`
        <button class="opt radio\${a[s.id] === v ? " on" : ""}" role="radio" aria-checked="\${a[s.id] === v}" data-act="answer" data-q="\${s.id}" data-v="\${v}">
          <span class="dots">\${[1, 2, 3, 4, 5].map((d) => \`<i class="\${d <= v ? "f" : ""}"></i>\`).join("")}</span>
          <span class="lbl">\${esc(labels[v - 1])}</span>
        </button>\`).join("")}</div>
        <button class="unsure\${a[s.id] === UNKNOWN ? " on" : ""}" data-act="answer" data-q="\${s.id}" data-v="\${UNKNOWN}">Weiß ich noch nicht</button>\`;
    } else if (s.kind === "single") {
      const wide = s.options.length > 4 && !s.options.some((o) => o.label.length > 45);
      body = \`<div class="opts\${wide ? " grid2" : ""}" role="radiogroup" aria-label="\${esc(s.title)}">\${s.options.map((o) => \`
        <button class="opt radio\${a[s.id] === o.id ? " on" : ""}" role="radio" aria-checked="\${a[s.id] === o.id}" data-act="answer" data-q="\${s.id}" data-v="\${o.id}">
          \${o.icon ? \`<span class="o-icon">\${icon(o.icon)}</span>\` : ""}
          <span class="o-text">\${esc(o.label)}\${o.sub ? \`<span class="o-sub">\${esc(o.sub)}</span>\` : ""}</span>
          <span class="o-check">\${a[s.id] === o.id ? "✓" : ""}</span>
        </button>\`).join("")}</div>
        \${s.allowSkip ? \`<button class="unsure\${a[s.id] === UNKNOWN ? " on" : ""}" data-act="answer" data-q="\${s.id}" data-v="\${UNKNOWN}">Möchte ich nicht beantworten</button>\` : ""}\`;
    } else if (s.kind === "multi") {
      const cur = Array.isArray(a[s.id]) ? a[s.id] : [];
      body = \`<div class="opts grid2">\${s.options.map((o) => \`
        <button class="opt\${cur.includes(o.id) ? " on" : ""}" role="checkbox" aria-checked="\${cur.includes(o.id)}" data-act="toggle" data-q="\${s.id}" data-v="\${o.id}">
          <span class="o-text">\${esc(o.label)}</span><span class="o-check">\${cur.includes(o.id) ? "✓" : ""}</span>
        </button>\`).join("")}</div>\`;
    } else if (s.kind === "techgrid") {
      const t = a[s.id] || {};
      body = \`<div class="techgrid">\${s.items.map((it) => \`
        <div class="trow"><span class="t-name">\${icon(it.icon)}\${esc(it.label)}</span>
          <span class="seg" role="radiogroup" aria-label="\${esc(it.label)}">
            \${[["present", "Vorhanden"], ["planned", "Geplant"], ["none", "Nicht relevant"]].map(([v, l]) => \`<button class="\${t[it.id] === v ? "on " + v : ""}" role="radio" aria-checked="\${t[it.id] === v}" data-act="tech" data-q="\${s.id}" data-item="\${it.id}" data-v="\${v}">\${l}</button>\`).join("")}
          </span></div>\`).join("")}</div>
        <p class="hint" style="margin-top:12px">Nicht ausgefüllte Zeilen zählen als „weiß ich noch nicht“.</p>\`;
    }
    const answered = a[s.id] !== undefined;
    const showNext = s.kind === "multi" || s.kind === "techgrid" || answered;
    const empty = s.kind === "multi" && !(a[s.id] || []).length;
    const canNext = s.kind === "multi" ? s.optional || !empty : true;
    app.innerHTML = \`<div class="screen" style="max-width:760px">
      \${progressHtml(s, list)}
      <div class="q-icon">\${icon(s.icon)}</div>
      <h1 class="q-title">\${esc(s.title)}\${s.optional ? '<span class="optional-tag">freiwillig</span>' : ""}</h1>
      \${s.help ? \`<p class="q-help">\${esc(s.help)}</p>\` : ""}
      \${s.explain ? \`<details class="explain"><summary>\${esc(s.explain.term)}</summary><p>\${esc(s.explain.text)}</p></details>\` : ""}
      \${body}
      <div class="nav">
        <button class="back" data-act="back">← Zurück</button>
        \${showNext ? \`<button class="btn small" \${canNext ? "" : "disabled"} data-act="next">\${s.optional && empty ? "Überspringen" : "Weiter"} →</button>\` : ""}
      </div>
    </div>\`;
  }

  /* ---------- Ergebnis (Auswertung auf dem Server) ---------- */
  async function loadResult() {
    try {
      const res = await fetch("/f/energiekonzept/auswertung", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: state.a }) });
      if (!res.ok) throw new Error(String(res.status));
      state.result = await res.json();
    } catch (e) {
      state.result = { error: true };
    }
    render();
  }

  function barHtml(p, v) {
    const word = v === null ? "offen" : v >= 75 ? "sehr hoch" : v >= 50 ? "hoch" : v >= 25 ? "mittel" : "gering";
    return \`<div class="bar-row">
      <span class="b-name">\${icon(p.icon)}\${esc(p.label)}</span>
      <div class="bar-track"><div class="bar-fill\${v !== null && v < 50 ? " low" : ""}" data-w="\${v || 0}"></div></div>
      <span class="bar-val">\${word}</span>
    </div>\`;
  }

  function renderResult() {
    topLeft.textContent = "Ihr Ergebnis";
    if (!state.result) {
      app.innerHTML = \`<div class="screen"><p class="lead">Ihr Energiekonzept wird erstellt …</p></div>\`;
      loadResult();
      return;
    }
    if (state.result.error) {
      app.innerHTML = \`<div class="screen"><p class="lead">Das Ergebnis konnte gerade nicht berechnet werden. Bitte versuchen Sie es noch einmal.</p>
        <button class="btn" data-act="retry">Erneut versuchen</button> <button class="back" data-act="back">← Zurück</button></div>\`;
      return;
    }
    const r = state.result;
    const groups = [[1, "Besonders wichtig für Sie"], [2, "Sinnvolle Ergänzungen"], [3, "Optionale Funktionen"]];
    app.innerHTML = \`<div class="screen">
      <div class="result-hero">
        <span class="kicker">Ihr persönliches</span>
        <h1 class="outline-title" style="margin:4px 0 0"><span class="fill">Energie</span><span class="stroke">konzept</span></h1>
        <p>Diese Eigenschaften sollte Ihre zukünftige Photovoltaikanlage besitzen.</p>
      </div>
      <section class="panel">
        <h2>Ihr Energieprofil</h2>
        <p class="sub">So verteilen sich Ihre Prioritäten.</p>
        <div class="bars">\${PROFILE.map((p) => barHtml(p, r.profile[p.id])).join("")}</div>
      </section>
      <section class="panel">
        <h2>Empfohlene Anlagenfunktionen</h2>
        <p class="sub">Abgeleitet aus Ihren Antworten – jeweils mit Begründung.</p>
        \${groups.map(([tier, label]) => {
          const list = r.recommendations.filter((x) => x.tier === tier);
          return list.length ? \`<div class="reco-group"><h3>\${label}</h3>\${list.map((x) => \`
            <div class="reco t\${tier}"><span class="r-icon">\${icon(x.icon)}</span><div><h4>\${esc(x.title)}</h4><p>\${esc(x.reason)}</p></div></div>\`).join("")}</div>\` : "";
        }).join("")}
      </section>
      <section class="panel green">
        <h2>Ihre persönliche Zusammenfassung</h2>
        <p class="summary-text">\${esc(r.summary)}</p>
        <p class="disclaimer">Diese Empfehlung beruht allein auf Ihren Angaben und ersetzt keine Planung vor Ort. Konkrete Anlagengrößen, Kosten und Einsparungen ermitteln wir im Beratungsgespräch.</p>
      </section>
      <section class="panel dark">
        <h2>Wie möchten Sie weitermachen?</h2>
        <p class="sub">Ihr Ergebnis bleibt in diesem Browserfenster gespeichert, bis Sie es schließen.</p>
        <div class="actions">
          <button class="action" data-act="report">\${icon("doc")}<strong>PDF-Bericht ansehen</strong><span>Vorschau ansehen, drucken oder als PDF speichern</span></button>
          <button class="action" data-act="form" data-v="mail">\${icon("mail")}<strong>Ergebnis per E-Mail</strong><span>Wir senden Ihnen Ihr Energiekonzept zu</span></button>
          <button class="action" data-act="form" data-v="consult">\${icon("cal")}<strong>Beratung vereinbaren</strong><span>Unverbindlich und persönlich – vor Ort oder per Telefon</span></button>
        </div>
      </section>
      <section class="panel" id="contact">\${state.submitted ? thanksHtml() : contactHtml()}</section>
      <p class="hint"><button class="unsure" data-act="edit">Antworten ändern</button> · <button class="unsure" data-act="reset">Neu beginnen</button></p>
    </div>\`;
    requestAnimationFrame(() => document.querySelectorAll(".bar-fill").forEach((el) => { el.style.width = el.dataset.w + "%"; }));
    if (!state.submitted) mountTurnstile();
  }

  function contactHtml() {
    const c = state.contactDraft || {};
    return \`<h2>Energiekonzept erhalten &amp; Beratung anfragen</h2>
      <p class="sub">Wir schicken Ihnen Ihren persönlichen Bericht und melden uns auf Wunsch für ein unverbindliches Gespräch.</p>
      <form class="contact" id="ecForm" novalidate>
        <div class="frow">
          <label class="f">Vorname<input name="first_name" autocomplete="given-name" maxlength="100" value="\${esc(c.first_name)}"></label>
          <label class="f">Nachname<input name="last_name" autocomplete="family-name" maxlength="100" value="\${esc(c.last_name)}"></label>
        </div>
        <div class="frow">
          <label class="f">E-Mail-Adresse<input name="email" type="email" autocomplete="email" maxlength="254" value="\${esc(c.email)}"></label>
          <label class="f">Postleitzahl<input name="postal_code" inputmode="numeric" autocomplete="postal-code" maxlength="5" value="\${esc(c.postal_code)}"></label>
        </div>
        <label class="f">Telefon <span class="opt-l">(freiwillig – für Rückfragen)</span><input name="phone" type="tel" autocomplete="tel" maxlength="40" value="\${esc(c.phone)}"></label>
        <label class="ck"><input type="checkbox" name="wants_consultation" \${c.wants_consultation === false ? "" : "checked"}><span><strong>Ja, ich wünsche ein persönliches Beratungsgespräch.</strong> (freiwillig)</span></label>
        <label class="ck"><input type="checkbox" name="consent"><span>\${esc(CFG.consentText)}\${CFG.privacyUrl ? \` <a href="\${esc(CFG.privacyUrl)}" target="_blank" rel="noopener">Datenschutzerklärung</a>\` : ""}</span></label>
        \${CFG.waText ? \`<label class="ck"><input type="checkbox" name="whatsapp"><span><strong>Freiwillig:</strong> \${esc(CFG.waText)}</span></label>\` : ""}
        <label class="ck"><input type="checkbox" name="newsletter"><span><strong>Freiwillig:</strong> Ich möchte zusätzlich den Newsletter von Müller systems mit Tipps zu Solarstrom, Speicher und Förderung erhalten. Abmeldung jederzeit. Sie erhalten dazu eine Bestätigungsmail.</span></label>
        <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
        <p class="privacy">So gehen wir mit Ihren Daten um: Ihre Antworten nutzen wir, um Ihnen ein passendes Energiekonzept zu erstellen und Sie so zu beraten, wie es Ihnen am liebsten ist. Die Daten werden in der EU gespeichert und nicht an Dritte verkauft. Ohne Absenden wird nichts gespeichert.</p>
        <div id="ts"></div>
        <div id="formErr" class="err" role="alert"></div>
        <div><button class="btn" type="submit" id="ecSubmit">Energiekonzept anfordern</button></div>
      </form>\`;
  }

  function thanksHtml() {
    const s = state.submitted;
    return \`<div class="ok-box"><h2>Vielen Dank\${s.first_name ? ", " + esc(s.first_name) : ""}!</h2>
      <p>Ihr Energiekonzept ist auf dem Weg an <strong>\${esc(s.email)}</strong>.\${s.wants_consultation ? " Wir melden uns in Kürze für Ihr persönliches Beratungsgespräch." : ""}\${s.newsletter ? " Bitte bestätigen Sie noch Ihre Newsletter-Anmeldung über den Link in der Bestätigungsmail." : ""}</p></div>\`;
  }

  /* ---------- Spamschutz (Cloudflare Turnstile, erst im Kontaktformular) ---------- */
  let tsWidget = null;
  function mountTurnstile() {
    const el = document.getElementById("ts");
    if (!el || !CFG.siteKey || !window.turnstile || el.childElementCount) return;
    if (tsWidget !== null) { try { window.turnstile.remove(tsWidget); } catch (e) { /* schon weg */ } tsWidget = null; }
    try { tsWidget = window.turnstile.render(el, { sitekey: CFG.siteKey, language: "de" }); } catch (e) { /* bereits gerendert */ }
  }
  window.ecTurnstileReady = mountTurnstile;

  async function submit(form) {
    const err = document.getElementById("formErr");
    const btn = document.getElementById("ecSubmit");
    const d = new FormData(form);
    const v = (k) => String(d.get(k) || "").trim();
    const c = { first_name: v("first_name"), last_name: v("last_name"), email: v("email"), postal_code: v("postal_code"), phone: v("phone"),
      wants_consultation: d.get("wants_consultation") === "on", consent: d.get("consent") === "on", newsletter: d.get("newsletter") === "on", whatsapp: d.get("whatsapp") === "on" };
    state.contactDraft = { first_name: c.first_name, last_name: c.last_name, email: c.email, postal_code: c.postal_code, phone: c.phone, wants_consultation: c.wants_consultation };
    save();
    if (!c.first_name || !c.last_name) return (err.textContent = "Bitte geben Sie Vor- und Nachnamen an.");
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(c.email)) return (err.textContent = "Bitte prüfen Sie die E-Mail-Adresse.");
    if (!/^\\d{5}$/.test(c.postal_code)) return (err.textContent = "Bitte geben Sie eine fünfstellige Postleitzahl an.");
    if (!c.consent) return (err.textContent = "Bitte bestätigen Sie die Einwilligung, damit wir Ihnen Ihr Energiekonzept senden dürfen.");
    if (c.whatsapp && !c.phone) return (err.textContent = "Für WhatsApp benötigen wir Ihre Handynummer (Feld Telefon).");
    const token = window.turnstile && tsWidget !== null ? window.turnstile.getResponse(tsWidget) : "";
    if (CFG.siteKey && !token) return (err.textContent = "Bitte warten Sie, bis die Sicherheitsprüfung abgeschlossen ist.");
    if (!state.submissionId) state.submissionId = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random().toString(36).slice(2);
    btn.disabled = true;
    err.textContent = "";
    try {
      const res = await fetch("/f/energiekonzept/anfrage", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ submissionId: state.submissionId, answers: state.a, firstName: c.first_name, lastName: c.last_name, email: c.email,
          postalCode: c.postal_code, phone: c.phone, wantsConsultation: c.wants_consultation, consent: c.consent, newsletter: c.newsletter, whatsapp: c.whatsapp,
          website: v("website"), turnstileToken: token, formName: CFG.source, pageUrl: CFG.pageUrl || document.referrer || location.href, tracking: window.mcAdMerge ? window.mcAdMerge(CFG.tracking) : CFG.tracking }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.visitor && inFrame) (CFG.origins || []).forEach((o) => { try { window.parent.postMessage({ type: "pv-visitor", token: data.visitor }, o); } catch (e) { /* egal */ } });
        state.submitted = { first_name: c.first_name, email: c.email, wants_consultation: c.wants_consultation, newsletter: c.newsletter };
        state.contactDraft = {};
        render();
        document.getElementById("contact").scrollIntoView({ behavior: "smooth" });
        return;
      }
      err.textContent = data.message || (data.error === "turnstile_failed" ? "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte versuchen Sie es erneut."
        : "Das hat leider nicht geklappt. Bitte versuchen Sie es später erneut oder rufen Sie uns an.");
    } catch (e) {
      err.textContent = "Keine Verbindung. Bitte versuchen Sie es später erneut.";
    }
    btn.disabled = false;
    if (window.turnstile && tsWidget !== null) window.turnstile.reset(tsWidget);
  }

  /* ---------- PDF-Bericht (Druckansicht) ---------- */
  function reportHtml() {
    const a = state.a, r = state.result;
    const label = (id, val) => { const s = SCREENS.find((x) => x.id === id); const o = s && s.options ? s.options.find((x) => x.id === val) : null; return o ? o.label : "–"; };
    const techScreen = SCREENS.find((s) => s.id === "technologies");
    const t = a.technologies || {};
    const techs = techScreen.items.map((it) => (t[it.id] === "present" ? it.label + " (vorhanden)" : t[it.id] === "planned" ? it.label + " (geplant)" : null)).filter(Boolean);
    const tiers = { 1: "Besonders wichtig", 2: "Sinnvolle Ergänzung", 3: "Optional" };
    const name = state.submitted && state.submitted.first_name ? state.submitted.first_name : "";
    return \`<div class="paper">
      <div class="p-band"><div><div class="p-kicker">Persönliches Energiekonzept</div><h1>\${name ? esc(name) : "Ihr Energiekonzept"}</h1><div style="color:#ccc">\${new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "long", year: "numeric" })}</div></div>
        <img src="/f/ek/logo.png" alt="Müller systems GmbH"></div>
      <div class="p-body">
      <h2>Ihre Ausgangslage</h2>
      <table><tbody>
        <tr><td>Gebäude</td><td>\${esc(label("building_type", a.building_type))}</td></tr>
        <tr><td>Situation</td><td>\${esc(label("current_situation", a.current_situation))}</td></tr>
        <tr><td>Stromverbrauch</td><td>\${esc(label("annual_consumption", a.annual_consumption))}</td></tr>
        <tr><td>Vorhanden / geplant</td><td>\${esc(techs.join(", ") || "–")}</td></tr>
        <tr><td>Zeitraum</td><td>\${esc(label("timeframe", a.timeframe))}</td></tr>
      </tbody></table>
      <h2>Ihr Energieprofil</h2>
      \${PROFILE.map((p) => \`<div class="p-bar"><span>\${esc(p.label)}</span><div><i style="width:\${r.profile[p.id] || 0}%"></i></div><span style="color:#777">\${r.profile[p.id] === null ? "offen" : r.profile[p.id] + " %"}</span></div>\`).join("")}
      <h2>Empfohlene Anlagenfunktionen</h2>
      <table><tbody>\${r.recommendations.map((x) => \`<tr><td><strong>\${esc(x.title)}</strong><br><span style="color:#888;font-size:11px">\${tiers[x.tier]}</span></td><td>\${esc(x.reason)}</td></tr>\`).join("")}</tbody></table>
      <h2>Zusammenfassung</h2>
      <p>\${esc(r.summary)}</p>
      <h2>Ihre nächsten Schritte</h2>
      <p>1. Unverbindliches Beratungsgespräch vereinbaren · 2. Vor-Ort-Termin mit Dachaufnahme · 3. Individuelles Angebot mit Wirtschaftlichkeitsberechnung</p>
      <div class="p-foot"><span>Müller systems GmbH · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu</span><span>Empfehlung auf Basis Ihrer Angaben, keine verbindliche Planung.</span></div>
      </div></div>\`;
  }
  function showReport() {
    const m = document.createElement("div");
    m.className = "modal";
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-label", "PDF-Bericht");
    m.innerHTML = \`<div class="modal-box"><div class="modal-head"><strong>Ihr persönlicher Ergebnisbericht</strong><span style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn small" data-act="print">Drucken / als PDF speichern</button><button class="btn small secondary" data-act="close">Schließen</button></span></div><div class="paper-wrap">\${reportHtml()}</div></div>\`;
    document.body.appendChild(m);
    toTop();
  }

  /* ---------- Bedienung (ein Klick-Verteiler statt Inline-Handlern, wegen Content-Security-Policy) ---------- */
  let advanceTimer = null;
  document.addEventListener("click", (e) => {
    const modal = document.querySelector(".modal");
    if (modal && e.target === modal) { modal.remove(); return; }
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act, q = el.dataset.q, raw = el.dataset.v;
    if (act === "start") { state.view = "flow"; go(Math.max(0, Math.min(state.pos, flow().length - 1))); }
    else if (act === "reset") { state = fresh(); try { sessionStorage.removeItem(STORE_KEY); } catch (er) { /* egal */ } render(); toTop(); }
    else if (act === "back") { if (state.view === "result") { state.view = "flow"; go(flow().length - 1); } else go(state.pos - 1); }
    else if (act === "next") go(state.pos + 1);
    else if (act === "edit") { state.view = "flow"; go(0); }
    else if (act === "retry") { state.result = null; render(); }
    else if (act === "answer") {
      const s = SCREENS.find((x) => x.id === q);
      state.a[q] = s.kind === "scale" && raw !== UNKNOWN ? Number(raw) : raw;
      state.result = null;
      prune();
      render();
      clearTimeout(advanceTimer);
      advanceTimer = setTimeout(() => go(state.pos + 1), 220);
    } else if (act === "toggle") {
      const s = SCREENS.find((x) => x.id === q);
      let cur = Array.isArray(state.a[q]) ? state.a[q].slice() : [];
      const o = s.options.find((x) => x.id === raw);
      if (cur.includes(raw)) cur = cur.filter((x) => x !== raw);
      else cur = o.exclusive ? [raw] : cur.filter((x) => !(s.options.find((y) => y.id === x) || {}).exclusive).concat(raw);
      state.a[q] = cur;
      state.result = null;
      render();
    } else if (act === "tech") {
      state.a[q] = Object.assign({}, state.a[q] || {}, { [el.dataset.item]: raw });
      state.result = null;
      render();
    } else if (act === "report") showReport();
    else if (act === "print") window.print();
    else if (act === "close") { const mm = el.closest(".modal"); if (mm) mm.remove(); }
    else if (act === "form") {
      const box = document.getElementById("contact");
      if (raw === "consult") { const cb = box.querySelector('input[name="wants_consultation"]'); if (cb) cb.checked = true; }
      box.scrollIntoView({ behavior: "smooth" });
      post({ type: "pv-anfrage-scroll", offset: box.offsetTop });
      setTimeout(() => { const f = box.querySelector('input[name="first_name"]'); if (f) f.focus({ preventScroll: true }); }, 400);
    }
  });
  document.addEventListener("submit", (e) => { if (e.target.id === "ecForm") { e.preventDefault(); submit(e.target); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { const m = document.querySelector(".modal"); if (m) m.remove(); } });

  render();
})();
`;
