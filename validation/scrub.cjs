'use strict';

/**
 * scrub.cjs — remove machine-specific details from validation/out/*.json
 * before they are committed: absolute paths become repository-relative and
 * host names are dropped. Numbers are not touched.
 *
 *   node validation/scrub.cjs
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const forms = [ROOT, ROOT.split(path.sep).join('/'), JSON.stringify(ROOT).slice(1, -1)];
let changed = 0;
for (const dir of [OUT, path.join(OUT, 'security')]) {
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const file = path.join(dir, name);
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    for (const f of forms) text = text.split(f).join('.');
    text = text.replace(/"machine": "[^"(]*\(((?:Intel|AMD)[^"]*)\)"/g, '"machine": "$1"');
    if (text !== before) { fs.writeFileSync(file, text); changed += 1; }
  }
}
console.log(`scrubbed ${changed} file(s)`);
