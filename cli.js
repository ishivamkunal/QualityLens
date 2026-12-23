#!/usr/bin/env node
"use strict";

// Load .env file before anything else
try {
  require("dotenv").config();
} catch (_) {
  /* dotenv optional */
}

// The browser identifies itself honestly (utils/browser-profile.js). Nothing
// here hides automation from the sites under test: a bot wall is reported as
// "not tested", never evaded.
const path = require("path");
const fs = require("fs");

/**
 * cli.js — QualityLens entry point
 *
 *   node cli.js studio     Start the dashboard (port 7891)
 *   node cli.js engine     Engine API only (no dashboard)
 *   node cli.js scan       Visit every page × screen once and collect evidence
 *                          for the links, images, console, layout and health checks
 *   node cli.js links      Validate collected links and write the link report
 *   node cli.js images     Verify collected images and write the image report
 *   node cli.js console    Write the browser-error report (+ Excel)
 *   node cli.js layout     Write the layout report
 *   node cli.js health     Write the health / smoke report
 *   node cli.js audit      Run Lighthouse and write the audit report
 *   --debug                Verbose output
 *
 * Every command reads runtime-config.json (written by the studio) and exits 1
 * when it found problems, so each one can gate a CI job on its own.
 */

if (process.argv.includes("--debug")) {
  process.env.VQA_DEBUG = "true";
}

const log = require("./utils/logger");
const command = process.argv[2] || "studio";

function readConfig() {
  const file = require("./src/utils/project-paths").runtimeConfigPath();
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    // A standalone invocation with no studio config is fine: the fallback
    // output folders apply. Anything else (permissions, EISDIR) is not.
    if (e.code === "ENOENT") return { output: {} };
    log.error(`Could not read ${file}: ${e.message}`);
    process.exit(1);
  }
  try {
    // Windows editors often add a UTF-8 BOM; JSON.parse would reject it and
    // send the command to another run's global folder.
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    log.error(`runtime-config.json is not valid JSON: ${file}\n  ${e.message}`);
    process.exit(1);
  }
}

/**
 * How many JSON evidence files a data folder holds. A folder that was never
 * written, or was emptied, means the check did not run - which is not the
 * same as running and finding nothing.
 */
function evidenceCount(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length;
  } catch (_) {
    return 0;
  }
}

/** A configured absolute path, or a fallback under backstop_data/. */
function outPath(cfg, key, fallbackName) {
  const value = cfg.output && cfg.output[key];
  // Installed copies relocate the results folder; project-paths knows where.
  const { BACKSTOP_DATA } = require("./src/utils/project-paths");
  return value ? path.resolve(__dirname, value) : path.join(BACKSTOP_DATA, fallbackName);
}

/** Basic-auth header and the hosts it may be sent to (never third parties). */
function shieldAuthorization(cfg) {
  const username = process.env.SHIELD_USER;
  if (!username || cfg.shieldApplyToTest === false) return { authorization: "", authHosts: [] };
  const hosts = new Set();
  for (const page of (cfg.scan && cfg.scan.pages) || []) {
    try {
      hosts.add(new URL(page.url).hostname.toLowerCase());
    } catch (_) {}
  }
  return {
    authorization:
      "Basic " +
      Buffer.from(`${username}:${process.env.SHIELD_PASS || ""}`).toString("base64"),
    authHosts: [...hosts],
  };
}

async function main() {
  switch (command) {
    // ── studio (unified: v3 workspace + engine studio on one port) ──────────
    case "studio": {
      const { start } = require("./studio/platform-server");
      start();
      break;
    }

    // ── serve: QualityLens in a browser for a team (see deploy/README.md) ───
    case "serve": {
      const sub = process.argv[3];
      if (!sub) {
        const app = require("./server/gateway").createGateway();
        await app.start();
        for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => app.close().then(() => process.exit(0), () => process.exit(1)));
        return;
      }
      const opt = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
      const dir = path.resolve(process.env.QL_SERVER_DATA || path.join(__dirname, "server-data"));
      const accounts = require("./server/accounts").createAccounts(dir);
      const email = process.argv[4];
      try {
        if (sub === "add-user") {
          const made = await accounts.add({ email, role: opt("role") || "member", workspace: opt("workspace") || "main", workspaceName: opt("workspace-name") });
          console.log(`${made.email} can sign in with this one-time password:\n\n  ${made.password}\n`);
        } else if (sub === "reset-password") {
          const made = await accounts.resetPassword(email);
          console.log(`New one-time password for ${made.email}:\n\n  ${made.password}\n`);
        } else {
          console.log("node cli.js serve                                  start the server\nnode cli.js serve add-user <email> [--role admin|member|viewer] [--workspace name]\nnode cli.js serve reset-password <email>");
          process.exit(sub === "help" || sub === "--help" ? 0 : 1);
        }
      } catch (e) { log.error(e.message); process.exit(1); }
      break;
    }

    // ── engine (engine studio only, isolated legacy runner) ────────────────
    case "engine": {
      const { start } = require("./studio/server");
      start();
      break;
    }

    // ── scan ───────────────────────────────────────────────────────────────
    case "scan": {
      log.section("Page scan");
      const { runScan } = require("./engines/scan/page-scanner");
      const cfg = readConfig();
      const started = Date.now();
      const summary = await runScan({
        cfg,
        onTargetStart: (target) =>
          console.log(`@@target ${JSON.stringify({ ...target, state: "scanning" })}`),
        onProgress: ({ current, total, result }) => {
          console.log(
            `@@target ${JSON.stringify({
              label: result.label,
              viewport: result.viewport,
              state: "done",
              ok: result.ok,
              verdict: result.verdict,
              status: result.status,
              error: result.error || "",
              ms: result.ms,
              thumb: result.thumb || null,
              counts: result.counts || null,
            })}`,
          );
          const took = result.ms ? ` ${(result.ms / 1000).toFixed(1)}s` : "";
          const line = `[${current}/${total}] ${result.label} (${result.viewport})${took}`;
          if (result.ok) log.success(line);
          else log.warn(`${line} — ${result.error || "could not be scanned"}`);
          // Machine-readable progress for the dashboard.
          console.log(`@@progress ${JSON.stringify({ phase: "scan", current, total })}`);
        },
      });
      const summaryPath = cfg.output && cfg.output.scanSummary;
      if (summaryPath)
        fs.writeFileSync(
          summaryPath,
          JSON.stringify({ ...summary, durationMs: Date.now() - started }, null, 2),
          "utf8",
        );
      log.info(
        `Scanned ${summary.scanned}/${summary.total} page × screen combination(s); ${summary.failed} could not be scanned.`,
      );
      // Unreachable pages are a health finding; only a scan with no usable
      // page at all is a failed step.
      process.exit(summary.scanned > 0 && summary.failed < summary.total ? 0 : 1);
    }

    // ── links ──────────────────────────────────────────────────────────────
    case "links": {
      log.section("Link Checker");
      const { validateLinks } = require("./engines/link/validator");
      const { writeLinkReport } = require("./engines/link/link-reporter");
      const cfg = readConfig();
      const linkDataDir = outPath(cfg, "linkDataDir", "link-data");
      const resultsPath = outPath(cfg, "linkResults", "link-results.json");
      const reportPath = outPath(cfg, "linkReport", "link-report.html");

      log.info("Validating links from: " + linkDataDir);
      // An empty data folder means the scan never collected link evidence.
      // Reporting "0 broken links" from it would be a clean pass for a check
      // that did not run.
      if (!evidenceCount(linkDataDir)) {
        log.error(`No link data was collected in ${linkDataDir}. The check did not run, so it cannot pass.`);
        process.exit(1);
      }
      const auth = shieldAuthorization(cfg);
      let results = null;
      // Rust engine first (bounded per-host concurrency, cancellation-safe
      // partial results); the JavaScript validator is the fallback.
      const { nativeBinary, runNative } = require("./engines/native/qlens");
      if (nativeBinary() && fs.existsSync(linkDataDir)) {
        try {
          const args = ["links", linkDataDir];
          for (const host of cfg.linkLeakHosts || []) args.push("--leak-host", host);
          if (cfg.strictTls === true) args.push("--strict-tls");
          const env = {};
          if (auth.authorization) {
            env.QL_LINK_AUTH = auth.authorization;
            args.push("--auth-env", "QL_LINK_AUTH");
            for (const host of auth.authHosts) args.push("--auth-host", host);
          }
          let last = 0;
          const { result } = await runNative(args, {
            env,
            onEvent: (ev) => {
              if (ev.event === "link" && (ev.done - last >= 50 || ev.done === ev.total)) {
                last = ev.done;
                log.info(`  ...${ev.done}/${ev.total} checked (native engine)`);
              }
            },
          });
          results = result;
          log.info(`Native engine checked ${result.checkedServerSide} address(es) the browser had not already verified during the scan, in ${(result.durationMs / 1000).toFixed(1)} s.`);
        } catch (e) {
          log.warn(`Native link engine failed (${e.message}); using the JavaScript engine.`);
        }
      }
      if (!results) {
        results = await validateLinks(linkDataDir, {
          leakHosts: cfg.linkLeakHosts || [],
          strictTls: cfg.strictTls === true,
          ...auth,
        });
      }
      // The reporter owns link-results.json (written beside the report).
      const report = writeLinkReport(results, {
        outputPath: reportPath,
        siteName: cfg.siteName || "",
      });
      if (path.resolve(report.jsonPath) !== path.resolve(resultsPath)) {
        try {
          fs.copyFileSync(report.jsonPath, resultsPath);
        } catch (_) {}
      }

      log.success("Link report: " + reportPath);
      log.info("Summary: " + JSON.stringify(report.summary));
      const failures =
        (report.summary.broken || 0) + (report.summary["env-leak"] || 0);
      process.exit(failures > 0 ? 1 : 0);
    }

    // ── images ─────────────────────────────────────────────────────────────
    case "images": {
      log.section("Image Checker");
      const {
        analyzeImages,
        writeImageReport,
      } = require("./engines/image/image-reporter");
      const cfg = readConfig();
      const imageDataDir = outPath(cfg, "imageDataDir", "image-data");
      const resultsPath = outPath(cfg, "imageResults", "image-results.json");
      const reportPath = outPath(cfg, "imageReport", "image-report.html");

      log.info("Verifying images from: " + imageDataDir);
      if (!evidenceCount(imageDataDir)) {
        log.error(`No image data was collected in ${imageDataDir}. The check did not run, so it cannot pass.`);
        process.exit(1);
      }
      const results = await analyzeImages(imageDataDir, shieldAuthorization(cfg));
      writeImageReport(results, {
        outputPath: reportPath,
        jsonPath: resultsPath,
        siteName: cfg.siteName || "",
      });
      log.success("Image report: " + reportPath);
      log.info("Summary: " + JSON.stringify(results.summary));
      process.exit(results.summary.broken > 0 ? 1 : 0);
    }

    // ── console ────────────────────────────────────────────────────────────
    case "console": {
      log.section("Browser Error Checker");
      const {
        writeConsoleReport,
        writeConsoleExcel,
      } = require("./engines/console/console-reporter");
      const { BLOCKING_TYPES } = require("./engines/console/console-errors");
      const cfg = readConfig();
      const consoleDataDir = outPath(cfg, "consoleDataDir", "console-data");
      const htmlPath = outPath(cfg, "consoleReport", "console-report.html");
      const xlsxPath = outPath(cfg, "consoleExcel", "console-errors.xlsx");

      const pages = [];
      if (fs.existsSync(consoleDataDir)) {
        for (const file of fs
          .readdirSync(consoleDataDir)
          .filter((f) => f.endsWith(".json"))
          .sort()) {
          try {
            const pageData = JSON.parse(
              fs.readFileSync(path.join(consoleDataDir, file), "utf8"),
            );
            if (pageData && pageData.pageUrl) pages.push(pageData);
          } catch (_) {}
        }
      }

      log.info(`Reading browser errors for ${pages.length} page × screen record(s)...`);
      if (!pages.length) {
        log.error(`No browser-error data was collected in ${consoleDataDir}. The check did not run, so it cannot pass.`);
        process.exit(1);
      }
      const reportDir = path.dirname(htmlPath);
      const report = writeConsoleReport(pages, {
        siteName: cfg.siteName || "",
        backstopData: reportDir,
        htmlPath,
        jsonPath: path.join(reportDir, "console-results.json"),
      });
      log.success("Browser error report: " + report.htmlPath);

      try {
        const written = await writeConsoleExcel(pages, {
          siteName: cfg.siteName || "",
          backstopData: reportDir,
          xlsxPath,
        });
        if (written) log.success("Excel workbook: " + written);
        else log.warn("Excel workbook skipped: the exceljs package is not installed (npm install).");
      } catch (excelErr) {
        log.warn("Could not write the Excel workbook: " + excelErr.message);
      }

      log.info("Summary: " + JSON.stringify(report.summary));
      // A console.error() alone is noise-prone; exceptions, rejections and
      // failed first-party requests are what fail the step.
      const blocking = pages.some((p) =>
        (p.errors || []).some((e) => BLOCKING_TYPES.has(e.type)),
      );
      process.exit(blocking ? 1 : 0);
    }

    // ── layout ─────────────────────────────────────────────────────────────
    case "layout": {
      log.section("Layout Checker");
      const { generateLayoutReport } = require("./engines/layout/layout-reporter");
      const cfg = readConfig();
      const dataDir = outPath(cfg, "layoutDataDir", "layout-data");
      const reportPath = outPath(cfg, "layoutReport", "layout-report.html");
      const ok = generateLayoutReport(dataDir, reportPath);
      if (!ok || !fs.existsSync(reportPath)) {
        log.warn("No layout data was collected, so no layout report was written.");
        process.exit(1);
      }
      let issues = 0;
      for (const file of fs.readdirSync(dataDir).filter((f) => f.endsWith(".json"))) {
        try {
          issues +=
            (JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8")).summary || {})
              .totalIssues || 0;
        } catch (_) {}
      }
      log.success("Layout report: " + reportPath);
      log.info(`Summary: ${issues} layout issue(s).`);
      process.exit(issues > 0 ? 1 : 0);
    }

    // ── health ─────────────────────────────────────────────────────────────
    case "health": {
      log.section("Health Check");
      const { writeHealthReport } = require("./engines/health/health-reporter");
      const cfg = readConfig();
      const report = writeHealthReport(outPath(cfg, "healthDataDir", "health-data"), {
        htmlPath: outPath(cfg, "healthReport", "health-report.html"),
        jsonPath: outPath(cfg, "healthResults", "health-results.json"),
        siteName: cfg.siteName || "",
      });
      log.success("Health report: " + report.htmlPath);
      log.info("Summary: " + JSON.stringify(report.summary));
      // A page the site refused is a page that was never tested: it cannot pass.
      // No pages at all means the health check never ran, which also fails.
      process.exit(
        report.summary.pages === 0 || report.summary.down > 0 || report.summary.untested > 0 ? 1 : 0,
      );
    }

    // ── a11y ───────────────────────────────────────────────────────────────
    case "a11y": {
      log.section("Accessibility (WCAG)");
      const { writeA11yReport } = require("./engines/a11y/a11y-reporter");
      const cfg = readConfig();
      const a11yDataDir = outPath(cfg, "a11yDataDir", "a11y-data");
      // Zero pages checked is not zero problems (see links above).
      if (!evidenceCount(a11yDataDir)) {
        log.error(`No accessibility data was collected in ${a11yDataDir}. The check did not run, so it cannot pass.`);
        process.exit(1);
      }
      const report = writeA11yReport(a11yDataDir, {
        htmlPath: outPath(cfg, "a11yReport", "a11y-report.html"),
        jsonPath: outPath(cfg, "a11yResults", "a11y-results.json"),
        siteName: cfg.siteName || "",
      });
      log.success("Accessibility report: " + report.htmlPath);
      log.info("Summary: " + JSON.stringify(report.summary));
      process.exit(
        report.summary.pages === 0 || report.summary.critical + report.summary.serious > 0 ? 1 : 0,
      );
    }

    // ── audit ──────────────────────────────────────────────────────────────
    case "audit": {
      log.section("Lighthouse Audit");
      const {
        runLighthouseAudits,
        appendAuditHistory,
      } = require("./engines/audit/lighthouse-runner");
      const { writeAuditReport } = require("./engines/audit/audit-reporter");
      const cfg = readConfig();

      let urls = Array.isArray(cfg.auditUrls) ? cfg.auditUrls.slice() : [];
      if (!urls.length) {
        try {
          const bs = JSON.parse(
            fs.readFileSync(require("./src/utils/project-paths").runtimeBackstopPath(), "utf8"),
          );
          urls = [...new Set((bs.scenarios || []).map((s) => s.url))];
        } catch (_) {
          /* ignore */
        }
      }
      if (!urls.length) {
        log.error("No URLs found. Start a run from the studio first.");
        process.exit(1);
      }

      const reportDir = outPath(cfg, "lighthouseDir", "lighthouse");
      const resultsPath = outPath(cfg, "auditResults", "audit-results.json");
      const reportPath = outPath(cfg, "auditReport", "audit-report.html");
      const formFactor = cfg.auditFormFactor === "mobile" ? "mobile" : "desktop";
      fs.mkdirSync(reportDir, { recursive: true });

      log.info(`Auditing ${urls.length} URL(s) (${formFactor})...`);
      const results = await runLighthouseAudits(urls, {
        categories: cfg.auditCategories,
        formFactor,
        auth:
          cfg.shieldApplyToTest === false
            ? {}
            : { username: process.env.SHIELD_USER, password: process.env.SHIELD_PASS },
        reportDir,
        // Clear cookie banners and access gates exactly as visual capture does.
        dismissConfig: cfg.auditDismiss === false ? null : cfg,
        strictTls: cfg.strictTls === true,
        chromePath: (cfg.scan && cfg.scan.executablePath) || undefined,
        onProgress: (i, total, url, status, record) => {
          if (status === "done") log.success(`  [${i}/${total}] ${url}`);
          else if (status === "error")
            log.warn(`  [${i}/${total}] ${record.statusLabel}: ${url} — ${record.error}`);
          if (status !== "start")
            console.log(`@@progress ${JSON.stringify({ phase: "audit", current: i, total })}`);
        },
      });

      const history =
        cfg.output && cfg.output.auditHistory
          ? appendAuditHistory(cfg.output.auditHistory, results, {
              runId: cfg._runId,
              formFactor,
            })
          : [];
      const report = writeAuditReport(results, {
        outputPath: reportPath,
        siteName: cfg.siteName || "",
        formFactor,
        history,
      });
      fs.writeFileSync(
        resultsPath,
        JSON.stringify(
          { generatedAt: new Date().toISOString(), formFactor, summary: report.summary, results },
          null,
          2,
        ),
        "utf8",
      );

      log.success("Audit report: " + reportPath);
      log.info(
        `Audited ${report.summary.auditedPages}/${report.summary.totalPages} page(s); accessibility issues on ${report.summary.accessibilityIssuePages}.`,
      );
      process.exit(
        report.summary.accessibilityIssuePages > 0 || report.summary.failedPages > 0 ? 1 : 0,
      );
    }

    // ── gate: exit 1 when a run broke its quality budgets ────────────────
    case "gate": {
      const arg = process.argv[3] || process.env.QL_RUNTIME_DIR || "";
      if (!arg) {
        log.error("Usage: node cli.js gate <run folder>");
        process.exit(1);
      }
      const runDir = path.resolve(arg);
      if (!fs.existsSync(runDir)) {
        log.error(`Run folder not found: ${runDir}`);
        process.exit(1);
      }

      // A run folder without a verdict is only acceptable when the site has no
      // budgets at all. A failed/stopped run with budgets configured must not
      // pass silently.
      const verdictPath = path.join(runDir, "budget-results.json");
      if (!fs.existsSync(verdictPath)) {
        const siteDir = path.dirname(path.dirname(runDir));
        let budgets = {};
        try {
          budgets = JSON.parse(fs.readFileSync(path.join(siteDir, "budgets.json"), "utf8")) || {};
        } catch (e) {
          if (e.code !== "ENOENT") {
            log.error(`Could not read ${path.join(siteDir, "budgets.json")}: ${e.message}`);
            process.exit(1);
          }
        }
        if (Object.keys(budgets).length) {
          log.error(`No budget verdict in ${runDir}, but this site has quality budgets. The run failed or was interrupted; refusing to report success.`);
          process.exit(1);
        }
        log.warn(`No quality budgets are set for this site, so there is nothing to enforce.`);
        process.exit(0);
      }

      let verdict;
      try {
        verdict = JSON.parse(fs.readFileSync(verdictPath, "utf8"));
      } catch (e) {
        log.error(`Budget verdict is not valid JSON: ${e.message}`);
        process.exit(1);
      }
      if (!verdict || !Array.isArray(verdict.checks)) {
        log.error("Budget verdict is malformed (no checks).");
        process.exit(1);
      }
      for (const c of verdict.checks) console.log(`${c.passed ? "  ok " : "  FAIL"}  ${c.label}: ${c.actual == null ? (c.note || "not measured") : c.actual}${c.unit || ""} (limit ${c.limit}${c.unit || ""})`);
      // Trust the checks, not only the summary flag: a verdict that says it
      // passed while carrying a failed check must still fail.
      if (verdict.passed !== true || verdict.checks.some((c) => !c.passed)) {
        log.error("Quality budgets broken.");
        process.exit(1);
      }
      log.success("Quality budgets met.");
      break;
    }

    // ── pr-comment: Markdown summary of a run for a pull request ─────────
    case "pr-comment": {
      const { prComment } = require("./engines/report/pr-comment");
      const runDir = path.resolve(process.argv[3] || process.env.QL_RUNTIME_DIR || "");
      const outIdx = process.argv.indexOf("--out");
      const text = prComment(runDir);
      if (outIdx > 0 && process.argv[outIdx + 1]) fs.writeFileSync(process.argv[outIdx + 1], text);
      else process.stdout.write(`${text}
`);
      break;
    }

    // ── export: a run for other tools (JUnit, SARIF, CSV) ────────────────
    case "export": {
      const { FORMATS } = require("./engines/report/export");
      const opt = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
      const format = FORMATS[opt("format") || "junit"];
      const failOn = opt("fail-on") || "major";
      if (!process.argv[3] || process.argv[3].startsWith("--") || !format || !["critical", "major", "minor"].includes(failOn)) {
        log.error("Usage: node cli.js export <run folder> --format junit|sarif|csv [--out file] [--fail-on critical|major|minor]");
        process.exit(1);
      }
      try {
        const text = format.make(path.resolve(process.argv[3]), { failOn });
        if (opt("out")) { fs.writeFileSync(opt("out"), text); log.success(`Wrote ${opt("out")}`); }
        else process.stdout.write(text);
      } catch (e) { log.error(e.message); process.exit(1); }
      break;
    }

    default:
      log.error(`Unknown command: "${command}"`);
      console.log("");
      console.log("  node cli.js studio    Start the QualityLens dashboard");
      console.log("  node cli.js scan      Collect evidence for links, images, console, layout, health");
      console.log("  node cli.js links     Validate links and write the report");
      console.log("  node cli.js images    Verify images and write the report");
      console.log("  node cli.js console   Write the browser-error report");
      console.log("  node cli.js layout    Write the layout report");
      console.log("  node cli.js health    Write the health report");
      console.log("  node cli.js audit     Run Lighthouse and write the report");
      console.log("  node cli.js gate <run folder>         Exit 1 when the run broke its quality budgets");
      console.log("  node cli.js pr-comment <run folder>   Markdown summary for a pull request (--out file)");
      console.log("  node cli.js export <run folder> --format junit|sarif|csv   The run for other tools (--out file)");
      console.log("  node cli.js serve     Run QualityLens for a team, in the browser (deploy/README.md)");
      console.log("  node cli.js <cmd> --debug   Verbose output");
      console.log("");
      process.exit(1);
  }
}

main().catch((err) => {
  log.error(`Unexpected error: ${err.message}`);
  if (process.env.VQA_DEBUG === "true") console.error(err);
  process.exit(1);
});
