#!/usr/bin/env node
"use strict";

// Load .env file before anything else
try {
  require("dotenv").config();
} catch (_) {
  /* dotenv optional */
}

// Apply CDN/WAF Playwright stealth patch
const path = require("path");
const patchPath = path.join(__dirname, "stealth-patch.js").replace(/\\/g, "/");
if (require("fs").existsSync(patchPath)) {
  require(patchPath);
  process.env.NODE_OPTIONS =
    (process.env.NODE_OPTIONS || "") + ` --require "${patchPath}"`;
}

// Clean up legacy and temporary files
[
  "dashboard legacy.txt",
  "server legacy.txt",
  "check_syntax.ipynb",
  "backstop_data/logs/ready-handler-debug.log",
].forEach((file) => {
  const p = path.join(__dirname, file);
  if (require("fs").existsSync(p)) {
    try {
      require("fs").unlinkSync(p);
    } catch (_) {}
  }
});

/**
 * cli.js — QualityLens entry point
 *
 * Commands:
 *   node cli.js studio          Start the dashboard (port 7891)
 *   node cli.js links           Run link validation on latest link-data
 *   node cli.js audit           Run Lighthouse audit on latest run URLs
 *   node cli.js links --debug   Verbose output
 *   node cli.js audit --debug   Verbose output
 */

if (process.argv.includes("--debug")) {
  process.env.VQA_DEBUG = "true";
}

const log = require("./utils/logger");

const command = process.argv[2] || "studio";

async function main() {
  switch (command) {
    // ── studio (unified: v3 workspace + engine studio on one port) ──────────
    case "studio": {
      const { start } = require("./studio/platform-server");
      start();
      break;
    }

    // ── engine (engine studio only, isolated legacy runner) ────────────────
    case "engine": {
      const { start } = require("./studio/server");
      start();
      break;
    }

    // ── links ──────────────────────────────────────────────────────────────
    case "links": {
      log.section("Link Checker");
      const { readFileSync, existsSync } = require("fs");
      const { validateLinks } = require("./engines/link/validator");
      const { writeLinkReport } = require("./engines/link/link-reporter");

      // Read runtime config for link data dir
      let cfg = { output: {} };
      try {
        cfg = JSON.parse(
          readFileSync(path.join(__dirname, "runtime-config.json"), "utf8"),
        );
      } catch (_) {
        /* ignore */
      }

      const linkDataDir =
        cfg.output && cfg.output.linkDataDir
          ? path.resolve(__dirname, cfg.output.linkDataDir)
          : path.join(__dirname, "backstop_data", "link-data");
      const leakHosts = cfg.linkLeakHosts || [];
      const resultsPath =
        cfg.output && cfg.output.linkResults
          ? path.resolve(__dirname, cfg.output.linkResults)
          : path.join(__dirname, "backstop_data", "link-results.json");

      log.info("Validating links from: " + linkDataDir);
      const results = await validateLinks(linkDataDir, {
        leakHosts,
        outputPath: resultsPath,
      });

      // Generate report
      const reportDir = resultsPath
        ? path.dirname(resultsPath)
        : path.join(__dirname, "backstop_data");
      const reportPath = path.join(reportDir, "link-report.html");
      writeLinkReport(results, { outputPath: reportPath });

      log.success("Link report: " + reportPath);
      log.info("Summary: " + JSON.stringify(results.summary, null, 2));

      const failures =
        (results.summary.broken || 0) + (results.summary["env-leak"] || 0);
      process.exit(failures > 0 ? 1 : 0);
    }

    // ── audit ──────────────────────────────────────────────────────────────
    case "audit": {
      log.section("Lighthouse Audit");
      const { readFileSync, existsSync } = require("fs");
      const {
        runLighthouseAudits,
      } = require("./engines/audit/lighthouse-runner");
      const { writeAuditReport } = require("./engines/audit/audit-reporter");

      // Read runtime config for URLs and settings
      let cfg = { output: {} };
      try {
        cfg = JSON.parse(
          readFileSync(path.join(__dirname, "runtime-config.json"), "utf8"),
        );
      } catch (_) {
        /* ignore */
      }

      // Get URLs from audit-input.json first (written by writeAuditInput), fall back to runtime-backstop.json
      let urls = [];
      try {
        const inp = JSON.parse(
          readFileSync(
            path.join(__dirname, "backstop_data", "audit-input.json"),
            "utf8",
          ),
        );
        urls = inp.urls || [];
      } catch (_) {
        /* ignore */
      }
      if (!urls.length) {
        try {
          const bs = JSON.parse(
            readFileSync(path.join(__dirname, "runtime-backstop.json"), "utf8"),
          );
          urls = [...new Set((bs.scenarios || []).map((s) => s.url))];
        } catch (_) {
          /* ignore */
        }
      }

      if (!urls.length) {
        log.error(
          "No URLs found. Run a comparison first, or set URLs in runtime files.",
        );
        process.exit(1);
      }

      const reportDir =
        cfg.output && cfg.output.lighthouseDir
          ? path.resolve(__dirname, cfg.output.lighthouseDir)
          : path.join(__dirname, "backstop_data", "lighthouse");
      if (!existsSync(reportDir))
        require("fs").mkdirSync(reportDir, { recursive: true });

      const auditResultsPath =
        cfg.output && cfg.output.auditResults
          ? path.resolve(__dirname, cfg.output.auditResults)
          : path.join(__dirname, "backstop_data", "audit-results.json");

      // Collect dismiss/gate info from runtime config
      const dismiss =
        cfg.auditDismiss !== false && cfg.entryGates
          ? {
              entryGates: cfg.entryGates,
              cookieConsent: cfg.cookieConsent,
              gateConfirm: cfg.gateConfirm,
              cookieConsentSelectors: cfg.cookieConsentSelectors,
              gateConfirmSelectors: [cfg.gateConfirmSelector],
              gateConfirmText: cfg.gateConfirmText,
            }
          : null;

      log.info(`Auditing ${urls.length} URL(s)...`);
      const results = await runLighthouseAudits(urls, {
        categories: cfg.auditCategories || [
          "performance",
          "accessibility",
          "best-practices",
          "seo",
        ],
        formFactor: cfg.auditFormFactor || "desktop",
        auth: {
          username: process.env.SHIELD_USER,
          password: process.env.SHIELD_PASS,
        },
        reportDir,
        dismiss,
        onProgress: (i, total, url, status) => {
          if (status === "done") log.success(`  [${i}/${total}] ${url}`);
          else if (status === "error")
            log.warn(`  [${i}/${total}] Failed: ${url}`);
        },
      });

      // Write results JSON
      require("fs").writeFileSync(
        auditResultsPath,
        JSON.stringify(results, null, 2),
        "utf8",
      );

      // Generate report
      const reportPath = path.join(
        path.dirname(auditResultsPath),
        "audit-report.html",
      );
      const report = writeAuditReport(results, { outputPath: reportPath });

      log.success("Audit report: " + reportPath);
      log.success(
        `Accessibility issues on ${report.summary.accessibilityIssuePages} of ${report.summary.totalPages} pages`,
      );

      // Exit 1 if any page has accessibility issues
      const hasA11yIssues = report.summary.accessibilityIssuePages > 0;
      process.exit(hasA11yIssues ? 1 : 0);
    }

    // ── images ─────────────────────────────────────────────────────────────
    case "images": {
      log.section("Image Checker");
      const {
        readFileSync,
        readdirSync,
        existsSync,
        mkdirSync,
        writeFileSync,
      } = require("fs");
      const { writeImageReport } = require("./engines/image/image-reporter");

      let cfg = { output: {} };
      try {
        cfg = JSON.parse(
          readFileSync(path.join(__dirname, "runtime-config.json"), "utf8"),
        );
      } catch (_) {}

      const imageDataDir =
        cfg.output && cfg.output.imageDataDir
          ? path.resolve(__dirname, cfg.output.imageDataDir)
          : path.join(__dirname, "backstop_data", "image-data");
      const resultsPath =
        cfg.output && cfg.output.imageResults
          ? path.resolve(__dirname, cfg.output.imageResults)
          : path.join(path.dirname(imageDataDir), "image-results.json");
      const reportPath =
        cfg.output && cfg.output.imageReport
          ? path.resolve(__dirname, cfg.output.imageReport)
          : path.join(path.dirname(imageDataDir), "image-report.html");

      log.info("Building image report from: " + imageDataDir);
      const pages = [];
      if (existsSync(imageDataDir)) {
        const files = readdirSync(imageDataDir).filter((f) =>
          f.endsWith(".json"),
        );
        for (const file of files) {
          try {
            const data = JSON.parse(
              readFileSync(path.join(imageDataDir, file), "utf8"),
            );
            if (data && data.pageUrl) pages.push(data);
          } catch (_) {}
        }
      }

      let totalBroken = 0,
        totalOk = 0;
      pages.forEach((p) => {
        (p.images || []).forEach((img) => {
          if (img.broken || img.httpBroken || img.dimBroken) totalBroken++;
          else if (!img.isSVG && !img.isDataURI && img.category !== "external")
            totalOk++;
        });
      });

      const results = {
        pages,
        summary: {
          totalImages: pages.reduce((s, p) => s + (p.images || []).length, 0),
          broken: totalBroken,
          ok: totalOk,
        },
      };
      if (resultsPath) {
        const jd = path.dirname(resultsPath);
        if (!existsSync(jd)) mkdirSync(jd, { recursive: true });
        writeFileSync(resultsPath, JSON.stringify(results, null, 2), "utf8");
      }
      writeImageReport(results, {
        outputPath: reportPath,
        siteName: cfg.siteName || "",
        slug: cfg.siteSlug || "",
        runId: cfg._runId || "",
      });
      log.success("Image report: " + reportPath);
      log.info("Summary: " + JSON.stringify(results.summary, null, 2));
      process.exit(totalBroken > 0 ? 1 : 0);
      return;
    }

    // ── console ────────────────────────────────────────────────────────────
    case "console": {
      log.section("Console Error Checker");
      const { readFileSync, readdirSync, existsSync } = require("fs");
      const {
        writeConsoleReport,
        writeConsoleExcel,
      } = require("./engines/console/console-reporter");

      // Read runtime config for settings
      let cfg = { output: {} };
      try {
        cfg = JSON.parse(
          readFileSync(path.join(__dirname, "runtime-config.json"), "utf8"),
        );
      } catch (_) {
        /* ignore */
      }

      const consoleDataDir =
        cfg.output && cfg.output.consoleDataDir
          ? path.resolve(__dirname, cfg.output.consoleDataDir)
          : path.join(__dirname, "backstop_data", "console-data");

      const htmlPath =
        cfg.output && cfg.output.consoleReport
          ? path.resolve(__dirname, cfg.output.consoleReport)
          : path.join(__dirname, "backstop_data", "console-report.html");

      const xlsxPath =
        cfg.output && cfg.output.consoleExcel
          ? path.resolve(__dirname, cfg.output.consoleExcel)
          : path.join(__dirname, "backstop_data", "console-report.xlsx");

      const pages = [];
      if (existsSync(consoleDataDir)) {
        const files = readdirSync(consoleDataDir).filter((f) =>
          f.endsWith(".json"),
        );
        for (const file of files) {
          try {
            const pageData = JSON.parse(
              readFileSync(path.join(consoleDataDir, file), "utf8"),
            );
            if (pageData && pageData.pageUrl) {
              pages.push(pageData);
            }
          } catch (_) {}
        }
      }

      log.info(`Validating console logs for ${pages.length} page(s)...`);
      const reportDir = path.dirname(htmlPath);
      const jsonPath = path.join(reportDir, "console-results.json");

      const report = writeConsoleReport(pages, {
        siteName: cfg.siteName || "",
        backstopData: reportDir,
        htmlPath,
        jsonPath,
      });

      log.success("Console HTML report: " + report.htmlPath);

      try {
        const writtenExcel = await writeConsoleExcel(pages, {
          siteName: cfg.siteName || "",
          backstopData: reportDir,
          xlsxPath,
        });
        if (writtenExcel) {
          log.success("Console Excel report: " + writtenExcel);
        }
      } catch (excelErr) {
        log.warn("Could not write Excel report: " + excelErr.message);
      }

      log.info("Summary: " + JSON.stringify(report.summary, null, 2));
      process.exit(report.summary.totalErrors > 0 ? 1 : 0);
    }

    default:
      log.error(`Unknown command: "${command}"`);
      console.log("");
      console.log(
        "  node cli.js studio          — Start the QualityLens dashboard",
      );
      console.log("  node cli.js links           — Run link validation");
      console.log("  node cli.js audit           — Run Lighthouse audit");
      console.log(
        "  node cli.js console         — Run console error check and report generation",
      );
      console.log("  node cli.js <cmd> --debug   — Verbose output");
      console.log("");
      process.exit(1);
  }
}

main().catch((err) => {
  log.error(`Unexpected error: ${err.message}`);
  if (process.env.VQA_DEBUG === "true") console.error(err);
  process.exit(1);
});
