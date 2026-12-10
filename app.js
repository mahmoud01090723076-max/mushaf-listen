(function () {
  'use strict';

  var D = window.MUSHAF_DATA;
  var AR = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  var CDN = 'https://cdn.jsdelivr.net/gh/';
  var STORE = 'mushaf-listen-v1';

  function $(id) { return document.getElementById(id); }
  function ar(n) { return String(n).replace(/[0-9]/g, function (d) { return AR[+d]; }); }
  function pad3(n) { n = String(n); while (n.length < 3) { n = '0' + n; } return n; }
  function mmss(s) {
    if (!isFinite(s) || s < 0) { s = 0; }
    s = Math.floor(s);
    var m = Math.floor(s / 60), x = s % 60;
    return ar(m) + ':' + (x < 10 ? '٠' : '') + ar(x);
  }
  function expand(r) {
    var out = [];
    r.split(',').forEach(function (part) {
      var m = part.split('-');
      if (m.length === 2) { for (var i = +m[0]; i <= +m[1]; i++) { out.push(i); } }
      else { out.push(+m[0]); }
    });
    return out;
  }
  function norm(s) {
    return String(s)
      .replace(/[\u064B-\u0652\u0670\u06D6-\u06ED]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/[٠-٩]/g, function (d) { return String(AR.indexOf(d)); })
      .trim();
  }

  var surahByN = {};
  D.surahs.forEach(function (s) { surahByN[s.n] = s; });

  var audio = $('audio');
  var player = $('player');
  var state = { edition: null, surah: null, ayahs: [], idx: 0, dragging: false, skipping: 0,
                srcs: [], srcIdx: 0, wantPlay: false };
  window.__mushafStats = { fallbacks: 0, skips: 0, lastFallback: null };
  var prefetcher = null;
  var hintTimer = null;

  // ---------- editions ----------
  function editionById(id) {
    for (var i = 0; i < D.editions.length; i++) { if (D.editions[i].id === id) { return D.editions[i]; } }
    return D.editions[0];
  }

  function renderEditions() {
    var box = $('editions');
    box.innerHTML = '';
    D.editions.forEach(function (ed) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = ed.label;
      b.setAttribute('aria-pressed', String(ed.id === state.edition.id));
      b.addEventListener('click', function () { switchEdition(ed.id); });
      box.appendChild(b);
    });
    $('reciterLine').textContent = state.edition.reciter;
    $('editionNote').textContent = state.edition.repo.split('/')[1] + ' @ ' + state.edition.sha.slice(0, 7);
  }

  function switchEdition(id) {
    if (id === state.edition.id) { return; }
    var wasPlaying = !audio.paused && state.surah;
    var t = audio.currentTime || 0;
    var curAyah = state.ayahs[state.idx];
    state.edition = editionById(id);
    renderEditions();
    renderSurahs($('search').value);
    if (state.surah) {
      var list = ayahsFor(state.surah);
      if (!list.length) { return; }
      var i = list.indexOf(curAyah);
      if (i < 0) { i = Math.min(state.idx, list.length - 1); }
      state.ayahs = list;
      load(i, { autoplay: wasPlaying, seek: i === list.indexOf(curAyah) ? t : 0 });
    }
  }

  // ---------- data helpers ----------
  function ayahsFor(n) {
    var r = state.edition.files[pad3(n)];
    return r ? expand(r) : [];
  }
  function fileFor(ayah) { return pad3(state.surah) + pad3(ayah) + '.mp3'; }
  function urlFor(ed, file) { return CDN + ed.repo + '@' + ed.sha + '/' + file; }
  function rawFor(ed, file) { return 'https://raw.githubusercontent.com/' + ed.repo + '/' + ed.sha + '/' + file; }
  // Source order for one ayah: jsDelivr first, then raw.githubusercontent at the same pinned
  // sha (slower, and it sends content-disposition, but it serves audio/mpeg with ranges and an
  // <audio> element does not care about the disposition). Skip only when both fail.
  function sourcesFor(ed, file) { return [urlFor(ed, file), rawFor(ed, file)]; }
  function currentUrl() { return state.srcs[state.srcIdx] || urlFor(state.edition, fileFor(state.ayahs[state.idx])); }

  function isComplete(n) {
    var s = surahByN[n];
    var list = ayahsFor(n);
    if (!list.length) { return false; }
    var have = {};
    list.forEach(function (a) { have[a] = true; });
    for (var i = 1; i <= s.ayat; i++) { if (!have[i]) { return false; } }
    return true;
  }

  // ---------- surah list ----------
  function renderSurahs(query) {
    var box = $('surahList');
    box.innerHTML = '';
    var q = norm(query || '');
    var shown = 0;
    D.surahs.forEach(function (s) {
      var list = ayahsFor(s.n);
      if (!list.length) { return; }
      if (q && norm(s.name).indexOf(q) < 0 && String(s.n).indexOf(q) < 0) { return; }
      shown++;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'surah';
      if (state.surah === s.n) { b.setAttribute('aria-current', 'true'); }
      var full = isComplete(s.n);
      var count = full ? (ar(s.ayat) + ' آية') : (ar(list.filter(function (x) { return x > 0; }).length) + ' من ' + ar(s.ayat));
      b.innerHTML = '<span class="num">' + ar(s.n) + '</span>' +
        '<span class="nm">' + s.name + '</span>' +
        '<span class="cnt">' + count + (full ? ' ✓' : '') + '</span>';
      b.addEventListener('click', function () {
        selectSurah(s.n, null, true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      box.appendChild(b);
    });
    if (!shown) {
      var p = document.createElement('p');
      p.style.color = '#9db6b0';
      p.textContent = 'لا سورة بهذا الاسم.';
      box.appendChild(p);
    }
  }

  // ---------- player ----------
  function selectSurah(n, ayah, autoplay) {
    var list = ayahsFor(n);
    if (!list.length) { return; }
    state.surah = n;
    state.ayahs = list;
    var i = ayah == null ? 0 : list.indexOf(ayah);
    if (i < 0) { i = 0; }
    player.hidden = false;
    renderSurahs($('search').value);
    renderStrip();
    load(i, { autoplay: autoplay !== false });
  }

  function load(i, opt) {
    opt = opt || {};
    if (!state.ayahs.length) { return; }
    state.idx = Math.max(0, Math.min(i, state.ayahs.length - 1));
    state.skipping = 0;
    state.srcs = sourcesFor(state.edition, fileFor(state.ayahs[state.idx]));
    state.srcIdx = 0;
    audio.src = state.srcs[0];
    audio.load();
    if (opt.seek) {
      audio.addEventListener('loadedmetadata', function once() {
        audio.removeEventListener('loadedmetadata', once);
        try { audio.currentTime = opt.seek; } catch (e) {}
      });
    }
    paintNow();
    state.wantPlay = opt.autoplay !== false;
    if (opt.autoplay !== false) {
      var p = audio.play();
      if (p && p.catch) { p.catch(function () { showHint('اضغط ▶ للتشغيل'); }); }
    }
    updateMediaSession();
    saveState();
    syncHash();
    prefetchNext();
  }

  function paintNow() {
    var s = surahByN[state.surah];
    var a = state.ayahs[state.idx];
    $('nowSurah').textContent = s.name;
    $('nowAyah').textContent = a === 0 ? 'البسملة' : ('الآية ' + ar(a) + ' / ' + ar(state.ayahs.filter(function (x) { return x > 0; }).length));
    $('play').textContent = audio.paused ? '▶' : '⏸';
    $('play').setAttribute('aria-label', audio.paused ? 'تشغيل' : 'إيقاف مؤقت');
    var strip = $('ayahStrip');
    Array.prototype.forEach.call(strip.children, function (c, k) {
      if (k === state.idx) { c.setAttribute('aria-current', 'true'); } else { c.removeAttribute('aria-current'); }
    });
    var cur = strip.children[state.idx];
    if (cur && cur.scrollIntoView) {
      try { cur.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); } catch (e) { cur.scrollIntoView(false); }
    }
  }

  function renderStrip() {
    var strip = $('ayahStrip');
    strip.innerHTML = '';
    state.ayahs.forEach(function (a, k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = a === 0 ? 'بسملة' : ar(a);
      b.addEventListener('click', function () { load(k, { autoplay: true }); });
      strip.appendChild(b);
    });
  }

  function next() {
    if (state.idx + 1 < state.ayahs.length) { load(state.idx + 1, { autoplay: true }); }
    else { audio.pause(); showHint('انتهت السورة'); }
  }
  function prev() {
    if (state.idx > 0) { load(state.idx - 1, { autoplay: true }); }
    else { audio.currentTime = 0; }
  }

  function showHint(msg) {
    var h = $('hint');
    h.textContent = msg;
    h.hidden = false;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { h.hidden = true; }, 4000);
  }

  function prefetchNext() {
    if (prefetcher) { try { prefetcher.src = ''; } catch (e) {} prefetcher = null; }
    if (state.idx + 1 >= state.ayahs.length) { return; }
    if (navigator.connection && navigator.connection.saveData) { return; }
    var f = pad3(state.surah) + pad3(state.ayahs[state.idx + 1]) + '.mp3';
    prefetcher = new Audio();
    prefetcher.preload = 'auto';
    prefetcher.src = urlFor(state.edition, f);
  }

  // ---------- progress ----------
  function paintProgress() {
    var d = audio.duration;
    var pct = d ? (audio.currentTime / d) * 100 : 0;
    $('barfill').style.width = pct.toFixed(2) + '%';
    $('bar').setAttribute('aria-valuenow', String(Math.round(pct)));
    $('tcur').textContent = mmss(audio.currentTime);
    $('tdur').textContent = mmss(d);
  }

  function seekTo(clientX) {
    var bar = $('bar');
    var r = bar.getBoundingClientRect();
    var ratio = (r.right - clientX) / r.width; // RTL: time grows right -> left
    ratio = Math.max(0, Math.min(1, ratio));
    if (isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = ratio * audio.duration;
      paintProgress();
    }
  }

  var bar = $('bar');
  bar.addEventListener('pointerdown', function (e) {
    state.dragging = true;
    bar.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  });
  bar.addEventListener('pointermove', function (e) { if (state.dragging) { seekTo(e.clientX); } });
  bar.addEventListener('pointerup', function () { state.dragging = false; });
  bar.addEventListener('pointercancel', function () { state.dragging = false; });
  bar.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5); }
    if (e.key === 'ArrowRight') { audio.currentTime = Math.max(0, audio.currentTime - 5); }
  });

  // ---------- audio events ----------
  audio.addEventListener('timeupdate', function () { if (!state.dragging) { paintProgress(); } });
  audio.addEventListener('loadedmetadata', function () { paintProgress(); saveState(); });
  audio.addEventListener('play', function () { $('play').textContent = '⏸'; $('play').setAttribute('aria-label', 'إيقاف مؤقت'); });
  audio.addEventListener('pause', function () { $('play').textContent = '▶'; $('play').setAttribute('aria-label', 'تشغيل'); });
  audio.addEventListener('ended', function () { saveState(); next(); });
  audio.addEventListener('error', function () {
    if (!state.surah) { return; }
    if (state.srcIdx + 1 < state.srcs.length) {
      state.srcIdx += 1;
      window.__mushafStats.fallbacks += 1;
      window.__mushafStats.lastFallback = state.srcs[state.srcIdx];
      audio.src = state.srcs[state.srcIdx];
      audio.load();
      if (state.wantPlay) {
        var pp = audio.play();
        if (pp && pp.catch) { pp.catch(function () {}); }
      }
      return;
    }
    var a = state.ayahs[state.idx];
    state.skipping++;
    window.__mushafStats.skips += 1;
    if (state.skipping > state.ayahs.length) { showHint('تعذّر تشغيل هذه السورة'); return; }
    showHint('تعذّر تحميل الآية ' + ar(a) + '، تخطٍّ…');
    setTimeout(function () {
      if (state.idx + 1 < state.ayahs.length) { load(state.idx + 1, { autoplay: true }); }
    }, 1200);
  });

  $('play').addEventListener('click', function () {
    if (!state.surah) { return; }
    if (audio.paused) { state.wantPlay = true; audio.play(); }
    else { state.wantPlay = false; audio.pause(); }
  });
  $('next').addEventListener('click', next);
  $('prev').addEventListener('click', prev);
  $('search').addEventListener('input', function (e) { renderSurahs(e.target.value); });

  // ---------- media session ----------
  function updateMediaSession() {
    if (!('mediaSession' in navigator)) { return; }
    var s = surahByN[state.surah];
    var a = state.ayahs[state.idx];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: s.name + (a === 0 ? ' — البسملة' : ' — الآية ' + ar(a)),
        artist: state.edition.reciter + ' · ' + state.edition.bitrate,
        album: 'المصحف المجوّد'
      });
      navigator.mediaSession.setActionHandler('play', function () { state.wantPlay = true; audio.play(); });
      navigator.mediaSession.setActionHandler('pause', function () { state.wantPlay = false; audio.pause(); });
      navigator.mediaSession.setActionHandler('previoustrack', prev);
      navigator.mediaSession.setActionHandler('nexttrack', next);
    } catch (e) {}
  }

  function syncHash() {
    if (!state.surah) { return; }
    try { history.replaceState(null, '', '#/' + state.surah + '/' + state.ayahs[state.idx]); } catch (e) {}
  }

  // ---------- persistence + hash ----------
  function saveState() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        edition: state.edition.id, surah: state.surah, ayah: state.ayahs[state.idx],
        time: audio.currentTime || 0
      }));
    } catch (e) {}
  }
  function readState() {
    try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; }
  }
  function readHash() {
    var m = /^#\/?(\d{1,3})(?:\/(\d{1,3}))?/.exec(location.hash || '');
    if (!m) { return null; }
    return { surah: +m[1], ayah: m[2] ? +m[2] : null };
  }

  // ---------- boot ----------
  var saved = readState();
  var hash = readHash();
  state.edition = editionById((saved && saved.edition) || D.editions[0].id);
  renderEditions();
  renderSurahs('');
  paintProgress();

  window.addEventListener('hashchange', function () {
    var h = readHash();
    if (h && ayahsFor(h.surah).length) {
      var same = state.surah === h.surah;
      selectSurah(h.surah, h.ayah, same && !audio.paused);
    }
  });

  if (hash && ayahsFor(hash.surah).length) {
    selectSurah(hash.surah, hash.ayah, false);
  } else if (saved && saved.surah && ayahsFor(saved.surah).length) {
    selectSurah(saved.surah, saved.ayah, false);
    if (saved.time) {
      audio.addEventListener('loadedmetadata', function once() {
        audio.removeEventListener('loadedmetadata', once);
        try { audio.currentTime = saved.time; } catch (e) {}
      });
    }
  }
})();
