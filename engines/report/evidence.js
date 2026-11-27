'use strict';

/**
 * evidence.js — tamper-evident seals for finished runs.
 *
 * The same format as `qlens seal` / `qlens verify` (native/src/evidence.rs),
 * so either side can verify what the other sealed. The server seals with the
 * native engine when it is available and with this code otherwise.
 *
 *   file hashes  SHA-256 of every file in the run folder (evidence.json and
 *                scratch folders excluded), paths with "/"
 *   root         SHA-256 over "sha256  path\n" lines sorted by path
 *   chain        SHA-256(previous run's chain || root); the first run of a
 *                site uses 64 zeros
 *   signature    HMAC-SHA-256(chain) with QL_EVIDENCE_KEY, when set
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MANIFEST = 'evidence.json';
const GENESIS = '0'.repeat(64);
const SKIP_DIRS = new Set(['.linkscan_tmp']);

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 16);
  let size = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      size += n;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha256: hash.digest('hex') };
}

function listFiles(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && !(current === dir && entry.name === MANIFEST)) {
        files.push({ full, path: path.relative(dir, full).split(path.sep).join('/') });
      }
    }
  };
  walk(dir);
  return files;
}

const byPath = (a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

/** Hash without blocking the event loop (the server stays responsive). */
async function inventoryAsync(dir) {
  const out = [];
  for (const f of listFiles(dir)) {
    const hash = crypto.createHash('sha256');
    let size = 0;
    for await (const chunk of fs.createReadStream(f.full, { highWaterMark: 1 << 20 })) {
      size += chunk.length;
      hash.update(chunk);
    }
    out.push({ path: f.path, size, sha256: hash.digest('hex') });
  }
  return out.sort(byPath);
}

function inventory(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile()) {
        if (current === dir && entry.name === MANIFEST) continue;
        files.push({ path: path.relative(dir, full).split(path.sep).join('/'), ...hashFile(full) });
      }
    }
  };
  walk(dir);
  // Byte order, the same as Rust's String ordering.
  return files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

const rootOf = (files) => sha256(files.map((f) => `${f.sha256}  ${f.path}\n`).join(''));
const chainOf = (previousChain, root) => sha256(previousChain + root);
const keyBytes = () => (process.env.QL_EVIDENCE_KEY ? Buffer.from(process.env.QL_EVIDENCE_KEY) : null);
const sign = (key, chain) => crypto.createHmac('sha256', key).update(chain).digest('hex');

function readManifest(dir) {
  const file = path.join(dir, MANIFEST);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function previousSealed(dir) {
  const parent = path.dirname(dir);
  const me = path.basename(dir);
  const older = fs.readdirSync(parent, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name < me)
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const name of older) {
    try {
      const m = readManifest(path.join(parent, name));
      if (m) return { run: name, chain: m.chain };
    } catch (_) { /* unreadable seal: keep looking */ }
  }
  return null;
}

function seal(dir, { force = false, sealedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), files: given = null } = {}) {
  if (!fs.statSync(dir).isDirectory()) throw new Error(`${dir} is not a run folder`);
  if (!force && fs.existsSync(path.join(dir, MANIFEST))) throw new Error(`${dir} is already sealed; verify it instead`);
  const files = given || inventory(dir);
  const root = rootOf(files);
  const previous = previousSealed(dir);
  const chain = chainOf(previous ? previous.chain : GENESIS, root);
  const key = keyBytes();
  const manifest = {
    algorithm: 'sha256',
    run: path.basename(dir),
    sealedAt,
    fileCount: files.length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
    root,
    previous,
    chain,
    signature: key ? sign(key, chain) : null,
    files,
  };
  const tmp = path.join(dir, `${MANIFEST}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  fs.renameSync(tmp, path.join(dir, MANIFEST));
  return manifest;
}

const unsealed = (run) => ({ status: 'unsealed', run, sealedAt: null, fileCount: 0, changed: [], missing: [], added: [], rootMatches: false, chainMatches: false, previousMatches: null, signatureValid: null, signed: false });

function verify(dir) {
  const m = readManifest(dir);
  return m ? judge(dir, m, inventory(dir)) : unsealed(path.basename(dir));
}

/** Async verify for the server: the native engine when present, else streamed hashing. */
async function verifyRun(dir) {
  try {
    const { nativeBinary, runNative } = require('../native/qlens');
    if (nativeBinary()) {
      const { result } = await runNative(['verify', dir], { timeoutMs: 300000 });
      if (result && result.status) {
        delete result.schema;
        return { ...result, engine: 'qlens' };
      }
    }
  } catch (_) { /* fall back below */ }
  const m = readManifest(dir);
  return { ...(m ? judge(dir, m, await inventoryAsync(dir)) : unsealed(path.basename(dir))), engine: 'js' };
}

function judge(dir, m, files) {
  const run = path.basename(dir);
  const now = new Map(files.map((f) => [f.path, f]));
  const sealed = new Map(m.files.map((f) => [f.path, f]));
  const changed = [...sealed].filter(([p, f]) => now.has(p) && now.get(p).sha256 !== f.sha256).map(([p]) => p).sort();
  const missing = [...sealed.keys()].filter((p) => !now.has(p)).sort();
  const added = [...now.keys()].filter((p) => !sealed.has(p)).sort();
  const rootMatches = rootOf(m.files) === m.root;
  const chainMatches = chainOf(m.previous ? m.previous.chain : GENESIS, m.root) === m.chain;
  let previousMatches = null;
  if (m.previous) {
    try {
      const pm = readManifest(path.join(path.dirname(dir), m.previous.run));
      if (pm) previousMatches = pm.chain === m.previous.chain;
    } catch (_) { previousMatches = false; }
  }
  const key = keyBytes();
  let signatureValid = null;
  if (key) {
    if (!m.signature || !/^[0-9a-f]{64}$/.test(m.signature)) signatureValid = false;
    else signatureValid = crypto.timingSafeEqual(Buffer.from(sign(key, m.chain), 'hex'), Buffer.from(m.signature, 'hex'));
  }
  const intact = !changed.length && !missing.length && !added.length && rootMatches && chainMatches && previousMatches !== false && signatureValid !== false;
  return {
    status: intact ? 'intact' : 'tampered', run, sealedAt: m.sealedAt, fileCount: m.fileCount,
    changed, missing, added, rootMatches, chainMatches, previousMatches, signatureValid, signed: !!m.signature,
  };
}

/** Seal with the native engine when present (faster on large runs), else here. */
async function sealRun(dir) {
  try {
    const { nativeBinary, runNative } = require('../native/qlens');
    if (nativeBinary()) {
      const { result } = await runNative(['seal', dir], { timeoutMs: 120000 });
      if (result && result.status === 'sealed') return { ...result, engine: 'qlens' };
    }
  } catch (_) { /* fall through to the JavaScript implementation */ }
  if (fs.existsSync(path.join(dir, MANIFEST))) throw new Error(`${dir} is already sealed; verify it instead`);
  const m = seal(dir, { files: await inventoryAsync(dir) });
  return { status: 'sealed', run: m.run, sealedAt: m.sealedAt, fileCount: m.fileCount, totalBytes: m.totalBytes, root: m.root, chain: m.chain, previous: m.previous, signed: !!m.signature, engine: 'js' };
}

module.exports = { seal, verify, verifyRun, sealRun, inventoryAsync, inventory, rootOf, chainOf, readManifest, MANIFEST, GENESIS };
