(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var drop = $('drop'), fileInput = $('fileInput'), list = $('list'), msg = $('msg');
  var work = $('work'), mergeBtn = $('mergeBtn'), cancelBtn = $('cancelBtn');

  var entries = [];       // files in merge order
  var nextId = 1;
  var busy = false, cancelled = false;

  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }
  function btn(label, aria) {
    var b = el('button', 'pz-btn ghost', label);
    b.type = 'button';
    if (aria) b.setAttribute('aria-label', aria);
    return b;
  }
  function fmt(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }
  function say(text, kind) {
    msg.textContent = text || '';
    msg.className = 'mp-msg' + (kind ? ' ' + kind : '');
    msg.hidden = !text;
  }
  var tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

  // ---- library check -------------------------------------------------------
  var libsOk = typeof window.pdfjsLib !== 'undefined' && typeof window.PDFLib !== 'undefined';
  if (!libsOk) {
    say('The PDF libraries could not be loaded (check your connection and reload the page). The tool is disabled.', 'err');
    $('pick').disabled = true;
    return;
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  // ---- thumbnails: one render at a time, lazily ----------------------------
  var queue = Promise.resolve();
  function enqueue(fn) {
    var p = queue.then(fn).catch(function () {});
    queue = p;
    return p;
  }
  function renderThumb(src, pageNum, canvas, maxW) {
    return enqueue(function () {
      if (src.dead || !canvas.isConnected) return null;
      return src.doc.getPage(pageNum).then(function (page) {
        var w = page.getViewport({ scale: 1 }).width;
        var vp = page.getViewport({ scale: maxW / w });
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        // PDF pages are transparent; 'white' keeps them readable in dark mode
        return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, background: 'white' }).promise
          .then(function () { page.cleanup(); });
      });
    });
  }
  var lazy = new Map();
  var observer = 'IntersectionObserver' in window ? new IntersectionObserver(function (items) {
    items.forEach(function (it) {
      if (!it.isIntersecting) return;
      observer.unobserve(it.target);
      var job = lazy.get(it.target);
      lazy.delete(it.target);
      if (job) renderThumb(job.src, job.n, job.canvas, 90);
    });
  }, { rootMargin: '200px' }) : null;

  // ---- adding files --------------------------------------------------------
  function addFiles(fileList) {
    var rejected = [], files = Array.prototype.slice.call(fileList);
    files.forEach(function (f) {
      var isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (!isPdf) { rejected.push(f.name); return; }
      var e = { id: nextId++, name: f.name, size: f.size, src: null, pageCount: 0, sel: [], rot: 0,
                status: 'loading', error: '', removed: false, expanded: false, gridBuilt: false };
      buildCard(e);
      entries.push(e);
      loadFile(e, f);
    });
    say(rejected.length ? 'Not a PDF, so skipped: ' + rejected.join(', ') : '', rejected.length ? 'warn' : '');
    refreshAll();
  }

  function loadFile(e, file) {
    file.arrayBuffer().then(function (buf) {
      return pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    }).then(function (doc) {
      if (e.removed) { doc.destroy(); return; }
      e.src = { file: file, doc: doc, refs: 1, dead: false };
      e.pageCount = doc.numPages;
      e.sel = new Array(doc.numPages).fill(true);
      e.status = 'ok';
      renderThumb(e.src, 1, e.thumb, 120);
    }).catch(function (err) {
      if (e.removed) return;
      e.status = 'error';
      e.error = err && err.name === 'PasswordException'
        ? 'Password-protected. Remove the password first. This file is excluded.'
        : 'Could not be read (corrupt or not a valid PDF). This file is excluded.';
    }).then(function () { if (!e.removed) refreshAll(); });
  }

  // ---- cards ---------------------------------------------------------------
  function buildCard(e) {
    var li = el('li', 'mp-card');
    li.dataset.id = e.id;
    var handle = el('button', 'mp-handle', '::');
    handle.type = 'button';
    handle.setAttribute('aria-label', 'Drag to reorder ' + e.name);
    var tw = el('div', 'mp-thumbwrap');
    e.thumb = el('canvas');
    tw.appendChild(e.thumb);
    var info = el('div');
    e.nameEl = el('p', 'mp-name'); e.metaEl = el('p', 'mp-meta'); e.statusEl = el('p', 'mp-status');
    info.append(e.nameEl, e.metaEl, e.statusEl);

    var btns = el('div', 'mp-btns');
    e.upBtn = btn('Move up', 'Move ' + e.name + ' up');
    e.downBtn = btn('Move down', 'Move ' + e.name + ' down');
    e.rotBtn = btn('Rotate 90');
    e.pagesBtn = btn('Choose pages');
    e.pagesBtn.setAttribute('aria-expanded', 'false');
    e.dupBtn = btn('Duplicate');
    e.rmBtn = btn('Remove', 'Remove ' + e.name);
    btns.append(e.upBtn, e.downBtn, e.rotBtn, e.pagesBtn, e.dupBtn, e.rmBtn);

    e.pagesEl = el('div', 'mp-pages');
    e.pagesEl.hidden = true;
    li.append(handle, tw, info, btns, e.pagesEl);
    e.li = li;
    list.appendChild(li);

    e.upBtn.addEventListener('click', function () { move(e, -1); });
    e.downBtn.addEventListener('click', function () { move(e, 1); });
    e.rotBtn.addEventListener('click', function () { e.rot = (e.rot + 90) % 360; refreshAll(); });
    e.pagesBtn.addEventListener('click', function () { togglePages(e); });
    e.dupBtn.addEventListener('click', function () { duplicate(e); });
    e.rmBtn.addEventListener('click', function () { removeEntry(e); });
    handle.addEventListener('pointerdown', function () { li.draggable = true; });
  }

  function selIdx(e) {
    var out = [];
    e.sel.forEach(function (on, i) { if (on) out.push(i); });
    return out;
  }

  function refreshCard(e, i) {
    var ok = e.status === 'ok';
    e.nameEl.textContent = e.name;
    e.metaEl.textContent = ok
      ? fmt(e.size) + ' \u00b7 ' + e.pageCount + (e.pageCount === 1 ? ' page' : ' pages') + ' \u00b7 ' + selIdx(e).length + ' selected'
      : fmt(e.size);
    e.statusEl.textContent = e.status === 'loading' ? 'Reading file...' : e.status === 'error' ? e.error : '';
    e.statusEl.className = 'mp-status' + (e.status === 'error' ? ' is-err' : '');
    e.li.classList.toggle('is-bad', e.status === 'error');
    e.rotBtn.textContent = 'Rotate 90\u00b0 (now ' + e.rot + '\u00b0)';
    e.rotBtn.setAttribute('aria-label', 'Rotate all pages of ' + e.name + ' by 90 degrees, currently ' + e.rot);
    e.pagesBtn.setAttribute('aria-label', (e.expanded ? 'Hide' : 'Choose') + ' pages of ' + e.name);
    e.thumb.style.transform = 'rotate(' + e.rot + 'deg)';
    e.rotBtn.disabled = e.pagesBtn.disabled = e.dupBtn.disabled = !ok;
    e.upBtn.disabled = i === 0;
    e.downBtn.disabled = i === entries.length - 1;
  }

  function refreshAll() {
    entries.forEach(function (e, i) {
      if (list.children[i] !== e.li) list.insertBefore(e.li, list.children[i] || null);
    });
    entries.forEach(refreshCard);
    updateSummary();
  }

  function move(e, d) {
    var i = entries.indexOf(e), j = i + d;
    if (j < 0 || j >= entries.length) return;
    entries[i] = entries[j]; entries[j] = e;
    refreshAll();
    var b = d < 0 ? e.upBtn : e.downBtn;
    (b.disabled ? (d < 0 ? e.downBtn : e.upBtn) : b).focus();
  }

  function removeEntry(e) {
    e.removed = true;
    entries.splice(entries.indexOf(e), 1);
    if (e.src && --e.src.refs <= 0) { e.src.dead = true; try { e.src.doc.destroy(); } catch (x) {} }
    e.li.querySelectorAll('.mp-page').forEach(function (n) { if (observer) observer.unobserve(n); lazy.delete(n); });
    e.li.remove();
    refreshAll();
    if (!entries.length) $('pick').focus();
  }

  function duplicate(e) {
    if (e.status !== 'ok') return;
    var c = { id: nextId++, name: e.name, size: e.size, src: e.src, pageCount: e.pageCount, sel: e.sel.slice(),
              rot: e.rot, status: 'ok', error: '', removed: false, expanded: false, gridBuilt: false };
    e.src.refs++;
    buildCard(c);
    entries.splice(entries.indexOf(e) + 1, 0, c);
    renderThumb(c.src, 1, c.thumb, 120);
    refreshAll();
    c.dupBtn.focus();
  }

  // ---- page picker ---------------------------------------------------------
  function togglePages(e) {
    e.expanded = !e.expanded;
    e.pagesEl.hidden = !e.expanded;
    e.pagesBtn.setAttribute('aria-expanded', String(e.expanded));
    e.pagesBtn.textContent = e.expanded ? 'Hide pages' : 'Choose pages';
    if (e.expanded && !e.gridBuilt) buildGrid(e);
    refreshCard(e, entries.indexOf(e));
  }

  function setAll(e, on) {
    e.sel.fill(on);
    syncChecks(e);
    refreshAll();
  }
  function syncChecks(e) {
    e.grid.querySelectorAll('input').forEach(function (cb, i) { cb.checked = !!e.sel[i]; });
  }

  function buildGrid(e) {
    e.gridBuilt = true;
    var bar = el('div', 'mp-pagebar');
    var all = btn('Select all'), none = btn('Select none');
    var range = el('input', 'pz-input');
    range.type = 'text'; range.placeholder = 'e.g. 1-3, 5, 8-10';
    range.setAttribute('aria-label', 'Page range for ' + e.name);
    var apply = btn('Apply');
    var pm = el('p', 'mp-pagemsg'); pm.setAttribute('aria-live', 'polite');
    bar.append(all, none, range, apply, pm);
    e.grid = el('div', 'mp-grid');
    e.pagesEl.append(bar, e.grid);

    all.addEventListener('click', function () { setAll(e, true); pm.textContent = ''; });
    none.addEventListener('click', function () { setAll(e, false); pm.textContent = ''; });
    apply.addEventListener('click', function () {
      var r = parseRange(range.value, e.pageCount);
      if (r.err) { pm.textContent = r.err; return; }
      e.sel = e.sel.map(function (_, i) { return r.set.has(i + 1); });
      syncChecks(e); refreshAll();
      pm.textContent = r.set.size + ' page(s) selected.' + (r.ignored.length ? ' Ignored out-of-range: ' + r.ignored.join(', ') + '.' : '');
    });
    range.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); apply.click(); } });

    for (var i = 1; i <= e.pageCount; i++) {
      var lab = el('label', 'mp-page');
      var cv = el('canvas'); cv.width = 90; cv.height = 117;
      var cb = el('input'); cb.type = 'checkbox'; cb.checked = !!e.sel[i - 1];
      cb.setAttribute('aria-label', 'Include page ' + i + ' of ' + e.name);
      lab.append(cv, cb, el('span', null, 'Page ' + i));
      e.grid.appendChild(lab);
      cb.addEventListener('change', (function (n, box) {
        return function () { e.sel[n - 1] = box.checked; refreshAll(); };
      })(i, cb));
      if (observer) { lazy.set(lab, { src: e.src, n: i, canvas: cv }); observer.observe(lab); }
      else if (i <= 12) renderThumb(e.src, i, cv, 90);
    }
  }

  function parseRange(txt, max) {
    var parts = txt.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return { err: 'Type pages like 1-3, 5, 8-10.' };
    var set = new Set(), ignored = [];
    for (var k = 0; k < parts.length; k++) {
      var m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(parts[k]);
      if (!m) return { err: '"' + parts[k] + '" is not a valid page or range. Use a format like 1-3, 5, 8-10.' };
      var a = +m[1], b = m[2] ? +m[2] : a;
      if (a > b) return { err: '"' + parts[k] + '" runs backwards. Write it as ' + b + '-' + a + '.' };
      if (a < 1 || b > max) ignored.push(parts[k]);
      for (var n = Math.max(a, 1); n <= Math.min(b, max); n++) set.add(n);
    }
    if (!set.size) return { err: 'None of those pages exist. This file has ' + max + ' page(s).' };
    return { set: set, ignored: ignored };
  }

  // ---- toolbar -------------------------------------------------------------
  $('pick').addEventListener('click', function () { fileInput.click(); });
  $('addMore').addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () {
    if (fileInput.files.length) addFiles(fileInput.files);
    fileInput.value = '';
  });
  $('sortAz').addEventListener('click', function () {
    entries.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }); });
    refreshAll();
  });
  $('reverse').addEventListener('click', function () { entries.reverse(); refreshAll(); });
  $('clearAll').addEventListener('click', function () { $('confirm').hidden = false; $('confirmNo').focus(); });
  $('confirmNo').addEventListener('click', function () { $('confirm').hidden = true; $('clearAll').focus(); });
  $('confirmYes').addEventListener('click', function () {
    entries.slice().forEach(removeEntry);
    $('confirm').hidden = true;
    say('');
  });

  // ---- drag and drop: files from the desktop -------------------------------
  ['dragenter', 'dragover'].forEach(function (t) {
    drop.addEventListener(t, function (ev) {
      if (ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types, 'Files') >= 0) {
        ev.preventDefault(); drop.classList.add('over');
      }
    });
  });
  ['dragleave', 'drop'].forEach(function (t) {
    drop.addEventListener(t, function () { drop.classList.remove('over'); });
  });
  drop.addEventListener('drop', function (ev) {
    ev.preventDefault();
    if (ev.dataTransfer.files.length) addFiles(ev.dataTransfer.files);
  });

  // ---- drag and drop: reordering cards -------------------------------------
  var dragEl = null;
  list.addEventListener('dragstart', function (ev) {
    var li = ev.target.closest && ev.target.closest('.mp-card');
    if (!li || !li.draggable || ev.target !== li) { ev.preventDefault(); return; }
    dragEl = li; li.classList.add('dragging');
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', '');
  });
  list.addEventListener('dragover', function (ev) {
    if (!dragEl) return;
    ev.preventDefault();
    var over = ev.target.closest('.mp-card');
    if (!over || over === dragEl) return;
    var r = over.getBoundingClientRect();
    list.insertBefore(dragEl, ev.clientY > r.top + r.height / 2 ? over.nextSibling : over);
  });
  list.addEventListener('dragend', function () {
    if (!dragEl) return;
    dragEl.draggable = false; dragEl.classList.remove('dragging');
    var order = Array.prototype.map.call(list.children, function (li) { return +li.dataset.id; });
    entries.sort(function (a, b) { return order.indexOf(a.id) - order.indexOf(b.id); });
    dragEl = null;
    refreshAll();
  });
  document.addEventListener('pointerup', function () {
    if (!dragEl) list.querySelectorAll('.mp-card[draggable="true"]').forEach(function (n) { n.draggable = false; });
  });

  // ---- options and summary -------------------------------------------------
  function mode() { return document.querySelector('input[name="order"]:checked').value; }
  function syncOpts() {
    var inter = mode() === 'inter';
    $('blank').disabled = inter;
    $('blankSizeWrap').hidden = inter || !$('blank').checked;
  }
  document.querySelectorAll('input[name="order"]').forEach(function (r) { r.addEventListener('change', syncOpts); });
  $('blank').addEventListener('change', syncOpts);

  function updateSummary() {
    var has = entries.length > 0;
    $('filesPanel').hidden = $('optsPanel').hidden = $('actionPanel').hidden = !has;
    var good = entries.filter(function (e) { return e.status === 'ok'; });
    var pages = 0, size = 0;
    good.forEach(function (e) { pages += selIdx(e).length; size += e.size; });
    $('summary').textContent = entries.length + (entries.length === 1 ? ' file' : ' files') +
      ' \u00b7 ' + pages + (pages === 1 ? ' page' : ' pages') + ' selected \u00b7 ' + fmt(size) + ' total';
    var big = size > 300 * 1048576 || pages > 1500;
    $('warn').hidden = !big;
    if (big) $('warn').textContent = 'That is a lot of data. Merging may be slow or run out of memory, but you can still try.';
    mergeBtn.disabled = busy || pages < 1;
    $('hint').textContent = good.length === 1 ? 'Add another PDF to merge. With one file, this just extracts the selected pages.' : '';
  }

  // ---- merge ---------------------------------------------------------------
  function cleanName(s) {
    s = (s || '').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
    s = s.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim().slice(0, 96);
    return (s || 'merged') + '.pdf';
  }
  function setBusy(b) {
    busy = b;
    work.disabled = b;
    cancelBtn.hidden = !b;
    $('progWrap').hidden = !b;
    mergeBtn.disabled = b;
  }
  function progress(text, pct) {
    $('progText').textContent = text;
    $('bar').value = pct;
  }
  function checkCancel() { if (cancelled) throw new Error('cancelled'); }

  cancelBtn.addEventListener('click', function () { cancelled = true; cancelBtn.disabled = true; });
  mergeBtn.addEventListener('click', runMerge);

  async function runMerge() {
    if (busy) return;
    var jobs = entries.filter(function (e) { return e.status === 'ok' && selIdx(e).length; });
    if (!jobs.length) return;
    setBusy(true); cancelled = false; cancelBtn.disabled = false; say('');
    var docs = new Map(), skipped = [], url = null;
    try {
      var P = PDFLib, out = await P.PDFDocument.create(), loaded = [];
      for (var i = 0; i < jobs.length; i++) {
        var e = jobs[i];
        progress('Reading file ' + (i + 1) + ' of ' + jobs.length + '...', 0);
        checkCancel();
        try {
          if (!docs.has(e.src)) docs.set(e.src, await P.PDFDocument.load(await e.src.file.arrayBuffer()));
          loaded.push(e);
        } catch (err) {
          e.status = 'error';
          e.error = /encrypt/i.test(err && err.message) ? 'Password-protected. This file was left out of the merge.' : 'Could not be merged (damaged file). It was left out.';
          skipped.push(e.name);
        }
        await tick();
      }
      if (!loaded.length) throw new Error('None of the files could be merged.');

      var plan = loaded.map(function (e) { return { e: e, doc: docs.get(e.src), idx: selIdx(e) }; });
      var total = plan.reduce(function (s, p) { return s + p.idx.length; }, 0), done = 0;

      var addPage = async function (it, pageIndex) {
        var pg = (await out.copyPages(it.doc, [pageIndex]))[0];
        if (it.e.rot) pg.setRotation(P.degrees((pg.getRotation().angle + it.e.rot) % 360));
        out.addPage(pg);
        done++;
        if (done % 5 === 0) { $('bar').value = done / total * 100; await tick(); checkCancel(); }
      };

      if (mode() === 'inter') {
        var rounds = Math.max.apply(null, plan.map(function (p) { return p.idx.length; }));
        for (var r = 0; r < rounds; r++) {
          progress('Interleaving round ' + (r + 1) + ' of ' + rounds + '...', done / total * 100);
          for (var q = 0; q < plan.length; q++) if (r < plan[q].idx.length) await addPage(plan[q], plan[q].idx[r]);
        }
      } else {
        for (var k = 0; k < plan.length; k++) {
          progress('Merging file ' + (k + 1) + ' of ' + plan.length + '...', done / total * 100);
          for (var n = 0; n < plan[k].idx.length; n++) await addPage(plan[k], plan[k].idx[n]);
          if ($('blank').checked && k < plan.length - 1) {
            var w = 595.28, h = 841.89;
            if ($('blankSize').value === 'prev') {
              var last = out.getPage(out.getPageCount() - 1), sz = last.getSize();
              w = sz.width; h = sz.height;
              if (last.getRotation().angle % 180 === 90) { var t = w; w = h; h = t; }
            }
            out.addPage([w, h]);
          }
        }
      }
      var title = $('docTitle').value.trim();
      if (title) out.setTitle(title);
      progress('Saving...', 100);
      checkCancel();
      var bytes = await out.save();
      var name = cleanName($('outName').value);
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      var a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      var u = url;
      setTimeout(function () { URL.revokeObjectURL(u); }, 10000);
      bytes = null; out = null;
      say('Done. ' + total + ' pages merged into ' + name + '.' +
        (skipped.length ? ' Left out because they could not be read: ' + skipped.join(', ') + '.' : ''),
        skipped.length ? 'warn' : 'ok');
    } catch (err) {
      say(err && err.message === 'cancelled' ? 'Merge cancelled. Nothing was downloaded.' : 'Merging failed: ' + (err && err.message ? err.message : 'unknown error') + '.',
        err && err.message === 'cancelled' ? '' : 'err');
    } finally {
      docs.clear();
      setBusy(false);
      refreshAll();
      mergeBtn.focus();
    }
  }

  syncOpts();
  updateSummary();
})();
