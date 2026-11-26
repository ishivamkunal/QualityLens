"use strict";
// Design verification for the unified QualityLens workspace.
//
//   node scripts/design-audit.cjs            verify (fails on any regression)
//   node scripts/design-audit.cjs --update   refresh the visual baselines
//
// It boots the real unified server (workspace + engine studio on one origin)
// with seeded data at volume, then measures the live DOM: axe (WCAG 2.2 A/AA),
// horizontal overflow from 320→1920, computed styles, keyboard paths, dark
// theme, and the empty/error states. Screenshots are compared against committed
// baselines with pixelmatch.
require("dotenv").config();
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const pixelmatch = require("pixelmatch");
const { PNG } = require("pngjs");
const { start } = require("../studio/platform-server");

const PAGES = [
  "overview",
  "runs",
  "visual",
  "accessibility",
  "responsive",
  "automation",
  "api",
  "ai",
  "settings",
];
const MATRIX_WIDTHS = [320, 768, 1024, 1440, 1920];
const POPULATED_WIDTHS = [320, 1440];
const EMPTY_WIDTHS = [1440];
const ERROR_WIDTHS = [1440];
const DIFF_BUDGET = 0.005;
const OUT = path.resolve("docs/platform-release/design");
const BASELINE_DIR = path.join(OUT, "baselines");
const SHOT_DIR = path.join(OUT, "screenshots");
const UPDATE = process.argv.includes("--update");

/* ------------------------------------------------------------------ seeding */

const iso = (day, hour, minute) =>
  `2026-03-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;

function finding(runId, index, type) {
  const a11y = type === "accessibility";
  return {
    id: `${runId}-f${index}`,
    runId,
    type,
    severity: a11y
      ? ["serious", "critical", "moderate", "minor"][index % 4]
      : ["serious", "moderate", "minor"][index % 3],
    title: a11y
      ? [
          "Image element missing alternative text",
          "Form field has no accessible name",
          "Interactive control has insufficient contrast",
          "Page has no level-one heading",
          "Link text is not descriptive",
        ][index % 5]
      : [
          "Layout shift on load",
          "Text clipping at narrow width",
          "Overlapping fixed header",
        ][index % 3],
    description:
      "Recorded during automated review; a human should confirm the impact before acting on it.",
    selector: a11y
      ? ["img.hero", "input#email", "button.cta", "main", "a.learn-more"][
          index % 5
        ]
      : ["header", ".card", ".toolbar"][index % 3],
    wcag: a11y
      ? {
          criteria: [["1.1.1"], ["4.1.2"], ["1.4.3"], ["1.3.1"], ["2.4.4"]][
            index % 5
          ],
          level: "A",
        }
      : null,
    fingerprint: `${type}-fp-${index % 8}`,
    status: index % 5 === 0 ? "resolved" : "open",
    createdAt: iso((index % 20) + 1, 9, 0),
  };
}

function seed(serverDataRoot) {
  const store = path.join(
    serverDataRoot,
    "workspaces",
    "local",
    "platform",
    "data",
  );
  const put = (kind, record) => {
    const dir = path.join(store, kind);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${record.id}.json`),
      JSON.stringify(record, null, 2),
    );
  };

  const projects = [
    {
      id: "prj-checkout",
      name: "Checkout journey",
      url: "https://shop.example.com/checkout",
    },
    {
      id: "prj-marketing",
      name: "Marketing home",
      url: "https://www.example.com/",
    },
    {
      id: "prj-docs",
      name: "Developer docs",
      url: "https://docs.example.com/",
    },
    {
      id: "prj-empty",
      name: "New product (untested)",
      url: "https://new.example.com/",
    },
  ];
  for (const p of projects) put("projects", p);

  const types = ["visual", "accessibility", "web", "api", "responsive"];
  const statuses = ["passed", "failed", "passed", "passed", "error"];
  const issues = [];
  let runs = 0;
  for (let i = 0; i < 30; i += 1) {
    const project = projects[i % 3];
    const type = types[i % types.length];
    const id = `run-${String(i).padStart(3, "0")}`;
    const count = type === "api" || type === "web" ? i % 3 : i % 6;
    const findings = Array.from({ length: count }, (_, n) =>
      finding(id, n, type),
    );
    for (const f of findings)
      if (f.type === "accessibility")
        issues.push({ ...f, projectId: project.id });
    const status = findings.length ? statuses[i % statuses.length] : "passed";
    put("runs", {
      id,
      projectId: project.id,
      type,
      status,
      browser: type === "api" ? null : ["chromium", "firefox", "webkit"][i % 3],
      createdAt: iso((i % 20) + 1, 8 + (i % 9), (i * 7) % 60),
      finishedAt: iso((i % 20) + 1, 8 + (i % 9), ((i * 7) % 60) + 2),
      findings,
      artifacts: [],
      gate: findings.length
        ? { passed: status === "passed", reasons: ["Finding budget exceeded"] }
        : { passed: true, reasons: [] },
      summary: { steps: 3 + (i % 5), durationMs: 4200 + i * 37 },
      accessibility:
        type === "accessibility"
          ? {
              engine: { name: "@axe-core/playwright", version: "4.10.0" },
              summary: {
                total: count,
                critical: 1,
                serious: 1,
                moderate: 1,
                minor: 1,
              },
            }
          : null,
    });
    runs += 1;
  }
  const contributing = issues.filter((i) => i.status !== "resolved");
  for (let i = 0; i < 34; i += 1) {
    const base = issues[i % Math.max(issues.length, 1)];
    if (base)
      put("issues", { ...base, id: `issue-${String(i).padStart(3, "0")}` });
  }
  for (let i = 0; i < 3; i += 1)
    put("baselines", {
      id: `baseline-${i}`,
      projectId: projects[i % 2].id,
      version: i + 1,
      createdAt: iso(i + 5, 12, 30),
      runId: `run-0${i}`,
    });
  for (let i = 0; i < 2; i += 1)
    put("collections", {
      id: `collection-${i}`,
      projectId: projects[i % 3].id,
      name: ["Smoke endpoints", "Auth flow"][i],
      requests: [{ name: "GET /health" }, { name: "POST /session" }],
    });
  put("hars", {
    id: "har-001",
    projectId: "prj-docs",
    createdAt: iso(12, 15, 5),
    entries: Array.from({ length: 18 }, (_, i) => ({
      url: `https://docs.example.com/r/${i}`,
    })),
  });
  return { projects: projects.length, runs, issues: issues.length };
}

/* ------------------------------------------------------------------ helpers */

async function api(base, method, pathname, body) {
  const response = await fetch(base + pathname, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method} ${pathname} → ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function listen(app) {
  await new Promise((resolve) => {
    if (app.server.listening) resolve();
    else app.server.once("listening", resolve);
  });
  return `http://127.0.0.1:${app.server.address().port}`;
}

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

async function axeScan(page) {
  await settle(page);
  await page.evaluate((tags) => {
    if (window.__qlAxeReady) return;
    window.__qlAxeTags = tags;
    window.__qlAxeReady = true;
  }, AXE_TAGS);
  if (!(await page.evaluate(() => typeof window.axe !== "undefined")))
    await page.addScriptTag({ path: require.resolve("axe-core") });
  return page.evaluate(async () => {
    const options = {
      runOnly: { type: "tag", values: window.__qlAxeTags },
    };
    let result;
    try {
      result = await window.axe.run(document, options);
    } catch (e) {
      options.runOnly.values = options.runOnly.values.filter(
        (t) => t !== "wcag22aa",
      );
      result = await window.axe.run(document, options);
    }
    return {
      engine: window.axe.version,
      violations: result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 4).map((n) => ({
          target: n.target.join(" "),
          summary: (n.failureSummary || "").split("\n").slice(0, 2).join(" "),
        })),
        count: v.nodes.length,
      })),
    };
  });
}

const OVERFLOW_PROBE = () => {
  const de = document.documentElement;
  const limit = de.clientWidth + 1;
  const scrolls = (el) => {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (["auto", "scroll"].includes(style.overflowX)) return true;
      node = node.parentElement;
    }
    return false;
  };
  const offenders = [];
  for (const el of document.querySelectorAll("body *")) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1) continue;
    if ((rect.right > limit || rect.left < -1) && !scrolls(el)) {
      offenders.push({
        selector:
          el.tagName.toLowerCase() +
          (typeof el.className === "string" && el.className
            ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
            : ""),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      });
      if (offenders.length >= 10) break;
    }
  }
  return {
    innerWidth: window.innerWidth,
    clientWidth: de.clientWidth,
    scrollWidth: de.scrollWidth,
    offenders,
  };
};

const STYLE_PROBE = (selectors) => {
  const out = {};
  for (const [label, selector] of selectors) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const s = getComputedStyle(el);
    out[label] = {
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      paddingTop: s.paddingTop,
      paddingInline: s.paddingLeft,
      marginBottom: s.marginBottom,
      color: s.color,
      background: s.backgroundColor,
      width: s.width,
      height: s.height,
    };
  }
  return out;
};

const STYLE_SELECTORS = [
  ["h1", "#content h1"],
  ["h2", ".card-head h2"],
  ["body-text", "#content .muted"],
  ["table-head", "#content th"],
  ["table-cell", "#content td"],
  ["card-body", "#content .card-body"],
  ["sidebar", ".sidebar"],
  ["topbar", ".topbar"],
  ["nav-item", "#nav .nav-item"],
];

async function gotoPage(page, id) {
  await page
    .locator(`[data-page="${id}"]`)
    .first()
    .evaluate((el) => el.click());
  await page.locator(id==='visual' ? '#website-workflow h1' : '#content h1').first().waitFor({ timeout: 15000 });
}

/* ---------------------------------------------------------------------- main */

(async () => {
  fs.mkdirSync(BASELINE_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const populatedRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "ql-design-pop-"),
  );
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ql-design-empty-"));
  const seeded = seed(populatedRoot);
  const populated = start({ port: 0, dataRoot: populatedRoot });
  const empty = start({ port: 0, dataRoot: emptyRoot });
  const base = await listen(populated);
  const emptyBase = await listen(empty);

  const audit = {
    generatedAt: new Date().toISOString(),
    seeded,
    axeTags: AXE_TAGS,
    widths: MATRIX_WIDTHS,
    axe: [],
    overflow: [],
    keyboard: {},
    dark: [],
    styles: {},
    baselines: [],
    states: { empty: [], error: [] },
    pageErrors: [],
    engineStudio: null,
  };
  const failures = [];

  const browser = await chromium.launch();
  const context = await browser.newContext({
    bypassCSP: true,
    deviceScaleFactor: 1,
    // Settle transitions and CSS motion so measurements and baselines are
    // deterministic; this also verifies the reduced-motion tokens.
    reducedMotion: "reduce",
  });
  // The workspace store is seeded above. Do not mix the user's independent
  // website-check runs into deterministic design fixtures.
  await context.route('**/api/history', route => route.fulfill({status:200,contentType:'application/json',body:'[]'}));
  const page = await context.newPage();
  page.on("pageerror", (error) => audit.pageErrors.push(error.message));

  function baseline(name, buffer) {
    const file = path.join(BASELINE_DIR, name);
    if (!UPDATE && !fs.existsSync(file)) {
      failures.push(`baseline ${name}: missing; capture requires an intentional baseline review`);
      audit.baselines.push({name,mode:'missing',diff:null});
      return;
    }
    if (UPDATE) {
      fs.writeFileSync(file, buffer);
      audit.baselines.push({
        name,
        mode: UPDATE ? "updated" : "created",
        diff: 0,
      });
      return;
    }
    const before = PNG.sync.read(fs.readFileSync(file));
    const after = PNG.sync.read(buffer);
    if (before.width !== after.width || before.height !== after.height) {
      audit.baselines.push({ name, mode: "size-mismatch", diff: 1 });
      failures.push(
        `baseline ${name}: size changed ${before.width}x${before.height} → ${after.width}x${after.height}`,
      );
      return;
    }
    const diff = pixelmatch(
      before.data,
      after.data,
      Buffer.alloc(after.data.length),
      after.width,
      after.height,
      { threshold: 0.12 },
    );
    const ratio = diff / (after.width * after.height);
    audit.baselines.push({
      name,
      mode: "compared",
      diff: Number(ratio.toFixed(5)),
    });
    if (ratio > DIFF_BUDGET)
      failures.push(
        `baseline ${name}: ${(ratio * 100).toFixed(2)}% pixels changed (budget ${DIFF_BUDGET * 100}%)`,
      );
  }

  try {
    /* populated matrix: axe + overflow at every width, screenshots where binned */
    for (const width of MATRIX_WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(base + "/workspace?legacy=1#overview");
      await page.locator("#nav .nav-item").first().waitFor();
      await page.locator("#content h1").first().waitFor();
      for (const id of PAGES) {
        await gotoPage(page, id);
        await page.waitForTimeout(80);
        const scan = await axeScan(page);
        audit.axe.push({
          width,
          page: id,
          violations: scan.violations,
        });
        for (const v of scan.violations)
          failures.push(
            `axe ${v.impact} ${v.id} on ${id}@${width} (${v.count} node(s)): ${v.help}`,
          );
        const overflow = await page.evaluate(OVERFLOW_PROBE);
        audit.overflow.push({ width, page: id, ...overflow });
        if (overflow.scrollWidth > overflow.clientWidth + 1)
          failures.push(
            `overflow on ${id}@${width}: document ${overflow.scrollWidth}px > ${overflow.clientWidth}px (${overflow.offenders.map((o) => o.selector).join(", ")})`,
          );
        if (POPULATED_WIDTHS.includes(width)) {
          const shot = await page.screenshot({
            fullPage: true,
            animations: "disabled",
          });
          baseline(`populated-${width}-${id}.png`, shot);
          if (width === 1440 || width === 320)
            fs.writeFileSync(path.join(SHOT_DIR, `${width}-${id}.png`), shot);
        }
      }
    }

    /* computed styles — raw material for the report */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + "/workspace?legacy=1#overview");
    await page.locator("#content h1").first().waitFor();
    audit.styles = await page.evaluate(STYLE_PROBE, STYLE_SELECTORS);

    /* dark theme */
    for (const id of ["overview", "accessibility", "runs"]) {
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
      });
      await settle(page);
      await gotoPage(page, id);
      const scan = await axeScan(page);
      audit.dark.push({ page: id, violations: scan.violations });
      for (const v of scan.violations)
        failures.push(`axe dark ${v.impact} ${v.id} on ${id}: ${v.help}`);
      await page.screenshot({
        path: path.join(SHOT_DIR, `dark-1440-${id}.png`),
        fullPage: true,
      });
    }
    await page.evaluate(() => {
      delete document.documentElement.dataset.theme;
    });

    /* keyboard-only path */
    await page.goto(base + "/workspace?legacy=1#overview");
    await page.locator("#content h1").first().waitFor();
    const reached = { pages: new Set(), controls: new Set(), noOutline: [] };
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          page: el.getAttribute("data-page"),
          id: el.id || null,
          label: (el.getAttribute("aria-label") || el.textContent || "")
            .trim()
            .slice(0, 40),
          outline: `${s.outlineStyle} ${s.outlineWidth}`,
          visible:
            s.outlineStyle !== "none" &&
            !["0px", ""].includes(s.outlineWidth) &&
            s.outlineColor !== "rgba(0, 0, 0, 0)",
        };
      });
      if (!info) continue;
      if (info.page) reached.pages.add(info.page);
      if (info.id) reached.controls.add(info.id);
      if (!info.visible) reached.noOutline.push(info.label || info.tag);
    }
    audit.keyboard = {
      pagesReached: [...reached.pages].sort(),
      controlsReached: [...reached.controls],
      withoutVisibleFocus: reached.noOutline,
    };
    const missingPages = PAGES.filter((p) => !reached.pages.has(p));
    if (missingPages.length)
      failures.push(
        `keyboard: never reached nav page(s) ${missingPages.join(", ")}`,
      );
    for (const required of ["theme", "new-run"])
      if (!reached.controls.has(required))
        failures.push(`keyboard: never reached #${required}`);
    if (reached.noOutline.length)
      failures.push(
        `keyboard: ${reached.noOutline.length} control(s) without a visible focus ring`,
      );

    /* dialog focus management */
    await gotoPage(page,'accessibility');
    await page.locator('[data-new-run="accessibility"]').first().click();
    await page.locator("#run-dialog").waitFor({ state: "visible" });
    const inDialog = () =>
      page.evaluate(
        () =>
          !!document
            .querySelector("#run-dialog")
            ?.contains(document.activeElement),
      );
    const trappedStart = await inDialog();
    for (let i = 0; i < 12; i += 1) await page.keyboard.press("Tab");
    const trappedEnd = await inDialog();
    await page.keyboard.press("Escape");
    const closed = await page.evaluate(
      () => document.querySelector("#run-dialog")?.open === false,
    );
    audit.keyboard.dialog = {
      trappedStart,
      trappedEnd,
      closesOnEscape: closed,
    };
    if (!trappedStart)
      failures.push("dialog: focus did not move into the dialog");
    if (!trappedEnd) failures.push("dialog: focus escaped the modal dialog");
    if (!closed) failures.push("dialog: Escape did not close the dialog");

    /* empty states */
    const emptyPage = await context.newPage();
    emptyPage.on("pageerror", (e) => audit.pageErrors.push(e.message));
    for (const width of EMPTY_WIDTHS) {
      await emptyPage.setViewportSize({ width, height: 900 });
      await emptyPage.goto(emptyBase + "/workspace?legacy=1#overview");
      await emptyPage.locator("#content h1").first().waitFor();
      for (const id of PAGES) {
        await gotoPage(emptyPage, id);
        const scan = await axeScan(emptyPage);
        audit.states.empty.push({
          width,
          page: id,
          violations: scan.violations,
        });
        for (const v of scan.violations)
          failures.push(`axe empty ${v.impact} ${v.id} on ${id}: ${v.help}`);
        const shot = await emptyPage.screenshot({
          fullPage: true,
          animations: "disabled",
        });
        baseline(`empty-${width}-${id}.png`, shot);
      }
    }
    await emptyPage.close();

    /* error state */
    for (const width of ERROR_WIDTHS) {
      const errorPage = await context.newPage();
      await errorPage.setViewportSize({ width, height: 900 });
      await errorPage.route("**/api/v3/overview", (route) => route.abort());
      await errorPage.goto(base + "/workspace?legacy=1#overview");
      await errorPage
        .locator(".error-state")
        .first()
        .waitFor({ timeout: 15000 });
      const scan = await axeScan(errorPage);
      audit.states.error.push({
        width,
        page: "overview",
        violations: scan.violations,
      });
      for (const v of scan.violations)
        failures.push(`axe error ${v.impact} ${v.id}: ${v.help}`);
      const shot = await errorPage.screenshot({
        fullPage: true,
        animations: "disabled",
      });
      baseline(`error-${width}-overview.png`, shot);
      fs.writeFileSync(
        path.join(SHOT_DIR, `error-${width}-overview.png`),
        shot,
      );
      await errorPage.close();
    }

    /* the engine studio is reachable AND functional on the same origin */
    const enginePage = await context.newPage();
    await enginePage.setViewportSize({ width: 1440, height: 900 });
    const engineErrors = [];
    enginePage.on("pageerror", (e) => engineErrors.push(e.message));
    const engineResponse = await enginePage.goto(base + "/engines?legacy=1");
    await enginePage.waitForTimeout(1500);
    const engineProbe = await enginePage.evaluate(() => ({
      title: document.title,
      tabs: document.querySelectorAll(".tab-item").length,
      inlineScriptRan: typeof window.applyPreset === "function",
    }));
    await enginePage.screenshot({
      path: path.join(SHOT_DIR, "engines-1440.png"),
      fullPage: true,
    });
    await enginePage.close();
    audit.engineStudio = {
      status: engineResponse.status(),
      ...engineProbe,
      pageErrors: engineErrors,
    };
    if (
      engineResponse.status() !== 200 ||
      engineProbe.tabs < 6 ||
      !engineProbe.inlineScriptRan ||
      engineErrors.length
    )
      failures.push(
        "/engines did not render the functional engine studio on the shared origin",
      );
  } finally {
    await browser.close();
    await populated.close();
    await empty.close();
    fs.rmSync(populatedRoot, { recursive: true, force: true });
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }

  const summary = {
    widths: MATRIX_WIDTHS,
    axeScans:
      audit.axe.length +
      audit.dark.length +
      audit.states.empty.length +
      audit.states.error.length,
    axeViolations: [
      ...audit.axe,
      ...audit.dark,
      ...audit.states.empty,
      ...audit.states.error,
    ].reduce((n, s) => n + s.violations.length, 0),
    overflowFailures: audit.overflow.filter(
      (o) => o.scrollWidth > o.clientWidth + 1,
    ).length,
    baselines: audit.baselines.length,
    baselineFailures: audit.baselines.filter((b) =>
      b.mode !== "compared" ? false : b.diff > DIFF_BUDGET,
    ).length,
    keyboard: audit.keyboard,
    engineStudio: audit.engineStudio,
    pageErrors: audit.pageErrors,
    failures,
  };
  audit.summary = summary;
  fs.writeFileSync(
    path.join(OUT, "audit.json"),
    JSON.stringify(audit, null, 2),
  );
  console.log(JSON.stringify(summary, null, 2));
  if (failures.length) {
    console.error(`\n${failures.length} design check(s) failed.`);
    process.exit(1);
  }
  console.log(
    `\nDesign audit passed · ${summary.axeScans} axe scans · ${summary.baselines} baselines.`,
  );
  if (!UPDATE)
    console.log(
      "Run with --update to refresh baselines after an intentional change.",
    );
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
