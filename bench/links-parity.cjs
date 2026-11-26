'use strict';
// Link checker parity and timing: the JavaScript validator versus
// `qlens links` on the same link data, with in-browser evidence removed so
// both engines must check every link over the network.
//   node bench/links-parity.cjs <link-data-dir>
// Live network: results can differ when a site answers differently between
// the two runs; such links are listed, not hidden.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateLinks } = require('../engines/link/validator');
const { runNative, nativeBinary } = require('../engines/native/qlens');

(async () => {
  const src = process.argv[2];
  if (!src || !nativeBinary()) { console.error('usage: node bench/links-parity.cjs <link-data-dir> (needs the qlens binary)'); process.exit(2); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-links-'));
  for (const f of fs.readdirSync(src).filter((n) => n.endsWith('.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(src, f), 'utf8'));
    data.links = (data.links || []).map(({ verifiedInBrowser, browserStatus, browserFinalUrl, browserError, browserTitle, ...rest }) => rest);
    fs.writeFileSync(path.join(dir, f), JSON.stringify(data));
  }
  const mem = () => Math.round(process.memoryUsage().rss / 1048576);
  let t = Date.now();
  const js = await validateLinks(dir, {});
  const jsMs = Date.now() - t;
  const jsRss = mem();
  t = Date.now();
  const { result: rs } = await runNative(['links', dir]);
  const nativeMs = Date.now() - t;
  const cat = (pages) => new Map(pages.flatMap((p) => p.links.map((l) => [`${p.pageUrl}|${l.href}|${l.text}`, l.category])));
  const a = cat(js.pages);
  const b = cat(rs.pages);
  const differ = [...a].filter(([k, v]) => b.get(k) !== v).map(([k, v]) => ({ link: k.split('|')[1], js: v, native: b.get(k) }));
  console.log(JSON.stringify({
    links: a.size,
    uniqueChecked: rs.checkedServerSide,
    jsMs, nativeMs,
    jsSummary: js.summary, nativeSummary: rs.summary,
    jsProcessRssMb: jsRss,
    categoryDifferences: differ.length,
    examples: differ.slice(0, 10),
  }, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
})();
