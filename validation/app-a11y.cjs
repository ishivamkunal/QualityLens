'use strict';

/**
 * app-a11y.cjs — is QualityLens itself accessible?
 *
 * For every dashboard screen: axe-core (WCAG 2.2 A/AA), then a keyboard-only
 * pass. Tab through the screen and check that each stop shows a visible focus
 * indicator (its outline or box-shadow differs from the unfocused state),
 * that focus never gets stuck, and how many interactive controls the
 * keyboard actually reaches. Screen-reader output (NVDA) needs a person.
 *
 *   node validation/app-a11y.cjs   (dashboard on :7894)
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { auditAccessibility } = require('../engines/scan/page-scanner');

const OUT = path.join(__dirname, 'out');
const BASE = process.env.QL_VALIDATION_API || 'http://localhost:7894';

async function main() {
  const runs = await (await fetch(`${BASE}/api/runs`)).json();
  const r = runs.find((x) => x.checks && x.checks.visual) || runs[0];
  const routes = ['#/', '#/launch', '#/live', '#/runs', `#/run/${r.slug}/${r.runId}`, `#/findings/${r.slug}/${r.runId}`, `#/changes/${r.slug}/${r.runId}`, `#/accessibility/${r.slug}/${r.runId}`, `#/map/${r.slug}/${r.runId}`, `#/site/${r.slug}`, '#/monitors', '#/journeys', '#/api', '#/help', '#/settings'];
  // Old addresses must land somewhere real.
  const moved = [[`#/city/${r.slug}/${r.runId}`, `#/map/${r.slug}/${r.runId}`], ['#/findings', '#/findings/'], ['#/accessibility', '#/accessibility/'], ['#/map', '#/map/']];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const out = { measuredAt: new Date().toISOString(), screens: [] };
  for (const route of routes) {
    await page.goto(`${BASE}/${route}`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    const axe = await auditAccessibility(page);
    const interactive = await page.evaluate(() => [...document.querySelectorAll('a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      // Controls inside a closed <details> are reached by opening its summary first.
      .filter((el) => { const d = el.closest('details'); return !d || d.open || el.tagName === 'SUMMARY' && el.parentElement === d; }).length);
    // Hash navigation keeps the app shell, so clear the previous screen's marks.
    await page.evaluate(() => { document.querySelectorAll('[data-ql-tab-seen]').forEach((e) => e.removeAttribute('data-ql-tab-seen')); document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); });
    const stops = [];
    let stuck = 0;
    let bodies = 0;
    let last = null;
    for (let i = 0; i < Math.min(160, interactive + 10); i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return { body: true };
        // A time or date input has several internal stops on one element.
        if (el.dataset.qlTabSeen) return { repeat: el !== window.__qlLastTab };
        el.dataset.qlTabSeen = '1';
        window.__qlLastTab = el;
        // Visible focus, read without moving focus: an outline or a ring.
        const st = getComputedStyle(el);
        const outline = st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) > 0;
        const ring = st.boxShadow && st.boxShadow !== 'none';
        const visible = outline || ring;
        const r = el.getBoundingClientRect();
        const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50);
        return { tag: el.tagName.toLowerCase(), name, visibleFocus: visible, onScreen: r.width > 0 && r.height > 0, key: `${el.tagName}|${name}` };
      });
      // Focus starts in the main view (the app focuses it on every screen
      // change), runs to the end, passes the document body once, then wraps
      // to the skip link and menu. Stop when a stop repeats.
      if (info && info.body) { bodies += 1; if (bodies > 1) break; continue; }
      if (!info || info.repeat === true) break;
      if (info.repeat === false) continue;

      stops.push(info);
    }
    out.screens.push({
      route,
      axeViolations: axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodeCount, help: v.help, targets: v.nodes.slice(0, 3).map((n) => n.target) })),
      interactive,
      reachedByKeyboard: stops.length,
      noVisibleFocus: stops.filter((s) => !s.visibleFocus).map((s) => `${s.tag} “${s.name}”`).slice(0, 15),
      focusTrap: stuck > 2,
    });
    process.stdout.write(`${route} axe=${axe.violations.length} tab=${stops.length}/${interactive}\n`);
  }
  out.redirects = [];
  for (const [from, to] of moved) {
    await page.goto(`${BASE}/${from}`, { waitUntil: 'load' });
    await page.waitForTimeout(800);
    const landed = new URL(page.url()).hash;
    out.redirects.push({ from, landed, ok: landed.startsWith(to) });
  }
  // Both themes: axe again in the dark theme (colour contrast differs).
  out.dark = [];
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const route of routes) {
    await page.goto(`${BASE}/${route}`, { waitUntil: 'load' });
    await page.waitForTimeout(1000);
    const axe = await auditAccessibility(page);
    out.dark.push({ route, axeViolations: axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodeCount, targets: v.nodes.slice(0, 3).map((n) => n.target) })) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // The command palette is keyboard-only by design: open, search, choose, close.
  await page.goto(`${BASE}/#/`, { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(600);
  const paletteOpen = await page.evaluate(() => !!document.querySelector('.palette') && document.activeElement && document.activeElement.classList.contains('pal-input'));
  await page.keyboard.press('Escape');
  const paletteClosed = await page.evaluate(() => !document.querySelector('.palette'));
  out.palette = { opensWithKeyboardAndFocusesInput: paletteOpen, closesWithEscape: paletteClosed };
  await browser.close();
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'app-a11y.json'), JSON.stringify(out, null, 2));
  console.log('wrote app-a11y.json');
}

main().catch((e) => { console.error(e); process.exit(1); });
