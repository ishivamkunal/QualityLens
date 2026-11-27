// Visual effects: ambient background, score ring, radar, sparkline, burst.
// Every animation loop stops when its canvas leaves the page and respects
// prefers-reduced-motion (one static frame is drawn instead).

import { reducedMotion, tone, esc } from './lib.js';

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);

function fit(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = DPR();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return { w, h, dpr };
}

// ── Ambient background: star field + horizon grid ─────────────────────────
export function startBackground(canvas) {
  const ctx = canvas.getContext('2d');
  let stars = [];
  let t = 0;
  const seed = () => {
    const { w, h } = fit(canvas);
    const n = Math.round((w * h) / 9000);
    stars = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, z: Math.random() * 0.8 + 0.2, p: Math.random() * Math.PI * 2 }));
  };
  const draw = () => {
    const { w, h, dpr } = fit(canvas);
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      const a = 0.25 + 0.55 * s.z * (0.6 + 0.4 * Math.sin(t * 0.8 + s.p));
      ctx.fillStyle = `rgba(190,210,255,${a.toFixed(3)})`;
      ctx.fillRect(s.x, s.y, s.z * 1.6 * dpr, s.z * 1.6 * dpr);
      s.y -= s.z * 0.06 * dpr;
      if (s.y < 0) s.y = h;
    }
    // Perspective grid on the horizon.
    const horizon = h * 0.78;
    ctx.save();
    ctx.globalAlpha = 0.5;
    const g = ctx.createLinearGradient(0, horizon, 0, h);
    g.addColorStop(0, 'rgba(69,240,255,0)');
    g.addColorStop(1, 'rgba(141,125,255,0.22)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 1 * dpr;
    for (let i = -24; i <= 24; i++) {
      ctx.beginPath();
      ctx.moveTo(w / 2 + i * 14 * dpr, horizon);
      ctx.lineTo(w / 2 + i * 120 * dpr, h);
      ctx.stroke();
    }
    const offset = (t * 22 * dpr) % (40 * dpr);
    for (let y = 0; y < h - horizon; y += 40 * dpr) {
      const yy = horizon + Math.pow((y + offset) / (h - horizon), 2.2) * (h - horizon);
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(w, yy); ctx.stroke();
    }
    ctx.restore();
  };
  seed();
  window.addEventListener('resize', seed);
  if (reducedMotion()) { draw(); return; }
  let last = 0;
  const loop = (now) => {
    // ~30 fps is plenty for an ambient layer.
    if (now - last > 33 && !document.hidden) { t += 0.033; draw(); last = now; }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ── Score ring ────────────────────────────────────────────────────────────
let ringId = 0;
export function scoreRing(score, { size = '', label = 'Quality' } = {}) {
  const id = `ring${++ringId}`;
  const r = 84;
  const c = 2 * Math.PI * r;
  const value = typeof score === 'number' ? score : 0;
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i / 60) * Math.PI * 2;
    const r1 = 98, r2 = i % 5 === 0 ? 104 : 101;
    return `<line x1="${100 + r1 * Math.cos(a)}" y1="${100 + r1 * Math.sin(a)}" x2="${100 + r2 * Math.cos(a)}" y2="${100 + r2 * Math.sin(a)}" stroke-width="${i % 5 === 0 ? 1.4 : 0.8}"/>`;
  }).join('');
  const colors = { good: ['#45f0ff', '#34f0a3'], warn: ['#ffc547', '#ff8a5f'], bad: ['#ff5572', '#ff5fd2'], muted: ['#5a6684', '#5a6684'] }[tone(score)];
  return `<div class="score-ring ${size}" data-score="${value}">
    <svg viewBox="0 0 200 200" aria-hidden="true">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient></defs>
      <g class="ticks">${ticks}</g>
      <circle class="track" cx="100" cy="100" r="${r}" fill="none" stroke-width="12"/>
      <circle class="arc" cx="100" cy="100" r="${r}" fill="none" stroke="url(#${id})" stroke-width="12" stroke-linecap="round"
        stroke-dasharray="${c}" stroke-dashoffset="${c}" data-target="${c * (1 - value / 100)}"/>
    </svg>
    <div class="center"><div><div class="num" data-count="${typeof score === 'number' ? value : ''}">${typeof score === 'number' ? 0 : '—'}</div><div class="lbl">${esc(label)}</div></div></div>
  </div>`;
}

/** Animate every ring and counter inside root. */
export function animateIn(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('.score-ring .arc').forEach((arc) => { arc.style.strokeDashoffset = arc.dataset.target; });
    root.querySelectorAll('[data-count]').forEach((el) => countUp(el, Number(el.dataset.count)));
  });
}

export function countUp(el, to, ms = 550) {
  if (el.dataset.count === '' || !Number.isFinite(to)) return;
  // Never show a misleading mid-animation value to a hidden tab or a reader who prefers no motion.
  if (reducedMotion() || document.hidden) { el.textContent = Math.round(to); return; }
  el.setAttribute('aria-label', String(Math.round(to)));
  const from = Number(el.textContent) || 0;
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / ms);
    const eased = 1 - Math.pow(1 - k, 4);
    el.textContent = Math.round(from + (to - from) * eased);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ── Sparkline ─────────────────────────────────────────────────────────────
export function sparkline(points, { height = 120 } = {}) {
  if (!points.length) return '<div class="muted" style="padding:30px 0">Scores appear here after a few runs.</div>';
  const w = 600, h = height, pad = 10;
  const xs = points.map((_, i) => pad + (points.length === 1 ? (w - 2 * pad) / 2 : (i / (points.length - 1)) * (w - 2 * pad)));
  const ys = points.map((p) => h - pad - (p / 100) * (h - 2 * pad));
  const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const area = `${line} L${xs[xs.length - 1].toFixed(1)},${h} L${xs[0].toFixed(1)},${h} Z`;
  const id = `sp${++ringId}`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Score trend: ${points.join(', ')}">
    <defs>
      <linearGradient id="${id}a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#45f0ff" stop-opacity=".35"/><stop offset="1" stop-color="#8d7dff" stop-opacity="0"/></linearGradient>
      <linearGradient id="${id}l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#45f0ff"/><stop offset="1" stop-color="#ff5fd2"/></linearGradient>
    </defs>
    ${[25, 50, 75].map((v) => `<line x1="0" x2="${w}" y1="${h - pad - (v / 100) * (h - 2 * pad)}" y2="${h - pad - (v / 100) * (h - 2 * pad)}" stroke="rgba(255,255,255,.06)" stroke-dasharray="4 6"/>`).join('')}
    <path d="${area}" fill="url(#${id}a)"/>
    <path d="${line}" fill="none" stroke="url(#${id}l)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    ${xs.map((x, i) => `<circle cx="${x}" cy="${ys[i]}" r="${i === xs.length - 1 ? 5 : 3}" fill="${i === xs.length - 1 ? '#fff' : '#45f0ff'}" vector-effect="non-scaling-stroke"/>`).join('')}
  </svg>`;
}

// ── Radar ────────────────────────────────────────────────────────────────
// Blips are pages; distance from the centre grows with how unhealthy a page
// is, so problems sit on the outer ring where the eye goes.
const VERDICT_COLOR = { healthy: '#34f0a3', 'needs-review': '#ffc547', down: '#ff5572', unknown: '#8d7dff' };
export function startRadar(canvas, blips) {
  const ctx = canvas.getContext('2d');
  const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
  const placed = blips.map((b) => ({
    ...b,
    angle: hash(b.id) * Math.PI * 2,
    dist: { healthy: 0.28, unknown: 0.5, 'needs-review': 0.62, down: 0.86 }[b.verdict || 'unknown'] + (hash(b.id + 'r') - 0.5) * 0.18,
    flash: 0,
  }));
  let sweep = -Math.PI / 2;
  let running = true;
  const draw = () => {
    const { w, h, dpr } = fit(canvas);
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 14 * dpr;
    ctx.clearRect(0, 0, w, h);
    // Rings and cross-hairs.
    ctx.strokeStyle = 'rgba(130,170,255,0.16)';
    ctx.lineWidth = dpr;
    for (let i = 1; i <= 4; i++) { ctx.beginPath(); ctx.arc(cx, cy, (R * i) / 4, 0, Math.PI * 2); ctx.stroke(); }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * R * 0.08, cy + Math.sin(a) * R * 0.08); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
    }
    // Sweep wedge.
    const wedge = ctx.createConicGradient ? ctx.createConicGradient(sweep - 0.9, cx, cy) : null;
    if (wedge) {
      wedge.addColorStop(0, 'rgba(69,240,255,0)');
      wedge.addColorStop(0.14, 'rgba(69,240,255,0.22)');
      wedge.addColorStop(0.145, 'rgba(69,240,255,0)');
      ctx.fillStyle = wedge;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, sweep - 0.9, sweep); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(69,240,255,0.9)';
    ctx.lineWidth = 1.5 * dpr;
    ctx.shadowColor = '#45f0ff'; ctx.shadowBlur = 12 * dpr;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R); ctx.stroke();
    ctx.shadowBlur = 0;
    // Blips light up as the sweep passes them.
    for (const b of placed) {
      const diff = ((sweep - b.angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      if (diff < 0.06) b.flash = 1;
      b.flash *= 0.975;
      const x = cx + Math.cos(b.angle) * R * b.dist;
      const y = cy + Math.sin(b.angle) * R * b.dist;
      const color = VERDICT_COLOR[b.verdict || 'unknown'];
      const glow = 0.35 + 0.65 * b.flash;
      ctx.globalAlpha = glow;
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 16 * dpr * glow;
      ctx.beginPath(); ctx.arc(x, y, (3 + 3 * b.flash) * dpr, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      if (b.flash > 0.3) {
        ctx.globalAlpha = b.flash * 0.9;
        ctx.strokeStyle = color; ctx.lineWidth = dpr;
        ctx.beginPath(); ctx.arc(x, y, (8 + 18 * (1 - b.flash)) * dpr, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#eaf0ff';
        ctx.font = `${11 * dpr}px "Cascadia Code", monospace`;
        ctx.fillText(String(b.label).slice(0, 28), x + 10 * dpr, y - 8 * dpr);
      }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = '#45f0ff';
    ctx.beginPath(); ctx.arc(cx, cy, 3 * dpr, 0, Math.PI * 2); ctx.fill();
  };
  if (reducedMotion()) { placed.forEach((b) => { b.flash = 1; }); draw(); return () => {}; }
  const loop = () => {
    if (!running) return;
    if (!canvas.isConnected) { running = false; return; }
    if (!document.hidden) { sweep += 0.018; draw(); }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return () => { running = false; };
}

// ── Burst: a one-shot particle celebration ───────────────────────────────
export function burst(canvas, { colors = ['#45f0ff', '#8d7dff', '#ff5fd2', '#34f0a3'] } = {}) {
  if (reducedMotion()) return;
  const ctx = canvas.getContext('2d');
  const { w, h, dpr } = fit(canvas);
  const parts = Array.from({ length: 160 }, () => {
    const a = Math.random() * Math.PI * 2;
    const v = (2 + Math.random() * 7) * dpr;
    return { x: w / 2, y: h * 0.42, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2 * dpr, life: 1, c: colors[(Math.random() * colors.length) | 0], s: (1 + Math.random() * 2.5) * dpr };
  });
  const loop = () => {
    ctx.clearRect(0, 0, w, h);
    let alive = 0;
    for (const p of parts) {
      if (p.life <= 0) continue;
      alive++;
      p.x += p.vx; p.y += p.vy; p.vy += 0.09 * dpr; p.vx *= 0.985; p.life -= 0.011;
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.c; ctx.shadowColor = p.c; ctx.shadowBlur = 10 * dpr;
      ctx.fillRect(p.x, p.y, p.s, p.s * 2.2);
    }
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
    if (alive && canvas.isConnected) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
