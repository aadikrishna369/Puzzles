(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    duration: $('duration'), facing: $('facing'), quality: $('quality'), audio: $('audio'),
    start: $('startBtn'), save: $('saveBtn'), stop: $('stopBtn'),
    stage: $('stage'), live: $('live'), badge: $('badge'),
    status: $('statusText'), msg: $('message'), clips: $('clips'), empty: $('emptyNote')
  };

  var MEM_WARN_BYTES = 400 * 1024 * 1024;
  var BITRATES = { '480': 1200000, '720': 2500000, '1080': 5000000 };

  var stream = null, rec = null, header = null, chunks = [], bytes = 0;
  var startTs = 0, timer = null, memWarned = false, clipCount = 0, urls = [];

  function say(text, kind) {
    els.msg.textContent = text || '';
    els.msg.className = 'ir-message' + (kind ? ' ' + kind : '');
  }

  function pickMime() {
    var list = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    for (var i = 0; i < list.length; i++) {
      if (MediaRecorder.isTypeSupported(list[i])) return list[i];
    }
    return '';
  }

  function fmtTime(s) {
    s = Math.floor(s);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function fmtSize(b) {
    return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  }

  function setUi(on) {
    els.start.disabled = on;
    els.save.disabled = !on;
    els.stop.disabled = !on;
    els.facing.disabled = on;
    els.quality.disabled = on;
    els.audio.disabled = on;
    els.stage.hidden = !on;
  }

  function trim() {
    // Keep a small safety margin beyond the selected window.
    var cutoff = Date.now() - (Number(els.duration.value) * 1000 + 1500);
    while (chunks.length && chunks[0].t < cutoff) bytes -= chunks.shift().blob.size;
    if (bytes > MEM_WARN_BYTES && !memWarned) {
      memWarned = true;
      say('The buffer is using a lot of memory. Choose a shorter clip length or lower quality.', 'warn');
    }
  }

  function tick() {
    var elapsed = (Date.now() - startTs) / 1000;
    var dur = Number(els.duration.value);
    els.status.textContent = 'Recording ' + fmtTime(elapsed) + ' \u2013 buffer ' +
      Math.min(Math.floor(elapsed), dur) + ' / ' + dur + ' s';
  }

  function cleanup() {
    clearInterval(timer);
    timer = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onerror = null;
      if (rec.state !== 'inactive') { try { rec.stop(); } catch (e) { /* already stopped */ } }
    }
    if (stream) {
      stream.getTracks().forEach(function (t) { t.onended = null; t.stop(); });
    }
    els.live.srcObject = null;
    rec = null; stream = null; header = null; chunks = []; bytes = 0; memWarned = false;
    setUi(false);
  }

  function cameraError(err) {
    var n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera permission was denied. Allow camera access in your browser settings and try again.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No suitable camera was found on this device.';
    if (n === 'NotReadableError') return 'The camera is busy or in use by another app. Close it and try again.';
    return 'Could not open the camera: ' + (err && err.message ? err.message : 'unknown error');
  }

  async function start() {
    say('');
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      say('Camera recording is not available here. Use a recent browser over HTTPS (or localhost).', 'error');
      return;
    }
    var q = els.quality.value;
    var constraints = {
      video: { facingMode: { ideal: els.facing.value }, height: { ideal: Number(q) }, frameRate: { ideal: 30 } },
      audio: els.audio.checked
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      stream = null;
      say(cameraError(err), 'error');
      return;
    }

    try {
      var mime = pickMime();
      var opts = { videoBitsPerSecond: BITRATES[q] };
      if (mime) opts.mimeType = mime;
      rec = new MediaRecorder(stream, opts);
    } catch (err) {
      cleanup();
      say('This browser cannot record in a supported video format.', 'error');
      return;
    }

    rec.ondataavailable = function (e) {
      if (!e.data || !e.data.size) return;
      // The first chunk holds the file header needed to play any later chunks.
      if (!header) { header = e.data; return; }
      chunks.push({ blob: e.data, t: Date.now() });
      bytes += e.data.size;
      trim();
    };
    rec.onerror = function () {
      cleanup();
      els.status.textContent = 'Camera is off.';
      say('Recording stopped because of an error.', 'error');
    };

    // Camera can be cut off by the OS (call, app switch, unplugged webcam).
    stream.getVideoTracks()[0].onended = function () {
      cleanup();
      els.status.textContent = 'Camera is off.';
      say('The camera stopped (another app or the phone may have taken it). Your saved clips are still below.', 'warn');
    };

    els.live.srcObject = stream;
    try { await els.live.play(); } catch (e) { /* autoplay is already requested */ }

    startTs = Date.now();
    rec.start(1000);
    // Flush a tiny first chunk so the stored header carries almost no footage.
    setTimeout(function () { if (rec && rec.state === 'recording') rec.requestData(); }, 100);

    setUi(true);
    timer = setInterval(tick, 500);
    tick();
    if (els.audio.checked && !stream.getAudioTracks().length) {
      say('Recording started without audio. No microphone was available.', 'warn');
    }
  }

  async function save() {
    if (!rec || rec.state !== 'recording') return;
    rec.requestData(); // include the most recent moments
    await new Promise(function (r) { setTimeout(r, 80); });

    var dur = Number(els.duration.value);
    var cutoff = Date.now() - dur * 1000;
    var sel = chunks.filter(function (c) { return c.t > cutoff; });
    if (!sel.length) { say('Nothing recorded yet. Wait a second and try again.', 'warn'); return; }

    var elapsed = (Date.now() - startTs) / 1000;
    var actual = Math.min(dur, elapsed);
    var type = (rec.mimeType || 'video/webm').split(';')[0];
    var blob = new Blob([header].concat(sel.map(function (c) { return c.blob; })), { type: type });
    addClip(blob, actual, type, actual < dur - 0.5);
  }

  function addClip(blob, dur, type, partial) {
    clipCount++;
    var ext = type.indexOf('mp4') > -1 ? 'mp4' : 'webm';
    var url = URL.createObjectURL(blob);

    var card = document.createElement('div');
    card.className = 'ir-clip';
    var v = document.createElement('video');
    v.src = url; v.controls = true; v.playsInline = true; v.preload = 'metadata';
    var meta = document.createElement('div');
    meta.className = 'ir-meta';
    var l = document.createElement('span');
    l.textContent = 'Clip ' + clipCount + ' \u00b7 ' + dur.toFixed(0) + ' s' + (partial ? ' (partial)' : '');
    var r = document.createElement('span');
    r.textContent = fmtSize(blob.size);
    meta.append(l, r);

    var actions = document.createElement('div');
    actions.className = 'ir-clip-actions';
    var dl = document.createElement('a');
    dl.className = 'pz-btn'; dl.href = url; dl.download = 'camera-replay-' + clipCount + '.' + ext; dl.textContent = 'Download';
    var del = document.createElement('button');
    del.type = 'button'; del.className = 'pz-btn ghost'; del.textContent = 'Delete';
    del.addEventListener('click', function () {
      URL.revokeObjectURL(url);
      card.remove();
      urls = urls.filter(function (u) { return u !== url; });
      els.empty.hidden = urls.length > 0;
    });
    actions.append(dl, del);

    card.append(v, meta, actions);
    els.clips.prepend(card);
    urls.push(url);
    els.empty.hidden = true;
    say(partial
      ? 'Saved a partial clip of ' + dur.toFixed(0) + ' s (the buffer was not full yet). Recording continues.'
      : 'Clip saved. Recording continues.');
  }

  function stop() {
    cleanup();
    els.status.textContent = 'Camera is off.';
    say('Recording stopped and the camera was released.');
  }

  els.start.addEventListener('click', start);
  els.save.addEventListener('click', save);
  els.stop.addEventListener('click', stop);
  els.duration.addEventListener('change', function () { if (rec) trim(); });
  window.addEventListener('pagehide', cleanup);
})();
