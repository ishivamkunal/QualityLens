"use strict";

/**
 * run-cache.js — remember what was computed from a finished run.
 *
 * A finished run is sealed: its files do not change. Reading and grouping
 * hundreds of result files again on every click made each screen wait. This
 * keeps the serialised answer, keyed by a signature of everything it depends
 * on, so a change on disk (a new run, a triage decision, a deleted run) gives
 * a new signature and the stale answer is never served.
 *
 * Bounded: least recently used answers leave first once the total passes
 * MAX_BYTES. Nothing is written to disk.
 */

const fs = require("fs");
const path = require("path");

const MAX_BYTES = 96 * 1024 * 1024;

/** mtime, size and inode of a file or folder; "-" when it does not exist. */
function stamp(file) {
  try {
    const s = fs.statSync(file);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch (_) {
    return "-";
  }
}

/** What one run's own results depend on. */
const runSignature = (runDir) => `${stamp(runDir)}|${stamp(path.join(runDir, "run-summary.json"))}`;

/** What a run's issue history depends on: its site's runs and triage too. */
function historySignature(runDir) {
  const site = path.dirname(path.dirname(runDir));
  return `${runSignature(runDir)}|${stamp(path.dirname(runDir))}|${stamp(path.join(site, "triage.json"))}`;
}

function createRunCache(maxBytes = MAX_BYTES) {
  const entries = new Map(); // key -> { signature, value, bytes }
  let total = 0;

  function drop(key) {
    const e = entries.get(key);
    if (!e) return;
    total -= e.bytes;
    entries.delete(key);
  }

  /** The remembered value, or compute() stored under this signature. */
  function get(key, signature, compute, sizeOf = (v) => (typeof v === "string" ? v.length * 2 : 512)) {
    const hit = entries.get(key);
    if (hit && hit.signature === signature) {
      entries.delete(key); // most recently used goes last
      entries.set(key, hit);
      return hit.value;
    }
    const value = compute();
    drop(key);
    const bytes = sizeOf(value);
    if (bytes <= maxBytes) {
      entries.set(key, { signature, value, bytes });
      total += bytes;
      while (total > maxBytes) drop(entries.keys().next().value);
    }
    return value;
  }

  /**
   * Serialised JSON for a run. A run still being written has no summary yet
   * and is computed every time.
   */
  function json(kind, runDir, signature, compute) {
    if (!fs.existsSync(path.join(runDir, "run-summary.json"))) return JSON.stringify(compute());
    return get(`${kind}\n${runDir}`, signature, () => JSON.stringify(compute()));
  }

  return { get, json, drop, stats: () => ({ entries: entries.size, bytes: total }) };
}

module.exports = { createRunCache, runSignature, historySignature, stamp };
