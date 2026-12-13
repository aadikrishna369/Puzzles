// Light / dark mode. Loaded in <head> so the right theme is set BEFORE the page paints (no flash).
// Order: saved choice -> visitor's system preference -> light.
(function () {
  var KEY = 'pz-theme', root = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)');
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function apply(t) {
    root.setAttribute('data-theme', t);
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      b.setAttribute('aria-pressed', t === 'dark');
    });
  }
  apply(saved() || (mq.matches ? 'dark' : 'light'));
  var ICON = '<svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' +
             '<svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
  window.PZTheme = {
    get: function () { return root.getAttribute('data-theme'); },
    set: function (t) { try { localStorage.setItem(KEY, t); } catch (e) {} apply(t); },
    toggle: function () { this.set(this.get() === 'dark' ? 'light' : 'dark'); },
    icon: ICON
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (b) PZTheme.toggle();
  });
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) { if (!b.firstChild) b.innerHTML = ICON; });
    apply(PZTheme.get());
  });
  mq.addEventListener && mq.addEventListener('change', function (e) { if (!saved()) apply(e.matches ? 'dark' : 'light'); });
})();
