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
    if (!file) return null;
    var state = fontFaceSummary(font);
    if (state.loaded || state.loading) return null;
    var href = '';
    var style = document.getElementById('reading-style');
    if (style) {
      var match = style.textContent.match(new RegExp('url\\("([^"]*' + file.replace('.', '\\.') + ')"\\)'));
      if (match) href = match[1];
    }
    if (!href) {
      var boot = document.getElementById('reading-boot-script');
      var prefix = boot ? boot.getAttribute('data-font-prefix') : null;
      if (prefix !== null) href = prefix + 'fonts/' + file;
    }
    if (!href) return null;
    var link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'font';
    link.type = 'font/woff2';
    link.setAttribute('crossorigin', 'anonymous');
    link.setAttribute('data-reading-font-preload', font);
    link.href = href;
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
    var rect = hit.getBoundingClientRect();
    var drift = Math.abs(rect.top + rect.height / 2 - window.innerHeight / 2);
    if (drift <= 8) return;
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    hit.scrollIntoView({block: 'center', inline: 'nearest'});
    root.style.scrollBehavior = prev;
  }
  function armSearchSettle() {
    cancelSearchSettle();
    var token = searchSettleToken;
    // Wait for the native smooth scroll to finish (or the fallback timeout)
    // before correcting any drift caused by offscreen blocks laying out.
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
  window.addEventListener('pointerdown', function (event) {
    if (event.target && event.target.closest && event.target.closest('.page-scrollbar')) {
      cancelSearchSettle();
    }
  }, true);
  window.addEventListener('keydown', function (event) {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].indexOf(event.key) >= 0) {
      cancelSearchSettle();
    }
  }, true);
  var desktopResultArmed = false;
  document.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.pointerType === 'touch') return;
    if (event.target && event.target.closest && event.target.closest('.book-search-result')) {
      desktopResultArmed = true;
      armSearchSettle();
    }
  });
  document.addEventListener('click', function (event) {
    if (event.target && event.target.closest && event.target.closest('.book-search-result')) {
      var wasArmed = desktopResultArmed;
      desktopResultArmed = false;
      if (event.detail === 0 || !wasArmed) armSearchSettle();
    }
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
      var token = searchSettleToken;
      settleSearchHit();
      searchSettleTimers.push(window.setTimeout(function () {
        if (token !== searchSettleToken) return;
        settleSearchHit();
      }, 120));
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
  var PRESS_MS = 120;
  var MIN_PRESS_SHRINK = 0.008;
  var MAX_PRESS_SHRINK = 0.06;
  var RELEASE_FALLBACK_MS = 460;
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function motionOff() {
    return !!(reduceMotion && reduceMotion.matches);
  }

  // Match card press physics: size-aware shrink clamped to [0.8%, 6%],
  // 120ms reach-bottom press leg, and springy overshoot release.
  function createScrollbarPress(thumb) {
    var held = false;
    var atBottom = false;
    var pressTimer = null;
    var releaseTimer = null;

    function computeScale() {
      var w = thumb.offsetWidth || 10;
      var h = parseFloat(thumb.style.height) || thumb.offsetHeight || MIN_THUMB;
      var shrink = Math.min(MAX_PRESS_SHRINK, Math.max(MIN_PRESS_SHRINK, 4 / (w + h)));
      return (1 - shrink).toFixed(4);
    }
    function clearTimers() {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
    }
    function clearRelease() {
      if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
      thumb.classList.remove('is-releasing');
      thumb.style.removeProperty('--press-scale');
    }
    function finish() {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      if (held) return;
      thumb.classList.remove('is-pressing');
      if (motionOff()) {
        clearRelease();
      } else {
        if (!thumb.classList.contains('is-releasing')) thumb.classList.add('is-releasing');
        if (releaseTimer) clearTimeout(releaseTimer);
        releaseTimer = window.setTimeout(clearRelease, RELEASE_FALLBACK_MS);
      }
    }
    function start() {
      clearTimers();
      thumb.classList.remove('is-releasing');
      thumb.style.setProperty('--press-scale', computeScale());
      held = true;
      atBottom = motionOff();
      thumb.classList.add('is-pressing');
      if (!atBottom) {
        pressTimer = window.setTimeout(function () {
          pressTimer = null;
          if (thumb.classList.contains('is-pressing')) {
            atBottom = true;
            if (!held) finish();
          }
        }, PRESS_MS + 80);
      }
    }
    function end() {
      if (!held) return;
      held = false;
      if (atBottom || motionOff()) finish();
    }
    function reset() {
      clearTimers();
      held = false;
      atBottom = false;
      thumb.classList.remove('is-pressing', 'is-releasing');
      thumb.style.removeProperty('--press-scale');
    }

    thumb.addEventListener('transitionend', function (event) {
      if (event.target !== thumb || event.propertyName !== 'scale') return;
      if (!thumb.classList.contains('is-pressing')) {
        clearRelease();
        return;
      }
      atBottom = true;
      if (!held) finish();
    });

    return { start: start, end: end, reset: reset };
  }

  window.foliaroomCreateScrollbarPress = createScrollbarPress;

  // Both the page scrollbar and the search-card scrollbar use this single
  // formula: track * viewport / content, with the same minimum thumb length.
  function thumbLength(trackLength, viewportLength, contentLength) {
    return Math.min(trackLength, Math.max(MIN_THUMB, trackLength * viewportLength / Math.max(contentLength, 1)));
  }

  function attach(scroller, track, thumb, options) {
    options = options || {};
    var dragging = false, dragStartY = 0, dragStartThumbTop = 0, dragThumbTop = null;
    var press = createScrollbarPress(thumb);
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
      press.start();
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
    window.addEventListener('pointerup', press.end);
    window.addEventListener('pointercancel', press.end);
    window.addEventListener('blur', press.end);
    window.addEventListener('blur', endDrag);
    track.addEventListener('pointerdown', function (event) {
      if (event.target !== track) return;
      setTop(pointerTop(event.clientY));
      update();
      press.start();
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
