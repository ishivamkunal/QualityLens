'use strict';

/**
 * Idempotent postinstall patch: inject stealth-patch require into BackstopJS
 * runPlaywright.js so CDN/WAF bypass survives `npm install`.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const TARGET = path.join(PROJECT_ROOT, 'node_modules', 'backstopjs', 'core', 'util', 'runPlaywright.js');
const MARKER = "require('../../../../stealth-patch.js')";
const PATCH = "try {\n  require('../../../../stealth-patch.js');\n} catch (_) {}\n";

function main() {
  // Never patch maintained fork source during installation. The original CLI
  // still loads its existing optional launch patch through NODE_OPTIONS.
  try { if (require('../node_modules/backstopjs/package.json').name === '@qualitylens/backstopjs') {
    console.log('[patch-backstop-stealth] Native fork installed; source patch skipped.'); return;
  } } catch (_) {}
  if (!fs.existsSync(TARGET)) {
    console.warn('[patch-backstop-stealth] backstopjs not installed — skipping.');
    return;
  }

  const original = fs.readFileSync(TARGET, 'utf8');
  if (original.includes(MARKER)) {
    console.log('[patch-backstop-stealth] Already patched — OK.');
    return;
  }

  fs.writeFileSync(TARGET, PATCH + original, 'utf8');
  console.log('[patch-backstop-stealth] Injected stealth-patch require into runPlaywright.js');
}

main();
