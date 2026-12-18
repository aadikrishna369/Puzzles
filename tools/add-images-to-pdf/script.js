(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var PX2PT = 0.75, MAX_DIM = 2000, MAX_PAGE_PT = 14400, MINW = 0.03, MINH = 0.02;
  var WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var libsOk = typeof window.pdfjsLib !== 'undefined' && typeof window.PDFLib !== 'undefined';
  var main = document.querySelector('main');

  var S = { pdf: null, images: [], placed: [], mode: 'insert', sel: null, busy: false,
            nid: 1, pdfToken: 0, stageToken: 0, renderTask: null, dragId: null };

  /* ---------- helpers ---------- */
  function msg(text, kind) {
    var m = $('msg');
    m.textContent = text; m.hidden = !text;
    m.className = 'aip-msg' + (kind === 'info' ? ' info' : '');
  }
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
  function npages() { return S.pdf ? S.pdf.pages.length : 0; }
  function imgById(id) { return S.images.find(function (i) { return i.id === id; }); }
  function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function toBlob(c, type, q) {
    return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('blob')); }, type, q); });
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(label, fn) {
    var b = el('button', 'pz-btn ghost', label);
    b.type = 'button'; b.addEventListener('click', fn); return b;
  }

  if (!libsOk) {
    msg('The PDF libraries could not be loaded (check your internet connection and reload). The tool is disabled.');
    main.inert = true;
  } else {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER;
  }

  /* ---------- image decoding ---------- */
  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* try next */ }
      try { return await createImageBitmap(file); } catch (e2) { /* fall through */ }
    }
    var url = URL.createObjectURL(file);
    try {
      var im = new Image();
      await new Promise(function (res, rej) { im.onload = res; im.onerror = rej; im.src = url; });
      return { width: im.naturalWidth, height: im.naturalHeight, close: function () {}, _img: im };
    } finally { URL.revokeObjectURL(url); }
  }
  function src(bmp) { return bmp._img || bmp; }

  async function exifOrient(file) {
    try {
      var dv = new DataView(await file.slice(0, 65536).arrayBuffer());
      if (dv.getUint16(0) !== 0xFFD8) return 1;
      var off = 2;
      while (off + 4 < dv.byteLength) {
        var marker = dv.getUint16(off), len = dv.getUint16(off + 2);
        if (marker === 0xFFE1 && dv.getUint32(off + 4) === 0x45786966) {
          var t = off + 10, le = dv.getUint16(t) === 0x4949;
          var ifd = t + dv.getUint32(t + 4, le), n = dv.getUint16(ifd, le);
          for (var i = 0; i < n; i++) {
            var e = ifd + 2 + i * 12;
            if (dv.getUint16(e, le) === 0x0112) return dv.getUint16(e + 8, le);
          }
          return 1;
        }
        if ((marker & 0xFF00) !== 0xFF00) return 1;
        off += 2 + len;
      }
    } catch (e) { /* ignore */ }
    return 1;
  }

  function imgKind(f) {
    var t = (f.type || '').toLowerCase(), n = f.name.toLowerCase();
    if (t === 'image/jpeg' || /\.jpe?g$/.test(n)) return 'jpg';
    if (t === 'image/png' || /\.png$/.test(n)) return 'png';
    if (t === 'image/webp' || /\.webp$/.test(n)) return 'webp';
    return null;
  }
  function rejectReason(f) {
    var t = (f.type || '').toLowerCase(), n = f.name.toLowerCase();
    if (/hei[cf]/.test(t) || /\.hei[cf]$/.test(n)) return '"' + f.name + '" is a HEIC/HEIF image, which is not supported. Convert it to JPG or PNG first.';
    if (/svg/.test(t) || /\.svg$/.test(n)) return '"' + f.name + '" is an SVG image, which is not supported. Use JPG, PNG or WebP.';
    return '"' + f.name + '" is not a supported image type. Use JPG, PNG or WebP.';
  }

  /* ---------- loading the PDF ---------- */
  async function loadPdf(file) {
    msg('');
    if (!libsOk) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { msg('"' + file.name + '" is not a PDF file.'); return; }
    if (file.size > 300 * 1048576) { msg('That PDF is larger than 300 MB, which is too big for the browser to handle safely.'); return; }
    var token = ++S.pdfToken, bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { msg('That file could not be read.'); return; }
    if (token !== S.pdfToken) return;
    var head = ''; for (var i = 0; i < Math.min(1024, bytes.length); i++) head += String.fromCharCode(bytes[i]);
    if (head.indexOf('%PDF-') < 0) { msg('"' + file.name + '" does not look like a valid PDF.'); return; }
    var doc;
    try { doc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise; }
    catch (e) {
      msg(e && e.name === 'PasswordException'
        ? 'This PDF is password-protected. Remove the password first, then load it again.'
        : 'This PDF looks corrupt and could not be opened.');
      return;
    }
    if (token !== S.pdfToken) { doc.destroy(); return; }
    var lib, pages;
    try {
      lib = await window.PDFLib.PDFDocument.load(bytes);
      pages = lib.getPages().map(function (p) {
        var b = p.getCropBox(), r = ((p.getRotation().angle % 360) + 360) % 360, sw = r === 90 || r === 270;
        return { cw: b.width, ch: b.height, rot: r, w: sw ? b.height : b.width, h: sw ? b.width : b.height, mismatch: false };
      });
    } catch (e2) {
      doc.destroy();
      msg(/encrypt/i.test(String(e2 && e2.message)) ? 'This PDF is encrypted or password-protected, so it cannot be edited.' : 'This PDF could not be read. It may be corrupt.');
      return;
    }
    if (!pages.length) { doc.destroy(); msg('This PDF has no pages.'); return; }
    if (S.pdf) S.pdf.doc.destroy();
    var hadPlaced = S.placed.length > 0;
    S.pdf = { name: file.name, size: file.size, bytes: bytes, doc: doc, pages: pages };
    S.placed = []; S.sel = null;
    S.images.forEach(function (im) { if (im.pos !== 'end' && im.pos > pages.length - 1) im.pos = 'end'; });
    if (hadPlaced) msg('A new PDF was loaded, so images placed on the old PDF were cleared.', 'info');
    $('pdfDrop').hidden = true; $('pdfInfo').hidden = false;
    $('pdfName').textContent = file.name;
    $('pdfMeta').textContent = fmtSize(file.size) + ' \u00b7 ' + pages.length + (pages.length === 1 ? ' page' : ' pages');
    fillPageSelect(); fillApplyAll(); renderImages(); update(); renderThumbs(token); renderStage();
  }

  function removePdf() {
    S.pdfToken++;
    if (S.pdf) S.pdf.doc.destroy();
    S.pdf = null; S.placed = []; S.sel = null;
    $('pdfDrop').hidden = false; $('pdfInfo').hidden = true; $('pdfThumbs').textContent = '';
    $('pdfInput').value = '';
    fillPageSelect(); fillApplyAll(); renderImages(); update(); renderStage();
  }

  async function renderThumbs(token) {
    var box = $('pdfThumbs'); box.textContent = '';
    var n = Math.min(npages(), 60), holders = [];
    for (var i = 0; i < n; i++) {
      var fig = el('figure'), ph = el('div', 'aip-ph');
      fig.appendChild(ph); fig.appendChild(el('figcaption', null, String(i + 1)));
      box.appendChild(fig); holders.push(ph);
    }
    if (npages() > n) box.appendChild(el('span', 'aip-mute', '+ ' + (npages() - n) + ' more pages'));
    for (var k = 0; k < n; k++) {
      if (token !== S.pdfToken) return;
      try {
        var page = await S.pdf.doc.getPage(k + 1);
        var v0 = page.getViewport({ scale: 1 });
        var vp = page.getViewport({ scale: 168 / Math.max(v0.width, v0.height) });
        var c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        if (token !== S.pdfToken) return;
        holders[k].replaceWith(c);
      } catch (e) { if (token !== S.pdfToken) return; }
    }
  }

  /* ---------- adding images ---------- */
  async function addImages(files) {
    msg('');
    var errs = [];
    for (var f of files) {
      var kind = imgKind(f);
      if (!kind) { errs.push(rejectReason(f)); continue; }
      if (f.size > 50 * 1048576) { errs.push('"' + f.name + '" is larger than 50 MB.'); continue; }
      try {
        var bmp = await decode(f), w = bmp.width, h = bmp.height;
        if (!w || !h) throw new Error('empty');
        var sc = Math.min(1, 800 / Math.max(w, h)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
        c.getContext('2d').drawImage(src(bmp), 0, 0, c.width, c.height);
        if (bmp.close) bmp.close();
        var blob = await toBlob(c, kind === 'jpg' ? 'image/jpeg' : 'image/png', 0.85);
        c.width = c.height = 0;
        S.images.push({ id: S.nid++, srcId: S.nid++, file: f, name: f.name, size: f.size, kind: kind,
          orient: kind === 'jpg' ? await exifOrient(f) : 1, w: w, h: h, blob: blob,
          url: URL.createObjectURL(blob), pos: 'end' });
      } catch (e) { errs.push('"' + f.name + '" could not be read as an image.'); }
    }
    if (errs.length) msg(errs.join(' '));
    renderImages(); update();
  }

  function removeImage(id) {
    var i = S.images.findIndex(function (x) { return x.id === id; });
    if (i < 0) return;
    URL.revokeObjectURL(S.images[i].url);
    S.images.splice(i, 1);
    S.placed = S.placed.filter(function (p) { return p.imgId !== id; });
    if (!S.placed.some(function (p) { return p.id === S.sel; })) S.sel = null;
    renderImages(); update(); renderOverlays();
  }
  function dupImage(id) {
    var i = S.images.findIndex(function (x) { return x.id === id; });
    var o = S.images[i], c = Object.assign({}, o, { id: S.nid++, url: URL.createObjectURL(o.blob) });
    S.images.splice(i + 1, 0, c);
    renderImages(); update();
  }
  function moveImage(from, to) {
    if (to < 0 || to >= S.images.length || from === to) return;
    S.images.splice(to, 0, S.images.splice(from, 1)[0]);
    renderImages(); update();
  }

  function fillPos(sel, val) {
    sel.textContent = '';
    var n = npages();
    if (!n) {
      var o = el('option', null, 'Load a PDF first'); o.value = 'end'; sel.appendChild(o); sel.disabled = true; return;
    }
    sel.disabled = false;
    for (var k = 0; k < n; k++) {
      var op = el('option', null, k === 0 ? 'At the beginning' : 'After page ' + k); op.value = String(k); sel.appendChild(op);
    }
    var e = el('option', null, 'At the end'); e.value = 'end'; sel.appendChild(e);
    sel.value = String(val);
  }
  function parsePos(v) { return v === 'end' ? 'end' : Number(v); }
  function fillApplyAll() { fillPos($('applyAll'), 'end'); }

  function renderImages() {
    var ul = $('imgList'); ul.textContent = '';
    S.images.forEach(function (img, idx) {
      var li = el('li', 'aip-card'); li.draggable = true;
      var th = document.createElement('img'); th.src = img.url; th.alt = '';
      var info = el('div');
      info.appendChild(el('div', 'nm', img.name));
      info.appendChild(el('div', 'aip-mute', img.w + ' \u00d7 ' + img.h + ' px \u00b7 ' + fmtSize(img.size)));
      if (S.mode === 'insert') {
        var row = el('div', 'aip-row');
        var lab = el('label', 'aip-mute', 'Position: ');
        var sel = el('select', 'pz-input'); sel.setAttribute('aria-label', 'Insert position for ' + img.name);
        fillPos(sel, img.pos);
        sel.addEventListener('change', function () { img.pos = parsePos(sel.value); update(); });
        row.appendChild(lab); row.appendChild(sel); info.appendChild(row);
      }
      var acts = el('div', 'aip-row');
      var up = btn('Up', function () { moveImage(idx, idx - 1); }); up.setAttribute('aria-label', 'Move ' + img.name + ' up');
      var dn = btn('Down', function () { moveImage(idx, idx + 1); }); dn.setAttribute('aria-label', 'Move ' + img.name + ' down');
      up.disabled = idx === 0; dn.disabled = idx === S.images.length - 1;
      acts.appendChild(up); acts.appendChild(dn);
      acts.appendChild(btn('Duplicate', function () { dupImage(img.id); }));
      acts.appendChild(btn('Remove', function () { removeImage(img.id); }));
      info.appendChild(acts);
      li.appendChild(th); li.appendChild(info);
      li.addEventListener('dragstart', function (e) { S.dragId = img.id; e.dataTransfer.setData('text/x-aip', String(img.id)); e.dataTransfer.effectAllowed = 'move'; });
      li.addEventListener('dragend', function () { S.dragId = null; });
      li.addEventListener('dragover', function (e) { if (S.dragId) { e.preventDefault(); li.classList.add('drag-over'); } });
      li.addEventListener('dragleave', function () { li.classList.remove('drag-over'); });
      li.addEventListener('drop', function (e) {
        li.classList.remove('drag-over');
        if (!S.dragId) return;
        e.preventDefault(); e.stopPropagation();
        var from = S.images.findIndex(function (x) { return x.id === S.dragId; });
        S.dragId = null; moveImage(from, idx);
      });
      ul.appendChild(li);
    });
  }

  /* ---------- mode 1 summary / page-order strip ---------- */
  function effPos(img) { var n = npages(); return img.pos === 'end' ? n : Math.min(img.pos, n); }

  function renderStrip() {
    var strip = $('strip'); strip.textContent = '';
    var n = npages();
    if (!n) { strip.appendChild(el('span', 'aip-mute', 'Load a PDF to see the final page order.')); return; }
    var run = 0;
    function flush(end) {
      if (!run) return;
      var a = end - run + 1;
      strip.appendChild(el('span', 'aip-chip', run === 1 ? 'Page ' + a : 'Pages ' + a + '\u2013' + end));
      run = 0;
    }
    for (var i = 0; i <= n; i++) {
      var group = S.images.filter(function (im) { return effPos(im) === i; });
      if (group.length) {
        flush(i);
        group.forEach(function (im) { strip.appendChild(el('span', 'aip-chip new', 'Image: ' + im.name)); });
      }
      if (i < n) run++;
    }
    flush(n);
  }

  function update() {
    var n = npages(), m = S.images.length, sum = '', ready = false;
    if (S.mode === 'insert') {
      renderStrip();
      sum = n ? n + ' pages + ' + m + ' image ' + (m === 1 ? 'page' : 'pages') + ' = ' + (n + m) + ' pages' : 'Load a PDF and at least one image.';
      ready = n > 0 && m > 0;
    } else {
      var pgs = {}; S.placed.forEach(function (p) { pgs[p.page] = 1; });
      var pc = Object.keys(pgs).length;
      sum = S.placed.length + (S.placed.length === 1 ? ' image' : ' images') + ' placed on ' + pc + (pc === 1 ? ' page' : ' pages');
      ready = n > 0 && S.placed.length > 0;
      updatePlaceUI();
    }
    $('summary').textContent = sum;
    $('goBtn').disabled = !libsOk || S.busy || !ready;
    // keep the image picker of mode 2 in sync
    var sel = $('plImgSel'), cur = sel.value; sel.textContent = '';
    S.images.forEach(function (im, i) { var o = el('option', null, (i + 1) + '. ' + im.name); o.value = String(im.id); sel.appendChild(o); });
    if (cur) sel.value = cur;
  }

  /* ---------- mode 2 ---------- */
  function fillPageSelect() {
    var sel = $('plPage'), cur = sel.value; sel.textContent = '';
    if (!S.pdf) { sel.appendChild(el('option', null, 'Load a PDF first')); return; }
    S.pdf.pages.forEach(function (p, i) {
      var o = el('option', null, 'Page ' + (i + 1) + (p.rot ? ' (rotated)' : '')); o.value = String(i); sel.appendChild(o);
    });
    sel.value = (cur && Number(cur) < S.pdf.pages.length) ? cur : '0';
  }
  function curPage() { return Number($('plPage').value) || 0; }
  function blockedReason(pg) {
    if (!pg) return 'Load a PDF first.';
    if (pg.rot) return 'This page is rotated, so images cannot be placed on it accurately. Use "Insert as new pages" instead, or pick another page.';
    if (pg.mismatch) return 'This page\u2019s size could not be read reliably, so images cannot be placed on it accurately. Use "Insert as new pages" instead.';
    return '';
  }
  function updatePlaceUI() {
    var pg = S.pdf && S.pdf.pages[curPage()], why = blockedReason(pg);
    var w = $('plWarn'); w.textContent = why; w.hidden = !why || !S.pdf;
    $('plAdd').disabled = !!why || !S.images.length;
    $('plNone').hidden = !!selected();
    $('plFields').hidden = !selected();
    syncFields(); renderPlaceList();
  }
  function selected() { return S.placed.find(function (p) { return p.id === S.sel; }); }
  function aspectOf(p) { var im = imgById(p.imgId); return (p.rot % 180 === 0) ? im.w / im.h : im.h / im.w; }

  function clampBox(p, keep) {
    var pg = S.pdf.pages[p.page], ratio = (pg.w / pg.h) / aspectOf(p);
    p.w = Math.max(MINW, Math.min(1, p.w));
    if (keep) {
      p.w = Math.min(p.w, 1 - p.x);
      if (p.lock) p.w = Math.min(p.w, (1 - p.y) / ratio);
      else p.h = Math.min(p.h, 1 - p.y);
    }
    if (p.lock) {
      if (p.w * ratio > 1) p.w = 1 / ratio;
      p.h = p.w * ratio;
      if (p.h < MINH) { p.h = MINH; p.w = p.h / ratio; }
    } else { p.h = Math.max(MINH, Math.min(1, p.h)); }
    p.w = Math.max(MINW, p.w);
    p.x = Math.max(0, Math.min(1 - p.w, p.x));
    p.y = Math.max(0, Math.min(1 - p.h, p.y));
  }

  function ovStyle(e, p) {
    var pg = S.pdf.pages[p.page];
    e.style.left = p.x * 100 + '%'; e.style.top = p.y * 100 + '%';
    e.style.width = p.w * 100 + '%'; e.style.height = p.h * 100 + '%';
    var im = e.firstChild, bw = p.w * pg.w, bh = p.h * pg.h, swap = p.rot % 180 !== 0;
    im.style.width = (swap ? bh / bw * 100 : 100) + '%';
    im.style.height = (swap ? bw / bh * 100 : 100) + '%';
    im.style.transform = 'translate(-50%,-50%) rotate(' + p.rot + 'deg)';
    im.style.opacity = p.op;
  }

  function renderOverlays() {
    var stage = $('stage');
    Array.prototype.slice.call(stage.querySelectorAll('.aip-ov')).forEach(function (n) { n.remove(); });
    if (!S.pdf || S.mode !== 'place') return;
    var page = curPage();
    S.placed.filter(function (p) { return p.page === page; }).forEach(function (p) {
      var im = imgById(p.imgId); if (!im) return;
      var e = el('div', 'aip-ov' + (p.id === S.sel ? ' sel' : '')); e.dataset.id = p.id;
      e.tabIndex = 0; e.setAttribute('role', 'button'); e.setAttribute('aria-label', 'Placed image ' + im.name + '. Arrow keys move it, Delete removes it.');
      var i = document.createElement('img'); i.src = im.url; i.alt = ''; e.appendChild(i);
      var h = el('span', 'aip-handle'); e.appendChild(h);
      ovStyle(e, p);
      e.addEventListener('pointerdown', function (ev) { startDrag(ev, p, e, e, 'move'); });
      h.addEventListener('pointerdown', function (ev) { startDrag(ev, p, e, h, 'size'); });
      e.addEventListener('focus', function () { if (S.sel !== p.id) select(p.id); });
      e.addEventListener('keydown', function (ev) {
        var step = ev.shiftKey ? 0.05 : 0.01, used = true;
        if (ev.key === 'ArrowLeft') p.x -= step; else if (ev.key === 'ArrowRight') p.x += step;
        else if (ev.key === 'ArrowUp') p.y -= step; else if (ev.key === 'ArrowDown') p.y += step;
        else if (ev.key === 'Delete' || ev.key === 'Backspace') { delPlaced(); return; } else used = false;
        if (used) { ev.preventDefault(); clampBox(p); ovStyle(e, p); syncFields(); }
      });
      stage.appendChild(e);
    });
  }

  function startDrag(ev, p, box, target, mode) {
    ev.preventDefault(); ev.stopPropagation();
    if (S.sel !== p.id) select(p.id);
    var r = $('stage').getBoundingClientRect();
    var st = { x: ev.clientX, y: ev.clientY, px: p.x, py: p.y, pw: p.w, ph: p.h };
    try { target.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    function move(e) {
      var dx = (e.clientX - st.x) / r.width, dy = (e.clientY - st.y) / r.height;
      if (mode === 'move') { p.x = st.px + dx; p.y = st.py + dy; clampBox(p); }
      else { p.w = st.pw + dx; p.h = st.ph + dy; clampBox(p, true); }
      ovStyle(box, p); syncFields();
    }
    function up() {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    }
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  function markSel() {
    Array.prototype.forEach.call($('stage').querySelectorAll('.aip-ov'), function (n) {
      n.classList.toggle('sel', Number(n.dataset.id) === S.sel);
    });
  }
  function select(id) { S.sel = id; markSel(); updatePlaceUI(); }

  function syncFields() {
    var p = selected(); if (!p) return;
    $('plX').value = (p.x * 100).toFixed(1); $('plY').value = (p.y * 100).toFixed(1);
    $('plW').value = (p.w * 100).toFixed(1); $('plWr').value = Math.round(p.w * 100);
    $('plLock').checked = p.lock; $('plOp').value = Math.round(p.op * 100); $('plOpVal').textContent = Math.round(p.op * 100);
    $('plRot').value = String(p.rot);
  }
  function renderPlaceList() {
    var box = $('plList'); box.textContent = '';
    if (!S.placed.length) { box.appendChild(el('p', 'aip-mute', 'Nothing placed yet.')); return; }
    var pages = []; S.placed.forEach(function (p) { if (pages.indexOf(p.page) < 0) pages.push(p.page); });
    pages.sort(function (a, b) { return a - b; });
    pages.forEach(function (pg) {
      box.appendChild(el('div', 'aip-pl-group', 'Page ' + (pg + 1)));
      S.placed.filter(function (p) { return p.page === pg; }).forEach(function (p) {
        var im = imgById(p.imgId);
        var b = el('button', 'aip-pl-item' + (p.id === S.sel ? ' sel' : ''), im.name + ' (' + Math.round(p.w * 100) + '% wide)');
        b.type = 'button';
        b.addEventListener('click', function () {
          if (p.page !== curPage()) { $('plPage').value = String(p.page); S.sel = p.id; renderStage(); updatePlaceUI(); }
          else select(p.id);
        });
        box.appendChild(b);
      });
    });
  }

  async function renderStage() {
    var token = ++S.stageToken, stage = $('stage');
    stage.textContent = '';
    if (S.renderTask) { try { S.renderTask.cancel(); } catch (e) { /* ignore */ } S.renderTask = null; }
    if (!S.pdf || S.mode !== 'place') { stage.style.width = '0'; stage.style.height = '0'; return; }
    var idx = curPage(), pg = S.pdf.pages[idx];
    var cssW = Math.max(200, Math.min(640, $('stageWrap').clientWidth - 18)), cssH = cssW * pg.h / pg.w;
    stage.style.background = 'white';
    stage.style.width = cssW + 'px'; stage.style.height = cssH + 'px';
    var cv = document.createElement('canvas'); stage.appendChild(cv);
    renderOverlays(); updatePlaceUI();
    try {
      var page = await S.pdf.doc.getPage(idx + 1);
      if (token !== S.stageToken) return;
      var base = page.getViewport({ scale: 1 });
      if (Math.abs((base.width / base.height) / (pg.w / pg.h) - 1) > 0.02 && !pg.mismatch) { pg.mismatch = true; updatePlaceUI(); }
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var vp = page.getViewport({ scale: cssW * dpr / base.width });
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      var task = page.render({ canvasContext: cv.getContext('2d'), viewport: vp });
      S.renderTask = task;
      await task.promise;
    } catch (e) {
      if (e && e.name !== 'RenderingCancelledException' && token === S.stageToken) msg('The page preview could not be drawn.');
    }
  }

  function addPlaced() {
    var im = imgById(Number($('plImgSel').value)); if (!im || !S.pdf) return;
    var p = { id: S.nid++, imgId: im.id, page: curPage(), x: 0, y: 0, w: 0.3, h: 0, op: 1, rot: 0, lock: true };
    clampBox(p); p.x = (1 - p.w) / 2; p.y = (1 - p.h) / 2;
    S.placed.push(p); S.sel = p.id;
    renderOverlays(); update();
  }
  function delPlaced() {
    S.placed = S.placed.filter(function (p) { return p.id !== S.sel; });
    S.sel = null; renderOverlays(); update();
  }
  function edit(fn) {
    var p = selected(); if (!p) return;
    fn(p); clampBox(p);
    var n = $('stage').querySelector('.aip-ov[data-id="' + p.id + '"]');
    if (n) ovStyle(n, p);
    syncFields(); renderPlaceList();
  }

  /* ---------- export ---------- */
  async function prepare(img, shrink, forceCanvas) {
    var big = Math.max(img.w, img.h) > MAX_DIM, shrunk = shrink && big;
    var direct = !forceCanvas && !shrunk && ((img.kind === 'jpg' && img.orient <= 1) || img.kind === 'png');
    if (direct) return { kind: img.kind, bytes: new Uint8Array(await img.file.arrayBuffer()), shrunk: false, canvas: false };
    var bmp = await decode(img.file), s = shrunk ? MAX_DIM / Math.max(img.w, img.h) : 1;
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.w * s)); c.height = Math.max(1, Math.round(img.h * s));
    c.getContext('2d').drawImage(src(bmp), 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    var jpg = img.kind === 'jpg';
    var blob = await toBlob(c, jpg ? 'image/jpeg' : 'image/png', 0.92);
    c.width = c.height = 0;
    return { kind: jpg ? 'jpg' : 'png', bytes: new Uint8Array(await blob.arrayBuffer()), shrunk: shrunk, canvas: true };
  }
  async function embed(doc, img, shrink, cache, shrunkNames) {
    if (cache.has(img.srcId)) return cache.get(img.srcId);
    var prep = await prepare(img, shrink, false), emb;
    async function go(pr) { return pr.kind === 'jpg' ? doc.embedJpg(pr.bytes) : doc.embedPng(pr.bytes); }
    try { emb = await go(prep); }
    catch (e) { if (prep.canvas) throw e; prep = await prepare(img, shrink, true); emb = await go(prep); }
    if (prep.shrunk) shrunkNames.push(img.name);
    cache.set(img.srcId, emb);
    return emb;
  }

  function pageDims(img, nb, o) {
    var W, H;
    if (o.size === 'fit') { W = img.w * PX2PT + 2 * o.m; H = img.h * PX2PT + 2 * o.m; }
    else if (o.size === 'match' && nb) { W = nb.w; H = nb.h; }
    else if (o.size === 'letter') { W = 612; H = 792; }
    else { W = 595.28; H = 841.89; }
    var land = o.orient === 'landscape' || (o.orient === 'auto' && (o.size === 'a4' || o.size === 'letter') && img.w > img.h);
    var port = o.orient === 'portrait';
    var t;
    if (land && H > W) { t = W; W = H; H = t; }
    if (port && W > H) { t = W; W = H; H = t; }
    var f = Math.min(1, MAX_PAGE_PT / Math.max(W, H)); W *= f; H *= f;
    return [Math.max(W, 3), Math.max(H, 3)];
  }

  function drawNewPage(L, page, emb, img, W, H, o) {
    var m = Math.min(o.m, Math.min(W, H) / 2 - 1), aw = Math.max(W - 2 * m, 1), ah = Math.max(H - 2 * m, 1);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: L.rgb(1, 1, 1) });
    var s = o.fit === 'actual' ? PX2PT : (o.fit === 'fill' ? Math.max(aw / img.w, ah / img.h) : Math.min(aw / img.w, ah / img.h));
    var dw = img.w * s, dh = img.h * s, clip = o.fit !== 'inside';
    if (clip) page.pushOperators(L.pushGraphicsState(), L.rectangle(m, m, aw, ah), L.clip(), L.endPath());
    page.drawImage(emb, { x: (W - dw) / 2, y: (H - dh) / 2, width: dw, height: dh });
    if (clip) page.pushOperators(L.popGraphicsState());
  }

  function drawPlaced(L, page, emb, p) {
    var b = page.getCropBox(), bw = p.w * b.width, bh = p.h * b.height;
    var cx = b.x + (p.x + p.w / 2) * b.width, cy = b.y + b.height - (p.y + p.h / 2) * b.height;
    var swap = p.rot % 180 !== 0, iw = swap ? bh : bw, ih = swap ? bw : bh;
    var phi = -p.rot * Math.PI / 180, cs = Math.cos(phi), sn = Math.sin(phi);
    var vx = cs * iw / 2 - sn * ih / 2, vy = sn * iw / 2 + cs * ih / 2;
    page.drawImage(emb, { x: cx - vx, y: cy - vy, width: iw, height: ih, rotate: L.degrees(-p.rot), opacity: p.op });
  }

  function setBusy(on, text) {
    S.busy = on; main.inert = on; main.setAttribute('aria-busy', on ? 'true' : 'false');
    $('prog').textContent = text || '';
    $('goBtn').disabled = on;
  }

  async function exportPdf() {
    if (S.busy || !S.pdf) return;
    msg(''); setBusy(true, 'Preparing\u2026');
    try {
      await tick();
      var L = window.PDFLib, doc = await L.PDFDocument.load(S.pdf.bytes);
      var shrink = $('optShrink').checked, cache = new Map(), shrunkNames = [];
      if (S.mode === 'insert') {
        var o = { size: $('optSize').value, orient: $('optOrient').value, fit: $('optFit').value, m: Number($('optMargin').value) || 0 };
        var n = S.pdf.pages.length;
        var order = S.images.map(function (img, i) { return { img: img, i: i, p: effPos(img) }; })
          .sort(function (a, b) { return a.p - b.p || a.i - b.i; });
        for (var k = 0; k < order.length; k++) {
          setBusy(true, 'Adding image ' + (k + 1) + ' of ' + order.length + '\u2026'); await tick();
          var it = order[k], emb = await embed(doc, it.img, shrink, cache, shrunkNames);
          var nb = S.pdf.pages[Math.min(Math.max(it.p - 1, 0), n - 1)];
          var d = pageDims(it.img, nb, o);
          var page = doc.insertPage(it.p + k, d);
          drawNewPage(L, page, emb, it.img, d[0], d[1], o);
        }
      } else {
        for (var j = 0; j < S.placed.length; j++) {
          setBusy(true, 'Placing image ' + (j + 1) + ' of ' + S.placed.length + '\u2026'); await tick();
          var p = S.placed[j], im = imgById(p.imgId);
          drawPlaced(L, doc.getPage(p.page), await embed(doc, im, shrink, cache, shrunkNames), p);
        }
      }
      setBusy(true, 'Saving\u2026'); await tick();
      var out = await doc.save();
      var base = S.pdf.name.replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'document';
      var url = URL.createObjectURL(new Blob([out], { type: 'application/pdf' }));
      var a = document.createElement('a'); a.href = url; a.download = base + '-with-images.pdf';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      setBusy(false);
      msg('Your PDF was downloaded.' + (shrunkNames.length ? ' Shrunk to ' + MAX_DIM + ' px: ' + shrunkNames.join(', ') + '.' : ''), 'info');
    } catch (e) {
      setBusy(false);
      msg('Something went wrong while building the PDF. One of the files may be damaged or too large.');
    }
    update();
  }

  /* ---------- wiring ---------- */
  function dropZone(zone, input, onFiles) {
    zone.addEventListener('dragover', function (e) { if (!S.dragId) { e.preventDefault(); zone.classList.add('aip-over'); } });
    zone.addEventListener('dragleave', function () { zone.classList.remove('aip-over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); zone.classList.remove('aip-over');
      if (e.dataTransfer && e.dataTransfer.files.length) onFiles(Array.prototype.slice.call(e.dataTransfer.files));
    });
    zone.addEventListener('keydown', function (e) { if (e.target === zone && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); input.click(); } });
    input.addEventListener('change', function () { onFiles(Array.prototype.slice.call(input.files)); input.value = ''; });
  }
  dropZone($('pdfDrop'), $('pdfInput'), function (f) { if (f[0]) loadPdf(f[0]); });
  dropZone($('imgDrop'), $('imgInput'), addImages);
  $('pdfPick').addEventListener('click', function () { $('pdfInput').click(); });
  $('pdfReplace').addEventListener('click', function () { $('pdfInput').click(); });
  $('pdfRemove').addEventListener('click', removePdf);
  $('imgPick').addEventListener('click', function () { $('imgInput').click(); });
  // replacing the PDF: the input is shared, and dropZone handler loads the first file

  Array.prototype.forEach.call(document.querySelectorAll('input[name="mode"]'), function (r) {
    r.addEventListener('change', function () {
      S.mode = r.value;
      $('modeInsert').hidden = S.mode !== 'insert'; $('modePlace').hidden = S.mode !== 'place';
      renderImages(); update(); renderStage();
    });
  });
  $('optMargin').addEventListener('input', function () { $('optMarginVal').textContent = $('optMargin').value; });
  $('applyAllBtn').addEventListener('click', function () {
    var v = parsePos($('applyAll').value);
    S.images.forEach(function (im) { im.pos = v; });
    renderImages(); update();
  });

  $('plPage').addEventListener('change', function () { S.sel = null; renderStage(); updatePlaceUI(); });
  $('plAdd').addEventListener('click', addPlaced);
  $('plX').addEventListener('change', function () { edit(function (p) { p.x = Number($('plX').value) / 100; }); });
  $('plY').addEventListener('change', function () { edit(function (p) { p.y = Number($('plY').value) / 100; }); });
  $('plW').addEventListener('change', function () { edit(function (p) { p.w = Number($('plW').value) / 100; }); });
  $('plWr').addEventListener('input', function () { edit(function (p) { p.w = Number($('plWr').value) / 100; clampBox(p, true); }); });
  $('plLock').addEventListener('change', function () { edit(function (p) { p.lock = $('plLock').checked; }); });
  $('plOp').addEventListener('input', function () { edit(function (p) { p.op = Number($('plOp').value) / 100; }); });
  $('plRot').addEventListener('change', function () {
    edit(function (p) {
      var next = Number($('plRot').value), pg = S.pdf.pages[p.page];
      if ((next - p.rot) % 180 !== 0) { // footprint turns 90 degrees: swap its point dimensions around the centre
        var cx = p.x + p.w / 2, cy = p.y + p.h / 2, nw = p.h * pg.h / pg.w, nh = p.w * pg.w / pg.h;
        p.w = nw; p.h = nh; p.x = cx - nw / 2; p.y = cy - nh / 2;
      }
      p.rot = next;
      if (p.lock) { var ratio = (pg.w / pg.h) / aspectOf(p); p.h = p.w * ratio; }
    });
  });
  $('plCx').addEventListener('click', function () { edit(function (p) { p.x = (1 - p.w) / 2; }); });
  $('plCy').addEventListener('click', function () { edit(function (p) { p.y = (1 - p.h) / 2; }); });
  $('plDel').addEventListener('click', delPlaced);
  $('plDup').addEventListener('click', function () {
    var p = selected(); if (!p) return;
    var c = Object.assign({}, p, { id: S.nid++, x: p.x + 0.02, y: p.y + 0.02 });
    clampBox(c); S.placed.push(c); S.sel = c.id; renderOverlays(); update();
  });
  function z(dir) {
    var p = selected(); if (!p) return;
    var i = S.placed.indexOf(p), j = i + dir;
    while (j >= 0 && j < S.placed.length && S.placed[j].page !== p.page) j += dir;
    if (j < 0 || j >= S.placed.length) return;
    S.placed[i] = S.placed[j]; S.placed[j] = p;
    renderOverlays(); update();
  }
  $('plFwd').addEventListener('click', function () { z(1); });
  $('plBack').addEventListener('click', function () { z(-1); });
  $('stage').addEventListener('pointerdown', function (e) { if (e.target === $('stage') || e.target.tagName === 'CANVAS') select(null); });
  $('goBtn').addEventListener('click', exportPdf);
  window.addEventListener('resize', function () { if (S.mode === 'place') renderStage(); });

  fillPageSelect(); fillApplyAll(); renderImages(); update();
})();
