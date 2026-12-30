(function () {
  var root = document.documentElement;
  var btn = document.getElementById('theme-toggle');
  if (!btn) return;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var storageKey = btn.getAttribute('data-storage-key') || 'library-theme';
  function current() {
    var t = root.getAttribute('data-theme');
    if (t === 'dark' || t === 'light') return t;
    return mq && mq.matches ? 'dark' : 'light';
  }
  function stored() {
    try {
      var t = localStorage.getItem(storageKey);
      return t === 'dark' || t === 'light' ? t : null;
    } catch (e) {
      return null;
    }
  }
  function label() {
    var dark = current() === 'dark';
    var text = btn.getAttribute(dark ? 'data-label-light' : 'data-label-dark');
    if (text) {
      btn.setAttribute('aria-label', text);
      btn.title = text;
    }
  }
  function apply(theme) {
    root.setAttribute('data-theme', theme);
    label();
    window.dispatchEvent(new Event('foliaroom-reading-layout-change'));
  }
  btn.addEventListener('click', function () {
    var next = current() === 'dark' ? 'light' : 'dark';
    apply(next);
    try { localStorage.setItem(storageKey, next); } catch (e) {}
  });
  if (mq) {
    var onSystemChange = function () {
      if (stored()) return;
      apply(mq.matches ? 'dark' : 'light');
    };
    if (mq.addEventListener) mq.addEventListener('change', onSystemChange);
    else if (mq.addListener) mq.addListener(onSystemChange);
  }
  window.addEventListener('storage', function (e) {
    if (e.key === storageKey && (e.newValue === 'dark' || e.newValue === 'light')) {
      apply(e.newValue);
    }
  });
  window.addEventListener('pageshow', function () {
    var saved = stored();
    if (saved) apply(saved);
  });
  label();
  // The head script adds mobile-toolbar-pending before the buttons exist.
  // Dropping it on the next frame lets the CSS transition slide them in.
  if (root.classList.contains('mobile-toolbar-pending')) {
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        root.classList.remove('mobile-toolbar-pending');
      });
    });
  }
})();
;
(function () {
  'use strict';
  var root = document.documentElement;
  var btn = document.getElementById('reading-toggle');
  var sizeBtn = document.getElementById('size-toggle');
  var panel = document.getElementById('reading-settings');
  var sizePanel = document.getElementById('size-settings');
  var options = document.getElementById('toolbar-options');
  var optionsBtn = document.getElementById('options-toggle');
  var optionsMenu = document.getElementById('options-menu');
  var sizesCard = sizePanel ? sizePanel.querySelector('.reading-sizes') : null;
  if (!btn || !sizeBtn || !panel || !sizePanel || !options || !optionsBtn || !optionsMenu || !sizesCard) return;

  var FONT_KEY = 'library-reading-font';
  var SIZE_KEY = 'library-reading-size';
  var MIN_SIZE = 14;
  var MAX_SIZE = 32;
  var FONTS = ['hei', 'kai', 'song', 'old'];
  var fontButtons = Array.prototype.slice.call(panel.querySelectorAll('[data-reading-font-option]'));

  var languageBtn = document.getElementById('language-toggle');
  var languagePanel = document.getElementById('language-settings');
  var languageButtons = languagePanel ? Array.prototype.slice.call(languagePanel.querySelectorAll('[data-language-option]')) : [];
  var languageCloseTimer = null;
  var languageEntryTimer = null;
  var languageBurstTimer = null;
  var range = document.getElementById('reading-size-range');
  var thumb = document.querySelector('.reading-size-thumb');
  var value = document.getElementById('reading-size-value');
  var currentFont = 'song';
  var currentSize = null;
  var previewSize = null;
  var scrubbing = false;
  var thumbDrag = null;
  var sizeHost = sizePanel;
  var sizePopTimer = 0;
  var lastSlotValue = null;
  var reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var mobileFonts = !!(window.matchMedia && window.matchMedia('(hover:none) and (pointer:coarse)').matches);
  var closeTimer = null;
  var sizeCloseTimer = null;
  var burstTimer = null;
  var fontEntryTimer = null;
  var thumbReleaseTimer = null;
  var pendingCommitTimer = null;
  var fontsPreloaded = false;
  var fontSamplesReady = false;
  var fontSamplesPromise = null;
  var fontPanelPending = false;
  var fontPanelPendingKeyboard = false;
  var anchorSettleTimer = null;
  var searchSettleTimer = null;
  var searchSettleTimers = [];
  var searchSettleToken = 0;
  var PROGRESS_KEY = 'library-reading-progress:' + location.pathname;
  var progressTimer = null;
  var progressReady = false;
  var progressRestoring = false;
  var progressRestoreToken = 0;
  var progressAtBottom = false;
  var progressLoadingGate = false;
  var progressLoadingStyle = null;

  function notifyReadingLayoutChange() {
    window.dispatchEvent(new Event('foliaroom-reading-layout-change'));
  }

  function readStored() {
    var font = 'song';
    var size = null;
    try {
      var savedFont = localStorage.getItem(FONT_KEY);
      if (FONTS.indexOf(savedFont) >= 0) font = savedFont;
      var savedSize = localStorage.getItem(SIZE_KEY);
      if (/^(1[4-9]|2[0-9]|3[0-2])$/.test(String(savedSize))) size = parseInt(savedSize, 10);
    } catch (e) {}
    return {font: font, size: size};
  }

  function effectiveSize() {
    if (currentSize !== null) return currentSize;
    var px = parseFloat(window.getComputedStyle(document.body).fontSize);
    return Math.round(isFinite(px) && px > 0 ? px : 18);
  }

  function updateUI() {
    fontButtons.forEach(function (option) {
      var on = option.getAttribute('data-reading-font-option') === currentFont;
      var loading = on && pendingFont === currentFont;
      option.setAttribute('aria-checked', on ? 'true' : 'false');
      if (loading) option.setAttribute('aria-busy', 'true');
      else option.removeAttribute('aria-busy');
      option.classList.toggle('is-loading', loading);
      option.tabIndex = on ? 0 : -1;
    });
    if (!range || !value) return;
    var px = previewSize !== null ? previewSize : effectiveSize();
    if (previewSize === null || !scrubbing) {
      range.value = String(px);
      updateRangeVisual(px, px);
    } else {
      var continuous = parseFloat(range.value);
      updateRangeVisual(isFinite(continuous) ? continuous : px, px);
    }
  }

  function flashSizePop() {
    sizeHost.classList.add('is-adjusting-size');
    if (sizePopTimer) window.clearTimeout(sizePopTimer);
    sizePopTimer = window.setTimeout(function () {
      sizePopTimer = 0;
      if (!scrubbing) sizeHost.classList.remove('is-adjusting-size');
    }, 650);
  }

  function renderSizeDigits(displayPx) {
    var next = String(displayPx);
    var existing = value.querySelectorAll('.reading-size-digit');
    if (existing.length && value.textContent === next) return;
    if (!existing.length) {
      var initial = parseInt(value.textContent, 10);
      if (isFinite(initial)) lastSlotValue = initial;
    }
    var direction = '';
    if (lastSlotValue !== null && lastSlotValue !== displayPx) {
      direction = displayPx > lastSlotValue ? 'up' : 'down';
    }
    if (existing.length !== next.length) {
      value.textContent = '';
      for (var j = 0; j < next.length; j += 1) {
        var fresh = document.createElement('span');
        fresh.className = 'reading-size-digit';
        fresh.textContent = next.charAt(j);
        value.appendChild(fresh);
      }
    } else {
      for (var i = 0; i < next.length; i += 1) {
        var digit = existing[i];
        if (digit.textContent === next.charAt(i)) continue;
        digit.textContent = next.charAt(i);
        digit.classList.remove('is-slot-up', 'is-slot-down');
        void digit.offsetWidth;
        if (direction) {
          digit.classList.add(direction === 'up' ? 'is-slot-up' : 'is-slot-down');
          digit.style.setProperty('--slot-delay', (i * 26) + 'ms');
        }
      }
    }
    lastSlotValue = displayPx;
  }

  function updateRangeVisual(continuous, displayPx) {
    var fraction = (continuous - MIN_SIZE) / (MAX_SIZE - MIN_SIZE);
    fraction = Math.max(0, Math.min(1, isFinite(fraction) ? fraction : 0));
    range.style.setProperty('--fill', (fraction * 100).toFixed(2) + '%');
    var sizes = range.closest ? range.closest('.reading-sizes') : null;
    if (sizes) {
      sizes.style.setProperty('--fill', (fraction * 100).toFixed(2) + '%');
      sizes.style.setProperty('--thumb-from-top', fraction.toFixed(5));
    }
    range.setAttribute('aria-valuetext', displayPx + ' px');
    renderSizeDigits(displayPx);
  }

  if (value) {
    value.addEventListener('animationend', function (event) {
      if (event.target && event.target.classList && event.target.classList.contains('reading-size-digit')) {
        event.target.classList.remove('is-slot-up', 'is-slot-down');
      }
    });
  }

  var READING_FONT_JOBS = {
    hei: [['Foliaroom Hei', '汉A'], ['Foliaroom EmDash Hei', '—']],
    kai: [['Foliaroom Kai', '汉A'], ['Foliaroom EmDash Kai', '—']],
    song: [['Foliaroom Song', '汉A'], ['Foliaroom Georgia', 'Aa'], ['Foliaroom EmDash Song', '—']],
    old: [['Foliaroom Old Han', '汉'], ['Foliaroom Old', '，。'], ['Foliaroom Georgia', 'Aa'], ['Foliaroom EmDash Old', '—']]
  };
  function readingFontJobs(font) {
    var jobs = READING_FONT_JOBS[font] || [];
    if (font === 'song') {
      var lang = root.getAttribute('data-ui-lang');
      var regional = lang === 'ja' ? 'Foliaroom Song JP' : (lang === 'ko' ? 'Foliaroom Song KR' : '');
      if (regional) jobs = [[regional, '直骨海']].concat(jobs);
    }
    return jobs;
  }
  document.addEventListener('foliaroom-ui-language', function () {
    if (currentFont !== 'song') return;
    loadReadingFont('song').then(function () {
      if (currentFont === 'song') notifyReadingLayoutChange();
    });
  });
  function ensureFontSamplesReady() {
    if (fontSamplesReady) return Promise.resolve();
    if (fontSamplesPromise) return fontSamplesPromise;
    if (!document.fonts || typeof document.fonts.load !== 'function') {
      fontSamplesReady = true;
      return Promise.resolve();
    }
    var jobs = [
      ['Foliaroom Hei Preview', '黑'],
      ['Foliaroom Kai Preview', '楷'],
      ['Foliaroom Song Preview', '宋'],
      ['Foliaroom Old Preview', '明']
    ];
    var pending = jobs.map(function (job) {
      try {
        var request = document.fonts.load('16px "' + job[0] + '"', job[1]);
        return request && request.catch ? request.catch(function () {}) : Promise.resolve();
      } catch (e) {
        return Promise.resolve();
      }
    });
    fontSamplesPromise = Promise.all(pending).then(function () {
      fontSamplesReady = true;
    }, function () {
      fontSamplesReady = true;
    });
    return fontSamplesPromise;
  }
  var READING_FONT_FILES = {
    hei: 'foliaroom-hei.woff2',
    kai: 'foliaroom-kai.woff2',
    song: 'foliaroom-song.woff2',
    old: 'foliaroom-old-han.woff2'
  };
  var readingFontPreloads = {};
  var readingFontPreloadWaiters = {};
  var fontApplyToken = 0;
  var pendingFont = null;

  function fontFaceSummary(font) {
    var jobs = readingFontJobs(font);
    var result = {loaded: true, loading: false};
    if (!document.fonts) return result;
    jobs.forEach(function (job) {
      var family = job[0];
      var found = false;
      var ready = true;
      document.fonts.forEach(function (face) {
        if (face.style && face.style !== 'normal') return;
        var name = (face.family || '').replace(/^["']|["']$/g, '');
        if (name !== family) return;
        found = true;
        if (face.status === 'loaded') return;
        ready = false;
        if (face.status === 'loading') result.loading = true;
      });
      if (!found || !ready) result.loaded = false;
    });
    return result;
  }

  function applyFont(font, persist) {
    var next = FONTS.indexOf(font) >= 0 ? font : 'song';
    var token = ++fontApplyToken;
    currentFont = next;
    if (persist) {
      try { localStorage.setItem(FONT_KEY, currentFont); } catch (e) {}
    }
    if (persist && mobileFonts && !fontFaceSummary(next).loaded) {
      // Keep the old face on screen until the newly selected one is ready;
      // this avoids presenting a fallback Song face as if it were Kai.
      pendingFont = next;
      updateUI();
      ensureReadingFontReady(next).then(function () {
        if (token !== fontApplyToken) return;
        pendingFont = null;
        root.setAttribute('data-reading-font', next);
        updateUI();
        notifyReadingLayoutChange();
        if (progressReady) scheduleProgressSave();
      });
      return;
    }
    pendingFont = null;
    if (persist) loadReadingFont(currentFont);
    root.setAttribute('data-reading-font', currentFont);
    updateUI();
    notifyReadingLayoutChange();
    if (progressReady) scheduleProgressSave();
  }

  function prioritizeReadingFont(font) {
    if (!mobileFonts || !document.head) return null;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return null;
    if (readingFontPreloads[font]) return readingFontPreloads[font];
    var file = READING_FONT_FILES[font];
    var style = document.getElementById('reading-style');
    if (!file || !style) return null;
    var state = fontFaceSummary(font);
    if (state.loaded || state.loading) return null;
    var match = style.textContent.match(new RegExp('url\\("([^"]*' + file.replace('.', '\\.') + ')"\\)'));
    if (!match) return null;
    var link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'font';
    link.type = 'font/woff2';
    link.setAttribute('crossorigin', 'anonymous');
    link.setAttribute('data-reading-font-preload', font);
    link.href = match[1];
    link._readingPreloadState = 'loading';
    readingFontPreloads[font] = link;
    readingFontPreloadWaiters[font] = [];
    function finish(state) {
      link._readingPreloadState = state;
      var waiters = readingFontPreloadWaiters[font] || [];
      readingFontPreloadWaiters[font] = [];
      waiters.forEach(function (callback) { callback(state); });
    }
    link.addEventListener('load', function () { finish('loaded'); });
    link.addEventListener('error', function () { finish('error'); });
    document.head.appendChild(link);
    return link;
  }

  function afterReadingFontPreload(font, callback) {
    var link = readingFontPreloads[font];
    if (!link || link._readingPreloadState !== 'loading') {
      callback(link ? link._readingPreloadState : 'none');
      return;
    }
    readingFontPreloadWaiters[font].push(callback);
  }

  function loadReadingFont(font) {
    var jobs = readingFontJobs(font);
    if (!jobs || !document.fonts || typeof document.fonts.load !== 'function') return Promise.resolve();
    var pending = [];
    jobs.forEach(function (job) {
      try {
        pending.push(document.fonts.load('16px "' + job[0] + '"', job[1]));
      } catch (e) {}
    });
    return pending.length ? Promise.all(pending).then(function () {}, function () {}) : Promise.resolve();
  }

  function ensureReadingFontReady(font) {
    return new Promise(function (resolve) {
      afterReadingFontPreload(font, function () {
        loadReadingFont(font).then(resolve, resolve);
      });
    });
  }

  function preloadReadingFonts() {
    if (fontsPreloaded) return;
    fontsPreloaded = true;
    if (!document.fonts || typeof document.fonts.load !== 'function') return;
    if (mobileFonts) {
      // Mobile networks are bandwidth-limited: wait for the high-priority Kai
      // preload, then fetch the remaining faces one at a time.  Kai is left as
      // preloaded bytes so selecting it only has to decode from cache.
      afterReadingFontPreload('kai', function (state) {
        var order = state === 'error' ? ['kai', 'hei', 'song', 'old'] : ['hei', 'song', 'old'];
        (function next(index) {
          if (index >= order.length) return;
          loadReadingFont(order[index]).then(function () { next(index + 1); });
        })(0);
      });
      return;
    }
    var jobs = [
      ['Foliaroom Hei', '汉A'],
      ['Foliaroom Kai', '汉A'],
      ['Foliaroom Song', '汉A'],
      ['Foliaroom Old', '，。'],
      ['Foliaroom Old Han', '汉'],
      ['Foliaroom Georgia', 'Aa'],
      ['Foliaroom EmDash Hei', '—'],
      ['Foliaroom EmDash Kai', '—'],
      ['Foliaroom EmDash Song', '—'],
      ['Foliaroom EmDash Old', '—']
    ];
    jobs.forEach(function (job) {
      try {
        var pending = document.fonts.load('16px "' + job[0] + '"', job[1]);
        if (pending && typeof pending.catch === 'function') pending.catch(function () {});
      } catch (e) {}
    });
  }

  function scheduleFontPreload() {
    // Start only after the page's current face is usable.  On a phone, give
    // Kai a high-priority preload before any background warming starts.
    function warm() {
      if (mobileFonts) prioritizeReadingFont('kai');
      if (window.requestIdleCallback) window.requestIdleCallback(preloadReadingFonts);
      else window.setTimeout(preloadReadingFonts, 600);
    }
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(warm, warm);
    } else {
      window.setTimeout(warm, 0);
    }
  }

  function applySize(size, persist) {
    if (pendingCommitTimer) {
      window.clearTimeout(pendingCommitTimer);
      pendingCommitTimer = null;
    }
    previewSize = null;
    if (size === null || size === undefined || size === '' || !isFinite(Number(size))) {
      currentSize = null;
      root.style.removeProperty('--reading-size');
    } else {
      currentSize = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number(size))));
      root.style.setProperty('--reading-size', currentSize + 'px');
    }
    if (persist) {
      try {
        if (currentSize === null) localStorage.removeItem(SIZE_KEY);
        else localStorage.setItem(SIZE_KEY, String(currentSize));
      } catch (e) {}
    }
    updateUI();
    notifyReadingLayoutChange();
    if (progressReady) scheduleProgressSave();
  }

  function isOpen(el) {
    return (el || panel).classList.contains('is-open');
  }

  function isClosing(el) {
    return (el || panel).classList.contains('is-closing');
  }

  function isEntering(el) {
    return (el || panel).classList.contains('is-entering');
  }

  // A rapid-click burst settles state immediately and skips replaying the
  // entrance/exit animations, so every click answers at once without stacking
  // or restarting heavy shadow/scale animations.
  function markBurst() {
    if (burstTimer) window.clearTimeout(burstTimer);
    burstTimer = window.setTimeout(function () { burstTimer = null; }, 260);
  }

  function focusChecked() {
    var checked = panel.querySelector('[aria-checked="true"]');
    if (checked) checked.focus();
  }

  function clearFontEntryTimer() {
    if (fontEntryTimer) {
      window.clearTimeout(fontEntryTimer);
      fontEntryTimer = null;
    }
  }

  function finishFontEntry() {
    clearFontEntryTimer();
    panel.classList.remove('is-entering');
  }

  function finishClose() {
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    finishFontEntry();
    panel.classList.remove('is-open', 'is-closing');
    panel.setAttribute('aria-hidden', 'true');
  }

  function clearLanguageEntryTimer() {
    if (languageEntryTimer) {
      window.clearTimeout(languageEntryTimer);
      languageEntryTimer = null;
    }
  }

  function finishLanguageEntry() {
    clearLanguageEntryTimer();
    if (languagePanel) languagePanel.classList.remove('is-entering');
  }

  function finishLanguageClose() {
    if (languageCloseTimer) {
      window.clearTimeout(languageCloseTimer);
      languageCloseTimer = null;
    }
    if (languageBurstTimer) {
      window.clearTimeout(languageBurstTimer);
      languageBurstTimer = null;
    }
    finishLanguageEntry();
    if (!languagePanel) return;
    languagePanel.classList.remove('is-open', 'is-closing');
    languagePanel.setAttribute('aria-hidden', 'true');
  }

  function openLanguagePanel(fromKeyboard) {
    if (!languageBtn || !languagePanel) return;
    if (languageCloseTimer) {
      window.clearTimeout(languageCloseTimer);
      languageCloseTimer = null;
    }
    var animated = !(reducedMotion && reducedMotion.matches);
    var rapid = isClosing(languagePanel) || isEntering(languagePanel) || !!languageBurstTimer;
    clearLanguageEntryTimer();
    languagePanel.classList.remove('is-closing', 'is-entering');
    languagePanel.classList.add('is-open');
    languagePanel.setAttribute('aria-hidden', 'false');
    languageBtn.setAttribute('aria-expanded', 'true');
    if (rapid) {
      if (languageBurstTimer) window.clearTimeout(languageBurstTimer);
      languageBurstTimer = window.setTimeout(function () { languageBurstTimer = null; }, 260);
    } else if (animated) {
      languagePanel.classList.add('is-entering');
      languageEntryTimer = window.setTimeout(finishLanguageEntry, 760);
    }
    if (fromKeyboard && document.activeElement === languageBtn) {
      var checked = languagePanel.querySelector('[aria-checked="true"]');
      if (checked) checked.focus();
    }
  }

  function closeLanguagePanel(returnFocus) {
    if (!languagePanel || !isOpen(languagePanel) || isClosing(languagePanel)) return;
    languageBtn.setAttribute('aria-expanded', 'false');
    languagePanel.setAttribute('aria-hidden', 'true');
    var animated = !(reducedMotion && reducedMotion.matches);
    if (!animated) {
      finishLanguageClose();
    } else if (isEntering(languagePanel) || languageBurstTimer) {
      finishLanguageClose();
    } else {
      languagePanel.classList.add('is-closing');
      languageCloseTimer = window.setTimeout(finishLanguageClose, 200);
    }
    if (returnFocus) languageBtn.focus();
  }

  function openPanel(fromKeyboard) {
    if (!fontSamplesReady) {
      if (!fontPanelPending) {
        fontPanelPending = true;
        fontPanelPendingKeyboard = !!fromKeyboard;
        ensureFontSamplesReady().then(function () {
          if (!fontPanelPending) return;
          var keyboard = fontPanelPendingKeyboard;
          fontPanelPending = false;
          if (optionsIsOpen() && !optionsIsClosing()) openPanel(keyboard);
        });
      }
      return;
    }
    fontPanelPending = false;
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    var animated = !(reducedMotion && reducedMotion.matches);
    var rapid = isClosing(panel) || isEntering(panel) || !!burstTimer;
    clearFontEntryTimer();
    panel.classList.remove('is-closing', 'is-entering');
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    btn.setAttribute('aria-expanded', 'true');
    if (rapid) {
      markBurst();
    } else if (animated) {
      panel.classList.add('is-entering');
      fontEntryTimer = window.setTimeout(finishFontEntry, 760);
    }
    if (fromKeyboard && document.activeElement === btn) focusChecked();
  }

  function closePanel(returnFocus) {
    fontPanelPending = false;
    if (!isOpen(panel) || isClosing(panel)) return;
    btn.setAttribute('aria-expanded', 'false');
    panel.setAttribute('aria-hidden', 'true');
    var animated = !(reducedMotion && reducedMotion.matches);
    if (!animated) {
      finishClose();
    } else if (isEntering(panel) || burstTimer) {
      if (isEntering(panel) || burstTimer) markBurst();
      finishClose();
    } else {
      panel.classList.add('is-closing');
      closeTimer = window.setTimeout(finishClose, 540);
    }
    if (returnFocus) btn.focus();
  }

  function finishSizeClose() {
    if (sizeCloseTimer) {
      window.clearTimeout(sizeCloseTimer);
      sizeCloseTimer = null;
    }
    sizePanel.classList.remove('is-open', 'is-closing', 'is-entering', 'size-close-from-press');
    sizePanel.setAttribute('aria-hidden', 'true');
  }

  function openSizePanel(fromKeyboard) {
    if (sizeCloseTimer) {
      window.clearTimeout(sizeCloseTimer);
      sizeCloseTimer = null;
    }
    var animated = !(reducedMotion && reducedMotion.matches);
    var rapid = isClosing(sizePanel) || isEntering(sizePanel) || !!burstTimer;
    sizePanel.classList.remove('is-closing', 'is-entering', 'size-close-from-press');
    sizePanel.classList.add('is-open');
    sizePanel.setAttribute('aria-hidden', 'false');
    sizeBtn.setAttribute('aria-expanded', 'true');
    if (rapid) {
      markBurst();
    } else if (animated) {
      sizePanel.classList.add('is-entering');
    }
    if (fromKeyboard && document.activeElement === sizeBtn) {
      try { range.focus({preventScroll: true}); } catch (e) { try { range.focus(); } catch (e2) {} }
    }
  }

  function closeSizePanel(returnFocus) {
    if (!isOpen(sizePanel) || isClosing(sizePanel)) return;
    sizeBtn.setAttribute('aria-expanded', 'false');
    sizePanel.setAttribute('aria-hidden', 'true');
    var animated = !(reducedMotion && reducedMotion.matches);
    if (!animated) {
      finishSizeClose();
    } else if (isEntering(sizePanel) || burstTimer) {
      if (isEntering(sizePanel) || burstTimer) markBurst();
      finishSizeClose();
    } else {
      var closeFromPress = sizePanel.classList.contains('size-close-from-press');
      sizePanel.classList.add('is-closing');
      sizeCloseTimer = window.setTimeout(finishSizeClose, closeFromPress ? 500 : 470);
    }
    if (returnFocus) sizeBtn.focus();
  }

  var optionsCloseTimer = null;
  var optionsEntryTimer = null;

  function optionsIsOpen() {
    return options.classList.contains('is-open');
  }

  function optionsIsClosing() {
    return options.classList.contains('is-closing');
  }

  function optionsIsEntering() {
    return options.classList.contains('is-entering');
  }

  function clearOptionsEntryTimer() {
    if (optionsEntryTimer) {
      window.clearTimeout(optionsEntryTimer);
      optionsEntryTimer = null;
    }
  }

  function finishOptionsEntry() {
    clearOptionsEntryTimer();
    options.classList.remove('is-entering');
  }

  function finishOptionsClose() {
    if (optionsCloseTimer) {
      window.clearTimeout(optionsCloseTimer);
      optionsCloseTimer = null;
    }
    finishOptionsEntry();
    options.classList.remove('is-open', 'is-closing');
    optionsBtn.setAttribute('aria-expanded', 'false');
    optionsMenu.setAttribute('aria-hidden', 'true');
  }

  function openOptions() {
    if (optionsCloseTimer) {
      window.clearTimeout(optionsCloseTimer);
      optionsCloseTimer = null;
    }
    var animated = !(reducedMotion && reducedMotion.matches);
    var rapid = optionsIsClosing() || optionsIsEntering() || !!burstTimer;
    clearOptionsEntryTimer();
    options.classList.remove('is-closing', 'is-entering');
    options.classList.add('is-open');
    optionsBtn.setAttribute('aria-expanded', 'true');
    optionsMenu.setAttribute('aria-hidden', 'false');
    if (rapid) {
      markBurst();
    } else if (animated) {
      options.classList.add('is-entering');
      optionsEntryTimer = window.setTimeout(finishOptionsEntry, 700);
    }
  }

  // Closing the options closes its children in the same frame. Every open
  // child runs its own type's close constraint; CSS derives the parent's
  // group exit from the options closing state, so the layers add up without
  // any combination-specific animation. Round-card groups close with the
  // shared .2s/.16s text-menu exit and hand off together at 200ms.
  function closeOptions(returnFocus) {
    if (!optionsIsOpen() || optionsIsClosing()) return;
    fontPanelPending = false;
    var animated = !(reducedMotion && reducedMotion.matches);
    if (isOpen(panel) && !isClosing(panel)) closePanel(false);
    if (isOpen(panel) && isClosing(panel)) {
      if (closeTimer) {
        window.clearTimeout(closeTimer);
        closeTimer = null;
      }
      closeTimer = window.setTimeout(finishClose, 200);
    }
    if (isOpen(sizePanel)) {
      if (!isClosing(sizePanel)) closeSizePanel(false);
      if (animated && !burstTimer && isClosing(sizePanel)) {
        if (sizeCloseTimer) {
          window.clearTimeout(sizeCloseTimer);
          sizeCloseTimer = null;
        }
        sizeCloseTimer = window.setTimeout(finishSizeClose, 200);
      }
    }
    if (languagePanel && isOpen(languagePanel)) {
      if (!isClosing(languagePanel)) closeLanguagePanel(false);
      if (animated && !languageBurstTimer && isClosing(languagePanel)) {
        if (languageCloseTimer) {
          window.clearTimeout(languageCloseTimer);
          languageCloseTimer = null;
        }
        languageCloseTimer = window.setTimeout(finishLanguageClose, 200);
      }
    }
    finishOptionsEntry();
    optionsBtn.setAttribute('aria-expanded', 'false');
    if (!animated || burstTimer) {
      finishOptionsClose();
    } else {
      options.classList.add('is-closing');
      optionsCloseTimer = window.setTimeout(finishOptionsClose, 200);
    }
    if (returnFocus) optionsBtn.focus();
  }

  function handlePanelAnimationEnd(event) {
    if (event.target === panel && event.animationName === 'text-menu-in') {
      panel.classList.remove('is-entering');
    } else if (event.target === sizePanel && event.animationName === 'text-menu-in') {
      sizePanel.classList.remove('is-entering');
    } else if ((event.animationName === 'font-card-stagger-in' || event.animationName === 'font-row-stagger-in') && event.target === fontButtons[fontButtons.length - 1]) {
      finishFontEntry();
    } else if (event.target === sizesCard && event.animationName === 'size-spring-in') {
      sizePanel.classList.remove('is-entering');
    }
  }

  panel.addEventListener('animationend', handlePanelAnimationEnd);
  sizePanel.addEventListener('animationend', handlePanelAnimationEnd);

  optionsBtn.addEventListener('click', function (event) {
    if (optionsIsOpen() && !optionsIsClosing()) closeOptions(false);
    else openOptions(event.detail === 0);
  });

  btn.addEventListener('click', function (event) {
    if (fontPanelPending) { fontPanelPending = false; return; }
    if (isOpen(panel) && !isClosing(panel)) closePanel(false);
    else openPanel(event.detail === 0);
  });

  sizeBtn.addEventListener('click', function (event) {
    if (isOpen(sizePanel) && !isClosing(sizePanel)) closeSizePanel(false);
    else openSizePanel(event.detail === 0);
  });

  document.addEventListener('pointerdown', function (event) {
    var fontOpen = isOpen(panel) && !isClosing(panel);
    var sizeOpen = isOpen(sizePanel) && !isClosing(sizePanel);
    var menuOpen = optionsIsOpen() && !optionsIsClosing();
    if (!fontOpen && !sizeOpen && !menuOpen) return;
    var target = event.target;
    if (options.contains(target) || panel.contains(target) || sizePanel.contains(target)) return;
    if (menuOpen) {
      // closeOptions also closes any open font/size panel in the same group exit
      closeOptions(false);
      return;
    }
    if (fontOpen) closePanel(false);
    if (sizeOpen) closeSizePanel(false);
  }, true);

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var closedPanel = false;
    if (isOpen(panel) && !isClosing(panel)) {
      var inFonts = !!(document.activeElement && panel.contains(document.activeElement));
      closePanel(false);
      if (inFonts) btn.focus();
      closedPanel = true;
    }
    if (isOpen(sizePanel) && !isClosing(sizePanel)) {
      var inSizes = !!(document.activeElement && sizePanel.contains(document.activeElement));
      closeSizePanel(false);
      if (inSizes) sizeBtn.focus();
      closedPanel = true;
    }
    if (languagePanel && isOpen(languagePanel) && !isClosing(languagePanel)) {
      var inLanguage = !!(document.activeElement && languagePanel.contains(document.activeElement));
      closeLanguagePanel(false);
      if (inLanguage) languageBtn.focus();
      closedPanel = true;
    }
    if (closedPanel) return;
    if (optionsIsOpen() && !optionsIsClosing()) closeOptions(true);
  });

  if (languageBtn && languagePanel) {
    languageBtn.addEventListener('click', function (event) {
      if (isOpen(languagePanel) && !isClosing(languagePanel)) closeLanguagePanel(false);
      else openLanguagePanel(event.detail === 0);
    });
    languageButtons.forEach(function (option, index) {
      option.addEventListener('keydown', function (event) {
        var next = null;
        if (event.key === 'ArrowRight') next = (index + 1) % languageButtons.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + languageButtons.length) % languageButtons.length;
        else if (event.key === 'ArrowDown') next = (index + 3) % languageButtons.length;
        else if (event.key === 'ArrowUp') next = (index - 3 + languageButtons.length) % languageButtons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = languageButtons.length - 1;
        else return;
        event.preventDefault();
        languageButtons[next].focus();
        languageButtons[next].click();
      });
    });
  }

  fontButtons.forEach(function (option, index) {
    option.addEventListener('click', function () {
      applyFont(option.getAttribute('data-reading-font-option'), true);
    });
    option.addEventListener('keydown', function (event) {
      var next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index + 1;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index - 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = FONTS.length - 1;
      else return;
      event.preventDefault();
      next = (next + FONTS.length) % FONTS.length;
      applyFont(FONTS[next], true);
      fontButtons[next].focus();
    });
  });

  if (range) {
    range.addEventListener('input', function () {
      var raw = parseFloat(range.value);
      if (scrubbing) {
        if (!isFinite(raw)) raw = effectiveSize();
        previewSize = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(raw)));
        updateRangeVisual(raw, previewSize);
      } else if (isFinite(raw)) {
        applySize(Math.round(raw), true);
      }
    });
    range.addEventListener('keydown', function (event) {
      var px = previewSize !== null ? previewSize : effectiveSize();
      var next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = px + 1;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = px - 1;
      else if (event.key === 'PageUp') next = px + 2;
      else if (event.key === 'PageDown') next = px - 2;
      else if (event.key === 'Home') next = MIN_SIZE;
      else if (event.key === 'End') next = MAX_SIZE;
      else return;
      event.preventDefault();
      flashSizePop();
      applySize(next, true);
    });
    var endThumbPress = function () {
      if (!scrubbing && !range.classList.contains('is-thumb-pressing')) return;
      scrubbing = false;
      thumbDrag = null;
      sizeHost.classList.remove('is-adjusting-size');
      var releaseMs = 0;
      if (range.classList.contains('is-thumb-pressing')) {
        range.classList.remove('is-thumb-pressing');
        if (thumbReleaseTimer) {
          window.clearTimeout(thumbReleaseTimer);
          thumbReleaseTimer = null;
        }
        if (!(reducedMotion && reducedMotion.matches)) {
          range.classList.add('is-thumb-releasing');
          releaseMs = 400;
          thumbReleaseTimer = window.setTimeout(function () {
            range.classList.remove('is-thumb-releasing');
            thumbReleaseTimer = null;
          }, 450);
        }
      }
      // Apply the size only after the thumb's release spring has finished.
      if (previewSize !== null) {
        if (pendingCommitTimer) window.clearTimeout(pendingCommitTimer);
        var planned = previewSize;
        pendingCommitTimer = window.setTimeout(function () {
          pendingCommitTimer = null;
          if (scrubbing) return;
          if (previewSize !== planned) return;
          previewSize = null;
          applySize(planned, true);
        }, releaseMs + 20);
      }
    };
    var beginThumbPress = function (event) {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      scrubbing = true;
      if (sizePopTimer) {
        window.clearTimeout(sizePopTimer);
        sizePopTimer = 0;
      }
      sizeHost.classList.add('is-adjusting-size');
      if (pendingCommitTimer) {
        window.clearTimeout(pendingCommitTimer);
        pendingCommitTimer = null;
      }
      if (thumbReleaseTimer) {
        window.clearTimeout(thumbReleaseTimer);
        thumbReleaseTimer = null;
      }
      range.classList.remove('is-thumb-releasing');
      range.classList.add('is-thumb-pressing');
      var sizes = range.closest ? range.closest('.reading-sizes') : null;
      var rect = sizes ? sizes.getBoundingClientRect() : null;
      var travel = 1;
      if (sizes && rect) {
        var baseHeight = parseFloat(window.getComputedStyle(sizes).height) || rect.height;
        travel = Math.max(1, baseHeight - 18) * (rect.height / baseHeight);
      }
      thumbDrag = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startValue: previewSize !== null ? previewSize : effectiveSize(),
        travel: travel
      };
      try { thumb.setPointerCapture(event.pointerId); } catch (e) {}
      try { range.focus({preventScroll: true}); } catch (e) { try { range.focus(); } catch (e2) {} }
    };
    if (thumb) {
      thumb.addEventListener('pointerdown', beginThumbPress);
      thumb.addEventListener('pointermove', function (event) {
        if (!scrubbing || !thumbDrag || event.pointerId !== thumbDrag.pointerId) return;
        var raw = thumbDrag.startValue + ((event.clientY - thumbDrag.startY) / thumbDrag.travel) * (MAX_SIZE - MIN_SIZE);
        raw = Math.min(MAX_SIZE, Math.max(MIN_SIZE, raw));
        range.value = String(raw);
        previewSize = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(raw)));
        updateRangeVisual(raw, previewSize);
      });
      var finishThumbDrag = function (event) {
        if (!thumbDrag || event.pointerId !== thumbDrag.pointerId) return;
        thumbDrag = null;
        try { thumb.releasePointerCapture(event.pointerId); } catch (e) {}
      };
      thumb.addEventListener('pointerup', finishThumbDrag);
      thumb.addEventListener('pointercancel', finishThumbDrag);
      thumb.addEventListener('lostpointercapture', function () { thumbDrag = null; });
    }
    document.addEventListener('pointerup', endThumbPress);
    document.addEventListener('pointercancel', endThumbPress);
    window.addEventListener('blur', endThumbPress);
  }

  window.addEventListener('resize', updateUI);
  function settleAnchorTarget() {
    if (!location.hash) return;
    var id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch (e) {}
    var target = document.getElementById(id);
    if (!target) return;
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    target.scrollIntoView({block: 'start'});
    root.style.scrollBehavior = prev;
  }
  function armAnchorSettle() {
    if (!location.hash) return;
    if (anchorSettleTimer) window.clearTimeout(anchorSettleTimer);
    // Native smooth scrolling keeps running; once it ends, correct any drift
    // caused by offscreen blocks becoming laid out along the way.
    anchorSettleTimer = window.setTimeout(function () {
      anchorSettleTimer = null;
      settleAnchorTarget();
    }, 2500);
  }
  window.addEventListener('hashchange', armAnchorSettle);
  function settleSearchHit() {
    var hit = document.querySelector('mark.book-search-hit');
    if (!hit) return;
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    hit.scrollIntoView({block: 'center', inline: 'nearest'});
    root.style.scrollBehavior = prev;
  }
  function armSearchSettle() {
    cancelSearchSettle();
    var token = searchSettleToken;
    // Content-visibility blocks laid out around the target shift its final
    // position.  Repeat the centring while those blocks settle, and let any
    // wheel/touch/keyboard scroll cancel these follow-ups.
    [0, 50, 120, 200, 350, 600, 1000, 1600].forEach(function (ms) {
      searchSettleTimers.push(window.setTimeout(function () {
        if (token !== searchSettleToken) return;
        settleSearchHit();
      }, ms));
    });
    searchSettleTimer = window.setTimeout(function () {
      searchSettleTimer = null;
      if (token !== searchSettleToken) return;
      settleSearchHit();
    }, 2500);
  }
  function cancelSearchSettle() {
    searchSettleToken++;
    searchSettleTimers.forEach(function (timer) { window.clearTimeout(timer); });
    searchSettleTimers = [];
    if (searchSettleTimer) {
      window.clearTimeout(searchSettleTimer);
      searchSettleTimer = null;
    }
  }
  window.addEventListener('wheel', cancelSearchSettle, {passive: true, capture: true});
  window.addEventListener('touchstart', cancelSearchSettle, {passive: true, capture: true});
  window.addEventListener('keydown', function (event) {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].indexOf(event.key) >= 0) {
      cancelSearchSettle();
    }
  }, true);
  document.addEventListener('click', function (event) {
    if (event.target && event.target.closest && event.target.closest('.book-search-result')) armSearchSettle();
  });
  document.addEventListener('submit', function (event) {
    if (event.target && event.target.matches && event.target.matches('.book-search-form')) armSearchSettle();
  });
  window.addEventListener('scrollend', function () {
    if (anchorSettleTimer) {
      window.clearTimeout(anchorSettleTimer);
      anchorSettleTimer = null;
      settleAnchorTarget();
    }
    if (searchSettleTimer) {
      window.clearTimeout(searchSettleTimer);
      searchSettleTimer = null;
      settleSearchHit();
    }
  });
  window.addEventListener('pageshow', function () {
    if (location.hash) armAnchorSettle();
  });

  function progressScrollY() {
    if (root.classList.contains('book-keyboard-scroll') && document.body
        && document.body.scrollHeight > window.innerHeight + 1) {
      return document.body.scrollTop || 0;
    }
    return window.scrollY || window.pageYOffset || 0;
  }

  function progressMaxScroll() {
    var keyboardScroll = root.classList.contains('book-keyboard-scroll') && document.body
      && document.body.scrollHeight > window.innerHeight + 1;
    var scroller = keyboardScroll ? document.body : document.documentElement;
    return Math.max(0, scroller.scrollHeight - window.innerHeight);
  }

  function progressBlockList() {
    var main = document.querySelector('main.book') || document.body;
    if (!main) return [];
    return Array.prototype.slice.call(main.children).filter(function (el) {
      if (/^(SCRIPT|STYLE|LINK|META|BUTTON|INPUT|A)$/.test(el.tagName)) return false;
      if (el.matches && el.matches('.book-search,.reading-settings,.page-scrollbar,.text-select-menu,.text-selection-overlay,.input-selection-overlay')) return false;
      return true;
    });
  }

  function scrollInstant(y) {
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollTo(0, Math.max(0, Math.round(y)));
    root.style.scrollBehavior = prev;
  }

  function saveReadingProgress() {
    if (!progressReady) return;
    var blocks = progressBlockList();
    if (!blocks.length) return;
    var vh = window.innerHeight || root.clientHeight || 0;
    var lineY = Math.max(88, Math.min(200, vh * 0.24));
    var index = -1;
    for (var i = 0; i < blocks.length; i++) {
      var r = blocks[i].getBoundingClientRect();
      if (r.height <= 0 && r.width <= 0) continue;
      index = i;
      if (r.bottom > lineY) {
        if (r.top > lineY && i > 0) index = i - 1;
        break;
      }
    }
    if (index < 0) index = 0;
    var block = blocks[index];
    var rect = block.getBoundingClientRect();
    var y = progressScrollY();
    var max = progressMaxScroll();
    var data = {
      v: 1,
      block: index,
      top: Math.round(rect.top * 10) / 10,
      scrollY: Math.round(y),
      ratio: max > 0 ? +(y / max).toFixed(5) : 0,
      bottom: progressAtBottom || y >= max - Math.max(40, Math.min(140, vh * 0.15)),
      at: Date.now()
    };
    try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(data)); } catch (e) {}
  }

  function scheduleProgressSave() {
    if (!progressReady) return;
    if (progressTimer) window.clearTimeout(progressTimer);
    progressTimer = window.setTimeout(function () {
      progressTimer = null;
      saveReadingProgress();
    }, 180);
  }

  function noteProgressScroll() {
    var y = progressScrollY();
    var max = progressMaxScroll();
    if (y >= max - 2) progressAtBottom = true;
    else if (y < max - Math.max(140, window.innerHeight * 0.5)) progressAtBottom = false;
  }

  function cancelProgressRestore() {
    if (progressLoadingGate && !progressReady) {
      progressReady = true;
      progressRestoreToken++;
      releaseProgressLoadingGate();
      return;
    }
    if (!progressRestoring) return;
    progressRestoring = false;
    progressReady = true;
    progressRestoreToken++;
  }

  function armProgressLoadingGate() {
    if (location.hash) return;
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null'); } catch (e) { saved = null; }
    if (!saved || typeof saved !== 'object') return;
    var root = document.documentElement;
    if (!root) return;
    progressLoadingGate = true;
    if (!progressLoadingStyle) {
      progressLoadingStyle = document.createElement('style');
      progressLoadingStyle.id = 'reading-progress-loading-style';
      progressLoadingStyle.textContent = 'html.reading-progress-loading body{visibility:hidden!important}';
      (document.head || root).appendChild(progressLoadingStyle);
    }
    root.classList.add('reading-progress-loading');
  }

  function releaseProgressLoadingGate() {
    if (!progressLoadingGate) return;
    progressLoadingGate = false;
    document.documentElement.classList.remove('reading-progress-loading');
  }

  function restoreReadingProgress() {
    if (progressReady) {
      releaseProgressLoadingGate();
      return;
    }
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null'); } catch (e) { saved = null; }
    if (!saved || typeof saved !== 'object') {
      progressReady = true;
      releaseProgressLoadingGate();
      return;
    }
    var blocks = progressBlockList();
    if (!blocks.length) {
      progressReady = true;
      releaseProgressLoadingGate();
      return;
    }
    var block = blocks[saved.block] || null;
    var token = ++progressRestoreToken;
    progressRestoring = true;
    function applyInstant() {
      if (token !== progressRestoreToken) return;
      var max = progressMaxScroll();
      var y;
      if (saved.bottom) {
        y = max;
      } else if (block && typeof saved.top === 'number' && isFinite(saved.top)) {
        y = progressScrollY() + block.getBoundingClientRect().top - saved.top;
      } else if (typeof saved.ratio === 'number' && isFinite(saved.ratio)) {
        y = max * saved.ratio;
      } else {
        y = Number(saved.scrollY) || 0;
      }
      if (!isFinite(y)) y = Number(saved.scrollY) || 0;
      scrollInstant(Math.max(0, Math.min(max, y)));
    }
    function settle(ms) {
      window.setTimeout(function () {
        if (token !== progressRestoreToken) return;
        applyInstant();
      }, ms);
    }
    applyInstant();
    releaseProgressLoadingGate();
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(applyInstant);
    });
    [80, 200, 420, 800].forEach(settle);
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(function () {
        if (token !== progressRestoreToken) return;
        window.requestAnimationFrame(applyInstant);
        settle(160);
      });
    }
    window.setTimeout(function () {
      if (token !== progressRestoreToken) return;
      applyInstant();
      progressRestoring = false;
      progressReady = true;
      releaseProgressLoadingGate();
    }, 1050);
  }

  function installReadingProgressGuards() {
    window.addEventListener('wheel', function (event) {
      cancelProgressRestore();
      if (event.deltaY < 0) progressAtBottom = false;
    }, {passive: true, capture: true});
    window.addEventListener('touchstart', function () {
      cancelProgressRestore();
      progressAtBottom = false;
    }, {passive: true, capture: true});
    window.addEventListener('keydown', function (event) {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].indexOf(event.key) >= 0) {
        cancelProgressRestore();
        progressAtBottom = false;
      }
    }, true);
    window.addEventListener('pointerdown', function (event) {
      if (event.target && event.target.closest
          && event.target.closest('.page-scrollbar,.book-search-scrollbar')) cancelProgressRestore();
    }, true);
    window.addEventListener('hashchange', cancelProgressRestore);
  }

  function initReadingProgress() {
    try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (e) {}
    window.addEventListener('scroll', function () {
      noteProgressScroll();
      scheduleProgressSave();
    }, {passive: true});
    document.addEventListener('scroll', function (event) {
      if (event.target === document.body) {
        noteProgressScroll();
        scheduleProgressSave();
      }
    }, {capture: true, passive: true});
    window.addEventListener('pagehide', saveReadingProgress);
    window.addEventListener('beforeunload', saveReadingProgress);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') saveReadingProgress();
    });
    if (location.hash) {
      progressReady = true;
      releaseProgressLoadingGate();
      return;
    }
    if (progressReady) {
      releaseProgressLoadingGate();
      return;
    }
    restoreReadingProgress();
  }

  window.addEventListener('storage', function (event) {
    if (event.key === FONT_KEY || event.key === SIZE_KEY || event.key === null) {
      var saved = readStored();
      applyFont(saved.font, false);
      applySize(saved.size, false);
    }
  });
  window.addEventListener('pageshow', function () {
    var saved = readStored();
    applyFont(saved.font, false);
    applySize(saved.size, false);
  });

  var initial = readStored();
  applyFont(initial.font, false);
  applySize(initial.size, false);
  ensureFontSamplesReady();
  installReadingProgressGuards();
  armProgressLoadingGate();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initReadingProgress);
  else initReadingProgress();
  if (document.readyState === 'complete') scheduleFontPreload();
  else window.addEventListener('load', scheduleFontPreload);
})();

/* The topbar size button morphs into the size card. A copy of its glyph
   occupies the same content box while the native button is hidden; clicking
   the card closes it, while a thumb drag adjusts the size without closing. */
(function () {
  'use strict';
  var sizePanel = document.getElementById('size-settings');
  var sizeToggle = document.getElementById('size-toggle');
  var options = document.getElementById('toolbar-options');
  if (!sizePanel || !sizeToggle) return;
  var card = sizePanel.querySelector('.reading-sizes');
  if (!card) return;
  var range = sizePanel.querySelector('.reading-size-range');
  var glyph = sizeToggle.querySelector('svg');
  var icon = document.createElement('span');
  icon.className = 'size-morph-icon';
  icon.setAttribute('aria-hidden', 'true');
  if (glyph) icon.appendChild(glyph.cloneNode(true));
  card.appendChild(icon);
  var press = null;
  var dragged = false;
  card.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    press = {id: event.pointerId, x: event.clientX, y: event.clientY, value: range ? range.value : null};
    dragged = false;
    if (sizePanel.classList.contains('is-closing')) event.stopPropagation();
  }, true);
  document.addEventListener('pointermove', function (event) {
    if (!press || event.pointerId !== press.id) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
        || (range && range.value !== press.value)) dragged = true;
  }, true);
  card.addEventListener('click', function (event) {
    if (!press) return;
    var moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    press = null;
    if (dragged || moved > 4) {
      dragged = false;
      return;
    }
    if (!sizePanel.classList.contains('is-open')) return;
    if (options && (!options.classList.contains('is-open') || options.classList.contains('is-closing'))) return;
    if (sizePanel.classList.contains('is-closing')) {
      sizeToggle.click();
    } else {
      sizePanel.classList.add('size-close-from-press');
      sizeToggle.click();
    }
  });
})();
;
(function () {
  'use strict';
  var MIN_THUMB = 28;

  // Both the page scrollbar and the search-card scrollbar use this single
  // formula: track * viewport / content, with the same minimum thumb length.
  function thumbLength(trackLength, viewportLength, contentLength) {
    return Math.min(trackLength, Math.max(MIN_THUMB, trackLength * viewportLength / Math.max(contentLength, 1)));
  }

  function attach(scroller, track, thumb, options) {
    options = options || {};
    var dragging = false, dragStartY = 0, dragStartThumbTop = 0, dragThumbTop = null;
    var pressMs = 120, pressHeld = false, pressBottom = false, pressStart = 0, pressTimer = null;
    function clearPressTimer() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } }
    function finishPress() { clearPressTimer(); if (!pressHeld) thumb.classList.remove('is-pressing'); }
    function startPress() {
      clearPressTimer();
      pressHeld = true; pressBottom = false; pressStart = Date.now();
      thumb.classList.add('is-pressing');
      pressTimer = window.setTimeout(function () {
        pressTimer = null;
        if (thumb.classList.contains('is-pressing')) { pressBottom = true; if (!pressHeld) finishPress(); }
      }, pressMs + 80);
    }
    function endPress() {
      if (!pressHeld) return;
      pressHeld = false;
      if (pressBottom || Date.now() - pressStart >= pressMs) finishPress();
    }
    thumb.addEventListener('transitionend', function (event) {
      if (event.target !== thumb || event.propertyName !== 'scale') return;
      if (!thumb.classList.contains('is-pressing')) return;
      pressBottom = true;
      if (!pressHeld) finishPress();
    });
    function maxScroll() { return Math.max(0, scroller.scrollHeight - scroller.clientHeight); }
    function isActive() { return !options.isActive || options.isActive(); }
    function setTop(value) { if (options.setTop) options.setTop(value); else scroller.scrollTop = value; }
    function update() {
      if (!isActive()) { track.hidden = true; return; }
      track.hidden = false;
      var trackHeight = track.getBoundingClientRect().height;
      if (!trackHeight || maxScroll() <= 0) { track.hidden = true; return; }
      var h = thumbLength(trackHeight, scroller.clientHeight, scroller.scrollHeight);
      var maxTop = trackHeight - h;
      var top;
      if (dragging && dragThumbTop !== null) {
        // While the thumb is held, follow the pointer's travel instead of
        // recomputing its position from a document height that can shrink or
        // grow underneath content-visibility and late font loading.
        dragThumbTop = Math.max(0, Math.min(maxTop, dragThumbTop));
        top = dragThumbTop;
      } else {
        top = maxTop * (scroller.scrollTop / maxScroll());
      }
      thumb.style.height = h + 'px';
      thumb.style.translate = '0 ' + top + 'px';
    }

    (options.scrollTarget || scroller).addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    window.addEventListener('load', update);
    document.addEventListener('DOMContentLoaded', update);
    window.addEventListener('pageshow', update);
    if (window.ResizeObserver && options.observeResize !== false) {
      new ResizeObserver(update).observe(options.resizeTarget || scroller);
    }
    window.requestAnimationFrame(update);
    window.setTimeout(update, 0);

    function pointerTop(clientY) {
      var rect = track.getBoundingClientRect();
      var h = thumbLength(rect.height, scroller.clientHeight, scroller.scrollHeight);
      var y = Math.max(0, Math.min(rect.height - h, clientY - rect.top - h / 2));
      return (y / Math.max(1, rect.height - h)) * maxScroll();
    }

    thumb.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return;
      dragging = true;
      dragStartY = event.clientY;
      var startTrackHeight = track.getBoundingClientRect().height;
      var startH = thumbLength(startTrackHeight, scroller.clientHeight, scroller.scrollHeight);
      var startMaxTop = Math.max(0, startTrackHeight - startH);
      dragStartThumbTop = startMaxTop * (scroller.scrollTop / Math.max(1, maxScroll()));
      dragThumbTop = dragStartThumbTop;
      thumb.classList.add('is-dragging');
      startPress();
      if (thumb.setPointerCapture) thumb.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    thumb.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      var trackHeight = track.getBoundingClientRect().height;
      var h = thumbLength(trackHeight, scroller.clientHeight, scroller.scrollHeight);
      var maxTop = trackHeight - h;
      if (maxTop <= 0 || maxScroll() <= 0) return;
      dragThumbTop = Math.max(0, Math.min(maxTop, dragStartThumbTop + (event.clientY - dragStartY)));
      setTop((dragThumbTop / maxTop) * maxScroll());
      update();
    });
    function endDrag(event) {
      if (!dragging) return;
      var releaseTop = dragThumbTop;
      var releaseTrackHeight = track.getBoundingClientRect().height;
      var releaseH = thumbLength(releaseTrackHeight, scroller.clientHeight, scroller.scrollHeight);
      var releaseMaxTop = Math.max(0, releaseTrackHeight - releaseH);
      if (releaseTop !== null && releaseMaxTop > 0 && maxScroll() > 0) {
        setTop((Math.max(0, Math.min(releaseMaxTop, releaseTop)) / releaseMaxTop) * maxScroll());
      }
      dragging = false;
      dragThumbTop = null;
      thumb.classList.remove('is-dragging');
      if (event && event.pointerId != null && thumb.releasePointerCapture) {
        try { thumb.releasePointerCapture(event.pointerId); } catch (error) {}
      }
      update();
    }
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);
    window.addEventListener('pointerup', endPress);
    window.addEventListener('pointercancel', endPress);
    window.addEventListener('blur', endPress);
    track.addEventListener('pointerdown', function (event) {
      if (event.target !== track) return;
      startPress();
      setTop(pointerTop(event.clientY));
      update();
      event.preventDefault();
    });
    track.addEventListener('wheel', function (event) {
      if (!event.deltaY) return;
      setTop(scroller.scrollTop + event.deltaY);
      update();
      event.preventDefault();
    }, { passive: false });

    return { update: update };
  }
  window.foliaroomAttachScrollbar = attach;

  var root = document.querySelector('[data-book-search]');
  var panel = root && root.querySelector('.book-search-results');
  var area = root && root.querySelector('.book-search-scroll');
  var track = root && root.querySelector('.book-search-scrollbar');
  var thumb = root && root.querySelector('.book-search-scrollbar-thumb');
  if (panel && area && track && thumb) {
    var cardBar = attach(area, track, thumb, {
      isActive: function () { return !panel.hidden && !panel.classList.contains('is-closing'); },
      observeResize: true
    });
    if (window.MutationObserver) {
      new MutationObserver(cardBar.update).observe(area.querySelector('.book-search-list'), {
        childList: true, subtree: true, characterData: true
      });
      new MutationObserver(cardBar.update).observe(panel, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
  }

  var pageTrack = document.querySelector('.page-scrollbar');
  var pageThumb = document.querySelector('.page-scrollbar-thumb');
  if (pageTrack && pageThumb) {
    attach(document.documentElement, pageTrack, pageThumb, {
      scrollTarget: window,
      observeResize: true,
      resizeTarget: document.body || document.documentElement,
      setTop: function (value) {
        var rootElement = document.documentElement;
        if (rootElement.scrollTo) rootElement.scrollTo({ top: value, left: 0, behavior: 'instant' });
        else rootElement.scrollTop = value;
      }
    });
  }
})();
;
(function () {
  'use strict';
  // Every press target uses the same .12s-per-leg transform transition; the
  // colours keep their original transitions in CSS.
  var PRESS_MS = 120;
  // Press shrink is computed at pointer-down from the visible card size:
  // clamp(4 / (visibleWidth + visibleHeight), 0.008, 0.06).  Small controls
  // get a proportionally larger shrink (but never more than 6%), while large
  // cards never drop below a perceptible 0.8% shrink (scale .992).
  var MIN_PRESS_SHRINK = 0.008;
  var MAX_PRESS_SHRINK = 0.06;
  // Drag feedback is a soft, per-axis rubber band.  Each axis starts at 2% of
  // pointer travel and approaches its asymptote gradually (no hard boundary),
  // so moving horizontally after a long vertical drag still slides the card
  // horizontally while the vertical offset stays put.
  var DRAG_LIMIT = 16;
  var DRAG_SOFT_DISTANCE = 800;
  var FOLLOW_TAU = 32;
  var SPRING_STIFFNESS = 320;
  var SPRING_DAMPING = 15;
  var DRAG_LOCK_DISTANCE = 4;
  var DESKTOP_CARD_MEDIA = window.matchMedia
    ? window.matchMedia('(hover:hover) and (pointer:fine) and (min-width:34.01em)')
    : null;
  var TARGETS = '.book-search-form, .note-composer, .note-preview, #back-link, #options-toggle, #theme-toggle, #reading-toggle, #size-toggle, #language-toggle, .reading-settings button, .reading-sizes, .book-downloads a, .book-search-result, .book-fab-btn, .book-toc-close, .book-toc-link, .text-select-menu button:not(.highlight-note-open):not(.highlight-note-trash), .highlight-menu-note, .note-editor button, .note-confirm-card button';
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var pressEl = null;
  var held = false;
  var atBottom = false;
  var legMs = PRESS_MS;
  var bottomAt = 0;
  var fallbackTimer = null;
  var pressLimits = null;
  var pressDrag = newDragState();
  var pressSuppressOutside = false;
  var noteHooks = { onPointerDownStart: null, onPointerDownTarget: null, onPointerMove: null };
  window.__foliaroomPress = {
    getState: function () {
      return {
        get pressEl() { return pressEl; },
        get containerEl() { return containerEl; },
        get held() { return held; },
        reduceMotion: reduceMotion
      };
    },
    setNoteHooks: function (hooks) {
      if (!hooks) return;
      if (typeof hooks.onPointerDownStart === 'function') noteHooks.onPointerDownStart = hooks.onPointerDownStart;
      if (typeof hooks.onPointerDownTarget === 'function') noteHooks.onPointerDownTarget = hooks.onPointerDownTarget;
      if (typeof hooks.onPointerMove === 'function') noteHooks.onPointerMove = hooks.onPointerMove;
    }
  };

  function motionOff() {
    return !!(reduceMotion && reduceMotion.matches);
  }

  function clearFallback() {
    if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  }

  // Scale around the visual centre of the part of the control actually
  // visible on screen.  Intersect its border box with the viewport and any
  // clipping scroll/overflow ancestors, then use that visible rectangle's
  // centre.  Fully visible controls use their own centre; a tall card that
  // crosses the viewport edge uses the centre of its visible portion.
  function setVisibleCenterOrigin(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    var er = el.getBoundingClientRect();
    if (!er.width || !er.height) return;
    var left = Math.max(er.left, 0);
    var top = Math.max(er.top, 0);
    var right = Math.min(er.right, window.innerWidth);
    var bottom = Math.min(er.bottom, window.innerHeight);
    if (window.getComputedStyle(el).position !== 'fixed') {
      var node = el.parentElement;
      while (node && node !== document.documentElement && node !== document.body) {
        var pcs = window.getComputedStyle(node);
        var ox = pcs.overflowX, oy = pcs.overflowY;
        if (ox !== 'visible' || oy !== 'visible') {
          var pr = node.getBoundingClientRect();
          if (ox !== 'visible') { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
          if (oy !== 'visible') { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
        }
        if (pcs.position === 'fixed') break;
        node = node.parentElement;
      }
    }
    if (!(right > left) || !(bottom > top)) return;
    var cs = window.getComputedStyle(el);
    var sx = 1, sy = 1;
    if (cs.transform && cs.transform !== 'none') {
      var m = new DOMMatrixReadOnly(cs.transform);
      sx = m.a || 1;
      sy = m.d || 1;
    }
    if (cs.scale && cs.scale !== 'none') {
      var parts = cs.scale.split(/\s+/);
      var ix = parseFloat(parts[0]);
      var iy = parts.length > 1 ? parseFloat(parts[1]) : ix;
      if (isFinite(ix)) sx *= ix;
      if (isFinite(iy)) sy *= iy;
    }
    var x = ((left + right) / 2 - er.left) / (sx || 1);
    var y = ((top + bottom) / 2 - er.top) / (sy || 1);
    el.style.transformOrigin = x.toFixed(2) + 'px ' + y.toFixed(2) + 'px';
    var visibleW = (right - left) / (sx || 1);
    var visibleH = (bottom - top) / (sy || 1);
    var shrink = Math.min(MAX_PRESS_SHRINK, Math.max(MIN_PRESS_SHRINK, 4 / (visibleW + visibleH)));
    var scale = 1 - shrink;
    el.style.setProperty('--press-scale', scale.toFixed(4));
  }

  function makeDragLimits(el, event) {
    if (motionOff()) return null;
    // Flat-layer search/TOC rows and flat sheets have no card drag or press style.
    if ((el.classList.contains('book-search-result') || el.classList.contains('book-search-results')
         || el.classList.contains('book-toc-link') || el.classList.contains('book-toc-drawer')
         || el.classList.contains('book-toc-close'))
        && !(DESKTOP_CARD_MEDIA && DESKTOP_CARD_MEDIA.matches)) return null;
    return {startX: event.clientX, startY: event.clientY};
  }

  function newDragState() {
    return {el: null, x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0, held: false, dragging: false, raf: 0, last: 0};
  }

  function stopDrag(state) {
    if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
    if (state.dragging) {
      if (state.el) state.el.classList.remove('is-press-dragging-target');
      document.documentElement.classList.remove('is-press-dragging');
      state.dragging = false;
    }
    if (state.el) state.el.style.removeProperty('translate');
    state.el = null;
    state.x = state.y = state.tx = state.ty = state.vx = state.vy = 0;
    state.held = false;
  }

  function writeDragTranslate(state) {
    if (!state.el) return;
    if (state.el.classList.contains('note-composer')) {
      // The note card is centred with translate:-50% 0. Drag feedback owns
      // the translate channel, so add its offset to that base instead of
      // replacing it (which threw the card half its width to the right).
      state.el.style.translate = 'calc(-50% + ' + state.x.toFixed(2) + 'px) ' + state.y.toFixed(2) + 'px';
    } else {
      state.el.style.translate = state.x.toFixed(2) + 'px ' + state.y.toFixed(2) + 'px';
    }
  }

  function stepDrag(state, now) {
    if (!state.el) { state.raf = 0; return; }
    var dt = Math.min(32, Math.max(0, now - state.last));
    state.last = now;
    var dtSec = dt / 1000;
    if (state.held) {
      var k = 1 - Math.exp(-dt / FOLLOW_TAU);
      var beforeX = state.x;
      var beforeY = state.y;
      state.x += (state.tx - state.x) * k;
      state.y += (state.ty - state.y) * k;
      if (dtSec > 0) {
        state.vx = (state.x - beforeX) / dtSec;
        state.vy = (state.y - beforeY) / dtSec;
      }
      if (Math.abs(state.tx - state.x) < 0.01 && Math.abs(state.ty - state.y) < 0.01) {
        state.x = state.tx;
        state.y = state.ty;
        state.vx = state.vy = 0;
        state.raf = 0;
        writeDragTranslate(state);
        return;
      }
    } else {
      // Under-damped spring rebound: a small overshoot gives the release a
      // soft, elastic settle while keeping the initial release velocity.
      var steps = Math.max(1, Math.ceil(dtSec / 0.004));
      var h = dtSec / steps;
      for (var s = 0; s < steps; s++) {
        state.vx += (-SPRING_STIFFNESS * state.x - SPRING_DAMPING * state.vx) * h;
        state.vy += (-SPRING_STIFFNESS * state.y - SPRING_DAMPING * state.vy) * h;
        state.x += state.vx * h;
        state.y += state.vy * h;
      }
      if (Math.abs(state.x) < 0.01 && Math.abs(state.y) < 0.01
          && Math.abs(state.vx) < 0.08 && Math.abs(state.vy) < 0.08) {
        state.raf = 0;
        state.el.style.removeProperty('translate');
        state.el = null;
        state.x = state.y = state.vx = state.vy = 0;
        return;
      }
    }
    writeDragTranslate(state);
    state.raf = requestAnimationFrame(function (time) { stepDrag(state, time); });
  }

  function kickDrag(state) {
    if (!state.el || state.raf) return;
    state.last = performance.now();
    state.raf = requestAnimationFrame(function (time) { stepDrag(state, time); });
  }

  function startDrag(state, el, limits) {
    stopDrag(state);
    if (!limits) return;
    state.el = el;
    state.held = true;
    state.x = state.y = state.tx = state.ty = state.vx = state.vy = 0;
  }

  function updateDragOffset(state, limits, event) {
    if (!state.el || !limits) return;
    var dxPointer = event.clientX - limits.startX;
    var dyPointer = event.clientY - limits.startY;
    if (!state.dragging && Math.abs(dxPointer) + Math.abs(dyPointer) >= DRAG_LOCK_DISTANCE) {
      state.dragging = true;
      state.el.classList.add('is-press-dragging-target');
      document.documentElement.classList.add('is-press-dragging');
    }
    var absX = Math.abs(dxPointer);
    var absY = Math.abs(dyPointer);
    state.tx = dxPointer * DRAG_LIMIT / (DRAG_SOFT_DISTANCE + absX);
    state.ty = dyPointer * DRAG_LIMIT / (DRAG_SOFT_DISTANCE + absY);
    kickDrag(state);
  }

  // Press-driven edge highlights follow the pointer: leaving the card cancels
  // the highlight because a release outside will no longer activate that
  // control.  Presses starting on the search input are exempt: the input keeps
  // focus while held, so its border highlight persists.
  function updatePressOutside(el, event) {
    if (!el || !pressSuppressOutside) return;
    var r = el.getBoundingClientRect();
    var outside = event.clientX < r.left || event.clientX > r.right
      || event.clientY < r.top || event.clientY > r.bottom;
    el.classList.toggle('is-press-outside', outside);
  }

  function releaseDrag(state) {
    if (!state.el) return;
    if (state.dragging) {
      state.el.classList.remove('is-press-dragging-target');
      document.documentElement.classList.remove('is-press-dragging');
      state.dragging = false;
    }
    state.held = false;
    state.tx = 0;
    state.ty = 0;
    if (motionOff()) { stopDrag(state); return; }
    kickDrag(state);
  }

  function finishPress() {
    clearFallback();
    if (!held && pressEl) {
      pressEl.classList.remove('is-pressing');
      pressEl.classList.remove('is-press-outside');
      pressEl.classList.remove('is-field-pressing');
      pressEl.classList.remove('is-clear-pressing');
      pressEl.classList.remove('is-expand-pressing');
      if (motionOff()) {
        pressEl.classList.remove('is-releasing');
      } else if (!pressEl.classList.contains('is-releasing')) {
        pressEl.classList.add('is-releasing');
      }
    }
  }

  function endPress() {
    if (!held || !pressEl) return;
    held = false;
    releaseDrag(pressDrag);
    pressLimits = null;
    // If the downward transition is still running, wait for its transitionend
    // so the rise starts immediately at the bottom without any timer pause.
    if (atBottom || motionOff()) finishPress();
  }

  function onTransformEnd(event) {
    if (!pressEl || event.target !== pressEl || event.propertyName !== 'transform') return;
    if (!pressEl.classList.contains('is-pressing')) {
      // The rebound has finished; the next (possibly keyboard) press starts
      // from the default centre again.
      pressEl.style.removeProperty('transform-origin');
      pressEl.style.removeProperty('--press-scale');
      pressEl.classList.remove('is-releasing');
      pressLimits = null;
      return;
    }
    atBottom = true;
    if (!held) finishPress();
  }

  // Delegated so the search result buttons, which are rendered later, are
  // covered without re-binding after every search.
  document.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (noteHooks.onPointerDownStart) noteHooks.onPointerDownStart();
    if (event.target && event.target.closest && event.target.closest('.note-composer-scrollbar, .book-toc-scrollbar')) return;
    var target = event.target && event.target.closest ? event.target.closest(TARGETS) : null;
    if (!target) return;
    if ((target.classList.contains('book-toc-link') || target.classList.contains('book-toc-close'))
        && !(DESKTOP_CARD_MEDIA && DESKTOP_CARD_MEDIA.matches)) return;
    clearFallback();
    if (pressEl) pressEl.classList.remove('is-press-outside', 'is-field-pressing', 'is-clear-pressing', 'is-expand-pressing', 'is-releasing');
    target.classList.remove('is-press-outside', 'is-field-pressing', 'is-clear-pressing', 'is-expand-pressing', 'is-releasing');
    var noteComposerTarget = target.classList.contains('note-composer');
    var searchForm = target.classList.contains('book-search-form') || noteComposerTarget;
    var fromSearchInput = !!(event.target && event.target.closest && event.target.closest('.book-search-input, .note-composer-input'));
    var fromSearchClear = !!(event.target && event.target.closest && event.target.closest('.book-search-clear'));
    // On touch devices the pressed edge highlight stays on for the whole drag,
    // even when the finger leaves the card; releasing the touch ends it.
    pressSuppressOutside = event.pointerType !== 'touch' && (!searchForm || !fromSearchInput);
    if (searchForm) {
      if (fromSearchClear) target.classList.add('is-clear-pressing');
      else target.classList.add('is-field-pressing');
    }
    if (pressEl && pressEl !== target) {
      pressEl.classList.remove('is-pressing');
    }
    pressEl = target;
    if (noteHooks.onPointerDownTarget) noteHooks.onPointerDownTarget(target);
    held = true;
    atBottom = motionOff();
    legMs = PRESS_MS;
    setVisibleCenterOrigin(target);
    pressLimits = makeDragLimits(target, event);
    startDrag(pressDrag, target, pressLimits);
    target.classList.add('is-pressing');
    bottomAt = Date.now() + (motionOff() ? 0 : legMs);
    if (!atBottom) {
      // Safety net only: normally transitionend drives the reversal.  This
      // also covers a press that starts while the same element is mid-rise.
      fallbackTimer = window.setTimeout(function () {
        fallbackTimer = null;
        if (pressEl === target && target.classList.contains('is-pressing')) {
          atBottom = true;
          if (!held) finishPress();
        }
      }, legMs + 80);
    }
  });
  document.addEventListener('pointerup', endPress);
  document.addEventListener('pointercancel', endPress);
  window.addEventListener('blur', endPress);
  document.addEventListener('transitionend', onTransformEnd, true);

  // The back link is a navigation link.  For a plain pointer click, let the
  // press finish its rise before leaving.  Modified clicks and keyboard
  // activation keep their native immediate behaviour.
  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('#back-link') : null;
    if (!link) return;
    if (event.defaultPrevented || event.button !== 0 || event.detail === 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var href = link.getAttribute('href');
    if (!href) return;
    var now = Date.now();
    var wait = Math.max(bottomAt - now, 0) + (motionOff() ? 0 : legMs) + 16;
    event.preventDefault();
    window.setTimeout(function () { window.location.href = href; }, wait);
  });

  // Container cards: only a press on a non-functional area of the card itself
  // plays the press.  A press on a link, button, result entry or scrollbar
  // inside the card belongs to that control and does not press the container.
  // Containers only shrink; their borders do not light up.
  var CONTAINERS = '.book-search-results, .book-toc-drawer, .toc, .translator-note';
  var FUNCTIONAL = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], .book-search-scrollbar, .book-toc-scrollbar';
  var containerEl = null;
  var containerHeld = false;
  var containerAtBottom = false;
  var containerTimer = null;
  var containerLimits = null;
  var containerDrag = newDragState();

  function clearContainerFallback() {
    if (containerTimer) { clearTimeout(containerTimer); containerTimer = null; }
  }
  function finishContainerPress() {
    clearContainerFallback();
    if (!containerHeld && containerEl) {
      containerEl.classList.remove('is-pressing');
      if (motionOff()) {
        containerEl.classList.remove('is-releasing');
      } else if (!containerEl.classList.contains('is-releasing')) {
        containerEl.classList.add('is-releasing');
      }
    }
  }
  function endContainerPress() {
    if (!containerHeld || !containerEl) return;
    containerHeld = false;
    releaseDrag(containerDrag);
    containerLimits = null;
    if (containerAtBottom || motionOff()) finishContainerPress();
  }

  document.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    // Large content containers (TOC, translator notes) follow the scrolling
    // page on touch screens and must not steal the touch gesture.  Their
    // press/drag handling is for fine pointers only.
    if (event.pointerType === 'touch') return;
    var target = event.target && event.target.closest ? event.target.closest(CONTAINERS) : null;
    if (!target) return;
    if (target.classList.contains('book-toc-drawer')
        && !(DESKTOP_CARD_MEDIA && DESKTOP_CARD_MEDIA.matches)) return;
    var functional = event.target.closest ? event.target.closest(FUNCTIONAL) : null;
    // The TOC is one pressable card: pressing its text links also plays the
    // card's scale feedback.  Other containers still leave functional children
    // (buttons, inputs, search entries, etc.) to their own press handling.
    if (functional && target.contains(functional)
        && !(target.classList.contains('toc') && functional.matches && functional.matches('a'))) return;
    clearContainerFallback();
    if (containerEl) containerEl.classList.remove('is-releasing');
    target.classList.remove('is-releasing');
    if (containerEl && containerEl !== target) {
      containerEl.classList.remove('is-pressing');
    }
    containerEl = target;
    containerHeld = true;
    containerAtBottom = motionOff();
    setVisibleCenterOrigin(target);
    containerLimits = makeDragLimits(target, event);
    startDrag(containerDrag, target, containerLimits);
    target.classList.add('is-pressing');
    if (!containerAtBottom) {
      containerTimer = window.setTimeout(function () {
        containerTimer = null;
        if (containerEl === target && target.classList.contains('is-pressing')) {
          containerAtBottom = true;
          if (!containerHeld) finishContainerPress();
        }
      }, PRESS_MS + 80);
    }
  });
  document.addEventListener('pointerup', endContainerPress);
  document.addEventListener('pointercancel', endContainerPress);
  window.addEventListener('blur', endContainerPress);
  document.addEventListener('transitionend', function (event) {
    if (!containerEl || event.target !== containerEl || event.propertyName !== 'scale') return;
    if (!containerEl.classList.contains('is-pressing')) {
      containerEl.style.removeProperty('transform-origin');
      containerEl.style.removeProperty('--press-scale');
      containerEl.classList.remove('is-releasing');
      return;
    }
    containerAtBottom = true;
    if (!containerHeld) finishContainerPress();
  }, true);

  document.addEventListener('pointermove', function (event) {
    if (noteHooks.onPointerMove) noteHooks.onPointerMove();
    // A press that has just been released can still be mid-press or mid-rise
    // while the pointer leaves. Keep following the pointer so its edge
    // emphasis withdraws as soon as it is no longer over the card, instead of
    // continuing to grow toward the accent colour for the rest of the .12s
    // press leg.
    if (pressEl && (held || pressEl.classList.contains('is-pressing') || pressEl.classList.contains('is-releasing'))) {
      updatePressOutside(pressEl, event);
    }
    if (held && pressEl) {
      updateDragOffset(pressDrag, pressLimits, event);
    }
    if (containerHeld && containerEl) updateDragOffset(containerDrag, containerLimits, event);
  });
  // Touch long-press menus are suppressed on touch devices; text inputs get
  // their own custom paste/selection toolbar below.
  var COARSE = window.matchMedia ? window.matchMedia('(hover:none) and (pointer:coarse)') : null;
  if (COARSE && COARSE.matches && document.querySelector('[data-book-search]')
      && (document.caretRangeFromPoint || document.caretPositionFromPoint)) {
    document.documentElement.classList.add('touch-reading-select');
  }
  var lastPointerType = '';
  var lastTouchAt = 0;
  var touchStartAt = 0;
  var touchStartX = 0;
  var touchStartY = 0;
  var touchMoved = false;
  var suppressClickUntil = 0;
  var suppressClickTarget = null;
  document.addEventListener('pointerdown', function (event) {
    lastPointerType = event.pointerType || '';
    if (event.pointerType === 'touch') {
      lastTouchAt = Date.now();
      touchStartAt = lastTouchAt;
      touchStartX = event.clientX;
      touchStartY = event.clientY;
      touchMoved = false;
    }
  }, true);
  document.addEventListener('pointermove', function (event) {
    if (!touchStartAt || event.pointerType !== 'touch') return;
    if (Math.abs(event.clientX - touchStartX) + Math.abs(event.clientY - touchStartY) > 8) {
      touchMoved = true;
    }
  }, {capture: true, passive: true});
  document.addEventListener('pointerup', function (event) {
    if (!touchStartAt || event.pointerType !== 'touch') return;
    if (!touchMoved && Date.now() - touchStartAt >= 500) {
      suppressClickUntil = Date.now() + 800;
      suppressClickTarget = event.target;
    }
    touchStartAt = 0;
  }, true);
  document.addEventListener('pointercancel', function () {
    touchStartAt = 0;
  }, true);
  document.addEventListener('click', function (event) {
    if (Date.now() >= suppressClickUntil || !suppressClickTarget) return;
    if (suppressClickTarget !== event.target
        && !(suppressClickTarget.contains && suppressClickTarget.contains(event.target))) return;
    suppressClickUntil = 0;
    suppressClickTarget = null;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  document.addEventListener('contextmenu', function (event) {
    var touchContext = (COARSE && COARSE.matches)
      || event.pointerType === 'touch'
      || lastPointerType === 'touch'
      || Date.now() - lastTouchAt < 1500;
    if (!touchContext) return;
    event.preventDefault();
  }, true);

  // Links (notably the download cards) would otherwise start the browser's
  // native drag-and-drop on movement, which cancels the pointer press before
  // its drag offset can follow the pointer.
  document.addEventListener('dragstart', function (event) {
    if ((pressEl && pressEl.contains(event.target))
        || (containerEl && containerEl.contains(event.target))) {
      event.preventDefault();
    }
  });

  // The top-right options group closes only for the three-dot trigger or a
  // click on a non-functional blank area. Functional UI (highlights, the
  // note menu/editor/preview, the search box, links, buttons and other reading
  // controls) must leave it open. The shared settings script closes it from a
  // document-capture pointerdown handler for every outside target; briefly
  // hide the open flags from that handler for functional targets and restore
  // them in the same pointerdown, before paint.
  var noteOptionsGuard = null;
  function restoreNoteOptionsGuard() {
    if (!noteOptionsGuard) return;
    var guarded = noteOptionsGuard;
    noteOptionsGuard = null;
    for (var i = 0; i < guarded.length; i++) {
      if (guarded[i] && guarded[i].isConnected) guarded[i].classList.add('is-open');
    }
  }
  window.addEventListener('pointerdown', function (event) {
    if (!event.target || !event.target.closest) return;
    // The three-dot trigger and the options panels manage their own state.
    if (event.target.closest('#toolbar-options,.reading-settings')) return;
    var functional = event.target.closest('a,button,input,textarea,select,label,summary,mark.reading-highlight,.highlight-menu,.note-composer,.note-preview,.note-editor,.note-editor-layer,.note-confirm-card,.text-select-menu,.text-selection-overlay,.input-selection-overlay,.book-search,.book-search-form,.book-search-results,.book-search-result,.page-scrollbar,.toc,.translator-note,.book-downloads,.book-fab,.book-toc-drawer,.book-toc-layer');
    if (!functional) return; // blank/no-function click: the shared closer runs
    var options = document.getElementById('toolbar-options');
    if (!options || !options.classList.contains('is-open') || options.classList.contains('is-closing')) return;
    var ids = ['toolbar-options', 'reading-settings', 'size-settings'];
    var guarded = [];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && el.classList.contains('is-open') && !el.classList.contains('is-closing')) {
        el.classList.remove('is-open');
        guarded.push(el);
      }
    }
    if (guarded.length) noteOptionsGuard = guarded;
  }, true);
  document.addEventListener('pointerdown', restoreNoteOptionsGuard, true);
  window.addEventListener('pointerdown', function () {
    window.setTimeout(restoreNoteOptionsGuard, 0);
  }, true);

  // Mobile hardware/system Back is an in-page action while a page-like layer
  // is open. One history guard entry represents the top of our overlay stack;
  // nested layers keep the same entry, and closing by button silently consumes
  // it so the next Back still leaves the page normally.
  var pageBackLayers = [];
  var pageBackGuard = null;
  var pageBackConsume = false;
  var pageBackSeq = 0;

  function pageBackEnabled() {
    return !!(COARSE && COARSE.matches && window.history && typeof history.pushState === 'function');
  }
  function pageBackArm() {
    if (!pageBackEnabled() || pageBackGuard || pageBackConsume) return;
    pageBackSeq++;
    var token = 'fb' + pageBackSeq + '_' + Date.now().toString(36);
    var next = {};
    try {
      if (history.state && typeof history.state === 'object') {
        for (var k in history.state) {
          if (Object.prototype.hasOwnProperty.call(history.state, k)) next[k] = history.state[k];
        }
      }
    } catch (e) {}
    next.__foliaroomPageBack = token;
    try {
      history.pushState(next, '', location.href);
      pageBackGuard = token;
    } catch (e) { pageBackGuard = null; }
  }
  function pageBackPush(key, close) {
    if (!key || typeof close !== 'function' || !pageBackEnabled()) return;
    for (var i = 0; i < pageBackLayers.length; i++) {
      if (pageBackLayers[i].key === key) {
        pageBackLayers[i].close = close;
        if (!pageBackGuard && !pageBackConsume) pageBackArm();
        return;
      }
    }
    pageBackLayers.push({key: key, close: close});
    if (!pageBackGuard && !pageBackConsume) pageBackArm();
  }
  function pageBackRelease(key) {
    if (!key) return;
    var removed = false;
    for (var i = 0; i < pageBackLayers.length; i++) {
      if (pageBackLayers[i].key === key) { pageBackLayers.splice(i, 1); removed = true; break; }
    }
    if (!removed) return;
    if (!pageBackLayers.length && pageBackGuard && !pageBackConsume) {
      pageBackConsume = true;
      pageBackGuard = null;
      try { history.back(); } catch (e) { pageBackConsume = false; }
    } else if (pageBackLayers.length && !pageBackGuard && !pageBackConsume) {
      pageBackArm();
    }
  }
  window.addEventListener('popstate', function (event) {
    if (!pageBackEnabled()) return;
    if (pageBackConsume) {
      pageBackConsume = false;
      pageBackGuard = null;
      if (pageBackLayers.length) pageBackArm();
      return;
    }
    var state = event.state;
    if (state && state.__foliaroomPageBack) {
      if (pageBackLayers.length) { pageBackGuard = state.__foliaroomPageBack; return; }
      pageBackConsume = true;
      pageBackGuard = null;
      try { history.back(); } catch (e) { pageBackConsume = false; }
      return;
    }
    if (!pageBackGuard) return;
    pageBackGuard = null;
    var layer = pageBackLayers.pop();
    if (!layer) return;
    try { layer.close(); } catch (e) {}
    if (pageBackLayers.length && !pageBackGuard && !pageBackConsume) pageBackArm();
  });
  window.foliaroomPageBack = {push: pageBackPush, release: pageBackRelease};
})();
