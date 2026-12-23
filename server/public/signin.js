// Sign in, and on the first visit choose a password of your own.
const signin = document.querySelector('#signin');
const choose = document.querySelector('#choose');
let oneTime = '';

async function send(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'The server did not answer. Try again.');
  return data;
}
function handle(form, run) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = form.querySelector('.form-error');
    const button = form.querySelector('button');
    const label = button.textContent;
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'One moment…';
    try { await run(form.elements); } catch (err) {
      error.textContent = err instanceof TypeError ? 'The server cannot be reached. Check your connection.' : err.message;
      button.disabled = false;
      button.textContent = label;
    }
  });
}
function showChoose(email) {
  signin.hidden = true;
  choose.hidden = false;
  document.title = 'Choose your password · QualityLens';
  choose.elements.email.value = email;
  document.querySelector('#current-field').hidden = !!oneTime;
  (oneTime ? choose.elements.next : choose.elements.current).focus();
}
handle(signin, async (f) => {
  if (!f.email.value.trim() || !f.password.value) throw new Error('Enter your email and password.');
  const me = await send('/api/server/session', { email: f.email.value, password: f.password.value });
  if (me.mustChange) { oneTime = f.password.value; showChoose(me.email); return; }
  location.replace('/');
});
handle(choose, async (f) => {
  if (f.next.value !== f.again.value) throw new Error('The two new passwords are not the same.');
  await send('/api/server/password', { current: oneTime || f.current.value, next: f.next.value });
  location.replace('/');
});
// Signed in but came back before choosing: continue there.
const now = await fetch('/api/server/session').catch(() => null);
if (now && now.ok) { const me = await now.json(); if (me.mustChange) showChoose(me.email); }
