// Pre-renders tool cards, category chips, the tool count, header/footer and
// "related tools" links into the HTML at build time, so crawlers and no-JS
// visitors see real content. Browser JS (hub.js / site.js) then only
// enhances: search/filter, theme toggle, mobile menu, reveal animations.
// Every injected block sits between <!--name:start--> / <!--name:end-->
// markers and is fully replaced on each build, so running build.js any
// number of times is safe (no duplicates).
const fs = require('fs');
const path = require('path');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LABEL = { live: 'Live', beta: 'Beta', soon: 'Coming soon' };
const PIECE = 'M6 6h7.5a3.5 3.5 0 1 1 7 0H28v7.5a3.5 3.5 0 1 0 0 7V28H6z';

function replaceRegion(html, name, inner) {
  const re = new RegExp(`<!--${name}:start-->[\\s\\S]*?<!--${name}:end-->`);
  if (!re.test(html)) return html;
  return html.replace(re, `<!--${name}:start-->${inner}<!--${name}:end-->`);
}

function card(t, i, root) {
  const badge = t.status === 'live' ? '' : `<span class="badge ${t.status}">${LABEL[t.status]}</span>`;
  const search = [t.name, t.description, t.category, ...(t.tags || [])].join(' ').toLowerCase();
  const inner = `<div class="top"><span class="cat">${esc(t.category)}</span>${badge}</div>`
    + `<h3>${esc(t.name)}</h3>${t.description ? `<p class="desc">${esc(t.description)}</p>` : ''}`
    + `<span class="go">${t.status === 'soon' ? 'Coming soon' : 'Open tool <i>→</i>'}</span>`;
  const attrs = `style="--d:${Math.min(i, 8) * 70}ms" data-category="${esc(t.category)}" data-search="${esc(search)}"`;
  return t.status === 'soon'
    ? `<div class="card tool soon reveal" ${attrs}>${inner}</div>`
    : `<a class="card tool reveal" ${attrs} href="${root}tools/${encodeURIComponent(t.slug)}/">${inner}</a>`;
}

function header(root, cur) {
  const nav = [['home', 'Home', 'index.html'], ['tools', 'Tools', 'tools/index.html'],
               ['about', 'About', 'about.html'], ['contact', 'Contact', 'contact.html']];
  const logo = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="${PIECE}"/></svg>`;
  return `<header class="nav"><div class="wrap nav-in">`
    + `<a class="logo" href="${root}index.html">${logo}Puzzles</a>`
    + `<nav class="menu">${nav.map(n => `<a href="${root}${n[2]}"${n[0] === cur ? ' class="on"' : ''}>${n[1]}</a>`).join('')}</nav>`
    + `<a class="btn sm" href="${root}tools/index.html">Explore tools</a>`
    + `<button class="theme-toggle" data-theme-toggle type="button" aria-label="Toggle light and dark mode"></button>`
    + `<button class="burger" aria-label="Menu">☰</button></div></header>`;
}

function footer(root) {
  const logo = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="${PIECE}"/></svg>`;
  return `<footer class="foot"><div class="wrap"><div class="foot-g">`
    + `<div><a class="logo" href="${root}index.html">${logo}Puzzles</a><p>Small, sharp tools for everyday tasks. Find the missing piece and get on with your day.</p></div>`
    + `<div><h4>Explore</h4><ul><li><a href="${root}index.html">Home</a></li><li><a href="${root}tools/index.html">All tools</a></li><li><a href="${root}about.html">About</a></li></ul></div>`
    + `<div><h4>Support</h4><ul><li><a href="${root}contact.html">Contact</a></li><li><a href="${root}contact.html#faq">FAQ</a></li><li><a href="${root}privacy.html">Privacy</a></li></ul></div>`
    + `</div><div class="copy">© ${new Date().getFullYear()} Puzzles. All rights reserved.</div></div></footer>`;
}

function relatedSection(tool, tools) {
  const others = tools.filter(t => t.slug !== tool.slug && t.status !== 'soon');
  const related = [
    ...others.filter(t => t.category === tool.category),
    ...others.filter(t => t.category !== tool.category && t.featured),
    ...others.filter(t => t.category !== tool.category && !t.featured)
  ].slice(0, 3);
  if (!related.length) return '';
  const links = related.map(t =>
    `<a class="pz-related-card" href="../${encodeURIComponent(t.slug)}/"><strong>${esc(t.name)}</strong><span>${esc(t.description)}</span></a>`
  ).join('');
  return `<section class="pz-related" aria-label="Related tools"><h2>Related tools</h2><div class="pz-related-grid">${links}</div></section>`;
}

function prerender(root, tools) {
  const live = tools.filter(t => t.status !== 'soon');
  const cats = ['All', ...new Set(tools.map(t => t.category))];
  const chips = cats.map((c, i) =>
    `<button type="button" class="${i === 0 ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');

  const pages = [
    { file: 'index.html', root: '', cur: 'home', cards: tools.slice(0, 6) },
    { file: 'tools/index.html', root: '../', cur: 'tools', cards: tools },
    { file: 'about.html', root: '', cur: 'about' },
    { file: 'contact.html', root: '', cur: 'contact' },
    { file: 'privacy.html', root: '', cur: '' },
    { file: '404.html', root: '/', cur: '' }
  ];

  for (const p of pages) {
    const f = path.join(root, p.file);
    if (!fs.existsSync(f)) continue;
    let html = fs.readFileSync(f, 'utf8');
    html = replaceRegion(html, 'header', header(p.root, p.cur));
    html = replaceRegion(html, 'footer', footer(p.root));
    if (p.cards) html = replaceRegion(html, 'cards', p.cards.map((t, i) => card(t, i, p.root)).join('\n'));
    html = replaceRegion(html, 'cats', chips);
    html = replaceRegion(html, 'tool-count', String(live.length));
    fs.writeFileSync(f, html);
  }

  // Related-tools links on every tool page (internal linking + discovery).
  for (const t of live) {
    const f = path.join(root, 'tools', t.slug, 'index.html');
    if (!fs.existsSync(f)) continue;
    let html = fs.readFileSync(f, 'utf8');
    const section = `<!--related:start-->${relatedSection(t, tools)}<!--related:end-->`;
    if (/<!--related:start-->[\s\S]*?<!--related:end-->/.test(html)) {
      html = html.replace(/<!--related:start-->[\s\S]*?<!--related:end-->/, section);
    } else if (html.includes('</main>')) {
      html = html.replace('</main>', section + '\n</main>');
    } else {
      continue;
    }
    fs.writeFileSync(f, html);
  }
}

module.exports = { prerender };
