// Contact sheet: every changed region of a run as zoomed before/after tiles,
// so fifty visual changes can be scanned in seconds. Sitewide changes (the
// same change on many pages) are grouped and can be approved in one go.

import { api, esc, icon, pathOnly, when, toast, shortSelector } from '../lib.js';

const TILE_W = 300;
const TILE_H = 170;

export async function render(root, params, { setCrumbs }) {
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [data, detail] = await Promise.all([api(`/api/runs/${params.slug}/${params.runId}/issues`), api(`/api/runs/${params.slug}/${params.runId}`)]);
  setCrumbs(['Runs', detail.siteName, 'Visual changes']);
  const fpOf = new Map();
  for (const i of data.issues) for (const id of i.occurrences) fpOf.set(id, i.fingerprint);
  const visual = data.findings.filter((f) => f.engine === 'visual' && f.referenceImage && f.screenshot);
  const tiles = [];
  for (const f of visual) {
    const regions = (f.regions || []).length ? f.regions : [{ x: 0, y: 0, width: 1280, height: 800, changedPixels: 0 }];
    regions.slice(0, 24).forEach((r, i) => tiles.push({ f, r, i, cause: (f.causes || []).find((c) => c.region === i) }));
  }
  const groups = new Map();
  for (const f of visual) if (f.changeGroup) { if (!groups.has(f.changeGroup)) groups.set(f.changeGroup, []); groups.get(f.changeGroup).push(f); }
  const sitewide = [...groups.values()].filter((g) => g.length > 1);
  let sort = 'page';
  let show = 'both';
  let hideShifted = true;
  const shiftedCount = tiles.filter((t) => t.cause && ['shifted', 'masked', 'flaky'].includes(t.cause.kind)).length;

  root.innerHTML = `
    <div class="view-head">
      <div><h2>${tiles.length || !detail.checks || detail.checks.visual ? `${tiles.length} changed region${tiles.length === 1 ? '' : 's'}` : 'Visual changes'}</h2>
        <span class="muted">${!tiles.length && detail.checks && !detail.checks.visual ? 'Not part of this run' : `${visual.length} screenshot${visual.length === 1 ? ' differs' : 's differ'} from the baseline`}${sitewide.length ? ` · ${sitewide.length} change${sitewide.length === 1 ? '' : 's'} repeat across pages` : ''}</span></div>
      <div class="row wrap">
        <div class="seg" role="group" aria-label="Show">${[['both', 'Before + after'], ['after', 'After only'], ['diff', 'Difference']].map(([k, l]) => `<button class="mode ${show === k ? 'on' : ''}" data-show="${k}">${l}</button>`).join('')}</div>
        ${shiftedCount ? `<label class="row" style="gap:8px;font-size:13px"><span class="switch"><input type="checkbox" id="hide-shifted" checked><i></i></span>Hide ${shiftedCount} moved, masked or unstable</label>` : ''}
        <select class="input" id="sort" style="width:170px" aria-label="Sort"><option value="page">By page</option><option value="size">Biggest first</option></select>
      </div>
    </div>
    ${sitewide.length ? `<section class="panel pad" style="margin-bottom:18px"><div class="panel-head"><h2>${icon('layers')}Changes that repeat across pages</h2></div>
      <div class="stack" style="gap:10px">${sitewide.map((g, gi) => `<div class="group-row"><div><strong>${groupTitle(g[0])}</strong><br><span class="muted">${g.length} screenshots · ${esc([...new Set(g.map((f) => pathOnly(f.page)))].slice(0, 6).join(', '))}${g.length > 6 ? '…' : ''}</span></div>
        ${g.some((f) => f.approveFile) ? `<button class="btn sm primary" data-approve-group="${gi}">${icon('check')}Approve on all ${g.length}</button>` : ''}</div>`).join('')}</div></section>` : ''}
    ${tiles.length ? '<div class="sheet" id="sheet"></div>' : `<section class="panel pad empty">${detail.checks && detail.checks.visual ? '<h3>No visual changes</h3><p>Every screenshot in this run matches its baseline.</p>' : '<h3>Screenshots were not compared</h3><p>This run did not include the Visual check, so nothing is known about how the pages look. Choose Full on New scan to include it.</p>'}</section>`}`;

  const imageSize = new Map();
  const loadSize = (url) => imageSize.get(url) || imageSize.set(url, new Promise((resolve) => { const im = new Image(); im.onload = () => resolve([im.naturalWidth, im.naturalHeight]); im.onerror = () => resolve([1280, 800]); im.src = url; })).get(url);

  const crop = (url, r, [nw, nh]) => {
    const pad = 16;
    const x = Math.max(0, r.x - pad);
    const y = Math.max(0, r.y - pad);
    const w = Math.min(nw - x, r.width + pad * 2);
    const h = Math.min(nh - y, r.height + pad * 2);
    const scale = Math.min(TILE_W / w, TILE_H / h, 3);
    return `background-image:url('${url.replace(/'/g, '%27')}');background-size:${nw * scale}px ${nh * scale}px;background-position:${-x * scale}px ${-y * scale}px;width:${Math.round(w * scale)}px;height:${Math.round(h * scale)}px`;
  };

  const paint = async () => {
    const sheet = root.querySelector('#sheet');
    if (!sheet) return;
    const ordered = tiles.filter((t) => !hideShifted || !t.cause || !['shifted', 'masked', 'flaky'].includes(t.cause.kind)).sort(sort === 'size' ? (a, b) => (b.r.changedPixels || 0) - (a.r.changedPixels || 0) : (a, b) => a.f.page.localeCompare(b.f.page) || a.i - b.i);
    sheet.innerHTML = ordered.map((t, k) => `<a class="ctile" data-k="${k}" href="#/findings/${esc(params.slug)}/${esc(params.runId)}?issue=${esc(fpOf.get(t.f.id) || '')}">
        <div class="tile-imgs ${show}"><div class="crop before"></div><div class="crop after"></div><div class="crop diff"></div></div>
        <div class="tile-cap"><span class="mono">${esc(pathOnly(t.f.page))}</span><span class="muted">${esc((t.f.devices || []).join(', '))} · #${t.i + 1}</span>
          ${t.cause ? `<span class="tile-cause" title="${esc(t.cause.selector)}">${t.cause.selector ? `${esc(shortSelector(t.cause.selector))} · ` : ''}${esc(t.cause.summary)}</span>` : `<span class="muted">${Number(t.r.changedPixels || 0).toLocaleString()} px changed</span>`}</div></a>`).join('');
    await Promise.all(ordered.map(async (t, k) => {
      const size = await loadSize(t.f.screenshot);
      const el = sheet.querySelector(`[data-k="${k}"]`);
      if (!el) return;
      el.querySelector('.crop.before').setAttribute('style', crop(t.f.referenceImage, t.r, size));
      el.querySelector('.crop.after').setAttribute('style', crop(t.f.screenshot, t.r, size));
      if (t.f.diffImage) el.querySelector('.crop.diff').setAttribute('style', crop(t.f.diffImage, t.r, size));
    }));
  };

  root.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => {
    show = b.dataset.show;
    root.querySelectorAll('[data-show]').forEach((x) => x.classList.toggle('on', x === b));
    paint();
  }));
  root.querySelector('#sort')?.addEventListener('change', (e) => { sort = e.target.value; paint(); });
  root.querySelector('#hide-shifted')?.addEventListener('change', (e) => { hideShifted = e.target.checked; paint(); });
  root.querySelectorAll('[data-approve-group]').forEach((b) => b.addEventListener('click', async () => {
    const g = sitewide[Number(b.dataset.approveGroup)];
    b.disabled = true;
    try {
      const r = await api(`/api/runs/${params.slug}/${params.runId}/approve`, { method: 'POST', body: { files: g.filter((f) => f.approveFile).map((f) => f.approveFile) } });
      toast(`Baseline updated on ${r.approved} screenshot${r.approved === 1 ? '' : 's'}.`, 'good');
      b.textContent = 'Approved';
    } catch (e) {
      toast(e.message, 'bad');
      b.disabled = false;
    }
  }));
  paint();
  return null;
}

function groupTitle(f) {
  const c = f.groupCause || (f.causes || [])[0];
  return c ? `<span class="sel" title="${esc(c.selector)}">${esc(shortSelector(c.selector))}</span> — ${esc(c.summary)}` : 'The same region changed';
}
