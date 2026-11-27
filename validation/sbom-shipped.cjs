'use strict';

/**
 * sbom-shipped.cjs — CycloneDX 1.6 SBOM of the npm packages the Windows
 * installer actually ships (desktop/stage/app/node_modules), with licences.
 * cyclonedx-npm over the repository over-counts: npm treats the linked
 * BackstopJS fork's development tools as production dependencies.
 *
 *   node scripts/desktop-stage.cjs && node validation/sbom-shipped.cjs
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'desktop', 'stage', 'app');
const comps = new Map();

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (name.startsWith('@')) { walk(full); continue; }
    const pj = path.join(full, 'package.json');
    if (fs.existsSync(pj)) {
      try {
        const p = JSON.parse(fs.readFileSync(pj, 'utf8'));
        if (p.name && p.version) {
          const key = `${p.name}@${p.version}`;
          const license = typeof p.license === 'string' ? p.license : p.license && p.license.type ? p.license.type : Array.isArray(p.licenses) ? p.licenses.map((l) => l.type || l).join(' OR ') : null;
          if (!comps.has(key)) comps.set(key, { type: 'library', name: p.name, version: p.version, purl: `pkg:npm/${p.name.replace('@', '%40')}@${p.version}`, licenses: license ? [{ expression: license }] : [] });
        }
      } catch (_) { /* skip unreadable */ }
    }
    walk(path.join(full, 'node_modules'));
  }
}

walk(path.join(APP, 'node_modules'));
const app = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.6',
  serialNumber: `urn:uuid:${crypto.randomUUID()}`,
  version: 1,
  metadata: { timestamp: new Date().toISOString(), component: { type: 'application', name: app.name, version: app.version, licenses: [{ license: { id: 'MIT' } }] }, tools: { components: [{ type: 'application', name: 'validation/sbom-shipped.cjs' }] } },
  components: [...comps.values()].sort((a, b) => a.name.localeCompare(b.name)),
};
fs.mkdirSync(path.join(ROOT, 'sbom'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'sbom', 'installer-npm.cdx.json'), JSON.stringify(bom, null, 2));
const byLicense = {};
for (const c of comps.values()) { const l = (c.licenses[0] && c.licenses[0].expression) || 'UNKNOWN'; byLicense[l] = (byLicense[l] || 0) + 1; }
console.log(`${comps.size} shipped npm packages`);
console.log(Object.entries(byLicense).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${n} ${l}`).join('\n'));
