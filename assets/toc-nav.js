/* Floating table-of-contents drawer and back-to-top action for book pages.
   Desktop uses a floating card with the shared overlay scrollbar; narrow and
   touch viewports open a flat full-width sheet below the fixed top bar. */
(function () {
  'use strict';
  if (!document.getElementById('book-title')) return;

  var ICON_LIST =
    '<svg class="lucide lucide-list" xmlns="http://www.w3.org/2000/svg" width="24" height="24" ' +
    'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/>' +
    '<line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/>' +
    '<line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>';
  var ICON_UP =
    '<svg class="lucide lucide-arrow-up" xmlns="http://www.w3.org/2000/svg" width="24" height="24" ' +
    'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>';
  var ICON_CLOSE =
    '<svg class="lucide lucide-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" ' +
    'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  var TOC_LABELS = {
    'zh-CN': { tocTitle: '目录', tocClose: '关闭目录', backToTop: '返回顶部' },
    ja: { tocTitle: '目次', tocClose: '目次を閉じる', backToTop: 'トップへ戻る' },
    ko: { tocTitle: '목차', tocClose: '목차 닫기', backToTop: '맨 위로' },
    en: { tocTitle: 'Contents', tocClose: 'Close contents', backToTop: 'Back to top' },
    de: { tocTitle: 'Inhalt', tocClose: 'Inhalt schließen', backToTop: 'Nach oben' },
    fr: { tocTitle: 'Sommaire', tocClose: 'Fermer le sommaire', backToTop: 'Haut de page' },
    ru: { tocTitle: 'Содержание', tocClose: 'Закрыть содержание', backToTop: 'Наверх' },
    es: { tocTitle: 'Índice', tocClose: 'Cerrar índice', backToTop: 'Volver arriba' },
    it: { tocTitle: 'Indice', tocClose: 'Chiudi indice', backToTop: 'Torna su' }
  };

  var mobileQuery = window.matchMedia
    ? window.matchMedia('(max-width:34em),(hover:none) and (pointer:coarse)')
    : null;
  var reduceMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  function currentLang() {
    var code = document.documentElement.getAttribute('data-ui-lang') || document.documentElement.lang || 'zh-CN';
    if (TOC_LABELS[code]) return code;
    var primary = code.split(/[-_]/)[0];
    return TOC_LABELS[primary] ? primary : 'en';
  }

  function isMobileSheet() {
    return !!(mobileQuery && mobileQuery.matches);
  }

  var inlineToc = document.querySelector('main.book > nav.toc, body > nav.toc');
  var hasToc = !!(inlineToc && inlineToc.querySelector('ol a[href^="#"]'));

  var fab = document.createElement('div');
  fab.className = 'book-fab';
  fab.setAttribute('role', 'group');

  var tocSlot = null;
  var tocBtn = null;
  var layer = null;
  var drawer = null;
  var titleEl = null;
  var closeBtn = null;
  var tocScroll = null;
  var tocBar = null;
  var targets = [];
  var isOpen = false;
  var closingTimer = null;

  if (hasToc) {
    tocSlot = document.createElement('div');
    tocSlot.className = 'book-fab-slot';

    tocBtn = document.createElement('button');
    tocBtn.type = 'button';
    tocBtn.id = 'toc-fab-toggle';
    tocBtn.className = 'book-fab-btn';
    tocBtn.setAttribute('aria-haspopup', 'dialog');
    tocBtn.setAttribute('aria-expanded', 'false');
    tocBtn.setAttribute('aria-controls', 'book-toc-drawer');
    tocBtn.innerHTML = ICON_LIST;
    tocSlot.appendChild(tocBtn);
    fab.appendChild(tocSlot);

    layer = document.createElement('div');
    layer.className = 'book-toc-layer';
    layer.hidden = true;

    drawer = document.createElement('aside');
    drawer.id = 'book-toc-drawer';
    drawer.className = 'book-toc-drawer';
    drawer.hidden = true;
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'false');

    var head = document.createElement('div');
    head.className = 'book-toc-head';
    titleEl = document.createElement('p');
    titleEl.className = 'book-toc-title';
    head.appendChild(titleEl);

    closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'book-toc-close';
    closeBtn.innerHTML = ICON_CLOSE;
    head.appendChild(closeBtn);
    drawer.appendChild(head);

    tocScroll = document.createElement('div');
    tocScroll.className = 'book-toc-scroll';
    var clonedList = inlineToc.querySelector('ol').cloneNode(true);
    clonedList.className = 'book-toc-list';
    tocScroll.appendChild(clonedList);
    drawer.appendChild(tocScroll);

    var track = document.createElement('div');
    track.className = 'book-toc-scrollbar';
    track.setAttribute('aria-hidden', 'true');
    track.hidden = true;
    var thumb = document.createElement('div');
    thumb.className = 'book-toc-scrollbar-thumb';
    track.appendChild(thumb);
    drawer.appendChild(track);

    layer.appendChild(drawer);
    document.body.appendChild(layer);

    if (typeof window.foliaroomAttachScrollbar === 'function') {
      tocBar = window.foliaroomAttachScrollbar(tocScroll, track, thumb, {
        isActive: function () {
          return !drawer.hidden && !drawer.classList.contains('is-closing') && !isMobileSheet();
        },
        observeResize: true
      });
    }

    var drawerLinks = Array.prototype.slice.call(clonedList.querySelectorAll('a[href^="#"]'));
    drawerLinks.forEach(function (link) {
      link.classList.add('book-toc-link');
      var raw = link.getAttribute('href').slice(1);
      var id = raw;
      try { id = decodeURIComponent(raw); } catch (e) {}
      targets.push({ link: link, el: document.getElementById(id) });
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
  }

  var topSlot = document.createElement('div');
  topSlot.className = 'book-fab-slot';
  var topBtn = document.createElement('button');
  topBtn.type = 'button';
  topBtn.id = 'back-to-top';
  topBtn.className = 'book-fab-btn';
  topBtn.innerHTML = ICON_UP;
  topSlot.appendChild(topBtn);
  fab.appendChild(topSlot);
  document.body.appendChild(fab);

  function applyLabels(langCode, override) {
    var labels = override || TOC_LABELS[langCode] || TOC_LABELS[currentLang()] || TOC_LABELS.en;
    if (tocBtn) {
      tocBtn.setAttribute('aria-label', labels.tocTitle);
      tocBtn.title = labels.tocTitle;
    }
    if (drawer) drawer.setAttribute('aria-label', labels.tocTitle);
    if (titleEl) titleEl.textContent = labels.tocTitle;
    if (closeBtn) {
      closeBtn.setAttribute('aria-label', labels.tocClose);
      closeBtn.title = labels.tocClose;
    }
    topBtn.setAttribute('aria-label', labels.backToTop);
    topBtn.title = labels.backToTop;
    fab.setAttribute('aria-label', labels.tocTitle);
  }

  function updateCurrentHeading() {
    if (!targets.length) return;
    var threshold = 130;
    var active = null;
    for (var i = 0; i < targets.length; i++) {
      var item = targets[i];
      if (!item.el) continue;
      if (item.el.getBoundingClientRect().top <= threshold) active = item;
      else break;
    }
    if (!active && targets[0]) active = targets[0];
    targets.forEach(function (item) {
      item.link.classList.toggle('is-current', item === active);
    });
    if (active && tocScroll) {
      var lr = active.link.getBoundingClientRect();
      var sr = tocScroll.getBoundingClientRect();
      if (sr.height > 0 && (lr.top < sr.top + 24 || lr.bottom > sr.bottom - 24)) {
        tocScroll.scrollTop += (lr.top - sr.top) - sr.height * 0.35;
      }
    }
    if (tocBar && typeof tocBar.update === 'function') {
      window.requestAnimationFrame(tocBar.update);
    }
  }

  function syncSheetLock() {
    var lock = isOpen && isMobileSheet();
    document.documentElement.classList.toggle('has-toc-sheet', lock);
  }

  function finishClose() {
    if (closingTimer) { window.clearTimeout(closingTimer); closingTimer = null; }
    if (!drawer || !layer) return;
    drawer.classList.remove('is-closing', 'is-pressing', 'is-releasing');
    drawer.hidden = true;
    layer.classList.remove('is-open', 'is-closing');
    layer.hidden = true;
    document.documentElement.classList.remove('has-toc-sheet');
    if (tocBar && typeof tocBar.update === 'function') tocBar.update();
    scheduleVisibility();
  }

  function openDrawer() {
    if (!drawer || !layer || isOpen) return;
    if (closingTimer) { window.clearTimeout(closingTimer); closingTimer = null; }
    isOpen = true;
    drawer.classList.remove('is-closing');
    layer.classList.remove('is-closing');
    layer.hidden = false;
    drawer.hidden = false;
    layer.classList.add('is-open');
    if (tocBtn) {
      tocBtn.classList.add('is-open');
      tocBtn.setAttribute('aria-expanded', 'true');
    }
    syncSheetLock();
    updateCurrentHeading();
    scheduleVisibility();
    if (window.foliaroomPageBack && typeof window.foliaroomPageBack.push === 'function') {
      window.foliaroomPageBack.push('toc-drawer', closeDrawer);
    }
  }

  function closeDrawer() {
    if (!drawer || !layer || !isOpen) return;
    isOpen = false;
    if (tocBtn) {
      tocBtn.classList.remove('is-open');
      tocBtn.setAttribute('aria-expanded', 'false');
    }
    if (window.foliaroomPageBack && typeof window.foliaroomPageBack.release === 'function') {
      window.foliaroomPageBack.release('toc-drawer');
    }
    if (reduceMotion && reduceMotion.matches) {
      finishClose();
      return;
    }
    layer.classList.add('is-closing');
    drawer.classList.add('is-closing');
    if (closingTimer) window.clearTimeout(closingTimer);
    closingTimer = window.setTimeout(finishClose, 260);
  }

  if (drawer) {
    drawer.addEventListener('animationend', function (event) {
      if (event.target !== drawer) return;
      if (event.animationName !== 'book-toc-drawer-out' && event.animationName !== 'book-search-panel-out') return;
      if (drawer.classList.contains('is-closing')) finishClose();
    });
  }

  if (tocBtn) {
    tocBtn.addEventListener('click', function () {
      if (isOpen) closeDrawer();
      else openDrawer();
    });
  }
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
  if (drawer) {
    drawer.addEventListener('click', function (event) {
      var link = event.target && event.target.closest ? event.target.closest('a.book-toc-link') : null;
      if (!link) return;
      closeDrawer();
    });
  }
  document.addEventListener('pointerdown', function (event) {
    if (!isOpen || !drawer) return;
    if (drawer.contains(event.target) || (tocBtn && tocBtn.contains(event.target))) return;
    closeDrawer();
  }, true);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && isOpen) {
      closeDrawer();
      if (tocBtn) tocBtn.focus();
    }
  });

  topBtn.addEventListener('click', function () {
    var reduced = reduceMotion && reduceMotion.matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });

  var rafPending = false;
  function updateVisibility() {
    rafPending = false;
    var y = window.scrollY || document.documentElement.scrollTop || 0;
    var showTop = y > Math.max(480, window.innerHeight * 1.1);
    topSlot.classList.toggle('is-visible', showTop && !(isOpen && isMobileSheet()));
    if (tocSlot && inlineToc) {
      var rect = inlineToc.getBoundingClientRect();
      var showToc = (rect.bottom < 48 || isOpen) && !(isOpen && isMobileSheet());
      tocSlot.classList.toggle('is-visible', showToc);
    }
  }
  function scheduleVisibility() {
    if (rafPending) return;
    rafPending = true;
    window.requestAnimationFrame(updateVisibility);
  }
  function handleViewportChange() {
    syncSheetLock();
    scheduleVisibility();
    if (tocBar && typeof tocBar.update === 'function') tocBar.update();
  }
  window.addEventListener('scroll', scheduleVisibility, { passive: true });
  window.addEventListener('resize', handleViewportChange, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleViewportChange, { passive: true });
  }
  document.addEventListener('foliaroom-ui-language', function (event) {
    var detail = event && event.detail;
    applyLabels(detail && detail.language, detail && detail.tocNav);
  });

  applyLabels(currentLang());
  updateVisibility();
})();
