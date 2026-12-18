(function () {
  'use strict';

  /* Document Scanner
     Shoot first, process later: the shutter only stores the photo and queues
     the page. Corner detection, perspective warp and filters run one page at
     a time in a background queue while the camera stays live. */

  var $ = function (id) { return document.getElementById(id); };

  var els = {
    stepBtns: Array.prototype.slice.call(document.querySelectorAll('[data-step-btn]')),
    panels: [$('ds-step-1'), $('ds-step-2'), $('ds-step-3')],
    video: $('ds-video'),
    placeholder: $('ds-placeholder'),
    openCamera: $('ds-open-camera'),
    captureStatus: $('ds-capture-status'),
    cameraTools: $('ds-camera-tools'),
    switchCamera: $('ds-switch-camera'),
    torch: $('ds-torch'),
    grid: $('ds-grid'),
    gridToggle: $('ds-grid-toggle'),
    zoomWrap: $('ds-zoom-wrap'),
    zoom: $('ds-zoom'),
    flash: $('ds-flash'),
    shutter: $('ds-shutter'),
    undo: $('ds-undo'),
    toReview: $('ds-to-review'),
    captureQuality: $('ds-capture-quality'),
    addPhotos: $('ds-add-photos'),
    deviceCamera: $('ds-device-camera'),
    clear: $('ds-clear'),
    queueStatus: $('ds-queue-status'),
    captureStrip: $('ds-capture-strip'),
    reviewStrip: $('ds-review-strip'),
    reviewCount: $('ds-review-count'),
    editor: $('ds-editor'),
    viewScan: $('ds-view-scan'),
    viewOriginal: $('ds-view-original'),
    pageBadge: $('ds-page-badge'),
    stage: $('ds-stage'),
    stageImg: $('ds-stage-img'),
    overlay: $('ds-overlay'),
    polygon: $('ds-polygon'),
    handles: Array.prototype.slice.call(document.querySelectorAll('.ds-handle')),
    cornerNote: $('ds-corner-note'),
    loupe: $('ds-loupe'),
    loupeCanvas: $('ds-loupe-canvas'),
    stageMsg: $('ds-stage-msg'),
    filter: $('ds-filter'),
    brightness: $('ds-brightness'),
    brightnessVal: $('ds-brightness-val'),
    contrast: $('ds-contrast'),
    contrastVal: $('ds-contrast-val'),
    applyAll: $('ds-apply-all'),
    resetCorners: $('ds-reset-corners'),
    fullPhoto: $('ds-full-photo'),
    rotate: $('ds-rotate'),
    pagePosition: $('ds-page-position'),
    moveLeft: $('ds-move-left'),
    moveRight: $('ds-move-right'),
    duplicate: $('ds-duplicate'),
    retake: $('ds-retake'),
    deletePage: $('ds-delete'),
    backCapture: $('ds-back-capture'),
    toPdf: $('ds-to-pdf'),
    pageSize: $('ds-page-size'),
    orientation: $('ds-orientation'),
    margin: $('ds-margin'),
    marginVal: $('ds-margin-val'),
    pdfQuality: $('ds-pdf-quality'),
    filename: $('ds-filename'),
    pageNumbers: $('ds-page-numbers'),
    pdfSummary: $('ds-pdf-summary'),
    pdfStatus: $('ds-pdf-status'),
    backReview: $('ds-back-review'),
    download: $('ds-download'),
    fileInput: $('ds-file-input'),
    cameraInput: $('ds-camera-input')
  };

  var pages = [];            // page objects, in final PDF order
  var selectedId = null;
  var currentStep = 1;
  var viewMode = 'scan';     // 'scan' | 'original'
  var nextId = 1;
  var downloaded = false;

  var stream = null;
  var videoTrack = null;
  var facing = 'environment';
  var cameraDevices = [];
  var cameraDeviceIndex = -1;
  var torchOn = false;
  var wakeLock = null;
  var retakeId = null;
  var clearArmed = false;
  var clearTimer = null;

  /* ---------------- small helpers ---------------- */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function yieldToBrowser() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function insetCorners(inset) {
    var i = inset == null ? 0.06 : inset;
    return [
      { x: i, y: i }, { x: 1 - i, y: i },
      { x: 1 - i, y: 1 - i }, { x: i, y: 1 - i }
    ];
  }

  function copyCorners(corners) {
    return corners ? corners.map(function (c) { return { x: c.x, y: c.y }; }) : null;
  }

  function pageById(id) {
    for (var i = 0; i < pages.length; i++) if (pages[i].id === id) return pages[i];
    return null;
  }

  function selectedPage() { return pageById(selectedId); }

  function setCaptureStatus(msg, isError) {
    els.captureStatus.textContent = msg || '';
    els.captureStatus.classList.toggle('is-error', !!isError);
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob); else reject(new Error('Could not encode image.'));
      }, type || 'image/jpeg', quality == null ? 0.92 : quality);
    });
  }

  function decodeImage(blob) {
    // Respect EXIF orientation so phone photos are not sideways.
    if (window.createImageBitmap) {
      return createImageBitmap(blob, { imageOrientation: 'from-image' })
        .catch(function () { return createImageBitmap(blob); });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
      img.src = url;
    });
  }

  function imageSize(img) {
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height
    };
  }

  /* ---------------- background processing queue ----------------
     One page at a time. The camera and shutter never wait for this. */

  var queue = [];            // page ids waiting
  var processingId = null;
  var idleResolvers = [];

  function enqueue(page) {
    if (!page) return;
    page.version += 1;
    if (processingId === page.id) {
      page.dirty = true;               // re-run once the current pass ends
    } else if (queue.indexOf(page.id) === -1) {
      queue.push(page.id);
    }
    if (page.status !== 'processing') page.status = 'queued';
    renderAll();
    runQueue();
  }

  function queueCounts() {
    var waiting = queue.length + (processingId != null ? 1 : 0);
    var ready = pages.filter(function (p) { return p.status === 'ready' || p.status === 'check'; }).length;
    return { waiting: waiting, ready: ready };
  }

  function whenQueueIdle() {
    if (!queue.length && processingId == null) return Promise.resolve();
    return new Promise(function (resolve) { idleResolvers.push(resolve); });
  }

  function runQueue() {
    if (processingId != null) return;
    var id = queue.shift();
    if (id == null) {
      var resolvers = idleResolvers;
      idleResolvers = [];
      resolvers.forEach(function (r) { r(); });
      renderAll();
      return;
    }
    var page = pageById(id);
    if (!page) { runQueue(); return; }
    processingId = id;
    page.status = 'processing';
    page.dirty = false;
    var version = page.version;
    renderAll();

    processPage(page).then(function (result) {
      processingId = null;
      var current = pageById(id);
      if (current && current.version === version && !current.dirty) {
        if (current.processedUrl) URL.revokeObjectURL(current.processedUrl);
        current.processedBlob = result.blob;
        current.processedUrl = URL.createObjectURL(result.blob);
        current.processedWidth = result.width;
        current.processedHeight = result.height;
        current.corners = result.corners;
        current.detected = result.detected;
        current.status = result.detected ? 'ready' : 'check';
        current.error = null;
      } else if (current) {
        // Settings changed mid-pass, or the page was edited: run it again.
        if (queue.indexOf(id) === -1) queue.unshift(id);
        current.status = 'queued';
      } else if (result && result.blob) {
        // Page was deleted while processing: discard the result.
      }
      renderAll();
      runQueue();
    }).catch(function (err) {
      processingId = null;
      var current = pageById(id);
      if (current && current.version === version) {
        current.status = 'error';
        current.error = (err && err.message) || 'This page could not be processed.';
        if (!current.corners) current.corners = insetCorners();
      } else if (current && queue.indexOf(id) === -1) {
        queue.unshift(id);
        current.status = 'queued';
      }
      renderAll();
      runQueue();
    });
  }

  /* ---------------- page list ---------------- */

  function addPage(blobPromise, options) {
    options = options || {};
    var page = {
      id: nextId++,
      blobPromise: Promise.resolve(blobPromise),
      originalBlob: null,
      originalUrl: options.previewUrl || null,
      width: 0,
      height: 0,
      corners: null,               // null = not detected yet
      detected: false,
      filter: 'document',
      brightness: 0,
      contrast: 0,
      status: 'queued',
      error: null,
      processedBlob: null,
      processedUrl: null,
      processedWidth: 0,
      processedHeight: 0,
      version: 0,
      dirty: false
    };
    page.blobPromise.then(function (blob) {
      page.originalBlob = blob;
      // Swap any instant thumbnail preview for the full-resolution original.
      var fullUrl = URL.createObjectURL(blob);
      if (page.originalUrl && page.originalUrl.indexOf('blob:') === 0) {
        URL.revokeObjectURL(page.originalUrl);
      }
      page.originalUrl = fullUrl;
      renderAll();
    }).catch(function () { /* surfaced by the queue */ });

    if (options.replaceId != null) {
      var idx = pages.findIndex(function (p) { return p.id === options.replaceId; });
      if (idx !== -1) {
        var old = pages[idx];
        page.id = old.id;
        page.filter = old.filter;
        page.brightness = old.brightness;
        page.contrast = old.contrast;
        releasePageUrls(old);
        pages[idx] = page;
        selectedId = page.id;
        enqueue(page);
        return page;
      }
    }
    pages.push(page);
    if (selectedId == null) selectedId = page.id;
    if (pages.length === 51) {
      setCaptureStatus('That is a lot of pages. Very large scans may strain this device\u2019s memory, but you can keep going.');
    }
    enqueue(page);
    return page;
  }

  function releasePageUrls(page) {
    if (page.originalUrl && page.originalUrl.indexOf('blob:') === 0) URL.revokeObjectURL(page.originalUrl);
    if (page.processedUrl) URL.revokeObjectURL(page.processedUrl);
    page.originalUrl = null;
    page.processedUrl = null;
  }

  function removePage(id) {
    var idx = pages.findIndex(function (p) { return p.id === id; });
    if (idx === -1) return;
    releasePageUrls(pages[idx]);
    pages.splice(idx, 1);
    queue = queue.filter(function (q) { return q !== id; });
    if (selectedId === id) {
      var next = pages[Math.min(idx, pages.length - 1)];
      selectedId = next ? next.id : null;
    }
    downloaded = false;
    renderAll();
  }

  function movePage(id, delta) {
    var idx = pages.findIndex(function (p) { return p.id === id; });
    var target = idx + delta;
    if (idx === -1 || target < 0 || target >= pages.length) return;
    var tmp = pages[idx];
    pages[idx] = pages[target];
    pages[target] = tmp;
    renderAll();
  }

  /* ---------------- rendering ---------------- */

  var STATUS_LABELS = {
    queued: 'Queued',
    processing: 'Processing',
    ready: 'Ready',
    check: 'Check corners',
    error: 'Problem'
  };

  function thumbElement(page, index, draggable) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-thumb' + (page.id === selectedId ? ' is-selected' : '');
    btn.dataset.pageId = String(page.id);
    btn.setAttribute('aria-label', 'Page ' + (index + 1) + ', ' + (STATUS_LABELS[page.status] || page.status));
    if (draggable) btn.draggable = true;

    var img = document.createElement('img');
    img.alt = '';
    img.src = page.processedUrl || page.originalUrl || '';
    btn.appendChild(img);

    var status = document.createElement('span');
    status.className = 'ds-thumb-status';
    status.dataset.status = page.status;
    status.textContent = STATUS_LABELS[page.status] || page.status;
    btn.appendChild(status);

    var label = document.createElement('span');
    label.className = 'ds-thumb-label';
    label.textContent = 'Page ' + (index + 1);
    btn.appendChild(label);

    btn.addEventListener('click', function () {
      selectedId = page.id;
      viewMode = (page.status === 'check' || page.status === 'error') ? 'original' : 'scan';
      if (currentStep === 1) showStep(2);
      renderAll();
    });
    return btn;
  }

  function renderStrip(container, draggable) {
    container.textContent = '';
    pages.forEach(function (page, i) {
      container.appendChild(thumbElement(page, i, draggable));
    });
  }

  function renderAll() {
    var counts = queueCounts();
    els.toReview.disabled = pages.length === 0;
    els.toReview.textContent = 'Review pages (' + pages.length + ')';
    els.undo.disabled = pages.length === 0;
    els.clear.disabled = pages.length === 0;
    els.stepBtns[1].disabled = pages.length === 0;
    els.stepBtns[2].disabled = pages.length === 0;

    if (pages.length === 0) {
      els.queueStatus.textContent = '';
    } else if (counts.waiting > 0) {
      els.queueStatus.textContent = 'Cleaning up pages in the background: ' +
        counts.ready + ' of ' + pages.length + ' ready. Keep shooting if you like.';
    } else {
      var check = pages.filter(function (p) { return p.status === 'check' || p.status === 'error'; }).length;
      els.queueStatus.textContent = check
        ? pages.length + ' page' + (pages.length === 1 ? '' : 's') + ' ready. ' + check + ' need' + (check === 1 ? 's' : '') + ' a quick corner check in Review.'
        : 'All ' + pages.length + ' page' + (pages.length === 1 ? '' : 's') + ' cleaned up and ready.';
    }

    renderStrip(els.captureStrip, false);
    renderStrip(els.reviewStrip, true);
    els.reviewCount.textContent = pages.length
      ? pages.length + ' page' + (pages.length === 1 ? '' : 's') + ' in PDF order'
      : '';
    renderEditor();
    renderPdfSummary();
  }

  function renderPdfSummary() {
    if (!pages.length) {
      els.pdfSummary.textContent = 'No pages yet. Capture or add some pages first.';
      els.download.disabled = true;
      return;
    }
    var quality = els.pdfQuality.value;
    var factor = quality === 'high' ? 1 : (quality === 'small' ? 0.45 : 0.75);
    var bytes = pages.reduce(function (sum, p) {
      return sum + (p.processedBlob ? p.processedBlob.size : 350 * 1024);
    }, 0) * factor + 24 * 1024;
    var sizeLabel = { a4: 'A4', letter: 'Letter', fit: 'fit each scan' }[els.pageSize.value];
    var counts = queueCounts();
    els.pdfSummary.textContent = pages.length + ' page' + (pages.length === 1 ? '' : 's') +
      ' \u00b7 ' + sizeLabel + ' \u00b7 about ' + formatBytes(bytes) + ' estimated' +
      (counts.waiting ? ' \u00b7 still cleaning up ' + counts.waiting + ' page' + (counts.waiting === 1 ? '' : 's') : '');
    els.download.disabled = false;
    els.download.textContent = counts.waiting ? 'Finish cleaning up, then download' : 'Download PDF';
  }

  /* ---------------- image processing (background queue) ---------------- */

  function processPage(page) {
    return page.blobPromise.then(function (blob) {
      page.originalBlob = blob;
      return decodeImage(blob);
    }).then(function (img) {
      var size = imageSize(img);
      page.width = size.width;
      page.height = size.height;

      var corners = copyCorners(page.corners);
      var detected = page.detected;
      if (!corners) {
        var found = detectCorners(img);
        if (found) {
          corners = found;
          detected = true;
        } else {
          corners = insetCorners();
          detected = false;
        }
      }
      return warpAndFilter(img, corners, page).then(function (canvas) {
        if (img.close) img.close();
        return canvasToBlob(canvas, 'image/jpeg', 0.92).then(function (blob) {
          return {
            blob: blob,
            width: canvas.width,
            height: canvas.height,
            corners: corners,
            detected: detected
          };
        });
      });
    });
  }

  /* Lightweight corner detection: downscale, blur, Otsu threshold, take the
     largest bright region, convex hull, then its four extreme corners.
     Any doubt -> null, and the caller falls back to adjustable inset corners. */
  function detectCorners(img) {
    try {
      var size = imageSize(img);
      var scale = Math.min(1, 560 / Math.max(size.width, size.height));
      var w = Math.max(2, Math.round(size.width * scale));
      var h = Math.max(2, Math.round(size.height * scale));
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      var data = ctx.getImageData(0, 0, w, h).data;

      var gray = new Float32Array(w * h);
      for (var i = 0, p = 0; i < gray.length; i++, p += 4) {
        gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      }
      gray = boxBlur(gray, w, h);
      gray = boxBlur(gray, w, h);

      var threshold = otsuThreshold(gray);
      if (threshold == null) return null;

      var mask = new Uint8Array(w * h);
      var bright = 0;
      for (i = 0; i < mask.length; i++) {
        if (gray[i] > threshold) { mask[i] = 1; bright++; }
      }
      var brightFraction = bright / mask.length;
      if (brightFraction < 0.10 || brightFraction > 0.97) return null;

      var component = largestComponent(mask, w, h);
      if (!component) return null;
      var areaFraction = component.area / mask.length;
      if (areaFraction < 0.12 || areaFraction > 0.96) return null;

      var boundary = [];
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var idx = y * w + x;
          if (!component.mask[idx]) continue;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
              !component.mask[idx - 1] || !component.mask[idx + 1] ||
              !component.mask[idx - w] || !component.mask[idx + w]) {
            boundary.push([x, y]);
          }
        }
      }
      if (boundary.length < 20) return null;

      var hull = convexHull(boundary);
      if (hull.length < 4) return null;
      var quad = extremeQuad(hull);
      if (!quad) return null;

      var quadArea = Math.abs(polygonArea(quad));
      var quadFraction = quadArea / (w * h);
      if (quadFraction < 0.12 || quadFraction > 0.97) return null;
      // The bright region should mostly fill its quadrilateral (a real page does).
      if (component.area / quadArea < 0.80) return null;
      if (!validQuad(quad, w, h)) return null;

      return quad.map(function (pt) { return { x: pt[0] / w, y: pt[1] / h }; });
    } catch (err) {
      return null;
    }
  }

  function boxBlur(src, w, h) {
    var tmp = new Float32Array(src.length);
    var out = new Float32Array(src.length);
    var x, y, i;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1);
        tmp[y * w + x] = (src[y * w + x0] + src[y * w + x] + src[y * w + x1]) / 3;
      }
    }
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
      for (x = 0; x < w; x++) {
        i = y * w + x;
        out[i] = (tmp[y0 * w + x] + tmp[i] + tmp[y1 * w + x]) / 3;
      }
    }
    return out;
  }

  function otsuThreshold(gray) {
    var hist = new Array(256).fill(0);
    for (var i = 0; i < gray.length; i++) hist[clamp(Math.round(gray[i]), 0, 255)]++;
    var total = gray.length;
    var sum = 0;
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, weightB = 0, maxVariance = 0, threshold = null;
    for (i = 0; i < 256; i++) {
      weightB += hist[i];
      if (!weightB) continue;
      var weightF = total - weightB;
      if (!weightF) break;
      sumB += i * hist[i];
      var meanB = sumB / weightB;
      var meanF = (sum - sumB) / weightF;
      var variance = weightB * weightF * (meanB - meanF) * (meanB - meanF);
      if (variance > maxVariance) { maxVariance = variance; threshold = i; }
    }
    // Require real separation between document and background.
    if (threshold == null || Math.sqrt(maxVariance) / total < 18) return null;
    return threshold;
  }

  function largestComponent(mask, w, h) {
    var visited = new Uint8Array(mask.length);
    var stack = new Int32Array(mask.length);
    var best = null;
    for (var start = 0; start < mask.length; start++) {
      if (!mask[start] || visited[start]) continue;
      var top = 0, area = 0;
      var compMask = new Uint8Array(mask.length);
      stack[top++] = start;
      visited[start] = 1;
      while (top > 0) {
        var idx = stack[--top];
        area++;
        compMask[idx] = 1;
        var x = idx % w;
        if (x > 0 && mask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; stack[top++] = idx - 1; }
        if (x < w - 1 && mask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; stack[top++] = idx + 1; }
        if (idx >= w && mask[idx - w] && !visited[idx - w]) { visited[idx - w] = 1; stack[top++] = idx - w; }
        if (idx < mask.length - w && mask[idx + w] && !visited[idx + w]) { visited[idx + w] = 1; stack[top++] = idx + w; }
      }
      if (!best || area > best.area) best = { area: area, mask: compMask };
    }
    return best;
  }

  function convexHull(points) {
    var pts = points.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    if (pts.length < 3) return pts;
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [], i, p;
    for (i = 0; i < pts.length; i++) {
      p = pts[i];
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (i = pts.length - 1; i >= 0; i--) {
      p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function extremeQuad(hull) {
    var tl = null, tr = null, br = null, bl = null;
    hull.forEach(function (p) {
      if (!tl || p[0] + p[1] < tl[0] + tl[1]) tl = p;
      if (!br || p[0] + p[1] > br[0] + br[1]) br = p;
      if (!tr || p[0] - p[1] > tr[0] - tr[1]) tr = p;
      if (!bl || p[0] - p[1] < bl[0] - bl[1]) bl = p;
    });
    var quad = [tl, tr, br, bl];
    var seen = {};
    for (var i = 0; i < 4; i++) {
      var key = quad[i][0] + ',' + quad[i][1];
      if (seen[key]) return null;
      seen[key] = true;
    }
    return quad;
  }

  function polygonArea(pts) {
    var area = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    return area / 2;
  }

  function validQuad(quad, w, h) {
    var minEdge = 0.10 * Math.min(w, h);
    var sign = 0;
    for (var i = 0; i < 4; i++) {
      var prev = quad[(i + 3) % 4], cur = quad[i], next = quad[(i + 1) % 4];
      var edge = Math.hypot(next[0] - cur[0], next[1] - cur[1]);
      if (edge < minEdge) return false;
      var cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
      if (cross === 0) return false;
      var s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s; else if (s !== sign) return false; // must stay convex
      var v1 = [prev[0] - cur[0], prev[1] - cur[1]];
      var v2 = [next[0] - cur[0], next[1] - cur[1]];
      var dot = (v1[0] * v2[0] + v1[1] * v2[1]) /
        (Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]));
      var angle = Math.acos(clamp(dot, -1, 1)) * 180 / Math.PI;
      if (angle < 32 || angle > 148) return false;
    }
    return true;
  }

  /* Perspective warp (inverse homography, bilinear sampling) + filter.
     Work is chunked by rows with yields, so a big page never freezes
     the viewfinder or the shutter. */
  function warpAndFilter(img, corners, page) {
    var size = imageSize(img);
    var srcScale = Math.min(1, 2600 / Math.max(size.width, size.height));
    var sw = Math.max(2, Math.round(size.width * srcScale));
    var sh = Math.max(2, Math.round(size.height * srcScale));
    var srcCanvas = document.createElement('canvas');
    srcCanvas.width = sw; srcCanvas.height = sh;
    var sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, sw, sh);
    sctx.drawImage(img, 0, 0, sw, sh);
    var src = sctx.getImageData(0, 0, sw, sh).data;

    var quad = corners.map(function (c) { return [c.x * (sw - 1), c.y * (sh - 1)]; });
    function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
    var outW = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
    var outH = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
    var cap = Math.min(1, 2000 / Math.max(outW, outH));
    outW = Math.max(2, Math.round(outW * cap));
    outH = Math.max(2, Math.round(outH * cap));

    var dest = [[0, 0], [outW - 1, 0], [outW - 1, outH - 1], [0, outH - 1]];
    var H = solveHomography(dest, quad);
    if (!H) return Promise.reject(new Error('Those corners do not form a usable page shape.'));

    var outCanvas = document.createElement('canvas');
    outCanvas.width = outW; outCanvas.height = outH;
    var octx = outCanvas.getContext('2d', { willReadFrequently: true });
    var out = octx.createImageData(outW, outH);
    var dst = out.data;

    var y = 0;
    function warpRows() {
      var end = Math.min(outH, y + 140);
      for (; y < end; y++) {
        for (var x = 0; x < outW; x++) {
          var denom = H[6] * x + H[7] * y + 1;
          var sx = (H[0] * x + H[1] * y + H[2]) / denom;
          var sy = (H[3] * x + H[4] * y + H[5]) / denom;
          var di = (y * outW + x) * 4;
          sampleBilinear(src, sw, sh, sx, sy, dst, di);
        }
      }
      if (y < outH) return yieldToBrowser().then(warpRows);
      return null;
    }

    return Promise.resolve(warpRows()).then(function () {
      return applyFilter(dst, outW, outH, page);
    }).then(function () {
      octx.putImageData(out, 0, 0);
      return outCanvas;
    });
  }

  function sampleBilinear(src, sw, sh, sx, sy, dst, di) {
    sx = clamp(sx, 0, sw - 1);
    sy = clamp(sy, 0, sh - 1);
    var x0 = Math.floor(sx), y0 = Math.floor(sy);
    var x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
    var fx = sx - x0, fy = sy - y0;
    var i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
    var i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
    for (var c = 0; c < 3; c++) {
      var top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
      var bottom = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
      dst[di + c] = top * (1 - fy) + bottom * fy;
    }
    dst[di + 3] = 255;
  }

  function solveHomography(from, to) {
    var A = [], b = [], i;
    for (i = 0; i < 4; i++) {
      var x = from[i][0], y = from[i][1], X = to[i][0], Y = to[i][1];
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
    }
    var n = 8;
    for (var col = 0; col < n; col++) {
      var pivot = col;
      for (var row = col + 1; row < n; row++) {
        if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
      }
      if (Math.abs(A[pivot][col]) < 1e-12) return null;
      var tmpA = A[col]; A[col] = A[pivot]; A[pivot] = tmpA;
      var tmpB = b[col]; b[col] = b[pivot]; b[pivot] = tmpB;
      for (row = col + 1; row < n; row++) {
        var factor = A[row][col] / A[col][col];
        for (var k = col; k < n; k++) A[row][k] -= factor * A[col][k];
        b[row] -= factor * b[col];
      }
    }
    var sol = new Array(n).fill(0);
    for (i = n - 1; i >= 0; i--) {
      var sum = b[i];
      for (var j = i + 1; j < n; j++) sum -= A[i][j] * sol[j];
      sol[i] = sum / A[i][i];
    }
    return sol;
  }

  function backgroundGrid(data, w, h, block) {
    var cols = Math.max(1, Math.ceil(w / block));
    var rows = Math.max(1, Math.ceil(h / block));
    var sums = new Float64Array(cols * rows);
    var counts = new Float64Array(cols * rows);
    for (var y = 0; y < h; y += 2) {
      var gy = Math.min(rows - 1, Math.floor(y / block));
      for (var x = 0; x < w; x += 2) {
        var i = (y * w + x) * 4;
        var lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        var cell = gy * cols + Math.min(cols - 1, Math.floor(x / block));
        // Bias toward the bright paper, not the dark text, in each block.
        sums[cell] += lum * lum;
        counts[cell] += lum;
      }
    }
    var grid = new Float32Array(cols * rows);
    for (var c = 0; c < grid.length; c++) {
      grid[c] = counts[c] > 0 ? sums[c] / counts[c] : 255;
    }
    // Smooth the grid so illumination changes gradually.
    var smooth = new Float32Array(grid.length);
    for (var gy2 = 0; gy2 < rows; gy2++) {
      for (var gx2 = 0; gx2 < cols; gx2++) {
        var total = 0, n = 0;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var xx = gx2 + dx, yy = gy2 + dy;
            if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue;
            total += grid[yy * cols + xx]; n++;
          }
        }
        smooth[gy2 * cols + gx2] = total / n;
      }
    }
    return { grid: smooth, cols: cols, rows: rows, block: block };
  }

  function backgroundAt(bg, x, y) {
    var gx = clamp(x / bg.block - 0.5, 0, bg.cols - 1);
    var gy = clamp(y / bg.block - 0.5, 0, bg.rows - 1);
    var x0 = Math.floor(gx), y0 = Math.floor(gy);
    var x1 = Math.min(bg.cols - 1, x0 + 1), y1 = Math.min(bg.rows - 1, y0 + 1);
    var fx = gx - x0, fy = gy - y0;
    var top = bg.grid[y0 * bg.cols + x0] * (1 - fx) + bg.grid[y0 * bg.cols + x1] * fx;
    var bottom = bg.grid[y1 * bg.cols + x0] * (1 - fx) + bg.grid[y1 * bg.cols + x1] * fx;
    return top * (1 - fy) + bottom * fy;
  }

  function applyFilter(data, w, h, page) {
    var mode = page.filter;
    var brightness = page.brightness * 1.2;
    var contrastValue = page.contrast * 2;
    var contrastFactor = (259 * (contrastValue + 255)) / (255 * (259 - contrastValue));
    var bg = (mode === 'document' || mode === 'bw')
      ? backgroundGrid(data, w, h, Math.max(24, Math.round(Math.max(w, h) / 28)))
      : null;

    var y = 0;
    function filterRows() {
      var end = Math.min(h, y + 180);
      for (; y < end; y++) {
        for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4;
          var r = data[i], g = data[i + 1], b = data[i + 2];
          var lum = 0.299 * r + 0.587 * g + 0.114 * b;

          if (mode === 'grayscale') {
            r = g = b = lum;
          } else if (mode === 'bw') {
            var threshold = Math.max(40, backgroundAt(bg, x, y) * (0.82 - page.brightness / 400));
            r = g = b = lum < threshold ? 0 : 255;
          } else if (mode === 'document') {
            // Flatten uneven lighting/shadows against the local paper colour,
            // then a gentle stretch so paper goes white and text stays dark.
            var gain = clamp(248 / Math.max(60, backgroundAt(bg, x, y)), 1, 1.75);
            r = clamp((r * gain - 14) * 255 / 232, 0, 255);
            g = clamp((g * gain - 14) * 255 / 232, 0, 255);
            b = clamp((b * gain - 14) * 255 / 232, 0, 255);
            var lum2 = 0.299 * r + 0.587 * g + 0.114 * b;
            r = r * 0.72 + lum2 * 0.28;
            g = g * 0.72 + lum2 * 0.28;
            b = b * 0.72 + lum2 * 0.28;
          }

          if (mode !== 'bw') {
            r = contrastFactor * (r - 128) + 128 + brightness;
            g = contrastFactor * (g - 128) + 128 + brightness;
            b = contrastFactor * (b - 128) + 128 + brightness;
          }
          data[i] = clamp(r, 0, 255);
          data[i + 1] = clamp(g, 0, 255);
          data[i + 2] = clamp(b, 0, 255);
          data[i + 3] = 255;
        }
      }
      if (y < h) return yieldToBrowser().then(filterRows);
      if (mode === 'document') return sharpen(data, w, h);
      return null;
    }
    return Promise.resolve(filterRows());
  }

  function sharpen(data, w, h) {
    var lum = new Float32Array(w * h);
    for (var i = 0, p = 0; i < lum.length; i++, p += 4) {
      lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    var y = 1;
    function rows() {
      var end = Math.min(h - 1, y + 220);
      for (; y < end; y++) {
        for (var x = 1; x < w - 1; x++) {
          var idx = y * w + x;
          var lap = 4 * lum[idx] - lum[idx - 1] - lum[idx + 1] - lum[idx - w] - lum[idx + w];
          var add = clamp(lap * 0.32, -36, 36);
          var di = idx * 4;
          data[di] = clamp(data[di] + add, 0, 255);
          data[di + 1] = clamp(data[di + 1] + add, 0, 255);
          data[di + 2] = clamp(data[di + 2] + add, 0, 255);
        }
      }
      if (y < h - 1) return yieldToBrowser().then(rows);
      return null;
    }
    return Promise.resolve(rows());
  }

  /* ---------------- steps ---------------- */

  function showStep(step) {
    if (step > 1 && pages.length === 0) {
      setCaptureStatus('Capture or add at least one page first.', true);
      step = 1;
    }
    if (step !== 1) stopCamera();
    currentStep = step;
    els.panels.forEach(function (panel, i) { panel.hidden = i !== step - 1; });
    els.stepBtns.forEach(function (btn, i) {
      var current = i === step - 1;
      btn.classList.toggle('is-current', current);
      if (current) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
    });
    renderAll();
  }

  /* ---------------- camera ---------------- */

  function cameraSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function openCamera(deviceId) {
    if (!window.isSecureContext) {
      setCaptureStatus('The camera needs a secure connection (HTTPS or localhost). You can still add photos instead.', true);
      return Promise.resolve(false);
    }
    if (!cameraSupported()) {
      setCaptureStatus('This browser does not offer camera access here. You can still add photos instead.', true);
      return Promise.resolve(false);
    }
    stopCamera();
    var video = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 2560 }, height: { ideal: 1920 } }
      : { facingMode: { ideal: facing }, width: { ideal: 2560 }, height: { ideal: 1920 } };
    setCaptureStatus('Opening camera\u2026');
    return navigator.mediaDevices.getUserMedia({ video: video, audio: false })
      .then(function (mediaStream) {
        stream = mediaStream;
        videoTrack = stream.getVideoTracks()[0] || null;
        els.video.srcObject = stream;
        els.placeholder.hidden = true;
        els.cameraTools.hidden = false;
        // Only enable the shutter once real frames are arriving, so an
        // early tap can never silently lose a shot.
        els.shutter.disabled = true;
        var enableShutter = function () {
          if (stream && els.video.videoWidth) els.shutter.disabled = false;
        };
        if (els.video.readyState >= 2) enableShutter();
        els.video.addEventListener('loadedmetadata', enableShutter, { once: true });
        els.video.addEventListener('canplay', enableShutter, { once: true });
        setCaptureStatus(retakeId != null
          ? 'Retaking that page: line it up and tap the shutter.'
          : 'Line the document up inside the frame, then tap the shutter. You can shoot page after page.');
        applyContinuousFocus();
        refreshCameraCapabilities();
        requestWakeLock();
        return true;
      })
      .catch(function (err) {
        stream = null;
        videoTrack = null;
        els.placeholder.hidden = false;
        els.cameraTools.hidden = true;
        els.shutter.disabled = true;
        var msg = 'The camera could not be opened. You can still add photos instead.';
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
          msg = 'Camera permission was not granted. Allow camera access in your browser, or add photos instead.';
        } else if (err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')) {
          msg = 'No usable camera was found on this device. You can still add photos instead.';
        } else if (err && err.name === 'NotReadableError') {
          msg = 'The camera seems to be in use by another app. Close it there, try again, or add photos instead.';
        }
        setCaptureStatus(msg, true);
        return false;
      });
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
    }
    stream = null;
    videoTrack = null;
    torchOn = false;
    els.torch.setAttribute('aria-pressed', 'false');
    els.video.srcObject = null;
    els.placeholder.hidden = false;
    els.cameraTools.hidden = true;
    els.shutter.disabled = true;
    releaseWakeLock();
  }

  function applyContinuousFocus() {
    if (!videoTrack || !videoTrack.getCapabilities) return;
    try {
      var caps = videoTrack.getCapabilities();
      if (caps.focusMode && caps.focusMode.indexOf('continuous') !== -1) {
        videoTrack.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () {});
      }
    } catch (err) { /* capability probing is best-effort */ }
  }

  function refreshCameraCapabilities() {
    els.torch.hidden = true;
    els.zoomWrap.hidden = true;
    els.switchCamera.hidden = true;
    if (videoTrack && videoTrack.getCapabilities) {
      try {
        var caps = videoTrack.getCapabilities();
        if (caps.torch) els.torch.hidden = false;
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          els.zoom.min = caps.zoom.min;
          els.zoom.max = caps.zoom.max;
          els.zoom.step = caps.zoom.step || 0.1;
          var settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
          els.zoom.value = settings.zoom || caps.zoom.min;
          els.zoomWrap.hidden = false;
        }
      } catch (err) { /* ignore */ }
    }
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      navigator.mediaDevices.enumerateDevices().then(function (devices) {
        cameraDevices = devices.filter(function (d) { return d.kind === 'videoinput'; });
        els.switchCamera.hidden = cameraDevices.length < 2;
        var currentId = videoTrack && videoTrack.getSettings ? videoTrack.getSettings().deviceId : null;
        cameraDeviceIndex = cameraDevices.findIndex(function (d) { return d.deviceId === currentId; });
      }).catch(function () {});
    }
  }

  function requestWakeLock() {
    if (!navigator.wakeLock || wakeLock) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      wakeLock = lock;
      lock.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () {});
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(function () {});
      wakeLock = null;
    }
  }

  function downscaleBlob(blob, maxLongEdge) {
    return decodeImage(blob).then(function (img) {
      var size = imageSize(img);
      var longEdge = Math.max(size.width, size.height);
      if (longEdge <= maxLongEdge) {
        if (img.close) img.close();
        return blob;
      }
      var scale = maxLongEdge / longEdge;
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(size.width * scale);
      canvas.height = Math.round(size.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      if (img.close) img.close();
      return canvasToBlob(canvas, 'image/jpeg', 0.92);
    });
  }

  /* The shutter path is deliberately tiny: snapshot, thumbnail, queue, done.
     Encoding and all document processing happen afterwards. */
  function capturePhoto() {
    if (!stream) return;
    if (!els.video.videoWidth) {
      setCaptureStatus('The camera is still warming up - one moment, then tap again.');
      return;
    }
    var cap = els.captureQuality.value === 'high' ? 2560 : 2000;
    var vw = els.video.videoWidth, vh = els.video.videoHeight;
    var scale = Math.min(1, cap / Math.max(vw, vh));

    var snapshot = document.createElement('canvas');
    snapshot.width = Math.round(vw * scale);
    snapshot.height = Math.round(vh * scale);
    snapshot.getContext('2d').drawImage(els.video, 0, 0, snapshot.width, snapshot.height);

    var thumb = document.createElement('canvas');
    var thumbScale = 240 / Math.max(vw, vh);
    thumb.width = Math.max(1, Math.round(vw * thumbScale));
    thumb.height = Math.max(1, Math.round(vh * thumbScale));
    thumb.getContext('2d').drawImage(els.video, 0, 0, thumb.width, thumb.height);
    var previewUrl = thumb.toDataURL('image/jpeg', 0.7);

    var blobPromise;
    if (window.ImageCapture && videoTrack) {
      try {
        var capturer = new ImageCapture(videoTrack);
        blobPromise = capturer.takePhoto()
          .then(function (blob) { return downscaleBlob(blob, cap); })
          .catch(function () { return canvasToBlob(snapshot, 'image/jpeg', 0.92); });
      } catch (err) {
        blobPromise = canvasToBlob(snapshot, 'image/jpeg', 0.92);
      }
    } else {
      blobPromise = canvasToBlob(snapshot, 'image/jpeg', 0.92);
    }

    var replacing = retakeId;
    retakeId = null;
    addPage(blobPromise, { previewUrl: previewUrl, replaceId: replacing });
    downloaded = false;

    els.flash.classList.add('is-on');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { els.flash.classList.remove('is-on'); });
    });
    if (navigator.vibrate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      navigator.vibrate(18);
    }
    if (replacing != null) {
      showStep(2);
      setCaptureStatus('');
    } else {
      setCaptureStatus('Page ' + pages.length + ' captured. Keep going, or tap Review pages when you are done.');
    }
    renderAll();
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    var accepted = 0;
    var rejected = [];
    files.forEach(function (file) {
      var okType = /^image\/(jpeg|png|webp)$/.test(file.type) ||
        /\.(jpe?g|png|webp)$/i.test(file.name || '');
      if (!okType) { rejected.push(file.name || 'a file'); return; }
      addPage(Promise.resolve(file));
      accepted++;
    });
    if (accepted) {
      downloaded = false;
      setCaptureStatus(accepted + ' photo' + (accepted === 1 ? '' : 's') +
        ' added and queued for clean-up.' +
        (rejected.length ? ' Skipped: ' + rejected.join(', ') + ' (JPG, PNG or WebP only).' : ''));
    } else if (rejected.length) {
      setCaptureStatus('Those files could not be added: ' + rejected.join(', ') +
        '. Please choose JPG, PNG or WebP images.', true);
    }
    renderAll();
  }

  /* ---------------- review editor ---------------- */

  function positionHandles(page) {
    var corners = page.corners || insetCorners();
    els.polygon.setAttribute('points', corners.map(function (c) {
      return (c.x * 100) + ',' + (c.y * 100);
    }).join(' '));
    els.handles.forEach(function (handle, i) {
      handle.style.left = (corners[i].x * 100) + '%';
      handle.style.top = (corners[i].y * 100) + '%';
    });
  }

  function renderEditor() {
    var page = selectedPage();
    els.editor.hidden = !page;
    if (!page) return;

    var showScan = viewMode === 'scan' && !!page.processedUrl;
    els.viewScan.classList.toggle('is-on', viewMode === 'scan');
    els.viewOriginal.classList.toggle('is-on', viewMode === 'original');
    els.viewScan.setAttribute('aria-pressed', String(viewMode === 'scan'));
    els.viewOriginal.setAttribute('aria-pressed', String(viewMode === 'original'));

    var src = showScan ? page.processedUrl : page.originalUrl;
    if (src && els.stageImg.getAttribute('src') !== src) els.stageImg.src = src;

    var editing = !showScan;
    els.overlay.hidden = !editing;
    els.handles.forEach(function (h) { h.hidden = !editing; });
    if (editing) positionHandles(page);
    els.cornerNote.textContent = editing
      ? 'Drag the corners to the edges of the document. The scan updates in the background.'
      : 'This is the cleaned scan. Switch to Original photo to adjust the corners.';

    if (page.status === 'check') {
      els.pageBadge.hidden = false;
      els.pageBadge.textContent = 'Check corners';
    } else if (page.status === 'error') {
      els.pageBadge.hidden = false;
      els.pageBadge.textContent = 'Problem with this page';
    } else {
      els.pageBadge.hidden = true;
    }

    if (page.status === 'error' && page.error) {
      els.stageMsg.hidden = false;
      els.stageMsg.textContent = page.error + ' Try adjusting the corners, retaking the page, or deleting it.';
    } else if (viewMode === 'scan' && !page.processedUrl) {
      els.stageMsg.hidden = false;
      els.stageMsg.textContent = 'Cleaning up this page in the background\u2026 showing the original meanwhile.';
    } else {
      els.stageMsg.hidden = true;
    }

    // Do not fight the control the visitor is currently using.
    if (document.activeElement !== els.filter) els.filter.value = page.filter;
    if (document.activeElement !== els.brightness) els.brightness.value = page.brightness;
    if (document.activeElement !== els.contrast) els.contrast.value = page.contrast;
    els.brightnessVal.textContent = page.brightness;
    els.contrastVal.textContent = page.contrast;

    var idx = pages.findIndex(function (p) { return p.id === page.id; });
    els.moveLeft.disabled = idx <= 0;
    els.moveRight.disabled = idx === -1 || idx >= pages.length - 1;
    if (els.pagePosition) {
      els.pagePosition.textContent = 'Page ' + (idx + 1) + ' of ' + pages.length;
    }
  }

  function drawLoupe(page, corner) {
    var img = els.stageImg;
    if (!img.naturalWidth) return;
    var ctx = els.loupeCanvas.getContext('2d');
    var size = els.loupeCanvas.width;
    var crop = Math.max(40, img.naturalWidth * 0.16);
    var sx = corner.x * img.naturalWidth - crop / 2;
    var sy = corner.y * img.naturalHeight - crop / 2;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, crop, crop * (img.naturalHeight / img.naturalWidth) * (img.naturalWidth / img.naturalHeight), 0, 0, size, size);
    var pop = getComputedStyle(document.documentElement).getPropertyValue('--pop').trim() || '#ffffff';
    ctx.strokeStyle = pop;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(size / 2, 8); ctx.lineTo(size / 2, size - 8);
    ctx.moveTo(8, size / 2); ctx.lineTo(size - 8, size / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 7, 0, Math.PI * 2);
    ctx.stroke();

    var stageRect = els.stage.getBoundingClientRect();
    var loupeSize = 132;
    var left = corner.x * stageRect.width - loupeSize / 2;
    var top = corner.y * stageRect.height - loupeSize - 28;
    if (top < 4) top = corner.y * stageRect.height + 28;
    els.loupe.style.left = clamp(left, 4, Math.max(4, stageRect.width - loupeSize - 4)) + 'px';
    els.loupe.style.top = clamp(top, 4, Math.max(4, stageRect.height - loupeSize - 4)) + 'px';
    els.loupe.hidden = false;
  }

  function setupCornerDragging() {
    var dragIndex = null;
    var startCorners = null;
    var keyTimer = null;

    els.handles.forEach(function (handle) {
      var index = Number(handle.dataset.corner);

      handle.addEventListener('pointerdown', function (event) {
        var page = selectedPage();
        if (!page) return;
        if (!page.corners) page.corners = insetCorners();
        dragIndex = index;
        startCorners = copyCorners(page.corners);
        handle.setPointerCapture(event.pointerId);
        drawLoupe(page, page.corners[index]);
        event.preventDefault();
      });

      handle.addEventListener('pointermove', function (event) {
        if (dragIndex !== index) return;
        var page = selectedPage();
        if (!page || !page.corners) return;
        var rect = els.stage.getBoundingClientRect();
        page.corners[index] = {
          x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
          y: clamp((event.clientY - rect.top) / rect.height, 0, 1)
        };
        positionHandles(page);
        drawLoupe(page, page.corners[index]);
      });

      function finishDrag() {
        if (dragIndex !== index) return;
        dragIndex = null;
        els.loupe.hidden = true;
        var page = selectedPage();
        if (!page || !page.corners) return;
        var quad = page.corners.map(function (c) { return [c.x * 100, c.y * 100]; });
        if (!validQuad(quad, 100, 100) || Math.abs(polygonArea(quad)) < 300) {
          page.corners = startCorners;
          positionHandles(page);
          els.stageMsg.hidden = false;
          els.stageMsg.textContent = 'Those corners crossed over each other, so they were put back. Keep each corner on its own corner of the page.';
          return;
        }
        page.detected = true;
        downloaded = false;
        enqueue(page);
      }
      handle.addEventListener('pointerup', finishDrag);
      handle.addEventListener('pointercancel', finishDrag);

      handle.addEventListener('keydown', function (event) {
        var page = selectedPage();
        if (!page) return;
        var step = event.shiftKey ? 0.02 : 0.005;
        var dx = 0, dy = 0;
        if (event.key === 'ArrowLeft') dx = -step;
        else if (event.key === 'ArrowRight') dx = step;
        else if (event.key === 'ArrowUp') dy = -step;
        else if (event.key === 'ArrowDown') dy = step;
        else return;
        event.preventDefault();
        if (!page.corners) page.corners = insetCorners();
        page.corners[index] = {
          x: clamp(page.corners[index].x + dx, 0, 1),
          y: clamp(page.corners[index].y + dy, 0, 1)
        };
        positionHandles(page);
        page.detected = true;
        downloaded = false;
        clearTimeout(keyTimer);
        keyTimer = setTimeout(function () { enqueue(page); }, 350);
      });
    });
  }

  function rotateSelectedPage() {
    var page = selectedPage();
    if (!page) return;
    page.blobPromise.then(function (blob) { return decodeImage(blob); })
      .then(function (img) {
        var size = imageSize(img);
        var canvas = document.createElement('canvas');
        canvas.width = size.height;
        canvas.height = size.width;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, -size.width / 2, -size.height / 2);
        if (img.close) img.close();
        return canvasToBlob(canvas, 'image/jpeg', 0.92);
      })
      .then(function (blob) {
        if (!pageById(page.id)) return;
        if (page.corners) {
          var rotated = page.corners.map(function (c) { return [1 - c.y, c.x]; });
          var ordered = extremeQuad(rotated);
          if (ordered) page.corners = ordered.map(function (p) { return { x: p[0], y: p[1] }; });
        }
        page.blobPromise = Promise.resolve(blob);
        page.originalBlob = blob;
        if (page.originalUrl && page.originalUrl.indexOf('blob:') === 0) URL.revokeObjectURL(page.originalUrl);
        page.originalUrl = URL.createObjectURL(blob);
        var w = page.width;
        page.width = page.height;
        page.height = w;
        downloaded = false;
        enqueue(page);
      })
      .catch(function () {
        els.stageMsg.hidden = false;
        els.stageMsg.textContent = 'That page could not be rotated.';
      });
  }

  function duplicateSelectedPage() {
    var page = selectedPage();
    if (!page) return;
    var copy = {
      id: nextId++,
      blobPromise: page.blobPromise,
      originalBlob: page.originalBlob,
      originalUrl: page.originalBlob ? URL.createObjectURL(page.originalBlob) : page.originalUrl,
      width: page.width,
      height: page.height,
      corners: copyCorners(page.corners),
      detected: page.detected,
      filter: page.filter,
      brightness: page.brightness,
      contrast: page.contrast,
      status: page.processedBlob ? page.status : 'queued',
      error: page.error,
      processedBlob: page.processedBlob,
      processedUrl: page.processedBlob ? URL.createObjectURL(page.processedBlob) : null,
      processedWidth: page.processedWidth,
      processedHeight: page.processedHeight,
      version: 0,
      dirty: false
    };
    var idx = pages.findIndex(function (p) { return p.id === page.id; });
    pages.splice(idx + 1, 0, copy);
    selectedId = copy.id;
    downloaded = false;
    if (!copy.processedBlob) enqueue(copy); else renderAll();
  }

  /* ---------------- PDF export ---------------- */

  function sanitisedFilename() {
    var name = (els.filename.value || '').trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/^\.+/, '');
    if (!name) name = defaultFilename();
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    return name;
  }

  function defaultFilename() {
    var d = new Date();
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return 'scan-' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '.pdf';
  }

  function pageImageForPdf(page, quality) {
    var caps = { high: 2400, balanced: 1800, small: 1200 };
    var qualities = { high: 0.92, balanced: 0.82, small: 0.68 };
    var cap = caps[quality] || 1800;
    if (Math.max(page.processedWidth, page.processedHeight) <= cap && quality === 'high') {
      return page.processedBlob.arrayBuffer().then(function (bytes) {
        return { bytes: bytes, width: page.processedWidth, height: page.processedHeight };
      });
    }
    return decodeImage(page.processedBlob).then(function (img) {
      var size = imageSize(img);
      var scale = Math.min(1, cap / Math.max(size.width, size.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(size.width * scale));
      canvas.height = Math.max(1, Math.round(size.height * scale));
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      if (img.close) img.close();
      return canvasToBlob(canvas, 'image/jpeg', qualities[quality] || 0.82)
        .then(function (blob) { return blob.arrayBuffer(); })
        .then(function (bytes) {
          return { bytes: bytes, width: canvas.width, height: canvas.height };
        });
    });
  }

  function exportPdf() {
    if (!pages.length) return;
    if (!window.PDFLib) {
      els.pdfStatus.textContent = 'The PDF library could not be loaded, so the PDF cannot be created right now. Check your connection and reload the page - your scans are still here until you leave.';
      els.pdfStatus.classList.add('is-error');
      return;
    }
    els.pdfStatus.classList.remove('is-error');
    els.download.disabled = true;
    var counts = queueCounts();
    els.pdfStatus.textContent = counts.waiting
      ? 'Finishing the clean-up of ' + counts.waiting + ' page' + (counts.waiting === 1 ? '' : 's') + ' first\u2026'
      : 'Building your PDF\u2026';

    whenQueueIdle().then(function () {
      var failed = pages.filter(function (p) { return !p.processedBlob; });
      if (failed.length) {
        els.pdfStatus.textContent = failed.length + ' page' + (failed.length === 1 ? ' has' : 's have') +
          ' a problem and cannot be included yet. Open Review to fix, retake or delete ' +
          (failed.length === 1 ? 'it.' : 'them.');
        els.pdfStatus.classList.add('is-error');
        renderAll();
        return null;
      }

      var PDFDocument = window.PDFLib.PDFDocument;
      var rgb = window.PDFLib.rgb;
      var StandardFonts = window.PDFLib.StandardFonts;
      var quality = els.pdfQuality.value;
      var margin = Number(els.margin.value);
      var filename = sanitisedFilename();

      return PDFDocument.create().then(function (doc) {
        var fontPromise = els.pageNumbers.checked
          ? doc.embedFont(StandardFonts.Helvetica)
          : Promise.resolve(null);
        return fontPromise.then(function (font) {
          var chain = Promise.resolve();
          pages.forEach(function (page, index) {
            chain = chain.then(function () {
              els.pdfStatus.textContent = 'Adding page ' + (index + 1) + ' of ' + pages.length + '\u2026';
              return pageImageForPdf(page, quality).then(function (image) {
                return doc.embedJpg(image.bytes).then(function (embedded) {
                  var dims = pdfPageDimensions(image.width, image.height);
                  var pdfPage = doc.addPage([dims.width, dims.height]);
                  pdfPage.drawRectangle({
                    x: 0, y: 0, width: dims.width, height: dims.height,
                    color: rgb(1, 1, 1)
                  });
                  var availW = Math.max(10, dims.width - margin * 2);
                  var availH = Math.max(10, dims.height - margin * 2);
                  var scale = Math.min(availW / image.width, availH / image.height);
                  var drawW = image.width * scale;
                  var drawH = image.height * scale;
                  pdfPage.drawImage(embedded, {
                    x: (dims.width - drawW) / 2,
                    y: (dims.height - drawH) / 2,
                    width: drawW,
                    height: drawH
                  });
                  if (font) {
                    var label = String(index + 1);
                    var textWidth = font.widthOfTextAtSize(label, 9);
                    pdfPage.drawText(label, {
                      x: (dims.width - textWidth) / 2,
                      y: Math.max(10, margin / 2),
                      size: 9,
                      font: font,
                      color: rgb(0, 0, 0)
                    });
                  }
                });
              });
            });
          });
          return chain.then(function () {
            doc.setTitle(filename.replace(/\.pdf$/i, ''));
            doc.setCreator('Puzzles Document Scanner');
            doc.setProducer('Puzzles Document Scanner');
            return doc.save();
          }).then(function (bytes) {
            var blob = new Blob([bytes], { type: 'application/pdf' });
            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
            downloaded = true;
            els.pdfStatus.textContent = 'Done: ' + filename + ' (' + pages.length +
              ' page' + (pages.length === 1 ? '' : 's') + ', ' + formatBytes(blob.size) + ') has been downloaded.';
            renderAll();
          });
        });
      });
    }).catch(function (err) {
      els.pdfStatus.textContent = 'The PDF could not be created' +
        (err && err.message ? ': ' + err.message : '.') +
        ' Your scans are still here - try again, or choose Small file quality.';
      els.pdfStatus.classList.add('is-error');
      renderAll();
    });
  }

  function pdfPageDimensions(imageWidth, imageHeight) {
    var sizes = { a4: [595.28, 841.89], letter: [612, 792] };
    if (els.pageSize.value === 'fit') {
      // About 150 DPI, so a typical scan lands near A4 size.
      return { width: imageWidth * 72 / 150, height: imageHeight * 72 / 150 };
    }
    var base = sizes[els.pageSize.value] || sizes.a4;
    var width = base[0], height = base[1];
    var landscape = els.orientation.value === 'landscape' ||
      (els.orientation.value === 'auto' && imageWidth > imageHeight);
    if (landscape) { var tmp = width; width = height; height = tmp; }
    return { width: width, height: height };
  }

  /* ---------------- events ---------------- */

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, wait);
    };
  }

  function bindEvents() {
    els.stepBtns.forEach(function (btn) {
      btn.addEventListener('click', function () { showStep(Number(btn.dataset.stepBtn)); });
    });

    els.openCamera.addEventListener('click', function () { openCamera(); });
    els.shutter.addEventListener('click', capturePhoto);
    els.undo.addEventListener('click', function () {
      if (pages.length) removePage(pages[pages.length - 1].id);
    });
    els.toReview.addEventListener('click', function () { showStep(2); });
    els.backCapture.addEventListener('click', function () { showStep(1); });
    els.toPdf.addEventListener('click', function () { showStep(3); });
    els.backReview.addEventListener('click', function () { showStep(2); });
    els.download.addEventListener('click', exportPdf);

    els.switchCamera.addEventListener('click', function () {
      if (cameraDevices.length > 1) {
        cameraDeviceIndex = (cameraDeviceIndex + 1) % cameraDevices.length;
        openCamera(cameraDevices[cameraDeviceIndex].deviceId);
      } else {
        facing = facing === 'environment' ? 'user' : 'environment';
        openCamera();
      }
    });

    els.torch.addEventListener('click', function () {
      if (!videoTrack) return;
      torchOn = !torchOn;
      videoTrack.applyConstraints({ advanced: [{ torch: torchOn }] })
        .then(function () { els.torch.setAttribute('aria-pressed', String(torchOn)); })
        .catch(function () {
          torchOn = false;
          els.torch.setAttribute('aria-pressed', 'false');
          setCaptureStatus('The torch could not be switched on this device.', true);
        });
    });

    els.gridToggle.addEventListener('click', function () {
      var show = els.grid.hidden;
      els.grid.hidden = !show;
      els.gridToggle.setAttribute('aria-pressed', String(show));
    });

    els.zoom.addEventListener('input', function () {
      if (!videoTrack) return;
      videoTrack.applyConstraints({ advanced: [{ zoom: Number(els.zoom.value) }] }).catch(function () {});
    });

    els.video.addEventListener('click', function (event) {
      if (!videoTrack || !videoTrack.getCapabilities) return;
      try {
        var caps = videoTrack.getCapabilities();
        var rect = els.video.getBoundingClientRect();
        var advanced = {};
        if (caps.pointsOfInterest) {
          advanced.pointsOfInterest = [{
            x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
            y: clamp((event.clientY - rect.top) / rect.height, 0, 1)
          }];
        }
        if (caps.focusMode && caps.focusMode.indexOf('single-shot') !== -1) {
          advanced.focusMode = 'single-shot';
        }
        if (Object.keys(advanced).length) {
          videoTrack.applyConstraints({ advanced: [advanced] }).catch(function () {});
        }
      } catch (err) { /* tap-to-focus is best-effort */ }
    });

    els.addPhotos.addEventListener('click', function () { els.fileInput.click(); });
    els.deviceCamera.addEventListener('click', function () { els.cameraInput.click(); });
    els.fileInput.addEventListener('change', function () {
      addFiles(els.fileInput.files);
      els.fileInput.value = '';
    });
    els.cameraInput.addEventListener('change', function () {
      addFiles(els.cameraInput.files);
      els.cameraInput.value = '';
    });

    els.clear.addEventListener('click', function () {
      if (!clearArmed) {
        clearArmed = true;
        els.clear.textContent = 'Tap again to delete all ' + pages.length + ' pages';
        clearTimeout(clearTimer);
        clearTimer = setTimeout(function () {
          clearArmed = false;
          els.clear.textContent = 'Clear all pages';
        }, 4000);
        return;
      }
      clearTimeout(clearTimer);
      clearArmed = false;
      els.clear.textContent = 'Clear all pages';
      pages.forEach(releasePageUrls);
      pages = [];
      queue = [];
      selectedId = null;
      retakeId = null;
      downloaded = false;
      setCaptureStatus('All pages cleared.');
      showStep(1);
    });

    document.addEventListener('keydown', function (event) {
      if (currentStep !== 1 || !stream) return;
      if (event.code !== 'Space' && event.key !== ' ') return;
      var tag = (event.target && event.target.tagName) || '';
      if (/INPUT|SELECT|TEXTAREA|BUTTON/.test(tag)) return;
      event.preventDefault();
      capturePhoto();
    });

    /* Review controls */
    els.viewScan.addEventListener('click', function () { viewMode = 'scan'; renderEditor(); });
    els.viewOriginal.addEventListener('click', function () { viewMode = 'original'; renderEditor(); });

    els.filter.addEventListener('change', function () {
      var page = selectedPage();
      if (!page) return;
      page.filter = els.filter.value;
      downloaded = false;
      enqueue(page);
    });

    var reprocessSelected = debounce(function () {
      var page = selectedPage();
      if (page) enqueue(page);
    }, 300);
    els.brightness.addEventListener('input', function () {
      var page = selectedPage();
      if (!page) return;
      page.brightness = Number(els.brightness.value);
      els.brightnessVal.textContent = page.brightness;
      downloaded = false;
      reprocessSelected();
    });
    els.contrast.addEventListener('input', function () {
      var page = selectedPage();
      if (!page) return;
      page.contrast = Number(els.contrast.value);
      els.contrastVal.textContent = page.contrast;
      downloaded = false;
      reprocessSelected();
    });

    els.applyAll.addEventListener('click', function () {
      var page = selectedPage();
      if (!page) return;
      pages.forEach(function (p) {
        p.filter = page.filter;
        p.brightness = page.brightness;
        p.contrast = page.contrast;
        enqueue(p);
      });
      downloaded = false;
    });

    els.resetCorners.addEventListener('click', function () {
      var page = selectedPage();
      if (!page) return;
      page.corners = null;
      page.detected = false;
      viewMode = 'original';
      downloaded = false;
      enqueue(page);
    });

    els.fullPhoto.addEventListener('click', function () {
      var page = selectedPage();
      if (!page) return;
      page.corners = [
        { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }
      ];
      page.detected = true;
      downloaded = false;
      enqueue(page);
    });

    els.rotate.addEventListener('click', rotateSelectedPage);
    els.duplicate.addEventListener('click', duplicateSelectedPage);
    els.deletePage.addEventListener('click', function () {
      if (selectedId != null) removePage(selectedId);
    });
    els.moveLeft.addEventListener('click', function () { movePage(selectedId, -1); });
    els.moveRight.addEventListener('click', function () { movePage(selectedId, 1); });
    els.retake.addEventListener('click', function () {
      var page = selectedPage();
      if (!page) return;
      retakeId = page.id;
      showStep(1);
      openCamera();
    });

    /* Drag to reorder in the review strip */
    var dragId = null;
    els.reviewStrip.addEventListener('dragstart', function (event) {
      var thumb = event.target.closest ? event.target.closest('.ds-thumb') : null;
      if (!thumb) return;
      dragId = Number(thumb.dataset.pageId);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', String(dragId)); } catch (err) {}
      }
    });
    els.reviewStrip.addEventListener('dragover', function (event) {
      if (dragId == null) return;
      var thumb = event.target.closest ? event.target.closest('.ds-thumb') : null;
      if (!thumb) return;
      event.preventDefault();
      var overId = Number(thumb.dataset.pageId);
      if (overId === dragId) return;
      var from = pages.findIndex(function (p) { return p.id === dragId; });
      var to = pages.findIndex(function (p) { return p.id === overId; });
      if (from === -1 || to === -1) return;
      var moved = pages.splice(from, 1)[0];
      pages.splice(to, 0, moved);
      downloaded = false;
      renderStrip(els.reviewStrip, true);
      renderStrip(els.captureStrip, false);
    });
    els.reviewStrip.addEventListener('dragend', function () {
      dragId = null;
      renderAll();
    });

    /* PDF settings */
    [els.pageSize, els.pdfQuality].forEach(function (control) {
      control.addEventListener('change', renderPdfSummary);
    });
    els.margin.addEventListener('input', function () {
      els.marginVal.textContent = els.margin.value + 'pt';
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden && stream) {
        stopCamera();
        setCaptureStatus('Camera paused while this tab was hidden. Tap Open camera to continue.');
      }
    });
    window.addEventListener('pagehide', stopCamera);
    window.addEventListener('beforeunload', function (event) {
      if (pages.length && !downloaded) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  /* ---------------- init ---------------- */

  els.filename.value = defaultFilename();
  els.marginVal.textContent = els.margin.value + 'pt';
  setupCornerDragging();
  bindEvents();
  if (!window.PDFLib) {
    els.pdfStatus.textContent = 'The PDF library has not loaded yet. Scanning still works; if this message stays, check your connection before downloading.';
  }
  if (!window.isSecureContext || !cameraSupported()) {
    setCaptureStatus('Camera access needs HTTPS (or localhost) and a supported browser. You can still add photos instead and scan those.');
  }
  renderAll();
})();
