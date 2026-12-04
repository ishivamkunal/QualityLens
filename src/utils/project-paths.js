'use strict';

/**
 * project-paths.js — Single source of truth for every folder/path in the tool.
 *
 * Every file (server, CLI, engine scripts) imports this so all paths agree.
 * Paths are computed relative to PROJECT_ROOT (the directory containing package.json).
 */

const path = require('path');
const fs   = require('fs');

// Load .env file before anything else so env vars are available to all modules
try { require('dotenv').config(); } catch (_) { /* dotenv optional */ }

// Walk up from this file to find package.json → that's PROJECT_ROOT
let PROJECT_ROOT = __dirname;
for (let i = 0; i < 10; i++) {
  if (fs.existsSync(path.join(PROJECT_ROOT, 'package.json'))) break;
  PROJECT_ROOT = path.dirname(PROJECT_ROOT);
}

// ── Top-level directories ──────────────────────────────────────────────────────
// Installed copies put results in the user's app-data folder, so uninstalling
// the program can never delete a customer's runs, baselines or reports. The
// HTTP route is still /backstop_data/ — only the physical folder moves.
const BACKSTOP_DATA    = process.env.QL_BACKSTOP_DATA_DIR
  ? path.resolve(process.env.QL_BACKSTOP_DATA_DIR)
  : path.join(PROJECT_ROOT, 'backstop_data');
const STUDIO_DIR       = path.join(PROJECT_ROOT, 'studio');
const ENGINES_DIR      = path.join(PROJECT_ROOT, 'engines');
const SRC_DIR          = path.join(PROJECT_ROOT, 'src');
const UTILS_DIR        = path.join(SRC_DIR, 'utils');
const ENV_FILE         = path.join(PROJECT_ROOT, '.env');

// ── Engine sub-directories ──────────────────────────────────────────────────────
const RUNTIME_DIR        = path.join(ENGINES_DIR, 'visual', 'runtime');
const STABILIZER_DIR     = path.join(ENGINES_DIR, 'visual', 'stabilizer');
const LINK_DIR           = path.join(ENGINES_DIR, 'link');
const AUDIT_DIR          = path.join(ENGINES_DIR, 'audit');

// ── Per-project output (projects/<slug>/)
const PROJECTS_DIR = path.join(BACKSTOP_DATA, 'projects');

// ── Saved configs
// QL_SAVED_CONFIGS_DIR moves them out of the program folder (the desktop app
// sets it, so an uninstall or upgrade never deletes a user's setups).
const SAVED_CONFIGS_DIR = process.env.QL_SAVED_CONFIGS_DIR
  ? path.resolve(process.env.QL_SAVED_CONFIGS_DIR)
  : path.join(STUDIO_DIR, 'saved-configs');

// ── Logs (per-run logs)
const LOGS_DIR = path.join(BACKSTOP_DATA, 'logs');

// ── Per-run snapshot profile helper
function projectPaths(slug, runId) {
  const base = path.join(PROJECTS_DIR, slug);
  const run  = path.join(base, 'runs', runId);

  // Baselines: persistent in baseline mode, per-run in cross-env mode
  // (caller chooses by setting crossEnv bool)
  const referenceDir = path.join(base, 'reference');
  const stagingDir   = path.join(base, '.reference_staging');

  return {
    base,
    run,
    referenceDir,
    stagingDir,

    // Screenshots
    bitmapsReference: path.join(referenceDir, 'bitmaps_reference'),
    bitmapsTest:      path.join(run, 'bitmaps_test'),
    htmlReportDir:    path.join(run, 'html_report'),
    ciReportDir:      path.join(run, 'ci_report'),

    // Link checker
    linkDataDir:   path.join(run, 'link-data'),
    linkReport:    path.join(run, 'link-report.html'),
    linkResults:   path.join(run, 'link-results.json'),

    // Console error checker
    consoleDataDir: path.join(run, 'console-data'),
    consoleReport:  path.join(run, 'console-report.html'),
    consoleExcel:   path.join(run, 'console-errors.xlsx'),

    // Image checker
    imageDataDir:  path.join(run, 'image-data'),
    imageReport:   path.join(run, 'image-report.html'),
    imageResults:  path.join(run, 'image-results.json'),

    // Lighthouse audit
    lighthouseDir:   path.join(run, 'lighthouse'),
    auditReport:     path.join(run, 'audit-report.html'),
    auditInput:      path.join(run, 'audit-input.json'),
    auditResults:    path.join(run, 'audit-results.json'),

    // Layout & Overlap checker
    layoutDataDir: path.join(run, 'layout-data'),
    layoutReport:  path.join(run, 'layout-report.html'),

    // Health / smoke check
    healthDataDir: path.join(run, 'health-data'),
    healthReport:  path.join(run, 'health-report.html'),
    healthResults: path.join(run, 'health-results.json'),

    // Accessibility (axe-core, WCAG)
    a11yDataDir:   path.join(run, 'a11y-data'),
    a11yReport:    path.join(run, 'a11y-report.html'),
    a11yResults:   path.join(run, 'a11y-results.json'),

    // Scan runner + machine-readable run summary
    thumbsDir:     path.join(run, 'scan-thumbs'),
    runPlan:       path.join(run, 'run-plan.json'),
    scanSummary:   path.join(run, 'scan-summary.json'),
    runSummary:    path.join(run, 'run-summary.json'),
    auditHistory:  path.join(base, 'audit-history.json'),

    // Temporary scan directory for links-only
    linkscanDir:   path.join(run, '.linkscan_tmp'),
  };
}

// ── Runtime config file paths (generated per run, gitignored) ──────────────────
const RUNTIME_CONFIG_PATH     = path.join(PROJECT_ROOT, 'runtime-config.json');
const RUNTIME_BACKSTOP_PATH   = path.join(PROJECT_ROOT, 'runtime-backstop.json');

/**
 * Where the generated run configuration lives. Each run writes its own copy
 * into its run folder and hands that folder to its child processes through
 * QL_RUNTIME_DIR, so two runs can never read each other's settings. Without
 * the variable (older scripts) the project root is used.
 */
function runtimeDir() {
  return process.env.QL_RUNTIME_DIR ? path.resolve(process.env.QL_RUNTIME_DIR) : PROJECT_ROOT;
}
const runtimeConfigPath = () => path.join(runtimeDir(), 'runtime-config.json');
const runtimeBackstopPath = () => path.join(runtimeDir(), 'runtime-backstop.json');

module.exports = {
  PROJECT_ROOT,
  BACKSTOP_DATA,
  STUDIO_DIR,
  ENGINES_DIR,
  SRC_DIR,
  UTILS_DIR,
  ENV_FILE,
  RUNTIME_DIR,
  STABILIZER_DIR,
  LINK_DIR,
  AUDIT_DIR,
  PROJECTS_DIR,
  SAVED_CONFIGS_DIR,
  LOGS_DIR,
  RUNTIME_CONFIG_PATH,
  RUNTIME_BACKSTOP_PATH,
  runtimeDir,
  runtimeConfigPath,
  runtimeBackstopPath,
  projectPaths,
};
