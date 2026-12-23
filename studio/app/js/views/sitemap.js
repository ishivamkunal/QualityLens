// Links: the destinations to fix, then a map of how the pages connect.

import { api, esc, icon, safeUrl, reducedMotion, themeColor } from '../lib.js';

const STATUS = {
  broken: { color: '#B42318', label: 'Broken link target' },
  'env-leak': { color: '#8C3B5E', label: 'Non-production target' },
  blocked: { color: '#B07A10', label: 'Blocked / guarded' },
  redirect: { color: '#3E5C76', label: 'Redirects' },
  ok: { color: '#8A8D92', label: 'Internal page' },
  external: { color: '#B9B5AE', label: 'External site' },
  skipped: { color: '#9A968F', label: 'Not checked' },
};
const VERDICT = { healthy: '#1F6B3A', 'needs-review': '#B07A10', down: '#B42318' };

export async function render(root, params, { setCrumbs }) {
  setCrumbs(['Site map']);
  if (!params.slug) {
    root.innerHTML = `<section class="panel pad empty"><h3>No site map yet</h3><p>Run a scan with the Links check to map how your pages connect.</p><a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a></section>`;
    return null;
  }
  root.innerHTML = '<div class="panel skeleton map-stage"></div>';
  const [graph, detail] = await Promise.all([
    api(`/api/runs/${params.slug}/${params.runId}/graph`),
    api(`/api/runs/${params.slug}/${params.runId}`),
  ]);
  setCrumbs(['Runs', detail.siteName, 'Links']);

  if (!graph.edges.length) {
    root.innerHTML = `<section class="panel pad empty"><h3>No links in this run</h3><p>The site map is built from the Links check. Run a scan with Links turned on.</p>
      <div class="row" style="justify-content:center"><a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a></div></section>`;
    return null;
  }

  // What to fix comes first, as a list; the map below shows how pages connect.
  const ORDER = ['broken', 'env-leak', 'blocked'];
  const worstFirst = graph.nodes.filter((n) => ORDER.includes(n.status)).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.inbound - a.inbound);
  const problems = worstFirst.length;
  const scannedCount = graph.nodes.filter((n) => n.scanned).length;
  const labelOf = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const sourcesOf = (n) => [...new Set(graph.edges.filter((e) => e.target === n.id).map((e) => e.source))];
  const NOTE = { broken: ['critical', 'Broken'], 'env-leak': ['critical', 'Not the live site'], blocked: ['minor', 'Could not check'] };
  const fixList = problems ? `<table class="runs-table link-fixes"><thead><tr><th>Destination</th><th>Problem</th><th>Linked from</th></tr></thead><tbody>${worstFirst.slice(0, 50).map((n) => {
    const from = sourcesOf(n);
    const url = safeUrl(n.url);
    return `<tr><td>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(n.url)}</a>` : esc(n.label)}</td><td><span class="sev-dot ${NOTE[n.status][0]}"></span>${NOTE[n.status][1]}</td>
      <td>${from.length >= 4 && from.length >= scannedCount * 0.8 ? `Nearly every page (${from.length})` : `${from.slice(0, 3).map((id) => esc(labelOf.get(id) || id)).join(', ')}${from.length > 3 ? ` and ${from.length - 3} more` : ''}`}</td></tr>`;
  }).join('')}</tbody></table>${problems > 50 ? `<p class="muted">${problems - 50} more in Issues.</p>` : ''}` : '<div class="empty"><h3>Every link destination works</h3><p>No dead links, and none to staging or test sites.</p></div>';
  root.innerHTML = `
    <div class="view-head">
      <div><h2>${problems ? `${problems} destination${problems === 1 ? '' : 's'} to look at` : 'Links'}</h2>
        <span class="muted">${graph.totals.edges} links to ${graph.totals.nodes} destinations were checked</span></div>
      ${problems ? `<a class="btn sm" href="#/findings/${esc(params.slug)}/${esc(params.runId)}?engine=links">${icon('list')}Open in Issues</a>` : ''}
    </div>
    ${fixList}
    <div class="view-head" style="margin-top:44px">
      <div><h2>How the pages connect</h2>
        <span class="muted">Drag to move, scroll to zoom, choose a dot for details${graph.totals.shownNodes < graph.totals.nodes ? ` · showing the ${graph.totals.shownNodes} most connected` : ''}</span></div>
      <div class="row wrap">
        <button class="chip" id="t-external" aria-pressed="${graph.nodes.length <= 40}">External sites</button>
        <button class="chip" id="t-problems" aria-pressed="false">Only problems</button>
        <button class="btn sm" id="t-fit">${icon('refresh')}Re-center</button>
      </div>
    </div>
    <section class="panel map-stage">
      <canvas id="map" role="img" aria-label="Graph of ${graph.nodes.length} pages and their links. Use the list in the side panel for details."></canvas>
      <div class="map-overlay"><div class="panel legend">
        ${['ok', 'redirect', 'external', 'broken', 'env-leak', 'blocked'].map((k) => `<span><i style="background:${STATUS[k].color}"></i>${STATUS[k].label}</span>`).join('')}
        <span><i style="background:transparent;border:2px solid #1F6B3A"></i>Scanned page, ringed by its health</span>
      </div></div>
      <div class="map-tip" id="tip" hidden></div>
      <aside class="panel map-side" id="side"></aside>
    </section>`;

  const canvas = root.querySelector('#map');
  const ctx = canvas.getContext('2d');
  const side = root.querySelector('#side');
  const tip = root.querySelector('#tip');
  const show = { external: graph.nodes.length <= 40, problems: false };
  // The same run always draws the same map: positions come from a fixed seed.
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const ink = (name, a) => { ctx.globalAlpha = a; return themeColor(name); };

  // Sections: the first path segment of internal pages, the host of
  // external ones. Nodes start near their section and are pulled toward it,
  // so a large site reads as islands instead of a hairball.
  const sectionOf = (n) => {
    try {
      const u = new URL(n.id || n.url || n.label);
      if (n.kind === 'external') return `↗ ${u.hostname.replace(/^www\./, '')}`;
      return `/${u.pathname.split('/').filter(Boolean)[0] || ''}`;
    } catch (_) { return n.kind === 'external' ? '↗ external' : '/'; }
  };
  const sectionNames = [...new Set(graph.nodes.map(sectionOf))];
  const sectionAngle = new Map(sectionNames.map((s, i) => [s, (i / Math.max(1, sectionNames.length)) * Math.PI * 2]));
  const byId = new Map();
  const nodes = graph.nodes.map((n) => {
    const section = sectionOf(n);
    const a = sectionAngle.get(section) + (random() - 0.5) * 0.5;
    const r = (n.kind === 'external' ? 320 : 170) + random() * 60;
    const node = { ...n, section, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, radius: n.scanned ? 11 + Math.min(10, Math.sqrt(n.outbound)) : 4 + Math.min(8, Math.sqrt(n.inbound) * 1.6) };
    byId.set(n.id, node);
    return node;
  });
  const edges = graph.edges.map((e) => ({ ...e, s: byId.get(e.source), t: byId.get(e.target), phase: random() }));
  const visible = (n) => (show.external || n.kind !== 'external') && (!show.problems || n.scanned || ['broken', 'env-leak', 'blocked'].includes(n.status));

  let view = { x: 0, y: 0, k: 1 };
  let alpha = 1;
  let hover = null;
  let selected = null;
  let running = true;
  let dragging = null, panning = null, moved = false;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const resize = () => {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
  };
  resize();
  const fitView = () => {
    const shown = nodes.filter(visible);
    if (!shown.length) return;
    const xs = shown.map((n) => n.x), ys = shown.map((n) => n.y);
    const w = Math.max(...xs) - Math.min(...xs) + 120, h = Math.max(...ys) - Math.min(...ys) + 120;
    const r = canvas.getBoundingClientRect();
    view.k = Math.min(2.4, Math.max(0.2, Math.min((r.width - 360) / w, r.height / h)));
    view.x = -((Math.max(...xs) + Math.min(...xs)) / 2) * view.k - 160;
    view.y = -((Math.max(...ys) + Math.min(...ys)) / 2) * view.k;
  };

  const tick = () => {
    const shown = nodes.filter(visible);
    for (let i = 0; i < shown.length; i++) {
      const a = shown[i];
      for (let j = i + 1; j < shown.length; j++) {
        const b = shown[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        let d2 = dx * dx + dy * dy || 0.01;
        if (d2 > 160000) continue;
        const f = (900 * alpha) / d2;
        const d = Math.sqrt(d2);
        dx /= d; dy /= d;
        a.vx += dx * f * 40; a.vy += dy * f * 40;
        b.vx -= dx * f * 40; b.vy -= dy * f * 40;
      }
    }
    for (const e of edges) {
      if (!visible(e.s) || !visible(e.t)) continue;
      const dx = e.t.x - e.s.x, dy = e.t.y - e.s.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const rest = e.t.kind === 'external' ? 170 : 110;
      const f = ((d - rest) / d) * 0.02 * alpha;
      e.s.vx += dx * f; e.s.vy += dy * f;
      e.t.vx -= dx * f; e.t.vy -= dy * f;
    }
    const centroids = new Map();
    for (const n of shown) {
      const c = centroids.get(n.section) || { x: 0, y: 0, n: 0 };
      c.x += n.x; c.y += n.y; c.n += 1;
      centroids.set(n.section, c);
    }
    for (const n of shown) {
      if (n === dragging) continue;
      const c = centroids.get(n.section);
      if (c && c.n > 1) { n.vx += (c.x / c.n - n.x) * 0.012 * alpha; n.vy += (c.y / c.n - n.y) * 0.012 * alpha; }
      n.vx -= n.x * 0.004 * alpha; n.vy -= n.y * 0.004 * alpha;
      n.vx *= 0.82; n.vy *= 0.82;
      n.x += n.vx; n.y += n.vy;
    }
    alpha = Math.max(0.02, alpha * 0.992);
  };

  const toScreen = (n) => [(n.x * view.k + view.x) * dpr + canvas.width / 2, (n.y * view.k + view.y) * dpr + canvas.height / 2];
  let t0 = performance.now();
  const draw = (now = performance.now()) => {
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const focus = selected || hover;
    const linked = new Set();
    if (focus) for (const e of edges) { if (e.s === focus) linked.add(e.t); if (e.t === focus) linked.add(e.s); }

    for (const e of edges) {
      if (!visible(e.s) || !visible(e.t)) continue;
      const [x1, y1] = toScreen(e.s); const [x2, y2] = toScreen(e.t);
      const bad = e.category === 'broken' || e.category === 'env-leak';
      const lit = focus && (e.s === focus || e.t === focus);
      // Links between healthy pages stay faint: they are texture until a page
      // is chosen, and then only that page's links come forward.
      ctx.strokeStyle = bad ? STATUS[e.category].color : themeColor('--text');
      ctx.globalAlpha = lit ? (bad ? 0.9 : 0.55) : focus ? 0.03 : bad ? 0.28 : 0.06;
      ctx.lineWidth = (lit ? 1.4 : 1) * dpr;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      // Pulses travel along problem links.
      if (bad && lit && !reducedMotion()) {
        const p = (t * 0.5 + e.phase) % 1;
        ctx.fillStyle = STATUS[e.category].color;
        ctx.beginPath(); ctx.arc(x1 + (x2 - x1) * p, y1 + (y2 - y1) * p, 2.4 * dpr, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
      }
    }
    ctx.globalAlpha = 1;
    // Section titles behind the nodes.
    const groups = new Map();
    for (const n of nodes) {
      if (!visible(n)) continue;
      const g = groups.get(n.section) || { x: 0, y: 0, n: 0, minY: Infinity };
      const [sx, sy] = toScreen(n);
      g.x += sx; g.y += sy; g.n += 1; g.minY = Math.min(g.minY, sy);
      groups.set(n.section, g);
    }
    ctx.textAlign = 'center';
    const titles = [];
    for (const [name, g] of groups) {
      if (g.n < 3) continue;
      ctx.fillStyle = ink('--muted', focus ? 0.3 : 1);
      ctx.font = `500 ${12 * dpr}px Geist, system-ui, sans-serif`;
      const text = `${name}  ${g.n}`; const w = ctx.measureText(text).width;
      const box = { x: g.x / g.n - w / 2, y: g.minY - 34 * dpr, w, h: 16 * dpr };
      // Two sections in one place: the first name stands, the second is on its pages.
      if (titles.some((p) => box.x < p.x + p.w && box.x + box.w > p.x && box.y < p.y + p.h && box.y + box.h > p.y)) continue;
      titles.push(box);
      ctx.fillText(text, g.x / g.n, g.minY - 22 * dpr);
    }
    ctx.textAlign = 'start';
    ctx.globalAlpha = 1;
    const labels = [];
    for (const n of nodes) {
      if (!visible(n)) continue;
      const [x, y] = toScreen(n);
      const r = n.radius * Math.max(0.6, Math.min(1.6, view.k)) * dpr;
      const color = n.scanned ? themeColor('--text') : (STATUS[n.status] || STATUS.ok).color;
      const dim = focus && n !== focus && !linked.has(n);
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = n.scanned ? themeColor('--panel') : color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      if (n.scanned) {
        ctx.strokeStyle = VERDICT[n.verdict] || '#8A8D92';
        ctx.lineWidth = 3 * dpr;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(x, y, r * 0.35, 0, Math.PI * 2); ctx.fill();
      }
      if (n.scanned || n === focus || linked.has(n) || view.k > 1.4) {
        const priority = n === focus ? 4 : linked.has(n) ? 3 : n.scanned ? 2 + Math.min(0.9, n.inbound / 100) : 1;
        labels.push({ n, x: x + r + 6 * dpr, y: y + 4 * dpr, dim, priority });
      }
      ctx.globalAlpha = 1;
    }
    // Labels last, most important first, never on top of each other.
    const placed = [...titles];
    labels.sort((a, b) => b.priority - a.priority);
    for (const l of labels) {
      const text = String(l.n.label).slice(0, 34);
      ctx.font = `${(l.n.scanned ? 12 : 11) * dpr}px Geist, system-ui, sans-serif`;
      const w = ctx.measureText(text).width;
      const h = 14 * dpr;
      const box = { x: l.x - 2, y: l.y - h + 2, w: w + 4, h };
      if (l.priority < 4 && placed.some((p) => box.x < p.x + p.w && box.x + box.w > p.x && box.y < p.y + p.h && box.y + box.h > p.y)) continue;
      placed.push(box);
      ctx.fillStyle = themeColor('--panel');
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = l.dim ? themeColor('--dim') : themeColor('--text');
      ctx.fillText(text, l.x, l.y);
    }
  };

  const loop = (now) => {
    if (!running || !canvas.isConnected) return;
    if (!document.hidden) {
      if (alpha > 0.03) tick();
      draw(now);
    }
    requestAnimationFrame(loop);
  };

  // Settle off-screen first so the first frame is already readable.
  for (let i = 0; i < 180; i++) tick();
  alpha = 0.3;
  fitView();
  if (reducedMotion()) draw(); else requestAnimationFrame(loop);

  // ── Interaction ──────────────────────────────────────────────────────
  const pick = (cx, cy) => {
    const r = canvas.getBoundingClientRect();
    const x = ((cx - r.left) - r.width / 2 - view.x) / view.k;
    const y = ((cy - r.top) - r.height / 2 - view.y) / view.k;
    let best = null, bestD = Infinity;
    for (const n of nodes) {
      if (!visible(n)) continue;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < n.radius + 6 / view.k && d < bestD) { best = n; bestD = d; }
    }
    return best;
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    moved = false;
    const n = pick(e.clientX, e.clientY);
    if (n) dragging = n; else panning = { x: e.clientX - view.x, y: e.clientY - view.y };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) {
      moved = true;
      const r = canvas.getBoundingClientRect();
      dragging.x = ((e.clientX - r.left) - r.width / 2 - view.x) / view.k;
      dragging.y = ((e.clientY - r.top) - r.height / 2 - view.y) / view.k;
      dragging.vx = dragging.vy = 0;
      alpha = Math.max(alpha, 0.25);
      if (reducedMotion()) draw();
      return;
    }
    if (panning) { moved = true; view.x = e.clientX - panning.x; view.y = e.clientY - panning.y; if (reducedMotion()) draw(); return; }
    const n = pick(e.clientX, e.clientY);
    hover = n;
    if (n) {
      const r = root.querySelector('.map-stage').getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = `${e.clientX - r.left + 14}px`;
      tip.style.top = `${e.clientY - r.top + 14}px`;
      tip.innerHTML = `<strong>${esc(n.label)}</strong><br><span class="muted">${esc((STATUS[n.status] || STATUS.ok).label)}${n.scanned ? ` · scanned${n.verdict ? ' · ' + esc(n.verdict) : ''}` : ''}<br>${n.inbound} in · ${n.outbound} out</span>`;
    } else tip.hidden = true;
    if (reducedMotion()) draw();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!moved) { const n = pick(e.clientX, e.clientY); selected = n; paintSide(); }
    dragging = null; panning = null;
  });
  canvas.addEventListener('pointerleave', () => { hover = null; tip.hidden = true; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
    const k = Math.min(4, Math.max(0.15, view.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    view.x = mx - ((mx - view.x) * k) / view.k;
    view.y = my - ((my - view.y) * k) / view.k;
    view.k = k;
    if (reducedMotion()) draw();
  }, { passive: false });

  const paintSide = (focusSel) => {
    if (!selected) {
      const scanned = nodes.filter((n) => n.scanned).sort((a, b) => b.inbound - a.inbound);
      side.innerHTML = `<h2 style="margin:0 0 4px;font-size:17px">Scanned pages</h2><p class="muted" style="margin:0 0 12px;font-size:12.5px">With the number of pages linking to each</p>
        <div class="stack" style="gap:8px">${scanned.slice(0, 60).map((n) => `<button class="filter-option" data-node="${esc(n.id)}"><span class="sev-dot" style="background:${n.scanned ? (VERDICT[n.verdict] || '#8A8D92') : STATUS[n.status].color}"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(n.label)}</span><span class="c">${n.inbound}</span></button>`).join('')}</div>
        `;
    } else {
      const inbound = edges.filter((e) => e.t === selected);
      const outbound = edges.filter((e) => e.s === selected);
      const url = safeUrl(selected.url);
      side.innerHTML = `<button class="btn sm ghost" id="side-back">${icon('x')}Close</button>
        ${selected.thumb ? `<img src="${esc(safeUrl(selected.thumb))}" alt="" style="width:100%;border-radius:12px;margin:12px 0;border:1px solid var(--line)">` : ''}
        <p class="eyebrow" style="margin-top:12px">${esc((STATUS[selected.status] || STATUS.ok).label)}${selected.scanned ? ' · scanned page' : ''}</p>
        <h2 style="margin:6px 0;word-break:break-all;font-size:17px">${esc(selected.label)}</h2>
        ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener" style="word-break:break-all;font-size:12.5px">${esc(selected.url)}</a>` : ''}
        <div class="counters" style="margin:14px 0"><div class="counter"><div class="n">${inbound.length}</div><div class="l">pages link here</div></div><div class="counter"><div class="n">${outbound.length}</div><div class="l">links out</div></div></div>
        ${inbound.length ? `<p class="eyebrow">Linked from</p>${inbound.slice(0, 12).map((e) => `<button class="filter-option" data-node="${esc(e.s.id)}"><span class="sev-dot" style="background:${(STATUS[e.category] || STATUS.ok).color}"></span>${esc(e.s.label)}</button>`).join('')}` : ''}
        ${selected.scanned ? `<a class="btn sm" style="margin-top:12px" href="#/findings/${esc(params.slug)}/${esc(params.runId)}">${icon('list')}Findings</a>` : ''}`;
      side.querySelector('#side-back').addEventListener('click', () => { selected = null; paintSide('[data-node]'); if (reducedMotion()) draw(); });
    }
    side.querySelectorAll('[data-node]').forEach((b) => b.addEventListener('click', () => { selected = byId.get(b.dataset.node); paintSide('#side-back'); if (reducedMotion()) draw(); }));
    // The panel is replaced on every selection, so the button that had focus
    // no longer exists. Move focus to the new panel's first control instead of
    // dropping it to <body> (which would restart Tab at the top of the page).
    if (focusSel) side.querySelector(focusSel)?.focus();
  };
  paintSide();

  root.querySelector('#t-external').addEventListener('click', (e) => { show.external = !show.external; e.currentTarget.setAttribute('aria-pressed', String(show.external)); alpha = 0.5; fitView(); if (reducedMotion()) draw(); });
  root.querySelector('#t-problems').addEventListener('click', (e) => { show.problems = !show.problems; e.currentTarget.setAttribute('aria-pressed', String(show.problems)); alpha = 0.5; fitView(); if (reducedMotion()) draw(); });
  root.querySelector('#t-fit').addEventListener('click', () => { fitView(); if (reducedMotion()) draw(); });
  const onResize = () => { resize(); if (reducedMotion()) draw(); };
  window.addEventListener('resize', onResize);
  return () => { running = false; window.removeEventListener('resize', onResize); };
}
