// Dead-control audit for the studio UI.
//
// Loads every screen, lists every visible control, and (in dynamic mode) clicks
// each one in a fresh page to see whether anything observable happens. It is
// deliberately blunt: its job is to surface controls that do nothing, so a
// person can decide whether the no-op is intended.
//
//   node scripts/audit-clicks.cjs [--base http://127.0.0.1:7892] [--mode static|dynamic] [--json out.json]
//
// Run it against a throwaway data copy. Buttons on Monitors, Settings and the
// Issues tabs write to the data folder.

const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const BASE = arg("base", process.env.QL_AUDIT_BASE || "http://127.0.0.1:7892");
const MODE = arg("mode", "both");
const OUT = arg("json", path.join(__dirname, "..", "reports", "click-audit.json"));
const WAIT = Number(arg("wait", "500"));

const ROUTES = [
  ["overview", "#/"],
  ["launch", "#/launch"],
  ["runs", "#/runs"],
  ["monitors", "#/monitors"],
  ["journeys", "#/journeys"],
  ["api", "#/api"],
  ["settings", "#/settings"],
  ["help", "#/help"],
  ["live-idle", "#/live"],
  ["run-summary", "#/run/live_check/20261205-105556"],
  ["run-findings", "#/findings/live_check/20261205-105556"],
  ["run-changes", "#/changes/live_check/20261205-105556"],
  ["run-a11y", "#/accessibility/live_check/20261205-105556"],
  ["run-map", "#/map/live_check/20261205-105556"],
  ["run-page", "#/page/live_check/20261205-105556"],
  ["site", "#/site/live_check"],
  ["findings-many", "#/findings/random9128/20261111-133853"],
  ["a11y-many", "#/accessibility/random9128/20261111-133853"],
  ["map-many", "#/map/random9128/20261111-133853"],
  ["findings-console", "#/findings/books_demo/20261111-132704"],
];

const INIT = () => {
  const ql = (window.__ql = {
    listeners: new WeakMap(),
    mut: 0,
    net: 0,
    draws: 0,
    copies: 0,
    dialogs: [],
    errors: [],
    clicks: 0,
  });
  const origAdd = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    try {
      let map = ql.listeners.get(this);
      if (!map) {
        map = new Map();
        ql.listeners.set(this, map);
      }
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    } catch (_) {}
    return origAdd.call(this, type, fn, opts);
  };
  ql.listenerTypes = (node) => {
    const map = ql.listeners.get(node);
    return map ? [...map.keys()] : [];
  };
  // A control is wired when it, an ancestor, or its form has a relevant listener.
  ql.wired = (el) => {
    const relevant = new Set(["click", "change", "input", "submit", "keydown", "keyup", "pointerdown"]);
    let n = el;
    while (n && n.nodeType === 1) {
      if ((ql.listenerTypes(n) || []).some((t) => relevant.has(t))) return true;
      n = n.parentElement;
    }
    const form = el.form;
    if (form && (ql.listenerTypes(form) || []).includes("submit")) return true;
    if (typeof el.onclick === "function") return true;
    if (form && typeof form.onsubmit === "function") return true;
    return false;
  };
  new MutationObserver((records) => {
    ql.mut += records.length;
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const origFetch = window.fetch;
  window.fetch = function (...a) {
    ql.net++;
    return origFetch.apply(this, a);
  };
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (...a) {
    this.__qlUrl = a[1];
    return origOpen.apply(this, a);
  };
  XMLHttpRequest.prototype.send = function (...a) {
    ql.net++;
    return origSend.apply(this, a);
  };
  for (const m of ["fillRect", "strokeRect", "clearRect", "drawImage", "fill", "stroke"]) {
    const orig = CanvasRenderingContext2D.prototype[m];
    if (!orig) continue;
    CanvasRenderingContext2D.prototype[m] = function (...a) {
      ql.draws++;
      return orig.apply(this, a);
    };
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => {
      ql.copies++;
      return orig(t);
    };
  }
  const logDialog = (kind, msg) => ql.dialogs.push({ kind, msg: String(msg || "") });
  window.alert = (m) => logDialog("alert", m);
  window.confirm = (m) => {
    logDialog("confirm", m);
    return false;
  };
  window.prompt = (m) => {
    logDialog("prompt", m);
    return null;
  };
  const origError = console.error;
  console.error = (...a) => {
    ql.errors.push(a.map(String).join(" "));
    return origError.apply(console, a);
  };
  window.addEventListener("error", (e) => ql.errors.push(String(e.message || e.error || "error")));
  window.addEventListener("unhandledrejection", (e) => ql.errors.push(String(e.reason && (e.reason.stack || e.reason.message) || e.reason)));
};

function describe(el) {
  const text = (el.innerText || el.getAttribute("aria-label") || el.value || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const attrs = ["id", "class", "data-show", "data-mode", "data-sev", "data-engine", "data-status", "data-status-jump", "data-triage", "data-impact", "data-occ", "data-vp", "data-device", "data-node", "data-approve-group", "data-motion-pref", "data-delete"]
    .map((a) => (el.getAttribute(a) ? `${a}="${el.getAttribute(a)}"` : ""))
    .filter(Boolean)
    .join(" ");
  return { tag: el.tagName.toLowerCase(), text, attrs };
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.addInitScript(INIT);
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  // Never let the audit start real work or leave the local origin.
  await context.route("**/api/run", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }));
  await context.route("**/api/crawl", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true,"urls":[],"limitsHit":[]}' }));
  await context.route("**/api/fetch-sitemap", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true,"urls":[]}' }));

  const results = [];
  let navSeq = 0;
  const nav = async (hash) => {
    // A cache-busting query before the hash forces a real document load.
    // Navigating hash-to-hash would keep the palette and other page state.
    await page.goto(`${BASE}/?audit=${++navSeq}${hash}`, { waitUntil: "load" });
  };
  for (const [name, hash] of ROUTES) {
    const url = `${BASE}/${hash}`;
    const settle = async () => {
      await page.evaluate(async () => {
        let last = -1;
        let quiet = 0;
        for (let i = 0; i < 25; i++) {
          if (window.__ql.mut === last) quiet++;
          else {
            quiet = 0;
            last = window.__ql.mut;
          }
          if (quiet >= 4) return;
          await new Promise((r) => setTimeout(r, 100));
        }
      });
    };
    const load = async () => {
      await nav(hash);
      await page.waitForFunction(() => {
        const v = document.querySelector("#view");
        return v && v.textContent.trim().length > 0 && !document.querySelector(".route-host .skeleton");
      }, { timeout: 15000 }).catch(() => {});
      await settle();
    };
    await load();
    const items = await page.evaluate(() => {
      const sel = 'button, [role="button"], [role="tab"], [role="option"]';
      const out = [];
      document.querySelectorAll(sel).forEach((el, i) => {
        if (el.closest("#toasts")) return;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width < 2 || r.height < 2) return;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") return;
        const href = el.getAttribute("href") || "";
        if (href && /^(?:[a-z]+:)?\/\//i.test(href) && !href.startsWith(location.origin)) return;
        if (el.hasAttribute("download")) return;
        if (el.tagName === "A" && href.startsWith("#") && href === location.hash) return;
        const wired = window.__ql.wired(el);
        let occluded = false;
        const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
        const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
        const hit = document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit)) occluded = true;
        const text = (el.innerText || el.getAttribute("aria-label") || el.value || "").replace(/\s+/g, " ").trim().slice(0, 100);
        const attrs = {};
        for (const a of el.attributes) if (a.name === "id" || a.name === "class" || a.name.startsWith("data-") || a.name === "aria-label" || a.name === "role") attrs[a.name] = a.value.slice(0, 120);
        out.push({ i, tag: el.tagName.toLowerCase(), text, attrs, wired, occluded, href: href.slice(0, 120) });
      });
      return out;
    });
    results.push({ route: name, hash, controls: items, consoleErrors: [...consoleErrors] });
    consoleErrors.length = 0;
    process.stdout.write(`${name}: ${items.length} controls${items.some((x) => !x.wired) ? `, ${items.filter((x) => !x.wired).length} unwired` : ""}\n`);
  }

  if (MODE === "dynamic" || MODE === "both") {
    for (const route of results) {
      const dynamic = [];
      const total = route.controls.length;
      for (let idx = 0; idx < total; idx++) {
        await nav(route.hash);
        await page.waitForFunction(() => {
          const v = document.querySelector("#view");
          return v && v.textContent.trim().length > 0 && !document.querySelector(".route-host .skeleton");
        }, { timeout: 15000 }).catch(() => {});
        await page.evaluate(async () => {
          let last = -1;
          let quiet = 0;
          for (let i = 0; i < 25; i++) {
            if (window.__ql.mut === last) quiet++;
            else {
              quiet = 0;
              last = window.__ql.mut;
            }
            if (quiet >= 3) return;
            await new Promise((r) => setTimeout(r, 80));
          }
        });
        const info = await page.evaluate((i) => {
          const sel = 'button, [role="button"], [role="tab"], [role="option"]';
          const raw = [...document.querySelectorAll(sel)].filter((el) => {
            if (el.closest("#toasts")) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width < 2 || r.height < 2) return false;
            if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
            const href = el.getAttribute("href") || "";
            if (href && /^(?:[a-z]+:)?\/\//i.test(href) && !href.startsWith(location.origin)) return false;
            if (el.hasAttribute("download")) return false;
            return true;
          });
          const el = raw[i];
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
          const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
          const hit = document.elementFromPoint(cx, cy);
          const before = {
            mut: __ql.mut, net: __ql.net, draws: __ql.draws, copies: __ql.copies,
            hash: location.hash, dialogs: __ql.dialogs.length, errors: __ql.errors.length,
            toasts: document.querySelectorAll("#toasts > *").length,
            focus: document.activeElement ? document.activeElement.tagName + "#" + (document.activeElement.id || "") : "",
            scroll: Math.round(scrollY),
            checked: el.checked, open: el.open,
          };
          const label = (el.innerText || el.getAttribute("aria-label") || el.value || "").replace(/\s+/g, " ").trim().slice(0, 100);
          el.click();
          return { label, before, occluded: !!(hit && hit !== el && !el.contains(hit)) };
        }, idx);
        if (!info) continue;
        await page.waitForTimeout(WAIT);
        const after = await page.evaluate(() => ({
          mut: __ql.mut, net: __ql.net, draws: __ql.draws, copies: __ql.copies,
          hash: location.hash, dialogs: __ql.dialogs.length, errors: __ql.errors.length,
          toasts: document.querySelectorAll("#toasts > *").length,
          focus: document.activeElement ? document.activeElement.tagName + "#" + (document.activeElement.id || "") : "",
          scroll: Math.round(scrollY),
          checked: (() => { const a = document.activeElement; return a && "checked" in a ? a.checked : undefined; })(),
          url: location.href,
        }));
        const b = info.before;
        const effect = [];
        if (after.hash !== b.hash) effect.push("navigate");
        if (after.mut !== b.mut) effect.push("dom");
        if (after.net !== b.net) effect.push("network");
        if (after.draws !== b.draws) effect.push("canvas");
        if (after.copies !== b.copies) effect.push("clipboard");
        if (after.dialogs !== b.dialogs) effect.push("dialog");
        if (after.toasts !== b.toasts) effect.push("toast");
        if (after.focus !== b.focus) effect.push("focus");
        if (after.scroll !== b.scroll) effect.push("scroll");
        if (after.errors !== b.errors) effect.push("error");
        dynamic.push({ label: info.label, effect, occluded: info.occluded, index: idx });
        if (!effect.length) process.stdout.write(`  DEAD? ${route.route} · ${info.label || "(no label)"}\n`);
      }
      route.dynamic = dynamic;
    }
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ base: BASE, mode: MODE, at: new Date().toISOString(), routes: results }, null, 2));
  const dead = results.flatMap((r) => (r.dynamic || []).filter((d) => !d.effect.length).map((d) => ({ route: r.route, ...d })));
  const unwired = results.flatMap((r) => r.controls.filter((c) => !c.wired).map((c) => ({ route: r.route, ...c })));
  process.stdout.write(`\n${results.length} routes · ${results.reduce((n, r) => n + r.controls.length, 0)} controls\n`);
  process.stdout.write(`unwired: ${unwired.length}\n`);
  for (const u of unwired) process.stdout.write(`  ${u.route} · ${u.tag} · ${u.text || u.attrs.id || u.attrs.class || "?"}\n`);
  process.stdout.write(`no observable effect: ${dead.length}\n`);
  for (const d of dead) process.stdout.write(`  ${d.route} · ${d.label || d.tag}\n`);
  process.stdout.write(`report: ${OUT}\n`);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
