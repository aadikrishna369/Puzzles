# What changed in this update (2026-12-18)

## Pre-rendering (the big SEO fix)
- New `prerender.js`, run by `build.js`: tool cards (homepage + All Tools),
  category chips, the "11 tools" count, header, footer and per-tool
  "Related tools" links are now written into the HTML at build time.
  Crawlers and no-JS visitors see real content instead of "No tools yet".
- `assets/js/hub.js` now only enhances: search/filter show-hide the
  pre-rendered cards. The local dev server (`node server.js`) still polls
  `/api/tools` and re-renders when you add tool folders.
- `assets/js/site.js` keeps the pre-rendered header/footer instead of
  injecting duplicates; theme toggle/menu/reveal work as before.
- `<noscript>` style so reveal-animated content is visible without JS.
- Safe to run `node build.js` repeatedly (marked regions are replaced,
  never duplicated) - verified.

## SEO / content
- Search-intent titles for every tool via new `seo_title:` in each
  `info.txt` (e.g. "Scan Documents to PDF Online Free – No Upload").
- Homepage title/description and hero copy now lead with the real pitch:
  free image & PDF tools, in-browser, no uploads, no sign-up.
- Homepage JSON-LD now includes an ItemList of all tools; All Tools
  og:type fixed to "website".
- Image Cropper category fixed `Image` -> `Images` (no more duplicate
  filter chips), with proper description/seo/tags.
- Every tool page gets 3 pre-rendered "Related tools" cards
  (same category first) for internal linking.
- New `privacy.html` (linked in footer, in sitemap) explaining the
  in-browser processing, CDN libraries, camera use, hosting logs and
  the Google Form contact page.
- Contact page: your Google Form embed kept, switched to
  `?embedded=true` for a clean embed, with the new-tab fallback.
- `.nojekyll` added so GitHub Pages serves the site exactly as built.

## Still on you (accounts, not code)
1. Google Search Console: add Domain property `puzzles.buzz`, verify via
   DNS TXT, submit `https://puzzles.buzz/sitemap.xml`, request indexing
   for each tool page. Check Performance weekly (impressions vs CTR,
   positions 8-20 = easiest wins) and Indexing for not-indexed pages.
2. Bing Webmaster Tools: import from Search Console, submit sitemap,
   enable IndexNow.
3. GitHub repo Settings > Pages: Enforce HTTPS on; verify the domain in
   your GitHub account settings; keep both apex + www DNS records.
4. Analytics when ready (Plausible/Umami/Cloudflare Web Analytics fit
   the privacy pitch; update privacy.html if you add one).
5. Next content step: fatten each tool page (how-to steps, features,
   FAQs) - that is what ranks for "merge pdf online" style searches.

## Deploy
Replace your repo contents with this zip, run `node build.js` once
(already run - output is included), commit and push. GitHub Pages
publishes as before.
