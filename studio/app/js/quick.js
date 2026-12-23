// Check a website from one line: an address, "this page" or "whole website",
// Enter. It hands over to New scan (#/launch?url=…&go=1), which fills itself
// in and launches; if something needs an answer, the person is already on the
// form that asks for it.

import { esc, icon, live, toast } from './lib.js';
import { withScheme } from './pure.js';

export function quickStart({ hero = false } = {}) {
  return `<form class="quick${hero ? ' hero' : ''}" id="quick" novalidate>
    <label class="sr-only" for="quick-url">Website address</label>
    <div class="quick-line">
      <input class="input" id="quick-url" type="text" inputmode="url" placeholder="yourwebsite.com" autocomplete="url" autocapitalize="none" spellcheck="false" aria-describedby="quick-note">
      <div class="segmented" role="group" aria-label="How much to check">
        <button type="button" data-scope="page" aria-pressed="true">This page</button>
        <button type="button" data-scope="site" aria-pressed="false">Whole website</button>
      </div>
      <button class="btn${hero ? ' primary' : ''}" type="submit">${icon('rocket')}Scan</button>
    </div>
    <p class="quick-note" id="quick-note" role="status">${esc(NOTE.page)}</p>
  </form>`;
}

const NOTE = {
  page: 'Checks this one page on desktop and phone: links, images, errors, health and accessibility.',
  site: 'Finds up to 25 pages by following the site’s links, then checks each one on desktop and phone.',
};

export function bindQuickStart(root) {
  const form = root.querySelector('#quick');
  if (!form) return;
  const note = form.querySelector('#quick-note');
  let scope = 'page';
  const say = (text, bad = false) => { note.textContent = text; note.classList.toggle('is-bad', bad); };
  form.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => {
    scope = b.dataset.scope;
    form.querySelectorAll('[data-scope]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    say(NOTE[scope]);
  }));
  form.querySelector('#quick-url').addEventListener('input', () => { if (note.classList.contains('is-bad')) say(NOTE[scope]); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = form.querySelector('#quick-url');
    const url = withScheme(input.value);
    let ok = false;
    try { ok = /^https?:$/.test(new URL(url).protocol); } catch (_) { /* not an address */ }
    if (!ok) { say(input.value.trim() ? `“${input.value.trim()}” isn't a web address. Write it like example.com.` : 'Type the address of a website, like example.com.', true); input.focus(); return; }
    if (live.state === 'running') { toast('A scan is already running. Start the next one when it finishes.', 'bad'); location.hash = '#/live'; return; }
    location.hash = `#/launch?url=${encodeURIComponent(url)}&scope=${scope}&go=1`;
  });
}
