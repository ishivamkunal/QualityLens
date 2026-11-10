'use strict';

let chalk;
try {
  chalk = require('chalk');
} catch {
  chalk = { blue: s=>s, green: s=>s, yellow: s=>s, red: s=>s, gray: s=>s, bold: s=>s };
}

const PREFIX = '[QA]';
const DEBUG  = process.env.DEBUG === 'true' || process.env.VQA_DEBUG === 'true';

module.exports = {
  info   (msg, ...a) { console.log(chalk.blue(`${PREFIX} ℹ️  ${msg}`), ...a); },
  success(msg, ...a) { console.log(chalk.green(`${PREFIX} ✅ ${msg}`), ...a); },
  warn   (msg, ...a) { console.warn(chalk.yellow(`${PREFIX} ⚠️  ${msg}`), ...a); },
  error  (msg, ...a) { console.error(chalk.red(`${PREFIX} ❌ ${msg}`), ...a); },
  debug  (msg, ...a) { if (DEBUG) console.log(chalk.gray(`${PREFIX} 🔍 ${msg}`), ...a); },
  section(title)     { console.log(chalk.blue(`\n${PREFIX} ─── ${title} ───`)); },
};
