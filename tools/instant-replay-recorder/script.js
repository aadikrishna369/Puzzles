(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    duration: $('duration'), quality: $('quality'), audio: $('audio'),
    start: $('startBtn'), save: $('saveBtn'), stop: $('stopBtn'),
    dot: $('dot'), status: $('statusText'), msg: $('message'),
    clips: $('clips'), empty: $('emptyNote')
  };

  var MEM_WARN_BYTES = 400 * 1024 * 1024;
  var BITRATES = { '720': 2500000, '1080': 5000000, orig: 8000000 };

  var stream = null, rec = null, header = null, chunks = [], bytes = 0;
  var startTs = 0, timer = null, memWarned = false, clipCount = 0;
  var clips = [];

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

  function setUi(recording) {
    els.start.disabled = recording;
    els.save.disabled = !recording;
    els.stop.disabled = !recording;
    els.quality.disabled = recording;
    els.audio.disabled = recording;
    els.dot.hidden = !recording;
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
    rec = null; stream = null; header = null; chunks = []; bytes = 0; memWarned = false;
    setUi(false);
  }

  async function start() {
    say('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !window.MediaRecorder) {
      say('Your browser does not support screen recording. Try a recent desktop Chrome, Edge or Firefox.', 'error');
      return;
    }
    var q = els.quality.value;
    var video = { frameRate: { ideal: 30 } };
    if (q !== 'orig') video.height = { ideal: Number(q) };

    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: video, audio: els.audio.checked });
    } catch (err) {
      stream = null;
      say(err && err.name === 'NotAllowedError'
        ? 'Permission was denied or the picker was closed. Nothing is being recorded.'
        : 'Could not start screen capture: ' + (err && err.message ? err.message : 'unknown error'), 'error');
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
    rec.onerror = function () { cleanup(); say('Recording stopped because of an error.', 'error'); };

    // Stop if the user ends sharing from the browser's own bar.
    stream.getVideoTracks()[0].onended = function () {
      cleanup();
      say('Screen sharing ended, so recording stopped. Your saved clips are still below.', 'warn');
      els.status.textContent = 'Not recording.';
    };

    startTs = Date.now();
    rec.start(1000);
    // Flush a tiny first chunk so the stored header carries almost no footage.
    setTimeout(function () { if (rec && rec.state === 'recording') rec.requestData(); }, 100);

    setUi(true);
    timer = setInterval(tick, 500);
    tick();
    if (els.audio.checked && !stream.getAudioTracks().length) {
      say('Recording started without audio. The browser did not share any (in Chrome, tick "Share tab audio").', 'warn');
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
    var name = 'replay-' + clipCount + '.' + ext;

    var card = document.createElement('div');
    card.className = 'ir-clip';
    var v = document.createElement('video');
    v.src = url; v.controls = true; v.preload = 'metadata';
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
    dl.className = 'pz-btn'; dl.href = url; dl.download = name; dl.textContent = 'Download';
    var del = document.createElement('button');
    del.type = 'button'; del.className = 'pz-btn ghost'; del.textContent = 'Delete';
    del.addEventListener('click', function () {
      URL.revokeObjectURL(url);
      card.remove();
      clips = clips.filter(function (u) { return u !== url; });
      els.empty.hidden = clips.length > 0;
    });
    actions.append(dl, del);

    card.append(v, meta, actions);
    els.clips.prepend(card);
    clips.push(url);
    els.empty.hidden = true;
    say(partial
      ? 'Saved a partial clip of ' + dur.toFixed(0) + ' s (the buffer was not full yet). Recording continues.'
      : 'Clip saved. Recording continues.');
  }

  function stop() {
    cleanup();
    els.status.textContent = 'Not recording.';
    say('Recording stopped and screen capture released.');
  }

  els.start.addEventListener('click', start);
  els.save.addEventListener('click', save);
  els.stop.addEventListener('click', stop);
  els.duration.addEventListener('change', function () { if (rec) trim(); });
  window.addEventListener('pagehide', cleanup);
})();
