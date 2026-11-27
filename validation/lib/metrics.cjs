'use strict';

/** Confusion matrix, precision, recall, F1 — with the counts behind them. */
function confusion(rows, { predicted, actual }) {
  const m = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const r of rows) {
    const p = !!predicted(r);
    const a = !!actual(r);
    if (p && a) m.tp += 1; else if (p && !a) m.fp += 1; else if (!p && a) m.fn += 1; else m.tn += 1;
  }
  return withRates(m);
}

function withRates(m) {
  const precision = m.tp + m.fp ? m.tp / (m.tp + m.fp) : null;
  const recall = m.tp + m.fn ? m.tp / (m.tp + m.fn) : null;
  const f1 = precision != null && recall != null && precision + recall ? (2 * precision * recall) / (precision + recall) : null;
  const falseAlarmRate = m.fp + m.tn ? m.fp / (m.fp + m.tn) : null;
  return { ...m, n: m.tp + m.fp + m.fn + m.tn, precision, recall, f1, falseAlarmRate };
}

/** Pair-counting precision/recall for a clustering (grouping) against truth. */
function pairwise(items, { predicted, actual }) {
  const m = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const p = predicted(items[i]) != null && predicted(items[i]) === predicted(items[j]);
      const a = actual(items[i]) != null && actual(items[i]) === actual(items[j]);
      if (p && a) m.tp += 1; else if (p && !a) m.fp += 1; else if (!p && a) m.fn += 1; else m.tn += 1;
    }
  }
  return withRates(m);
}

/** Wilson 95 % interval for a proportion k/n. */
function wilson(k, n) {
  if (!n) return null;
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - r) / d), Math.min(1, (c + r) / d)];
}

const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)} %`);

function matrixMarkdown(name, m) {
  const ci = wilson(m.tp, m.tp + m.fn);
  return [
    `**${name}** — precision ${pct(m.precision)}, recall ${pct(m.recall)}${ci ? ` (95 % CI ${pct(ci[0])}–${pct(ci[1])})` : ''}, F1 ${m.f1 == null ? '—' : m.f1.toFixed(3)}, n = ${m.n}`,
    '',
    '| | actual yes | actual no |',
    '|---|---|---|',
    `| **predicted yes** | ${m.tp} (TP) | ${m.fp} (FP) |`,
    `| **predicted no** | ${m.fn} (FN) | ${m.tn} (TN) |`,
  ].join('\n');
}

/** Small deterministic RNG so every run picks the same targets. */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

module.exports = { confusion, pairwise, wilson, withRates, matrixMarkdown, pct, rng };
