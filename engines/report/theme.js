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

const BASE_CSS = `
:root{--bg:#f6f7f9;--panel:#fff;--panel-2:#f0f2f5;--line:#dfe3e8;--text:#15191e;--muted:#5d6672;
  --good:#17803d;--good-bg:#e4f5ea;--warn:#8a5a00;--warn-bg:#fdf1d3;--bad:#b3261e;--bad-bg:#fde7e5;
  --info:#1d5fbf;--info-bg:#e3eefc;--radius:10px;--mono:ui-monospace,SFMono-Regular,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#0f1317;--panel:#171c22;--panel-2:#1e252d;--line:#2a323c;--text:#e8edf2;--muted:#98a3b0;
  --good:#5bd08a;--good-bg:#12301f;--warn:#f2c14e;--warn-bg:#3a2d0b;--bad:#ff8a80;--bad-bg:#401a17;--info:#8ab8ff;--info-bg:#13294a}}
*{box-sizing:border-box}
body{margin:0;padding:28px 32px 64px;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1{font-size:22px;margin:0 0 4px;letter-spacing:-.01em}
h2{font-size:16px;margin:28px 0 10px}
.sub{color:var(--muted);font-size:12.5px;margin-bottom:20px}
.verdict{display:inline-block;padding:6px 12px;border-radius:999px;font-weight:700;font-size:13px;margin-bottom:18px}
.verdict.clean{background:var(--good-bg);color:var(--good)}.verdict.issues{background:var(--bad-bg);color:var(--bad)}.verdict.review{background:var(--warn-bg);color:var(--warn)}
.tiles{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:20px}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:12px 18px;min-width:108px;text-align:left;cursor:pointer;font:inherit;color:inherit}
.tile:hover{border-color:var(--muted)}.tile[aria-pressed=true]{border-color:var(--info);box-shadow:0 0 0 1px var(--info)}
.tile .n{font-size:24px;font-weight:700;line-height:1.1}.tile .l{font-size:11.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.tile.bad .n{color:var(--bad)}.tile.warn .n{color:var(--warn)}.tile.good .n{color:var(--good)}
.toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
.toolbar input,.toolbar select{background:var(--panel);border:1px solid var(--line);color:var(--text);border-radius:8px;padding:7px 10px;font:inherit}
.toolbar input{min-width:240px}
.btn{background:var(--panel);border:1px solid var(--line);color:var(--text);border-radius:8px;padding:7px 12px;font:inherit;cursor:pointer}
.btn:hover{border-color:var(--muted)}
details.page{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px;overflow:hidden}
details.page>summary{padding:12px 16px;cursor:pointer;font-weight:600;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
details.page>summary .meta{color:var(--muted);font-weight:400;font-size:12.5px}
details.page>summary .spacer{flex:1}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);padding:8px 16px;border-top:1px solid var(--line);background:var(--panel-2)}
td{padding:10px 16px;border-top:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap}
.badge.good{background:var(--good-bg);color:var(--good)}.badge.bad{background:var(--bad-bg);color:var(--bad)}
.badge.warn{background:var(--warn-bg);color:var(--warn)}.badge.info{background:var(--info-bg);color:var(--info)}
.badge.muted{background:var(--panel-2);color:var(--muted)}
.loc{color:var(--muted);font-size:12px}.mono{font-family:var(--mono);font-size:12px}
a{color:var(--info)}
.empty{padding:28px;text-align:center;color:var(--muted);background:var(--panel);border:1px dashed var(--line);border-radius:var(--radius)}
.thumb{width:76px;height:54px;border:1px solid var(--line);border-radius:6px;background:var(--panel-2);object-fit:contain}
.shot{width:100%;max-width:340px;border:1px solid var(--line);border-radius:8px;display:block}
ul.reasons{margin:6px 0 0;padding-left:18px}
@media (max-width:720px){body{padding:18px 14px 48px}th,td{padding:8px 10px}.toolbar input{min-width:0;flex:1}}
@media print{body{background:#fff}.toolbar,.tile{break-inside:avoid}details.page{break-inside:avoid}}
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

module.exports = { esc, jsonForScript, safeUrl, renderPage, BASE_CSS };
