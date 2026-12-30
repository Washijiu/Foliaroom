/* Index-page search: the library home page searches authors, author index
   pages (original and translation lists) search the books listed on that
   page.  The search bar, result drawer/flat sheet, scrollbar and press
   feedback are the same components used by the in-book search. */
(function () {
  'use strict';
  var root = document.querySelector('[data-book-search]');
  if (!root) return;
  var kind = root.getAttribute('data-search-kind');
  if (kind !== 'authors' && kind !== 'books') return;
  var form = root.querySelector('.book-search-form');
  var input = root.querySelector('.book-search-input');
  var clearBtn = root.querySelector('.book-search-clear');
  var panel = root.querySelector('.book-search-results');
  var summary = root.querySelector('.book-search-summary');
  var list = root.querySelector('.book-search-list');
  var scrollArea = root.querySelector('.book-search-scroll');
  var closeBtn = root.querySelector('.book-search-close');
  var scope = document.body;
  var mobileQuery = window.matchMedia('(max-width:34em), (hover:none) and (pointer:coarse)');
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var clearInputWasFocused = false;
  var labels = {};
  try { labels = JSON.parse(root.getAttribute('data-labels') || '{}'); } catch (e) { labels = {}; }
  var sources = null;
  var state = { query: '', results: [], active: -1 };
  var timer = null;
  var closingTimer = null;
  var composing = false;
  var suppressFocusOpen = false;
  var downX = 0;
  var downY = 0;
  var downMoved = false;
  var downActive = false;

  function label(name, fallback) {
    return typeof labels[name] === 'string' && labels[name] ? labels[name] : fallback;
  }
  function format(template, n) {
    return template.replace('{n}', n);
  }
  function normalizeQuery(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }
  function collapse(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }
  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function makeRegex(query) {
    var source = escapeRegExp(query);
    try { return new RegExp(source, 'giu'); } catch (e) { return new RegExp(source, 'gi'); }
  }

  /* ---------- result text ---------- */

  // Authors and book titles are short list entries: show the complete entry
  // and highlight every occurrence instead of cutting a window out of it.
  function highlightText(text) {
    var re = makeRegex(state.query);
    var frag = document.createDocumentFragment();
    var last = 0, m;
    while ((m = re.exec(text))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      var mark = document.createElement('mark');
      mark.textContent = m[0];
      frag.appendChild(mark);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }

  /* ---------- data sources ---------- */

  function currentUiLang() {
    var code = document.documentElement.getAttribute('data-ui-lang') || 'zh-CN';
    return code;
  }

  function formatGroupLabel(groupKey, fallback) {
    var table = labels.groups || null;
    if (table && typeof table[groupKey] === 'string' && table[groupKey]) return table[groupKey];
    return fallback;
  }

  // Authors on the library home page: every author heading followed by the
  // navigation card linking to that author's original / translated index, plus
  // every book listed inside the embedded #library-catalog-data JSON.
  function collectAuthors() {
    var out = [];
    var headings = scope.querySelectorAll('h2');
    for (var i = 0; i < headings.length; i++) {
      var h = headings[i];
      var nav = h.nextElementSibling;
      if (!nav || !nav.matches || !nav.matches('nav.toc')) continue;
      var links = nav.querySelectorAll('a[href]');
      if (!links.length) continue;
      var name = collapse(h.textContent);
      if (!name) continue;
      out.push({ text: name, href: links[0].getAttribute('href'), context: '', searchText: name.toLowerCase(), isBook: false });
    }
    var catalogEl = document.getElementById('library-catalog-data');
    if (catalogEl) {
      try {
        var catalog = JSON.parse(catalogEl.textContent || '[]');
        for (var j = 0; j < catalog.length; j++) {
          var book = catalog[j];
          if (!book || !book.title || !book.href) continue;
          var author = String(book.author || '');
          var groupKey = String(book.groupKey || '');
          var groupFallback = String(book.groupLabel || '');
          var rawTitle = String(book.rawTitle || '');
          var haystack = (book.title + ' ' + rawTitle + ' ' + author).toLowerCase();
          out.push({
            text: book.title,
            href: book.href,
            author: author,
            groupKey: groupKey,
            groupFallback: groupFallback,
            context: author ? (author + ' · ' + formatGroupLabel(groupKey, groupFallback)) : formatGroupLabel(groupKey, groupFallback),
            searchText: haystack,
            isBook: true
          });
        }
      } catch (e) {}
    }
    return out;
  }

  // Books on an author page: the entries of its table of contents.  The page
  // has a single list, so the entries need no extra context label.
  function collectBooks() {
    var out = [];
    var navs = scope.querySelectorAll('nav.toc');
    for (var n = 0; n < navs.length; n++) {
      var nav = navs[n];
      var links = nav.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        var href = links[i].getAttribute('href');
        if (!href || href.charAt(0) === '#' || href.indexOf('index.html') >= 0) continue;
        var title = collapse(links[i].textContent);
        if (!title) continue;
        out.push({ text: title, href: href, context: '' });
      }
    }
    return out;
  }

  /* ---------- searching ---------- */

  function runSearch() {
    if (timer) { clearTimeout(timer); timer = null; }
    updateClearButton();
    var query = normalizeQuery(input.value);
    if (!query) { resetSearch(); return; }
    if (query === state.query) { openPanel(); return; }
    if (!sources) sources = kind === 'authors' ? collectAuthors() : collectBooks();
    var needle = query.toLowerCase();
    var found = [];
    for (var i = 0; i < sources.length; i++) {
      var source = sources[i];
      var target = source.searchText || source.text.toLowerCase();
      var at = target.indexOf(needle);
      if (at < 0) continue;
      var ctx = source.isBook
        ? (source.author ? (source.author + ' · ' + formatGroupLabel(source.groupKey, source.groupFallback)) : formatGroupLabel(source.groupKey, source.groupFallback))
        : source.context;
      found.push({
        text: source.text,
        href: source.href,
        context: ctx,
        isBook: !!source.isBook,
        author: source.author || '',
        groupKey: source.groupKey || '',
        groupFallback: source.groupFallback || ''
      });
    }
    state.query = query;
    state.results = found;
    state.active = -1;
    renderResults(true);
    openPanel();
  }

  function scheduleSearch(delay) {
    if (timer) clearTimeout(timer);
    timer = window.setTimeout(function () { timer = null; runSearch(); }, delay);
  }

  /* ---------- results surface ---------- */

  function summaryText() {
    if (!state.results.length) {
      return label('empty', kind === 'authors' ? 'No matching authors found' : 'No matching books found');
    }
    var template = state.results.length === 1
      ? label('summaryOne', label('summaryMany', '{n} results found'))
      : label('summaryMany', '{n} results found');
    return format(template, state.results.length);
  }

  function updateClearButton() {
    clearBtn.hidden = input.value.length === 0;
  }

  function renderResults(resetScroll) {
    list.textContent = '';
    if (resetScroll) scrollArea.scrollTop = 0;
    summary.textContent = summaryText();
    var results = state.results;
    if (!results.length) {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < results.length; i++) {
      var item = results[i];
      var li = document.createElement('li');
      li.className = 'book-search-item';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'book-search-result';
      btn.setAttribute('data-search-index', String(i));
      if (i === state.active) {
        btn.classList.add('is-active');
        btn.setAttribute('aria-current', 'true');
      }
      if (item.context) {
        var meta = document.createElement('span');
        meta.className = 'book-search-meta';
        var context = document.createElement('span');
        context.className = 'book-search-context';
        context.textContent = item.context;
        meta.appendChild(context);
        btn.appendChild(meta);
      }
      var snippet = document.createElement('span');
      snippet.className = 'book-search-snippet';
      snippet.appendChild(highlightText(item.text));
      btn.appendChild(snippet);
      li.appendChild(btn);
      frag.appendChild(li);
    }
    list.appendChild(frag);
  }

  function activateResult(i) {
    var item = state.results[i];
    if (!item) return;
    state.active = i;
    window.location.href = item.href;
  }

  /* ---------- panel opening / closing ---------- */

  function isPanelOpen() {
    return !panel.hidden && !panel.classList.contains('is-closing');
  }

  function finishPanelClose() {
    if (closingTimer) { clearTimeout(closingTimer); closingTimer = null; }
    panel.classList.remove('is-closing');
    panel.hidden = true;
    root.classList.remove('is-open');
    root.classList.remove('is-closing');
    if (!state.query) {
      list.textContent = '';
      summary.textContent = '';
    }
  }

  function onPanelAnimationEnd(event) {
    if (event.target !== panel
        || (event.animationName !== 'book-search-drawer-out' && event.animationName !== 'book-search-panel-out')) return;
    if (!panel.classList.contains('is-closing')) return;
    finishPanelClose();
  }

  function openPanel() {
    if (!state.query) return;
    if (closingTimer) { clearTimeout(closingTimer); closingTimer = null; }
    panel.classList.remove('is-closing');
    root.classList.remove('is-closing');
    if (panel.hidden) panel.hidden = false;
    root.classList.add('is-open');
    if (window.foliaroomPageBack) window.foliaroomPageBack.push('book-search', function () {
      closePanel();
      try { if (document.activeElement === input) input.blur(); } catch (e) {}
    });
  }

  function closePanel() {
    if (window.foliaroomPageBack) window.foliaroomPageBack.release('book-search');
    state.active = -1;
    var active = list.querySelectorAll('.book-search-result.is-active');
    for (var i = 0; i < active.length; i++) {
      active[i].classList.remove('is-active');
      active[i].removeAttribute('aria-current');
    }
    if (panel.hidden || panel.classList.contains('is-closing')) return;
    if (!reduceMotion.matches) {
      root.classList.add('is-closing');
      panel.classList.add('is-closing');
      if (closingTimer) clearTimeout(closingTimer);
      closingTimer = window.setTimeout(finishPanelClose, 260);
    } else {
      finishPanelClose();
    }
  }

  function focusInputQuietly() {
    suppressFocusOpen = true;
    input.focus();
    window.setTimeout(function () { suppressFocusOpen = false; }, 0);
  }

  function resetSearch() {
    if (timer) { clearTimeout(timer); timer = null; }
    state.query = '';
    state.results = [];
    state.active = -1;
    closePanel();
    if (panel.hidden) {
      list.textContent = '';
      summary.textContent = '';
    }
  }

  /* ---------- events ---------- */

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var query = normalizeQuery(input.value);
    if (!query) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (query !== state.query) runSearch();
    if (!isPanelOpen()) openPanel();
    if (!state.results.length) return;
    var next = state.active >= 0 ? (state.active + 1) % state.results.length : 0;
    activateResult(next);
  });

  form.addEventListener('click', function (event) {
    if (event.target === form || event.target.classList.contains('book-search-icon')) input.focus();
  });

  input.addEventListener('compositionstart', function () {
    composing = true;
    if (timer) { clearTimeout(timer); timer = null; }
  });
  input.addEventListener('compositionend', function () {
    composing = false;
    updateClearButton();
    scheduleSearch(0);
  });
  input.addEventListener('input', function () {
    if (composing) return;
    updateClearButton();
    if (!normalizeQuery(input.value)) { resetSearch(); return; }
    scheduleSearch(110);
  });
  input.addEventListener('search', function () {
    updateClearButton();
    if (!normalizeQuery(input.value)) { resetSearch(); return; }
    scheduleSearch(0);
  });

  // Keep the document still while a touch keyboard pans the visual viewport;
  // the page scroll moves into the body, which follows --vv-height.
  var coarsePointer = window.matchMedia('(hover:none) and (pointer:coarse)');
  var keyboardScrollActive = false;
  function enterKeyboardScroll() {
    if (keyboardScrollActive || !coarsePointer.matches) return;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    keyboardScrollActive = true;
    document.documentElement.classList.add('book-keyboard-scroll');
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    document.body.scrollTop = y;
  }
  function leaveKeyboardScroll() {
    if (!keyboardScrollActive) return;
    keyboardScrollActive = false;
    var y = document.body.scrollTop;
    var rootEl = document.documentElement;
    rootEl.classList.remove('book-keyboard-scroll');
    document.body.scrollTop = 0;
    var previousBehavior = rootEl.style.scrollBehavior;
    rootEl.style.scrollBehavior = 'auto';
    window.scrollTo(0, y);
    rootEl.style.scrollBehavior = previousBehavior;
  }
  input.addEventListener('focus', enterKeyboardScroll);
  input.addEventListener('blur', leaveKeyboardScroll);

  input.addEventListener('focus', function () {
    if (suppressFocusOpen) return;
    if (timer) return;
    var query = normalizeQuery(input.value);
    if (!query) return;
    if (query !== state.query) { runSearch(); return; }
    openPanel();
  });

  clearBtn.addEventListener('pointerdown', function () {
    clearInputWasFocused = document.activeElement === input;
  });
  clearBtn.addEventListener('keydown', function () {
    clearInputWasFocused = false;
  });
  clearBtn.addEventListener('click', function () {
    var refocusInput = clearInputWasFocused || document.activeElement === input;
    clearInputWasFocused = false;
    input.value = '';
    updateClearButton();
    resetSearch();
    if (refocusInput) input.focus();
  });

  closeBtn.addEventListener('click', function (event) {
    closePanel();
    if (event.detail === 0) focusInputQuietly();
  });
  closeBtn.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    closeBtn.classList.add('is-close-pressed');
  });
  function releaseCloseHighlight() { closeBtn.classList.remove('is-close-pressed'); }
  window.addEventListener('pointerup', releaseCloseHighlight, true);
  window.addEventListener('pointercancel', releaseCloseHighlight, true);
  closeBtn.addEventListener('pointerleave', function (event) {
    if (event.pointerType !== 'touch') releaseCloseHighlight();
  });

  // A result is a real button: the press controller gives every pointer type
  // its press feedback, and the entry is followed when the click completes
  // (so dragging off an entry cancels it and scrolling never activates one).
  list.addEventListener('click', function (event) {
    var btn = event.target.closest ? event.target.closest('.book-search-result') : null;
    if (!btn || !list.contains(btn)) return;
    var i = Number(btn.getAttribute('data-search-index'));
    if (isNaN(i)) return;
    activateResult(i);
  });

  document.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) { downActive = false; return; }
    downActive = true;
    downX = event.clientX;
    downY = event.clientY;
    downMoved = false;
  }, true);
  document.addEventListener('pointermove', function (event) {
    if (!downActive) return;
    if (Math.abs(event.clientX - downX) + Math.abs(event.clientY - downY) > 8) downMoved = true;
  }, { capture: true, passive: true });
  document.addEventListener('pointercancel', function () {
    downActive = false;
    downMoved = false;
  }, true);

  document.addEventListener('click', function (event) {
    if (mobileQuery.matches || !isPanelOpen()) return;
    if (downMoved) { downMoved = false; downActive = false; return; }
    downActive = false;
    var target = event.target;
    if (!target || !target.closest || root.contains(target)) return;
    if (target.closest('.toolbar-options,#theme-toggle,#back-link,.book-downloads a,.toc,.translator-note,.book-fab,.book-toc-drawer,.book-toc-layer,.text-select-menu,button')) return;
    var reading = target.closest('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    if (reading) {
      if (event.detail > 1 || event.shiftKey) return;
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    }
    closePanel();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !isPanelOpen()) return;
    var fromPanel = panel.contains(document.activeElement);
    event.preventDefault();
    closePanel();
    if (fromPanel || document.activeElement === input) focusInputQuietly();
  });

  input.placeholder = label('placeholder', kind === 'authors' ? 'Search authors' : 'Search books');
  input.setAttribute('aria-label', label('placeholder', kind === 'authors' ? 'Search authors' : 'Search books'));
  clearBtn.setAttribute('aria-label', label('clear', 'Clear search'));
  clearBtn.title = label('clear', 'Clear search');
  panel.setAttribute('aria-label', label('results', kind === 'authors' ? 'Author search results' : 'Book search results'));
  closeBtn.setAttribute('aria-label', label('close', 'Close search results'));
  closeBtn.title = label('close', 'Close search results');
  panel.addEventListener('animationend', onPanelAnimationEnd);

  var syncedViewportTop = '';
  var syncedViewportHeight = '';
  function syncViewportVars() {
    var vv = window.visualViewport;
    var top = vv ? vv.offsetTop : 0;
    var height = vv ? vv.height : window.innerHeight;
    var rootStyle = document.documentElement.style;
    var topValue = Math.max(0, top) + 'px';
    var heightValue = Math.max(0, height) + 'px';
    if (topValue !== syncedViewportTop) {
      syncedViewportTop = topValue;
      rootStyle.setProperty('--vv-top', topValue);
    }
    if (heightValue !== syncedViewportHeight) {
      syncedViewportHeight = heightValue;
      rootStyle.setProperty('--vv-height', heightValue);
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportVars);
    window.visualViewport.addEventListener('scroll', syncViewportVars, { passive: true });
  }
  window.addEventListener('resize', syncViewportVars);
  window.addEventListener('orientationchange', syncViewportVars);
  window.addEventListener('scroll', syncViewportVars, { passive: true });
  syncViewportVars();

  function refreshSearchLabels() {
    try { labels = JSON.parse(root.getAttribute('data-labels') || '{}'); } catch (e) { labels = {}; }
    var placeholderFallback = kind === 'authors' ? 'Search authors' : 'Search books';
    input.placeholder = label('placeholder', placeholderFallback);
    input.setAttribute('aria-label', label('placeholder', placeholderFallback));
    clearBtn.setAttribute('aria-label', label('clear', 'Clear search'));
    clearBtn.title = label('clear', 'Clear search');
    panel.setAttribute('aria-label', label('results', kind === 'authors' ? 'Author search results' : 'Book search results'));
    closeBtn.setAttribute('aria-label', label('close', 'Close search results'));
    closeBtn.title = label('close', 'Close search results');
    if (state.query && !panel.hidden) {
      for (var r = 0; r < state.results.length; r++) {
        var item = state.results[r];
        if (item.isBook) {
          item.context = item.author
            ? (item.author + ' · ' + formatGroupLabel(item.groupKey, item.groupFallback))
            : formatGroupLabel(item.groupKey, item.groupFallback);
        }
      }
      renderResults(false);
    }
  }
  document.addEventListener('foliaroom-ui-language', refreshSearchLabels);

  updateClearButton();
})();
