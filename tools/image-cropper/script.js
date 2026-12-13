(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {
    drop: $('drop'), pick: $('pick'), file: $('file'), msg: $('msg'), work: $('work'),
    stage: $('stage'), cv: $('cv'), hint: $('hint'), ratio: $('ratio'), ratioField: $('ratioField'),
    precise: $('preciseField'), px: $('px'), py: $('py'), pw: $('pw'), ph: $('ph'),
    poly: $('polyTools'), closeBtn: $('closeBtn'), undoBtn: $('undoBtn'), clearBtn: $('clearBtn'),
    fmt: $('fmt'), qField: $('qField'), quality: $('quality'), qVal: $('qVal'),
    cropBtn: $('cropBtn'), result: $('result'), preview: $('preview'), info: $('info'),
    dl: $('dl'), fs: $('fs')
  };
  const ctx = el.cv.getContext('2d');
  const MAX_PIXELS = 120e6;
  const FORMATS = {
    png: { type: 'image/png', ext: 'png' },
    jpg: { type: 'image/jpeg', ext: 'jpg', lossy: true },
    jpeg: { type: 'image/jpeg', ext: 'jpeg', lossy: true },
    webp: { type: 'image/webp', ext: 'webp', lossy: true }
  };
  const HINTS = {
    rect: 'Drag on the image to draw a box. Drag the box to move it or its handles to resize. Arrow keys nudge it.',
    circle: 'Drag on the image to draw a circle. Drag it to move it or its handles to resize.',
    poly: 'Click to add points. Click the first point or press "Close shape" to finish. Drag points to adjust.',
    free: 'Press and hold on the image, then draw around the area. Release to finish.',
    precise: 'Type the start X, start Y, width and height in pixels (you can still drag on the image too).'
  };

  const S = {
    img: null, name: 'image', W: 0, H: 0, mode: 'rect',
    rect: null, pts: [], closed: false, hover: null, drag: null,
    view: { s: 1, ox: 0, oy: 0, dpr: 1, cw: 0, ch: 0 }, url: null, fake: false
  };

  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const isRectMode = () => S.mode === 'rect' || S.mode === 'circle' || S.mode === 'precise';

  function say(text, type) {
    el.msg.textContent = text || '';
    if (type) el.msg.dataset.type = type; else delete el.msg.dataset.type;
  }

  /* ---------- Loading images ---------- */
  function loadFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { say('That file is not an image. Please choose a PNG, JPG, WebP, GIF, BMP or AVIF file.', 'err'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) { URL.revokeObjectURL(url); say('This image has no readable size. Try another file.', 'err'); return; }
      if (w * h > MAX_PIXELS) { URL.revokeObjectURL(url); say('This image is too large (over 120 megapixels) for your browser to crop safely.', 'err'); return; }
      S.img = img; S.W = w; S.H = h;
      S.name = (file.name || 'pasted-image').replace(/\.[^.]+$/, '') || 'image';
      S.pts = []; S.closed = false; S.drag = null;
      const m = 0.1;
      S.rect = { x: w * m, y: h * m, w: w * (1 - 2 * m), h: h * (1 - 2 * m) };
      el.result.hidden = true;
      el.work.hidden = false;
      say('Loaded ' + w + ' x ' + h + ' px image.', 'ok');
      setMode('rect');
    };
    img.onerror = () => { URL.revokeObjectURL(url); say('Could not read that image. It may be damaged or in an unsupported format.', 'err'); };
    img.src = url;
  }

  el.drop.addEventListener('click', () => el.file.click());
  el.drop.addEventListener('keydown', (e) => {
    if (e.target === el.drop && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); el.file.click(); }
  });
  el.file.addEventListener('change', () => { loadFile(el.file.files[0]); el.file.value = ''; });
  document.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('is-over'); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) el.drop.classList.remove('is-over'); });
  document.addEventListener('drop', (e) => {
    e.preventDefault(); el.drop.classList.remove('is-over');
    if (e.dataTransfer && e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
  });
  document.addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (it.kind === 'file' && /^image\//.test(it.type)) { loadFile(it.getAsFile()); e.preventDefault(); return; }
    }
  });

  /* ---------- Layout and drawing ---------- */
  function fit() {
    if (!S.img) return;
    const v = S.view, dpr = window.devicePixelRatio || 1;
    v.dpr = dpr; v.cw = el.stage.clientWidth; v.ch = el.stage.clientHeight;
    if (!v.cw || !v.ch) return;
    el.cv.width = Math.round(v.cw * dpr); el.cv.height = Math.round(v.ch * dpr);
    v.s = Math.min(v.cw / S.W, v.ch / S.H);
    v.ox = (v.cw - S.W * v.s) / 2; v.oy = (v.ch - S.H * v.s) / 2;
  }

  function shapeExists() {
    return isRectMode() ? !!S.rect && S.rect.w > 0 && S.rect.h > 0 : S.closed && S.pts.length >= 3;
  }

  // Adds the current shape to path `c`; `sp` maps image coords to the target coords
  function tracePath(c, sp, forceClose) {
    if (isRectMode()) {
      const r = S.rect, a = sp([r.x, r.y]), b = sp([r.x + r.w, r.y + r.h]);
      const w = b[0] - a[0], h = b[1] - a[1];
      if (S.mode === 'circle') c.ellipse(a[0] + w / 2, a[1] + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else c.rect(a[0], a[1], w, h);
    } else {
      S.pts.forEach((p, i) => { const q = sp(p); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); });
      if (S.closed || forceClose) c.closePath();
    }
  }

  function handleList() {
    if (!S.rect || !isRectMode()) return [];
    const r = S.rect, x2 = r.x + r.w, y2 = r.y + r.h, mx = r.x + r.w / 2, my = r.y + r.h / 2;
    const list = [{ n: 'nw', x: r.x, y: r.y }, { n: 'ne', x: x2, y: r.y }, { n: 'sw', x: r.x, y: y2 }, { n: 'se', x: x2, y: y2 }];
    if (!currentRatio()) list.push({ n: 'n', x: mx, y: r.y }, { n: 's', x: mx, y: y2 }, { n: 'w', x: r.x, y: my }, { n: 'e', x: x2, y: my });
    return list;
  }

  function draw() {
    if (!S.img || !S.view.cw) return;
    const v = S.view, cs = getComputedStyle(document.documentElement);
    const col = (n) => cs.getPropertyValue(n).trim();
    const sp = (p) => [v.ox + p[0] * v.s, v.oy + p[1] * v.s];
    ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    ctx.clearRect(0, 0, v.cw, v.ch);
    ctx.drawImage(S.img, v.ox, v.oy, S.W * v.s, S.H * v.s);

    if (shapeExists()) {
      ctx.save();
      ctx.globalAlpha = 0.6; ctx.fillStyle = col('--bg');
      ctx.beginPath(); ctx.rect(v.ox, v.oy, S.W * v.s, S.H * v.s); tracePath(ctx, sp, true);
      ctx.fill('evenodd');
      ctx.restore();
    }
    ctx.strokeStyle = col('--pop'); ctx.lineWidth = 2; ctx.lineJoin = 'round';
    if (isRectMode()) {
      if (S.rect) { ctx.beginPath(); tracePath(ctx, sp); ctx.stroke(); }
      ctx.fillStyle = col('--pop'); ctx.strokeStyle = col('--bg'); ctx.lineWidth = 1.5;
      handleList().forEach((h) => { const q = sp([h.x, h.y]); ctx.beginPath(); ctx.rect(q[0] - 5, q[1] - 5, 10, 10); ctx.fill(); ctx.stroke(); });
    } else if (S.pts.length) {
      ctx.beginPath(); tracePath(ctx, sp);
      if (!S.closed && S.mode === 'poly' && S.hover) { const q = sp(S.hover); ctx.lineTo(q[0], q[1]); }
      ctx.stroke();
      if (S.mode === 'poly') {
        ctx.fillStyle = col('--pop'); ctx.strokeStyle = col('--bg'); ctx.lineWidth = 1.5;
        S.pts.forEach((p, i) => { const q = sp(p); ctx.beginPath(); ctx.arc(q[0], q[1], i === 0 ? 7 : 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); });
      }
    }
  }

  /* ---------- Rectangle logic ---------- */
  function currentRatio() {
    if (S.mode === 'circle') return 1;
    if (S.mode !== 'rect') return 0;
    const v = el.ratio.value;
    if (v === 'free') return 0;
    if (v === 'orig') return S.W / S.H;
    const p = v.split(':').map(Number);
    return p[0] / p[1];
  }

  // Build a rect from a fixed corner and a moving corner, honouring ratio and image bounds
  function fromAnchor(fx, fy, mx, my) {
    const r = currentRatio(), dx = mx >= fx ? 1 : -1, dy = my >= fy ? 1 : -1;
    let w = Math.abs(mx - fx), h = Math.abs(my - fy);
    const maxW = dx > 0 ? S.W - fx : fx, maxH = dy > 0 ? S.H - fy : fy;
    if (r) {
      if (w / Math.max(h, 1e-6) > r) h = w / r; else w = h * r;
      const k = Math.min(1, maxW / w, maxH / h);
      w *= k; h *= k;
    } else { w = Math.min(w, maxW); h = Math.min(h, maxH); }
    S.rect = { x: dx > 0 ? fx : fx - w, y: dy > 0 ? fy : fy - h, w: w, h: h };
  }

  function syncInputs() {
    if (!S.rect) return;
    el.px.value = Math.round(S.rect.x); el.py.value = Math.round(S.rect.y);
    el.pw.value = Math.round(S.rect.w); el.ph.value = Math.round(S.rect.h);
  }

  /* ---------- Pointer handling ---------- */
  function cssPos(e) { const r = el.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  function toImg(e) {
    const c = cssPos(e), v = S.view;
    return { x: clamp((c[0] - v.ox) / v.s, 0, S.W), y: clamp((c[1] - v.oy) / v.s, 0, S.H) };
  }
  function near(e, ix, iy, rad) {
    const c = cssPos(e), v = S.view;
    return Math.hypot(c[0] - (v.ox + ix * v.s), c[1] - (v.oy + iy * v.s)) <= rad;
  }
  function hitHandle(e) { const l = handleList(); for (const h of l) if (near(e, h.x, h.y, 13)) return h.n; return null; }
  function hitPoint(e) { for (let i = 0; i < S.pts.length; i++) if (near(e, S.pts[i][0], S.pts[i][1], 11)) return i; return -1; }
  function inside(p) { const r = S.rect; return r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; }

  const CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

  el.cv.addEventListener('pointerdown', (e) => {
    if (!S.img || e.button > 0) return;
    el.cv.setPointerCapture(e.pointerId);
    el.cv.focus({ preventScroll: true });
    const p = toImg(e);
    if (isRectMode()) {
      const n = hitHandle(e), r = S.rect;
      if (n) {
        const o = Object.assign({}, r);
        const fixed = { nw: [r.x + r.w, r.y + r.h], ne: [r.x, r.y + r.h], sw: [r.x + r.w, r.y], se: [r.x, r.y] }[n];
        S.drag = { type: 'resize', n: n, fixed: fixed, o: o };
      } else if (inside(p)) S.drag = { type: 'move', dx: p.x - r.x, dy: p.y - r.y };
      else { S.drag = { type: 'new', fx: p.x, fy: p.y, prev: r }; S.rect = { x: p.x, y: p.y, w: 0, h: 0 }; }
    } else if (S.mode === 'poly') {
      const i = hitPoint(e);
      if (i === 0 && !S.closed && S.pts.length >= 3) S.closed = true;
      else if (i >= 0) S.drag = { type: 'pt', i: i };
      else if (!S.closed) S.pts.push([p.x, p.y]);
    } else {
      S.pts = [[p.x, p.y]]; S.closed = false; S.drag = { type: 'free' };
    }
    updateUi(); draw();
  });

  el.cv.addEventListener('pointermove', (e) => {
    if (!S.img) return;
    const p = toImg(e), d = S.drag;
    if (!d) {
      if (isRectMode()) { const n = hitHandle(e); el.cv.style.cursor = n ? CURSORS[n] : inside(p) ? 'move' : 'crosshair'; }
      else if (S.mode === 'poly') { el.cv.style.cursor = hitPoint(e) >= 0 ? 'pointer' : 'crosshair'; S.hover = [p.x, p.y]; draw(); }
      else el.cv.style.cursor = 'crosshair';
      return;
    }
    if (d.type === 'new') fromAnchor(d.fx, d.fy, p.x, p.y);
    else if (d.type === 'move') {
      const r = S.rect;
      r.x = clamp(p.x - d.dx, 0, S.W - r.w); r.y = clamp(p.y - d.dy, 0, S.H - r.h);
    } else if (d.type === 'resize') {
      if (d.n.length === 2) fromAnchor(d.fixed[0], d.fixed[1], p.x, p.y);
      else {
        const o = d.o, x2 = o.x + o.w, y2 = o.y + o.h, r = { x: o.x, y: o.y, w: o.w, h: o.h };
        if (d.n === 'n') { r.y = clamp(p.y, 0, y2 - 1); r.h = y2 - r.y; }
        if (d.n === 's') { r.h = clamp(p.y, o.y + 1, S.H) - o.y; }
        if (d.n === 'w') { r.x = clamp(p.x, 0, x2 - 1); r.w = x2 - r.x; }
        if (d.n === 'e') { r.w = clamp(p.x, o.x + 1, S.W) - o.x; }
        S.rect = r;
      }
    } else if (d.type === 'pt') S.pts[d.i] = [p.x, p.y];
    else if (d.type === 'free') {
      const last = S.pts[S.pts.length - 1];
      if (Math.hypot(p.x - last[0], p.y - last[1]) * S.view.s > 3) S.pts.push([p.x, p.y]);
    }
    if (isRectMode()) syncInputs();
    draw();
  });

  function endDrag() {
    const d = S.drag; S.drag = null;
    if (!d) return;
    if (d.type === 'new' && (S.rect.w < 2 || S.rect.h < 2)) S.rect = d.prev;
    if (d.type === 'free') { if (S.pts.length < 3) S.pts = []; else S.closed = true; }
    syncInputs(); updateUi(); draw();
  }
  el.cv.addEventListener('pointerup', endDrag);
  el.cv.addEventListener('pointercancel', endDrag);
  el.cv.addEventListener('pointerleave', () => { if (!S.drag && S.hover) { S.hover = null; draw(); } });

  el.cv.addEventListener('keydown', (e) => {
    if (isRectMode() && S.rect && e.key.indexOf('Arrow') === 0) {
      const st = e.shiftKey ? 10 : 1, r = S.rect;
      if (e.key === 'ArrowLeft') r.x -= st; if (e.key === 'ArrowRight') r.x += st;
      if (e.key === 'ArrowUp') r.y -= st; if (e.key === 'ArrowDown') r.y += st;
      r.x = clamp(r.x, 0, S.W - r.w); r.y = clamp(r.y, 0, S.H - r.h);
      syncInputs(); draw(); e.preventDefault();
    } else if (S.mode === 'poly' && (e.key === 'Backspace' || e.key === 'Delete')) { undo(); e.preventDefault(); }
    else if (S.mode === 'poly' && e.key === 'Enter') { closeShape(); e.preventDefault(); }
  });

  /* ---------- Modes and controls ---------- */
  function setMode(m) {
    S.mode = m; S.drag = null; S.hover = null;
    document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    if (isRectMode()) {
      if (!S.rect) S.rect = { x: S.W * 0.1, y: S.H * 0.1, w: S.W * 0.8, h: S.H * 0.8 };
      if (currentRatio()) fromAnchor(S.rect.x, S.rect.y, S.rect.x + S.rect.w, S.rect.y + S.rect.h);
      syncInputs();
    } else { S.pts = []; S.closed = false; }
    updateUi(); fit(); draw();
  }
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  function updateUi() {
    el.ratioField.hidden = S.mode !== 'rect';
    el.precise.hidden = S.mode !== 'precise';
    el.poly.hidden = S.mode !== 'poly' && S.mode !== 'free';
    el.closeBtn.hidden = el.undoBtn.hidden = S.mode !== 'poly';
    el.closeBtn.disabled = S.closed || S.pts.length < 3;
    el.undoBtn.disabled = !S.pts.length;
    el.clearBtn.disabled = !S.pts.length;
    el.hint.textContent = HINTS[S.mode];
  }

  function closeShape() { if (S.mode === 'poly' && S.pts.length >= 3) { S.closed = true; updateUi(); draw(); } }
  function undo() { if (S.pts.length) { S.pts.pop(); S.closed = false; updateUi(); draw(); } }
  el.closeBtn.addEventListener('click', closeShape);
  el.undoBtn.addEventListener('click', undo);
  el.clearBtn.addEventListener('click', () => { S.pts = []; S.closed = false; updateUi(); draw(); });

  el.ratio.addEventListener('change', () => {
    if (S.rect && currentRatio()) fromAnchor(S.rect.x, S.rect.y, S.rect.x + S.rect.w, S.rect.y + S.rect.h);
    syncInputs(); draw();
  });

  // Precise inputs: update live, tidy the fields once editing is done
  function readPrecise() {
    const n = (i) => parseInt(i.value, 10);
    if ([el.px, el.py, el.pw, el.ph].some((i) => isNaN(n(i)))) return;
    const x = clamp(n(el.px), 0, S.W - 1), y = clamp(n(el.py), 0, S.H - 1);
    S.rect = { x: x, y: y, w: clamp(n(el.pw), 1, S.W - x), h: clamp(n(el.ph), 1, S.H - y) };
    draw();
  }
  [el.px, el.py, el.pw, el.ph].forEach((i) => {
    i.addEventListener('input', readPrecise);
    i.addEventListener('change', () => { readPrecise(); syncInputs(); });
  });

  /* ---------- Output ---------- */
  function bounds() {
    if (!shapeExists()) return null;
    let x1, y1, x2, y2;
    if (isRectMode()) { x1 = S.rect.x; y1 = S.rect.y; x2 = x1 + S.rect.w; y2 = y1 + S.rect.h; }
    else {
      x1 = Math.min.apply(null, S.pts.map((p) => p[0])); x2 = Math.max.apply(null, S.pts.map((p) => p[0]));
      y1 = Math.min.apply(null, S.pts.map((p) => p[1])); y2 = Math.max.apply(null, S.pts.map((p) => p[1]));
    }
    x1 = clamp(Math.floor(x1), 0, S.W - 1); y1 = clamp(Math.floor(y1), 0, S.H - 1);
    x2 = clamp(Math.ceil(x2), x1 + 1, S.W); y2 = clamp(Math.ceil(y2), y1 + 1, S.H);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  function build(type) {
    const bb = bounds();
    if (!bb) return null;
    const c = document.createElement('canvas');
    c.width = bb.w; c.height = bb.h;
    const g = c.getContext('2d');
    // JPEG cannot store transparency, so fill with plain white behind shaped crops
    if (type === 'image/jpeg') { g.fillStyle = 'white'; g.fillRect(0, 0, bb.w, bb.h); }
    if (S.mode !== 'rect' && S.mode !== 'precise') { g.beginPath(); tracePath(g, (p) => [p[0] - bb.x, p[1] - bb.y]); g.clip(); }
    g.drawImage(S.img, -bb.x, -bb.y);
    return c;
  }

  const fmtSize = (b) => (b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB');

  function crop() {
    if (!shapeExists()) { say(isRectMode() ? 'Draw a selection on the image first.' : 'Finish your shape first (close the polygon or draw an outline).', 'warn'); return; }
    const f = FORMATS[el.fmt.value];
    let c;
    try { c = build(f.type); } catch (err) { say('Could not crop this image. Try a smaller selection.', 'err'); return; }
    c.toBlob((b) => {
      if (!b) { say('Your browser could not create the file. Try another format or a smaller area.', 'err'); return; }
      let ext = f.ext, note = '';
      if (b.type !== f.type) { ext = 'png'; note = ' Your browser does not support ' + el.fmt.value.toUpperCase() + ' export, so PNG was used instead.'; }
      if (S.url) URL.revokeObjectURL(S.url);
      S.url = URL.createObjectURL(b);
      el.preview.src = S.url;
      el.dl.href = S.url; el.dl.download = S.name + '-cropped.' + ext;
      el.info.textContent = c.width + ' x ' + c.height + ' px, ' + fmtSize(b.size) + ', ' + ext.toUpperCase() + '.' + note;
      el.result.hidden = false;
      say(note ? note.trim() : 'Cropped. Download your image below.', note ? 'warn' : 'ok');
      el.result.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }, f.type, f.lossy ? Number(el.quality.value) / 100 : undefined);
  }
  el.cropBtn.addEventListener('click', crop);

  function syncFmt() { el.qField.hidden = !FORMATS[el.fmt.value].lossy; }
  el.fmt.addEventListener('change', syncFmt);
  el.quality.addEventListener('input', () => { el.qVal.textContent = el.quality.value; });
  syncFmt();

  /* ---------- Fullscreen ---------- */
  function isFs() { return !!document.fullscreenElement || S.fake; }
  function refreshFs() {
    el.fs.textContent = isFs() ? 'Exit fullscreen' : 'Work in fullscreen';
    el.fs.setAttribute('aria-pressed', String(isFs()));
    el.work.classList.toggle('ic-fake-fs', S.fake);
    setTimeout(() => { fit(); draw(); }, 50);
  }
  el.fs.addEventListener('click', () => {
    if (S.fake) { S.fake = false; refreshFs(); return; }
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    if (el.work.requestFullscreen) el.work.requestFullscreen().catch(() => { S.fake = true; refreshFs(); });
    else { S.fake = true; refreshFs(); } // e.g. iPhone Safari: fall back to a full-window view
  });
  document.addEventListener('fullscreenchange', refreshFs);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.fake) { S.fake = false; refreshFs(); } });

  /* ---------- Resize and theme changes ---------- */
  if ('ResizeObserver' in window) new ResizeObserver(() => { fit(); draw(); }).observe(el.stage);
  else window.addEventListener('resize', () => { fit(); draw(); });
  new MutationObserver(draw).observe(document.documentElement, { attributes: true });
})();
