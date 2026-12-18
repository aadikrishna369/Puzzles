(function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024, MAX_PAGES = 300;
  var MAX_SIDE = 8192, MAX_AREA = 36e6; // safe canvas limits
  var PRESETS = {
    light: { mode: 'keep' },
    balanced: { mode: 'strong', dpi: 150, q: 0.75 },
    strong: { mode: 'strong', dpi: 110, q: 0.6 },
    extreme: { mode: 'strong', dpi: 72, q: 0.45 }
  };
  var ORDER = ['light', 'balanced', 'strong', 'extreme'];
  var NAMES = { light: 'Light', balanced: 'Balanced', strong: 'Strong', extreme: 'Extreme', custom: 'Custom' };

  var $ = function (id) { return document.getElementById(id); };
  var el = {};
  ['drop', 'pick', 'file', 'fileinfo', 'fname', 'fmeta', 'replace', 'remove', 'status', 'opts', 'presetName', 'warn', 'keepNote',
    'dpi', 'dpiVal', 'qual', 'qualVal', 'gray', 'strip', 'useTarget', 'targetWrap', 'target', 'run', 'cancel', 'bar', 'progress',
    'result', 'rMsg', 'newProject', 'est', 'adv', 'rOrig', 'rNew', 'rSaved', 'rPages', 'rSettings', 'pvOrig', 'pvNew', 'dl', 'stronger', 'again']
    .forEach(function (id) { el[id] = $(id); });
  var presetBtns = Array.prototype.slice.call(document.querySelectorAll('[data-preset]'));
  var modeRadios = Array.prototype.slice.call(document.querySelectorAll('input[name="mode"]'));

  var state = { token: 0, buf: null, name: 'document', size: 0, pages: 0, busy: false, estId: 0, result: null, preset: 'balanced' };

  var libsOk = typeof window.pdfjsLib !== 'undefined' && typeof window.PDFLib !== 'undefined';
  if (libsOk) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  } else {
    setStatus('The PDF libraries could not be loaded. Check your connection and reload the page.', 'err');
    el.pick.disabled = true; el.drop.classList.add('pc-locked');
  }

  function setStatus(m, k) { el.status.textContent = m || ''; el.status.className = 'pc-status' + (k ? ' ' + k : ''); }
  function fmt(b) { return b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }
  function safeName(n) { return n.replace(/\.pdf$/i, '').replace(/[^\w\-. ]+/g, '').trim().replace(/\s+/g, '-') || 'document'; }
  function mode() { return modeRadios.filter(function (r) { return r.checked; })[0].value; }

  /* ---------- loading ---------- */
  el.pick.addEventListener('click', function () { if (libsOk) el.file.click(); });
  el.replace.addEventListener('click', function () { el.file.click(); });
  el.remove.addEventListener('click', function () { reset(); setStatus(''); });
  el.drop.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && libsOk) { e.preventDefault(); el.file.click(); } });
  el.file.addEventListener('change', function () { var f = el.file.files && el.file.files[0]; el.file.value = ''; if (f) loadFile(f); });
  ['dragenter', 'dragover'].forEach(function (t) { el.drop.addEventListener(t, function (e) { e.preventDefault(); el.drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (t) { el.drop.addEventListener(t, function (e) { e.preventDefault(); el.drop.classList.remove('over'); }); });
  el.drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f && libsOk) loadFile(f); });

  function reset() {
    state.token++; state.estId++; clearTimeout(estTimer); el.est.textContent = ''; state.busy = false; state.buf = null; state.result = null; state.pages = 0;
    el.opts.hidden = true; el.result.hidden = true; el.fileinfo.hidden = true; el.drop.hidden = false;
    el.bar.hidden = true; el.cancel.hidden = true; el.progress.textContent = '';
    lock(false);
  }

  function openPdf(buf) { return window.pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise; }

  function loadFile(file) {
    reset();
    if (!libsOk) return;
    if (!(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) { setStatus('That is not a PDF file. Please choose a .pdf file.', 'err'); return; }
    var token = state.token, buf;
    setStatus('Reading PDF...');
    file.arrayBuffer().then(function (b) { if (token !== state.token) return; buf = b; return openPdf(b); })
      .then(function (pdf) {
        if (!pdf) return;
        if (token !== state.token) { pdf.destroy(); return; }
        var n = pdf.numPages; pdf.destroy();
        if (n < 1) { setStatus('This PDF has no pages.', 'err'); return; }
        state.buf = buf; state.size = file.size; state.pages = n; state.name = safeName(file.name);
        el.fname.textContent = file.name;
        el.fmeta.textContent = fmt(file.size) + ' \u00B7 ' + n + (n === 1 ? ' page' : ' pages');
        el.fileinfo.hidden = false; el.drop.hidden = true; el.opts.hidden = false;
        var w = [];
        if (file.size > MAX_BYTES) w.push('large file');
        if (n > MAX_PAGES) w.push('many pages');
        setStatus(w.length ? 'Heads up: this PDF has ' + w.join(' and ') + ', so it may take a while.' : '', w.length ? 'warn' : '');
        applyPreset('balanced');
      }).catch(function (err) {
        if (token !== state.token) return;
        setStatus(err && err.name === 'PasswordException'
          ? "This PDF is password-protected. Password-protected PDFs aren't supported."
          : 'This PDF could not be read. It may be corrupt or damaged.', 'err');
      });
  }

  /* ---------- options ---------- */
  function syncUI() {
    var keep = mode() === 'keep';
    el.warn.hidden = keep; el.keepNote.hidden = !keep;
    [el.dpi, el.qual, el.gray, el.useTarget].forEach(function (c) { c.disabled = keep || state.busy; });
    el.target.disabled = keep || state.busy || !el.useTarget.checked;
    el.targetWrap.hidden = keep || !el.useTarget.checked;
    el.dpiVal.textContent = el.dpi.value; el.qualVal.textContent = Number(el.qual.value).toFixed(2);
    el.presetName.textContent = NAMES[state.preset];
    presetBtns.forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.preset === state.preset)); });
    scheduleEstimate();
  }
  function applyPreset(name) {
    var p = PRESETS[name]; state.preset = name;
    modeRadios.forEach(function (r) { r.checked = r.value === p.mode; });
    if (p.dpi) { el.dpi.value = p.dpi; el.qual.value = p.q; }
    el.gray.checked = false; if (p.mode === 'keep') el.useTarget.checked = false;
    syncUI();
  }
  function custom() { state.preset = 'custom'; syncUI(); }
  presetBtns.forEach(function (b) { b.addEventListener('click', function () { applyPreset(b.dataset.preset); }); });
  modeRadios.forEach(function (r) { r.addEventListener('change', custom); });
  [el.dpi, el.qual, el.gray].forEach(function (c) { c.addEventListener('input', custom); });
  el.useTarget.addEventListener('change', syncUI);
  el.strip.addEventListener('change', syncUI);

  function lock(on) {
    [el.run, el.replace, el.remove, el.strip, el.again, el.stronger, el.dl].forEach(function (c) { c.disabled = on; });
    modeRadios.forEach(function (r) { r.disabled = on; });
    presetBtns.forEach(function (b) { b.disabled = on; });
    syncUI();
  }
  function settings() {
    var t = parseFloat(el.target.value);
    return { mode: mode(), dpi: +el.dpi.value, q: +el.qual.value, gray: el.gray.checked, strip: el.strip.checked,
      target: (mode() === 'strong' && el.useTarget.checked && t > 0) ? t * 1048576 : 0 };
  }
  function describe(s) {
    var meta = s.strip ? 'document info removed' : 'document info kept';
    return s.mode === 'keep' ? 'Keep text (light), ' + meta
      : 'Strong, ' + s.dpi + ' DPI, JPEG ' + s.q.toFixed(2) + (s.gray ? ', grayscale' : '') + ', ' + meta;
  }
  function attempts(s) {
    if (!s.target) return [s];
    var steps = [[1, 0], [0.85, 0.08], [0.7, 0.15], [0.55, 0.2], [0.4, 0.25]], out = [];
    steps.forEach(function (st) {
      var a = Object.assign({}, s, { dpi: Math.max(72, Math.round(s.dpi * st[0])), q: Math.max(0.3, Math.round((s.q - st[1]) * 100) / 100) });
      var last = out[out.length - 1];
      if (!last || last.dpi !== a.dpi || last.q !== a.q) out.push(a);
    });
    return out;
  }

  /* ---------- compression ---------- */
  function chk(token) { if (token !== state.token) throw new Error('cancelled'); }
  function toBlob(c, type, q) { return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, type, q); }); }

  async function keepText(s, token) {
    var doc = await window.PDFLib.PDFDocument.load(state.buf, { updateMetadata: false });
    chk(token);
    if (s.strip) {
      try { var c = doc.context; if (c.trailerInfo.Info) { c.delete(c.trailerInfo.Info); c.trailerInfo.Info = undefined; } } catch (e) { /* ignore */ }
    }
    var bytes = await doc.save({ useObjectStreams: true });
    return { blob: new Blob([bytes], { type: 'application/pdf' }), capped: 0 };
  }

  // Renders one page to a JPEG at the chosen settings (shared by compress + estimate)
  async function pageJpeg(page, s) {
    var base = page.getViewport({ scale: 1 }), sc = s.dpi / 72, capped = 0; // viewport already includes rotation
    if (Math.max(base.width, base.height) * sc > MAX_SIDE || base.width * base.height * sc * sc > MAX_AREA) {
      sc = Math.min(MAX_SIDE / Math.max(base.width, base.height), Math.sqrt(MAX_AREA / (base.width * base.height)));
      capped = 1;
    }
    var vp = page.getViewport({ scale: sc }), cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.floor(vp.width)); cv.height = Math.max(1, Math.floor(vp.height));
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    if (s.gray) {
      var d = ctx.getImageData(0, 0, cv.width, cv.height), px = d.data;
      for (var k = 0; k < px.length; k += 4) { var g = (px[k] * 0.299 + px[k + 1] * 0.587 + px[k + 2] * 0.114) | 0; px[k] = px[k + 1] = px[k + 2] = g; }
      ctx.putImageData(d, 0, 0);
    }
    var blob = await toBlob(cv, 'image/jpeg', s.q);
    cv.width = 0; cv.height = 0; page.cleanup();
    return { blob: blob, base: base, capped: capped };
  }

  async function strong(s, token, prefix) {
    var src = await openPdf(state.buf), capped = 0;
    try {
      var out = await window.PDFLib.PDFDocument.create({ updateMetadata: false });
      if (!s.strip) {
        try {
          var i = (await src.getMetadata()).info || {};
          if (i.Title) out.setTitle(i.Title); if (i.Author) out.setAuthor(i.Author); if (i.Subject) out.setSubject(i.Subject);
        } catch (e) { /* ignore */ }
      }
      for (var p = 1; p <= src.numPages; p++) {
        chk(token);
        el.progress.textContent = prefix + 'Compressing page ' + p + ' of ' + src.numPages + '...';
        el.bar.value = (p - 1) / src.numPages;
        var r = await pageJpeg(await src.getPage(p), s);
        capped += r.capped;
        var img = await out.embedJpg(await r.blob.arrayBuffer());
        out.addPage([r.base.width, r.base.height]).drawImage(img, { x: 0, y: 0, width: r.base.width, height: r.base.height });
      }
      chk(token);
      var bytes = await out.save({ useObjectStreams: true });
      return { blob: new Blob([bytes], { type: 'application/pdf' }), capped: capped };
    } finally { src.destroy(); }
  }

  /* ---------- size estimate (renders up to 3 sample pages) ---------- */
  var estTimer;
  function scheduleEstimate() {
    clearTimeout(estTimer);
    var id = ++state.estId;
    if (!state.buf || state.busy) return;
    var s = settings();
    if (s.mode === 'keep') { el.est.textContent = 'Estimated size: Light usually saves little. The exact size is shown after compressing.'; return; }
    el.est.textContent = 'Estimating size...';
    estTimer = setTimeout(function () { estimate(s, id, state.token); }, 400);
  }
  async function estimate(s, id, token) {
    var src;
    try {
      src = await openPdf(state.buf);
      var n = src.numPages, k = Math.min(3, n), sum = 0;
      for (var i = 0; i < k; i++) {
        if (id !== state.estId || token !== state.token || state.busy) return;
        var pg = k === 1 ? 1 : 1 + Math.round(i * (n - 1) / (k - 1));
        sum += (await pageJpeg(await src.getPage(pg), s)).blob.size;
      }
      if (id !== state.estId || token !== state.token) return;
      var est = sum / k * n + 1500 + n * 300;
      el.est.textContent = est >= state.size
        ? 'Estimated size: about ' + fmt(est) + ', no smaller than the original. Try a stronger level.'
        : 'Estimated size: about ' + fmt(est) + ' (roughly ' + Math.round((1 - est / state.size) * 100) + '% smaller, from sample pages). Exact size after compressing.';
    } catch (e) {
      if (id === state.estId) el.est.textContent = '';
    } finally { if (src) src.destroy(); }
  }

  el.run.addEventListener('click', async function () {
    if (state.busy || !state.buf) return;
    var token = ++state.token, s = settings(), list = attempts(s), best = null, used = null, capped = 0, hit = 0;
    state.busy = true; state.estId++; state.result = null; el.result.hidden = true;
    el.bar.hidden = false; el.bar.value = 0; el.cancel.hidden = false; el.progress.className = 'pc-status';
    lock(true);
    try {
      for (var i = 0; i < list.length; i++) {
        chk(token);
        var prefix = list.length > 1 ? 'Attempt ' + (i + 1) + ' of ' + list.length + ': ' : '';
        el.progress.textContent = prefix + 'Starting...';
        var r = list[i].mode === 'keep' ? await keepText(list[i], token) : await strong(list[i], token, prefix);
        capped = Math.max(capped, r.capped);
        if (!best || r.blob.size < best.blob.size) { best = r; used = list[i]; }
        if (s.target && best.blob.size <= s.target) { hit = i + 1; break; }
      }
      chk(token);
      showResult(best.blob, used, s, capped, hit, list.length);
    } catch (e) {
      if (token !== state.token) return;
      el.progress.textContent = 'Something went wrong while compressing. Try different settings or a smaller PDF.';
      el.progress.className = 'pc-status err';
    } finally {
      if (token === state.token) { state.busy = false; el.bar.hidden = true; el.cancel.hidden = true; lock(false); }
    }
  });

  el.cancel.addEventListener('click', function () {
    state.token++; state.busy = false; el.bar.hidden = true; el.cancel.hidden = true;
    el.progress.textContent = 'Cancelled.'; el.progress.className = 'pc-status'; lock(false);
  });

  /* ---------- result ---------- */
  async function renderFirst(buf, canvas, token) {
    var pdf = await openPdf(buf);
    try {
      var page = await pdf.getPage(1), base = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: Math.min(2, 360 / base.width) });
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } finally { pdf.destroy(); }
  }

  async function showResult(blob, used, asked, capped, hit, total) {
    var token = state.token, bigger = blob.size >= state.size;
    state.result = { blob: blob };
    var pct = (1 - blob.size / state.size) * 100;
    el.rOrig.textContent = fmt(state.size); el.rNew.textContent = fmt(blob.size);
    el.rSaved.textContent = bigger ? 'None' : pct.toFixed(1) + '%';
    el.rPages.textContent = state.pages; el.rSettings.textContent = describe(used);
    var msg = [], good = !bigger;
    if (bigger) {
      msg.push('The result is ' + (blob.size > state.size ? 'larger than' : 'no smaller than') + ' the original, so nothing was saved. This is common for PDFs that are already optimised.');
    } else if (asked.target) {
      msg.push(hit ? 'Reached your target size on attempt ' + hit + '.'
        : 'Could not get under ' + fmt(asked.target) + ' after ' + total + (total === 1 ? ' attempt' : ' attempts') + '. This is the smallest result.');
    } else { msg.push('Compressed: ' + pct.toFixed(1) + '% smaller.'); }
    if (capped) msg.push(capped + (capped === 1 ? ' page was' : ' pages were') + ' rendered at a lower resolution to stay within safe canvas limits.');
    el.rMsg.textContent = msg.join(' ');
    el.rMsg.className = 'pc-msg ' + (good ? 'good' : 'bad');
    el.dl.hidden = false; el.stronger.hidden = !bigger;
    el.result.hidden = false; el.progress.textContent = '';
    try {
      await renderFirst(state.buf, el.pvOrig, token);
      if (token !== state.token) return;
      await renderFirst(await blob.arrayBuffer(), el.pvNew, token);
    } catch (e) { /* previews are optional */ }
    if (token === state.token) el.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function download() {
    if (!state.result) return;
    var url = URL.createObjectURL(state.result.blob), a = document.createElement('a');
    a.href = url; a.download = state.name + '-compressed.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  el.dl.addEventListener('click', download);
  el.newProject.addEventListener('click', function () {
    reset(); setStatus('');
    el.strip.checked = true; el.useTarget.checked = false; el.adv.open = false;
    applyPreset('balanced');
  });
  el.again.addEventListener('click', function () { el.result.hidden = true; state.result = null; el.opts.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.run.focus(); });
  el.stronger.addEventListener('click', function () {
    var i = ORDER.indexOf(state.preset), next;
    if (i < 0) next = mode() === 'keep' ? 'balanced' : 'extreme'; else next = ORDER[Math.min(i + 1, 3)];
    applyPreset(next);
    if (next === 'extreme') { el.gray.checked = true; syncUI(); }
    el.result.hidden = true; state.result = null; el.opts.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.run.focus();
  });
})();
