(function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024; // warn above this
  var MAX_PAGES = 300;               // warn above this
  var THUMB_W = 240;

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    drop: $('drop'), pick: $('pick'), file: $('file'), fileinfo: $('fileinfo'), fname: $('fname'), fmeta: $('fmeta'),
    replace: $('replace'), remove: $('remove'), status: $('status'), workspace: $('workspace'),
    format: $('format'), scale: $('scale'), quality: $('quality'), qval: $('qval'),
    selAll: $('selAll'), selNone: $('selNone'), selInv: $('selInv'), range: $('range'), apply: $('apply'), rangeMsg: $('rangeMsg'),
    count: $('count'), grid: $('grid'), download: $('download'), bar: $('bar'), progress: $('progress')
  };
  ['prefix', 'sep', 'start', 'pad', 'zipname', 'example', 'adv', 'viewer', 'vtitle', 'vprev', 'vnext', 'vsel', 'vfs', 'vclose', 'vstage', 'vmsg']
    .forEach(function (id) { el[id] = $(id); });

  var state = { token: 0, pdf: null, name: 'document', total: 0, selected: new Set(), cards: [], exporting: false };

  var libsOk = typeof window.pdfjsLib !== 'undefined' && typeof window.JSZip !== 'undefined';
  if (libsOk) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  } else {
    setStatus('The PDF libraries could not be loaded. Check your connection and reload the page.', 'err');
    el.pick.disabled = true;
    el.drop.classList.add('p2i-locked');
  }

  function setStatus(msg, kind) {
    el.status.textContent = msg || '';
    el.status.className = 'p2i-status' + (kind ? ' ' + kind : '');
  }
  function fmtSize(b) {
    return b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  }
  function safeName(n) {
    var s = n.replace(/\.pdf$/i, '').replace(/[^\w\-. ]+/g, '').trim().replace(/\s+/g, '-');
    return s || 'document';
  }

  /* ---------- file loading ---------- */
  el.pick.addEventListener('click', function () { if (libsOk) el.file.click(); });
  el.replace.addEventListener('click', function () { el.file.click(); });
  el.remove.addEventListener('click', function () { reset(); setStatus(''); });
  el.drop.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && libsOk) { e.preventDefault(); el.file.click(); }
  });
  el.file.addEventListener('change', function () {
    var f = el.file.files && el.file.files[0];
    el.file.value = '';
    if (f) loadFile(f);
  });
  ['dragenter', 'dragover'].forEach(function (t) {
    el.drop.addEventListener(t, function (e) { e.preventDefault(); el.drop.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (t) {
    el.drop.addEventListener(t, function (e) { e.preventDefault(); el.drop.classList.remove('over'); });
  });
  el.drop.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f && libsOk) loadFile(f);
  });

  function reset() {
    state.token++; // invalidates any running thumbnail/export work
    closeViewer();
    if (state.pdf) { try { state.pdf.destroy(); } catch (e) { /* ignore */ } }
    state.pdf = null; state.total = 0; state.selected.clear(); state.cards = []; state.exporting = false;
    el.grid.textContent = '';
    el.workspace.hidden = true; el.fileinfo.hidden = true; el.drop.hidden = false;
    el.bar.hidden = true; el.progress.textContent = ''; el.rangeMsg.textContent = '';
    setControlsDisabled(false);
  }

  function loadFile(file) {
    reset();
    if (!libsOk) return;
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) { setStatus('That is not a PDF file. Please choose a .pdf file.', 'err'); return; }
    var token = state.token;
    setStatus('Reading PDF...');
    file.arrayBuffer().then(function (buf) {
      if (token !== state.token) return;
      return window.pdfjsLib.getDocument({ data: buf }).promise;
    }).then(function (pdf) {
      if (!pdf) return;
      if (token !== state.token) { pdf.destroy(); return; }
      if (pdf.numPages < 1) { setStatus('This PDF has no pages.', 'err'); pdf.destroy(); return; }
      state.pdf = pdf; state.total = pdf.numPages; state.name = safeName(file.name);
      for (var i = 1; i <= state.total; i++) state.selected.add(i);
      el.fname.textContent = file.name;
      el.prefix.value = state.name; el.zipname.value = state.name + '-images';
      el.sep.value = '-'; el.start.value = '1'; el.pad.value = 'auto';
      el.fmeta.textContent = fmtSize(file.size) + ' \u00B7 ' + state.total + (state.total === 1 ? ' page' : ' pages');
      el.fileinfo.hidden = false; el.drop.hidden = true; el.workspace.hidden = false;
      var warn = [];
      if (file.size > MAX_BYTES) warn.push('large file');
      if (state.total > MAX_PAGES) warn.push('many pages');
      setStatus(warn.length ? 'Heads up: this PDF has ' + warn.join(' and ') + ', so it may take a while.' : '', warn.length ? 'warn' : '');
      buildGrid();
      updateUI();
      renderThumbs(token);
    }).catch(function (err) {
      if (token !== state.token) return;
      if (err && err.name === 'PasswordException') setStatus("This PDF is password-protected. Password-protected PDFs aren't supported.", 'err');
      else setStatus('This PDF could not be read. It may be corrupt or damaged.', 'err');
    });
  }

  /* ---------- thumbnails ---------- */
  function buildGrid() {
    var frag = document.createDocumentFragment();
    for (var p = 1; p <= state.total; p++) {
      var li = document.createElement('li');
      var label = document.createElement('label');
      label.className = 'p2i-card';
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.setAttribute('aria-label', 'Select page ' + p);
      var thumb = document.createElement('span');
      thumb.className = 'p2i-thumb'; thumb.textContent = 'Loading...';
      var num = document.createElement('span');
      num.className = 'p2i-num'; num.textContent = 'Page ' + p;
      label.appendChild(cb); label.appendChild(thumb); label.appendChild(num);
      var vbtn = document.createElement('button');
      vbtn.type = 'button'; vbtn.className = 'pz-btn ghost p2i-view'; vbtn.textContent = 'View';
      vbtn.setAttribute('aria-label', 'View page ' + p + ' in full screen');
      vbtn.addEventListener('click', (function (page) { return function () { openViewer(page); }; })(p));
      li.appendChild(label); li.appendChild(vbtn); frag.appendChild(li);
      cb.addEventListener('change', (function (page, box) {
        return function () { if (box.checked) state.selected.add(page); else state.selected.delete(page); updateUI(); };
      })(p, cb));
      state.cards.push({ label: label, cb: cb, thumb: thumb, vbtn: vbtn });
    }
    el.grid.appendChild(frag);
  }

  async function renderThumbs(token) {
    for (var p = 1; p <= state.total; p++) {
      if (token !== state.token) return;
      try {
        var page = await state.pdf.getPage(p);
        var base = page.getViewport({ scale: 1 });
        var vp = page.getViewport({ scale: THUMB_W / base.width });
        var canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        if (token !== state.token) return;
        var c = state.cards[p - 1];
        c.thumb.textContent = ''; c.thumb.appendChild(canvas);
      } catch (e) {
        if (token !== state.token) return;
        state.cards[p - 1].thumb.textContent = 'Preview failed';
      }
    }
  }

  /* ---------- selection ---------- */
  function updateUI() {
    state.cards.forEach(function (c, i) {
      var on = state.selected.has(i + 1);
      c.cb.checked = on; c.label.classList.toggle('on', on);
    });
    var n = state.selected.size;
    el.count.textContent = n + ' of ' + state.total + ' pages selected';
    el.download.textContent = n === 0 ? 'Select at least one page to download'
      : n === 1 ? 'Download 1 image' : 'Download ' + n + ' images as ZIP';
    el.download.disabled = n === 0 || state.exporting;
    el.quality.disabled = el.format.value !== 'jpg' || state.exporting;
    updateExample(); syncViewerSel();
  }
  el.selAll.addEventListener('click', function () { for (var i = 1; i <= state.total; i++) state.selected.add(i); updateUI(); });
  el.selNone.addEventListener('click', function () { state.selected.clear(); updateUI(); });
  el.selInv.addEventListener('click', function () {
    for (var i = 1; i <= state.total; i++) { if (state.selected.has(i)) state.selected.delete(i); else state.selected.add(i); }
    updateUI();
  });

  function applyRange() {
    var text = el.range.value.trim();
    el.rangeMsg.className = 'p2i-status';
    if (!text) { el.rangeMsg.textContent = 'Enter pages like 1-3, 5, 8-10.'; el.rangeMsg.classList.add('err'); return; }
    var picked = new Set(), bad = false, ignored = false;
    text.split(',').forEach(function (part) {
      part = part.trim();
      if (!part) return;
      var m = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(part);
      if (!m) { bad = true; return; }
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (a > b) { bad = true; return; }
      for (var i = a; i <= b; i++) { if (i >= 1 && i <= state.total) picked.add(i); else ignored = true; }
    });
    if (bad) { el.rangeMsg.textContent = 'Could not read that range. Try something like 1-3, 5, 8-10.'; el.rangeMsg.classList.add('err'); return; }
    if (!picked.size) { el.rangeMsg.textContent = 'None of those pages exist. This PDF has pages 1 to ' + state.total + '.'; el.rangeMsg.classList.add('err'); return; }
    state.selected = picked;
    el.rangeMsg.textContent = ignored ? 'Applied. Pages outside 1-' + state.total + ' were ignored.' : 'Range applied.';
    updateUI();
  }
  el.apply.addEventListener('click', applyRange);
  el.range.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyRange(); } });
  el.format.addEventListener('change', updateUI);
  el.quality.addEventListener('input', function () { el.qval.textContent = Number(el.quality.value).toFixed(2); });

  /* ---------- file names ---------- */
  function cleanPart(t) {
    return t.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, '-').replace(/^\.+/, '').slice(0, 100);
  }
  function startNum() {
    var n = parseInt(el.start.value, 10);
    return isNaN(n) || n < 0 ? 1 : Math.min(n, 999999);
  }
  // Image number i (0-based) of `count`, always: prefix + separator + number
  function fileName(i, count, ext) {
    var prefix = cleanPart(el.prefix.value) || state.name, start = startNum();
    var digits = el.pad.value === 'auto' ? String(start + count - 1).length : parseInt(el.pad.value, 10);
    return prefix + el.sep.value + String(start + i).padStart(digits, '0') + '.' + ext;
  }
  function zipFileName() {
    var z = cleanPart(el.zipname.value).replace(/\.zip$/i, '');
    return (z || state.name + '-images') + '.zip';
  }
  function updateExample() {
    var n = Math.max(1, state.selected.size), ext = el.format.value === 'jpg' ? 'jpg' : 'png';
    var t = 'Example: ' + fileName(0, n, ext);
    if (n > 1) t += ', ' + fileName(1, n, ext) + (n > 2 ? ', ...' : '');
    if (n > 1) t += ' (inside ' + zipFileName() + ')';
    el.example.textContent = t;
  }
  ['input', 'change'].forEach(function (t) {
    [el.prefix, el.sep, el.start, el.pad, el.zipname].forEach(function (c) { c.addEventListener(t, updateExample); });
  });

  /* ---------- full-screen page viewer ---------- */
  var vw = { page: 1, token: 0 };
  function openViewer(p) {
    if (!state.pdf || state.exporting) return;
    vw.page = p;
    if (!el.viewer.open) el.viewer.showModal();
    showViewerPage();
  }
  function closeViewer() {
    vw.token++;
    if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) { /* ignore */ } }
    if (el.viewer.open) el.viewer.close();
    var old = el.vstage.querySelector('canvas');
    if (old) { old.width = 0; old.height = 0; old.remove(); }
  }
  function syncViewerSel() {
    if (!el.viewer.open) return;
    el.vsel.textContent = state.selected.has(vw.page) ? 'Deselect page' : 'Select page';
  }
  async function showViewerPage() {
    var t = ++vw.token, p = vw.page;
    el.vtitle.textContent = 'Page ' + p + ' of ' + state.total;
    el.vprev.disabled = p <= 1; el.vnext.disabled = p >= state.total;
    syncViewerSel();
    el.vmsg.textContent = 'Rendering...';
    try {
      var page = await state.pdf.getPage(p), base = page.getViewport({ scale: 1 });
      var fit = Math.min((el.vstage.clientWidth - 16) / base.width, (el.vstage.clientHeight - 16) / base.height);
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var sc = Math.min(fit * dpr, 4096 / Math.max(base.width, base.height));
      var vp = page.getViewport({ scale: sc }), cv = document.createElement('canvas');
      cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
      cv.style.width = Math.floor(base.width * fit) + 'px'; cv.style.height = Math.floor(base.height * fit) + 'px';
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();
      if (t !== vw.token) { cv.width = 0; return; }
      var old = el.vstage.querySelector('canvas');
      if (old) { old.width = 0; old.remove(); }
      el.vmsg.textContent = '';
      el.vstage.appendChild(cv);
    } catch (e) {
      if (t === vw.token) el.vmsg.textContent = 'This page could not be displayed.';
    }
  }
  el.vprev.addEventListener('click', function () { if (vw.page > 1) { vw.page--; showViewerPage(); } });
  el.vnext.addEventListener('click', function () { if (vw.page < state.total) { vw.page++; showViewerPage(); } });
  el.vsel.addEventListener('click', function () {
    if (state.selected.has(vw.page)) state.selected.delete(vw.page); else state.selected.add(vw.page);
    updateUI();
  });
  el.vclose.addEventListener('click', closeViewer);
  el.viewer.addEventListener('close', function () { vw.token++; if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) { /* ignore */ } } });
  el.viewer.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); el.vprev.click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); el.vnext.click(); }
  });
  if (el.viewer.requestFullscreen) {
    el.vfs.hidden = false;
    el.vfs.addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else el.viewer.requestFullscreen().catch(function () { el.vmsg.textContent = 'Full screen is not available in this browser.'; });
    });
    document.addEventListener('fullscreenchange', function () {
      el.vfs.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
      if (el.viewer.open) showViewerPage(); // re-fit the page to the new size
    });
  }
  var resizeTimer;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (el.viewer.open) showViewerPage(); }, 200);
  });

  /* ---------- export ---------- */
  function setControlsDisabled(dis) {
    [el.format, el.scale, el.selAll, el.selNone, el.selInv, el.range, el.apply, el.replace, el.remove, el.prefix, el.sep, el.start, el.pad, el.zipname].forEach(function (c) { c.disabled = dis; });
    state.cards.forEach(function (c) { c.cb.disabled = dis; c.vbtn.disabled = dis; });
    el.grid.style.pointerEvents = dis ? 'none' : '';
  }

  function toBlob(canvas, type, q) {
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, type, q);
    });
  }
  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  el.download.addEventListener('click', async function () {
    if (state.exporting || !state.selected.size) return;
    var token = state.token;
    var pages = Array.from(state.selected).sort(function (a, b) { return a - b; });
    var isJpg = el.format.value === 'jpg';
    var mime = isJpg ? 'image/jpeg' : 'image/png';
    var ext = isJpg ? 'jpg' : 'png';
    var q = parseFloat(el.quality.value);
    var scale = parseInt(el.scale.value, 10);
    var zip = pages.length > 1 ? new window.JSZip() : null;
    var single = null;

    state.exporting = true; setControlsDisabled(true); updateUI();
    el.bar.hidden = false; el.bar.value = 0;
    el.progress.className = 'p2i-status';

    try {
      for (var i = 0; i < pages.length; i++) {
        if (token !== state.token) return;
        el.progress.textContent = 'Rendering page ' + (i + 1) + ' of ' + pages.length + ' selected...';
        var page = await state.pdf.getPage(pages[i]);
        var vp = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        var blob = await toBlob(canvas, mime, isJpg ? q : undefined);
        canvas.width = 0; canvas.height = 0; // release canvas memory
        var fname = fileName(i, pages.length, ext);
        if (zip) zip.file(fname, blob); else single = { blob: blob, name: fname };
        el.bar.value = (i + 1) / pages.length;
      }
      if (token !== state.token) return;
      if (zip) {
        el.progress.textContent = 'Building ZIP...';
        var zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        if (token !== state.token) return;
        saveBlob(zipBlob, zipFileName());
      } else {
        saveBlob(single.blob, single.name);
      }
      el.progress.textContent = 'Done. Your download should start now.';
    } catch (e) {
      if (token !== state.token) return;
      el.progress.textContent = 'Something went wrong while converting. Try a lower resolution or fewer pages.';
      el.progress.className = 'p2i-status err';
    } finally {
      if (token === state.token) {
        state.exporting = false; setControlsDisabled(false); updateUI();
        setTimeout(function () { if (!state.exporting) el.bar.hidden = true; }, 600);
      }
    }
  });
})();
