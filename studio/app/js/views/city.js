// Site city: every page of a run as a building. Districts are URL sections,
// height is the weight of the page's issues (critical 3, major 2, minor 1),
// colour is its worst severity. Drag to orbit, scroll to zoom, click a
// building for its page replay. Pure CSS 3D: no libraries.

import { api, esc, icon, pathOnly } from '../lib.js';

const WEIGHT = { critical: 3, major: 2, minor: 1 };
const COLORS = { clean: ['#34f0a3', '#1a8f63'], minor: ['#5aa9ff', '#2f63a8'], major: ['#ffc547', '#b5822a'], critical: ['#ff5572', '#a8283f'] };

export async function render(root, params, { setCrumbs }) {
  root.innerHTML = '<div class="panel skeleton" style="height:520px"></div>';
  const [data, run] = await Promise.all([api(`/api/runs/${params.slug}/${params.runId}/issues`), api(`/api/runs/${params.slug}/${params.runId}`)]);
  setCrumbs(['Sites', run.siteName, 'Site city']);
  const norm = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname.replace(/\/$/, '') || ''}`; } catch (_) { return u; } };
  const pages = new Map();
  for (const p of (run.plan && run.plan.pages) || []) pages.set(norm(p.url), { url: p.url, weight: 0, worst: null, counts: { critical: 0, major: 0, minor: 0 } });
  for (const f of data.findings) {
    if (!f.page) continue;
    const key = norm(f.page);
    if (!pages.has(key)) pages.set(key, { url: f.page, weight: 0, worst: null, counts: { critical: 0, major: 0, minor: 0 } });
    const p = pages.get(key);
    p.weight += WEIGHT[f.severity] || 1;
    p.counts[f.severity] = (p.counts[f.severity] || 0) + 1;
    if (!p.worst || WEIGHT[f.severity] > WEIGHT[p.worst]) p.worst = f.severity;
  }
  // Districts by first path segment.
  const districts = new Map();
  for (const p of pages.values()) {
    const seg = (pathOnly(p.url).split('/').filter(Boolean)[0]) || 'home';
    if (!districts.has(seg)) districts.set(seg, []);
    districts.get(seg).push(p);
  }
  const maxW = Math.max(1, ...[...pages.values()].map((p) => p.weight));
  const CELL = 46;
  const BLOCK_GAP = 34;
  let ox = 0;
  let oy = 0;
  let rowH = 0;
  const ROW_LIMIT = 560;
  const buildings = [];
  const labels = [];
  for (const [name, list] of [...districts.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const cols = Math.ceil(Math.sqrt(list.length));
    const w = cols * CELL;
    const h = Math.ceil(list.length / cols) * CELL;
    if (ox + w > ROW_LIMIT && ox > 0) { ox = 0; oy += rowH + BLOCK_GAP; rowH = 0; }
    labels.push({ name, x: ox, y: oy + h + 6, count: list.length });
    list.sort((a, b) => b.weight - a.weight).forEach((p, i) => {
      buildings.push({ p, x: ox + (i % cols) * CELL, y: oy + Math.floor(i / cols) * CELL, h: 10 + Math.round((p.weight / maxW) * 150) });
    });
    ox += w + BLOCK_GAP;
    rowH = Math.max(rowH, h);
  }
  const sizeX = Math.max(...buildings.map((b) => b.x)) + CELL;
  const sizeY = Math.max(...buildings.map((b) => b.y)) + CELL + 30;
  const total = { critical: 0, major: 0, minor: 0 };
  for (const p of pages.values()) for (const k of Object.keys(total)) total[k] += p.counts[k];

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:12px">
      <div><p class="eyebrow">Site city</p><h1 class="title" style="font-size:34px">${esc(run.siteName)}</h1>
        <p class="lede">${pages.size} pages in ${districts.size} district${districts.size === 1 ? '' : 's'} · taller = more serious issues · drag to orbit, scroll to zoom, click a building</p></div>
      <div class="row wrap"><div class="legend-row">${Object.entries({ clean: 'Clean', minor: 'Minor', major: 'Major', critical: 'Critical' }).map(([k, l]) => `<span><i style="background:${COLORS[k][0]}"></i>${l}</span>`).join('')}</div>
        <a class="btn ghost" href="#/site/${esc(params.slug)}">${icon('pulse')}Timeline</a></div>
    </div>
    <section class="panel city-panel">
      <div class="city-view" id="view3d" tabindex="0" aria-label="Three-dimensional city of pages; use arrow keys to orbit">
        <div class="city-scene" id="scene" style="width:${sizeX}px;height:${sizeY}px">
          <div class="city-ground"></div>
          ${labels.map((l) => `<div class="district-label" style="transform:translate3d(${l.x}px,${l.y}px,1px)">/${esc(l.name)} <span>${l.count}</span></div>`).join('')}
          ${buildings.map((b, i) => {
            const [top, side] = COLORS[b.p.worst || 'clean'];
            return `<a class="bldg" data-i="${i}" href="#/page/${esc(params.slug)}/${esc(params.runId)}?url=${encodeURIComponent(b.p.url)}" style="--h:${b.h}px;--top:${top};--side:${side};transform:translate3d(${b.x}px,${b.y}px,0)" aria-label="${esc(pathOnly(b.p.url) || '/')}: ${b.p.counts.critical} critical, ${b.p.counts.major} major, ${b.p.counts.minor} minor">
              <i class="f top"></i><i class="f s1"></i><i class="f s2"></i><i class="f s3"></i><i class="f s4"></i></a>`;
          }).join('')}
        </div>
      </div>
      <div class="city-tip" id="ctip" hidden></div>
      <div class="city-stats"><span><b style="color:${COLORS.critical[0]}">${total.critical}</b> critical</span><span><b style="color:${COLORS.major[0]}">${total.major}</b> major</span><span><b style="color:${COLORS.minor[0]}">${total.minor}</b> minor</span></div>
    </section>`;

  const view = root.querySelector('#view3d');
  const scene = root.querySelector('#scene');
  const tip = root.querySelector('#ctip');
  let rotZ = -38;
  let rotX = 58;
  let zoom = Math.min(1.2, 720 / Math.max(sizeX, sizeY));
  let auto = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = () => { scene.style.transform = `translate(-50%, -50%) scale(${zoom}) rotateX(${rotX}deg) rotateZ(${rotZ}deg)`; };
  apply();
  let raf = 0;
  const spin = () => { if (auto) { rotZ += 0.06; apply(); } raf = requestAnimationFrame(spin); };
  raf = requestAnimationFrame(spin);
  let drag = null;
  view.addEventListener('pointerdown', (e) => { if (e.target.closest('.bldg')) return; drag = { x: e.clientX, y: e.clientY, z: rotZ, r: rotX }; auto = false; view.setPointerCapture(e.pointerId); });
  view.addEventListener('pointermove', (e) => {
    if (drag) { rotZ = drag.z + (e.clientX - drag.x) * 0.3; rotX = Math.max(20, Math.min(80, drag.r - (e.clientY - drag.y) * 0.25)); apply(); }
    const b = e.target.closest('.bldg');
    if (b) {
      const p = buildings[Number(b.dataset.i)].p;
      tip.hidden = false;
      tip.innerHTML = `<strong>${esc(pathOnly(p.url) || '/')}</strong><br>${p.counts.critical} critical · ${p.counts.major} major · ${p.counts.minor} minor`;
      const box = root.querySelector('.city-panel').getBoundingClientRect();
      tip.style.left = `${e.clientX - box.left + 14}px`;
      tip.style.top = `${e.clientY - box.top + 14}px`;
    } else tip.hidden = true;
  });
  view.addEventListener('pointerup', () => { drag = null; });
  view.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.max(0.3, Math.min(3, zoom * (e.deltaY < 0 ? 1.1 : 0.9))); apply(); }, { passive: false });
  view.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -4], ArrowDown: [0, 4] }[e.key];
    if (!k) return;
    e.preventDefault(); auto = false; rotZ += k[0]; rotX = Math.max(20, Math.min(80, rotX + k[1])); apply();
  });
  return () => cancelAnimationFrame(raf);
}
