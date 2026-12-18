// Product hub: tool cards are pre-rendered into the HTML by build.js
// (prerender.js), so this script only enhances them: live search/filter.
// On the local dev server (server.js) it still polls /api/tools and
// re-renders when tool folders change, so new tools appear within seconds.
(function () {
  const root = (window.PZ && PZ.root) || '';
  const hub = document.getElementById('hub');
  if (!hub) return;
  const limit = parseInt(hub.dataset.limit || '0', 10);
  const q = document.getElementById('q'), catsEl = document.getElementById('cats'), emptyEl = document.getElementById('empty');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LABEL = { live: 'Live', beta: 'Beta', soon: 'Coming soon' };
  let tools = window.PUZZLES_TOOLS || [], live = false, last = '', cat = 'All';

  function card(t, i) {
    const base = root + 'tools/' + encodeURIComponent(t.slug) + '/';
    const badge = t.status === 'live' ? '' : `<span class="badge ${t.status}">${LABEL[t.status]}</span>`;
    const inner = `<div class="top"><span class="cat">${esc(t.category)}</span>${badge}</div>`
      + `<h3>${esc(t.name)}</h3>${t.description ? `<p class="desc">${esc(t.description)}</p>` : ''}`
      + `<span class="go">${t.status === 'soon' ? 'Coming soon' : 'Open tool <i>→</i>'}</span>`;
    const search = [t.name, t.description, t.category, ...(t.tags || [])].join(' ').toLowerCase();
    const attrs = `style="--d:${Math.min(i, 8) * 70}ms" data-category="${esc(t.category)}" data-search="${esc(search)}"`;
    return t.status === 'soon'
      ? `<div class="card tool soon reveal" ${attrs}>${inner}</div>`
      : `<a class="card tool reveal" ${attrs} href="${base}">${inner}</a>`;
  }

  // Filter the cards already in the DOM (pre-rendered or live-rendered).
  function applyFilter() {
    const term = q ? q.value.trim().toLowerCase() : '';
    let visible = 0;
    hub.querySelectorAll('.card.tool').forEach(el => {
      const ok = (cat === 'All' || el.dataset.category === cat) &&
        (!term || (el.dataset.search || '').includes(term));
      el.style.display = ok ? '' : 'none';
      if (ok) visible++;
    });
    if (emptyEl) emptyEl.classList.toggle('show', visible === 0);
  }

  function renderFromTools() {
    const list = limit ? tools.slice(0, limit) : tools;
    hub.innerHTML = list.map(card).join('');
    if (window.PZ && PZ.reveal) PZ.reveal(hub);
    applyFilter();
  }

  function renderCats() {
    if (!catsEl) return;
    const cs = ['All', ...new Set(tools.map(t => t.category))];
    if (!cs.includes(cat)) cat = 'All';
    catsEl.innerHTML = cs.map(c =>
      `<button type="button" class="${c === cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
  }

  function stats() {
    const n = document.getElementById('stat-tools');
    if (n) n.textContent = tools.filter(t => t.status !== 'soon').length;
  }

  async function load() {
    try {
      const r = await fetch(root + 'api/tools', { cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) { live = true; return await r.json(); }
    } catch (e) { /* no live API: static hosting */ }
    live = false;
    return window.PUZZLES_TOOLS || [];
  }

  async function refresh() {
    const t = await load(), sig = JSON.stringify(t);
    if (sig === last) return;
    last = sig; tools = t; stats();
    if (live || !hub.querySelector('.card.tool')) { renderCats(); renderFromTools(); }
  }

  if (q) q.addEventListener('input', applyFilter);
  if (catsEl) catsEl.addEventListener('click', e => {
    const b = e.target.closest('button[data-c]'); if (!b) return;
    cat = b.dataset.c;
    catsEl.querySelectorAll('button[data-c]').forEach(x => x.classList.toggle('on', x.dataset.c === cat));
    applyFilter();
  });

  // Static hosting: pre-rendered cards are already correct - just wire up
  // filtering. Local dev server: poll the API and re-render on changes.
  const hasPrerendered = hub.querySelector('.card.tool');
  if (hasPrerendered) { stats(); applyFilter(); }
  refresh().then(() => { if (live) setInterval(refresh, 8000); });
})();
