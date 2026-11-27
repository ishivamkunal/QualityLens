// Applies the saved theme before the first paint. "system" (the default)
// follows the operating system's light or dark setting.
(function () {
  try {
    var t = localStorage.getItem('ql.theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage unavailable: follow the system */ }
}());
