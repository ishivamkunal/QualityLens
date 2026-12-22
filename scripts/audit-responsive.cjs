// Responsive hit-test audit: at each realistic window size, is every visible
// button actually the element under its own centre point? A button covered by
// a header, drawer, toast or scrim is reported here.
const { chromium } = require("playwright");
const BASE = process.env.QL_AUDIT_BASE || "http://127.0.0.1:7892";
const ROUTES = [
  ["overview", "#/"], ["launch", "#/launch"], ["runs", "#/runs"], ["monitors", "#/monitors"],
  ["journeys", "#/journeys"], ["api", "#/api"], ["settings", "#/settings"], ["help", "#/help"],
  ["run-summary", "#/run/live_check/20261205-105556"], ["run-findings", "#/findings/live_check/20261205-105556"],
  ["run-changes", "#/changes/live_check/20261205-105556"], ["run-a11y", "#/accessibility/live_check/20261205-105556"],
  ["run-map", "#/map/live_check/20261205-105556"], ["site", "#/site/live_check"],
  ["findings-many", "#/findings/random9128/20261111-133853"],
];
const SIZES = [[1440, 920], [1280, 800], [1100, 760], [960, 640], [760, 900], [390, 844]];
(async () => {
  const b = await chromium.launch({ headless: true });
  const issues = [];
  for (const [w, h] of SIZES) {
    const p = await b.newPage({ viewport: { width: w, height: h } });
    for (const [name, hash] of ROUTES) {
      await p.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
      await p.waitForTimeout(700);
      const info = await p.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('button, [role="button"], [role="tab"], [role="option"]')) {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width < 2 || r.height < 2) continue;
          if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
          const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
          const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
          const hit = document.elementFromPoint(cx, cy);
          const label = (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 70);
          const covered = !!(hit && hit !== el && !el.contains(hit));
          const clipped = r.left < 0 || r.right > innerWidth || r.width < 24 || r.height < 16;
          if (covered || clipped) out.push({ label, covered, clipped, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], hit: hit ? `${hit.tagName.toLowerCase()}#${hit.id}.${(hit.className || "").toString().slice(0, 40)}` : null });
        }
        return { out, scrollWidth: document.documentElement.scrollWidth, innerWidth };
      });
      for (const x of info.out) issues.push({ size: `${w}x${h}`, route: name, ...x });
      if (info.scrollWidth > info.innerWidth + 1) issues.push({ size: `${w}x${h}`, route: name, label: "(horizontal overflow)", covered: false, clipped: true, scrollWidth: info.scrollWidth });
    }
    await p.close();
  }
  console.log(`${issues.length} hit-test issues`);
  for (const x of issues) console.log(JSON.stringify(x));
  await b.close();
})();
