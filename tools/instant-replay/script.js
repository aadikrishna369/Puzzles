(function () {
  'use strict';

  /* Instant Replay
     Rolling buffer, two architectures (see the tool prompt):
     - Precise mode: WebCodecs encodes continuously, encoded chunks live in a
       ring buffer, and a save muxes the last N seconds into MP4.
     - Compatibility mode: staggered MediaRecorders, so one has always been
       running long enough; a save keeps that recorder's file.
     Never concatenate mid-stream MediaRecorder timeslice chunks: the result
     has no container header/keyframe and does not play. */

  var $ = function (id) { return document.getElementById(id); };

  var els = {
    video: $('ir-video'),
    placeholder: $('ir-placeholder'),
    placeholderSeconds: $('ir-placeholder-seconds'),
    start: $('ir-start'),
    overlay: $('ir-overlay'),
    modeBadge: $('ir-mode-badge'),
    flash: $('ir-flash'),
    bufferFill: $('ir-buffer-fill'),
    state: $('ir-state'),
    meta: $('ir-meta'),
    status: $('ir-status'),
    stop: $('ir-stop'),
    save: $('ir-save'),
    clipsCount: $('ir-clips-count'),
    cameraTools: $('ir-camera-tools'),
    switchCamera: $('ir-switch-camera'),
    torch: $('ir-torch'),
    zoomWrap: $('ir-zoom-wrap'),
    zoom: $('ir-zoom'),
    presets: Array.prototype.slice.call(document.querySelectorAll('.ir-preset')),
    customSeconds: $('ir-custom-seconds'),
    quality: $('ir-quality'),
    facing: $('ir-facing'),
    mic: $('ir-mic'),
    mirror: $('ir-mirror'),
    autoSave: $('ir-auto-save'),
    sensitivity: $('ir-sensitivity'),
    clipsPanel: $('ir-clips-panel'),
    clips: $('ir-clips'),
    downloadAll: $('ir-download-all')
  };

  var QUALITY = {
    saver:    { maxWidth: 854,  maxHeight: 480,  bitrate: 1500000 },
    balanced: { maxWidth: 1280, maxHeight: 720,  bitrate: 4000000 },
    high:     { maxWidth: 1920, maxHeight: 1080, bitrate: 8000000 }
  };
  var TARGET_FPS = 30;
  var MAX_RETAIN_SECONDS = 120;
  var MAX_BUFFER_BYTES = 96 * 1024 * 1024;

  var buffering = false;
  var mode = null;                 // 'precise' | 'compat'
  var stream = null;
  var videoTrack = null;
  var audioTrack = null;
  var sessionStart = 0;
  var readyAnnounced = false;
  var uiTimer = null;
  var wakeLock = null;
  var torchOn = false;
  var cameraDevices = [];
  var cameraDeviceIndex = -1;
  var saving = false;

  /* Precise mode state */
  var encoder = null;
  var audioEncoder = null;
  var encodeCanvas = null;
  var encodeCtx = null;
  var encodeWidth = 0;
  var encodeHeight = 0;
  var encoderCodec = '';
  var videoChunks = [];            // {data, timestamp, duration, type, meta}
  var audioChunks = [];            // {data, timestamp, duration, type}
  var chunkBytes = 0;
  var frameCallbackId = null;
  var lastFrameAt = 0;
  var lastEncodedTimestamp = -1;
  var nextKeyframeAt = 0;
  var droppedFrames = 0;
  var perfWarned = false;
  var audioReader = null;
  var audioSampleRate = 0;
  var audioCodec = 'aac';
  var audioChannels = 0;
  var audioTimeOffsetUs = null;
  var audioNote = '';

  /* Compatibility mode state */
  var recorders = [];              // {rec, chunks, startedAt, bytes, saved, timer}
  var segmentTimer = null;
  var segmentIntervalSec = 2;
  var compatMimeType = '';
  var compatExtension = 'webm';

  /* Auto-save on loud sound */
  var audioCtx = null;
  var analyser = null;
  var levelTimer = null;
  var lastAutoSaveAt = 0;

  var clips = [];
  var nextClipId = 1;

  /* ---------------- helpers ---------------- */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function selectedSeconds() {
    var custom = Number(els.customSeconds.value);
    if (custom && custom >= 5) return clamp(Math.round(custom), 5, 120);
    var active = els.presets.filter(function (b) { return b.classList.contains('is-on'); })[0];
    return active ? Number(active.dataset.seconds) : 10;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function formatDuration(seconds) {
    return (Math.round(seconds * 10) / 10).toFixed(1).replace(/\.0$/, '') + 's';
  }

  function formatClock(totalSeconds) {
    var s = Math.max(0, Math.floor(totalSeconds));
    var m = Math.floor(s / 60);
    var h = Math.floor(m / 60);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return (h ? h + ':' + pad(m % 60) : m) + ':' + pad(s % 60);
  }

  function setStatus(msg, kind) {
    els.status.textContent = msg || '';
    els.status.classList.toggle('is-error', kind === 'error');
    els.status.classList.toggle('is-success', kind === 'success');
  }

  function defaultClipName(duration, extension) {
    var d = new Date();
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return 'replay-' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) +
      '-' + Math.round(duration) + 's.' + extension;
  }

  function sanitisedClipName(clip) {
    var name = (clip.name || '').trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/^\.+/, '');
    if (!name) name = defaultClipName(clip.duration, clip.extension);
    if (!new RegExp('\\.' + clip.extension + '$', 'i').test(name)) {
      name = name.replace(/\.[a-z0-9]+$/i, '') + '.' + clip.extension;
    }
    return name;
  }

  function capturePoster() {
    if (!els.video.videoWidth) return Promise.resolve(null);
    var canvas = document.createElement('canvas');
    var scale = Math.min(1, 360 / els.video.videoWidth);
    canvas.width = Math.max(1, Math.round(els.video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(els.video.videoHeight * scale));
    var ctx = canvas.getContext('2d');
    if (els.facing.value === 'user' && !els.mirror.checked) {
      // Poster matches what the visitor sees in the preview.
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(els.video, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        resolve(blob ? URL.createObjectURL(blob) : null);
      }, 'image/jpeg', 0.75);
    });
  }

  /* ---------------- saved clips ---------------- */

  function addClip(blob, duration, extension, auto) {
    var clip = {
      id: nextClipId++,
      blob: blob,
      url: URL.createObjectURL(blob),
      posterUrl: null,
      duration: duration,
      extension: extension,
      auto: !!auto,
      downloaded: false,
      createdAt: new Date(),
      name: defaultClipName(duration, extension)
    };
    clips.unshift(clip);
    capturePoster().then(function (posterUrl) {
      clip.posterUrl = posterUrl;
      renderClips();
    });
    renderClips();
    updateUi();

    els.flash.classList.add('is-on');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { els.flash.classList.remove('is-on'); });
    });
    if (navigator.vibrate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      navigator.vibrate(25);
    }
    var wanted = selectedSeconds();
    var partial = duration < wanted - 1.5;
    setStatus(
      (auto ? 'Loud sound detected - saved' : 'Saved') + ' the last ' + formatDuration(duration) +
      (partial ? ' (buffer was still filling)' : '') +
      '. Buffering continues - save again any time.',
      'success'
    );
    return clip;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function renderClips() {
    els.clipsPanel.hidden = clips.length === 0;
    els.clipsCount.textContent = clips.length + (clips.length === 1 ? ' clip' : ' clips');
    els.downloadAll.hidden = !(clips.length >= 2 && window.JSZip);
    els.clips.textContent = '';

    clips.forEach(function (clip) {
      var card = document.createElement('article');
      card.className = 'ir-clip';

      var video = document.createElement('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = clip.url;
      if (clip.posterUrl) video.poster = clip.posterUrl;
      card.appendChild(video);

      var body = document.createElement('div');
      body.className = 'ir-clip-body';

      var meta = document.createElement('p');
      meta.className = 'ir-clip-meta';
      meta.textContent = formatDuration(clip.duration) + ' \u00b7 ' + formatBytes(clip.blob.size) +
        ' \u00b7 ' + clip.extension.toUpperCase() + ' \u00b7 ' +
        clip.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (clip.auto) {
        meta.appendChild(document.createTextNode(' '));
        var badge = document.createElement('span');
        badge.className = 'ir-clip-badge';
        badge.textContent = 'Auto-saved';
        meta.appendChild(badge);
      }
      body.appendChild(meta);

      var nameLabel = document.createElement('label');
      nameLabel.className = 'pz-field ir-field';
      nameLabel.textContent = 'File name';
      var nameInput = document.createElement('input');
      nameInput.className = 'pz-input';
      nameInput.type = 'text';
      nameInput.value = clip.name;
      nameInput.setAttribute('aria-label', 'File name for clip saved at ' + clip.createdAt.toLocaleTimeString());
      nameInput.addEventListener('change', function () {
        clip.name = nameInput.value;
        clip.name = sanitisedClipName(clip);
        nameInput.value = clip.name;
      });
      nameLabel.appendChild(nameInput);
      body.appendChild(nameLabel);

      var actions = document.createElement('div');
      actions.className = 'ir-clip-actions';

      var download = document.createElement('button');
      download.type = 'button';
      download.className = 'pz-btn';
      download.textContent = 'Download';
      download.addEventListener('click', function () {
        clip.name = sanitisedClipName(clip);
        downloadBlob(clip.blob, clip.name);
        clip.downloaded = true;
      });
      actions.appendChild(download);

      if (navigator.share && navigator.canShare) {
        var share = document.createElement('button');
        share.type = 'button';
        share.className = 'pz-btn ghost';
        share.textContent = 'Share';
        share.addEventListener('click', function () {
          var file = new File([clip.blob], sanitisedClipName(clip), { type: clip.blob.type });
          if (!navigator.canShare({ files: [file] })) {
            setStatus('Sharing video files is not supported in this browser - download the clip instead.', 'error');
            return;
          }
          navigator.share({ files: [file], title: 'Instant replay' }).catch(function () {});
        });
        actions.appendChild(share);
      }

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'pz-btn ghost ir-danger';
      del.textContent = 'Delete';
      del.addEventListener('click', function () {
        URL.revokeObjectURL(clip.url);
        if (clip.posterUrl) URL.revokeObjectURL(clip.posterUrl);
        clips = clips.filter(function (c) { return c.id !== clip.id; });
        renderClips();
        updateUi();
      });
      actions.appendChild(del);

      body.appendChild(actions);
      card.appendChild(body);
      els.clips.appendChild(card);
    });
  }

  function downloadAllAsZip() {
    if (!window.JSZip || clips.length < 2) return;
    var zip = new window.JSZip();
    var used = {};
    clips.slice().reverse().forEach(function (clip) {
      var name = sanitisedClipName(clip);
      if (used[name]) {
        var dot = name.lastIndexOf('.');
        name = name.slice(0, dot) + '-' + clip.id + name.slice(dot);
      }
      used[name] = true;
      zip.file(name, clip.blob);
    });
    els.downloadAll.disabled = true;
    zip.generateAsync({ type: 'blob' }).then(function (blob) {
      downloadBlob(blob, 'instant-replays.zip');
      clips.forEach(function (c) { c.downloaded = true; });
      setStatus('Downloaded ' + clips.length + ' replays as a ZIP.', 'success');
    }).catch(function () {
      setStatus('The ZIP could not be created. Download the clips individually instead.', 'error');
    }).then(function () {
      els.downloadAll.disabled = false;
    });
  }

  /* ---------------- buffer state / UI ---------------- */

  function availableSeconds() {
    if (!buffering) return 0;
    if (mode === 'precise') {
      if (!videoChunks.length) return 0;
      var first = videoChunks[0];
      var last = videoChunks[videoChunks.length - 1];
      return Math.max(0, (last.timestamp + (last.duration || 0) - first.timestamp) / 1e6);
    }
    if (mode === 'compat') {
      if (!recorders.length) return 0;
      var oldest = Math.min.apply(null, recorders.map(function (r) { return r.startedAt; }));
      return Math.max(0, (performance.now() - oldest) / 1000);
    }
    return 0;
  }

  function bufferBytes() {
    if (mode === 'precise') return chunkBytes;
    if (mode === 'compat') {
      var recorded = recorders.reduce(function (sum, r) { return sum + r.bytes; }, 0);
      if (recorded > 0) return recorded;
      // Some browsers only hand over recorder data at stop time; estimate
      // from bitrate and how long each staggered recorder has been running.
      var quality = QUALITY[els.quality.value] || QUALITY.balanced;
      var now = performance.now();
      return Math.round(recorders.reduce(function (sum, r) {
        return sum + (now - r.startedAt) / 1000;
      }, 0) * quality.bitrate / 8);
    }
    return 0;
  }

  function modeLabel() {
    if (mode === 'precise') return 'Precise mode \u00b7 MP4';
    if (mode === 'compat') return 'Compatibility mode \u00b7 ' + compatExtension.toUpperCase();
    return '';
  }

  var lastStateText = '';
  function updateUi() {
    var wanted = selectedSeconds();
    els.placeholderSeconds.textContent = wanted;
    els.save.textContent = 'Save last ' + wanted + 's';
    els.overlay.hidden = !buffering;
    els.placeholder.hidden = buffering;
    els.cameraTools.hidden = !buffering;
    els.stop.disabled = !buffering;
    els.modeBadge.textContent = modeLabel();
    els.video.classList.toggle('is-mirrored', els.facing.value === 'user');

    var available = availableSeconds();
    var fill = buffering ? clamp(available / wanted * 100, 0, 100) : 0;
    els.bufferFill.style.width = fill + '%';
    els.bufferFill.classList.toggle('is-ready', buffering && available >= wanted);
    els.save.disabled = !buffering || saving || available < 0.5;

    var stateText;
    if (!buffering) {
      stateText = clips.length
        ? 'Stopped. Your saved replays are below - start buffering again any time.'
        : 'Choose a replay length, then start buffering.';
    } else if (available >= wanted) {
      stateText = 'Ready - the last ' + wanted + 's are protected. Tap Save replay when it happens.';
      if (!readyAnnounced) {
        readyAnnounced = true;
        setStatus('Buffer full. The last ' + wanted + ' seconds are now protected.', 'success');
      }
    } else {
      stateText = 'Buffering ' + Math.floor(available) + 's of ' + wanted + 's\u2026 you can already save what there is.';
    }
    if (stateText !== lastStateText) {
      lastStateText = stateText;
      els.state.textContent = stateText;
    }
    els.state.classList.toggle('is-ready', buffering && available >= wanted);

    if (buffering) {
      var session = (performance.now() - sessionStart) / 1000;
      var format = mode === 'precise'
        ? encodeWidth + '\u00d7' + encodeHeight + ' \u00b7 ' + TARGET_FPS + 'fps'
        : (els.video.videoWidth ? els.video.videoWidth + '\u00d7' + els.video.videoHeight : '');
      els.meta.textContent =
        'Session ' + formatClock(session) +
        ' \u00b7 ' + formatDuration(Math.min(available, MAX_RETAIN_SECONDS)) + ' available to save' +
        ' \u00b7 buffer about ' + formatBytes(bufferBytes()) +
        (format ? ' \u00b7 ' + format : '') +
        (els.mic.checked ? (audioNote ? ' \u00b7 ' + audioNote : ' \u00b7 microphone on') : ' \u00b7 microphone off');
    } else {
      els.meta.textContent = '';
    }
    els.clipsCount.textContent = clips.length + (clips.length === 1 ? ' clip' : ' clips');
  }

  /* ---------------- camera lifecycle ---------------- */

  function cameraSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function startBuffering(deviceId) {
    if (!window.isSecureContext) {
      setStatus('The camera needs a secure connection (HTTPS or localhost).', 'error');
      return Promise.resolve(false);
    }
    if (!cameraSupported()) {
      setStatus('This browser does not offer camera access here. Try a recent Chrome, Edge, Safari or Firefox.', 'error');
      return Promise.resolve(false);
    }
    teardownBuffer();
    stopTracks();

    var quality = QUALITY[els.quality.value] || QUALITY.balanced;
    var videoConstraints = {
      width: { ideal: quality.maxWidth },
      height: { ideal: quality.maxHeight },
      frameRate: { ideal: TARGET_FPS, max: TARGET_FPS }
    };
    if (deviceId) videoConstraints.deviceId = { exact: deviceId };
    else videoConstraints.facingMode = { ideal: els.facing.value };

    setStatus('Opening camera\u2026');
    return navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: els.mic.checked
        ? { echoCancellation: true, noiseSuppression: true }
        : false
    }).then(function (mediaStream) {
      stream = mediaStream;
      videoTrack = stream.getVideoTracks()[0] || null;
      audioTrack = stream.getAudioTracks()[0] || null;
      els.video.srcObject = stream;
      if (videoTrack) {
        videoTrack.addEventListener('ended', function () {
          if (buffering) {
            stopBuffering();
            setStatus('The camera stopped (device disconnected or taken by another app). Saved replays are still below.', 'error');
          }
        });
      }
      return waitForVideo();
    }).then(function () {
      sessionStart = performance.now();
      readyAnnounced = false;
      lastFrameAt = performance.now();
      return setupPrecise().then(function (preciseOk) {
        if (!preciseOk) setupCompat();
        buffering = true;
        els.autoSave.disabled = !els.mic.checked;
        els.sensitivity.disabled = !(els.mic.checked && els.autoSave.checked);
        refreshCameraCapabilities();
        requestWakeLock();
        startAutoSaveAnalyser();
        clearInterval(uiTimer);
        uiTimer = setInterval(updateUi, 250);
        setStatus(mode === 'precise'
          ? 'Buffering in precise mode. Nothing is saved until you tap Save replay.'
          : 'Buffering in compatibility mode. Clips may include a couple of extra seconds at the start.');
        updateUi();
        return true;
      });
    }).catch(function (err) {
      buffering = false;
      mode = null;
      stopTracks();
      var msg = 'The camera could not be opened.';
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        msg = 'Camera' + (els.mic.checked ? ' or microphone' : '') +
          ' permission was not granted. Allow access in your browser, then press Start buffering again.';
      } else if (err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')) {
        msg = 'No usable camera was found on this device.';
      } else if (err && err.name === 'NotReadableError') {
        msg = 'The camera seems to be in use by another app. Close it there and try again.';
      }
      setStatus(msg, 'error');
      updateUi();
      return false;
    });
  }

  function waitForVideo() {
    if (els.video.readyState >= 2 && els.video.videoWidth) return Promise.resolve();
    return new Promise(function (resolve) {
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        resolve();
      }
      els.video.addEventListener('loadedmetadata', finish, { once: true });
      els.video.addEventListener('canplay', finish, { once: true });
      setTimeout(finish, 2500);
    });
  }

  function stopTracks() {
    if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
    stream = null;
    videoTrack = null;
    audioTrack = null;
    torchOn = false;
    els.torch.setAttribute('aria-pressed', 'false');
    els.video.srcObject = null;
  }

  function teardownBuffer() {
    buffering = false;
    if (frameCallbackId != null) {
      if (els.video.cancelVideoFrameCallback) els.video.cancelVideoFrameCallback(frameCallbackId);
      else cancelAnimationFrame(frameCallbackId);
      frameCallbackId = null;
    }
    if (encoder) {
      try { encoder.close(); } catch (err) {}
      encoder = null;
    }
    if (audioEncoder) {
      try { audioEncoder.close(); } catch (err) {}
      audioEncoder = null;
    }
    if (audioReader) {
      audioReader.cancel().catch(function () {});
      audioReader = null;
    }
    clearInterval(segmentTimer);
    segmentTimer = null;
    recorders.forEach(function (r) {
      clearTimeout(r.timer);
      r.discard = true;
      if (r.rec.state !== 'inactive') {
        try { r.rec.stop(); } catch (err) {}
      }
    });
    recorders = [];
    videoChunks = [];
    audioChunks = [];
    chunkBytes = 0;
    lastEncodedTimestamp = -1;
    nextKeyframeAt = 0;
    droppedFrames = 0;
    perfWarned = false;
    audioTimeOffsetUs = null;
    audioNote = '';
    audioCodec = 'aac';
    stopAutoSaveAnalyser();
    clearInterval(uiTimer);
    uiTimer = null;
    releaseWakeLock();
  }

  function stopBuffering() {
    teardownBuffer();
    stopTracks();
    mode = null;
    updateUi();
  }

  function restartBuffering(reason) {
    if (!buffering) { updateUi(); return; }
    setStatus(reason + ' Restarting the buffer\u2026');
    startBuffering().then(function (ok) {
      if (ok) setStatus(reason + ' Buffer restarted - give it a few seconds to fill again.');
    });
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
      } catch (err) { /* best effort */ }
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

  /* ---------------- precise mode (WebCodecs) ---------------- */

  function evenDimension(value) {
    return Math.max(2, Math.round(value / 2) * 2);
  }

  function setupPrecise() {
    if (!window.VideoEncoder || !window.Mp4Muxer || !els.video.videoWidth) {
      return Promise.resolve(false);
    }
    var quality = QUALITY[els.quality.value] || QUALITY.balanced;
    var scale = Math.min(1,
      quality.maxWidth / els.video.videoWidth,
      quality.maxHeight / els.video.videoHeight);
    encodeWidth = evenDimension(els.video.videoWidth * scale);
    encodeHeight = evenDimension(els.video.videoHeight * scale);

    var codecCandidates = ['avc1.640028', 'avc1.640032', 'avc1.4D4028', 'avc1.42E01E'];
    var attempts = [];
    codecCandidates.forEach(function (codec) {
      attempts.push({
        codec: codec,
        width: encodeWidth,
        height: encodeHeight,
        bitrate: quality.bitrate,
        framerate: TARGET_FPS,
        hardwareAcceleration: 'prefer-hardware',
        latencyMode: 'realtime',
        avc: { format: 'avc' }
      });
      attempts.push({
        codec: codec,
        width: encodeWidth,
        height: encodeHeight,
        bitrate: quality.bitrate,
        framerate: TARGET_FPS,
        avc: { format: 'avc' }
      });
    });

    function tryAttempt(index) {
      if (index >= attempts.length) return Promise.resolve(false);
      return VideoEncoder.isConfigSupported(attempts[index]).then(function (support) {
        if (!support.supported) return tryAttempt(index + 1);
        return startEncoder(support.config || attempts[index]);
      }).catch(function () { return tryAttempt(index + 1); });
    }
    return tryAttempt(0);
  }

  function startEncoder(config) {
    return new Promise(function (resolve) {
      try {
        encoderCodec = config.codec;
        encoder = new VideoEncoder({
          output: onVideoChunk,
          error: function (err) {
            if (buffering && mode === 'precise') {
              setStatus('The video encoder hit a problem (' + (err.message || 'unknown error') +
                '), so buffering switched to compatibility mode.', 'error');
              teardownBuffer();
              mode = null;
              sessionStart = performance.now();
              setupCompat();
              buffering = true;
              clearInterval(uiTimer);
              uiTimer = setInterval(updateUi, 250);
              updateUi();
            }
          }
        });
        encoder.configure(config);
      } catch (err) {
        encoder = null;
        resolve(false);
        return;
      }
      encodeCanvas = document.createElement('canvas');
      encodeCanvas.width = encodeWidth;
      encodeCanvas.height = encodeHeight;
      encodeCtx = encodeCanvas.getContext('2d');
      mode = 'precise';
      startAudioEncoding();
      scheduleFrame();
      resolve(true);
    });
  }

  function scheduleFrame() {
    if (els.video.requestVideoFrameCallback) {
      frameCallbackId = els.video.requestVideoFrameCallback(onVideoFrame);
    } else {
      frameCallbackId = requestAnimationFrame(onVideoFrame);
    }
  }

  function onVideoFrame() {
    if (!buffering && mode !== 'precise') return;
    if (mode !== 'precise' || !encoder) return;
    scheduleFrame();

    var now = performance.now();
    if (lastFrameAt && now - lastFrameAt > 2500 && videoChunks.length) {
      // Tab hidden / camera stalled: pre-gap footage would make a broken clip.
      videoChunks = [];
      audioChunks = [];
      chunkBytes = 0;
      sessionStart = now;
      lastEncodedTimestamp = -1;
      nextKeyframeAt = 0;
      audioTimeOffsetUs = null;
      readyAnnounced = false;
      setStatus('Buffering was interrupted, so the old buffer was discarded and a fresh one is filling.', 'error');
    }
    lastFrameAt = now;
    if (!els.video.videoWidth) return;

    var timestamp = Math.round((now - sessionStart) * 1000);
    var frameIntervalUs = Math.round(1e6 / TARGET_FPS);
    if (timestamp - lastEncodedTimestamp < frameIntervalUs * 0.9) return;
    if (encoder.encodeQueueSize > 4) {
      droppedFrames++;
      if (!perfWarned && droppedFrames > 30) {
        perfWarned = true;
        setStatus('This device is struggling to encode at this quality, so some frames are being dropped. The Saver quality may run smoother.', 'error');
      }
      return;
    }

    if (els.mirror.checked) {
      encodeCtx.save();
      encodeCtx.translate(encodeWidth, 0);
      encodeCtx.scale(-1, 1);
      encodeCtx.drawImage(els.video, 0, 0, encodeWidth, encodeHeight);
      encodeCtx.restore();
    } else {
      encodeCtx.drawImage(els.video, 0, 0, encodeWidth, encodeHeight);
    }

    var frame;
    try {
      frame = new VideoFrame(encodeCanvas, {
        timestamp: timestamp,
        duration: frameIntervalUs
      });
    } catch (err) {
      return;
    }
    var keyFrame = timestamp >= nextKeyframeAt;
    if (keyFrame) nextKeyframeAt = timestamp + 1e6;
    try {
      encoder.encode(frame, { keyFrame: keyFrame });
      lastEncodedTimestamp = timestamp;
    } catch (err) {
      /* encoder error handler deals with persistent failures */
    }
    frame.close();
  }

  function copyChunkData(chunk) {
    var data = new ArrayBuffer(chunk.byteLength);
    chunk.copyTo(data);
    return data;
  }

  function copyMetadata(metadata) {
    if (!metadata || !metadata.decoderConfig) return null;
    var config = {};
    Object.keys(metadata.decoderConfig).forEach(function (key) {
      var value = metadata.decoderConfig[key];
      config[key] = (value instanceof ArrayBuffer) ? value.slice(0) : value;
    });
    return { decoderConfig: config };
  }

  function onVideoChunk(chunk, metadata) {
    var data = copyChunkData(chunk);
    videoChunks.push({
      data: data,
      timestamp: chunk.timestamp,
      duration: chunk.duration || Math.round(1e6 / TARGET_FPS),
      type: chunk.type,
      meta: copyMetadata(metadata)
    });
    chunkBytes += data.byteLength;
    pruneRingBuffer();
  }

  function pruneRingBuffer() {
    if (!videoChunks.length) return;
    var last = videoChunks[videoChunks.length - 1];
    var retainSeconds = clamp(Math.max(60, selectedSeconds() + 2), 60, MAX_RETAIN_SECONDS);
    var cutoff = last.timestamp - retainSeconds * 1e6;

    function dropBeforeKeyframe(limitTimestamp, byteCap) {
      var dropIndex = -1;
      for (var i = 1; i < videoChunks.length; i++) {
        if (videoChunks[i].type !== 'key') continue;
        if (videoChunks[i].timestamp <= limitTimestamp) dropIndex = i;
        else break;
      }
      if (byteCap) {
        while (chunkBytes > MAX_BUFFER_BYTES) {
          var nextKey = -1;
          for (var j = Math.max(1, dropIndex + 1); j < videoChunks.length; j++) {
            if (videoChunks[j].type === 'key') { nextKey = j; break; }
          }
          if (nextKey === -1) break;
          dropIndex = nextKey;
          var bytes = 0;
          for (var k = 0; k < dropIndex; k++) bytes += videoChunks[k].data.byteLength;
          if (chunkBytes - bytes <= MAX_BUFFER_BYTES) break;
        }
      }
      if (dropIndex > 0) {
        var removed = videoChunks.splice(0, dropIndex);
        removed.forEach(function (c) { chunkBytes -= c.data.byteLength; });
      }
    }
    dropBeforeKeyframe(cutoff, true);

    if (videoChunks.length && audioChunks.length) {
      var audioCutoff = videoChunks[0].timestamp - 1e6;
      var keepFrom = audioChunks.findIndex(function (c) { return c.timestamp >= audioCutoff; });
      if (keepFrom > 0) {
        var removedAudio = audioChunks.splice(0, keepFrom);
        removedAudio.forEach(function (c) { chunkBytes -= c.data.byteLength; });
      }
    }
  }

  function startAudioEncoding() {
    audioNote = '';
    if (!els.mic.checked || !audioTrack) return;
    if (!window.AudioEncoder || !window.MediaStreamTrackProcessor) {
      audioNote = 'sound could not be encoded in precise mode, video only';
      return;
    }
    var processor;
    try {
      processor = new MediaStreamTrackProcessor({ track: audioTrack });
    } catch (err) {
      audioNote = 'sound could not be encoded in precise mode, video only';
      return;
    }
    audioReader = processor.readable.getReader();

    function configureAudio(audioData) {
      audioSampleRate = audioData.sampleRate;
      audioChannels = audioData.numberOfChannels;
      // AAC first (plays everywhere); Opus as a fallback so clips still get
      // sound on browsers whose AAC encoder is unavailable.
      var configs = [
        { muxerCodec: 'aac', config: { codec: 'mp4a.40.2', sampleRate: audioSampleRate, numberOfChannels: audioChannels, bitrate: 128000, aac: { format: 'aac' } } },
        { muxerCodec: 'aac', config: { codec: 'mp4a.40.2', sampleRate: audioSampleRate, numberOfChannels: audioChannels, bitrate: 128000 } },
        { muxerCodec: 'opus', config: { codec: 'opus', sampleRate: 48000, numberOfChannels: audioChannels, bitrate: 128000 } }
      ];
      function tryConfig(index) {
        if (index >= configs.length) {
          audioNote = 'sound could not be encoded in precise mode, video only';
          return Promise.resolve(false);
        }
        return AudioEncoder.isConfigSupported(configs[index].config).then(function (support) {
          if (!support.supported) return tryConfig(index + 1);
          audioEncoder = new AudioEncoder({
            output: function (chunk, metadata) {
              var data = copyChunkData(chunk);
              audioChunks.push({
                data: data,
                timestamp: chunk.timestamp + (audioTimeOffsetUs || 0),
                duration: chunk.duration || 0,
                type: chunk.type,
                meta: copyMetadata(metadata)
              });
              chunkBytes += data.byteLength;
            },
            error: function () {
              audioNote = 'sound encoding stopped, video only';
              audioEncoder = null;
            }
          });
          audioCodec = configs[index].muxerCodec;
          audioEncoder.configure(support.config || configs[index].config);
          return true;
        }).catch(function () { return tryConfig(index + 1); });
      }
      return tryConfig(0);
    }

    function readLoop() {
      if (!audioReader) return;
      audioReader.read().then(function (result) {
        if (result.done) return;
        var audioData = result.value;
        var proceed = function () {
          if (audioTimeOffsetUs == null) {
            audioTimeOffsetUs = Math.round((performance.now() - sessionStart) * 1000) - audioData.timestamp;
          }
          if (audioEncoder && audioEncoder.state === 'configured') {
            try { audioEncoder.encode(audioData); } catch (err) {}
          }
          audioData.close();
          readLoop();
        };
        if (!audioEncoder && !audioNote) {
          configureAudio(audioData).then(proceed);
        } else {
          proceed();
        }
      }).catch(function () { /* reader cancelled on stop */ });
    }
    readLoop();
  }

  function savePrecise(auto) {
    if (!videoChunks.length) {
      setStatus('Nothing to save yet - give the buffer a moment to fill.', 'error');
      return;
    }
    var wanted = selectedSeconds();
    var last = videoChunks[videoChunks.length - 1];
    var endTimestamp = last.timestamp + (last.duration || 0);
    var cutoff = endTimestamp - wanted * 1e6;
    var startIndex = 0;
    for (var i = 0; i < videoChunks.length; i++) {
      if (videoChunks[i].type === 'key' && videoChunks[i].timestamp <= cutoff) startIndex = i;
      if (videoChunks[i].timestamp > cutoff) break;
    }
    var selectedVideo = videoChunks.slice(startIndex);
    var startTimestamp = selectedVideo[0].timestamp;
    var selectedAudio = audioChunks.filter(function (c) { return c.timestamp >= startTimestamp; });
    var duration = (endTimestamp - startTimestamp) / 1e6;

    try {
      var target = new window.Mp4Muxer.ArrayBufferTarget();
      var muxerOptions = {
        target: target,
        video: { codec: 'avc', width: encodeWidth, height: encodeHeight },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset'
      };
      if (selectedAudio.length && audioSampleRate) {
        muxerOptions.audio = {
          codec: audioCodec,
          sampleRate: audioCodec === 'opus' ? 48000 : audioSampleRate,
          numberOfChannels: audioChannels || 1
        };
      }
      var muxer = new window.Mp4Muxer.Muxer(muxerOptions);

      var videoMeta = null;
      for (var m = startIndex; m >= 0; m--) {
        if (videoChunks[m].meta) { videoMeta = videoChunks[m].meta; break; }
      }
      selectedVideo.forEach(function (chunk, index) {
        muxer.addVideoChunk(new EncodedVideoChunk({
          type: chunk.type,
          timestamp: chunk.timestamp - startTimestamp,
          duration: chunk.duration,
          data: chunk.data
        }), index === 0 ? videoMeta : undefined);
      });
      var audioMeta = null;
      for (var a = 0; a < audioChunks.length; a++) {
        if (audioChunks[a].meta) { audioMeta = audioChunks[a].meta; break; }
      }
      selectedAudio.forEach(function (chunk, index) {
        muxer.addAudioChunk(new EncodedAudioChunk({
          type: chunk.type,
          timestamp: chunk.timestamp - startTimestamp,
          duration: chunk.duration,
          data: chunk.data
        }), index === 0 ? audioMeta : undefined);
      });
      muxer.finalize();
      var blob = new Blob([target.buffer], { type: 'video/mp4' });
      addClip(blob, duration, 'mp4', auto);
    } catch (err) {
      setStatus('That replay could not be packaged (' + (err.message || 'unknown error') +
        '). Buffering is still running - try saving again.', 'error');
    }
  }

  /* ---------------- compatibility mode (staggered MediaRecorders) ---------------- */

  function probeCompatMimeType() {
    var candidates = [
      'video/mp4;codecs="avc1.640028,mp4a.40.2"',
      'video/mp4',
      'video/webm;codecs="vp9,opus"',
      'video/webm;codecs="vp8,opus"',
      'video/webm'
    ];
    if (!window.MediaRecorder) return '';
    for (var i = 0; i < candidates.length; i++) {
      if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
    }
    return '';
  }

  function setupCompat() {
    mode = 'compat';
    compatMimeType = probeCompatMimeType();
    compatExtension = compatMimeType.indexOf('mp4') !== -1 ? 'mp4' : 'webm';
    segmentIntervalSec = clamp(Math.round(selectedSeconds() / 5), 2, 10);
    recorders = [];
    startSegment();
    clearInterval(segmentTimer);
    segmentTimer = setInterval(startSegment, segmentIntervalSec * 1000);
  }

  function startSegment() {
    if (!stream || mode !== 'compat' || !window.MediaRecorder) return;
    var quality = QUALITY[els.quality.value] || QUALITY.balanced;
    var options = { videoBitsPerSecond: quality.bitrate, audioBitsPerSecond: 128000 };
    if (compatMimeType) options.mimeType = compatMimeType;
    var rec;
    try {
      rec = new MediaRecorder(stream, options);
    } catch (err) {
      try { rec = new MediaRecorder(stream); } catch (err2) { return; }
    }
    var entry = {
      rec: rec,
      chunks: [],
      bytes: 0,
      startedAt: performance.now(),
      saved: false,
      discard: false,
      auto: false,
      timer: null
    };
    rec.ondataavailable = function (event) {
      if (event.data && event.data.size) {
        entry.chunks.push(event.data);
        entry.bytes += event.data.size;
      }
    };
    rec.onstop = function () {
      clearTimeout(entry.timer);
      recorders = recorders.filter(function (r) { return r !== entry; });
      if (entry.saved && entry.chunks.length) {
        var type = (compatMimeType || rec.mimeType || 'video/webm').split(';')[0];
        var blob = new Blob(entry.chunks, { type: type });
        var duration = entry.savedDuration ||
          (performance.now() - entry.startedAt) / 1000;
        saving = false;
        addClip(blob, duration, compatExtension, entry.auto);
      } else if (entry.saved) {
        saving = false;
        setStatus('That replay came out empty. Buffering is still running - try saving again.', 'error');
      }
      updateUi();
    };
    rec.onerror = function () {
      recorders = recorders.filter(function (r) { return r !== entry; });
    };
    recorders.push(entry);
    try {
      rec.start(1000);
    } catch (err) {
      recorders = recorders.filter(function (r) { return r !== entry; });
      return;
    }
    var lifetimeMs = (selectedSeconds() + segmentIntervalSec + 2) * 1000;
    entry.timer = setTimeout(function () {
      if (!entry.saved && rec.state !== 'inactive') {
        entry.discard = true;
        try { rec.stop(); } catch (err) {}
      }
    }, lifetimeMs);
  }

  function restartCompatSegments(reason) {
    recorders.forEach(function (r) {
      clearTimeout(r.timer);
      r.discard = true;
      if (r.rec.state !== 'inactive') {
        try { r.rec.stop(); } catch (err) {}
      }
    });
    recorders = [];
    sessionStart = performance.now();
    readyAnnounced = false;
    setupCompat();
    setStatus(reason + ' The buffer is refilling.');
    updateUi();
  }

  function saveCompat(auto) {
    if (!recorders.length) {
      setStatus('Nothing to save yet - give the buffer a moment to fill.', 'error');
      return;
    }
    var wanted = selectedSeconds();
    var now = performance.now();
    var byAge = recorders.slice().sort(function (a, b) {
      return (now - a.startedAt) - (now - b.startedAt);
    });
    var chosen = null;
    // Smallest overshoot that still contains the full requested length.
    for (var i = 0; i < byAge.length; i++) {
      if ((now - byAge[i].startedAt) / 1000 >= wanted) { chosen = byAge[i]; break; }
    }
    if (!chosen) chosen = byAge[byAge.length - 1]; // still filling: oldest partial
    chosen.saved = true;
    chosen.auto = !!auto;
    chosen.savedDuration = (now - chosen.startedAt) / 1000;
    saving = true;
    updateUi();
    try {
      chosen.rec.stop();
    } catch (err) {
      saving = false;
      setStatus('That replay could not be saved. Buffering is still running - try again.', 'error');
      updateUi();
    }
    // Keep coverage: a fresh segment starts right away.
    startSegment();
  }

  function saveReplay(auto) {
    if (!buffering || saving) return;
    if (availableSeconds() < 0.5) {
      setStatus('Nothing to save yet - give the buffer a moment to fill.', 'error');
      return;
    }
    if (mode === 'precise') savePrecise(auto);
    else if (mode === 'compat') saveCompat(auto);
    updateUi();
  }

  /* ---------------- auto-save on loud sound ---------------- */

  function startAutoSaveAnalyser() {
    stopAutoSaveAnalyser();
    if (!buffering || !els.mic.checked || !els.autoSave.checked || !stream) return;
    try {
      var AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      audioCtx = new AudioContextClass();
      var source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      var samples = new Float32Array(analyser.fftSize);
      levelTimer = setInterval(function () {
        if (!analyser || !buffering) return;
        analyser.getFloatTimeDomainData(samples);
        var sum = 0;
        for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        var rms = Math.sqrt(sum / samples.length);
        var threshold = 0.38 - Number(els.sensitivity.value) * 0.032;
        var cooldownMs = (selectedSeconds() + 2) * 1000;
        if (rms > threshold &&
            performance.now() - lastAutoSaveAt > cooldownMs &&
            availableSeconds() >= Math.min(selectedSeconds(), 5)) {
          lastAutoSaveAt = performance.now();
          saveReplay(true);
        }
      }, 120);
    } catch (err) {
      stopAutoSaveAnalyser();
    }
  }

  function stopAutoSaveAnalyser() {
    clearInterval(levelTimer);
    levelTimer = null;
    analyser = null;
    if (audioCtx) {
      audioCtx.close().catch(function () {});
      audioCtx = null;
    }
  }

  /* ---------------- events ---------------- */

  function onDurationChanged() {
    updateUi();
    if (buffering && mode === 'compat') {
      restartCompatSegments('Replay length changed to ' + selectedSeconds() + 's.');
    } else if (buffering) {
      readyAnnounced = availableSeconds() >= selectedSeconds();
      setStatus('Replay length is now ' + selectedSeconds() + 's. The buffer already holds ' +
        formatDuration(availableSeconds()) + '.');
    }
  }

  function bindEvents() {
    els.start.addEventListener('click', function () { startBuffering(); });
    els.stop.addEventListener('click', function () {
      stopBuffering();
      setStatus(clips.length
        ? 'Buffering stopped. Download your saved replays below before leaving this tab.'
        : 'Buffering stopped.');
    });
    els.save.addEventListener('click', function () { saveReplay(false); });
    els.downloadAll.addEventListener('click', downloadAllAsZip);

    els.presets.forEach(function (btn) {
      btn.addEventListener('click', function () {
        els.presets.forEach(function (b) {
          b.classList.toggle('is-on', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        els.customSeconds.value = '';
        onDurationChanged();
      });
    });
    els.customSeconds.addEventListener('change', function () {
      var value = Number(els.customSeconds.value);
      if (value) {
        value = clamp(Math.round(value), 5, 120);
        els.customSeconds.value = value;
        els.presets.forEach(function (b) {
          b.classList.remove('is-on');
          b.setAttribute('aria-pressed', 'false');
        });
      }
      onDurationChanged();
    });

    els.quality.addEventListener('change', function () {
      restartBuffering('Quality changed.');
    });
    els.facing.addEventListener('change', function () {
      updateUi();
      restartBuffering('Camera changed.');
    });
    els.mic.addEventListener('change', function () {
      els.autoSave.disabled = !els.mic.checked;
      if (!els.mic.checked) els.autoSave.checked = false;
      els.sensitivity.disabled = !(els.mic.checked && els.autoSave.checked);
      restartBuffering(els.mic.checked ? 'Microphone on.' : 'Microphone off.');
    });
    els.mirror.addEventListener('change', function () {
      if (buffering && mode === 'compat' && els.mirror.checked) {
        setStatus('Note: mirroring the saved video only applies in precise mode; compatibility clips are recorded as the camera sees them.', 'error');
      }
    });
    els.autoSave.addEventListener('change', function () {
      els.sensitivity.disabled = !(els.mic.checked && els.autoSave.checked);
      if (buffering) {
        startAutoSaveAnalyser();
        setStatus(els.autoSave.checked
          ? 'Auto-save on: a sudden loud sound will save a replay by itself.'
          : 'Auto-save off.');
      }
    });

    els.switchCamera.addEventListener('click', function () {
      if (cameraDevices.length > 1) {
        cameraDeviceIndex = (cameraDeviceIndex + 1) % cameraDevices.length;
        setStatus('Switching camera - the buffer will restart.');
        startBuffering(cameraDevices[cameraDeviceIndex].deviceId);
      } else {
        els.facing.value = els.facing.value === 'environment' ? 'user' : 'environment';
        restartBuffering('Camera changed.');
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
          setStatus('The torch could not be switched on this device.', 'error');
        });
    });
    els.zoom.addEventListener('input', function () {
      if (!videoTrack) return;
      videoTrack.applyConstraints({ advanced: [{ zoom: Number(els.zoom.value) }] }).catch(function () {});
    });

    document.addEventListener('keydown', function (event) {
      if (!buffering) return;
      var tag = (event.target && event.target.tagName) || '';
      if (/INPUT|SELECT|TEXTAREA/.test(tag)) return;
      if (event.code === 'Space' || event.key === ' ' || event.key === 's' || event.key === 'S') {
        if (tag === 'BUTTON' && event.code === 'Space') return; // let the button work normally
        event.preventDefault();
        saveReplay(false);
      }
    });

    els.clips.addEventListener('play', function (event) {
      Array.prototype.forEach.call(els.clips.querySelectorAll('video'), function (video) {
        if (video !== event.target) video.pause();
      });
    }, true);

    var hiddenAt = 0;
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        hiddenAt = performance.now();
      } else if (buffering) {
        requestWakeLock();
        if (hiddenAt && performance.now() - hiddenAt > 2500 && mode === 'compat') {
          restartCompatSegments('The tab was hidden, so the old buffer was discarded.');
        }
        hiddenAt = 0;
      }
    });
    window.addEventListener('pagehide', function () {
      if (buffering) stopBuffering();
    });
    window.addEventListener('beforeunload', function (event) {
      if (clips.some(function (c) { return !c.downloaded; })) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  /* ---------------- init ---------------- */

  bindEvents();
  renderClips();
  if (!window.isSecureContext || !cameraSupported()) {
    setStatus('Camera access needs HTTPS (or localhost) and a supported browser.', 'error');
  } else if (!window.Mp4Muxer) {
    setStatus('Precise mode library did not load, so compatibility mode will be used when you start.');
  }
  updateUi();
})();
