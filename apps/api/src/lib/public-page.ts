import { escapeHtml } from "./encoding.js";

/** Schlichte öffentliche Seite im Hausstil (Abmeldung, Einstellungen, Umfrage). */
export function publicPage(title: string, body: string, extraCss = ""): string {
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title>
<style>
 body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#ececec;color:#262626;margin:0;line-height:1.5}
 header{background:#fff;padding:16px;text-align:center;border-bottom:4px solid #6FC724} header img{height:40px;width:auto}
 main{max-width:520px;margin:24px auto 48px;background:#fff;padding:28px;border-radius:6px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
 h1{font-size:1.35rem;margin-top:0;text-transform:uppercase;letter-spacing:.02em}
 fieldset{border:0;padding:0;margin:20px 0} legend{font-weight:700;margin-bottom:8px} legend small{font-weight:400;color:#666}
 .opt{display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border:1px solid #ddd;border-radius:6px;margin-bottom:6px;cursor:pointer}
 .opt:hover{border-color:#6FC724} .opt input{margin-top:4px;accent-color:#4f9a14;width:18px;height:18px;flex:none}
 .opt small{display:block;color:#666;font-size:.85rem}
 button{background:#4f9a14;color:#fff;border:0;border-radius:24px;padding:12px 24px;font-size:1rem;font-weight:700;cursor:pointer}
 button:hover{background:#3f7d10} button.secondary{background:#fff;color:#404040;border:1px solid #888} button.secondary:hover{background:#f3f3f3}
 .ok{background:#eef8e4;border-left:4px solid #6FC724;padding:10px 12px} .muted{color:#666}
 details.leave{margin-top:28px;border-top:1px solid #ddd;padding-top:16px} details.leave summary{cursor:pointer;color:#404040;text-decoration:underline}
 :focus-visible{outline:3px solid #6FC724;outline-offset:2px}
 ${extraCss}
</style></head>
<body><header><img src="/f/logo.png" alt="Müller systems GmbH"></header><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}
