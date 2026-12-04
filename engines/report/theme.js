'use strict';

/**
 * engines/report/theme.js — shared shell for the self-contained HTML reports.
 * One <head>, one set of tokens, light and dark, no external requests.
 */

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** JSON that is safe inside a <script> element. */
function jsonForScript(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Only http(s) URLs may become a link target or image source. */
function safeUrl(value) {
  const text = String(value || '');
  return /^https?:\/\//i.test(text) ? text : '';
}

/**
 * The dashboard's own faces (Geist, Geist Mono; SIL OFL) embedded as data
 * URIs, so a report opened anywhere, offline, looks like the app. Latin
 * subset only; other scripts fall back to the system face.
 */
const FONT_CSS = (() => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', '..', 'studio', 'app', 'fonts');
  const face = (family, file) => {
    try {
      const data = fs.readFileSync(path.join(dir, file)).toString('base64');
      return `@font-face{font-family:"${family}";font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
    } catch (_) {
      return '';
    }
  };
  return face('Geist', 'geist-latin.woff2') + face('Geist Mono', 'geist-mono-latin.woff2');
})();

// Measured Ledger, the same system as the dashboard: warm paper, ink,
// hairline rules instead of boxes, status as a square and a word.
const BASE_CSS = `${FONT_CSS}
:root{--bg:#FAFAF9;--panel:#fff;--panel-2:#F3F2EF;--line:#E6E3DE;--line-strong:#D3CFC8;--text:#111316;--muted:#5C6066;
  --accent:#9E4A17;--accent-bg:#F7EBE1;
  --good:#1F6B3A;--good-bg:#E7F2EA;--warn:#8A5A00;--warn-bg:#FAF0DA;--bad:#B42318;--bad-bg:#FBEAE7;
  --info:#3E5C76;--info-bg:#E9EEF3;--radius:8px;--font:"Geist",system-ui,-apple-system,"Segoe UI",sans-serif;--mono:"Geist Mono",ui-monospace,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#141312;--panel:#1B1A18;--panel-2:#22201E;--line:#2D2B28;--line-strong:#3E3B37;--text:#EEECE8;--muted:#ABA79F;
  --accent:#EE9A5C;--accent-bg:#2E2118;
  --good:#6CC08A;--good-bg:#17261C;--warn:#E2B04A;--warn-bg:#2B2313;--bad:#F0766A;--bad-bg:#2F1816;--info:#93B2CD;--info-bg:#18222C}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1280px;padding:40px 32px 80px;background:var(--bg);color:var(--text);font:400 14px/1.55 var(--font);-webkit-font-smoothing:antialiased}
h1{font-size:34px;font-weight:400;line-height:1.1;margin:0 0 8px;letter-spacing:-.035em}
h2{font-size:20px;font-weight:500;margin:40px 0 12px;letter-spacing:-.02em}
strong,b{font-weight:500}
.sub{color:var(--muted);font-size:13px;margin-bottom:28px}
.verdict{display:inline-flex;align-items:center;gap:8px;font-size:14px;margin-bottom:22px}
.verdict::before{content:"";width:9px;height:9px;border-radius:2px;background:currentColor}
.verdict.clean{color:var(--good)}.verdict.issues{color:var(--bad)}.verdict.review{color:var(--warn)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));border-top:1px solid var(--text);margin-bottom:28px}
.tile{background:none;border:0;border-bottom:1px solid var(--line);border-radius:0;padding:14px 16px 14px 0;text-align:left;cursor:pointer;font:inherit;color:inherit}
.tile:hover .l{color:var(--text)}.tile[aria-pressed=true]{background:var(--accent-bg)}
.tile .n{font:400 28px/1.1 var(--mono);letter-spacing:-.03em;font-variant-numeric:tabular-nums}.tile .l{font-size:13px;color:var(--muted)}
.tile.bad .n{color:var(--bad)}.tile.warn .n{color:var(--warn)}.tile.good .n{color:var(--text)}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
.toolbar input,.toolbar select{background:var(--panel);border:1px solid var(--line-strong);color:var(--text);border-radius:var(--radius);height:34px;padding:0 10px;font:inherit}
.toolbar input:focus,.toolbar select:focus{outline:2px solid var(--accent);outline-offset:1px}
.toolbar input{min-width:260px}
.btn{background:var(--panel);border:1px solid var(--line-strong);color:var(--text);border-radius:var(--radius);height:34px;padding:0 12px;font:inherit;font-weight:500;cursor:pointer}
.btn:hover{background:var(--panel-2)}
details.page{border-top:1px solid var(--line);margin:0}
details.page:last-of-type{border-bottom:1px solid var(--line)}
details.page>summary{padding:14px 4px;cursor:pointer;font-weight:500;display:flex;gap:12px;align-items:center;flex-wrap:wrap;list-style:none}
details.page>summary::-webkit-details-marker{display:none}
details.page>summary:hover{color:var(--accent)}
details.page>summary .meta{color:var(--muted);font-weight:400;font-size:13px}
details.page>summary .spacer{flex:1}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{text-align:left;font-size:13px;font-weight:400;color:var(--muted);padding:10px 12px;border-bottom:1px solid var(--text)}
td{padding:12px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:13px;white-space:nowrap;color:var(--muted)}
.badge::before{content:"";width:7px;height:7px;border-radius:2px;background:currentColor}
.badge.good{color:var(--good)}.badge.bad{color:var(--bad)}.badge.warn{color:var(--warn)}.badge.info{color:var(--info)}.badge.muted{color:var(--muted)}
.loc{color:var(--muted);font-size:13px}.mono{font-family:var(--mono);font-size:12px}
a{color:var(--accent);text-underline-offset:3px}
.empty{padding:40px 24px;text-align:center;color:var(--muted);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.thumb{width:76px;height:54px;border:1px solid var(--line);border-radius:4px;background:var(--panel-2);object-fit:contain}
.shot{width:100%;max-width:340px;border:1px solid var(--line);border-radius:var(--radius);display:block}
ul.reasons{margin:6px 0 0;padding-left:18px}
::selection{background:color-mix(in srgb,var(--accent) 24%,transparent)}
@media (max-width:720px){body{padding:24px 16px 48px}h1{font-size:28px}th,td{padding:8px 8px}.toolbar input{min-width:0;flex:1}}
@media print{body{background:#fff;max-width:none}.toolbar{display:none}.tile,details.page{break-inside:avoid}}
`;

/**
 * @param {{title:string, siteName?:string, generatedAt?:string, subtitle?:string, body:string, script?:string, css?:string}} options
 */
function renderPage(options) {
  const when = options.generatedAt ? new Date(options.generatedAt).toLocaleString() : new Date().toLocaleString();
  const subtitle = [options.siteName, options.subtitle, `Generated ${when}`].filter(Boolean).map(esc).join(' · ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(options.title)}${options.siteName ? ' — ' + esc(options.siteName) : ''}</title>
<style>${BASE_CSS}${options.css || ''}</style>
</head>
<body>
<h1>${esc(options.title)}</h1>
<div class="sub">${subtitle}</div>
${options.body}
${options.script ? `<script>${options.script}</script>` : ''}
</body>
</html>`;
}

/** Tokens and fonts only, for reports that keep their own layout CSS. */
const TOKENS_CSS = BASE_CSS.slice(0, BASE_CSS.indexOf('*{box-sizing'));

module.exports = { esc, jsonForScript, safeUrl, renderPage, BASE_CSS, FONT_CSS, TOKENS_CSS };
