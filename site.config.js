// ============================================================================
//  SITE SETTINGS - used by build.js to write the SEO tags of every page,
//  the sitemap.xml and robots.txt. Edit here, then run:  node build.js
//  (Colours/looks are NOT here - they live in assets/css/theme.css.)
// ============================================================================
module.exports = {
  url: 'https://puzzles.buzz',            // no trailing slash
  name: 'Puzzles',
  author: 'Puzzles',
  locale: 'en_US',
  twitter: '',                            // e.g. '@yourhandle' (optional)
  ogImage: 'assets/img/og-image.png',     // 1200x630 share image
  ogImageAlt: 'Puzzles - free online tools for everyday tasks',
  logo: 'assets/img/icon-512.png',
  toolSuffix: ' | Puzzles',               // added to every tool page title
  toolTitleMiddle: ' – Free Online Tool', // "Image Resizer – Free Online Tool | Puzzles"

  // Titles & descriptions of the fixed pages. (Tool pages use their own info.txt.)
  pages: {
    'index.html': {
      url: '/', title: 'Puzzles – Free Online Tools for Everyday Tasks',
      description: 'Puzzles is a growing hub of free, private web tools. Resize and compress images, pick colors, turn photos into a PDF and more, all in your browser.',
      keywords: ['free online tools', 'image resizer', 'image compressor', 'color picker', 'image to pdf', 'browser tools'],
      priority: '1.0', schema: 'home'
    },
    'tools/index.html': {
      url: '/tools/', title: 'All Tools – Free Image & PDF Tools | Puzzles',
      description: 'Browse every Puzzles tool: resize and compress images, extract colors from a picture, or combine photos into a PDF. Free and private, no sign-up needed.',
      keywords: ['online tools', 'image tools', 'pdf tools', 'free web tools'],
      priority: '0.9', schema: 'tools'
    },
    'about.html': {
      url: '/about.html', title: 'About Puzzles – Small Tools, Big Relief',
      description: 'Puzzles builds small, focused web tools that do one job well. Learn why we favour simple, fast tools that keep your files on your own device.',
      keywords: ['about puzzles', 'privacy friendly tools', 'simple web tools'],
      priority: '0.5', schema: 'about'
    },
    'contact.html': {
      url: '/contact.html', title: 'Contact Puzzles – Questions, Feedback & Tool Ideas',
      description: 'Get in touch with Puzzles. Ask a question, report a problem or suggest the next tool for the toolbox. We read every message.',
      keywords: ['contact puzzles', 'suggest a tool', 'feedback'],
      priority: '0.5', schema: 'contact'
    },
    '404.html': {
      url: '/404.html', title: 'Page not found | Puzzles',
      description: 'This page could not be found. Head back to the Puzzles homepage or browse all of our free online tools.',
      keywords: [], noindex: true, absolute: true, schema: 'none'
    }
  }
};
