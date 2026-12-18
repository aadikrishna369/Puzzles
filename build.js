// Run after adding / changing a tool or any site setting:   node build.js
//  1. tools/manifest.js   - the list of tools the hub reads (static hosting)
//  2. every page's <head> - SEO, social tags, stylesheets, theme script (from site.config.js + info.txt)
//  3. pre-rendered cards/header/footer/related links (prerender.js)
//  4. sitemap.xml + robots.txt
const { writeManifest } = require('./scan-tools');
const { applySeo } = require('./seo');
const { prerender } = require('./prerender');
const tools = writeManifest(__dirname);
console.log(`Found ${tools.length} tool(s):`);
tools.forEach(t => console.log(`  - ${t.slug}  [${t.status}]  ${t.name}`));
prerender(__dirname, tools);
const pages = applySeo(__dirname);
console.log(`SEO head written to ${pages.length} page(s); sitemap.xml and robots.txt updated.`);
