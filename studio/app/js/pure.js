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
  if (/^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d{1,5})?([/?#]|$)/i.test(t)) return 'http://' + t;
  return /^[^\s/:@]+\.[a-z]{2,}\.?(:\d{1,5})?([/?#]\S*)?$/i.test(t) ? 'https://' + t : t;
}

/** withScheme on every line of a pasted list; blank lines are kept, runs of them collapse. */
export function withSchemes(raw) {
  return String(raw ?? '').split('\n').map((l) => (l.trim() ? withScheme(l) : '')).join('\n').replace(/\n{3,}/g, '\n\n');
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
