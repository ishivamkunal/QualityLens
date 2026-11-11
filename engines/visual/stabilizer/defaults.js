'use strict';

/**
 * defaults.js — Tunable thresholds & configuration defaults for the Visual Engine.
 *
 * All values are env-overridable so tuning doesn't require editing files.
 * Settings here are consumed by the stabilizer modules and runtime-handler.
 */

function env(name, fallback) {
  const v = process.env[name];
  return v !== undefined ? v : fallback;
}

function envNum(name, fallback) {
  const v = process.env[name];
  if (v !== undefined) { const n = Number(v); if (Number.isFinite(n)) return n; }
  return fallback;
}

const DEFAULTS = {

  // ── Navigation ──────────────────────────────────────────────────────────
  // Page load timeout (clamped 10s–60s). We wait for 'domcontentloaded',
  // not 'load', so the smart stabilizer owns settle decisions.
  navTimeoutMs: Math.min(60000, Math.max(10000, envNum('VQA_NAV_TIMEOUT_MS', 30000))),

  // ── Capture parallelism ────────────────────────────────────────────────
  // Number of pages BackstopJS captures concurrently (clamped 1–12).
  captureConcurrency: Math.min(12, Math.max(1, envNum('VQA_CAPTURE_CONCURRENCY', 3))),

  // ── Chunking ────────────────────────────────────────────────────────────
  // Scenarios per BackstopJS child process (clamped 1–200).
  chunkSize: Math.min(200, Math.max(1, envNum('VQA_CHUNK_SIZE', 20))),

  // ── Transient retry ────────────────────────────────────────────────────
  maxRetryAttempts: Math.min(10, Math.max(0, envNum('VQA_MAX_RETRIES', 4))),

  // ── Stability gate ─────────────────────────────────────────────────────
  visualStability: {
    pollIntervalMs:        envNum('VISUAL_STABILITY_POLL_MS', 250),
    pixelDiffThresholdPct: envNum('VISUAL_STABILITY_THRESHOLD', 0.5),
    requiredStableFrames:  envNum('VISUAL_STABILITY_FRAMES', 2),
    timeoutMs:             envNum('VISUAL_STABILITY_TIMEOUT_MS', 2000),
  },

  // ── DOM quiet gate ─────────────────────────────────────────────────────
  domQuietMs:    envNum('VQA_DOM_QUIET_MS', 500),
  domQuietCapMs: envNum('VQA_DOM_QUIET_CAP_MS', 6000),

  // ── Entry gates ────────────────────────────────────────────────────────
  gateProbeMs:      envNum('VQA_GATE_PROBE_MS', 5000),
  gateNavTimeoutMs: Math.min(15000, Math.max(1000, envNum('VQA_GATE_NAV_TIMEOUT_MS', 4000))),

  // ── Post-interaction settle ────────────────────────────────────────────
  postInteractionWait: 2000,

  // ── Fonts ──────────────────────────────────────────────────────────────
  fontTimeoutMs: Math.min(15000, Math.max(250, envNum('VQA_FONT_TIMEOUT_MS', 2000))),

  // ── Lazy loads ─────────────────────────────────────────────────────────
  // Budget for the bounded top-to-bottom scroll that wakes lazy content.
  lazyLoadTimeoutMs: Math.min(45000, Math.max(500, envNum('VQA_LAZYLOAD_TIMEOUT_MS', 12000))),
  lazyScrollStepPct: 0.9,

  // ── Unstable zones ─────────────────────────────────────────────────────
  unstableZones: {},

  // ── Mis-match classification ───────────────────────────────────────────
  misMatchIgnoreBelow: 1.5,
};

module.exports = { DEFAULTS, envNum };
