// Logic with no DOM, shared by the views and imported directly by the unit
// tests (tests/ui-logic.test.cjs).

// "example.com/pricing" -> "https://example.com/pricing". People paste
// addresses the way they say them; a local server gets http://. Anything
// that does not look like an address is returned as typed, so the form can
// say what is wrong with it.
export function withScheme(line) {
  const t = String(line ?? '').trim();
  if (!t || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  if (t.startsWith('//')) return 'https:' + t;
  // A dev server or a box on the network, by name or by number, speaks http.
  if (/^(localhost|(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!:|\/|$)|(?=[:/?#]|$))){4}|\[[0-9a-f:]+\])(:\d{1,5})?([/?#]|$)/i.test(t)) return 'http://' + t;
  return /^[^\s/:@]+\.[a-z]{2,}\.?(:\d{1,5})?([/?#]\S*)?$/i.test(t) ? 'https://' + t : t;
}

/** withScheme on every line of a pasted list; blank lines are kept, runs of them collapse. */
export function withSchemes(raw) {
  return String(raw ?? '').split('\n').map((l) => (l.trim() ? withScheme(l) : '')).join('\n').replace(/\n{3,}/g, '\n\n');
}

/** An address on this computer or a private network (staging, a dev server). */
export function isPrivateAddress(address) {
  let host;
  try { host = new URL(withScheme(address)).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch (_) { return false; }
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.includes(':')) return /^(::1$|(?:fc|fd|fe[89ab])[0-9a-f]*:)/.test(host);
  // Whole addresses only: "10.example.com" is an ordinary public name.
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.)/.test(host);
}

// How thorough a scan is. One choice instead of eleven switches; the switches
// are still there under "Customise".
const EVERY_CHECK = ['checkHealth', 'checkLinks', 'checkImages', 'checkConsole', 'checkA11y', 'checkLayout', 'runAudit', 'checkVisual'];
export const DEPTHS = [
  { id: 'quick', name: 'Quick', about: 'Is anything broken? Page health, links, images and browser errors.', checks: EVERY_CHECK.slice(0, 4), screens: ['desktop'] },
  { id: 'standard', name: 'Standard', about: 'Quick, plus accessibility, on desktop and phone.', checks: EVERY_CHECK.slice(0, 5), screens: ['desktop', 'phone'] },
  { id: 'full', name: 'Full', about: 'Everything: adds layout, Lighthouse and screenshot comparison, on three screens.', checks: EVERY_CHECK, screens: ['desktop', 'iPad', 'phone'] },
];
/** The depth a form matches exactly, or 'custom'. */
export function depthOf(form) {
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  const on = EVERY_CHECK.filter((k) => form[k]);
  const hit = DEPTHS.find((d) => same(on, d.checks) && same(form.viewportLabels || [], d.screens) && !(form.devicePresets || []).length);
  return hit ? hit.id : 'custom';
}
/** The form with a depth's checks and screens. */
export function withDepth(form, id) {
  const d = DEPTHS.find((x) => x.id === id);
  if (!d) return form;
  return { ...form, ...Object.fromEntries(EVERY_CHECK.map((k) => [k, d.checks.includes(k)])), viewportLabels: [...d.screens], devicePresets: [] };
}

/** "https://www.shop.example.com/a" -> "shop.example.com"; '' when it is not an address. */
export function siteNameOf(address) {
  try { return new URL(withScheme(address)).hostname.replace(/^www\./i, ''); } catch (_) { return ''; }
}

/**
 * A run's result in words. A run whose open issues are all minor reads as
 * calm everywhere: "Issues found" is kept for something worth acting on.
 * counts is { critical, major, minor } when the issues are known.
 */
const OUTCOMES = { completed: ['good', 'Passed'], 'issues-found': ['warn', 'Issues found'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] };
export function outcomeLabel(outcome, counts) {
  if (outcome === 'issues-found' && counts && !counts.critical && !counts.major) {
    return counts.minor ? ['good', 'Minor issues only'] : ['good', 'Nothing open'];
  }
  return OUTCOMES[outcome] || ['muted', outcome || '—'];
}

/**
 * Reads a CSS duration ("120ms", "0.2s", "0") as milliseconds; anything
 * unreadable is 0, which every motion helper treats as "do not animate".
 */
export function durationMs(raw) {
  const s = String(raw ?? '').trim();
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n < 0) return 0;
  if (s.endsWith('ms')) return n;
  if (s.endsWith('s')) return n * 1000;
  return n;
}

/**
 * Issues on nearly every page (a header, a footer, a template) apart from the
 * pages' own. Below four pages "nearly every" means nothing, so none are shared.
 */
export function splitShared(issues, pageCount) {
  const open = issues.filter((i) => !(i.triage && ['ignored', 'accepted'].includes(i.triage.state)));
  if (pageCount < 4) return { shared: [], own: open };
  const isShared = (i) => i.pages.length >= pageCount * 0.8;
  return { shared: open.filter(isShared), own: open.filter((i) => !isShared(i)) };
}
