// Run after adding / changing a tool or any site setting:   node build.js
//  1. tools/manifest.js   - the list of tools the hub reads (static hosting)
//  2. every page's <head> - SEO, social tags, stylesheets, theme script (from site.config.js + info.txt)
//  3. sitemap.xml + robots.txt
const { writeManifest } = require('./scan-tools');
const { applySeo } = require('./seo');
const tools = writeManifest(__dirname);
console.log(`Found ${tools.length} tool(s):`);
tools.forEach(t => console.log(`  - ${t.slug}  [${t.status}]  ${t.name}`));
const pages = applySeo(__dirname);
console.log(`SEO head written to ${pages.length} page(s); sitemap.xml and robots.txt updated.`);
