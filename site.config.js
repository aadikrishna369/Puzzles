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
  toolTitleMiddle: ' – Free Online, No Upload', // fallback when a tool has no seo_title in info.txt

  // Titles & descriptions of the fixed pages. (Tool pages use their own info.txt.)
  pages: {
    'index.html': {
      url: '/', title: 'Puzzles – Free Image & PDF Tools, No Uploads, No Sign-Up',
      description: 'Free image and PDF tools that run entirely in your browser: resize, compress, crop, merge, scan and convert. No uploads, no sign-up, nothing leaves your device.',
      keywords: ['free online tools', 'image resizer', 'image compressor', 'color picker', 'image to pdf', 'browser tools'],
      priority: '1.0', schema: 'home'
    },
    'tools/index.html': {
      url: '/tools/', title: 'All Tools – Free Image & PDF Tools | Puzzles',
      description: 'Browse every free Puzzles tool: image resizer, compressor and cropper, PDF merger and scanner, and more. Files never leave your browser.',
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
    'privacy.html': {
      url: '/privacy.html', title: 'Privacy – Your Files Stay on Your Device | Puzzles',
      description: 'How Puzzles handles your data: tools run in your browser, files are not uploaded, and what little data the site itself collects.',
      keywords: ['privacy', 'no upload tools', 'private online tools'],
      priority: '0.4', schema: 'privacy'
    },
    '404.html': {
      url: '/404.html', title: 'Page not found | Puzzles',
      description: 'This page could not be found. Head back to the Puzzles homepage or browse all of our free online tools.',
      keywords: [], noindex: true, absolute: true, schema: 'none'
    }
  }
};
