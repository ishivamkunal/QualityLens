// Applies the saved theme before the first paint. "system" (the default)
// follows the operating system's light or dark setting.
(function () {
  try {
    var t = localStorage.getItem('ql.theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage unavailable: follow the system */ }
  // Motion: the in-app setting wins over the system's reduce-motion switch.
  var m = 'system';
  try { m = localStorage.getItem('ql.motion') || 'system'; } catch (e) { /* follow the system */ }
  var osReduce = false;
  try { osReduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* old engine */ }
  document.documentElement.setAttribute('data-motion', m === 'reduced' || (m !== 'full' && osReduce) ? 'reduced' : 'full');
}());
