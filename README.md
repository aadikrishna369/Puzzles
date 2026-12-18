# Puzzles

Hub of small web tools. Light and dark mode, scribble background, every tool in its own folder.

## Folder map

```
PuzzleWebsite/
├── index.html · about.html · contact.html · 404.html     pages
├── site.config.js        domain, share image, titles + descriptions of the fixed pages   (SEO settings)
├── prompt.txt            fill in, paste into Claude, get a ready-made new tool
├── build.js              run after changes: node build.js
├── seo.js · scan-tools.js · prerender.js · server.js       helper scripts (no packages needed)
├── sitemap.xml · robots.txt                               written by build.js
├── assets/
│   ├── css/theme.css     *** ALL COLOURS - the one file to edit to restyle the whole site ***
│   ├── css/base.css      reset, scribble background, theme button (shared)
│   ├── css/site.css      layout of the site pages
│   ├── css/tool-base.css ready-made classes (pz-...) for new tools
│   ├── js/theme.js       light/dark switching        js/site.js header+footer   js/hub.js tool cards
│   ├── img/              scribble-pattern.png (seamless tile), og-image.png, icons
│   └── favicon.svg
└── tools/
    ├── index.html        all-tools page (search + filter)
    ├── manifest.js       auto-generated list of tools (do not edit)
    ├── _template/        copy this to start a new tool
    └── image-resizer/ … each tool: index.html, style.css, script.js, info.txt
```

## Change the look (colours)

Open `assets/css/theme.css`. Top block = light mode, second block = dark mode:

| Variable | Used for | Light | Dark |
|---|---|---|---|
| `--pal-bg` | page background | `#CBD4C2` | `#011638` |
| `--pal-surface` | cards, panels | `#FFFCFF` | `#364156` |
| `--pal-text` | text and lines | `#50514F` | `#CDCDCD` |
| `--pal-accent` | buttons, highlights | `#50514F` | `#CDCDCD` |
| `--pal-on-accent` | text on buttons | `#FFFCFF` | `#011638` |
| `--pal-pop` | the vivid "pop" tint: highlights, hovers, focus rings, markers | `#E4572E` | `#FFB454` |
| `--pal-on-pop` | text on the pop colour | `#FFFCFF` | `#011638` |

Change a hex, save, refresh. Every page and tool follows. Everything else (borders, hover colours,
softer text) is derived automatically. Also in that file: pattern strength `--pattern-opacity`,
pattern size `--pattern-size`, font `--font`, corner radius `--radius`, status colours.
After changing `--pal-bg`, run `node build.js` once so the browser address-bar colour (`theme-color`) updates.

Light/dark: follows the visitor's system setting on first visit, the sun/moon button overrides it and is remembered.

## Run it

```
node server.js      # http://localhost:3000 - new tool folders appear within ~8 seconds
node build.js       # bakes manifest.js, SEO tags, pre-rendered cards/header/footer, sitemap.xml, robots.txt (run before uploading)
```
Static hosting (Netlify, GitHub Pages, any host): run `node build.js`, upload the folder.

## Add a new tool

**Fast way:** open `prompt.txt`, fill in Section A, paste the whole file into Claude, save the four files it returns into `tools/<folder-name>/`, then run `node build.js`.

**Manual way:**
1. Copy `tools/_template` to `tools/your-tool-name`.
2. Build it in `index.html`, `style.css`, `script.js` (use the theme variables, never hex colours).
3. Edit `info.txt`: `name`, short `description` (card), `seo` (110-160 chars), `category`, `tags`, `status`, `featured`, `order`.
4. `node build.js` - adds the tool to the hub, writes its SEO tags and adds it to the sitemap.

Folders starting with `_` or `.` are ignored. `status: soon` shows a non-clickable card.

## SEO

`build.js` writes into the `<head>` of every page: title, description, keywords, robots, canonical,
Open Graph, Twitter card, theme-color, icons, JSON-LD (WebSite, WebApplication, Breadcrumbs, ItemList).
Never edit the block between `<!--head:start-->` and `<!--head:end-->` by hand; edit `site.config.js` or the tool's `info.txt`.
Keep the domain in `site.config.js` correct. Submit `https://yourdomain/sitemap.xml` in Google Search Console.

`contact.html` embeds a Google Form (responses land in Google Sheets). To swap forms, replace both form URLs in that file. See CHANGES.md for the 2026-12-18 update notes.
