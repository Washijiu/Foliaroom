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
  var TARGETS = '.book-search-form, .note-composer, .note-preview, #back-link, #options-toggle, #theme-toggle, #reading-toggle, #size-toggle, #language-toggle, .reading-settings button, .reading-sizes, .book-downloads a, .book-search-result, .text-select-menu button:not(.highlight-note-open):not(.highlight-note-trash), .highlight-menu-note, .note-editor button, .note-confirm-card button';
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
    // Flat-layer search rows and the flat result sheet have no press style.
    if ((el.classList.contains('book-search-result') || el.classList.contains('book-search-results'))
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
    notePreviewPressed = false;
    if (event.target && event.target.closest && event.target.closest('.note-composer-scrollbar')) return;
    var target = event.target && event.target.closest ? event.target.closest(TARGETS) : null;
    if (!target) return;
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
    if (target === notePreview) notePreviewPressed = true;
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
  var CONTAINERS = '.book-search-results, .toc, .translator-note';
  var FUNCTIONAL = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], .book-search-scrollbar';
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
    if (noteOpenGhost && noteComposerInput) {
      // Keep the visible preview text's colour in step with the textarea hover
      // rule during the first move after clicking the note capsule.
      noteOpenGhost.style.color = getComputedStyle(noteComposerInput).color;
    }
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

  // Custom mobile text-selection toolbar. It provides web actions while
  // the browser still owns the native selection handles.
  var LANG = (document.documentElement.lang || 'zh').slice(0, 2).toLowerCase();
  var TEXT_ACTIONS = {
    zh: {copy: '复制', highlight: '高亮', unhighlight: '取消高亮', 'all-block': '全选本段', all: '全选', search: '搜索正文', 'web-search': '网络搜索', locate: '定位到选区', label: '文字操作'},
    en: {copy: 'Copy', highlight: 'Highlight', unhighlight: 'Remove highlight', 'all-block': 'Select paragraph', all: 'Select all', search: 'Search in book', 'web-search': 'Search the web', locate: 'Locate selection', label: 'Text actions'},
    de: {copy: 'Kopieren', highlight: 'Markieren', unhighlight: 'Markierung entfernen', 'all-block': 'Absatz auswählen', all: 'Alles auswählen', search: 'Im Buch suchen', 'web-search': 'Im Web suchen', locate: 'Auswahl anzeigen', label: 'Textaktionen'}
  };
  var INPUT_ACTIONS = {
    zh: {cut: '剪切', copy: '复制', paste: '粘贴', all: '全选', label: '输入操作'},
    en: {cut: 'Cut', copy: 'Copy', paste: 'Paste', all: 'Select all', label: 'Input actions'},
    de: {cut: 'Ausschneiden', copy: 'Kopieren', paste: 'Einfügen', all: 'Alles auswählen', label: 'Eingabeaktionen'}
  };
  var textActions = TEXT_ACTIONS[LANG] || TEXT_ACTIONS.zh;
  var inputActions = INPUT_ACTIONS[LANG] || INPUT_ACTIONS.zh;
  var TEXT_ICONS = {
    copy: '<svg class="lucide lucide-copy" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    highlight: '<svg class="lucide lucide-highlighter" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>',
    'all-block': '<svg class="lucide lucide-pilcrow" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/></svg>',
    all: '<svg class="lucide lucide-text-select" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 21h1"/><path d="M14 3h1"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 14v1"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M3 9v1"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M5 3a2 2 0 0 0-2 2"/><path d="M7 12h10"/><path d="M7 16h6"/><path d="M7 8h8"/><path d="M9 21h1"/><path d="M9 3h1"/></svg>',
    search: '<svg class="lucide lucide-search" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    'web-search': '<svg class="lucide lucide-globe" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
    cut: '<svg class="lucide lucide-scissors" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/></svg>',
    paste: '<svg class="lucide lucide-clipboard" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>'
  };
  var NOTE_ACTIONS = {
    zh: {
      menuLabel: '高亮操作', unhighlight: '取消高亮', addNote: '做笔记', editNote: '编辑笔记', note: '笔记',
      noteInput: '笔记输入框', placeholder: '写点笔记…', expand: '展开笔记编辑', minimize: '收起到横条',
      done: '完成', saveFailed: '未能保存，请检查浏览器存储设置',
      quote: '高亮内容', confirmTitle: '取消这段高亮？', confirmBody: '高亮上的笔记也会一起删除。',
      keep: '保留', delete: '删除', keepAction: '保留高亮和笔记', deleteAction: '取消高亮并删除笔记', deleteNote: '删除笔记', stripEdit: '编辑笔记：'
    },
    ja: {
      menuLabel: 'ハイライト操作', unhighlight: 'ハイライトを解除', addNote: 'メモを追加', editNote: 'メモを編集', note: 'メモ',
      noteInput: 'メモ入力欄', placeholder: 'メモを書く…', expand: 'メモ編集を開く', minimize: 'バーに折りたたむ',
      done: '完了', saveFailed: '保存できません。ブラウザの保存設定を確認してください。',
      quote: 'ハイライト部分', confirmTitle: 'このハイライトを解除しますか？', confirmBody: 'ハイライトのメモも削除されます。',
      keep: '残す', delete: '削除', keepAction: 'ハイライトとメモを残す', deleteAction: 'ハイライトを解除してメモを削除', deleteNote: 'メモを削除', stripEdit: 'メモを編集：'
    },
    ko: {
      menuLabel: '하이라이트 작업', unhighlight: '하이라이트 해제', addNote: '메모 추가', editNote: '메모 편집', note: '메모',
      noteInput: '메모 입력란', placeholder: '메모 작성…', expand: '메모 편집 펼치기', minimize: '막대로 접기',
      done: '완료', saveFailed: '저장하지 못했습니다. 브라우저 저장 공간 설정을 확인하세요.',
      quote: '하이라이트 내용', confirmTitle: '이 하이라이트를 해제할까요?', confirmBody: '하이라이트에 있는 메모도 함께 삭제됩니다.',
      keep: '유지', delete: '삭제', keepAction: '하이라이트와 메모 유지', deleteAction: '하이라이트 해제 및 메모 삭제', deleteNote: '메모 삭제', stripEdit: '메모 편집: '
    },
    en: {
      menuLabel: 'Highlight actions', unhighlight: 'Remove highlight', addNote: 'Add a note', editNote: 'Edit note', note: 'Note',
      noteInput: 'Note input', placeholder: 'Write a note…', expand: 'Expand note editor', minimize: 'Collapse to bar',
      done: 'Done', saveFailed: 'Not saved. Check browser storage settings.',
      quote: 'Highlighted text', confirmTitle: 'Remove this highlight?', confirmBody: 'The note on it will be deleted too.',
      keep: 'Keep', delete: 'Delete', keepAction: 'Keep highlight and note', deleteAction: 'Remove highlight and delete note', deleteNote: 'Delete note', stripEdit: 'Edit note: '
    },
    de: {
      menuLabel: 'Markierungsaktionen', unhighlight: 'Markierung entfernen', addNote: 'Notiz hinzufügen', editNote: 'Notiz bearbeiten', note: 'Notiz',
      noteInput: 'Notizeingabe', placeholder: 'Notiz schreiben…', expand: 'Notizeditor vergrößern', minimize: 'Zur Leiste verkleinern',
      done: 'Fertig', saveFailed: 'Nicht gespeichert. Browserspeicher prüfen.',
      quote: 'Markierter Text', confirmTitle: 'Diese Markierung entfernen?', confirmBody: 'Die zugehörige Notiz wird ebenfalls gelöscht.',
      keep: 'Behalten', delete: 'Löschen', keepAction: 'Markierung und Notiz behalten', deleteAction: 'Markierung entfernen und Notiz löschen', deleteNote: 'Notiz löschen', stripEdit: 'Notiz bearbeiten: '
    },
    fr: {
      menuLabel: 'Actions du surlignage', unhighlight: 'Retirer le surlignage', addNote: 'Ajouter une note', editNote: 'Modifier la note', note: 'Note',
      noteInput: 'Champ de note', placeholder: 'Écrire une note…', expand: 'Agrandir l’éditeur de notes', minimize: 'Réduire en barre',
      done: 'Terminé', saveFailed: 'Non enregistré. Vérifiez les paramètres de stockage du navigateur.',
      quote: 'Texte surligné', confirmTitle: 'Retirer ce surlignage ?', confirmBody: 'La note associée sera également supprimée.',
      keep: 'Conserver', delete: 'Supprimer', keepAction: 'Conserver le surlignage et la note', deleteAction: 'Retirer le surlignage et supprimer la note', deleteNote: 'Supprimer la note', stripEdit: 'Modifier la note : '
    },
    ru: {
      menuLabel: 'Действия с выделением', unhighlight: 'Снять выделение', addNote: 'Добавить заметку', editNote: 'Изменить заметку', note: 'Заметка',
      noteInput: 'Поле заметки', placeholder: 'Напишите заметку…', expand: 'Развернуть редактор заметок', minimize: 'Свернуть в полосу',
      done: 'Готово', saveFailed: 'Не сохранено. Проверьте настройки хранилища браузера.',
      quote: 'Выделенный текст', confirmTitle: 'Снять это выделение?', confirmBody: 'Заметка на нём тоже будет удалена.',
      keep: 'Оставить', delete: 'Удалить', keepAction: 'Оставить выделение и заметку', deleteAction: 'Снять выделение и удалить заметку', deleteNote: 'Удалить заметку', stripEdit: 'Изменить заметку: '
    },
    es: {
      menuLabel: 'Acciones del resaltado', unhighlight: 'Quitar resaltado', addNote: 'Añadir nota', editNote: 'Editar nota', note: 'Nota',
      noteInput: 'Campo de nota', placeholder: 'Escribe una nota…', expand: 'Ampliar editor de nota', minimize: 'Contraer a barra',
      done: 'Listo', saveFailed: 'No se guardó. Revisa la configuración de almacenamiento del navegador.',
      quote: 'Texto resaltado', confirmTitle: '¿Quitar este resaltado?', confirmBody: 'La nota que contiene también se eliminará.',
      keep: 'Conservar', delete: 'Eliminar', keepAction: 'Conservar resaltado y nota', deleteAction: 'Quitar resaltado y eliminar nota', deleteNote: 'Eliminar nota', stripEdit: 'Editar nota: '
    },
    it: {
      menuLabel: 'Azioni dell’evidenziazione', unhighlight: 'Rimuovi evidenziazione', addNote: 'Aggiungi nota', editNote: 'Modifica nota', note: 'Nota',
      noteInput: 'Campo nota', placeholder: 'Scrivi una nota…', expand: 'Espandi editor nota', minimize: 'Riduci a barra',
      done: 'Fatto', saveFailed: 'Non salvato. Controlla le impostazioni di archiviazione del browser.',
      quote: 'Testo evidenziato', confirmTitle: 'Rimuovere questa evidenziazione?', confirmBody: 'Anche la nota collegata verrà eliminata.',
      keep: 'Mantieni', delete: 'Elimina', keepAction: 'Mantieni evidenziazione e nota', deleteAction: 'Rimuovi evidenziazione ed elimina nota', deleteNote: 'Elimina nota', stripEdit: 'Modifica nota: '
    }
  };
  function noteUiLanguage() {
    var code = String(document.documentElement.getAttribute('data-ui-lang') || '').toLowerCase();
    var primary = code.split(/[-_]/)[0];
    if (NOTE_ACTIONS[primary]) return primary;
    var book = (document.documentElement.lang || 'zh').slice(0, 2).toLowerCase();
    return NOTE_ACTIONS[book] ? book : 'en';
  }
  var noteLang = noteUiLanguage();
  var noteText = NOTE_ACTIONS[noteLang] || NOTE_ACTIONS.en;
  function readingNoteCountLabel(count) {
    var n10 = count % 10, n100 = count % 100;
    if (noteLang === 'en') return count + (count === 1 ? ' note' : ' notes');
    if (noteLang === 'de') return count + (count === 1 ? ' Notiz' : ' Notizen');
    if (noteLang === 'ja') return count + '件のメモ';
    if (noteLang === 'ko') return count + '개 메모';
    if (noteLang === 'fr') return count + (count === 1 ? ' note' : ' notes');
    if (noteLang === 'ru') {
      if (n10 === 1 && n100 !== 11) return count + ' заметка';
      if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return count + ' заметки';
      return count + ' заметок';
    }
    if (noteLang === 'es') return count + (count === 1 ? ' nota' : ' notas');
    if (noteLang === 'it') return count + (count === 1 ? ' nota' : ' note');
    return count + '条笔记';
  }
  var NOTE_ICONS = {
    note: '<svg class="lucide lucide-notebook-pen" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>',
    pencil: '<svg class="lucide lucide-pencil" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>',
    expand: '<svg class="lucide lucide-maximize" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
    minimize: '<svg class="lucide lucide-minimize" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>',
    check: '<svg class="lucide lucide-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    close: '<svg class="lucide lucide-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    alert: '<svg class="lucide lucide-triangle-alert" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    trash: '<svg class="lucide lucide-trash-2" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>'
  };
  var LOCATE_UP_ICON = '<svg class="lucide lucide-arrow-up" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>';
  var LOCATE_DOWN_ICON = '<svg class="lucide lucide-arrow-down" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>';
  function buildTextMenu(labels, actions) {
    var menu = document.createElement('div');
    menu.className = 'text-select-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'toolbar');
    menu.setAttribute('aria-label', labels.label);
    actions.forEach(function (action) {
      var button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-selection-action', action);
      button.innerHTML = TEXT_ICONS[action];
      button.setAttribute('aria-label', labels[action]);
      button.title = labels[action];
      if (action === 'search' && !document.getElementById('book-search-input')) button.hidden = true;
      menu.appendChild(button);
    });
    return menu;
  }
  var selectionMenu = buildTextMenu(textActions, ['highlight', 'copy', 'all-block', 'all', 'search', 'web-search']);
  selectionMenu.classList.add('reading-select-menu');
  var selectionNoteButton = document.createElement('button');
  selectionNoteButton.type = 'button';
  selectionNoteButton.className = 'selection-note-open highlight-note-open';
  selectionNoteButton.setAttribute('data-selection-action', 'note');
  selectionNoteButton.innerHTML = NOTE_ICONS.pencil;
  selectionNoteButton.setAttribute('aria-label', noteText.addNote);
  selectionNoteButton.title = noteText.addNote;
  var selectionNoteTrash = document.createElement('button');
  selectionNoteTrash.type = 'button';
  selectionNoteTrash.className = 'selection-note-trash highlight-note-trash';
  selectionNoteTrash.setAttribute('data-selection-action', 'delete-note');
  selectionNoteTrash.innerHTML = NOTE_ICONS.trash;
  selectionNoteTrash.setAttribute('aria-label', noteText.deleteNote);
  selectionNoteTrash.title = noteText.deleteNote;
  selectionNoteTrash.tabIndex = -1;
  selectionNoteTrash.setAttribute('aria-hidden', 'true');
  var selectionNoteCard = document.createElement('div');
  selectionNoteCard.className = 'selection-note-button highlight-menu-note is-collapsed';
  selectionNoteCard.setAttribute('role', 'group');
  selectionNoteCard.setAttribute('aria-hidden', 'true');
  selectionNoteCard.appendChild(selectionNoteButton);
  selectionNoteCard.appendChild(selectionNoteTrash);
  selectionMenu.insertBefore(selectionNoteCard, selectionMenu.querySelector('button[data-selection-action="copy"]'));
  var selectionLocateButton = document.createElement('button');
  selectionLocateButton.type = 'button';
  selectionLocateButton.className = 'selection-locate-button';
  selectionLocateButton.setAttribute('data-selection-action', 'locate');
  selectionLocateButton.setAttribute('aria-label', textActions.locate);
  selectionLocateButton.title = textActions.locate;
  selectionLocateButton.classList.add('is-collapsed');
  selectionLocateButton.setAttribute('aria-hidden', 'true');
  selectionMenu.appendChild(selectionLocateButton);
  document.body.appendChild(selectionMenu);
  var inputMenu = buildTextMenu(inputActions, ['cut', 'copy', 'paste', 'all']);
  inputMenu.classList.add('input-select-menu');
  document.body.appendChild(inputMenu);
  var inputMenuButtons = {};
  Array.prototype.forEach.call(inputMenu.querySelectorAll('button'), function (button) {
    inputMenuButtons[button.getAttribute('data-selection-action')] = button;
  });
  var selectionOverlay = document.createElement('div');
  selectionOverlay.className = 'text-selection-overlay';
  selectionOverlay.hidden = true;
  selectionOverlay.setAttribute('aria-hidden', 'true');
  document.body.appendChild(selectionOverlay);
  var inputSelectionOverlay = document.createElement('div');
  inputSelectionOverlay.className = 'input-selection-overlay';
  inputSelectionOverlay.hidden = true;
  inputSelectionOverlay.setAttribute('aria-hidden', 'true');
  var inputSelectionHost = document.querySelector('.book-search-form');
  (inputSelectionHost || document.body).appendChild(inputSelectionOverlay);
  var inputMeasureMirror = null;
  var lastSelectedText = '';
  var lastCopiedText = '';

  // Reading notes: a click menu for a highlighted passage, a search-like
  // composer, the expanded editor, and a hover preview. User text is only
  // ever written with textContent/value.
  var highlightMenu = document.createElement('div');
  highlightMenu.className = 'text-select-menu reading-select-menu highlight-menu';
  highlightMenu.hidden = true;
  highlightMenu.setAttribute('role', 'toolbar');
  highlightMenu.setAttribute('aria-label', noteText.menuLabel);
  var highlightCancelButton = document.createElement('button');
  highlightCancelButton.type = 'button';
  highlightCancelButton.setAttribute('data-highlight-action', 'unhighlight');
  highlightCancelButton.innerHTML = TEXT_ICONS.highlight;
  highlightCancelButton.setAttribute('aria-label', noteText.unhighlight);
  highlightCancelButton.title = noteText.unhighlight;
  var highlightNoteCard = document.createElement('div');
  highlightNoteCard.className = 'highlight-menu-note';
  highlightNoteCard.setAttribute('role', 'group');
  var highlightNoteButton = document.createElement('button');
  highlightNoteButton.type = 'button';
  highlightNoteButton.setAttribute('data-highlight-action', 'note');
  highlightNoteButton.className = 'highlight-note-open';
  highlightNoteButton.innerHTML = NOTE_ICONS.pencil;
  highlightNoteButton.setAttribute('aria-label', noteText.addNote);
  highlightNoteButton.title = noteText.addNote;
  var highlightNoteTrash = document.createElement('button');
  highlightNoteTrash.type = 'button';
  highlightNoteTrash.setAttribute('data-highlight-action', 'delete-note');
  highlightNoteTrash.className = 'highlight-note-trash';
  highlightNoteTrash.innerHTML = NOTE_ICONS.trash;
  highlightNoteTrash.setAttribute('aria-label', noteText.deleteNote);
  highlightNoteTrash.title = noteText.deleteNote;
  highlightNoteTrash.tabIndex = -1;
  highlightNoteTrash.setAttribute('aria-hidden', 'true');
  highlightNoteCard.appendChild(highlightNoteButton);
  highlightNoteCard.appendChild(highlightNoteTrash);
  highlightMenu.appendChild(highlightCancelButton);
  highlightMenu.appendChild(highlightNoteCard);
  var highlightTextButtons = {};
  ['copy', 'all-block', 'all', 'search', 'web-search'].forEach(function (action) {
    var button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-highlight-action', action);
    button.innerHTML = TEXT_ICONS[action];
    button.setAttribute('aria-label', textActions[action]);
    button.title = textActions[action];
    if (action === 'search' && !document.getElementById('book-search-input')) button.hidden = true;
    highlightTextButtons[action] = button;
    highlightMenu.appendChild(button);
  });
  var highlightLocateButton = document.createElement('button');
  highlightLocateButton.type = 'button';
  highlightLocateButton.className = 'selection-locate-button';
  highlightLocateButton.setAttribute('data-highlight-action', 'locate');
  highlightLocateButton.setAttribute('aria-label', textActions.locate);
  highlightLocateButton.title = textActions.locate;
  highlightLocateButton.classList.add('is-collapsed');
  highlightLocateButton.setAttribute('aria-hidden', 'true');
  highlightMenu.appendChild(highlightLocateButton);
  document.body.appendChild(highlightMenu);

  var noteComposer = document.createElement('div');
  noteComposer.className = 'note-composer';
  noteComposer.hidden = true;
  noteComposer.setAttribute('role', 'group');
  noteComposer.setAttribute('aria-label', noteText.noteInput);
  var noteComposerInner = document.createElement('div');
  noteComposerInner.className = 'note-composer-inner';
  var noteComposerInput = document.createElement('textarea');
  noteComposerInput.className = 'note-composer-input';
  noteComposerInput.rows = 1;
  noteComposerInput.wrap = 'soft';
  noteComposerInput.placeholder = noteText.placeholder;
  noteComposerInput.setAttribute('aria-label', noteText.noteInput);
  noteComposerInput.setAttribute('autocomplete', 'off');
  noteComposerInput.setAttribute('enterkeyhint', 'done');
  noteComposerInner.appendChild(noteComposerInput);
  noteComposer.appendChild(noteComposerInner);
  var noteComposerScroll = document.createElement('span');
  noteComposerScroll.className = 'note-composer-scrollbar';
  noteComposerScroll.setAttribute('aria-hidden', 'true');
  var noteComposerScrollThumb = document.createElement('span');
  noteComposerScrollThumb.className = 'note-composer-scroll-thumb';
  noteComposerScroll.appendChild(noteComposerScrollThumb);
  noteComposer.appendChild(noteComposerScroll);
  var noteScrollPress = window.foliaroomCreateScrollbarPress
    ? window.foliaroomCreateScrollbarPress(noteComposerScrollThumb)
    : null;
  document.body.appendChild(noteComposer);
  var noteWidthMirror = document.createElement('span');
  noteWidthMirror.className = 'note-width-mirror';
  noteWidthMirror.setAttribute('aria-hidden', 'true');
  document.body.appendChild(noteWidthMirror);
  var noteHeightMirror = document.createElement('textarea');
  noteHeightMirror.className = 'note-height-mirror';
  noteHeightMirror.setAttribute('aria-hidden', 'true');
  noteHeightMirror.tabIndex = -1;
  noteHeightMirror.style.cssText = 'position:absolute!important;left:-9999px!important;top:-9999px!important;visibility:hidden!important;pointer-events:none!important;margin:0;border:0;resize:none;overflow:hidden;box-sizing:border-box;';
  document.body.appendChild(noteHeightMirror);

  var noteEditorBackdrop = document.createElement('div');
  noteEditorBackdrop.className = 'note-editor-backdrop';
  noteEditorBackdrop.hidden = true;
  noteEditorBackdrop.setAttribute('aria-hidden', 'true');
  var noteEditorLayer = document.createElement('div');
  noteEditorLayer.className = 'note-editor-layer';
  noteEditorLayer.hidden = true;
  var noteEditorScrim = document.createElement('div');
  noteEditorScrim.className = 'note-editor-scrim';
  var noteEditorCard = document.createElement('section');
  noteEditorCard.className = 'note-editor';
  noteEditorCard.setAttribute('role', 'dialog');
  noteEditorCard.setAttribute('aria-labelledby', 'note-editor-title');
  var noteEditorHead = document.createElement('header');
  noteEditorHead.className = 'note-editor-head';
  var noteEditorMark = document.createElement('span');
  noteEditorMark.className = 'note-editor-mark';
  noteEditorMark.setAttribute('aria-hidden', 'true');
  noteEditorMark.innerHTML = NOTE_ICONS.pencil;
  var noteEditorTitle = document.createElement('div');
  noteEditorTitle.className = 'note-editor-title';
  noteEditorTitle.id = 'note-editor-title';
  noteEditorTitle.setAttribute('role', 'heading');
  noteEditorTitle.setAttribute('aria-level', '2');
  noteEditorTitle.textContent = noteText.note;
  var noteEditorActions = document.createElement('div');
  noteEditorActions.className = 'note-editor-head-actions';
  var noteEditorMobileDone = document.createElement('button');
  noteEditorMobileDone.type = 'button';
  noteEditorMobileDone.className = 'note-editor-icon-button note-editor-mobile-done';
  noteEditorMobileDone.setAttribute('aria-label', noteText.done);
  noteEditorMobileDone.title = noteText.done;
  noteEditorMobileDone.innerHTML = NOTE_ICONS.close;
  noteEditorActions.appendChild(noteEditorMobileDone);
  noteEditorHead.appendChild(noteEditorMark);
  noteEditorHead.appendChild(noteEditorTitle);
  noteEditorHead.appendChild(noteEditorActions);
  var noteEditorQuote = document.createElement('p');
  noteEditorQuote.className = 'note-editor-quote';
  noteEditorQuote.hidden = true;
  var noteEditorInput = document.createElement('textarea');
  noteEditorInput.className = 'note-editor-input';
  noteEditorInput.rows = 5;
  noteEditorInput.placeholder = noteText.placeholder;
  noteEditorInput.setAttribute('aria-label', noteText.note);
  noteEditorInput.setAttribute('autocomplete', 'off');
  noteEditorInput.setAttribute('enterkeyhint', 'enter');
  var noteEditorList = document.createElement('div');
  noteEditorList.className = 'note-editor-list';
  noteEditorList.hidden = true;
  var noteEditorFoot = document.createElement('footer');
  noteEditorFoot.className = 'note-editor-foot';
  noteEditorFoot.hidden = true;
  var noteSaveStatus = document.createElement('span');
  noteSaveStatus.className = 'note-save-status';
  noteSaveStatus.setAttribute('role', 'status');
  noteSaveStatus.setAttribute('aria-live', 'polite');
  var noteEditorDone = document.createElement('button');
  noteEditorDone.type = 'button';
  noteEditorDone.className = 'note-editor-done';
  noteEditorDone.textContent = noteText.done;
  noteEditorFoot.appendChild(noteSaveStatus);
  noteEditorFoot.appendChild(noteEditorDone);
  noteEditorCard.appendChild(noteEditorHead);
  noteEditorCard.appendChild(noteEditorQuote);
  noteEditorCard.appendChild(noteEditorInput);
  noteEditorCard.appendChild(noteEditorList);
  noteEditorCard.appendChild(noteEditorFoot);
  noteEditorLayer.appendChild(noteEditorScrim);
  noteEditorLayer.appendChild(noteEditorCard);
  document.body.appendChild(noteEditorBackdrop);
  document.body.appendChild(noteEditorLayer);

  var noteConfirmLayer = document.createElement('div');
  noteConfirmLayer.className = 'note-confirm-layer';
  noteConfirmLayer.hidden = true;
  var noteConfirmScrim = document.createElement('div');
  noteConfirmScrim.className = 'note-confirm-scrim';
  var noteConfirmCard = document.createElement('section');
  noteConfirmCard.className = 'note-confirm-card';
  noteConfirmCard.setAttribute('role', 'alertdialog');
  noteConfirmCard.setAttribute('aria-label', noteText.confirmTitle);
  var noteConfirmAlert = document.createElement('span');
  noteConfirmAlert.className = 'note-confirm-alert';
  noteConfirmAlert.setAttribute('aria-hidden', 'true');
  noteConfirmAlert.innerHTML = NOTE_ICONS.alert;
  var noteConfirmNote = document.createElement('span');
  noteConfirmNote.className = 'note-confirm-note';
  var noteConfirmNoteIcon = document.createElement('span');
  noteConfirmNoteIcon.className = 'note-confirm-note-icon';
  noteConfirmNoteIcon.setAttribute('aria-hidden', 'true');
  noteConfirmNoteIcon.innerHTML = NOTE_ICONS.pencil;
  var noteConfirmSnippet = document.createElement('span');
  noteConfirmSnippet.className = 'note-confirm-snippet';
  noteConfirmNote.appendChild(noteConfirmNoteIcon);
  noteConfirmNote.appendChild(noteConfirmSnippet);
  var noteConfirmActions = document.createElement('div');
  noteConfirmActions.className = 'note-confirm-actions';
  var noteConfirmCancel = document.createElement('button');
  noteConfirmCancel.type = 'button';
  noteConfirmCancel.className = 'note-confirm-keep';
  noteConfirmCancel.innerHTML = NOTE_ICONS.check;
  noteConfirmCancel.setAttribute('aria-label', noteText.keepAction);
  noteConfirmCancel.title = noteText.keepAction;
  var noteConfirmDelete = document.createElement('button');
  noteConfirmDelete.type = 'button';
  noteConfirmDelete.className = 'note-confirm-delete';
  noteConfirmDelete.innerHTML = NOTE_ICONS.trash;
  noteConfirmDelete.setAttribute('aria-label', noteText.deleteAction);
  noteConfirmDelete.title = noteText.deleteAction;
  noteConfirmActions.appendChild(noteConfirmCancel);
  noteConfirmActions.appendChild(noteConfirmDelete);
  noteConfirmCard.appendChild(noteConfirmAlert);
  noteConfirmCard.appendChild(noteConfirmNote);
  noteConfirmCard.appendChild(noteConfirmActions);
  noteConfirmLayer.appendChild(noteConfirmScrim);
  noteConfirmLayer.appendChild(noteConfirmCard);

  var notePreview = document.createElement('div');
  notePreview.className = 'note-preview';
  notePreview.hidden = true;
  notePreview.setAttribute('aria-hidden', 'true');
  var notePreviewLabel = document.createElement('div');
  notePreviewLabel.className = 'note-preview-label';
  notePreviewLabel.innerHTML = NOTE_ICONS.pencil;
  var notePreviewLabelText = document.createElement('span');
  notePreviewLabelText.textContent = noteText.note;
  notePreviewLabel.appendChild(notePreviewLabelText);
  var notePreviewText = document.createElement('div');
  notePreviewText.className = 'note-preview-text';
  notePreview.appendChild(notePreviewLabel);
  notePreview.appendChild(notePreviewText);
  document.body.appendChild(notePreview);

  var FINE_HOVER = window.matchMedia ? window.matchMedia('(hover:hover) and (pointer:fine)') : null;
  var readingNoteStorageKey = 'library-reading-notes:' + location.pathname;
  var readingNotes = {};
  var noteIdSeq = 0;
  var noteMenuState = null;
  var noteMenuHideTimer = 0;
  var noteArmTimer = 0;
  var noteCollapseAnim = null;
  var noteComposerState = null;
  var noteComposerOpen = false;
  var noteComposerHideTimer = 0;
  var noteComposerWidthAnimation = null;
  var noteComposerContentAnimation = null;
  var noteComposerExpandAnim = null;
  var noteComposerPositionRaf = 0;
  var noteComposerInnerAnim = null;
  var noteComposerWidthSettleTimer = 0;
  var noteComposerReturn = null;
  var noteComposerReturnPointer = null;
  var noteComposerScrollGuard = {y: 0, armed: false, until: 0, intentAt: -1e9, userUntil: 0, raf1: 0, raf2: 0, t1: 0, t2: 0};
  var noteOpenGhost = null;
  var noteOpenGhostAnim = null;
  var noteOpenGhostColorRaf = 0;
  var noteScrollDrag = null;
  var noteEditorOpen = false;
  var noteEditorState = null;
  var noteEditorRowsSaveTimer = 0;
  var noteEditorHideTimer = 0;
  var noteEditorAnimCleanup = 0;
  var noteEditorBaseWidth = 0;
  var noteEditorBaseHeight = 0;
  var noteConfirmState = null;
  var noteConfirmHideTimer = 0;
  var activeNoteHid = null;
  var noteDraft = '';
  var noteSaveTimer = 0;
  var noteSaveFailed = false;
  var hoverPreviewTimer = 0;
  var hoverPreviewHid = null;
  var hoverPreviewMark = null;
  var hoverPreviewHideTimer = 0;
  var hoverPreviewLeaveTimer = 0;
  var notePreviewPressed = false;
  var notePreviewReleasePending = false;
  var notePreviewReleasePoint = null;
  var notePreviewReleaseAt = 0;
  var noteMarkPointerDown = null;
  var noteMenuDismissPointer = null;
  var noteLayoutFrame = 0;
  function applyNoteLanguage() {
    noteLang = noteUiLanguage();
    noteText = NOTE_ACTIONS[noteLang] || NOTE_ACTIONS.en;
    selectionNoteButton.setAttribute('aria-label', noteText.addNote);
    selectionNoteButton.title = noteText.addNote;
    selectionNoteTrash.setAttribute('aria-label', noteText.deleteNote);
    selectionNoteTrash.title = noteText.deleteNote;
    highlightMenu.setAttribute('aria-label', noteText.menuLabel);
    highlightCancelButton.setAttribute('aria-label', noteText.unhighlight);
    highlightCancelButton.title = noteText.unhighlight;
    highlightNoteButton.setAttribute('aria-label', noteText.addNote);
    highlightNoteButton.title = noteText.addNote;
    highlightNoteTrash.setAttribute('aria-label', noteText.deleteNote);
    highlightNoteTrash.title = noteText.deleteNote;
    noteComposerInput.placeholder = noteText.placeholder;
    noteComposer.setAttribute('aria-label', noteText.noteInput);
    noteComposerInput.setAttribute('aria-label', noteText.noteInput);
    noteEditorTitle.textContent = noteEditorOpen && noteEditorState && noteEditorState.hids
      ? readingNoteCountLabel(noteEditorState.hids.length) : noteText.note;
    noteEditorMobileDone.setAttribute('aria-label', noteText.done);
    noteEditorMobileDone.title = noteText.done;
    noteEditorInput.placeholder = noteText.placeholder;
    noteEditorInput.setAttribute('aria-label', noteText.note);
    noteEditorDone.textContent = noteText.done;
    noteConfirmCard.setAttribute('aria-label', noteText.confirmTitle);
    noteConfirmCancel.setAttribute('aria-label', noteText.keepAction);
    noteConfirmCancel.title = noteText.keepAction;
    noteConfirmDelete.setAttribute('aria-label', noteText.deleteAction);
    noteConfirmDelete.title = noteText.deleteAction;
    notePreviewLabelText.textContent = noteText.note;
    if (noteSaveStatus.classList.contains('is-error')) noteSaveStatus.textContent = noteText.saveFailed;
    var selectionStrip = selectionNoteButton.querySelector('.note-strip-text');
    if (selectionStrip) {
      selectionNoteButton.setAttribute('aria-label', noteText.stripEdit + selectionStrip.textContent);
      selectionNoteButton.title = noteText.editNote;
    } else {
      selectionNoteButton.setAttribute('aria-label', noteText.addNote);
      selectionNoteButton.title = noteText.addNote;
    }
    var highlightStrip = highlightNoteButton.querySelector('.note-strip-text');
    if (highlightStrip) {
      highlightNoteButton.setAttribute('aria-label', noteText.stripEdit + highlightStrip.textContent);
      highlightNoteButton.title = noteText.editNote;
    } else {
      highlightNoteButton.setAttribute('aria-label', noteText.addNote);
      highlightNoteButton.title = noteText.addNote;
    }
    if (noteEditorState && noteEditorState.rows) {
      for (var i = 0; i < noteEditorState.rows.length; i++) {
        var row = noteEditorState.rows[i];
        row.input.placeholder = noteText.placeholder;
        row.input.setAttribute('aria-label', noteEditorRowLabel(i, noteEditorState.rows.length));
      }
    }
  }
  document.addEventListener('foliaroom-ui-language', applyNoteLanguage);
  applyNoteLanguage();
  var READING_HIGHLIGHT_NAME = 'reading-highlight';
  var readingHighlightStorageKey = 'library-reading-highlights:' + location.pathname;
  var readingHighlights = [];
  var readingHighlightRenderFrame = 0;
  var readingHighlightObserver = null;
  var lastReadingMenuRange = null;
  var selectionFrame = 0;
  var menuPressActive = false;
  var menuPressTimer = 0;
  var menuActionHandled = false;
  var keepSelectionMenuPosition = false;
  var selectionMenuTapPending = null;
  var selectionMenuHoldTimer = 0;
  var selectionMenuHoldRange = null;
  var selectionMenuHoldText = '';
  var selectionOverlayRects = [];
  var selectionOverlayActive = false;
  var selectionDocBounds = null;
  var overlayFrame = 0;
  var inputMenuTarget = null;
  var inputPressTarget = null;
  var inputPressTimer = 0;
  var inputPressX = 0;
  var inputPressY = 0;
  var customSelectionRange = null;
  var readingLayoutReleasePending = false;
  var customSelectionFocusAtStart = false;
  var readingPressTimer = 0;
  var readingPressX = 0;
  var readingPressY = 0;
  var readingAnchorRange = null;
  var readingDragging = false;

  function hideSelectionMenu(immediate) {
    if (!immediate && selectionMenu.classList.contains('is-closing')) return;
    cancelSelectionNoteCollapse();
    finishSelectionNoteBarAnimation();
    clearSelectionNoteExitSpacer();
    resetSelectionNoteRemoveState();
    selectionMenuPlacement = null;
    selectionMenu._pinned = null;
    if (!selectionMenu.classList.contains('is-edge-pinned')) {
      selectionMenu.classList.remove('is-edge-releasing');
    }
    selectionMenu._w = 0;
    selectionMenu._h = 0;
    var cleanup = function () {
      setLocateButtonShown(selectionLocateButton, false);
      selectionLocateButton._direction = null;
      selectionLocateButton.classList.remove('is-locate-entering');
      selectionMenu.classList.remove('is-edge-pinned', 'is-edge-releasing');
      selectionMenu.classList.remove('is-note-resizing');
      if (selectionMenu._edgeReleaseTimer) { window.clearTimeout(selectionMenu._edgeReleaseTimer); selectionMenu._edgeReleaseTimer = 0; }
      if (selectionMenu._noteResizeTimer) { window.clearTimeout(selectionMenu._noteResizeTimer); selectionMenu._noteResizeTimer = 0; }
    };
    if (selectionMenu.hidden) {
      cleanup();
      return;
    }
    if (immediate) {
      if (selectionMenu._hideTimer) { clearTimeout(selectionMenu._hideTimer); selectionMenu._hideTimer = 0; }
      selectionMenu._hideCleanup = null;
      selectionMenu.hidden = true;
      selectionMenu.classList.remove('is-closing', 'is-entering');
      cleanup();
      return;
    }
    // Keep the pinned layer and locate button intact through the exit so the
    // visible menu fades in place instead of jumping to document coordinates.
    concealMenu(selectionMenu, cleanup);
  }

  function hideInputMenu(immediate) {
    if (immediate) {
      if (inputMenu._hideTimer) { clearTimeout(inputMenu._hideTimer); inputMenu._hideTimer = 0; }
      inputMenu._hideCleanup = null;
      inputMenu.hidden = true;
      inputMenu.classList.remove('is-closing', 'is-entering');
    }
    concealMenu(inputMenu);
    inputMenuTarget = null;
  }

  function selectionElement(node) {
    return node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
  }

  function rangeIsReading(range) {
    if (!range || range.collapsed) return false;
    var startEl = selectionElement(range.startContainer);
    var endEl = selectionElement(range.endContainer);
    if (!startEl || !endEl) return false;
    function allowed(el) {
      if (!el.closest) return false;
      if (el.closest('input,textarea,select,[contenteditable="true"],.text-select-menu')) return false;
      var link = el.closest('a');
      if (link && !link.classList.contains('noteref')) return false;
      if (el.closest('button,.toc,.book-downloads,.book-search,.page-scrollbar,.reading-settings,.toolbar-options,#theme-toggle,#back-link,.note-composer,.note-editor-layer,.note-confirm-layer,.note-preview')) return false;
      return !!el.closest('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    }
    return allowed(startEl) && allowed(endEl);
  }

  function selectionIsReading(sel) {
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    return rangeIsReading(sel.getRangeAt(0));
  }

  function menuOpen(menu) {
    return !!(menu && !menu.hidden && !menu.classList.contains('is-closing'));
  }

  function revealMenu(menu) {
    if (menu._hideTimer) { clearTimeout(menu._hideTimer); menu._hideTimer = 0; }
    if (menu._hideCleanup) {
      var cleanup = menu._hideCleanup;
      menu._hideCleanup = null;
      cleanup();
    }
    var wasHidden = menu.hidden;
    var wasClosing = menu.classList.contains('is-closing');
    menu.classList.remove('is-closing');
    menu._fresh = wasHidden || wasClosing;
    if (wasHidden) {
      menu.hidden = false;
      menu._w = 0;
      menu._h = 0;
      menu.classList.add('is-entering');
    }
  }

  function concealMenu(menu, onHidden) {
    if (!menu || menu.hidden) {
      if (onHidden) onHidden();
      return;
    }
    if (menu.classList.contains('is-closing')) return;
    if (menu._hideTimer) { clearTimeout(menu._hideTimer); menu._hideTimer = 0; }
    menu.classList.remove('is-entering');
    menu.classList.add('is-closing');
    menu._hideCleanup = onHidden || null;
    menu._hideTimer = window.setTimeout(function () {
      menu._hideTimer = 0;
      if (menu.classList.contains('is-closing')) {
        menu.hidden = true;
        menu._w = 0;
        menu._h = 0;
        menu.classList.remove('is-closing');
        menu.classList.remove('is-entering');
        var cleanup = menu._hideCleanup;
        menu._hideCleanup = null;
        if (cleanup) cleanup();
      }
    }, 230);
  }

  function positionTextMenu(menu, rect, snap) {
    revealMenu(menu);
    var vv = window.visualViewport;
    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    var vx = vv ? vv.offsetLeft : 0;
    var vy = vv ? vv.offsetTop : 0;
    var mw = menu._w;
    var mh = menu._h;
    if (!mw || !mh) {
      // Reading menus can contain a variable-width note preview pill, so
      // measure each visible card instead of assuming every card is 2.2em.
      var intrinsic = (menu === selectionMenu || menu === highlightMenu) ? menuButtonsIntrinsicSize(menu) : null;
      if (intrinsic && intrinsic.width > 0 && intrinsic.height > 0) {
        mw = intrinsic.width;
        mh = intrinsic.height;
      } else {
        var visibleButtons = menu.querySelectorAll('button:not([hidden]):not(.is-collapsed)').length;
        var menuStyle = window.getComputedStyle(menu);
        var gapText = menuStyle.columnGap || menuStyle.gap || '0px';
        var menuGap = parseFloat(gapText);
        var firstVisible = menu.querySelector('button:not([hidden]):not(.is-collapsed)');
        var buttonStyle = firstVisible ? window.getComputedStyle(firstVisible) : null;
        var buttonW = buttonStyle ? parseFloat(buttonStyle.width) : NaN;
        var buttonH = buttonStyle ? parseFloat(buttonStyle.height) : NaN;
        if (visibleButtons && isFinite(menuGap) && isFinite(buttonW) && buttonW > 0 && isFinite(buttonH) && buttonH > 0) {
          mw = visibleButtons * buttonW + (visibleButtons - 1) * menuGap;
          mh = buttonH;
        } else {
          mw = menu.offsetWidth;
          mh = menu.offsetHeight;
        }
      }
      menu._w = mw;
      menu._h = mh;
    }
    var readingMenu = rect.reading === true;
    var pageX = readingMenu ? (window.scrollX || window.pageXOffset || 0) : 0;
    var left = rect.left + rect.width / 2 - mw / 2 + pageX;
    var minLeft = vx + pageX + 8;
    var maxLeft = Math.max(minLeft, vx + pageX + vw - mw - 8);
    left = Math.min(maxLeft, Math.max(minLeft, left));
    var top;
    if (readingMenu) {
      // Document coordinates: the reading menu scrolls with the text and is
      // allowed to leave the viewport above or below; it is never docked.
      top = rect.topDocument;
    } else {
      if (rect.forceTop != null) {
        top = rect.forceTop;
      } else if (rect.forceBelow) {
        top = rect.bottom + 10;
      } else {
        top = rect.top - mh - 10;
        if (top < vy + 8) top = rect.bottom + 10;
      }
      var minTop = vy + 8;
      if (rect.minTop != null) minTop = Math.max(minTop, rect.minTop);
      var maxTop = Math.max(minTop, vy + vh - mh - 8);
      top = Math.min(maxTop, Math.max(minTop, top));
    }
    var leftValue = Math.round(left) + 'px';
    var topValue = Math.round(top) + 'px';
    var snapPosition = !!snap || !!menu._fresh;
    menu._fresh = false;
    if (snapPosition) menu.classList.add('is-repositioning');
    if (menu.style.left !== leftValue) menu.style.left = leftValue;
    if (menu.style.top !== topValue) menu.style.top = topValue;
    if (menu === selectionMenu) {
      menu._normalDocTop = top;
      updateSelectionMenuPin();
    }
    if (snapPosition) {
      void menu.offsetWidth;
      window.requestAnimationFrame(function () {
        if (!menu._fresh) menu.classList.remove('is-repositioning');
      });
    }
  }

  function selectionMenuSafeBottom() {
    var ref = document.getElementById('options-toggle')
      || document.getElementById('theme-toggle')
      || document.getElementById('reading-toggle')
      || document.getElementById('back-link');
    if (ref) {
      var r = ref.getBoundingClientRect();
      if (r.width || r.height) return r.top;
    }
    var rootSize = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 18;
    return rootSize * 0.75;
  }

  function selectionMenuSafeTop() {
    if (COARSE && COARSE.matches) {
      var bar = document.querySelector('.book-search-form');
      if (bar) {
        var barRect = bar.getBoundingClientRect();
        if (barRect.width || barRect.height) return barRect.bottom + 8;
      }
    }
    return selectionMenuSafeBottom();
  }

  function beginReadingMenuResizeSpring(menu) {
    if (!menu) return;
    menu.classList.add('is-note-resizing');
    if (menu._noteResizeTimer) window.clearTimeout(menu._noteResizeTimer);
    menu._noteResizeTimer = window.setTimeout(function () {
      menu._noteResizeTimer = 0;
      menu.classList.remove('is-note-resizing');
    }, 520);
  }

  function setLocateButtonShown(button, shown) {
    if (!button) return;
    button.classList.toggle('is-collapsed', !shown);
    button.setAttribute('aria-hidden', shown ? 'false' : 'true');
    button.classList.remove('is-releasing', 'is-pressing');
  }

  function menuButtonsIntrinsicSize(menu) {
    var gapStyle = window.getComputedStyle(menu);
    var gap = parseFloat(gapStyle.columnGap || gapStyle.gap || '0');
    if (!isFinite(gap)) gap = 0;
    var buttons = menu.querySelectorAll('.highlight-menu-note, button:not([hidden]):not(.is-collapsed):not(.highlight-note-open):not(.highlight-note-trash)');
    var standard = 2.2 * (parseFloat(gapStyle.fontSize) || 14.76);
    var total = 0;
    var count = 0;
    var height = standard;
    for (var i = 0; i < buttons.length; i++) {
      var button = buttons[i];
      if (button.classList.contains('is-collapsed')) continue;
      var buttonW = standard;
      if (button.classList.contains('has-note')) {
        // offsetWidth is the layout width: an ancestor transform (for example
        // the toolbar's is-entering scale animation) must not skew the measure.
        buttonW = button.offsetWidth || button.getBoundingClientRect().width || standard;
      }
      total += buttonW;
      count++;
      if (i === 0) {
        var measuredH = parseFloat(window.getComputedStyle(button).height);
        if (isFinite(measuredH) && measuredH > 0) height = measuredH;
      }
    }
    return {width: count ? total + (count - 1) * gap : 0, height: height};
  }

  function resizeSelectionMenuForLocate(oldRect, oldWidth) {
    var pinned = !!selectionMenu._pinned;
    var sx = pinned ? 0 : (window.scrollX || window.pageXOffset || 0);
    var vw = window.innerWidth;
    var size = menuButtonsIntrinsicSize(selectionMenu);
    selectionMenu._w = size.width;
    selectionMenu._h = size.height;
    var oldLeft = oldRect.left + sx;
    var center = oldLeft + oldWidth / 2;
    var newLeft = Math.min(sx + vw - selectionMenu._w - 8, Math.max(sx + 8, center - selectionMenu._w / 2));
    beginReadingMenuResizeSpring(selectionMenu);
    selectionMenu.style.left = Math.round(newLeft) + 'px';
  }

  function updateSelectionMenuPin() {
    if (!menuOpen(selectionMenu) || !isFinite(selectionMenu._normalDocTop)) {
      setSelectionMenuPinned(null);
      return;
    }
    var sy = window.scrollY || window.pageYOffset || 0;
    var vh = window.innerHeight;
    var mh = selectionMenu._h || selectionMenu.offsetHeight || 44;
    var inset = selectionMenuSafeTop();
    var bottomInset = selectionMenuSafeBottom();
    var normalTop = selectionMenu._normalDocTop - sy;
    var edge = null;
    if (normalTop < inset) edge = 'top';
    else if (normalTop + mh > vh - bottomInset) edge = 'bottom';
    var locate = null;
    if (selectionDocBounds) {
      if (selectionDocBounds.bottom < sy - 0.5) locate = 'above';
      else if (selectionDocBounds.top > sy + vh + 0.5) locate = 'below';
    }
    var oldEdge = selectionMenu._pinned || null;
    var oldLocate = selectionLocateButton._direction || null;
    if (oldEdge !== edge || oldLocate !== locate) {
      var oldRect = selectionMenu.getBoundingClientRect();
      var oldW = oldRect.width || selectionMenu._w || 0;
      selectionMenu._pinned = edge;
      if (edge) {
        if (selectionMenu._edgeReleaseTimer) {
          window.clearTimeout(selectionMenu._edgeReleaseTimer);
          selectionMenu._edgeReleaseTimer = 0;
        }
        selectionMenu.classList.remove('is-edge-releasing');
      }
      else if (oldEdge) selectionMenu.classList.add('is-edge-releasing');
      selectionMenu.classList.toggle('is-edge-pinned', !!edge);
      if (locate) {
        selectionLocateButton.innerHTML = locate === 'above' ? LOCATE_UP_ICON : LOCATE_DOWN_ICON;
        selectionLocateButton._direction = locate;
      } else {
        selectionLocateButton._direction = null;
      }
      setLocateButtonShown(selectionLocateButton, !!locate);
      resizeSelectionMenuForLocate(oldRect, oldW);
      if (locate && locate !== oldLocate) {
        selectionLocateButton.classList.remove('is-locate-entering');
        void selectionLocateButton.offsetWidth;
        selectionLocateButton.classList.add('is-locate-entering');
      } else if (!locate) {
        selectionLocateButton.classList.remove('is-locate-entering');
      }
      if (!edge && oldEdge) {
        if (selectionMenu._edgeReleaseTimer) window.clearTimeout(selectionMenu._edgeReleaseTimer);
        selectionMenu._edgeReleaseTimer = window.setTimeout(function () {
          selectionMenu._edgeReleaseTimer = 0;
          if (!selectionMenu._pinned) selectionMenu.classList.remove('is-edge-releasing');
        }, 500);
      }
    }
    if (edge) {
      mh = selectionMenu._h || selectionMenu.offsetHeight || mh;
      var pinTop = edge === 'top' ? inset : Math.max(inset, vh - mh - bottomInset);
      var pinnedTop = Math.round(pinTop) + 'px';
      if (selectionMenu.style.top !== pinnedTop) selectionMenu.style.top = pinnedTop;
    } else if (oldEdge) {
      selectionMenu.style.top = Math.round(selectionMenu._normalDocTop) + 'px';
    }
  }

  function setSelectionMenuPinned(dir) {
    if (selectionMenu.classList.contains('is-closing')) return;
    if (dir) { updateSelectionMenuPin(); return; }
    if (!selectionMenu._pinned && selectionLocateButton.classList.contains('is-collapsed')) return;
    var oldRect = selectionMenu.getBoundingClientRect();
    var oldW = oldRect.width || selectionMenu._w || 0;
    selectionMenu._pinned = null;
    selectionMenu.classList.remove('is-edge-pinned');
    selectionMenu.classList.remove('is-edge-releasing');
    setLocateButtonShown(selectionLocateButton, false);
    selectionLocateButton._direction = null;
    selectionLocateButton.classList.remove('is-locate-entering');
    resizeSelectionMenuForLocate(oldRect, oldW);
    if (isFinite(selectionMenu._normalDocTop)) {
      selectionMenu.style.top = Math.round(selectionMenu._normalDocTop) + 'px';
    }
  }

  var selectionMenuPositionFrame = 0;
  var customOverlayFrame = 0;
  var selectionMenuPlacement = null;
  var selectionMenuBarBottom = 0;
  var selectionOverlayPieces = new Map();
  var selectionVisibleBounds = {count: 0, left: 0, right: 0};
  var selectionStartCache = {node: null, offset: -1, left: 0, top: 0, width: 0, height: 0};
  var selectionEndCache = {node: null, offset: -1, left: 0, top: 0, width: 0, height: 0};

  function selectionStartRect(range) {
    if (!range) return null;
    var node = range.startContainer;
    var offset = range.startOffset;
    var cache = selectionStartCache;
    var temp = document.createRange();
    var r = null;
    if (node && node.nodeType === 3) {
      var len = node.nodeValue ? node.nodeValue.length : 0;
      if (offset < len) {
        temp.setStart(node, offset);
        temp.setEnd(node, Math.min(len, offset + 1));
        r = temp.getBoundingClientRect();
      }
      if (!r || (!r.width && !r.height)) {
        // A selection can start exactly at the boundary after a text node.
        // In that case the first character belongs to the next rect/line, so
        // use the first visible rect of the range instead of the paragraph.
        try {
          var rangeRects = range.getClientRects();
          for (var ri = 0; ri < rangeRects.length; ri++) {
            if (rangeRects[ri].width > 0.5 && rangeRects[ri].height > 0.5) {
              r = rangeRects[ri];
              break;
            }
          }
        } catch (e) {}
      }
      if (!r || (!r.width && !r.height)) {
        var parent = node.parentElement;
        r = parent ? parent.getBoundingClientRect() : null;
      }
    } else if (node && node.nodeType === 1) {
      var child = node.childNodes[Math.min(offset, node.childNodes.length - 1)];
      if (child && child.nodeType === 3 && child.nodeValue && child.nodeValue.length) {
        temp.setStart(child, 0);
        temp.setEnd(child, 1);
        r = temp.getBoundingClientRect();
      }
      if (!r || (!r.width && !r.height)) {
        var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
        var tn;
        while ((tn = walker.nextNode())) {
          if (!tn.nodeValue || !tn.nodeValue.trim()) continue;
          temp.setStart(tn, 0);
          temp.setEnd(tn, Math.min(1, tn.nodeValue.length));
          r = temp.getBoundingClientRect();
          if (r && (r.width || r.height)) break;
        }
      }
      if (!r || (!r.width && !r.height)) r = node.getBoundingClientRect();
    }
    if (!r) return null;
    var sx0 = window.scrollX || window.pageXOffset || 0;
    var sy0 = window.scrollY || window.pageYOffset || 0;
    cache.node = node;
    cache.offset = offset;
    cache.left = r.left + sx0;
    cache.top = r.top + sy0;
    cache.width = r.width;
    cache.height = r.height;
    return {left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.top + r.height};
  }

  function scheduleCustomSelectionOverlayRefresh() {
    if (customOverlayFrame) return;
    customOverlayFrame = window.requestAnimationFrame(function () {
      customOverlayFrame = 0;
      var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
      if (!range) {
        var sel = window.getSelection();
        if (selectionIsReading(sel)) range = sel.getRangeAt(0);
      }
      if (range) updateSelectionOverlay(range);
    });
  }

  function selectionEndRect(range) {
    if (!range) return null;
    var node = range.endContainer;
    var offset = range.endOffset;
    var cache = selectionEndCache;
    var temp = document.createRange();
    var r = null;
    if (node && node.nodeType === 3) {
      if (offset > 0) {
        temp.setStart(node, offset - 1);
        temp.setEnd(node, offset);
        r = temp.getBoundingClientRect();
      }
      if (!r || (!r.width && !r.height)) {
        var prev = node.previousSibling;
        while (prev && !(prev.nodeType === 3 && prev.nodeValue && prev.nodeValue.length)) prev = prev.previousSibling;
        if (prev) {
          temp.setStart(prev, Math.max(0, prev.nodeValue.length - 1));
          temp.setEnd(prev, prev.nodeValue.length);
          r = temp.getBoundingClientRect();
        }
      }
      if (!r || (!r.width && !r.height)) {
        var parent = node.parentElement;
        r = parent ? parent.getBoundingClientRect() : null;
      }
    } else if (node && node.nodeType === 1) {
      var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
      var last = null, tn;
      while ((tn = walker.nextNode())) {
        if (tn.nodeValue && tn.nodeValue.trim()) last = tn;
      }
      if (last) {
        temp.setStart(last, Math.max(0, last.nodeValue.length - 1));
        temp.setEnd(last, last.nodeValue.length);
        r = temp.getBoundingClientRect();
      }
      if (!r || (!r.width && !r.height)) r = node.getBoundingClientRect();
    }
    if (!r) return null;
    var sx0 = window.scrollX || window.pageXOffset || 0;
    var sy0 = window.scrollY || window.pageYOffset || 0;
    cache.node = node;
    cache.offset = offset;
    cache.left = r.left + sx0;
    cache.top = r.top + sy0;
    cache.width = r.width;
    cache.height = r.height;
    return {left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.top + r.height};
  }

  function selectionMenuCenterX(range, startRect, endRect, fallbackCenter) {
    if (endRect) {
      // Horizontal placement uses the same start-to-end character span for
      // single-line and multi-line selections.
      return (startRect.left + endRect.left + endRect.width) / 2;
    }
    if (selectionOverlayActive && selectionVisibleBounds.count > 0) {
      var sx = Math.round(window.scrollX || window.pageXOffset || 0);
      return (selectionVisibleBounds.left + selectionVisibleBounds.right) / 2 - sx;
    }
    if (customSelectionRange !== range) {
      try {
        var b = range.getBoundingClientRect();
        if (b && (b.width || b.height)) return b.left + b.width / 2;
      } catch (e) {}
    }
    return fallbackCenter;
  }

  function selectionFocusAtStart(range) {
    if (COARSE && COARSE.matches) return customSelectionFocusAtStart;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.focusNode) return null;
    try {
      var focus = document.createRange();
      focus.setStart(sel.focusNode, sel.focusOffset);
      focus.collapse(true);
      var active = sel.getRangeAt(0);
      if (focus.compareBoundaryPoints(Range.START_TO_START, active) <= 0) return true;
      if (focus.compareBoundaryPoints(Range.END_TO_END, active) >= 0) return false;
    } catch (e) {}
    return null;
  }

  function selectionMenuFullyOutsideViewport() {
    if (!selectionMenu || selectionMenu.hidden) return false;
    var r = selectionMenu.getBoundingClientRect();
    var vv = window.visualViewport;
    var vx = vv ? vv.offsetLeft : 0;
    var vy = vv ? vv.offsetTop : 0;
    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    return r.bottom <= vy || r.top >= vy + vh || r.right <= vx || r.left >= vx + vw;
  }

  function selectionMenuAnchor(range) {
    var rect = selectionStartRect(range);
    if (!rect) return null;
    var vv = window.visualViewport;
    var vx = vv ? vv.offsetLeft : 0;
    var vy = vv ? vv.offsetTop : 0;
    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    var pageY = window.scrollY || window.pageYOffset || 0;
    var mh = selectionMenu._h || selectionMenu.offsetHeight || 44;
    var endRect = selectionEndRect(range);
    var centerX = selectionMenuCenterX(range, rect, endRect, vx + vw / 2);
    var aboveTop = rect.top - mh - 10;
    // The menu follows the active end of the selection gesture (the last
    // selected character): upward selection opens above that endpoint,
    // downward selection opens below it.  Keep that side for the lifetime of
    // this selection; when it reaches a viewport edge the pinning layer holds
    // it at the edge instead of flipping it to the opposite side.
    var belowTop = (endRect ? Math.max(rect.bottom, endRect.bottom) : rect.bottom) + 10;
    if (selectionMenuPlacement === null) {
      selectionMenuPlacement = selectionFocusAtStart(range) === false ? 'below' : 'above';
    }
    var topViewport = selectionMenuPlacement === 'above' ? aboveTop : belowTop;
    return {
      left: centerX,
      width: 0,
      reading: true,
      topDocument: topViewport + pageY
    };
  }

  function refreshSelectionMenuPosition() {
    if (!menuOpen(selectionMenu)) return;
    if (selectionNoteBarAnim) return;
    if (keepSelectionMenuPosition && !(COARSE && COARSE.matches)) return;
    selectionMenuBarBottom = 0;
    var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
    if (!range) {
      var sel = window.getSelection();
      if (selectionIsReading(sel)) range = sel.getRangeAt(0);
    }
    if (!range) return;
    showSelectionMenu(range, lastSelectedText || range.toString());
  }

  function scheduleSelectionMenuPositionRefresh() {
    if (selectionMenuPositionFrame) return;
    selectionMenuPositionFrame = window.requestAnimationFrame(function () {
      selectionMenuPositionFrame = window.requestAnimationFrame(function () {
        selectionMenuPositionFrame = 0;
        refreshSelectionMenuPosition();
      });
    });
  }

  function showSelectionMenu(range, text) {
    if (text === undefined) {
      var sel = window.getSelection();
      text = sel ? sel.toString() : '';
    }
    if (!text.trim()) { hideSelectionMenu(); return; }
    if (COARSE && COARSE.matches && highlightMenu.classList.contains('is-closing')) {
      // A long press just started a new body selection while the old highlight
      // menu is playing its ordinary text-menu exit. Let that exit finish before
      // the selection toolbar enters, so the two toolbars never share the screen.
      selectionMenuHoldRange = range.cloneRange();
      selectionMenuHoldText = text;
      if (selectionMenuHoldTimer) clearTimeout(selectionMenuHoldTimer);
      selectionMenuHoldTimer = window.setTimeout(function () {
        selectionMenuHoldTimer = 0;
        var held = selectionMenuHoldRange;
        var heldText = selectionMenuHoldText;
        selectionMenuHoldRange = null;
        selectionMenuHoldText = '';
        if (!held) return;
        if (noteMenuState || !highlightMenu.hidden || !customSelectionRange || customSelectionRange.collapsed) return;
        showSelectionMenu(held, heldText);
      }, 240);
      return;
    }
    lastSelectedText = text;
    try { lastReadingMenuRange = range.cloneRange(); } catch (e) {}
    updateHighlightButtonState(range);
    // Reveal first so a previously hidden toolbar is laid out; otherwise the
    // fallback height (44) is used for above-placement and the toolbar jumps
    // by about 11px as soon as it becomes visible.
    revealMenu(selectionMenu);
    var snapFresh = !!selectionMenu._fresh;
    var anchor = selectionMenuAnchor(range);
    if (anchor) {
      positionTextMenu(selectionMenu, anchor, snapFresh);
    } else hideSelectionMenu();
  }

  function clearSelectionOverlay() {
    selectionOverlayRects = [];
    selectionOverlayActive = false;
    selectionDocBounds = null;
    selectionOverlay.hidden = true;
    selectionOverlay.textContent = '';
    if (!desktopSelectionPressed) document.documentElement.classList.remove('has-custom-selection');
  }

  function layoutSelectionOverlay() {
    if (!selectionOverlayActive) return;
    var sx = Math.round(window.scrollX || window.pageXOffset || 0);
    var sy = Math.round(window.scrollY || window.pageYOffset || 0);
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var minX = sx - 120;
    var maxX = sx + vw + 120;
    var minY = sy - 120;
    var maxY = sy + vh + 120;
    var nextPieces = new Map();
    var visCount = 0, visLeft = Infinity, visRight = -Infinity;
    for (var i = 0; i < selectionOverlayRects.length; i++) {
      var rect = selectionOverlayRects[i];
      if (rect.left > maxX || rect.left + rect.width < minX
          || rect.top > maxY || rect.top + rect.height < minY) continue;
      var rectRight = rect.left + rect.width;
      if (rect.left < visLeft) visLeft = rect.left;
      if (rectRight > visRight) visRight = rectRight;
      visCount++;
      var key = rect.left + ',' + rect.top + ',' + rect.width + ',' + rect.height;
      var piece = selectionOverlayPieces.get(key);
      if (!piece) {
        piece = document.createElement('div');
        piece.className = 'text-selection-highlight';
        piece.style.cssText = 'left:' + rect.left + 'px;top:' + rect.top + 'px;width:'
          + rect.width + 'px;height:' + rect.height + 'px';
      }
      if (piece.parentNode !== selectionOverlay) selectionOverlay.appendChild(piece);
      nextPieces.set(key, piece);
    }
    selectionOverlayPieces.forEach(function (piece, key) {
      if (nextPieces.has(key)) return;
      if (piece.parentNode === selectionOverlay) selectionOverlay.removeChild(piece);
    });
    selectionOverlayPieces = nextPieces;
    selectionVisibleBounds.count = visCount;
    selectionVisibleBounds.left = visCount ? visLeft : 0;
    selectionVisibleBounds.right = visCount ? visRight : 0;
  }

  function scheduleOverlayLayout() {
    if (!selectionOverlayActive || overlayFrame) return;
    overlayFrame = window.requestAnimationFrame(function () {
      overlayFrame = 0;
      layoutSelectionOverlay();
    });
  }

  var selectionBlockCache = null;
  var selectionBlockCacheRoot = null;
  var selectionBlockIndex = new Map();
  var readingSelectionBlocks = [];

  function buildSelectionBlockCache() {
    var main = document.querySelector('main.book') || document.body;
    var all = main.querySelectorAll('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    var list = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest('.toc,.book-downloads,.book-search,.page-scrollbar,[hidden],script,style')) continue;
      if (!el.textContent) continue;
      list.push(el);
    }
    selectionBlockCache = list;
    selectionBlockCacheRoot = main;
    selectionBlockIndex = new Map();
    for (var j = 0; j < list.length; j++) selectionBlockIndex.set(list[j], j);
  }

  function retainReadingSelectionBlocks(range) {
    for (var i = 0; i < readingSelectionBlocks.length; i++) {
      readingSelectionBlocks[i].classList.remove('is-reading-selection-block');
    }
    readingSelectionBlocks = [];
    if (!range || range.collapsed) return;
    var main = document.querySelector('main.book') || document.body;
    if (!selectionBlockCache || selectionBlockCacheRoot !== main) buildSelectionBlockCache();
    var startBlock = readingBlockFrom(selectionElement(range.startContainer));
    var endBlock = readingBlockFrom(selectionElement(range.endContainer));
    var lo = startBlock ? selectionBlockIndex.get(startBlock) : -1;
    var hi = endBlock ? selectionBlockIndex.get(endBlock) : -1;
    if (lo === undefined || hi === undefined || lo < 0 || hi < lo) return;
    // Only blocks that actually contain the selected wording need to stay
    // fully laid out. Other offscreen blocks keep content-visibility:auto and
    // their remembered sizes, so entering search does not force the whole book
    // through a long layout pass.
    for (var b = lo; b <= hi && b < selectionBlockCache.length; b++) {
      var block = selectionBlockCache[b];
      block.classList.add('is-reading-selection-block');
      readingSelectionBlocks.push(block);
    }
  }

  function selectionTextRects(range) {
    var main = document.querySelector('main.book') || document.body;
    if (!selectionBlockCache || selectionBlockCacheRoot !== main) buildSelectionBlockCache();
    var cache = selectionBlockCache;
    if (!cache.length) return [];
    var sx = Math.round(window.scrollX || window.pageXOffset || 0);
    var sy = Math.round(window.scrollY || window.pageYOffset || 0);
    var vv = window.visualViewport;
    var vy = vv ? Math.round(vv.offsetTop) : 0;
    var vh = vv ? Math.round(vv.height) : window.innerHeight;
    var viewTop = sy + vy - 160;
    var viewBottom = sy + vy + vh + 160;
    // The old implementation cached every block's document top at load time.
    // With content-visibility:auto and late font loading those tops become
    // stale as soon as a previously offscreen block is laid out.  Keep only
    // the stable element list and ask each participating block for its
    // current rectangle while painting the selection.
    var startBlock = readingBlockFrom(selectionElement(range.startContainer));
    var endBlock = readingBlockFrom(selectionElement(range.endContainer));
    var lo = startBlock ? selectionBlockIndex.get(startBlock) : 0;
    var hi = endBlock ? selectionBlockIndex.get(endBlock) : cache.length - 1;
    if (lo === undefined || hi === undefined || lo < 0 || hi < lo) {
      lo = 0;
      hi = cache.length - 1;
    }
    var seen = typeof Set === 'function' ? new Set() : null;
    var rects = [];
    for (var bi = lo; bi <= hi && bi < cache.length; bi++) {
      var el = cache[bi];
      var er = el.getBoundingClientRect();
      if (!er.width || !er.height) continue;
      var blockTop = er.top + sy;
      var blockBottom = er.bottom + sy;
      if (blockTop > viewBottom) break;
      if (blockBottom < viewTop) continue;
      if (!range.intersectsNode(el)) continue;
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var node;
      var lineBands = [];
      var selectedRuns = [];
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        if (seen) {
          if (seen.has(node)) continue;
          seen.add(node);
        }
        // A note reference has a smaller inline box than the prose around it.
        // Measure the whole node, selected or not, to learn the full band of
        // each visual line before fitting selected runs into that band.
        var whole = document.createRange();
        try {
          whole.selectNodeContents(node);
        } catch (e) { continue; }
        var wholePieces = whole.getClientRects();
        for (var wi = 0; wi < wholePieces.length; wi++) {
          var wp = wholePieces[wi];
          if (wp.width <= 0 || wp.height <= 0) continue;
          var wl = wp.left + sx, wr = wp.right + sx, wt = wp.top + sy, wb = wp.bottom + sy;
          var lineBand = null;
          for (var bl = 0; bl < lineBands.length; bl++) {
            var band = lineBands[bl];
            var bandOverlap = Math.min(band.bottom, wb) - Math.max(band.top, wt);
            var shorter = Math.min(band.bottom - band.top, wb - wt);
            if (bandOverlap > 0 && bandOverlap >= shorter * 0.5) { lineBand = band; break; }
          }
          if (lineBand) {
            lineBand.top = Math.min(lineBand.top, wt);
            lineBand.bottom = Math.max(lineBand.bottom, wb);
          } else {
            lineBands.push({top: wt, bottom: wb});
          }
        }
        try {
          if (!range.intersectsNode(node)) continue;
        } catch (e) { continue; }
        var start = node === range.startContainer ? range.startOffset : 0;
        var end = node === range.endContainer ? range.endOffset : node.nodeValue.length;
        if (start >= end) continue;
        var selected = node.nodeValue.slice(start, end);
        if (!selected.trim()) continue;
        start += selected.length - selected.trimStart().length;
        end -= selected.length - selected.trimEnd().length;
        if (start >= end) continue;
        var part = document.createRange();
        try {
          part.setStart(node, start);
          part.setEnd(node, end);
        } catch (e) { continue; }
        var pieces = part.getClientRects();
        for (var i = 0; i < pieces.length; i++) {
          var r = pieces[i];
          if (r.width <= 0 || r.height <= 0) continue;
          selectedRuns.push({left: r.left + sx, right: r.right + sx,
                             top: r.top + sy, bottom: r.bottom + sy});
        }
      }
      for (var si = 0; si < selectedRuns.length; si++) {
        var run = selectedRuns[si];
        var bestBand = null, bestOverlap = 0;
        for (var bj = 0; bj < lineBands.length; bj++) {
          var candidate = lineBands[bj];
          var overlap = Math.min(candidate.bottom, run.bottom) - Math.max(candidate.top, run.top);
          if (overlap > bestOverlap) { bestBand = candidate; bestOverlap = overlap; }
        }
        if (!bestBand) continue;
        var runLeft = Math.round(run.left), runTop = Math.round(bestBand.top);
        rects.push({left: runLeft, right: runLeft + Math.round(run.right - run.left),
                    top: runTop, bottom: runTop + Math.round(bestBand.bottom - bestBand.top),
                    block: bi});
      }
    }
    if (!rects.length) return [];
    rects.sort(function (a, b) { return a.top - b.top || a.left - b.left; });
    var merged = [];
    for (var j = 0; j < rects.length; j++) {
      var rect = rects[j];
      var prev = merged[merged.length - 1];
      // Runs of one block on one line share the same band. Bridge the small
      // gap left by a trimmed space at the boundary of an inline element.
      var gap = prev ? rect.left - (prev.left + prev.width) : 0;
      var bridge = prev ? Math.max(2, Math.round(prev.height * 0.5)) : 0;
      if (prev && prev.block === rect.block && Math.abs(prev.top - rect.top) <= 1
          && Math.abs(prev.top + prev.height - rect.bottom) <= 1 && gap <= bridge) {
        var right = Math.max(prev.left + prev.width, rect.right);
        prev.width = right - prev.left;
      } else {
        merged.push({left: rect.left, top: rect.top, width: rect.right - rect.left,
                     height: rect.bottom - rect.top, block: rect.block});
      }
    }
    return merged;
  }

  function updateSelectionOverlay(range) {
    var list = selectionTextRects(range);
    if (!list.length) {
      // The selection is outside the measured viewport window.  Keep the
      // selection layer active and suppress the native rectangle everywhere,
      // so scrolling back cannot flash the square native highlight before the
      // rounded overlay is rebuilt.
      selectionOverlayRects = [];
      selectionOverlayPieces = new Map();
      selectionOverlay.hidden = true;
      selectionOverlay.textContent = '';
      selectionOverlayActive = true;
      if (!customSelectionRange) document.documentElement.classList.add('has-custom-selection');
      try {
        var emptyRect = range.getBoundingClientRect();
        if (emptyRect && (emptyRect.width || emptyRect.height)) {
          var emptySy = window.scrollY || window.pageYOffset || 0;
          selectionDocBounds = {top: emptyRect.top + emptySy, bottom: emptyRect.bottom + emptySy};
        }
      } catch (e) {}
      updateSelectionMenuPin();
      return;
    }
    selectionOverlayRects = list;
    selectionOverlayActive = true;
    selectionOverlay.hidden = false;
    if (!customSelectionRange) document.documentElement.classList.add('has-custom-selection');
    layoutSelectionOverlay();
    try {
      var bounds = range.getBoundingClientRect();
      if (bounds && (bounds.width || bounds.height)) {
        var sy = window.scrollY || window.pageYOffset || 0;
        selectionDocBounds = {top: bounds.top + sy, bottom: bounds.bottom + sy};
      }
    } catch (e) {}
    updateSelectionMenuPin();
  }

  function clearCustomSelection(deferLayoutRelease) {
    if (selectionMenuHoldTimer) { clearTimeout(selectionMenuHoldTimer); selectionMenuHoldTimer = 0; }
    selectionMenuHoldRange = null;
    selectionMenuHoldText = '';
    customSelectionRange = null;
    lastSelectedText = '';
    if (deferLayoutRelease) {
      // Keep the measured block heights for the whole search-input session.
      // Releasing every forced-visible block here would force a full-book
      // layout between tapping the action and focusing or typing in the field.
      readingLayoutReleasePending = true;
    } else {
      readingLayoutReleasePending = false;
      document.documentElement.classList.remove('has-reading-selection');
    }
    clearSelectionOverlay();
    hideSelectionMenu();
    retainReadingSelectionBlocks(null);
  }

  function stabilizeReadingSelectionLayout() {
    if (!COARSE || !COARSE.matches) return;
    var html = document.documentElement;
    var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
    var alreadyActive = html.classList.contains('has-reading-selection');
    var anchor = range ? readingBlockFrom(selectionElement(range.startContainer)) : null;
    var before = anchor ? anchor.getBoundingClientRect().top : null;
    if (!alreadyActive) html.classList.add('has-reading-selection');
    retainReadingSelectionBlocks(range);
    if (alreadyActive) return;
    if (anchor && before !== null) {
      var after = anchor.getBoundingClientRect().top;
      if (Math.abs(after - before) >= 0.5) {
        window.scrollBy({top: after - before, left: 0, behavior: 'instant'});
      }
    }
  }

  function applyCustomSelection(range) {
    if (!range || range.collapsed) return;
    readingLayoutReleasePending = false;
    customSelectionRange = range;
    if (!readingGestureActive) stabilizeReadingSelectionLayout();
    updateSelectionOverlay(range);
    if (COARSE && COARSE.matches) {
      var menuText = menuOpen(selectionMenu) ? lastSelectedText : '';
      if (!menuText || !menuText.trim()) menuText = range.toString();
      lastSelectedText = menuText;
      showSelectionMenu(range, menuText);
    }
  }

  function caretRangeAtPoint(x, y) {
    if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
    if (document.caretPositionFromPoint) {
      var pos = document.caretPositionFromPoint(x, y);
      if (!pos) return null;
      var range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
      return range;
    }
    return null;
  }

  function readingBlockFrom(target) {
    if (!target || !target.closest) return null;
    if (target.closest('a,button,input,textarea,select,label,summary,.toc,.book-downloads,.book-search,.page-scrollbar,.reading-settings,.toolbar-options,#theme-toggle,#back-link,.text-select-menu')) return null;
    var block = target.closest('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    if (!block || block.closest('.toc,.book-downloads,.book-search,.page-scrollbar')) return null;
    return block;
  }

  function textGraphemeBounds(text, index) {
    if (!text || !text.length) return null;
    index = Math.max(0, Math.min(text.length - 1, index));
    if (window.Intl && Intl.Segmenter) {
      try {
        if (!graphemeSegmenter) graphemeSegmenter = new Intl.Segmenter(LANG || 'zh', {granularity: 'grapheme'});
        var it = graphemeSegmenter.segment(text)[Symbol.iterator](), item;
        while (!(item = it.next()).done) {
          var part = item.value;
          if (index >= part.index && index < part.index + part.segment.length) {
            return [part.index, part.index + part.segment.length];
          }
        }
      } catch (e) {}
    }
    var start = index;
    if (/[\uDC00-\uDFFF]/.test(text.charAt(start)) && start > 0 && /[\uD800-\uDBFF]/.test(text.charAt(start - 1))) start--;
    var cp = text.codePointAt(start);
    var end = Math.min(text.length, start + (cp > 0xFFFF ? 2 : 1));
    while (end < text.length) {
      var next = text.codePointAt(end);
      if (!/^\p{M}$/u.test(String.fromCodePoint(next))) break;
      end += next > 0xFFFF ? 2 : 1;
    }
    return [start, end];
  }
  function selectableGraphemeBounds(text, index) {
    var bounds = textGraphemeBounds(text, index);
    if (!bounds) return null;
    if (text.slice(bounds[0], bounds[1]).trim()) return bounds;
    var back = bounds[0];
    while (back > 0) {
      var prev = textGraphemeBounds(text, back - 1);
      if (!prev) break;
      if (text.slice(prev[0], prev[1]).trim()) return prev;
      back = prev[0];
    }
    var forward = bounds[1];
    while (forward < text.length) {
      var next = textGraphemeBounds(text, forward);
      if (!next) break;
      if (text.slice(next[0], next[1]).trim()) return next;
      forward = next[1];
    }
    return bounds;
  }
  function characterRangeAtPoint(x, y) {
    var caret = caretRangeAtPoint(x, y);
    if (!caret) return null;
    var node = caret.startContainer;
    var offset = caret.startOffset;
    if (node.nodeType !== 3) {
      var child = node.childNodes[Math.min(offset, node.childNodes.length - 1)];
      if (!child || child.nodeType !== 3) return null;
      node = child;
      offset = 0;
    }
    var text = node.textContent || '';
    if (!text.length) return null;
    var first = textGraphemeBounds(text, Math.min(text.length - 1, offset));
    if (!first) return null;
    var candidates = [first];
    if (first[0] > 0) candidates.push(textGraphemeBounds(text, first[0] - 1));
    if (first[1] < text.length) candidates.push(textGraphemeBounds(text, first[1]));
    var chosen = first, best = Infinity;
    for (var ci = 0; ci < candidates.length; ci++) {
      var cb = candidates[ci];
      if (!cb) continue;
      var cr = document.createRange();
      cr.setStart(node, cb[0]);
      cr.setEnd(node, cb[1]);
      var rect = cr.getBoundingClientRect();
      var dx = x < rect.left ? rect.left - x : (x > rect.right ? x - rect.right : 0);
      var dy = y < rect.top ? rect.top - y : (y > rect.bottom ? y - rect.bottom : 0);
      var dist = dx + dy;
      if (dist < best) { best = dist; chosen = cb; }
    }
    var bounds = selectableGraphemeBounds(text, chosen[0]);
    if (!bounds || bounds[0] === bounds[1]) return null;
    var range = document.createRange();
    range.setStart(node, bounds[0]);
    range.setEnd(node, bounds[1]);
    return range;
  }

  var TEXT_INPUT_TYPES = /^(text|search|email|url|tel|password|number)$/i;

  function textInputFrom(target) {
    if (!target || !target.closest) return null;
    var el = target.closest('input,textarea');
    if (!el) return null;
    if (el.tagName === 'INPUT' && !TEXT_INPUT_TYPES.test(el.type || 'text')) return null;
    return el;
  }

  function activeTextInput() {
    var el = document.activeElement;
    if (!el) return null;
    if (el.tagName === 'TEXTAREA') return el;
    if (el.tagName === 'INPUT' && TEXT_INPUT_TYPES.test(el.type || 'text')) return el;
    return null;
  }

  var inputVirtualTarget = null;
  var inputVirtualStart = 0;
  var inputVirtualEnd = 0;

  function inputContentRange(target) {
    if (!target) return {start: 0, end: 0, virtual: false};
    if (inputVirtualTarget === target && inputVirtualEnd > inputVirtualStart) {
      return {start: inputVirtualStart, end: inputVirtualEnd, virtual: true};
    }
    var s = typeof target.selectionStart === 'number' ? target.selectionStart : 0;
    var e = typeof target.selectionEnd === 'number' ? target.selectionEnd : s;
    return {start: s, end: e, virtual: false};
  }

  function clearInputVirtualSelection() {
    inputVirtualTarget = null;
    inputVirtualStart = 0;
    inputVirtualEnd = 0;
  }

  function setInputVirtualSelection(target, start, end) {
    inputVirtualTarget = target;
    inputVirtualStart = start;
    inputVirtualEnd = end;
  }

  function inputHasSelection(target) {
    var range = inputContentRange(target);
    return range.end > range.start;
  }

  function updateInputMenuButtons() {
    var target = inputMenuTarget;
    if (!target) return;
    var hasText = !!(target.value && target.value.length);
    var hasSelection = inputHasSelection(target);
    var changed = false;
    var collapsed = [
      [inputMenuButtons.cut, !hasSelection],
      [inputMenuButtons.copy, !hasSelection],
      [inputMenuButtons.paste, false],
      [inputMenuButtons.all, !hasText]
    ];
    for (var i = 0; i < collapsed.length; i++) {
      var button = collapsed[i][0];
      var hide = collapsed[i][1];
      if (button.classList.contains('is-collapsed') !== hide) changed = true;
      button.classList.toggle('is-collapsed', hide);
    }
    inputMenuButtons.cut.setAttribute('aria-hidden', hasSelection ? 'false' : 'true');
    inputMenuButtons.copy.setAttribute('aria-hidden', hasSelection ? 'false' : 'true');
    inputMenuButtons.paste.setAttribute('aria-hidden', 'false');
    inputMenuButtons.all.setAttribute('aria-hidden', hasText ? 'false' : 'true');
    inputMenu._w = 0;
    inputMenu._h = 0;
    if (menuOpen(inputMenu)) {
      if (changed) {
        inputMenu.classList.add('is-resizing');
        if (inputMenu._resizeTimer) clearTimeout(inputMenu._resizeTimer);
        inputMenu._resizeTimer = window.setTimeout(function () {
          inputMenu._resizeTimer = 0;
          inputMenu.classList.remove('is-resizing');
        }, 300);
      }
      positionTextMenu(inputMenu, inputMenuAnchorRect(target));
    }
  }

  function showInputMenu(target) {
    if (!COARSE || !COARSE.matches) return;
    var wasOpen = menuOpen(inputMenu);
    inputMenuTarget = target;
    inputMenu._w = 0;
    inputMenu._h = 0;
    if (document.activeElement !== target) {
      try { target.focus({preventScroll: true}); } catch (e) { target.focus(); }
    }
    inputMenuCaretStart = typeof target.selectionStart === 'number' ? target.selectionStart : 0;
    inputMenuCaretEnd = typeof target.selectionEnd === 'number' ? target.selectionEnd : inputMenuCaretStart;
    updateInputMenuButtons();
    positionTextMenu(inputMenu, inputMenuAnchorRect(target), !wasOpen);
  }

  function refreshInputMenuPosition() {
    if (inputMenuTarget && menuOpen(inputMenu)) {
      positionTextMenu(inputMenu, inputMenuAnchorRect(inputMenuTarget));
    }
  }

  function getInputMeasureMirror() {
    if (inputMeasureMirror && inputMeasureMirror.isConnected) return inputMeasureMirror;
    inputMeasureMirror = document.createElement('span');
    inputMeasureMirror.setAttribute('aria-hidden', 'true');
    inputMeasureMirror.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;pointer-events:none;white-space:pre;';
    document.body.appendChild(inputMeasureMirror);
    return inputMeasureMirror;
  }

  // Multiline note inputs (desktop composer and the touch editor) need the
  // same rounded selection highlight as the single-line search field. Lay
  // the value out in a hidden block with the textarea's exact metrics and use
  // a DOM Range to obtain one client rect per wrapped line.
  var textareaMeasureMirror = null;
  function textMeasureLayout(input) {
    if (!textareaMeasureMirror) {
      textareaMeasureMirror = document.createElement('div');
      textareaMeasureMirror.className = 'textarea-measure-mirror';
      textareaMeasureMirror.setAttribute('aria-hidden', 'true');
      document.body.appendChild(textareaMeasureMirror);
    }
    var m = textareaMeasureMirror, cs = getComputedStyle(input), s = m.style;
    s.position = 'absolute'; s.left = '-99999px'; s.top = '0'; s.visibility = 'hidden'; s.pointerEvents = 'none'; s.zIndex = '0';
    s.color = 'transparent'; s.background = 'transparent'; s.boxSizing = 'border-box'; s.margin = '0'; s.border = '0'; s.overflow = 'visible'; s.resize = 'none';
    var props = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'lineHeight', 'whiteSpace', 'overflowWrap', 'wordBreak', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
    for (var i = 0; i < props.length; i++) s[props[i]] = cs[props[i]];
    s.width = (input.clientWidth || input.offsetWidth) + 'px';
    s.height = 'auto';
    m.textContent = input.value || '';
    return {mirror: m, cs: cs, rect: m.getBoundingClientRect()};
  }
  function textareaRangeClientRects(input, start, end) {
    var value = input.value || '';
    start = Math.max(0, Math.min(value.length, start));
    end = Math.max(0, Math.min(value.length, end));
    var layout = textMeasureLayout(input);
    var m = layout.mirror, cs = layout.cs;
    if (!m.firstChild || end <= start) return [];
    var range = document.createRange();
    range.setStart(m.firstChild, start);
    range.setEnd(m.firstChild, end);
    var list = range.getClientRects(), out = [];
    var padL = parseFloat(cs.paddingLeft) || 0, padT = parseFloat(cs.paddingTop) || 0;
    var mr = layout.rect;
    var ir = input.getBoundingClientRect();
    var bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
    var textLeft = ir.left + bl + padL - (input.scrollLeft || 0);
    var textTop = ir.top + bt + padT - (input.scrollTop || 0);
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.width <= 0 && r.height <= 0) continue;
      out.push({
        left: textLeft + (r.left - mr.left - padL), top: textTop + (r.top - mr.top - padT),
        right: textLeft + (r.right - mr.left - padL), bottom: textTop + (r.bottom - mr.top - padT),
        width: r.width, height: r.height
      });
    }
    return out;
  }
  function textareaCaretClientRect(input, index) {
    var value = input.value || '';
    if (!value.length) {
      var ir = input.getBoundingClientRect(), cs = getComputedStyle(input);
      var padL = parseFloat(cs.paddingLeft) || 0, padT = parseFloat(cs.paddingTop) || 0;
      var lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14.76) * 1.75;
      var x = ir.left + (parseFloat(cs.borderLeftWidth) || 0) + padL;
      var y = ir.top + (parseFloat(cs.borderTopWidth) || 0) + padT;
      return {left: x, right: x, top: y, bottom: y + lh, width: 0, height: lh};
    }
    index = Math.max(0, Math.min(value.length, index));
    if (index >= value.length) {
      var last = textareaRangeClientRects(input, value.length - 1, value.length);
      if (last.length) {
        var lr = last[last.length - 1];
        return {left: lr.right, right: lr.right, top: lr.top, bottom: lr.bottom, width: 0, height: lr.height};
      }
      return null;
    }
    var rects = textareaRangeClientRects(input, index, index + 1);
    if (!rects.length) return null;
    var r = rects[0];
    return {left: r.left, right: r.left, top: r.top, bottom: r.bottom, width: 0, height: r.height};
  }
  function textareaPointToIndex(input, clientX, clientY) {
    var value = input.value || '';
    if (!value) return 0;
    var layout = textMeasureLayout(input), m = layout.mirror, cs = layout.cs;
    var ir = input.getBoundingClientRect();
    m.style.position = 'fixed';
    m.style.left = (ir.left + (parseFloat(cs.borderLeftWidth) || 0)) + 'px';
    m.style.top = (ir.top + (parseFloat(cs.borderTopWidth) || 0) - (input.scrollTop || 0)) + 'px';
    m.style.visibility = 'visible'; m.style.pointerEvents = 'auto'; m.style.zIndex = '2147483646';
    var range = null;
    try {
      if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(clientX, clientY);
      else if (document.caretPositionFromPoint) {
        var pos = document.caretPositionFromPoint(clientX, clientY);
        if (pos) { range = document.createRange(); range.setStart(pos.offsetNode, pos.offset); range.collapse(true); }
      }
    } catch (e) {}
    var idx = 0;
    if (range && (range.startContainer === m || m.contains(range.startContainer))) {
      if (range.startContainer.nodeType === 3) idx = range.startOffset;
      else {
        var off = range.startOffset;
        for (var i = 0; i < off && i < m.childNodes.length; i++) idx += (m.childNodes[i].textContent || '').length;
      }
    }
    m.style.position = 'absolute'; m.style.left = '-99999px'; m.style.top = '0';
    m.style.visibility = 'hidden'; m.style.pointerEvents = 'none'; m.style.zIndex = '0';
    m.textContent = '';
    return Math.max(0, Math.min(value.length, idx));
  }
  function inputMenuAnchorRect(target) {
    if (!target || target.tagName === 'INPUT') return target ? target.getBoundingClientRect() : null;
    var range = inputContentRange(target);
    var rects;
    if (range.end > range.start) rects = textareaRangeClientRects(target, range.start, range.end);
    else {
      var caret = textareaCaretClientRect(target, range.start);
      rects = caret ? [caret] : [];
    }
    if (!rects.length) return target.getBoundingClientRect();
    // Use the same anchoring idea as the reading menu: centre horizontally
    // over the whole selected span, put the toolbar 10px below the last
    // selected line when it fits, otherwise 10px above the first line, and
    // fall back to the middle of the safe viewport when neither side fits.
    var ir = target.getBoundingClientRect();
    var visible = [];
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (r.bottom <= ir.top + 1 || r.top >= ir.bottom - 1) continue;
      visible.push(r);
    }
    if (!visible.length) return ir;
    var first = visible[0], last = visible[visible.length - 1];
    var vv = window.visualViewport;
    var vy = vv ? vv.offsetTop : 0;
    var vh = vv ? vv.height : window.innerHeight;
    var mh = inputMenu._h || inputMenu.offsetHeight || 32.5;
    var safeTop = selectionMenuSafeTop();
    var safeBottom = vy + vh - 8;
    var below = last.bottom + 10;
    var above = first.top - mh - 10;
    var top;
    if (below + mh <= safeBottom) top = below;
    else if (above >= safeTop) top = above;
    else top = Math.max(safeTop, safeTop + ((safeBottom - safeTop) - mh) / 2);
    return {left: (first.left + last.right) / 2, width: 0, forceTop: top, minTop: safeTop};
  }
  function drawTextareaSelectionOverlay(input, start, end) {
    var host = input.closest ? input.closest('.note-composer, .note-editor') : null;
    if (!host) { clearInputSelectionOverlay(); return; }
    if (inputSelectionOverlay.parentNode !== host) host.appendChild(inputSelectionOverlay);
    var rects = textareaRangeClientRects(input, start, end);
    if (!rects.length) { clearInputSelectionOverlay(); return; }
    var hostRect = host.getBoundingClientRect();
    var sx = host.offsetWidth ? hostRect.width / host.offsetWidth : 1;
    var sy = host.offsetHeight ? hostRect.height / host.offsetHeight : 1;
    if (!isFinite(sx) || sx <= 0) sx = 1;
    if (!isFinite(sy) || sy <= 0) sy = 1;
    var ir = input.getBoundingClientRect();
    var inputLeft = (ir.left - hostRect.left) / sx - host.clientLeft;
    var inputTop = (ir.top - hostRect.top) / sy - host.clientTop;
    var inputWidth = input.offsetWidth, inputHeight = input.offsetHeight;
    inputSelectionOverlay.textContent = '';
    inputSelectionOverlay.style.left = '0px';
    inputSelectionOverlay.style.top = '0px';
    inputSelectionOverlay.style.width = host.clientWidth + 'px';
    inputSelectionOverlay.style.height = host.clientHeight + 'px';
    inputSelectionOverlay.style.borderRadius = '0px';
    var any = false;
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      var left = Math.max(inputLeft, (r.left - hostRect.left) / sx - host.clientLeft);
      var right = Math.min(inputLeft + inputWidth, (r.right - hostRect.left) / sx - host.clientLeft);
      var top = Math.max(inputTop, (r.top - hostRect.top) / sy - host.clientTop);
      var bottom = Math.min(inputTop + inputHeight, (r.bottom - hostRect.top) / sy - host.clientTop);
      if (right <= left || bottom <= top) continue;
      var piece = document.createElement('div');
      piece.className = 'text-selection-highlight';
      piece.style.left = left.toFixed(2) + 'px';
      piece.style.top = top.toFixed(2) + 'px';
      piece.style.width = (right - left).toFixed(2) + 'px';
      piece.style.height = (bottom - top).toFixed(2) + 'px';
      inputSelectionOverlay.appendChild(piece);
      any = true;
    }
    if (!any) { clearInputSelectionOverlay(); return; }
    inputSelectionOverlay.hidden = false;
    document.documentElement.classList.add('has-input-selection');
  }
  function clearInputSelectionOverlay() {
    inputSelectionOverlay.hidden = true;
    inputSelectionOverlay.textContent = '';
    if (!desktopSelectionPressed) document.documentElement.classList.remove('has-input-selection');
  }

  function updateInputSelectionOverlay(input) {
    var keepVirtual = !!(input && inputVirtualTarget === input && inputMenu.contains(document.activeElement));
    var noteTextarea = !!(input && input.tagName === 'TEXTAREA'
      && (input.classList.contains('note-composer-input') || input.classList.contains('note-editor-input')));
    if (!input || (input.tagName !== 'INPUT' && !noteTextarea) || (document.activeElement !== input && !keepVirtual)) {
      clearInputSelectionOverlay();
      return;
    }
    var inputRange = inputContentRange(input);
    var start = inputRange.start;
    var end = inputRange.end;
    if (end <= start) {
      clearInputSelectionOverlay();
      return;
    }
    if (noteTextarea) {
      drawTextareaSelectionOverlay(input, start, end);
      return;
    }
    var cs = getComputedStyle(input);
    // Inside the search form the overlay is a child of the form itself.  Its
    // layout coordinates stay fixed while the form scales, drags, rebounds or
    // follows the visual viewport, so the highlight travels with the text.
    var form = input.closest ? input.closest('.book-search-form') : null;
    if (form && inputSelectionOverlay.parentNode !== form) form.appendChild(inputSelectionOverlay);
    var inForm = !!(form && inputSelectionOverlay.parentNode === form);
    var originLeft, originTop, boxWidth, boxHeight;
    if (inForm) {
      originLeft = input.offsetLeft;
      originTop = input.offsetTop;
      boxWidth = input.offsetWidth;
      boxHeight = input.offsetHeight;
    } else {
      var rect = input.getBoundingClientRect();
      originLeft = rect.left;
      originTop = rect.top;
      boxWidth = rect.width;
      boxHeight = rect.height;
    }
    if (boxWidth <= 0 || boxHeight <= 0 || cs.visibility === 'hidden') {
      clearInputSelectionOverlay();
      return;
    }
    var mirror = getInputMeasureMirror();
    var fontProps = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'textTransform', 'fontKerning'];
    for (var i = 0; i < fontProps.length; i++) mirror.style[fontProps[i]] = cs[fontProps[i]];
    var value = input.value || '';
    mirror.textContent = value.substring(0, end);
    var endWidth = mirror.getBoundingClientRect().width;
    mirror.textContent = value.substring(0, start);
    var startWidth = mirror.getBoundingClientRect().width;
    var borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    var borderRight = parseFloat(cs.borderRightWidth) || 0;
    var padLeft = parseFloat(cs.paddingLeft) || 0;
    var contentLeft = originLeft + borderLeft + padLeft - input.scrollLeft;
    var clipLeft = originLeft + borderLeft;
    var clipRight = originLeft + boxWidth - borderRight;
    var left = Math.max(clipLeft, contentLeft + startWidth);
    var right = Math.min(clipRight, contentLeft + endWidth);
    if (right <= left) {
      clearInputSelectionOverlay();
      return;
    }
    var fontSize = parseFloat(cs.fontSize) || 16;
    var lineHeight = parseFloat(cs.lineHeight);
    if (!lineHeight || isNaN(lineHeight)) lineHeight = fontSize * 1.2;
    var highlightTop = Math.max(0, (boxHeight - lineHeight) / 2);
    inputSelectionOverlay.style.left = originLeft + 'px';
    inputSelectionOverlay.style.top = originTop + 'px';
    inputSelectionOverlay.style.width = boxWidth + 'px';
    inputSelectionOverlay.style.height = boxHeight + 'px';
    inputSelectionOverlay.style.borderRadius = cs.borderRadius;
    var piece = document.createElement('div');
    piece.className = 'text-selection-highlight';
    piece.style.left = (left - originLeft) + 'px';
    piece.style.top = highlightTop + 'px';
    piece.style.width = (right - left) + 'px';
    piece.style.height = lineHeight + 'px';
    inputSelectionOverlay.textContent = '';
    inputSelectionOverlay.appendChild(piece);
    inputSelectionOverlay.hidden = false;
    document.documentElement.classList.add('has-input-selection');
  }

  function scheduleSelectionMenu() {
    if (selectionFrame) return;
    selectionFrame = window.requestAnimationFrame(function () {
      selectionFrame = 0;
      if (menuPressActive) return;
      // A press inside the currently selected highlight keeps the selection
      // toolbar alive until the click can hand it over to the highlight menu.
      if (selectionMenuTapPending) return;
      var activeInputNow = activeTextInput();
      updateInputSelectionOverlay(activeInputNow);
      if (COARSE && COARSE.matches) {
        if (inputMenuTarget && menuOpen(inputMenu)) {
          updateInputMenuButtons();
          clearSelectionOverlay();
          hideSelectionMenu();
          return;
        }
        if (activeInputNow && inputHasSelection(activeInputNow)) {
          clearSelectionOverlay();
          hideSelectionMenu();
          showInputMenu(activeInputNow);
          return;
        }
      }
      var sel = window.getSelection();
      if (!selectionIsReading(sel)) {
        if (COARSE && COARSE.matches && customSelectionRange && !customSelectionRange.collapsed) {
          hideInputMenu();
          return;
        }
        clearSelectionOverlay();
        hideSelectionMenu();
        hideInputMenu();
        return;
      }
      var range = sel.getRangeAt(0);
      updateSelectionOverlay(range);
      var coarse = !!(COARSE && COARSE.matches);
      // Desktop uses the native selection while dragging, then shows the
      // same reading toolbar when the mouse is released.  Keyboard selection
      // (Shift+arrows) has no pointer press and updates it immediately.
      if (!coarse && desktopSelectionPressed) { hideSelectionMenu(); return; }
      hideInputMenu();
      lastSelectedText = sel.toString();
      if (!(keepSelectionMenuPosition && !coarse) && (!menuOpen(selectionMenu) || !coarse)) {
        showSelectionMenu(range, lastSelectedText);
      }
    });
  }

  function copySelectedText(text) {
    lastCopiedText = text;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
      return;
    }
    legacyCopy(text);
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(area);
  }

  function readingBlocks() {
    var main = document.querySelector('main.book') || document.body;
    var blocks = Array.prototype.slice.call(
      main.querySelectorAll('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt')
    ).filter(function (el) {
      if (el.closest('.toc,.book-downloads,.book-search,.page-scrollbar,[hidden],script,style,.text-select-menu,.note-composer,.note-editor-layer,.note-confirm-layer,.note-preview')) return false;
      if (!el.getClientRects().length) return false;
      return !!(el.textContent && el.textContent.trim());
    });
    var boundaries = main.querySelectorAll('.toc,.book-downloads');
    var lastBoundary = boundaries[boundaries.length - 1];
    if (lastBoundary) {
      var after = blocks.filter(function (el) {
        return !!(lastBoundary.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      if (after.length) blocks = after;
    }
    return blocks;
  }

  function selectAllReading() {
    var blocks = readingBlocks();
    if (!blocks.length) return;
    var first = blocks[0];
    var last = blocks[blocks.length - 1];
    var range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, last.childNodes.length);
    if (COARSE && COARSE.matches) {
      applyCustomSelection(range);
      scheduleSelectionMenu();
      return;
    }
    var sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
    scheduleSelectionMenu();
  }

  function selectCurrentBlock() {
    var range = null;
    if (COARSE && COARSE.matches && customSelectionRange && !customSelectionRange.collapsed) {
      range = customSelectionRange;
    } else {
      var sel = window.getSelection();
      if (sel && sel.rangeCount) range = sel.getRangeAt(0);
    }
    if (!range) return;
    var startEl = selectionElement(range.startContainer);
    if (!startEl) return;
    var block = startEl.closest('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    if (!block || block.closest('.toc,.book-downloads,.book-search,.page-scrollbar,.reading-settings,.toolbar-options,#theme-toggle,#back-link')) return;
    var blockRange = document.createRange();
    blockRange.selectNodeContents(block);
    if (COARSE && COARSE.matches) {
      applyCustomSelection(blockRange);
      return;
    }
    var sel2 = window.getSelection();
    if (!sel2) return;
    sel2.removeAllRanges();
    sel2.addRange(blockRange);
    scheduleSelectionMenu();
  }

  // Persistent reading highlights are stored as block-relative text offsets.
  // They are painted as rounded inline <mark> wrappers so each highlight has
  // the same 2px corners as selection and search highlights; the DOM is rebuilt
  // from offsets after toggles or search-marker changes.
  var readingHighlightBlocksCache = null;
  var readingHighlightBlocksRoot = null;
  var readingHighlightBlocksIndex = null;
  function readingHighlightBlockList() {
    var main = document.querySelector('main.book') || document.body;
    if (!main) return [];
    if (readingHighlightBlocksCache && readingHighlightBlocksRoot === main
        && (!readingHighlightBlocksCache.length || readingHighlightBlocksCache[0].isConnected)) {
      return readingHighlightBlocksCache;
    }
    var candidates = main.querySelectorAll('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
    var blocks = [];
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.closest('.toc,.book-downloads,.book-search,.page-scrollbar,[hidden],script,style,.text-select-menu,.text-selection-overlay,.input-selection-overlay,.note-composer,.note-editor-layer,.note-confirm-layer,.note-preview')) continue;
      if (el.querySelector('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt')) continue;
      if (!el.textContent) continue;
      blocks.push(el);
    }
    readingHighlightBlocksCache = blocks;
    readingHighlightBlocksRoot = main;
    readingHighlightBlocksIndex = new Map();
    for (var bi = 0; bi < blocks.length; bi++) readingHighlightBlocksIndex.set(blocks[bi], bi);
    return blocks;
  }

  function readingHighlightPoint(block, offset) {
    var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    var remaining = offset;
    var node;
    var last = null;
    while ((node = walker.nextNode())) {
      var len = node.nodeValue ? node.nodeValue.length : 0;
      // Splitting a text node at 0 leaves an empty text node at the start of
      // the highlight. A restored selection must anchor in real text there;
      // otherwise its rect falls back to the whole paragraph and the reading
      // toolbar is pushed far below the selected line.
      if (!len) continue;
      last = node;
      if (remaining <= len) return {node: node, offset: remaining};
      remaining -= len;
    }
    if (last) return {node: last, offset: last.nodeValue ? last.nodeValue.length : 0};
    return {node: block, offset: block.childNodes.length};
  }

  function readingHighlightRange(block, start, end) {
    var a = readingHighlightPoint(block, start);
    var b = readingHighlightPoint(block, end);
    var range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return range;
  }

  // The start of a selection must sit inside a real character. At a boundary
  // between two split text nodes, using the end of the left node makes
  // selectionStartRect() fall back to the paragraph box and throws the text
  // toolbar to the paragraph's bottom edge. Prefer the first non-empty node
  // that still has a character at or after this offset.
  function readingHighlightStartPoint(block, offset) {
    var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    var remaining = offset;
    var node;
    var last = null;
    while ((node = walker.nextNode())) {
      var len = node.nodeValue ? node.nodeValue.length : 0;
      if (!len) continue;
      last = node;
      if (remaining < len) return {node: node, offset: remaining};
      remaining -= len;
    }
    if (last) return {node: last, offset: last.nodeValue.length};
    return {node: block, offset: block.childNodes.length};
  }

  function newHighlightId() {
    var id;
    noteIdSeq++;
    do {
      id = 'h' + Date.now().toString(36) + noteIdSeq.toString(36) + Math.random().toString(36).slice(2, 6);
    } while (readingNotes[id] || readingHighlights.some(function (item) { return item.hid === id; }));
    return id;
  }

  function hasReadingNote(hid) {
    return !!(hid && readingNotes[hid] && readingNotes[hid].trim());
  }

  function pruneReadingNotes(list) {
    var alive = Object.create(null);
    for (var i = 0; i < list.length; i++) alive[list[i].hid] = true;
    Object.keys(readingNotes).forEach(function (hid) {
      if (!alive[hid]) delete readingNotes[hid];
    });
  }

  // A logical highlight can span several blocks: its entries share one hid and
  // one note. Adjacent highlights that both carry different notes stay
  // separate so neither note is lost; an actual overlap joins the two notes.
  function mergeReadingHighlights(list) {
    var sorted = [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!raw || !(raw.end > raw.start)) continue;
      sorted.push({
        block: raw.block, start: raw.start, end: raw.end,
        hid: (typeof raw.hid === 'string' && raw.hid) ? raw.hid : newHighlightId()
      });
    }
    sorted.sort(function (a, b) { return a.block - b.block || a.start - b.start || a.end - b.end; });
    var merged = [];
    for (var j = 0; j < sorted.length; j++) {
      var item = sorted[j];
      var prev = merged[merged.length - 1];
      // Touching ranges stay separate unless they belong to the same logical
      // highlight. Only an actual overlap of two different ids can still be
      // reconciled here (for data saved before this distinction existed).
      if (!(prev && prev.block === item.block && item.start <= prev.end)) {
        merged.push(item);
        continue;
      }
      if (prev.hid === item.hid) {
        if (item.end > prev.end) prev.end = item.end;
        continue;
      }
      if (item.start >= prev.end) {
        merged.push(item);
        continue;
      }
      var prevText = hasReadingNote(prev.hid) ? readingNotes[prev.hid].trim() : '';
      var itemText = hasReadingNote(item.hid) ? readingNotes[item.hid].trim() : '';
      if (prevText && itemText && prevText !== itemText && item.start >= prev.end) {
        merged.push(item);
        continue;
      }
      if (!prevText && itemText) {
        prev.hid = item.hid;
      } else if (prevText && itemText && prevText !== itemText) {
        readingNotes[prev.hid] = prevText + '\n\n' + itemText;
        delete readingNotes[item.hid];
      } else if (prevText && itemText) {
        delete readingNotes[item.hid];
      }
      if (item.start < prev.start) prev.start = item.start;
      if (item.end > prev.end) prev.end = item.end;
    }
    pruneReadingNotes(merged);
    return merged;
  }

  function selectionReadingHighlightSegments(range) {
    var blocks = readingHighlightBlockList();
    var segments = [];
    var lo = 0, hi = blocks.length - 1;
    if (readingHighlightBlocksIndex) {
      var startIndex = readingHighlightBlocksIndex.get(readingBlockFrom(selectionElement(range.startContainer)));
      var endIndex = readingHighlightBlocksIndex.get(readingBlockFrom(selectionElement(range.endContainer)));
      if (startIndex !== undefined) lo = startIndex;
      if (endIndex !== undefined) hi = endIndex;
      if (lo > hi) { lo = 0; hi = blocks.length - 1; }
    }
    for (var i = lo; i <= hi && i < blocks.length; i++) {
      var block = blocks[i];
      var intersects = false;
      try { intersects = range.intersectsNode(block); } catch (e) {}
      if (!intersects) continue;
      var blockRange = document.createRange();
      blockRange.selectNodeContents(block);
      var inter = document.createRange();
      if (range.compareBoundaryPoints(Range.START_TO_START, blockRange) > 0) {
        inter.setStart(range.startContainer, range.startOffset);
      } else {
        inter.setStart(blockRange.startContainer, blockRange.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, blockRange) < 0) {
        inter.setEnd(range.endContainer, range.endOffset);
      } else {
        inter.setEnd(blockRange.endContainer, blockRange.endOffset);
      }
      if (inter.collapsed) continue;
      var text = inter.toString();
      if (!text.trim()) continue;
      var leading = text.length - text.trimStart().length;
      var trailing = text.length - text.trimEnd().length;
      var before = document.createRange();
      before.selectNodeContents(block);
      try { before.setEnd(inter.startContainer, inter.startOffset); } catch (e) { continue; }
      var start = before.toString().length + leading;
      var end = start + text.length - leading - trailing;
      if (end > start) segments.push({block: i, start: start, end: end});
    }
    return segments;
  }

  function selectionIsHighlighted(segments) {
    if (!segments.length) return false;
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      var cursor = seg.start;
      for (var j = 0; j < readingHighlights.length; j++) {
        var item = readingHighlights[j];
        if (item.block !== seg.block || item.end <= cursor) continue;
        if (item.start > cursor) break;
        if (item.end > cursor) cursor = item.end;
        if (cursor >= seg.end) break;
      }
      if (cursor < seg.end) return false;
    }
    return true;
  }

  function restoreReadingHighlightSelection(segments) {
    if (!segments.length) return;
    var blocks = readingHighlightBlockList();
    var first = segments[0];
    var last = segments[segments.length - 1];
    var startBlock = blocks[first.block];
    var endBlock = blocks[last.block];
    if (!startBlock || !endBlock) return;
    var startPoint = readingHighlightStartPoint(startBlock, first.start);
    var endPoint = readingHighlightPoint(endBlock, last.end);
    var range = document.createRange();
    try {
      range.setStart(startPoint.node, startPoint.offset);
      range.setEnd(endPoint.node, endPoint.offset);
    } catch (e) { return; }
    try { lastReadingMenuRange = range.cloneRange(); } catch (e) {}
    if (COARSE && COARSE.matches) {
      applyCustomSelection(range);
      updateHighlightButtonState(range);
    } else {
      var sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      scheduleSelectionMenu();
    }
  }

  function subtractReadingHighlightFrom(list, segment) {
    var result = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item.block !== segment.block || segment.end <= item.start || segment.start >= item.end) {
        result.push(item);
        continue;
      }
      if (item.start < segment.start) result.push({block: item.block, start: item.start, end: segment.start, hid: item.hid});
      if (segment.end < item.end) result.push({block: item.block, start: segment.end, end: item.end, hid: item.hid});
    }
    return result;
  }

  // The parts of a selection that are not already highlighted. Each returned
  // piece is an actual gap; `full` marks a segment that had no existing
  // highlight at all, so consecutive uncovered blocks of a normal multi-block
  // selection can still share one new highlight id.
  function selectionUncoveredSegments(segments) {
    var result = [];
    for (var s = 0; s < segments.length; s++) {
      var seg = segments[s];
      var cuts = [];
      for (var j = 0; j < readingHighlights.length; j++) {
        var item = readingHighlights[j];
        if (item.block !== seg.block || item.end <= seg.start || item.start >= seg.end) continue;
        cuts.push({start: Math.max(seg.start, item.start), end: Math.min(seg.end, item.end)});
      }
      cuts.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
      var cursor = seg.start;
      for (var k = 0; k < cuts.length; k++) {
        var cut = cuts[k];
        if (cut.start > cursor) {
          result.push({block: seg.block, start: cursor, end: Math.min(cut.start, seg.end), full: cuts.length === 0});
        }
        if (cut.end > cursor) cursor = cut.end;
        if (cursor >= seg.end) break;
      }
      if (cursor < seg.end) {
        result.push({block: seg.block, start: cursor, end: seg.end, full: cuts.length === 0});
      }
    }
    return result;
  }

  function subtractReadingHighlight(segment) {
    readingHighlights = mergeReadingHighlights(subtractReadingHighlightFrom(readingHighlights, segment));
  }

  function notedGroupsLostBy(segments) {
    var next = readingHighlights;
    for (var i = 0; i < segments.length; i++) next = subtractReadingHighlightFrom(next, segments[i]);
    var stillThere = Object.create(null);
    for (var j = 0; j < next.length; j++) stillThere[next[j].hid] = true;
    var lost = [];
    var seen = Object.create(null);
    for (var k = 0; k < readingHighlights.length; k++) {
      var hid = readingHighlights[k].hid;
      if (!seen[hid] && !stillThere[hid] && hasReadingNote(hid)) {
        seen[hid] = true;
        lost.push(hid);
      }
    }
    return lost;
  }

  function readingHighlightMark(hid) {
    var mark = document.createElement('mark');
    mark.className = 'reading-highlight';
    mark.setAttribute('data-highlight-id', hid || '');
    if (hasReadingNote(hid)) {
      mark.classList.add('has-note');
      mark.setAttribute('data-note', 'true');
    }
    mark.setAttribute('tabindex', '0');
    mark.setAttribute('aria-haspopup', 'true');
    return mark;
  }

  function wrapReadingHighlight(node, start, end, hid) {
    var raw = node.nodeValue || '';
    if (start < 0 || end > raw.length || start >= end) return;
    var mid = node.splitText(start);
    if (end - start < mid.nodeValue.length) mid.splitText(end - start);
    var mark = readingHighlightMark(hid);
    mid.parentNode.insertBefore(mark, mid);
    mark.appendChild(mid);
  }

  // A note reference is a smaller inline link inside prose. Wrapping only its
  // text would keep the mark on the link's smaller font box. Wrapping the whole
  // link lets the mark use the prose box, while the link keeps its own type
  // size, colour and destination.
  function wrapReadingHighlightAnchor(anchor, hid) {
    if (!anchor || !anchor.parentNode) return;
    var mark = readingHighlightMark(hid);
    mark.classList.add('is-inline-anchor');
    anchor.parentNode.insertBefore(mark, anchor);
    mark.appendChild(anchor);
  }

  // A single highlight range can contain inline elements such as <em> (the
  // italic runs). Each text node gets its own <mark>, so two fragments of the
  // same highlight can meet at a text-node boundary. Give the touching sides
  // square corners so one continuous highlighted sentence does not look cut
  // into separate chips at every italic boundary. Only fragments with the
  // same highlight id and no text between them join; line wraps keep their
  // rounded ends because a single <mark>'s line boxes are cloned.
  function joinReadingHighlightFragments(block) {
    if (!block || !block.querySelector || !block.querySelector('mark.reading-highlight')) return;
    var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    var pos = 0;
    var previous = null;
    var activeMark = null;
    var node;
    while ((node = walker.nextNode())) {
      var len = node.nodeValue ? node.nodeValue.length : 0;
      if (!len) continue;
      var host = node.parentElement && node.parentElement.closest ? node.parentElement.closest('mark.reading-highlight') : null;
      if (!host || !block.contains(host)) {
        activeMark = null;
        previous = null;
      } else if (host !== activeMark) {
        activeMark = host;
        var record = {mark: host, start: pos, end: pos + (host.textContent || '').length,
                      hid: host.getAttribute('data-highlight-id') || ''};
        if (previous && previous.end === record.start && previous.hid === record.hid && record.hid) {
          previous.mark.classList.add('is-highlight-join-right');
          record.mark.classList.add('is-highlight-join-left');
        }
        previous = record;
      }
      pos += len;
    }
  }

  function renderReadingHighlights() {
    if (readingHighlightRenderFrame) {
      window.cancelAnimationFrame(readingHighlightRenderFrame);
      readingHighlightRenderFrame = 0;
    }
    if (readingHighlightObserver) readingHighlightObserver.disconnect();
    var main = document.querySelector('main.book') || document.body;
    if (main) {
      var old = main.querySelectorAll('mark.reading-highlight');
      for (var oi = old.length - 1; oi >= 0; oi--) {
        var mark = old[oi];
        var parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
        try { parent.normalize(); } catch (e) {}
      }
    }
    if (main && readingHighlights.length) {
      var blocks = readingHighlightBlockList();
      var groups = [];
      var groupByNode = new Map();
      var anchorGroups = [];
      for (var i = 0; i < readingHighlights.length; i++) {
        var item = readingHighlights[i];
        var block = blocks[item.block];
        if (!block) continue;
        var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
        var pos = 0;
        var node;
        var parts = [];
        while ((node = walker.nextNode())) {
          var len = node.nodeValue ? node.nodeValue.length : 0;
          var localStart = Math.max(item.start, pos) - pos;
          var localEnd = Math.min(item.end, pos + len) - pos;
          if (localEnd > localStart) {
            var link = node.parentElement && node.parentElement.closest ? node.parentElement.closest('a.noteref') : null;
            if (link && block.contains(link) && localStart === 0 && localEnd === len
                && link.textContent === node.nodeValue) {
              var anchorGrouped = false;
              for (var ai = 0; ai < anchorGroups.length; ai++) {
                if (anchorGroups[ai].node === link) { anchorGrouped = true; break; }
              }
              if (!anchorGrouped) anchorGroups.push({node: link, hid: item.hid});
            } else {
              parts.push({node: node, start: localStart, end: localEnd});
            }
          }
          pos += len;
        }
        for (var pi = 0; pi < parts.length; pi++) {
          var part = parts[pi];
          var gi = groupByNode.get(part.node);
          if (gi === undefined) {
            gi = groups.length;
            groupByNode.set(part.node, gi);
            groups.push({node: part.node, parts: []});
          }
          groups[gi].parts.push({start: part.start, end: part.end, hid: item.hid});
        }
      }
      for (var g = 0; g < groups.length; g++) {
        var group = groups[g];
        group.parts.sort(function (a, b) { return b.start - a.start; });
        for (var p = 0; p < group.parts.length; p++) {
          try { wrapReadingHighlight(group.node, group.parts[p].start, group.parts[p].end, group.parts[p].hid); } catch (e) {}
        }
      }
      for (var ag = 0; ag < anchorGroups.length; ag++) {
        try { wrapReadingHighlightAnchor(anchorGroups[ag].node, anchorGroups[ag].hid); } catch (e) {}
      }
      for (var gb = 0; gb < blocks.length; gb++) joinReadingHighlightFragments(blocks[gb]);
    }
    if (readingHighlightObserver && main) {
      try { readingHighlightObserver.observe(main, {childList: true, subtree: true, characterData: true}); } catch (e) {}
    }
  }

  function scheduleReadingHighlightRender() {
    if (readingHighlightRenderFrame) return;
    readingHighlightRenderFrame = window.requestAnimationFrame(function () {
      readingHighlightRenderFrame = 0;
      renderReadingHighlights();
    });
  }

  function saveReadingHighlights() {
    try {
      if (readingHighlights.length) {
        localStorage.setItem(readingHighlightStorageKey, JSON.stringify(readingHighlights.map(function (item) {
          return {block: item.block, start: item.start, end: item.end, hid: item.hid};
        })));
      } else {
        localStorage.removeItem(readingHighlightStorageKey);
      }
      return true;
    } catch (e) { return false; }
  }

  function saveReadingNotes() {
    try {
      var stored = {};
      var any = false;
      Object.keys(readingNotes).forEach(function (hid) {
        if (readingNotes[hid] && readingNotes[hid].trim()) {
          stored[hid] = readingNotes[hid];
          any = true;
        }
      });
      if (any) localStorage.setItem(readingNoteStorageKey, JSON.stringify(stored));
      else localStorage.removeItem(readingNoteStorageKey);
      return true;
    } catch (e) { return false; }
  }

  function persistReadingState() {
    var okHighlights = saveReadingHighlights();
    var okNotes = saveReadingNotes();
    return okHighlights && okNotes;
  }

  function loadReadingHighlights() {
    var raw = [];
    try { raw = JSON.parse(localStorage.getItem(readingHighlightStorageKey) || '[]'); } catch (e) { raw = []; }
    if (!Array.isArray(raw)) raw = [];
    var notesRaw = null;
    try { notesRaw = JSON.parse(localStorage.getItem(readingNoteStorageKey) || '{}'); } catch (e) { notesRaw = {}; }
    readingNotes = {};
    if (notesRaw && typeof notesRaw === 'object' && !Array.isArray(notesRaw)) {
      Object.keys(notesRaw).forEach(function (hid) {
        if (typeof notesRaw[hid] === 'string') {
          var value = notesRaw[hid].replace(/\r\n?/g, '\n');
          if (value.trim()) readingNotes[hid] = value;
        }
      });
    }
    var blocks = readingHighlightBlockList();
    var clean = [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (!item || typeof item.block !== 'number' || typeof item.start !== 'number' || typeof item.end !== 'number') continue;
      var block = blocks[item.block];
      if (!block) continue;
      var start = Math.max(0, Math.floor(item.start));
      var end = Math.min(block.textContent.length, Math.floor(item.end));
      if (end > start) clean.push({
        block: item.block, start: start, end: end,
        hid: (typeof item.hid === 'string' && item.hid) ? item.hid : newHighlightId()
      });
    }
    readingHighlights = mergeReadingHighlights(clean);
    renderReadingHighlights();
  }

  function readingSelectionRange() {
    if (COARSE && COARSE.matches && customSelectionRange && !customSelectionRange.collapsed) {
      return customSelectionRange;
    }
    var sel = window.getSelection();
    if (selectionIsReading(sel)) return sel.getRangeAt(0);
    if (lastReadingMenuRange && !lastReadingMenuRange.collapsed) return lastReadingMenuRange;
    return null;
  }

  var selectionNoteRemoveHids = [];
  var selectionNoteCollapse = null;

  function finishSelectionNoteCollapse() {
    var state = selectionNoteCollapse;
    if (!state) return;
    selectionNoteCollapse = null;
    if (state.timer) window.clearTimeout(state.timer);
    if (state.release) { state.release(true); return; }
    updateSelectionNotePreview([], false);
    selectionNoteCard.style.width = '';
  }

  function cancelSelectionNoteCollapse() {
    var state = selectionNoteCollapse;
    if (!state) return;
    selectionNoteCollapse = null;
    if (state.timer) window.clearTimeout(state.timer);
    if (state.release) { state.release(false); return; }
    selectionNoteCard.style.width = '';
  }

  var selectionNoteExitTimer = 0;

  function clearSelectionNoteExitSpacer() {
    if (selectionNoteExitTimer) {
      window.clearTimeout(selectionNoteExitTimer);
      selectionNoteExitTimer = 0;
    }
    selectionNoteCard.style.width = '';
    selectionNoteCard.classList.remove('is-note-exit-spacer');
  }

  var selectionNoteBarAnim = null;
  var SELECTION_NOTE_CIRCLE_MS = 440;
  var SELECTION_NOTE_BAR_MS_FACTOR = 0.65;
  var SELECTION_NOTE_BAR_LINEAR_REFERENCE = 3;
  var SELECTION_NOTE_BAR_GROWTH_EXPONENT = 0.35;
  var SELECTION_NOTE_BAR_OVERSHOOT_RATIO = 0.7;

  // Short bars keep the original linear rhythm up to three compact-button
  // spans of travel. Beyond that, extra distance only adds time as a .35
  // power, so a wide multi-note pill still settles with the same perceived
  // rhythm instead of taking seconds longer. The live card width is measured
  // on every run, and pop and collapse share this length-aware duration.
  function selectionNoteBarDuration(distance, baseDistance) {
    if (!(distance > 0) || !(baseDistance > 0)) return SELECTION_NOTE_CIRCLE_MS;
    var travel = distance / baseDistance;
    var compressed = SELECTION_NOTE_BAR_LINEAR_REFERENCE *
      Math.pow(travel / SELECTION_NOTE_BAR_LINEAR_REFERENCE, SELECTION_NOTE_BAR_GROWTH_EXPONENT);
    return Math.max(240, Math.round(SELECTION_NOTE_CIRCLE_MS * SELECTION_NOTE_BAR_MS_FACTOR *
      Math.min(travel, compressed)));
  }

  // Keep the visual overshoot roughly constant in pixels: short bars retain
  // the calibrated 1.6 control point, while a bar whose travel is r times the
  // short reference lowers its normalized overshoot by sqrt(3/r). That removes
  // the long, slow rebound of a 600px+ capsule without changing short cards.
  function selectionNoteBarOvershootY(travel) {
    if (!(travel > SELECTION_NOTE_BAR_LINEAR_REFERENCE)) return 1.6;
    return 1 + SELECTION_NOTE_BAR_OVERSHOOT_RATIO * Math.sqrt(SELECTION_NOTE_BAR_LINEAR_REFERENCE / travel);
  }

  // Evaluate the y(x) of the card spring families used here
  // (cubic-bezier(.2, y1, .32, 1)). The bounce below zero width is carried by
  // the wrapper's negative margin so the menu can undershoot symmetrically.
  function selectionNoteSpringY(x, y1) {
    var lo = 0, hi = 1, u = x;
    for (var i = 0; i < 26; i++) {
      u = (lo + hi) / 2;
      var bx = 3 * (1 - u) * (1 - u) * u * .2 + 3 * (1 - u) * u * u * .32 + u * u * u;
      if (bx < x) lo = u;
      else hi = u;
    }
    u = (lo + hi) / 2;
    return 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u + u * u * u;
  }

  function selectionNoteCollapseMarginFrames(startW, gap, y1) {
    var frames = [];
    var samples = 40;
    for (var i = 0; i <= samples; i++) {
      var x = i / samples;
      var f = selectionNoteSpringY(x, y1);
      var slot = startW - (startW + gap) * f;
      var clampedWidth = Math.max(0, startW * (1 - f));
      frames.push({offset: x, marginRight: (slot - clampedWidth).toFixed(2) + 'px'});
    }
    return frames;
  }

  function finishSelectionNoteBarAnimation() {
    var state = selectionNoteBarAnim;
    if (!state) return;
    selectionNoteBarAnim = null;
    if (state.timer) window.clearTimeout(state.timer);
    if (state.raf) window.cancelAnimationFrame(state.raf);
    for (var i = 0; i < state.animations.length; i++) {
      if (!state.animations[i]) continue;
      try { state.animations[i].cancel(); } catch (e) {}
    }
    selectionNoteCard.style.borderWidth = '';
    selectionMenu.classList.remove('is-menu-recentering', 'is-note-bar-anim');
    if (state.kind === 'collapse') {
      selectionNoteCard.classList.add('is-collapsed');
      selectionNoteCard.setAttribute('aria-hidden', 'true');
      selectionNoteCard._hid = '';
      updateSelectionNotePreview([], false);
    } else {
      selectionNoteCard.classList.remove('is-collapsed');
      selectionNoteCard.setAttribute('aria-hidden', 'false');
    }
    selectionMenu._w = selectionMenu.offsetWidth || 0;
    selectionMenu._h = selectionMenu.offsetHeight || 0;
    if (menuOpen(selectionMenu)) scheduleSelectionMenuPositionRefresh();
  }

  // The selection toolbar's note preview is a bar here, not the compact pencil
  // circle. Its duration comes from the live width: short bars keep the
  // calibrated linear timing, while long bars use the compressed growth above
  // so a six-times-wider multi-note pill does not feel six times slower.
  function startSelectionNoteBarAnimation(kind, range, targetHid) {
    var show = kind === 'pop';
    var isBar = selectionNoteCard.classList.contains('has-note');
    var previewHids = show && range ? selectionHighlightHids(selectionReadingHighlightSegments(range)) : [];
    var previewKey = previewHids.join('|');
    var menuStyle = window.getComputedStyle(selectionMenu);
    var gap = parseFloat(menuStyle.columnGap || menuStyle.gap || '0') || 0;
    var compactW = parseFloat(window.getComputedStyle(highlightCancelButton).width) || 0;
    var before = window.getComputedStyle(selectionNoteCard);
    var startW = parseFloat(before.width) || selectionNoteCard.offsetWidth || 0;
    var startO = parseFloat(before.opacity);
    if (!isFinite(startO)) startO = 1;
    var startS = before.scale === 'none' ? 1 : (parseFloat(before.scale) || 1);
    var startMr = parseFloat(before.marginRight) || 0;
    var currentMenuW = selectionMenu.offsetWidth;
    var endW, endMr, endO = show ? 1 : 0, endS = show ? 1 : .55, distance, finalMenuW;
    selectionMenu.classList.add('is-menu-recentering', 'is-note-bar-anim');
    if (show) {
      clearSelectionNoteExitSpacer();
      selectionNoteCard.classList.remove('is-collapsed');
      selectionNoteCard.setAttribute('aria-hidden', 'false');
      selectionNoteCard._hid = targetHid;
      updateSelectionNotePreview(previewHids, true);
      endW = parseFloat(window.getComputedStyle(selectionNoteCard).width) || selectionNoteCard.offsetWidth || compactW;
      endMr = 0;
      distance = endW + gap;
      finalMenuW = selectionMenu.offsetWidth || currentMenuW;
    } else {
      selectionNoteCard._hid = '';
      endW = 0;
      endMr = -gap;
      distance = startW + gap;
      finalMenuW = Math.max(0, currentMenuW - startW - gap);
    }
    var baseDistance = compactW + gap;
    var travel = baseDistance > 0 ? distance / baseDistance : 1;
    var duration = (show || isBar) && baseDistance > 0
      ? selectionNoteBarDuration(distance, baseDistance)
      : SELECTION_NOTE_CIRCLE_MS;
    var opacityDuration = Math.max(140, Math.round(duration * 200 / 440));
    selectionMenu._w = finalMenuW;
    selectionMenu._h = selectionMenu.offsetHeight || 0;
    var anchor = selectionMenuAnchor(range);
    if (anchor) positionTextMenu(selectionMenu, anchor, false);
    // The width overshoot control point follows the live travel, so a long
    // multi-note bar overshoots by about the same pixel amount as a short one
    // and settles quickly instead of oscillating through tens of pixels.
    var barOvershootY = selectionNoteBarOvershootY(travel);
    var moveEase = 'cubic-bezier(.2,' + barOvershootY.toFixed(3) + ',.32,1)';
    var collapseEase = isBar ? moveEase : 'cubic-bezier(.2,1.5,.32,1)';
    var scaleEase = 'cubic-bezier(.22,.8,.3,1)';
    var animations = [];
    if (show) {
      animations.push(selectionNoteCard.animate([
        {width: startW + 'px', marginRight: startMr + 'px'},
        {width: endW + 'px', marginRight: endMr + 'px'}
      ], {duration: duration, easing: moveEase, fill: 'both'}));
      animations.push(selectionNoteCard.animate([
        {scale: startS},
        {scale: endS}
      ], {duration: duration, easing: scaleEase, fill: 'both'}));
    } else {
      // Mirror the pop: animate the full note slot (width + trailing margin)
      // down with the same spring, allowing it to pass below its final zero
      // slot. Negative margin carries the clamped width's overshoot so both
      // the left card and the right-hand cards overshoot outwards, then settle
      // back symmetrically while the menu centre stays fixed.
      // The final collapsed state removes the 2px horizontal border. Remove it
      // for the animated spacer too; otherwise the border-box minimum keeps a
      // 2px sliver in the layout and the right cards end up moving the wrong
      // way during the last part of the rebound.
      selectionNoteCard.style.borderWidth = '0px';
      animations.push(selectionNoteCard.animate([
        {width: startW + 'px'},
        {width: endW + 'px'}
      ], {duration: duration, easing: collapseEase, fill: 'both'}));
      animations.push(selectionNoteCard.animate(
        selectionNoteCollapseMarginFrames(startW, gap, isBar ? barOvershootY : 1.5),
        {duration: duration, fill: 'both'}
      ));
      animations.push(selectionNoteCard.animate([
        {scale: startS},
        {scale: endS}
      ], {duration: duration, easing: isBar ? 'cubic-bezier(.4,0,.2,1)' : collapseEase, fill: 'both'}));
    }
    animations.push(selectionNoteCard.animate([
      {opacity: startO},
      {opacity: endO}
    ], {duration: opacityDuration, easing: 'ease', fill: 'both'}));
    var state = {
      kind: kind,
      active: show,
      targetHid: show ? previewKey : '',
      animations: animations,
      timer: 0,
      raf: 0
    };
    selectionNoteBarAnim = state;
    selectionNoteBarAnim.timer = window.setTimeout(finishSelectionNoteBarAnimation, duration + 40);
    // Keep the menu's overall centre fixed by deriving left from its actual
    // animated width every frame. This also keeps the neighbouring cards'
    // horizontal avoidance speed consistent with the compact card's spring.
    function followBarMenu() {
      if (selectionNoteBarAnim !== state) return;
      if (anchor) {
        var vv = window.visualViewport;
        var vw = vv ? vv.width : window.innerWidth;
        var vx = vv ? vv.offsetLeft : 0;
        var pageX = window.scrollX || window.pageXOffset || 0;
        var liveW = selectionMenu.getBoundingClientRect().width;
        var liveLeft = anchor.left + pageX - liveW / 2;
        var minLeft = vx + pageX + 8;
        var maxLeft = Math.max(minLeft, vx + pageX + vw - liveW - 8);
        liveLeft = Math.min(maxLeft, Math.max(minLeft, liveLeft));
        // Keep sub-pixel left values: rounding here makes the long, slower
        // tail advance in visible 1px stair steps and look like low FPS.
        selectionMenu.style.left = liveLeft.toFixed(2) + 'px';
        selectionMenu._w = liveW;
      }
      if (selectionNoteBarAnim === state) state.raf = window.requestAnimationFrame(followBarMenu);
    }
    followBarMenu();
  }

  function resetSelectionNoteRemoveState() {
    selectionMenu.classList.remove('is-note-removing');
    selectionNoteTrash.tabIndex = -1;
    selectionNoteTrash.setAttribute('aria-hidden', 'true');
    selectionNoteTrash.classList.remove('is-pressing', 'is-releasing', 'is-press-outside', 'is-note-part-pressing');
    selectionNoteButton.classList.remove('is-note-part-pressing');
    selectionNoteRemoveHids = [];
  }

  function selectionHighlightHids(segments) {
    var hids = [];
    if (!segments || !segments.length) return hids;
    for (var i = 0; i < readingHighlights.length; i++) {
      var item = readingHighlights[i];
      for (var j = 0; j < segments.length; j++) {
        var seg = segments[j];
        if (item.block === seg.block && item.end > seg.start && item.start < seg.end) {
          if (hids.indexOf(item.hid) < 0) hids.push(item.hid);
          break;
        }
      }
    }
    return hids;
  }

  function selectionNoteHids(segments) {
    var hids = selectionHighlightHids(segments);
    var noted = [];
    for (var i = 0; i < hids.length; i++) {
      if (hasReadingNote(hids[i])) noted.push(hids[i]);
    }
    return noted;
  }

  function sameSelectionHids(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // Only an exact union of whole highlight groups may ask to cancel them.
  // Returns every group id in reading order; a partial group or any
  // unhighlighted text in the selection returns no groups.
  function selectionWholeHighlightHids(range) {
    if (!range) return [];
    var segments = selectionReadingHighlightSegments(range);
    if (!segments.length) return [];
    var hids = [], matched = [];
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i], cursor = seg.start;
      for (var j = 0; j < readingHighlights.length; j++) {
        var item = readingHighlights[j];
        if (item.block !== seg.block || item.end <= cursor) continue;
        if (item.start !== cursor || item.end > seg.end) return [];
        if (hids.indexOf(item.hid) < 0) hids.push(item.hid);
        matched.push(item);
        cursor = item.end;
        if (cursor >= seg.end) break;
      }
      if (cursor < seg.end) return [];
    }
    var expected = 0;
    for (var h = 0; h < hids.length; h++) {
      var group = readingHighlights.filter(function (entry) { return entry.hid === hids[h]; });
      expected += group.length;
      for (var g = 0; g < group.length; g++) if (matched.indexOf(group[g]) < 0) return [];
    }
    return matched.length === expected ? hids : [];
  }

  // The selection toolbar's note card shows the same preview pill as the
  // highlight menu. When the selection touches several highlighted groups,
  // every group carrying a note contributes its own snippet to the pill.
  // Narrow layouts and touch devices show only how many notes are included.
  function selectionNoteCountOnly() {
    if (COARSE && COARSE.matches) return true;
    return !!(window.matchMedia && window.matchMedia('(max-width:34em)').matches);
  }

  function updateSelectionNotePreview(hids, active) {
    if (selectionNoteCollapse) return;
    var slots = [], snippets = [], ids = [], rawNotes = [];
    if (active && hids && hids.length) {
      for (var i = 0; i < hids.length; i++) {
        var hid = hids[i];
        var note = readingNotes[hid] || '';
        var has = !!note.trim();
        var snippet = has ? noteSnippet(note) : '';
        slots.push({hid: hid, note: note, has: has, snippet: snippet});
        if (has) { ids.push(hid); rawNotes.push(note); snippets.push(snippet); }
      }
    }
    var hasNote = snippets.length > 0;
    var narrowCount = selectionNoteCountOnly();
    var countOnly = narrowCount && snippets.length > 1;
    var parallel = !narrowCount && hasNote && slots.length > 1;
    var text = '';
    if (hasNote) {
      if (countOnly) text = readingNoteCountLabel(snippets.length);
      else if (parallel) text = slots.map(function (slot) { return slot.snippet; }).join(' | ');
      else text = snippets.join(' | ');
    }
    var signature = (active ? '1|' : '0|')
      + (hasNote ? (countOnly ? 'count|' : (parallel ? 'parallel|' : 'single|')) + JSON.stringify(slots.map(function (slot) { return [slot.hid, slot.has, slot.note]; })) : '');
    if (selectionNoteCard._noteSignature === signature) return;
    selectionNoteCard._noteSignature = signature;
    if (selectionMenu.classList.contains('is-note-removing')) resetSelectionNoteRemoveState();
    selectionNoteCard.classList.toggle('has-note', hasNote);
    selectionNoteButton.innerHTML = NOTE_ICONS.pencil;
    if (hasNote) {
      var span = document.createElement('span');
      span.className = 'note-strip-text' + (countOnly ? ' is-note-count' : '') + (parallel ? ' is-multi-preview' : '');
      if (parallel) {
        // Desktop multi-note preview: every highlighted group in the selection
        // gets a slot. Groups without a note stay as empty slots between the
        // pipes (A |  | B | C); only non-empty slots are hover/click targets.
        for (var sn = 0; sn < slots.length; sn++) {
          if (sn) {
            var sep = document.createElement('span');
            sep.className = 'note-strip-separator';
            sep.setAttribute('aria-hidden', 'true');
            sep.textContent = ' | ';
            span.appendChild(sep);
          }
          var slot = slots[sn];
          var seg = document.createElement('span');
          seg.className = 'note-strip-segment' + (slot.has ? '' : ' is-empty');
          seg.setAttribute('data-note-hid', slot.hid);
          if (slot.has) seg.textContent = slot.snippet;
          else seg.setAttribute('aria-hidden', 'true');
          span.appendChild(seg);
        }
      } else {
        span.textContent = text;
      }
      selectionNoteButton.appendChild(span);
      selectionNoteButton.setAttribute('aria-label', noteText.stripEdit + text);
      selectionNoteButton.title = noteText.editNote;
    } else {
      selectionNoteButton.setAttribute('aria-label', noteText.addNote);
      selectionNoteButton.title = noteText.addNote;
    }
    selectionMenu._w = 0;
    selectionMenu._h = 0;
    if (menuOpen(selectionMenu)) scheduleSelectionMenuPositionRefresh();
  }

  function updateHighlightButtonState(range) {
    var button = selectionMenu.querySelector('button[data-selection-action="highlight"]');
    if (!button) return;
    var segments = range ? selectionReadingHighlightSegments(range) : [];
    var active = !!(segments.length && selectionIsHighlighted(segments));
    if (selectionNoteBarAnim) {
      var barStateHid = active ? selectionNoteHids(segments).join('|') : '';
      if (selectionNoteBarAnim.active === active && (selectionNoteBarAnim.targetHid || '') === barStateHid) {
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
        var barStateLabel = active ? textActions.unhighlight : textActions.highlight;
        button.setAttribute('aria-label', barStateLabel);
        button.title = barStateLabel;
        return;
      }
      finishSelectionNoteBarAnimation();
    }
    if (selectionNoteCollapse && (active || selectionMenu.hidden || !menuOpen(selectionMenu))) {
      cancelSelectionNoteCollapse();
    }
    var wholeHids = active ? selectionWholeHighlightHids(range) : [];
    var removeHasNote = false;
    for (var rh = 0; rh < selectionNoteRemoveHids.length; rh++) {
      if (hasReadingNote(selectionNoteRemoveHids[rh])) { removeHasNote = true; break; }
    }
    if (selectionNoteRemoveHids.length && (!sameSelectionHids(wholeHids, selectionNoteRemoveHids) || !removeHasNote)) {
      resetSelectionNoteRemoveState();
      selectionMenu._w = 0;
      selectionMenu._h = 0;
    }
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    var label = active ? textActions.unhighlight : textActions.highlight;
    button.setAttribute('aria-label', label);
    button.title = label;
    var targetHid = active ? selectionNoteTargetHid(segments) : '';
    var targetHasNote = active && selectionNoteHids(segments).length > 0;
    var collapsedNow = selectionNoteCard.classList.contains('is-collapsed');
    if (!noteMotionOff() && !selectionMenu.hidden && menuOpen(selectionMenu) && typeof selectionNoteCard.animate === 'function') {
      if (!active && !collapsedNow && selectionNoteCard.getBoundingClientRect().width > .5) {
        startSelectionNoteBarAnimation('collapse', range, '');
        return;
      }
      if (active && collapsedNow && targetHasNote) {
        startSelectionNoteBarAnimation('pop', range, targetHid);
        return;
      }
    }
    var noteCollapsed = selectionNoteCard.classList.contains('is-collapsed');
    if (noteCollapsed === active) {
      var startW = 0;
      if (!active && !selectionNoteCollapse && !noteMotionOff() && !selectionMenu.hidden && menuOpen(selectionMenu)) {
        startW = parseFloat(window.getComputedStyle(selectionNoteCard).width);
        if (!isFinite(startW) || startW <= 0) startW = selectionNoteCard.offsetWidth || 0;
      }
      if (!active && startW > 0.5 && selectionNoteCard.classList.contains('has-note')) {
        // Use the same width/opacity/scale spring as the compact pencil card's
        // ordinary show/hide. The explicit starting width lets the preview
        // pill's `auto` width take part in that transition instead of snapping.
        beginReadingMenuResizeSpring(selectionMenu);
        selectionNoteCard.style.width = startW + 'px';
        void selectionNoteCard.offsetWidth;
        selectionNoteCard.style.width = '0px';
        selectionNoteCard.classList.add('is-collapsed');
        selectionNoteCard.setAttribute('aria-hidden', 'true');
        selectionMenu._w = 0;
        selectionMenu._h = 0;
        selectionNoteCollapse = { timer: window.setTimeout(finishSelectionNoteCollapse, 500) };
      } else {
        clearSelectionNoteExitSpacer();
        if (active && noteCollapsed && !noteMotionOff() && !selectionMenu.hidden && menuOpen(selectionMenu)
            && !selectionNoteHids(segments).length) {
          // Kick off this pop as a fresh transition from the card's currently
          // painted values. Without this freeze, reversing the collapse's
          // overshooting spring can take CSS's reversed-transition shortcut and
          // make the card appear almost instantly when the user toggles back
          // while the collapse is still running.
          var live = window.getComputedStyle(selectionNoteCard);
          var liveWidth = live.width;
          var liveOpacity = live.opacity;
          var liveScale = live.scale === 'none' ? '1' : live.scale;
          selectionNoteCard.style.transition = 'none';
          selectionNoteCard.style.width = liveWidth;
          selectionNoteCard.style.opacity = liveOpacity;
          selectionNoteCard.style.scale = liveScale;
          void selectionNoteCard.offsetWidth;
          selectionNoteCard.style.transition = '';
          selectionNoteCard.style.width = '';
          selectionNoteCard.style.opacity = '';
          selectionNoteCard.style.scale = '';
        }
        selectionNoteCard.classList.toggle('is-collapsed', !active);
        selectionNoteCard.setAttribute('aria-hidden', active ? 'false' : 'true');
        selectionMenu._w = 0;
        selectionMenu._h = 0;
        if (!selectionMenu.hidden && menuOpen(selectionMenu)) {
          beginReadingMenuResizeSpring(selectionMenu);
        }
      }
    }
    selectionNoteCard._hid = active ? selectionNoteTargetHid(segments) : '';
    if (!selectionNoteCollapse) updateSelectionNotePreview(active ? selectionHighlightHids(segments) : [], active);
  }

  function armSelectionNoteRemove(range, hids) {
    if (!range || !hids || !hids.length || selectionMenu.classList.contains('is-note-removing')) return;
    var hasAnyNote = false;
    for (var i = 0; i < hids.length; i++) if (hasReadingNote(hids[i])) { hasAnyNote = true; break; }
    if (!hasAnyNote) return;
    selectionNoteRemoveHids = hids.slice();
    selectionNoteTrash.tabIndex = 0;
    selectionNoteTrash.removeAttribute('aria-hidden');
    // Same trailing trash slot as the highlight menu: giving up the preview's
    // trailing padding and adding the 2.2em slot grows the capsule by 1.32em.
    var fs = parseFloat(window.getComputedStyle(selectionMenu).fontSize) || 14.76;
    var expandedMenuW = Math.round(selectionMenu.offsetWidth + 1.32 * fs);
    beginReadingMenuResizeSpring(selectionMenu);
    selectionMenu.classList.add('is-note-removing');
    selectionMenu._w = expandedMenuW;
    selectionMenu._h = selectionMenu.offsetHeight || 0;
    var anchor = selectionMenuAnchor(range);
    if (anchor) positionTextMenu(selectionMenu, anchor, false);
  }

  // Confirming the trash slot removes the note of every selected group but
  // keeps the highlights, just like the highlight menu. A further click on
  // the highlighter can then cancel them without silently discarding a note.
  function deleteSelectionNoteFromMenu() {
    if (!selectionMenu.classList.contains('is-note-removing') || !selectionNoteRemoveHids.length) return;
    var range = readingSelectionRange();
    var hids = selectionNoteRemoveHids.slice();
    var current = range ? selectionWholeHighlightHids(range) : [];
    if (!range || !sameSelectionHids(current, hids)) {
      resetSelectionNoteRemoveState();
      return;
    }
    var hasAnyNote = false;
    for (var nh = 0; nh < hids.length; nh++) if (hasReadingNote(hids[nh])) { hasAnyNote = true; break; }
    if (!hasAnyNote) { resetSelectionNoteRemoveState(); return; }
    var fs = parseFloat(window.getComputedStyle(selectionMenu).fontSize) || 14.76;
    var startW = parseFloat(window.getComputedStyle(selectionNoteCard).width);
    if (!isFinite(startW) || startW <= 0) startW = selectionNoteCard.offsetWidth;
    var endW = parseFloat(window.getComputedStyle(highlightCancelButton).width);
    if (!isFinite(endW) || endW <= 0) endW = 2.2 * fs;
    var finalMenuW = Math.max(Math.round(endW), Math.round(selectionMenu.offsetWidth - (startW - endW)));
    if (selectionNoteCollapse) cancelSelectionNoteCollapse();
    for (var di = 0; di < hids.length; di++) delete readingNotes[hids[di]];
    persistReadingState();
    for (var mi = 0; mi < hids.length; mi++) updateReadingNoteMarks(hids[mi]);
    if (noteMotionOff() || !selectionNoteCard.animate || endW <= 0 || Math.abs(startW - endW) < 0.5) {
      resetSelectionNoteRemoveState();
      updateSelectionNotePreview([], false);
      selectionNoteCard.style.width = '';
      selectionMenu._w = finalMenuW;
      selectionMenu._h = selectionMenu.offsetHeight || 0;
      var stillAnchor = selectionMenuAnchor(range);
      if (stillAnchor) positionTextMenu(selectionMenu, stillAnchor, false);
      return;
    }
    // Keep the armed capsule's markup while it shrinks. The original pencil
    // stays hidden behind a same-size copy that is carried from its current
    // spot to the compact button's centred pencil on the shared 440ms
    // ease-out shape, without undershooting the final circle. Unlike a plain
    // width transition, this never squeezes the icon through the shrinking
    // flex row or lets it pop outside the rounded capsule.
    var noteSvg = selectionNoteButton.querySelector('svg');
    var wrapStyle = window.getComputedStyle(selectionNoteCard);
    var wrapRect = selectionNoteCard.getBoundingClientRect();
    var wrapLayoutH = parseFloat(wrapStyle.height) || endW;
    var wrapScale = startW > 0 ? wrapRect.width / startW : 1;
    var svgLocalW = 0, svgLocalH = 0, svgLocalX = 0, svgLocalY = 0;
    if (wrapScale > 0 && noteSvg) {
      var svgRect = noteSvg.getBoundingClientRect();
      svgLocalX = (svgRect.left - wrapRect.left) / wrapScale;
      svgLocalY = (svgRect.top - wrapRect.top) / wrapScale;
      svgLocalW = svgRect.width / wrapScale;
      svgLocalH = svgRect.height / wrapScale;
    }
    var moveDx = endW / 2 - (svgLocalX + svgLocalW / 2);
    var moveDy = wrapLayoutH / 2 - (svgLocalY + svgLocalH / 2);
    var mark = document.createElement('span');
    mark.className = 'highlight-note-collapse-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = NOTE_ICONS.pencil;
    var markBorder = parseFloat(wrapStyle.borderLeftWidth) || 0;
    var markBorderTop = parseFloat(wrapStyle.borderTopWidth) || 0;
    mark.style.left = (svgLocalX - markBorder).toFixed(2) + 'px';
    mark.style.top = (svgLocalY - markBorderTop).toFixed(2) + 'px';
    mark.style.width = svgLocalW.toFixed(2) + 'px';
    mark.style.height = svgLocalH.toFixed(2) + 'px';
    selectionNoteCard.appendChild(mark);
    if (noteSvg) noteSvg.style.visibility = 'hidden';
    selectionNoteCard.classList.add('is-collapsing');
    selectionNoteCard.style.width = startW + 'px';
    var widthFrames = NOTE_EASE_OUT_STOPS.map(function (stop) {
      return {offset: stop[0] / 100, width: (startW + (endW - startW) * stop[1]).toFixed(2) + 'px'};
    });
    var primary = selectionNoteCard.animate(widthFrames, {duration: 440, easing: 'linear', fill: 'both'});
    var flyFrames = NOTE_EASE_OUT_STOPS.map(function (stop) {
      var p = stop[1];
      return {
        offset: stop[0] / 100,
        transform: 'translate(' + (moveDx * p).toFixed(2) + 'px,' + (moveDy * p).toFixed(2) + 'px) scale(' + (1 + 0.25 * p).toFixed(4) + ')'
      };
    });
    var fly = mark.animate(flyFrames, {duration: 440, easing: 'linear', fill: 'both'});
    var textSpan = selectionNoteButton.querySelector('.note-strip-text');
    var fadeOut = {duration: 150, easing: 'ease', fill: 'both'};
    var fadeText = textSpan ? textSpan.animate([{opacity: 1}, {opacity: 0}], fadeOut) : null;
    var fadeTrash = selectionNoteTrash.animate([{opacity: 1}, {opacity: 0}], fadeOut);
    beginReadingMenuResizeSpring(selectionMenu);
    selectionMenu._w = finalMenuW;
    selectionMenu._h = selectionMenu.offsetHeight || 0;
    var anchor = selectionMenuAnchor(range);
    if (anchor) positionTextMenu(selectionMenu, anchor, false);
    var motionParts = [fly, fadeTrash];
    if (fadeText) motionParts.push(fadeText);
    var settled = false;
    function settleDelete() {
      if (settled) return;
      settled = true;
      for (var ci = 0; ci < motionParts.length; ci++) { try { motionParts[ci].cancel(); } catch (e) {} }
      try { primary.cancel(); } catch (e) {}
      if (mark.parentNode) mark.parentNode.removeChild(mark);
      if (noteSvg) noteSvg.style.visibility = '';
      selectionNoteCard.classList.remove('is-collapsing');
      selectionNoteCard.style.width = '';
      resetSelectionNoteRemoveState();
      updateSelectionNotePreview([], false);
      selectionMenu._w = selectionMenu.offsetWidth || 0;
      selectionMenu._h = selectionMenu.offsetHeight || 0;
      if (menuOpen(selectionMenu)) scheduleSelectionMenuPositionRefresh();
    }
    var collapseState = {release: settleDelete};
    selectionNoteCollapse = collapseState;
    primary.onfinish = function () {
      if (selectionNoteCollapse === collapseState) finishSelectionNoteCollapse();
    };
    primary.oncancel = function () {
      if (selectionNoteCollapse === collapseState) finishSelectionNoteCollapse();
    };
    selectionMenu._w = finalMenuW;
    selectionMenu._h = selectionMenu.offsetHeight || 0;
  }

  function selectionNoteTargetHid(segments) {
    if (!segments || !segments.length) return '';
    var seg = segments[0];
    for (var i = 0; i < readingHighlights.length; i++) {
      var item = readingHighlights[i];
      if (item.block === seg.block && item.end > seg.start && item.start < seg.end) return item.hid;
    }
    return '';
  }

  // Called on pointerdown, before the native press collapses the selection.
  // The selection toolbar is open, the selected text is already highlighted
  // (so its highlight card is pressed and its note card, when applicable,
  // shows the preview), and the press is on a marked character of the same
  // highlight group that the selection toolbar's note card represents. Those
  // are the conditions under which the selection toolbar and the highlight
  // toolbar have the same cards in the same order, so the visible toolbar can
  // be handed over in place.
  function selectionMenuTapCandidate(target) {
    if (!selectionMenu || selectionMenu.hidden || selectionMenu.classList.contains('is-closing')) return null;
    var mark = target && target.closest ? target.closest('mark.reading-highlight') : null;
    if (!mark || mark.closest('a,button')) return null;
    var hid = mark.getAttribute('data-highlight-id') || '';
    if (!hid) return null;
    var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
    if (!range) {
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed && selectionIsReading(sel)) range = sel.getRangeAt(0);
    }
    if (!range) return null;
    var segments = selectionReadingHighlightSegments(range);
    if (!segments.length || !selectionIsHighlighted(segments)) return null;
    // The selection preview can combine notes from several adjacent groups,
    // so it only matches a single group's highlight menu for a seamless handover.
    if (selectionHighlightHids(segments).length !== 1) return null;
    var targetHid = selectionNoteTargetHid(segments);
    if (!targetHid || targetHid !== hid) return null;
    if (selectionNoteCard.getAttribute('aria-hidden') !== 'false') return null;
    return {hid: hid, mark: mark};
  }

  function toggleReadingHighlight() {
    var range = readingSelectionRange();
    if (!range) return;
    var segments = selectionReadingHighlightSegments(range);
    if (!segments.length) return;
    if (selectionIsHighlighted(segments)) {
      var finishUnhighlight = function () {
        var next = readingHighlights;
        for (var i = 0; i < segments.length; i++) {
          next = subtractReadingHighlightFrom(next, segments[i]);
        }
        readingHighlights = mergeReadingHighlights(next);
        persistReadingState();
        renderReadingHighlights();
        restoreReadingHighlightSelection(segments);
        updateHighlightButtonState(readingSelectionRange() || range);
      };
      finishUnhighlight();
      return;
    } else {
      var uncovered = selectionUncoveredSegments(segments);
      if (uncovered.length) {
        var selectedHighlights = [];
        for (var h = 0; h < readingHighlights.length; h++) {
          var highlight = readingHighlights[h];
          for (var s = 0; s < segments.length; s++) {
            var selectedSeg = segments[s];
            if (highlight.block === selectedSeg.block
                && highlight.end > selectedSeg.start && highlight.start < selectedSeg.end) {
              selectedHighlights.push(highlight);
              break;
            }
          }
        }
        if (selectedHighlights.length) {
          // Mixed selection: an uncovered gap extends its adjacent highlighted
          // group rather than creating a separate group. Prefer the left
          // neighbour, so a gap between two different existing groups never
          // bridges and merges those two groups into one.
          for (var g = 0; g < uncovered.length; g++) {
            var gap = uncovered[g];
            var leftNeighbour = null, rightNeighbour = null;
            for (var n = 0; n < selectedHighlights.length; n++) {
              var near = selectedHighlights[n];
              if (near.block !== gap.block) continue;
              if (near.end === gap.start && !leftNeighbour) leftNeighbour = near;
              if (near.start === gap.end && !rightNeighbour) rightNeighbour = near;
            }
            if (leftNeighbour) gap.hid = leftNeighbour.hid;
            else if (rightNeighbour) gap.hid = rightNeighbour.hid;
            else gap.hid = newHighlightId();
          }
        } else {
          // No highlighted part is selected, so this is an ordinary new
          // highlight: keep it separate even if it happens to touch an
          // existing highlight outside the selection.
          var runHid = '';
          for (var g2 = 0; g2 < uncovered.length; g2++) {
            var newGap = uncovered[g2];
            if (newGap.full) {
              if (!runHid) runHid = newHighlightId();
              newGap.hid = runHid;
            } else {
              newGap.hid = newHighlightId();
              runHid = '';
            }
          }
        }
        readingHighlights = mergeReadingHighlights(readingHighlights.concat(uncovered));
      }
    }
    persistReadingState();
    renderReadingHighlights();
    restoreReadingHighlightSelection(segments);
    updateHighlightButtonState(readingSelectionRange() || range);
  }

  function observeReadingHighlightChanges() {
    var main = document.querySelector('main.book') || document.body;
    if (!main || !window.MutationObserver) return;
    if (!readingHighlightObserver) {
      readingHighlightObserver = new MutationObserver(function (mutations) {
        if (!readingHighlights.length) return;
        // Without <main> (the German editions) the observed root is <body>,
        // which also contains the reading controls. Their own DOM changes
        // must not rebuild the reader's highlight marks.
        for (var i = 0; i < mutations.length; i++) {
          var target = mutations[i].target;
          var el = target.nodeType === 1 ? target : target.parentElement;
          if (el && el.closest && el.closest('.highlight-menu,.note-composer,.note-editor-layer,.note-confirm-layer,.note-preview,.text-select-menu,.text-selection-overlay,.input-selection-overlay,.book-search,.reading-settings,.toolbar-options,.page-scrollbar')) continue;
          scheduleReadingHighlightRender();
          return;
        }
      });
    }
    try { readingHighlightObserver.observe(main, {childList: true, subtree: true, characterData: true}); } catch (e) {}
  }

  // ---------------------------------------------------------------------
  // Highlight menu, note composer, expanded editor and hover preview
  // ---------------------------------------------------------------------
  var NOTE_SPRING_STOPS = [
    [0, 0], [4, .0569], [8, .1865], [12, .3435], [16, .4995], [20, .6387],
    [24, .7542], [28, .8443], [32, .9109], [36, .9574], [40, .9879],
    [44, 1.0062], [48, 1.0158], [52, 1.0196], [54, 1.0200], [56, 1.0196],
    [60, 1.0177], [64, 1.0147], [68, 1.0115], [72, 1.0086], [76, 1.0060],
    [80, 1.0040], [84, 1.0024], [88, 1.0013], [92, 1.0005], [96, 1.0001], [100, 1.0000]
  ];
  // Same .24s cubic-bezier(.22,.8,.3,1) as the horizontal composer resize.
  // Already-multiline cards retarget from the currently rendered height on
  // every Enter (or line deletion), so rapid newlines follow at the same pace
  // as horizontal typing instead of restarting a slow spring from scratch.
  var NOTE_EASE_OUT_STOPS = [
    [0, 0], [4, .1438], [8, .2812], [12, .4074], [16, .5182], [20, .6117],
    [24, .6884], [28, .7503], [32, .8], [36, .8399], [40, .8721], [44, .8981],
    [48, .9192], [52, .9364], [56, .9504], [60, .9618], [64, .9711], [68, .9786],
    [72, .9846], [76, .9893], [80, .993], [84, .9958], [88, .9977], [92, .999],
    [96, .9998], [100, 1]
  ];
  var NOTE_HOVER_DELAY = 550;
  var NOTE_SAVE_DELAY = 240;

  function noteMotionOff() {
    return !!(reduceMotion && reduceMotion.matches);
  }

  function readingHighlightGroup(hid) {
    if (!hid) return [];
    return readingHighlights.filter(function (item) { return item.hid === hid; });
  }

  function findReadingMark(hid) {
    var marks = document.querySelectorAll('mark.reading-highlight');
    for (var i = 0; i < marks.length; i++) {
      if (marks[i].getAttribute('data-highlight-id') === hid) return marks[i];
    }
    return null;
  }

  function readingHighlightGroupText(hid) {
    var entries = readingHighlightGroup(hid).slice().sort(function (a, b) {
      return a.block - b.block || a.start - b.start;
    });
    var blocks = readingHighlightBlockList();
    var parts = [];
    for (var i = 0; i < entries.length; i++) {
      var block = blocks[entries[i].block];
      if (!block) continue;
      var text = block.textContent.slice(entries[i].start, entries[i].end).trim();
      if (text) parts.push(text);
    }
    return parts.join(' ');
  }

  function noteSnippet(text) {
    var collapsed = (text || '').replace(/\s+/g, ' ').trim();
    if (!collapsed) return '';
    var chars = Array.from(collapsed);
    return chars.length > 12 ? chars.slice(0, 12).join('') + '…' : collapsed;
  }

  // The preview capsule and the editor are two views of the same note. Give
  // the open transition the complete note rather than the shortened summary:
  // as the ghost box widens with the card spring, CSS reveals more of the
  // sentence and drops its trailing ellipsis only when the whole sentence
  // fits. A summary squeezed by a narrow capsule (which clips without an
  // ellipsis) keeps clipping the same way during the hand-over.
  function notePreviewSeedFor(span, hid) {
    if (!span || !span.isConnected) return null;
    var rect = span.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var style = getComputedStyle(span);
    var full = (readingNotes[hid] || noteDraft || '').replace(/\s+/g, ' ').trim();
    return {
      text: full || span.textContent || '',
      rect: {left: rect.left, top: rect.top, width: rect.width, height: rect.height},
      clip: span.scrollWidth > span.clientWidth + 0.5,
      fontFamily: style.fontFamily, fontSize: style.fontSize,
      fontWeight: style.fontWeight, fontStyle: style.fontStyle,
      letterSpacing: style.letterSpacing, lineHeight: style.lineHeight,
      color: style.color
    };
  }

  function noteViewport() {
    var vv = window.visualViewport;
    return {
      left: vv ? vv.offsetLeft : 0,
      top: vv ? vv.offsetTop : 0,
      width: vv ? vv.width : window.innerWidth,
      height: vv ? vv.height : window.innerHeight
    };
  }

  function noteTopBarBottom() {
    var refs = document.querySelectorAll('.book-search-form, #options-toggle, #back-link');
    var bottom = 0;
    for (var i = 0; i < refs.length; i++) {
      var r = refs[i].getBoundingClientRect();
      if (r.width || r.height) bottom = Math.max(bottom, r.bottom);
    }
    return bottom;
  }

  function noteAnchorCenter(mark) {
    var rect = mark.getBoundingClientRect();
    var vm = noteViewport();
    var rootSize = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 18;
    var barWidth = Math.min(30 * rootSize, Math.max(0, vm.width - 16));
    var half = barWidth / 2;
    var min = vm.left + 8 + half;
    var max = vm.left + vm.width - 8 - half;
    if (min > max) return vm.left + vm.width / 2;
    return Math.min(max, Math.max(min, rect.left + rect.width / 2));
  }

  // The highlight menu takes its anchor from the text-selection menu's rules
  // for the same character range, not from the clicked text node. The default
  // is what a top-to-bottom selection of the whole highlight shows: centred
  // on the span from the first selected character to the last (start.left to
  // end.right), just below the last selected character's line. If that would
  // leave the safe viewport vertically, use the bottom-to-top selection
  // position instead: the same centred span, above the first selected
  // character. Horizontal is always clamped at the viewport edges, never
  // left-aligned on the first or last glyph.
  function highlightMenuAnchor(hid, menuW, menuH) {
    var range = highlightGroupRange(hid);
    if (!range) return null;
    var startRect = selectionStartRect(range);
    var endRect = selectionEndRect(range);
    if (!startRect || !endRect) return null;
    var vm = noteViewport();
    var gap = 10;
    var safeTop = Math.max(vm.top + 8, noteTopBarBottom() + 8);
    var safeBottom = vm.top + vm.height - 10;
    var minLeft = vm.left + 8;
    var maxLeft = Math.max(minLeft, vm.left + vm.width - menuW - 8);
    var centerX = selectionMenuCenterX(range, startRect, endRect, vm.left + vm.width / 2);
    var left = Math.min(maxLeft, Math.max(minLeft, centerX - menuW / 2));
    var below = Math.max(startRect.bottom, endRect.bottom) + gap;
    if (below + menuH <= safeBottom) return {left: left, top: below, mode: 'end'};
    var above = startRect.top - gap - menuH;
    if (above >= safeTop) return {left: left, top: above, mode: 'start'};
    return {left: left, top: Math.max(safeTop, safeTop + ((safeBottom - safeTop) - menuH) / 2), mode: 'start'};
  }

  function noteRemoveArmed() {
    return !!(noteMenuState && highlightMenu.classList.contains('is-note-removing'));
  }

  function clearNoteRemoveTimer() {
    if (noteArmTimer) { window.clearTimeout(noteArmTimer); noteArmTimer = 0; }
  }

  function stopNoteCollapseAnimation() {
    var collapse = noteCollapseAnim;
    noteCollapseAnim = null;
    if (collapse) {
      var anims = [collapse.primary].concat(collapse.parts || []);
      for (var i = 0; i < anims.length; i++) {
        if (!anims[i]) continue;
        try { anims[i].cancel(); } catch (e) {}
      }
      if (collapse.pencil) collapse.pencil.style.visibility = '';
      if (collapse.mark && collapse.mark.parentNode) collapse.mark.parentNode.removeChild(collapse.mark);
      highlightMenu.classList.remove('is-menu-recentering');
    }
    highlightNoteCard.style.width = '';
  }

  // Clear the remove-note confirmation without touching the stored note.
  // Closing the highlight menu uses the immediate form; the animated form is
  // the second click on the highlighter card.
  function resetNoteRemoveState() {
    clearNoteRemoveTimer();
    stopNoteCollapseAnimation();
    highlightMenu.classList.remove('is-note-removing');
    highlightNoteCard.classList.remove('is-collapsing');
    highlightNoteTrash.tabIndex = -1;
    highlightNoteTrash.setAttribute('aria-hidden', 'true');
    highlightNoteTrash.classList.remove('is-pressing', 'is-releasing', 'is-press-outside');
    highlightNoteTrash.style.width = '';
    highlightNoteTrash.style.opacity = '';
    setNotePartPressing(null);
  }

  function updateNoteMenuButton(hid) {
    resetNoteRemoveState();
    var text = readingNotes[hid] || '';
    if (text.trim()) {
      var snippet = noteSnippet(text);
      highlightNoteCard.className = 'highlight-menu-note has-note';
      highlightNoteButton.innerHTML = NOTE_ICONS.pencil;
      var span = document.createElement('span');
      span.className = 'note-strip-text';
      span.textContent = snippet;
      highlightNoteButton.appendChild(span);
      highlightNoteButton.setAttribute('aria-label', noteText.stripEdit + snippet);
      highlightNoteButton.title = noteText.editNote;
    } else {
      highlightNoteCard.className = 'highlight-menu-note';
      highlightNoteButton.innerHTML = NOTE_ICONS.pencil;
      highlightNoteButton.setAttribute('aria-label', noteText.addNote);
      highlightNoteButton.title = noteText.addNote;
    }
  }

  // First click on the highlighter card while the highlight carries a note:
  // do not remove the highlight. Instead the note capsule takes the accent
  // edge and opens one trailing slot for the trash icon. It stays level with
  // the toolbar; the slot is part of the same capsule. If the card would cross
  // the right safe edge the whole menu slides left just enough, using the
  // shared width spring.
  function armNoteRemove() {
    if (!noteMenuState || !hasReadingNote(noteMenuState.hid)) return;
    if (highlightMenu.classList.contains('is-note-removing')) return;
    clearNoteRemoveTimer();
    highlightNoteTrash.tabIndex = 0;
    highlightNoteTrash.removeAttribute('aria-hidden');
    highlightMenu.classList.add('is-note-removing');
    var fs = parseFloat(window.getComputedStyle(highlightMenu).fontSize) || 14.76;
    // The trash slot adds 2.2em while the preview's trailing .88em padding is
    // given up, so the capsule's net growth is 1.32em.
    var projected = highlightMenu.offsetWidth + 1.32 * fs;
    // Keep the toolbar's centre fixed while the trailing slot opens: its left
    // edge gives back half of the added width on the same .44s width spring.
    beginReadingMenuResizeSpring(highlightMenu);
    highlightMenu._w = projected;
    highlightMenu._h = highlightMenu.offsetHeight || 0;
    placeHighlightMenuAtWidth(noteMenuState.hid, projected);
    noteArmTimer = window.setTimeout(function () {
      noteArmTimer = 0;
      if (!noteMenuState || !highlightMenu.classList.contains('is-note-removing')) return;
      highlightMenu._w = highlightMenu.offsetWidth;
      highlightMenu._h = highlightMenu.offsetHeight;
    }, 470);
  }

  // The trash slot belongs to the note, not to the highlight. Clicking it
  // removes only the note; the highlight stays, and the note capsule collapses
  // into its compact pencil button. From then on a click on the highlighter
  // card removes the highlight directly.
  function deleteNoteFromHighlightMenu(hid) {
    if (!noteMenuState || noteMenuState.hid !== hid || !noteRemoveArmed()) return;
    if (!hasReadingNote(hid)) return;
    // Use the layout width, not the visual one: at click time the capsule is
    // still carrying the press scale (transform), so a visual rect would be
    // 4-6% smaller than its layout width. Feeding that back into width would
    // snap the capsule narrower the moment the animation starts.
    var startWidth = parseFloat(window.getComputedStyle(highlightNoteCard).width);
    var endWidth = parseFloat(window.getComputedStyle(highlightCancelButton).width);
    if (!isFinite(startWidth) || startWidth <= 0) startWidth = highlightNoteCard.offsetWidth;
    if (!isFinite(endWidth) || endWidth <= 0) endWidth = highlightCancelButton.offsetWidth;
    // The capsule's width spring is also the toolbar's recentring clock. The
    // final compact width is what a highlight with no note would have; using
    // that width for the anchor makes the settled menu land on exactly the
    // same left edge as that fresh no-note highlight (including edge clamping).
    var compactMenuW = Math.max(Math.round(endWidth), Math.round(highlightMenu.offsetWidth - (startWidth - endWidth)));
    stopNoteCollapseAnimation();
    clearNoteRemoveTimer();
    if (highlightMenu._noteResizeTimer) {
      window.clearTimeout(highlightMenu._noteResizeTimer);
      highlightMenu._noteResizeTimer = 0;
    }
    highlightMenu.classList.remove('is-note-resizing');
    highlightMenu.classList.add('is-menu-recentering');
    highlightMenu._w = compactMenuW;
    var finalMenuH = highlightMenu._h || highlightMenu.offsetHeight || 0;
    var finalAnchor = highlightMenuAnchor(hid, compactMenuW, finalMenuH);
    var menuScrollX = window.scrollX || window.pageXOffset || 0;
    var menuLeftStart = parseFloat(window.getComputedStyle(highlightMenu).left);
    var menuLeftTarget = finalAnchor ? Math.round(finalAnchor.left + (highlightMenu._pinned ? 0 : menuScrollX)) : null;
    if (finalAnchor) {
      highlightMenu.style.left = menuLeftTarget + 'px';
      highlightMenu._normalDocLeft = finalAnchor.left + menuScrollX;
    }
    delete readingNotes[hid];
    persistReadingState();
    updateReadingNoteMarks(hid);
    if (noteMotionOff() || !highlightNoteCard.animate || endWidth <= 0
        || Math.abs(startWidth - endWidth) < 0.5) {
      updateNoteMenuButton(hid);
      highlightMenu._w = highlightMenu.offsetWidth;
      highlightMenu._h = highlightMenu.offsetHeight;
      placeHighlightMenuAtWidth(hid, highlightMenu._w);
      highlightMenu.classList.remove('is-menu-recentering');
      return;
    }
    // The capsule keeps its armed markup while it collapses. The preview text
    // and trash fade out, but the note pencil itself stays visible the whole
    // time: the same glyph is carried (as a same-size copy positioned exactly
    // over it) from its armed spot to the compact button's centred 1.25em
    // pencil, using the same baked spring as the width. Nothing disappears
    // and reappears.
    var noteSvg = highlightNoteButton.querySelector('svg');
    var wrapStyle = window.getComputedStyle(highlightNoteCard);
    var wrapRect = highlightNoteCard.getBoundingClientRect();
    var wrapLayoutH = parseFloat(wrapStyle.height) || endWidth;
    var wrapScale = startWidth > 0 ? wrapRect.width / startWidth : 1;
    var svgLocalW = 0, svgLocalH = 0, svgLocalX = 0, svgLocalY = 0;
    if (wrapScale > 0 && noteSvg) {
      var svgRect = noteSvg.getBoundingClientRect();
      svgLocalX = (svgRect.left - wrapRect.left) / wrapScale;
      svgLocalY = (svgRect.top - wrapRect.top) / wrapScale;
      svgLocalW = svgRect.width / wrapScale;
      svgLocalH = svgRect.height / wrapScale;
    }
    var moveDx = endWidth / 2 - (svgLocalX + svgLocalW / 2);
    var moveDy = wrapLayoutH / 2 - (svgLocalY + svgLocalH / 2);
    var mark = document.createElement('span');
    mark.className = 'highlight-note-collapse-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = NOTE_ICONS.pencil;
    var markBorder = parseFloat(wrapStyle.borderLeftWidth) || 0;
    var markBorderTop = parseFloat(wrapStyle.borderTopWidth) || 0;
    mark.style.left = (svgLocalX - markBorder).toFixed(2) + 'px';
    mark.style.top = (svgLocalY - markBorderTop).toFixed(2) + 'px';
    mark.style.width = svgLocalW.toFixed(2) + 'px';
    mark.style.height = svgLocalH.toFixed(2) + 'px';
    highlightNoteCard.appendChild(mark);
    if (noteSvg) noteSvg.style.visibility = 'hidden';
    highlightNoteCard.classList.add('is-collapsing');
    highlightNoteCard.style.width = startWidth + 'px';
    var frames = NOTE_SPRING_STOPS.map(function (stop) {
      return {
        offset: stop[0] / 100,
        width: (startWidth + (endWidth - startWidth) * stop[1]).toFixed(2) + 'px'
      };
    });
    var primary = highlightNoteCard.animate(frames, {duration: 440, easing: 'linear', fill: 'both'});
    var menuLeftAnim = null;
    if (finalAnchor && isFinite(menuLeftStart) && isFinite(menuLeftTarget) && Math.abs(menuLeftTarget - menuLeftStart) > 0.05) {
      var menuLeftFrames = NOTE_SPRING_STOPS.map(function (stop) {
        var p = stop[1];
        return {
          offset: stop[0] / 100,
          left: (menuLeftStart + (menuLeftTarget - menuLeftStart) * p).toFixed(2) + 'px'
        };
      });
      menuLeftAnim = highlightMenu.animate(menuLeftFrames, {duration: 440, easing: 'linear', fill: 'both'});
    }
    var flyFrames = NOTE_SPRING_STOPS.map(function (stop) {
      var p = stop[1];
      return {
        offset: stop[0] / 100,
        transform: 'translate(' + (moveDx * p).toFixed(2) + 'px,' + (moveDy * p).toFixed(2) + 'px) scale(' + (1 + 0.25 * p).toFixed(4) + ')'
      };
    });
    var fly = mark.animate(flyFrames, {duration: 440, easing: 'linear', fill: 'both'});
    var fadeOut = {duration: 150, easing: 'ease', fill: 'both'};
    var textSpan = highlightNoteButton.querySelector('.note-strip-text');
    var fadeText = textSpan ? textSpan.animate([{opacity: 1}, {opacity: 0}], fadeOut) : null;
    var fadeTrash = highlightNoteTrash.animate([{opacity: 1}, {opacity: 0}], fadeOut);
    var collapse = {primary: primary, parts: [fadeText, fadeTrash, fly, menuLeftAnim], mark: mark, pencil: noteSvg};
    noteCollapseAnim = collapse;
    var finish = function () {
      if (noteCollapseAnim !== collapse) return;
      noteCollapseAnim = null;
      for (var i = 0; i < collapse.parts.length; i++) {
        try { collapse.parts[i].cancel(); } catch (e) {}
      }
      if (mark.parentNode) mark.parentNode.removeChild(mark);
      // Rebuild the compact card while the finished width animation still
      // holds the capsule at the compact width, then release that hold.
      updateNoteMenuButton(hid);
      highlightMenu.classList.remove('is-menu-recentering');
      try { primary.cancel(); } catch (e) {}
      if (noteMenuState && !highlightMenu.hidden && !highlightMenu.classList.contains('is-closing')) {
        highlightMenu._w = highlightMenu.offsetWidth;
        highlightMenu._h = highlightMenu.offsetHeight;
      }
    };
    primary.onfinish = finish;
    primary.oncancel = finish;
  }

  // Above by default; below when above does not fit; above again when only it
  // fits; when neither fits, the vertical middle of the safe viewport area.
  // left is the clamped horizontal centre of the menu/card. Elements whose
  // centring is done in layout (menu, preview) pass byLeftEdge so scale
  // animations always stay symmetric around their visual centre.
  function placeNoteFloating(el, mark, center, byLeftEdge, preferBelow) {
    var rect = mark.getBoundingClientRect();
    var vm = noteViewport();
    var height = el.offsetHeight;
    var gap = 10;
    var safeTop = Math.max(vm.top + 8, noteTopBarBottom() + 8);
    var safeBottom = vm.top + vm.height - 10;
    var above = rect.top - gap - height;
    var below = rect.bottom + gap;
    var top;
    if (preferBelow && below + height <= safeBottom) top = below;
    else if (above >= safeTop) top = above;
    else if (below + height <= safeBottom) top = below;
    else top = Math.max(safeTop, safeTop + ((safeBottom - safeTop) - height) / 2);
    el.style.left = Math.round(byLeftEdge ? center - el.offsetWidth / 2 : center) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  // The note editor is a document-positioned card: it belongs to the passage
  // it edits, so body scrolling carries both the open card and its exit
  // animation along with the text. Compute the preferred viewport-relative
  // placement, then store it in document coordinates.
  function placeNoteComposer(mark, center) {
    var rect = mark.getBoundingClientRect();
    var vm = noteViewport();
    var height = noteComposer.offsetHeight;
    var gap = 10;
    var safeTop = Math.max(vm.top + 8, noteTopBarBottom() + 8);
    var safeBottom = vm.top + vm.height - 10;
    var above = rect.top - gap - height;
    var below = rect.bottom + gap;
    var top;
    if (above >= safeTop) top = above;
    else if (below + height <= safeBottom) top = below;
    else top = Math.max(safeTop, safeTop + ((safeBottom - safeTop) - height) / 2);
    var sx = window.scrollX || window.pageXOffset || 0;
    var sy = window.scrollY || window.pageYOffset || 0;
    noteComposer.style.left = Math.round(center + sx) + 'px';
    noteComposer.style.top = Math.round(top + sy) + 'px';
  }

  function placeHighlightMenu(hid) {
    var menuW = highlightMenu._w || highlightMenu.offsetWidth || 0;
    var menuH = highlightMenu._h || highlightMenu.offsetHeight || 0;
    var anchor = highlightMenuAnchor(hid, menuW, menuH);
    if (!anchor) return;
    var sx = window.scrollX || window.pageXOffset || 0;
    var sy = window.scrollY || window.pageYOffset || 0;
    highlightMenu.style.left = Math.round(anchor.left + sx) + 'px';
    highlightMenu.style.top = Math.round(anchor.top + sy) + 'px';
    highlightMenu._normalDocTop = anchor.top + sy;
    highlightMenu._normalDocLeft = anchor.left + sx;
  }

  // Re-centre horizontally after the menu width changes (for example when a
  // note capsule collapses back to the compact pencil). Keep the normal/pinned
  // top untouched so a toolbar docked at a viewport edge does not jump.
  function placeHighlightMenuAtWidth(hid, menuW) {
    var menuH = highlightMenu._h || highlightMenu.offsetHeight || 0;
    var anchor = highlightMenuAnchor(hid, menuW, menuH);
    if (!anchor) return;
    var sx = window.scrollX || window.pageXOffset || 0;
    highlightMenu.style.left = Math.round(anchor.left + (highlightMenu._pinned ? 0 : sx)) + 'px';
    highlightMenu._normalDocLeft = anchor.left + sx;
  }

  function highlightMenuAnchorBounds() {
    if (!noteMenuState) return null;
    var marks = highlightGroupMarks(noteMenuState.hid);
    if (!marks.length) return null;
    var sy = window.scrollY || window.pageYOffset || 0;
    var top = Infinity;
    var bottom = -Infinity;
    for (var i = 0; i < marks.length; i++) {
      var rects = marks[i].getClientRects();
      for (var j = 0; j < rects.length; j++) {
        top = Math.min(top, rects[j].top + sy);
        bottom = Math.max(bottom, rects[j].bottom + sy);
      }
    }
    return isFinite(top) ? {top: top, bottom: bottom} : null;
  }

  function resizeHighlightMenuForLocate(oldRect, oldWidth) {
    var pinned = !!highlightMenu._pinned;
    var sx = pinned ? 0 : (window.scrollX || window.pageXOffset || 0);
    var vw = window.innerWidth;
    var size = menuButtonsIntrinsicSize(highlightMenu);
    highlightMenu._w = size.width;
    highlightMenu._h = size.height;
    // Keep the anchored left edge: the highlight menu is not centred, so a
    // width change (locate card appearing or leaving) only clamps at the
    // viewport edges instead of shifting half the delta around the centre.
    var oldLeft = oldRect.left + sx;
    var newLeft = Math.min(sx + vw - highlightMenu._w - 8, Math.max(sx + 8, oldLeft));
    beginReadingMenuResizeSpring(highlightMenu);
    highlightMenu.style.left = Math.round(newLeft) + 'px';
  }

  function updateHighlightMenuPin() {
    if (noteComposerReturn) return;
    if (!noteMenuState || highlightMenu.hidden
        || highlightMenu.classList.contains('is-closing')
        || highlightMenu.classList.contains('is-note-leaving')) return;
    if (!isFinite(highlightMenu._normalDocTop)) return;
    var sy = window.scrollY || window.pageYOffset || 0;
    var vh = window.innerHeight;
    var mh = highlightMenu._h || highlightMenu.offsetHeight || 44;
    var inset = selectionMenuSafeTop();
    var bottomInset = selectionMenuSafeBottom();
    var normalTop = highlightMenu._normalDocTop - sy;
    var edge = null;
    if (normalTop < inset) edge = 'top';
    else if (normalTop + mh > vh - bottomInset) edge = 'bottom';
    var locate = null;
    var bounds = highlightMenuAnchorBounds();
    if (bounds) {
      if (bounds.bottom < sy - 0.5) locate = 'above';
      else if (bounds.top > sy + vh + 0.5) locate = 'below';
    }
    var oldEdge = highlightMenu._pinned || null;
    var oldLocate = highlightLocateButton._direction || null;
    if (oldEdge !== edge || oldLocate !== locate) {
      var oldRect = highlightMenu.getBoundingClientRect();
      var oldW = oldRect.width || highlightMenu._w || 0;
      highlightMenu._pinned = edge;
      if (edge) {
        if (highlightMenu._edgeReleaseTimer) {
          window.clearTimeout(highlightMenu._edgeReleaseTimer);
          highlightMenu._edgeReleaseTimer = 0;
        }
        highlightMenu.classList.remove('is-edge-releasing');
      }
      else if (oldEdge) highlightMenu.classList.add('is-edge-releasing');
      highlightMenu.classList.toggle('is-edge-pinned', !!edge);
      if (locate) {
        highlightLocateButton.innerHTML = locate === 'above' ? LOCATE_UP_ICON : LOCATE_DOWN_ICON;
        highlightLocateButton._direction = locate;
      } else {
        highlightLocateButton._direction = null;
      }
      setLocateButtonShown(highlightLocateButton, !!locate);
      resizeHighlightMenuForLocate(oldRect, oldW);
      if (locate && locate !== oldLocate) {
        highlightLocateButton.classList.remove('is-locate-entering');
        void highlightLocateButton.offsetWidth;
        highlightLocateButton.classList.add('is-locate-entering');
      } else if (!locate) {
        highlightLocateButton.classList.remove('is-locate-entering');
      }
      if (!edge && oldEdge) {
        if (highlightMenu._edgeReleaseTimer) window.clearTimeout(highlightMenu._edgeReleaseTimer);
        highlightMenu._edgeReleaseTimer = window.setTimeout(function () {
          highlightMenu._edgeReleaseTimer = 0;
          if (!highlightMenu._pinned) highlightMenu.classList.remove('is-edge-releasing');
        }, 500);
      }
    }
    if (edge) {
      mh = highlightMenu._h || highlightMenu.offsetHeight || mh;
      var pinTop = edge === 'top' ? inset : Math.max(inset, vh - mh - bottomInset);
      var pinnedTop = Math.round(pinTop) + 'px';
      if (highlightMenu.style.top !== pinnedTop) highlightMenu.style.top = pinnedTop;
    } else if (oldEdge) {
      highlightMenu.style.top = Math.round(highlightMenu._normalDocTop) + 'px';
    }
  }

  function noteComposerSafeMetrics() {
    var vm = noteViewport();
    return {
      vm: vm,
      sx: window.scrollX || window.pageXOffset || 0,
      sy: window.scrollY || window.pageYOffset || 0,
      // Use the same top/bottom pinning insets as the text selection and
      // highlight menus: on desktop the card docks at the very top safe line
      // beside the toolbar; on touch it docks below the search bar.
      safeTop: selectionMenuSafeTop(),
      safeBottom: vm.top + vm.height - selectionMenuSafeBottom()
    };
  }

  function noteComposerPinnedMaxHeight() {
    var m = noteComposerSafeMetrics();
    var rootSize = noteRootSize();
    var fs = parseFloat(window.getComputedStyle(noteComposer).fontSize) || 14.76;
    var limit = Math.min(24 * rootSize, Math.round(m.vm.height - 64), Math.floor(m.safeBottom - m.safeTop));
    return Math.max(2.2 * fs, Math.floor(limit));
  }

  function applyNoteComposerPinnedPosition() {
    var st = noteComposerState;
    if (!st) return;
    if (!st.pinned) {
      noteComposer.classList.remove('is-edge-pinned');
      noteComposer.style.left = Math.round(st.normalDocLeft) + 'px';
      noteComposer.style.top = Math.round(st.normalDocTop) + 'px';
      return;
    }
    var m = noteComposerSafeMetrics();
    noteComposer.classList.add('is-edge-pinned');
    noteComposer.style.left = Math.round(st.normalDocLeft - m.sx) + 'px';
    noteComposer.style.top = Math.round(st.pinned === 'top' ? m.safeTop : m.safeBottom - st.finalHeight) + 'px';
  }

  // Position the composer for its currently rendered height and the live
  // scroll offset. This is used while a growth/shrink animation is running:
  // the height is animated by WAAPI, while the choice between normal
  // document positioning, top pinning and bottom pinning is re-evaluated
  // every frame. Scrolling the page mid-animation therefore transitions
  // continuously between "moves with the text" and "stuck to the safe line"
  // instead of waiting for the animation to finish and then teleporting.
  function noteComposerPlaceAtLiveHeight() {
    var st = noteComposerState;
    if (!st || !noteComposerOpen || noteComposer.hidden) return;
    var m = noteComposerSafeMetrics();
    var hv = parseFloat(window.getComputedStyle(noteComposer).height);
    if (!isFinite(hv) || hv <= 0) hv = st.finalHeight;
    var normalTopVp = st.normalDocTop - m.sy;
    var edge = null;
    var topVp;
    if (normalTopVp < m.safeTop - 0.5) {
      edge = 'top';
      topVp = m.safeTop;
    } else if (normalTopVp + hv > m.safeBottom + 0.5) {
      edge = 'bottom';
      topVp = m.safeBottom - hv;
    } else {
      topVp = normalTopVp;
    }
    st.pinned = edge;
    noteComposer.classList.toggle('is-edge-pinned', !!edge);
    if (edge) {
      noteComposer.style.left = Math.round(st.normalDocLeft - m.sx) + 'px';
      noteComposer.style.top = topVp.toFixed(2) + 'px';
    } else {
      noteComposer.style.left = Math.round(st.normalDocLeft) + 'px';
      noteComposer.style.top = st.normalDocTop + 'px';
    }
  }

  function updateNoteComposerPin() {
    var st = noteComposerState;
    if (!noteComposerOpen || !st || noteComposer.hidden) return;
    if (noteComposerExpandAnim || noteComposer.classList.contains('is-closing')) return;
    var m = noteComposerSafeMetrics();
    var topVp = st.normalDocTop - m.sy;
    var edge = null;
    if (topVp < m.safeTop - 0.5) edge = 'top';
    else if (topVp + st.finalHeight > m.safeBottom + 0.5) edge = 'bottom';
    var oldEdge = st.pinned;
    if (oldEdge !== edge) {
      if (!edge && oldEdge) noteComposer.classList.add('is-edge-releasing');
      if (edge) noteComposer.classList.remove('is-edge-releasing');
      st.pinned = edge;
      applyNoteComposerPinnedPosition();
      if (!edge && oldEdge) {
        window.requestAnimationFrame(function () {
          if (noteComposerState && !noteComposerState.pinned) noteComposer.classList.remove('is-edge-releasing');
        });
      }
    }
  }

  function refreshNoteFloatingLayout() {
    if (noteComposerReturn) finishNoteComposerReturn(noteComposerReturn);
    if (noteMenuState && !highlightMenu.hidden
        && !highlightMenu.classList.contains('is-closing')
        && !highlightMenu.classList.contains('is-note-leaving')) {
      if (!noteMenuState.mark || !noteMenuState.mark.isConnected) closeHighlightMenu(true);
      else {
        var liveMenuMark = findReadingMark(noteMenuState.hid) || noteMenuState.mark;
        noteMenuState.mark = liveMenuMark;
        highlightMenu._pinned = null;
        highlightMenu.classList.remove('is-edge-pinned', 'is-edge-releasing');
        setLocateButtonShown(highlightLocateButton, false);
        highlightLocateButton._direction = null;
        highlightLocateButton.classList.remove('is-locate-entering');
        highlightMenu._w = 0;
        highlightMenu._h = 0;
        placeHighlightMenu(noteMenuState.hid);
        highlightMenu._w = highlightMenu.offsetWidth;
        highlightMenu._h = highlightMenu.offsetHeight;
        updateHighlightMenuPin();
      }
    }
    if (noteComposerOpen && noteComposerState) {
      if (!noteComposerState.mark || !noteComposerState.mark.isConnected) finishNoteComposer(false, false);
      else {
        cancelNoteComposerAnimations();
        noteComposer.classList.remove('is-box-morphing');
        noteComposerApplyStaticLayout(noteDraft, true);
        updateNoteComposerPin();
      }
    }
  }

  function resetHighlightMenuFloat() {
    highlightMenu._pinned = null;
    highlightMenu.classList.remove('is-edge-pinned', 'is-edge-releasing');
    highlightMenu.classList.remove('is-note-resizing');
    if (highlightMenu._edgeReleaseTimer) { window.clearTimeout(highlightMenu._edgeReleaseTimer); highlightMenu._edgeReleaseTimer = 0; }
    if (highlightMenu._noteResizeTimer) { window.clearTimeout(highlightMenu._noteResizeTimer); highlightMenu._noteResizeTimer = 0; }
    setLocateButtonShown(highlightLocateButton, false);
    highlightLocateButton._direction = null;
    highlightLocateButton.classList.remove('is-locate-entering');
  }

  function closeHighlightMenu(immediate) {
    if (noteComposerReturn) finishNoteComposerReturn(noteComposerReturn);
    if (noteMenuHideTimer) { clearTimeout(noteMenuHideTimer); noteMenuHideTimer = 0; }
    resetNoteRemoveState();
    noteMenuState = null;
    highlightMenu.classList.remove('is-entering', 'is-note-leaving');
    if (highlightMenu.hidden) {
      highlightMenu.classList.remove('is-closing');
      resetHighlightMenuFloat();
      return;
    }
    if (immediate || noteMotionOff()) {
      highlightMenu.hidden = true;
      highlightMenu.classList.remove('is-closing');
      resetHighlightMenuFloat();
      return;
    }
    if (highlightMenu.classList.contains('is-closing')) return;
    highlightMenu.classList.add('is-closing');
    noteMenuHideTimer = window.setTimeout(function () {
      noteMenuHideTimer = 0;
      if (!highlightMenu.classList.contains('is-closing')) return;
      highlightMenu.hidden = true;
      highlightMenu.classList.remove('is-closing');
      resetHighlightMenuFloat();
      highlightMenu._w = 0;
      highlightMenu._h = 0;
    }, 230);
  }

  function dismissHighlightMenuForNote(immediate) {
    if (noteMenuHideTimer) { clearTimeout(noteMenuHideTimer); noteMenuHideTimer = 0; }
    resetNoteRemoveState();
    noteMenuState = null;
    highlightMenu.classList.remove('is-entering', 'is-closing');
    if (highlightMenu.hidden) return;
    if (immediate || noteMotionOff()) {
      highlightMenu.hidden = true;
      highlightMenu.classList.remove('is-note-leaving');
      resetHighlightMenuFloat();
      return;
    }
    highlightMenu.classList.add('is-note-leaving');
    noteMenuHideTimer = window.setTimeout(function () {
      noteMenuHideTimer = 0;
      if (!highlightMenu.classList.contains('is-note-leaving')) return;
      highlightMenu.hidden = true;
      highlightMenu.classList.remove('is-note-leaving');
      resetHighlightMenuFloat();
    }, 175);
  }

  function hideHighlightMenuForConfirm() {
    if (noteMenuHideTimer) { clearTimeout(noteMenuHideTimer); noteMenuHideTimer = 0; }
    resetNoteRemoveState();
    noteMenuState = null;
    highlightMenu.hidden = true;
    highlightMenu.classList.remove('is-entering', 'is-closing', 'is-note-leaving');
    resetHighlightMenuFloat();
  }

  function openHighlightMenu(hid, mark, focusMenu, mirror) {
    if (!mark || !mark.isConnected || !readingHighlightGroup(hid).length) return;
    if (noteMenuState && noteMenuState.hid === hid) {
      closeHighlightMenu(false);
      return;
    }
    cancelHoverPreview();
    hideNotePreview();
    hideSelectionMenu();
    hideInputMenu();
    var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
    if (!range) {
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
    }
    if (noteMenuHideTimer) { clearTimeout(noteMenuHideTimer); noteMenuHideTimer = 0; }
    highlightMenu.classList.remove('is-closing', 'is-note-leaving');
    updateNoteMenuButton(hid);
    highlightCancelButton.setAttribute('aria-pressed', 'true');
    noteMenuState = {hid: hid, mark: mark};
    highlightMenu.hidden = false;
    highlightMenu._pinned = null;
    highlightMenu.classList.remove('is-edge-pinned', 'is-edge-releasing');
    setLocateButtonShown(highlightLocateButton, false);
    highlightLocateButton._direction = null;
    highlightLocateButton.classList.remove('is-locate-entering');
    highlightMenu._w = 0;
    highlightMenu._h = 0;
    highlightMenu.classList.add('is-repositioning');
    if (mirror) {
      // Hand-over from the selection toolbar: take the rect it is occupying
      // right now, in the same frame, and do not replay the entrance spring.
      var msx = window.scrollX || window.pageXOffset || 0;
      var msy = window.scrollY || window.pageYOffset || 0;
      highlightMenu.style.left = Math.round(mirror.left + msx) + 'px';
      highlightMenu.style.top = Math.round(mirror.top + msy) + 'px';
      highlightMenu._normalDocTop = mirror.top + msy;
      highlightMenu._normalDocLeft = mirror.left + msx;
    } else {
      placeHighlightMenu(hid);
    }
    highlightMenu._w = highlightMenu.offsetWidth;
    highlightMenu._h = highlightMenu.offsetHeight;
    updateHighlightMenuPin();
    void highlightMenu.offsetWidth;
    highlightMenu.classList.remove('is-repositioning', 'is-entering');
    if (!mirror) {
      void highlightMenu.offsetWidth;
      highlightMenu.classList.add('is-entering');
    }
    if (focusMenu) {
      var first = highlightMenu.querySelector('button:not([hidden])');
      if (first) try { first.focus({preventScroll: true}); } catch (e) { first.focus(); }
    }
  }

  function cancelHighlightGroup(hid) {
    // Let the reading toolbar play its .2s exit while the highlight itself
    // disappears. Clearing noteMenuState first also lets a new click during
    // the exit reopen the menu cleanly.
    highlightCancelButton.setAttribute('aria-pressed', 'false');
    closeHighlightMenu(false);
    readingHighlights = readingHighlights.filter(function (item) { return item.hid !== hid; });
    pruneReadingNotes(readingHighlights);
    persistReadingState();
    renderReadingHighlights();
    cancelHoverPreview();
    hideNotePreview();
  }

  function setNoteStatus(state) {
    var failed = state === 'error';
    noteSaveStatus.textContent = failed ? noteText.saveFailed : '';
    noteSaveStatus.classList.toggle('is-error', failed);
    noteEditorFoot.hidden = !failed;
  }

  function beginNote(hid) {
    if (noteSaveTimer) { clearTimeout(noteSaveTimer); noteSaveTimer = 0; }
    activeNoteHid = hid;
    noteDraft = readingNotes[hid] || '';
    noteSaveFailed = false;
    noteComposerInput.value = noteDraft;
    noteEditorInput.value = noteDraft;
    setNoteStatus('idle');
  }

  function updateReadingNoteMarks(hid) {
    var marks = document.querySelectorAll('mark.reading-highlight');
    var noted = hasReadingNote(hid);
    for (var i = 0; i < marks.length; i++) {
      if (marks[i].getAttribute('data-highlight-id') !== hid) continue;
      marks[i].classList.toggle('has-note', noted);
      if (noted) marks[i].setAttribute('data-note', 'true');
      else marks[i].removeAttribute('data-note');
    }
  }

  function saveCurrentNote() {
    if (noteEditorOpen && noteEditorState && noteEditorState.rows) return saveNoteEditorRows();
    if (noteSaveTimer) { clearTimeout(noteSaveTimer); noteSaveTimer = 0; }
    if (!activeNoteHid) return true;
    var hid = activeNoteHid;
    if (!readingHighlightGroup(hid).length) {
      noteSaveFailed = true;
      setNoteStatus('error');
      return false;
    }
    var value = noteDraft.replace(/\r\n?/g, '\n');
    if (value.trim()) readingNotes[hid] = value;
    else delete readingNotes[hid];
    var ok = persistReadingState();
    noteSaveFailed = !ok;
    updateReadingNoteMarks(hid);
    setNoteStatus(ok ? 'idle' : 'error');
    return ok;
  }

  function onNoteInput(value, source) {
    noteDraft = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
    if (source !== noteComposerInput && noteComposerInput.value !== noteDraft) noteComposerInput.value = noteDraft;
    if (source !== noteEditorInput && noteEditorInput.value !== noteDraft) noteEditorInput.value = noteDraft;
    if (!activeNoteHid) return;
    setNoteStatus('idle');
    if (noteSaveTimer) clearTimeout(noteSaveTimer);
    noteSaveTimer = window.setTimeout(function () {
      noteSaveTimer = 0;
      saveCurrentNote();
    }, NOTE_SAVE_DELAY);
  }

  function focusNoteInput(el, caret) {
    try { el.focus({preventScroll: true}); } catch (e) { try { el.focus(); } catch (e2) {} }
    try {
      var len = el.value.length;
      var at = (typeof caret === 'number' && isFinite(caret)) ? Math.max(0, Math.min(len, caret)) : len;
      el.setSelectionRange(at, at);
    } catch (e) {}
  }

  function noteRootSize() {
    return parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 18;
  }

  function noteComposerMaxWidth() {
    var vm = noteViewport();
    return Math.min(30 * noteRootSize(), Math.max(0, vm.width - 16));
  }

  function noteComposerMinWidth() {
    return Math.min(11 * noteRootSize(), noteComposerMaxWidth());
  }

  function noteComposerMeasureText(text) {
    var cs = window.getComputedStyle(noteComposerInput);
    noteWidthMirror.style.whiteSpace = 'pre';
    noteWidthMirror.style.overflowWrap = '';
    noteWidthMirror.style.wordBreak = '';
    noteWidthMirror.style.lineHeight = '';
    noteWidthMirror.style.width = '';
    noteWidthMirror.style.fontFamily = cs.fontFamily;
    noteWidthMirror.style.fontSize = cs.fontSize;
    noteWidthMirror.style.fontWeight = cs.fontWeight;
    noteWidthMirror.style.fontStyle = cs.fontStyle;
    noteWidthMirror.style.fontStretch = cs.fontStretch;
    noteWidthMirror.style.letterSpacing = cs.letterSpacing;
    noteWidthMirror.style.wordSpacing = cs.wordSpacing;
    noteWidthMirror.style.textTransform = cs.textTransform;
    noteWidthMirror.textContent = text && text.length ? text : ' ';
    return noteWidthMirror.getBoundingClientRect().width;
  }

  function noteComposerChromeWidth() {
    var cs = window.getComputedStyle(noteComposer);
    var ics = window.getComputedStyle(noteComposerInner);
    var ins = window.getComputedStyle(noteComposerInput);
    var bw = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    var ip = (parseFloat(ics.paddingLeft) || 0) + (parseFloat(ics.paddingRight) || 0);
    // Compact and wrapped states use the exact same horizontal paddings, so
    // the characters that fit on the first line do not change when wrapping
    // starts. The larger right padding balances the visual gap after the icon;
    // the scrollbar is an overlay inside that padding, not an extra gutter.
    var inp = (parseFloat(ins.paddingLeft) || 0) + (parseFloat(ins.paddingRight) || 0);
    return bw + ip + inp;
  }

  function noteComposerWidthFor(text) {
    var maxW = noteComposerMaxWidth();
    var minW = noteComposerMinWidth();
    var textW = text ? noteComposerMeasureText(text) : 0;
    var required = noteComposerChromeWidth() + textW;
    // Fractional text widths sit exactly on the wrap boundary: the measured
    // line can equal the content box to within rounding and still break its
    // last glyph onto an extra line unless the card carries a sub-pixel of
    // slack. A trailing space or closing punctuation used to supply that
    // slack accidentally; a full pixel is added deliberately so a line that fits
    // horizontally never adds a phantom vertical line.
    return {required: required, width: Math.max(minW, Math.min(maxW, required + 1))};
  }

  function noteComposerCompactHeight() {
    var fs = parseFloat(window.getComputedStyle(noteComposer).fontSize) || 14.76;
    return 2.2 * fs;
  }

  function noteComposerIsMultiline(text, widthInfo) {
    var maxW = noteComposerMaxWidth();
    return text.indexOf('\n') >= 0 || widthInfo.required > maxW + 0.1;
  }

  function noteComposerMaxHeightForTop(top) {
    var vm = noteViewport();
    var rootSize = noteRootSize();
    var fs = parseFloat(window.getComputedStyle(noteComposer).fontSize) || 14.76;
    var limit = Math.min(24 * rootSize, Math.round(vm.height - 64));
    if (typeof top === 'number' && isFinite(top)) {
      var room = vm.top + vm.height - 10 - top;
      if (room > 0) limit = Math.min(limit, room);
    }
    return Math.max(2.2 * fs, Math.floor(limit));
  }

  // Height of the wrapped text at the full card width. The textarea's padding
  // and line-height are deliberately identical to the compact pill so that
  // the first line and the icon keep their screen positions during the morph.
  function noteComposerMultilineMetrics(text, cardWidth) {
    // Measure wrapped height in an off-screen textarea that copies the real
    // input's wrapping properties. The real input may currently be mid-way
    // through a width animation, and the old span mirror could wrap a line
    // differently from a textarea; a real textarea clone at the target width
    // gives the exact rendered line count, including trailing empty lines.
    var targetW = cardWidth || noteComposerMaxWidth();
    var ncs = window.getComputedStyle(noteComposer);
    var ncBorderH = (parseFloat(ncs.borderLeftWidth) || 0) + (parseFloat(ncs.borderRightWidth) || 0);
    var ncBorderV = (parseFloat(ncs.borderTopWidth) || 0) + (parseFloat(ncs.borderBottomWidth) || 0);
    var cs = window.getComputedStyle(noteComposerInput);
    var ics = window.getComputedStyle(noteComposerInner);
    var innerPad = (parseFloat(ics.paddingLeft) || 0) + (parseFloat(ics.paddingRight) || 0);
    var padH = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var width = Math.max(40, targetW - ncBorderH - innerPad);
    var ms = noteHeightMirror.style;
    ms.boxSizing = 'border-box';
    ms.padding = cs.padding;
    ms.border = '0';
    ms.fontFamily = cs.fontFamily;
    ms.fontSize = cs.fontSize;
    ms.fontWeight = cs.fontWeight;
    ms.fontStyle = cs.fontStyle;
    ms.fontStretch = cs.fontStretch;
    ms.letterSpacing = cs.letterSpacing;
    ms.wordSpacing = cs.wordSpacing;
    ms.textTransform = cs.textTransform;
    ms.lineHeight = cs.lineHeight;
    ms.whiteSpace = cs.whiteSpace;
    ms.overflowWrap = cs.overflowWrap;
    ms.wordBreak = cs.wordBreak;
    ms.tabSize = cs.tabSize;
    ms.width = width + 'px';
    ms.height = '1px';
    noteHeightMirror.value = text || '';
    var measured = noteHeightMirror.scrollHeight;
    // scrollHeight is rounded to whole pixels. Recover the rendered line count
    // and rebuild the exact border-box height (two card borders included), so
    // a 4-line card is 110px rather than rounding up to 111px.
    var lineHeight = parseFloat(cs.lineHeight) || ((parseFloat(cs.fontSize) || 14.76) * 1.75);
    var lines = Math.max(1, Math.round((measured - padV) / lineHeight));
    var fullHeight = Math.ceil(lines * lineHeight + padV + ncBorderV);
    return {fullHeight: fullHeight, textHeight: lines * lineHeight, padV: padV, contentWidth: width - padH};
  }

  function animateComposerBox(fromRect, geom) {
    if (!fromRect || !geom) return null;
    noteComposer.classList.add('is-box-morphing');
    noteComposer.style.left = Math.round(geom.leftCenter) + 'px';
    noteComposer.style.top = Math.round(geom.top) + 'px';
    noteComposer.style.width = geom.width + 'px';
    noteComposer.style.height = geom.height + 'px';
    if (noteMotionOff() || !noteComposer.animate) {
      noteComposer.classList.remove('is-box-morphing');
      return null;
    }
    var sx = window.scrollX || window.pageXOffset || 0;
    var sy = window.scrollY || window.pageYOffset || 0;
    var fromLeft = fromRect.left + fromRect.width / 2 + sx;
    var fromTop = fromRect.top + sy;
    var fromRadius = Math.min(999, fromRect.height / 2);
    var frames = NOTE_SPRING_STOPS.map(function (stop) {
      var p = stop[1];
      var q = Math.min(1, p);
      return {
        offset: stop[0] / 100,
        left: (fromLeft + (geom.leftCenter - fromLeft) * p).toFixed(2) + 'px',
        top: (fromTop + (geom.top - fromTop) * p).toFixed(2) + 'px',
        width: (fromRect.width + (geom.width - fromRect.width) * p).toFixed(2) + 'px',
        height: (fromRect.height + (geom.height - fromRect.height) * p).toFixed(2) + 'px',
        borderRadius: (fromRadius + (18 - fromRadius) * q).toFixed(1) + 'px'
      };
    });
    var anim = noteComposer.animate(frames, {duration: 440, easing: 'linear'});
    noteComposerExpandAnim = anim;
    anim.onfinish = function () {
      if (noteComposerExpandAnim === anim) noteComposerExpandAnim = null;
      noteComposer.classList.remove('is-box-morphing');
      if (noteComposerState && noteComposerState.scrollable) noteComposer.classList.add('is-scrollbar-ready');
      refreshNoteComposerScrollbar();
      if (noteComposerOpen) updateNoteComposerPin();
    };
    anim.oncancel = function () {
      if (noteComposerExpandAnim === anim) noteComposerExpandAnim = null;
    };
    return anim;
  }

  function noteComposerApplyStaticLayout(text, reposition, anchor) {
    var st = noteComposerState;
    if (!st) return;
    var maxW = noteComposerMaxWidth();
    var widthInfo = noteComposerWidthFor(text);
    var multiline = noteComposerIsMultiline(text, widthInfo);
    noteComposer.classList.toggle('is-multiline', multiline);
    noteComposer.classList.remove('is-scrollable');
    var targetW, targetH, scrollable = false, metrics = null;
    if (multiline) {
      // Width follows the horizontal extent of the text (its widest line)
      // regardless of how many lines it has; height then follows from wrapping
      // at that width. Adding a line therefore changes height only, while a
      // longer line still widens the card up to the 30rem maximum.
      targetW = widthInfo.width;
      metrics = noteComposerMultilineMetrics(text, targetW);
      var absMax = noteComposerMaxHeightForTop(null);
      targetH = Math.min(absMax, metrics.fullHeight);
      scrollable = metrics.fullHeight > absMax + 0.5;
      noteComposerInput.style.height = Math.max(0, targetH - 2) + 'px';
    } else {
      targetW = widthInfo.width;
      targetH = noteComposerCompactHeight();
      noteComposerInput.style.height = '';
    }
    noteComposer.style.width = targetW + 'px';
    noteComposer.style.height = targetH + 'px';
    noteComposer.classList.toggle('is-scrollable', scrollable);
    if (reposition) {
      var anchorDoc = null;
      if (anchor && isFinite(anchor.centerX) && isFinite(anchor.top)) {
        var vm = noteViewport();
        var sx = window.scrollX || window.pageXOffset || 0;
        var sy = window.scrollY || window.pageYOffset || 0;
        var half = targetW / 2;
        var center = Math.min(vm.left + vm.width - 8 - half, Math.max(vm.left + 8 + half, anchor.centerX));
        var topVp = Math.max(vm.top + 8, anchor.top);
        anchorDoc = {center: center + sx, top: topVp + sy, half: half};
        st.anchorDoc = anchorDoc;
      } else if (st.anchorDoc) {
        anchorDoc = st.anchorDoc;
      }
      if (anchorDoc) {
        noteComposer.style.left = Math.round(anchorDoc.center) + 'px';
        noteComposer.style.top = Math.round(anchorDoc.top) + 'px';
        if (multiline) {
          var anchorTop = anchorDoc.top - (window.scrollY || window.pageYOffset || 0);
          var available = noteComposerMaxHeightForTop(anchorTop);
          if (targetH > available + 0.5) {
            targetH = available;
            scrollable = metrics.fullHeight > available + 0.5;
            noteComposer.style.height = targetH + 'px';
            noteComposerInput.style.height = Math.max(0, targetH - 2) + 'px';
            noteComposer.classList.toggle('is-scrollable', scrollable);
          }
        }
      } else {
        placeNoteComposer(st.mark, noteAnchorCenter(st.mark));
        if (multiline) {
          var top = (parseFloat(noteComposer.style.top) || 0) - (window.scrollY || window.pageYOffset || 0);
          var available = noteComposerMaxHeightForTop(top);
          if (targetH > available + 0.5) {
            targetH = available;
            scrollable = metrics.fullHeight > available + 0.5;
            noteComposer.style.height = targetH + 'px';
            noteComposerInput.style.height = Math.max(0, targetH - 2) + 'px';
            noteComposer.classList.toggle('is-scrollable', scrollable);
          }
        }
      }
      st.normalDocTop = parseFloat(noteComposer.style.top) || 0;
      st.normalDocLeft = parseFloat(noteComposer.style.left) || 0;
      st.pinned = null;
      noteComposer.classList.remove('is-edge-pinned', 'is-edge-releasing');
    }
    st.finalWidth = targetW;
    st.finalHeight = targetH;
    st.multiline = multiline;
    st.scrollable = scrollable;
    noteComposer.classList.toggle('is-scrollbar-ready', scrollable);
    if (multiline) noteComposerInput.scrollLeft = 0;
    refreshNoteComposerScrollbar();
  }

  // Fluid width/height morph used when the pill becomes the expanded card and
  // when a confirmation grows out of the card or selection toolbar that
  // opened it. Layout size changes rather than a squashed transform scale.
  function cancelNoteMorph(card) {
    if (!card) return;
    if (card._noteMorphTimer) {
      clearTimeout(card._noteMorphTimer);
      card._noteMorphTimer = 0;
    }
    if (card._noteMorphAnim) {
      var anim = card._noteMorphAnim;
      card._noteMorphAnim = null;
      try { anim.cancel(); } catch (e) {}
    }
    card.classList.remove('is-morphing');
    card.style.translate = '';
    card.style.width = '';
    card.style.height = '';
  }

  function startNoteMorph(card, fromRect) {
    if (!card || !fromRect || noteMotionOff() || !card.animate) return null;
    var finalRect = card.getBoundingClientRect();
    if (!finalRect.width || !finalRect.height || !fromRect.width || !fromRect.height) return null;
    var fromW = Math.max(1, fromRect.width);
    var fromH = Math.max(1, fromRect.height);
    var dx = (fromRect.left + fromRect.width / 2) - (finalRect.left + finalRect.width / 2);
    var dy = (fromRect.top + fromRect.height / 2) - (finalRect.top + finalRect.height / 2);
    var frames = NOTE_SPRING_STOPS.map(function (stop) {
      var p = stop[1];
      return {
        offset: stop[0] / 100,
        width: Math.max(1, fromW + (finalRect.width - fromW) * p).toFixed(2) + 'px',
        height: Math.max(1, fromH + (finalRect.height - fromH) * p).toFixed(2) + 'px',
        translate: (dx * (1 - p)).toFixed(2) + 'px ' + (dy * (1 - p)).toFixed(2) + 'px'
      };
    });
    card.classList.add('is-morphing');
    var anim = card.animate(frames, {duration: 440, easing: 'linear'});
    card._noteMorphAnim = anim;
    card._noteMorphTimer = window.setTimeout(function () {
      card._noteMorphTimer = 0;
      if (card._noteMorphAnim === anim) card.classList.remove('is-morphing');
    }, 170);
    anim.onfinish = function () {
      if (card._noteMorphAnim === anim) card._noteMorphAnim = null;
      if (card._noteMorphTimer) {
        clearTimeout(card._noteMorphTimer);
        card._noteMorphTimer = 0;
      }
      card.classList.remove('is-morphing');
      card.style.translate = '';
      card.style.width = '';
      card.style.height = '';
    };
    anim.oncancel = function () {
      if (card._noteMorphTimer) {
        clearTimeout(card._noteMorphTimer);
        card._noteMorphTimer = 0;
      }
      if (card._noteMorphAnim === anim) card._noteMorphAnim = null;
    };
    return anim;
  }

  function cancelNoteComposerAnimations() {
    if (noteComposerWidthSettleTimer) { clearTimeout(noteComposerWidthSettleTimer); noteComposerWidthSettleTimer = 0; }
    removeNoteOpenGhost();
    if (noteComposerWidthAnimation) {
      var a = noteComposerWidthAnimation;
      noteComposerWidthAnimation = null;
      try { a.cancel(); } catch (e) {}
    }
    if (noteComposerContentAnimation) {
      var b = noteComposerContentAnimation;
      noteComposerContentAnimation = null;
      try { b.cancel(); } catch (e) {}
    }
    if (noteComposerExpandAnim) {
      if (noteComposerPositionRaf) { cancelAnimationFrame(noteComposerPositionRaf); noteComposerPositionRaf = 0; }
      var c = noteComposerExpandAnim;
      noteComposerExpandAnim = null;
      try { c.cancel(); } catch (e) {}
    }
    resetNoteComposerInnerMorph();
    noteComposer.classList.remove('is-box-morphing');
    noteComposerInner.style.opacity = '';
    noteComposerInner.style.visibility = '';
  }

  function resetNoteComposerInnerMorph() {
    if (noteComposerInnerAnim) {
      var ia = noteComposerInnerAnim;
      noteComposerInnerAnim = null;
      try { ia.cancel(); } catch (e) {}
    }
    noteComposerInner.style.width = '';
    noteComposerInner.style.flex = '';
    noteComposerInner.style.minWidth = '';
    noteComposerInner.style.transform = '';
    noteComposerInner.style.transformOrigin = '';
  }

  function removeNoteOpenGhost() {
    if (noteOpenGhostColorRaf) {
      cancelAnimationFrame(noteOpenGhostColorRaf);
      noteOpenGhostColorRaf = 0;
    }
    if (noteOpenGhostAnim) {
      var ga = noteOpenGhostAnim;
      noteOpenGhostAnim = null;
      try { ga.cancel(); } catch (e) {}
    }
    if (noteOpenGhost && noteOpenGhost.parentNode) noteOpenGhost.parentNode.removeChild(noteOpenGhost);
    noteOpenGhost = null;
  }

  function springProgressAt(offset) {
    var prev = NOTE_SPRING_STOPS[0];
    for (var i = 1; i < NOTE_SPRING_STOPS.length; i++) {
      var stop = NOTE_SPRING_STOPS[i];
      var a = prev[0] / 100, b = stop[0] / 100;
      if (b >= offset - 0.00001) {
        var t = b > a ? (offset - a) / (b - a) : 0;
        return prev[1] + (stop[1] - prev[1]) * Math.min(1, Math.max(0, t));
      }
      prev = stop;
    }
    return 1;
  }

  function showNoteOpenGhost(seed, finalInfo, continuous) {
    removeNoteOpenGhost();
    if (!seed || !finalInfo) return;
    var ghost = document.createElement('div');
    ghost.className = 'note-open-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.textContent = seed.text;
    var s = ghost.style;
    s.position = 'fixed';
    s.boxSizing = 'border-box';
    s.left = seed.rect.left + 'px';
    s.top = seed.rect.top + 'px';
    s.width = seed.rect.width + 'px';
    s.height = seed.rect.height + 'px';
    s.overflow = 'hidden';
    s.whiteSpace = 'nowrap';
    s.textOverflow = 'clip';
    s.pointerEvents = 'none';
    s.zIndex = '97';
    s.fontFamily = seed.fontFamily;
    s.fontSize = seed.fontSize;
    s.fontWeight = seed.fontWeight;
    s.fontStyle = seed.fontStyle;
    s.letterSpacing = seed.letterSpacing;
    s.lineHeight = seed.lineHeight;
    // Use the textarea's current computed colour from the first painted frame
    // (it knows whether the composer is under the pointer). The preview seed
    // colour is only a fallback.
    s.color = (window.getComputedStyle ? getComputedStyle(noteComposerInput).color : '') || seed.color;
    document.body.appendChild(ghost);
    noteOpenGhost = ghost;
    // The preview capsule's hover accent belongs to the pointer, not to the
    // ghost. Follow the real textarea's computed colour (which already
    // implements the .note-composer hover rule and its .22s colour return)
    // so moving the pointer away clears the visible text immediately through
    // the same hover transition as the final editor text.
    var syncGhostColor = function () {
      if (noteOpenGhost !== ghost) return;
      ghost.style.color = getComputedStyle(noteComposerInput).color;
      noteOpenGhostColorRaf = window.requestAnimationFrame(syncGhostColor);
    };
    if (noteOpenGhostColorRaf) cancelAnimationFrame(noteOpenGhostColorRaf);
    noteOpenGhostColorRaf = window.requestAnimationFrame(syncGhostColor);
    var startLeft = seed.rect.left, startTop = seed.rect.top, startWidth = seed.rect.width;
    var ghostLine = parseFloat(seed.lineHeight) || seed.rect.height;
    var frames;
    if (continuous) {
      // Single-line notes: the preview text and the editor text share the same
      // font, size and colour. The same visible text widens straight into the
      // textarea's content box and clips at its right edge; the preview
      // ellipsis leaves with the pencil icon when the input card covers the
      // capsule, and more characters are uncovered as the box widens. It never
      // fades to nothing: at the end the ghost occupies exactly the textarea's
      // line box and is replaced by it.
      frames = NOTE_SPRING_STOPS.map(function (stop) {
        var p = stop[1];
        return {
          offset: stop[0] / 100,
          left: (startLeft + (finalInfo.left - startLeft) * p).toFixed(2) + 'px',
          top: (startTop + (finalInfo.top - startTop) * p).toFixed(2) + 'px',
          width: (startWidth + (finalInfo.width - startWidth) * p).toFixed(2) + 'px',
          height: (seed.rect.height + (finalInfo.lineHeight - seed.rect.height) * p).toFixed(2) + 'px',
          lineHeight: (ghostLine + (finalInfo.lineHeight - ghostLine) * p).toFixed(2) + 'px'
        };
      });
    } else {
      // Multi-line editor cards: the preview line fades out while the wrapped
      // editor text fades in over the same window, so the visible text never
      // dips to an empty card between the two layers.
      var endTop = finalInfo.top + Math.max(0, (finalInfo.lineHeight - ghostLine) / 2);
      var offsets = NOTE_SPRING_STOPS.map(function (stop) { return stop[0] / 100; })
        .concat([.42, .62]).sort(function (a, b) { return a - b; })
        .filter(function (v, i, arr) { return i === 0 || Math.abs(v - arr[i - 1]) > 0.0001; });
      frames = offsets.map(function (u) {
        var p = springProgressAt(u);
        var opacity = u <= .42 ? 1 : u >= .62 ? 0 : 1 - (u - .42) / (.62 - .42);
        return {
          offset: u,
          left: (startLeft + (finalInfo.left - startLeft) * p).toFixed(2) + 'px',
          top: (startTop + (endTop - startTop) * p).toFixed(2) + 'px',
          width: (startWidth + (finalInfo.width - startWidth) * p).toFixed(2) + 'px',
          opacity: opacity
        };
      });
    }
    if (!ghost.animate) return;
    var anim = ghost.animate(frames, {duration: 440, easing: 'linear', fill: 'both'});
    noteOpenGhostAnim = anim;
    anim.onfinish = function () {
      if (noteOpenGhostAnim !== anim) return;
      noteOpenGhostAnim = null;
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      if (noteOpenGhost === ghost) noteOpenGhost = null;
    };
    anim.oncancel = function () {
      if (noteOpenGhostAnim !== anim) return;
      noteOpenGhostAnim = null;
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      if (noteOpenGhost === ghost) noteOpenGhost = null;
    };
  }

  function openNoteComposer(hid, mark, startWidth, animate, fromCenter, fromRect, previewSeed) {
    if (noteComposerReturn) finishNoteComposerReturn(noteComposerReturn);
    noteComposerReturnPointer = null;
    if ((!mark || !mark.isConnected) && hid) mark = findReadingMark(hid);
    if (!mark || !mark.isConnected) return;
    cancelHoverPreview();
    hideNotePreview();
    hideSelectionMenu();
    hideInputMenu();
    if (noteComposerHideTimer) { clearTimeout(noteComposerHideTimer); noteComposerHideTimer = 0; }
    cancelNoteComposerAnimations();
    beginNote(hid);
    noteComposerOpen = true;
    noteComposer.hidden = true;
    noteComposer.classList.remove('is-closing', 'is-entering', 'is-pressing', 'is-field-pressing', 'is-expand-pressing', 'is-releasing', 'is-press-outside', 'is-expanded', 'is-multiline', 'is-scrollable', 'is-scrollbar-ready', 'is-box-morphing', 'is-edge-pinned', 'is-edge-releasing');
    noteComposer.style.width = '';
    noteComposer.style.height = '';
    noteComposer.style.left = '';
    noteComposer.style.top = '';
    noteComposer.style.translate = '';
    noteComposerInput.style.height = '';
    noteScrollDrag = null;
    if (noteScrollPress) noteScrollPress.reset();
    noteComposerScrollThumb.classList.remove('is-dragging', 'is-pressing', 'is-releasing');
    noteComposerScrollThumb.style.height = '';
    noteComposerScrollThumb.style.translate = '';
    noteComposer.hidden = false;
    noteComposerState = {hid: hid, mark: mark, finalWidth: 0, finalHeight: 0, multiline: false, scrollable: false, normalDocTop: 0, normalDocLeft: 0, pinned: null, anchorDoc: null, growthPending: false};
    var openAnchor = (fromRect && isFinite(fromRect.left) && isFinite(fromRect.top))
      ? {centerX: fromRect.left + fromRect.width / 2, top: fromRect.top} : null;
    // Reading the final text origin must not see the styles still settling
    // from the hidden state's transition; disable those transitions while
    // measuring the seed-to-body handoff.
    if (previewSeed && animate && !noteMotionOff() && noteComposer.animate) noteComposer.classList.add('is-box-morphing');
    noteComposerApplyStaticLayout(noteDraft, true, openAnchor);
    var st = noteComposerState;
    var finalWidth = st.finalWidth;
    var finalHeight = st.finalHeight;
    var previewGhostInfo = null;
    if (previewSeed) {
      var ghostInputRect = noteComposerInput.getBoundingClientRect();
      var ghostInputStyle = getComputedStyle(noteComposerInput);
      var gPadL = parseFloat(ghostInputStyle.paddingLeft) || 0;
      var gPadR = parseFloat(ghostInputStyle.paddingRight) || 0;
      var gPadT = parseFloat(ghostInputStyle.paddingTop) || 0;
      var gBorderL = parseFloat(ghostInputStyle.borderLeftWidth) || 0;
      var gBorderR = parseFloat(ghostInputStyle.borderRightWidth) || 0;
      var gBorderT = parseFloat(ghostInputStyle.borderTopWidth) || 0;
      previewGhostInfo = {
        left: ghostInputRect.left + gBorderL + gPadL - noteComposerInput.scrollLeft,
        top: ghostInputRect.top + gBorderT + gPadT - noteComposerInput.scrollTop,
        width: Math.max(20, ghostInputRect.width - gBorderL - gBorderR - gPadL - gPadR),
        lineHeight: parseFloat(ghostInputStyle.lineHeight) || 0
      };
    }
    var previewContinuous = !!(previewSeed && previewGhostInfo && !st.multiline);
    if (animate && !noteMotionOff() && noteComposer.animate) {
      // The clicked note card in the menu is the seed. Its own centre stays
      // fixed and its own pill stretches horizontally to both sides into the
      // editor; for an existing multi-line note it also gains height downward
      // from the same top edge. No separate card travels in from elsewhere.
      var seedWidth = Math.max(1, fromRect && fromRect.width > 0 ? fromRect.width : Math.min(finalWidth, finalHeight));
      var seedHeight = Math.max(1, fromRect && fromRect.height > 0 ? fromRect.height : finalHeight);
      // Start from the pill's actual half-height corner radius. Interpolating
      // from 999px kept the shape clamped as a capsule for nearly the whole
      // morph and then snapped its corners to 18px at the end; a real radius
      // lets the pill unfold smoothly into the rounded editor card instead.
      var startRadius = Math.min(999, seedHeight / 2);
      var endRadius = st.multiline ? 18 : 999;
      noteComposer.classList.add('is-box-morphing');
      if (st.scrollable) noteComposer.classList.remove('is-scrollbar-ready');
      noteComposer.style.width = seedWidth + 'px';
      noteComposer.style.height = seedHeight + 'px';
      // Keep the textarea focusable while the identical visible ghost covers
      // its text; hiding the text layer with visibility would drop keyboard
      // focus for the whole opening spring.
      if (previewContinuous) noteComposerInner.style.opacity = '0';
      if (previewSeed && previewGhostInfo) showNoteOpenGhost(previewSeed, previewGhostInfo, previewContinuous);
      var frames = NOTE_SPRING_STOPS.map(function (stop) {
        var p = stop[1];
        var q = Math.min(1, p);
        return {
          offset: stop[0] / 100,
          width: (seedWidth + (finalWidth - seedWidth) * p).toFixed(2) + 'px',
          height: (seedHeight + (finalHeight - seedHeight) * p).toFixed(2) + 'px',
          borderRadius: (startRadius + (endRadius - startRadius) * q).toFixed(2) + 'px'
        };
      });
      var widthAnim = noteComposer.animate(frames, {duration: 440, easing: 'linear', fill: 'both'});
      noteComposerWidthAnimation = widthAnim;
      widthAnim.onfinish = function () {
        var stillCurrent = noteComposerWidthAnimation === widthAnim;
        if (stillCurrent) {
          noteComposerWidthAnimation = null;
          removeNoteOpenGhost();
          noteComposerInner.style.opacity = '';
        }
        try { widthAnim.cancel(); } catch (e) {}
        if (!noteComposerOpen || noteComposerState !== st) return;
        noteComposer.classList.remove('is-box-morphing');
        noteComposer.style.width = finalWidth + 'px';
        noteComposer.style.height = finalHeight + 'px';
        if (st.scrollable) noteComposer.classList.add('is-scrollbar-ready');
        refreshNoteComposerScrollbar();
        updateNoteComposerPin();
        if (st.growthPending) {
          st.growthPending = false;
          updateNoteComposerGrowth();
        }
      };
      widthAnim.oncancel = function () {
        if (noteComposerWidthAnimation === widthAnim) {
          noteComposerWidthAnimation = null;
          removeNoteOpenGhost();
          noteComposerInner.style.opacity = '';
        }
      };
      if (noteComposerInner.animate && !previewContinuous) {
        // A single-line note with a preview is carried by its continuous
        // ghost; no opacity handoff is needed. Wrapped notes and empty cards
        // use the shared .42–.62 fade so there is never a blank middle frame.
        var contentInStart = .42;
        var contentInEnd = .62;
        var contentAnim = noteComposerInner.animate(
          [{opacity: 0, offset: 0}, {opacity: 0, offset: contentInStart}, {opacity: 1, offset: contentInEnd}, {opacity: 1, offset: 1}],
          {duration: 440, easing: 'linear', fill: 'both'}
        );
        noteComposerContentAnimation = contentAnim;
        contentAnim.onfinish = function () {
          if (noteComposerContentAnimation === contentAnim) noteComposerContentAnimation = null;
          noteComposerInner.style.opacity = '';
          try { contentAnim.cancel(); } catch (e) {}
        };
      }
    } else {
      noteComposerInner.style.opacity = '';
    }
    focusNoteInput(noteComposerInput);
    pageBackPush('note-composer', function () { finishNoteComposer(false, true); });
  }

  function updateNoteComposerGrowth(animate) {
    if (!noteComposerOpen || !noteComposerState || noteComposer.hidden) return;
    var st = noteComposerState;
    // Typing early must not cancel the seed-to-editor unfolding spring. Keep
    // the draft and caret live here, and let the opening animation's onfinish
    // handler fit the edited text once that first morph has landed.
    if (noteComposerWidthAnimation) {
      st.growthPending = true;
      // A typed edit takes precedence over the preview ghost: show the live
      // input immediately while the same opening shape spring keeps running.
      if (noteComposerInner.style.opacity === '0') {
        removeNoteOpenGhost();
        noteComposerInner.style.opacity = '';
      }
      return;
    }
    var text = noteDraft;
    var maxW = noteComposerMaxWidth();
    var widthInfo = noteComposerWidthFor(text);
    var wantMultiline = noteComposerIsMultiline(text, widthInfo);
    var prevRect = noteComposer.getBoundingClientRect();
    var prevMultiline = noteComposer.classList.contains('is-multiline');
    var prevTargetH = st.finalHeight;
    var prevTargetW = st.finalWidth;
    var activeBox = noteComposerExpandAnim;
    if (noteComposerWidthAnimation || noteComposerContentAnimation) cancelNoteComposerAnimations();
    if (wantMultiline !== prevMultiline) noteComposer.classList.toggle('is-multiline', wantMultiline);
    var targetW, targetH, scrollable = false;
    if (wantMultiline) {
      // Horizontal and vertical growth are independent. Width is always the
      // rendered width of the widest line (clamped to 11–30rem), so Enter adds
      // a line without changing width, while typing a longer line keeps
      // widening the card even after it already has two or more lines.
      targetW = widthInfo.width;
      var metrics = noteComposerMultilineMetrics(text, targetW);
      // Height is not capped to the room below the current top. The card may
      // grow down to the bottom safe line and then keep growing upward as a
      // bottom-pinned card, up to the full safe-area height; only beyond that
      // does it become scrollable.
      var roomForCard = noteComposerPinnedMaxHeight();
      targetH = Math.min(roomForCard, metrics.fullHeight);
      scrollable = metrics.fullHeight > roomForCard + 0.5;
    } else {
      targetW = widthInfo.width;
      targetH = noteComposerCompactHeight();
    }
    var modeChanged = wantMultiline !== prevMultiline;
    var targetChanged = modeChanged || Math.abs(targetH - prevTargetH) > 0.35 || Math.abs(targetW - prevTargetW) > 0.35;
    noteComposer.classList.toggle('is-scrollable', scrollable);
    if (!scrollable) noteComposer.classList.remove('is-scrollbar-ready');
    st.finalWidth = targetW;
    st.finalHeight = targetH;
    st.multiline = wantMultiline;
    st.scrollable = scrollable;
    if (activeBox) {
      if (!targetChanged) {
        // Same target: let the running spring finish untouched. Restarting it
        // on every keystroke made continuous typing slow and swallowed the
        // overshoot until the user paused.
        if (scrollable && !noteComposer.classList.contains('is-box-morphing')) noteComposer.classList.add('is-scrollbar-ready');
        refreshNoteComposerScrollbar();
        return;
      }
      noteComposerExpandAnim = null;
      if (noteComposerPositionRaf) { cancelAnimationFrame(noteComposerPositionRaf); noteComposerPositionRaf = 0; }
      try { activeBox.cancel(); } catch (e) {}
      resetNoteComposerInnerMorph();
      noteComposer.classList.remove('is-box-morphing');
    }
    if (!targetChanged) {
      if (wantMultiline) noteComposerInput.style.height = Math.max(0, targetH - 2) + 'px';
      noteComposer.style.width = targetW + 'px';
      noteComposer.style.height = targetH + 'px';
      if (st.pinned) applyNoteComposerPinnedPosition();
      noteComposer.classList.toggle('is-scrollbar-ready', scrollable);
      refreshNoteComposerScrollbar();
      return;
    }
    noteComposerInput.style.height = wantMultiline ? Math.max(0, targetH - 2) + 'px' : '';
    if (wantMultiline) noteComposerInput.scrollLeft = 0;
    // Pure width changes (single-line and multi-line alike) use the original
    // .24s cubic-bezier(.22,.8,.3,1) width transition. The first line break
    // (single → multiline) still performs the full .44s shape spring; once the
    // card is already multiline, further Enter/deletions retarget both height
    // and width with that same .24s ease-out, so holding Enter does not stack
    // up the lag of a freshly restarted .44s spring on every keystroke.
    var pureWidthCss = !modeChanged && Math.abs(targetH - prevTargetH) <= 0.35 && Math.abs(targetW - prevTargetW) > 0.35;
    if (pureWidthCss) {
      if (noteComposerWidthSettleTimer) { clearTimeout(noteComposerWidthSettleTimer); noteComposerWidthSettleTimer = 0; }
      resetNoteComposerInnerMorph();
    }
    var shouldSpring = animate !== false && !noteMotionOff() && !!noteComposer.animate && !pureWidthCss;
    var fastMultilineBox = shouldSpring && prevMultiline && wantMultiline;
    if (shouldSpring) {
      noteComposer.classList.add('is-box-morphing');
      noteComposer.classList.remove('is-scrollbar-ready');
      noteComposer.style.width = targetW + 'px';
      noteComposer.style.height = targetH + 'px';
      var fromW = prevRect.width;
      var fromH = prevRect.height;
      var fromRadius = prevMultiline ? 18 : Math.min(999, fromH / 2);
      var endRadius = wantMultiline ? 18 : Math.min(999, targetH / 2);
      var travelH = targetH - fromH;
      var travelW = targetW - fromW;
      // Keep the baked .44s shape curve, with a small absolute floor on the
      // vertical excursion so a one-line change visibly overshoots and settles.
      // A width-only change has no vertical excursion at all: without this
      // guard the 2.6px floor made an unchanged two-line card bounce 2.6px
      // taller after horizontal growth, which looked like an extra line.
      var heightChanging = Math.abs(travelH) > 0.35;
      var motionStops = fastMultilineBox ? NOTE_EASE_OUT_STOPS : NOTE_SPRING_STOPS;
      var motionDuration = fastMultilineBox ? 240 : 440;
      var bounce = !fastMultilineBox && heightChanging ? Math.max(0.02 * Math.abs(travelH), 2.6) : 0;
      var extraBounce = heightChanging ? Math.max(0, bounce - 0.02 * Math.abs(travelH)) : 0;
      // Single-line and multi-line width changes now share this exact spring:
      // old width -> target width -> outward overshoot -> settle.
      // A multiline textarea is laid out at the final target width from the
      // first frame and clipped by the currently animated card width. Its text
      // therefore never reflows/wraps or gets squashed during the width
      // spring, while the card itself keeps the complete, natural rebound.
      var innerTargetWidth = Math.max(10, targetW - 2);
      var useInnerFixed = wantMultiline && Math.abs(travelW) > 0.05;
      var noteComposerSpringFrame = function (offset, p) {
        var q = Math.min(1, p);
        var hv = fromH + travelH * p;
        if (p > 1) hv += (travelH >= 0 ? 1 : -1) * extraBounce * Math.min(1, (p - 1) / 0.02);
        var wv = fromW + (targetW - fromW) * p;
        return {
          offset: offset,
          width: wv.toFixed(2) + 'px',
          height: hv.toFixed(2) + 'px',
          borderRadius: (fromRadius + (endRadius - fromRadius) * q).toFixed(2) + 'px'
        };
      };
      var frames = motionStops.map(function (stop) {
        return noteComposerSpringFrame(stop[0] / 100, stop[1]);
      });
      // Width, height and radius are animated here. The top / left anchoring is
      // NOT baked into these frames: noteComposerPlaceAtLiveHeight() re-reads
      // the rendered height and the live scroll position on every animation
      // frame. That lets a growth animation started before a user scroll keep
      // moving between document coordinates, bottom pinning and top pinning
      // continuously while the page is being scrolled.
      var anim = noteComposer.animate(frames, {duration: motionDuration, easing: 'linear', fill: 'both'});
      noteComposerExpandAnim = anim;
      if (useInnerFixed) {
        noteComposerInner.style.width = innerTargetWidth + 'px';
        noteComposerInner.style.flex = '0 0 auto';
        noteComposerInner.style.minWidth = innerTargetWidth + 'px';
      }
      noteComposerPlaceAtLiveHeight();
      if (noteComposerPositionRaf) cancelAnimationFrame(noteComposerPositionRaf);
      var livePositionTick = function () {
        if (noteComposerExpandAnim !== anim) {
          return;
        }
        noteComposerPlaceAtLiveHeight();
        noteComposerPositionRaf = window.requestAnimationFrame(livePositionTick);
      };
      noteComposerPositionRaf = window.requestAnimationFrame(livePositionTick);
      anim.onfinish = function () {
        if (noteComposerExpandAnim !== anim) return;
        if (noteComposerPositionRaf) { cancelAnimationFrame(noteComposerPositionRaf); noteComposerPositionRaf = 0; }
        noteComposerExpandAnim = null;
        noteComposer.classList.remove('is-box-morphing');
        resetNoteComposerInnerMorph();
        if (noteComposerState && noteComposerState.scrollable) noteComposer.classList.add('is-scrollbar-ready');
        refreshNoteComposerScrollbar();
        if (noteComposerOpen) {
          noteComposerPlaceAtLiveHeight();
          updateNoteComposerPin();
        }
        try { anim.cancel(); } catch (e) {}
      };
      anim.oncancel = function () {
        if (noteComposerExpandAnim !== anim) return;
        if (noteComposerPositionRaf) { cancelAnimationFrame(noteComposerPositionRaf); noteComposerPositionRaf = 0; }
        noteComposerExpandAnim = null;
        resetNoteComposerInnerMorph();
      };
    } else {
      if (pureWidthCss) {
        // Both single-line and wrapped fields lay out at their final width
        // during the shared .24s width transition. The inner content follows
        // the card's left edge; the outer clip hides the not-yet-revealed
        // right edge. This avoids the single-line input scrolling its text
        // left and the multiline content being horizontally squeezed.
        var cssInnerW = Math.max(10, targetW - 2);
        noteComposerInner.style.width = cssInnerW + 'px';
        noteComposerInner.style.flex = '0 0 auto';
        noteComposerInner.style.minWidth = cssInnerW + 'px';
        noteComposerWidthSettleTimer = window.setTimeout(function () {
          noteComposerWidthSettleTimer = 0;
          if (!noteComposerOpen) return;
          resetNoteComposerInnerMorph();
          refreshNoteComposerScrollbar();
        }, 260);
      }
      noteComposer.style.width = targetW + 'px';
      noteComposer.style.height = targetH + 'px';
      if (st.pinned) applyNoteComposerPinnedPosition();
      noteComposer.classList.toggle('is-scrollbar-ready', scrollable);
    }
    refreshNoteComposerScrollbar();
  }

  function updateNoteComposerScrollbar() {
    if (!noteComposerOpen || !noteComposerState || noteComposer.hidden) return;
    var maxScroll = Math.max(0, noteComposerInput.scrollHeight - noteComposerInput.clientHeight);
    if (!noteComposerState.scrollable || !noteComposer.classList.contains('is-scrollable') || maxScroll <= 0.5) {
      noteComposerScrollThumb.style.height = '';
      noteComposerScrollThumb.style.transform = '';
      noteComposerScrollThumb.style.translate = '';
      if (noteScrollPress) noteScrollPress.reset();
      noteComposerScrollThumb.classList.remove('is-dragging', 'is-pressing', 'is-releasing');
      noteScrollDrag = null;
      return;
    }
    var trackH = noteComposerScroll.clientHeight;
    if (trackH <= 0) trackH = Math.max(0, noteComposer.getBoundingClientRect().height - 22);
    var thumbH = Math.min(trackH, Math.max(28, trackH * noteComposerInput.clientHeight / Math.max(1, noteComposerInput.scrollHeight)));
    var travel = Math.max(0, trackH - thumbH);
    var top = (noteComposerInput.scrollTop / maxScroll) * travel;
    noteComposerScrollThumb.style.height = thumbH.toFixed(2) + 'px';
    noteComposerScrollThumb.style.translate = '0 ' + top.toFixed(2) + 'px';
  }

  function refreshNoteComposerScrollbar() {
    updateNoteComposerScrollbar();
    if (window.requestAnimationFrame) window.requestAnimationFrame(updateNoteComposerScrollbar);
  }

  function finishNoteComposer(restoreFocus, animateOut) {
    if (noteComposerReturn) return;
    noteComposerReturnPointer = null;
    if (!noteComposerOpen && noteComposer.hidden) return;
    resetInputSelectionFor(noteComposerInput);
    pageBackRelease('note-composer');
    if (noteComposerOpen) saveCurrentNote();
    var st = noteComposerState;
    noteComposerOpen = false;
    noteComposerScrollGuard.armed = false;
    noteComposerState = null;
    activeNoteHid = null;
    noteDraft = '';
    if (noteComposerHideTimer) { clearTimeout(noteComposerHideTimer); noteComposerHideTimer = 0; }
    cancelNoteComposerAnimations();
    noteScrollDrag = null;
    if (noteScrollPress) noteScrollPress.reset();
    noteComposerScrollThumb.classList.remove('is-dragging', 'is-pressing', 'is-releasing');
    noteComposer.classList.remove('is-pressing', 'is-field-pressing', 'is-expand-pressing', 'is-releasing', 'is-press-outside', 'is-closing');
    if (animateOut === false || noteComposer.hidden || noteMotionOff()) {
      noteComposer.hidden = true;
      noteComposer.classList.remove('is-edge-pinned', 'is-edge-releasing');
      if (restoreFocus && st && st.mark && st.mark.isConnected) {
        try { st.mark.focus({preventScroll: true}); } catch (e) {}
      }
      return;
    }
    noteComposer.classList.add('is-closing');
    noteComposerHideTimer = window.setTimeout(function () {
      noteComposerHideTimer = 0;
      if (noteComposerOpen) return;
      noteComposer.hidden = true;
      noteComposer.classList.remove('is-closing');
      noteComposer.classList.remove('is-edge-pinned', 'is-edge-releasing');
    }, 200);
    if (restoreFocus && st && st.mark && st.mark.isConnected) {
      try { st.mark.focus({preventScroll: true}); } catch (e) {}
    }
  }

  // Returning from the editor to the highlight menu keeps the note text on
  // screen for the whole trip. The composer remains the morphing card and
  // shrinks to the note capsule's final place in the menu; the preview text is
  // not faded in after a blank gap. A single-line note uses one continuous
  // text layer that starts exactly over the textarea text and ends exactly on
  // the capsule's summary, letting the ellipsis form by clipping as the box
  // narrows. A wrapped note keeps the textarea itself visible and clipped by
  // the shrinking card while its first line slides onto the summary position.
  // The menu uses its ordinary entrance, with only the target capsule waiting
  // at zero opacity until the two shapes coincide.
  function finishNoteComposerReturn(morph) {
    if (!morph || noteComposerReturn !== morph) return;
    noteComposerReturn = null;
    pageBackRelease('note-composer');
    for (var i = 0; i < morph.anims.length; i++) {
      try { morph.anims[i].cancel(); } catch (e) {}
    }
    if (morph.ghost && morph.ghost.parentNode) morph.ghost.parentNode.removeChild(morph.ghost);
    if (morph.mark && morph.mark.parentNode) morph.mark.parentNode.removeChild(morph.mark);
    morph.ghost = null;
    morph.mark = null;
    noteComposer.hidden = true;
    highlightMenu.classList.remove('is-note-returning');
    highlightNoteCard.style.opacity = '';
    noteComposer.classList.remove('is-box-morphing', 'is-closing', 'is-entering', 'is-pressing', 'is-field-pressing', 'is-expand-pressing', 'is-releasing', 'is-press-outside', 'is-edge-pinned', 'is-edge-releasing', 'is-multiline', 'is-scrollable', 'is-scrollbar-ready');
    noteComposer.style.width = '';
    noteComposer.style.height = '';
    noteComposer.style.left = '';
    noteComposer.style.top = '';
    noteComposer.style.pointerEvents = '';
    noteComposerInput.style.height = '';
    noteComposerInner.style.opacity = '';
    noteComposerInner.style.visibility = '';
    noteComposerScroll.style.opacity = '';
    noteComposerScroll.style.visibility = '';
    resetNoteComposerInnerMorph();
    if (noteMenuState && !highlightMenu.hidden) {
      highlightMenu._w = highlightMenu.offsetWidth;
      highlightMenu._h = highlightMenu.offsetHeight;
      updateHighlightMenuPin();
    }
  }

  function returnNoteComposerToMenu(mark) {
    if (!noteComposerOpen || !noteComposerState || noteComposerReturn) return false;
    var st = noteComposerState;
    var hid = st.hid;
    if (!mark || !mark.isConnected || !readingHighlightGroup(hid).length) return false;
    if (noteComposerHideTimer) { clearTimeout(noteComposerHideTimer); noteComposerHideTimer = 0; }
    cancelHoverPreview();
    hideNotePreview();
    saveCurrentNote();
    // Snapshot the current rendered geometry before stopping a growth
    // animation that may still be running from the opening gesture.
    var fromRect = noteComposer.getBoundingClientRect();
    var innerRect = noteComposerInner.getBoundingClientRect();
    var inputRect = noteComposerInput.getBoundingClientRect();
    var inputStyle = getComputedStyle(noteComposerInput);
    var startBoxStyle = getComputedStyle(noteComposer);
    var startRadius = parseFloat(startBoxStyle.borderTopLeftRadius);
    if (!isFinite(startRadius)) startRadius = Math.min(999, fromRect.height / 2);
    var startWidth = parseFloat(startBoxStyle.width);
    var startHeight = parseFloat(startBoxStyle.height);
    if (!isFinite(startWidth) || startWidth <= 0) startWidth = fromRect.width;
    if (!isFinite(startHeight) || startHeight <= 0) startHeight = fromRect.height;
    var startScale = startWidth > 0 ? fromRect.width / startWidth : 1;
    var wasMultiline = noteComposer.classList.contains('is-multiline');
    var flatText = (noteComposerInput.value || '').replace(/\s+/g, ' ').trim();
    var hasGhostText = !wasMultiline && flatText !== '';
    // Where the textarea currently draws its first line (before its layout
    // styles change). Used to start the continuous text layer with no jump.
    var inPadL = (parseFloat(inputStyle.borderLeftWidth) || 0) + (parseFloat(inputStyle.paddingLeft) || 0);
    var inPadT = (parseFloat(inputStyle.borderTopWidth) || 0) + (parseFloat(inputStyle.paddingTop) || 0);
    var inPadR = (parseFloat(inputStyle.borderRightWidth) || 0) + (parseFloat(inputStyle.paddingRight) || 0);
    var inLine = parseFloat(inputStyle.lineHeight) || ((parseFloat(inputStyle.fontSize) || 14.76) * 1.75);
    var textLeft = inputRect.left + inPadL * startScale - (noteComposerInput.scrollLeft || 0) * startScale;
    var textTop = inputRect.top + inPadT * startScale - (noteComposerInput.scrollTop || 0) * startScale;
    var textLineCenter = textTop + inLine * startScale / 2;
    var textWidth = Math.max(20, inputRect.width - (inPadL + inPadR) * startScale);
    var startFontSize = (parseFloat(inputStyle.fontSize) || 14.76) * startScale;
    noteComposerOpen = false;
    noteComposerState = null;
    activeNoteHid = null;
    noteDraft = '';
    cancelNoteComposerAnimations();
    noteComposerScrollGuard.armed = false;
    noteScrollDrag = null;
    if (noteScrollPress) noteScrollPress.reset();
    noteComposerScrollThumb.classList.remove('is-dragging', 'is-pressing', 'is-releasing');
    // A collapsed selection is required for the highlight menu to open.
    if (customSelectionRange && !customSelectionRange.collapsed) clearCustomSelection();
    var openSel = window.getSelection();
    if (openSel && !openSel.isCollapsed) openSel.removeAllRanges();
    openHighlightMenu(hid, mark, false);
    if (!noteMenuState || noteMenuState.hid !== hid || highlightMenu.hidden) {
      highlightMenu.classList.remove('is-entering');
      noteComposer.hidden = true;
      noteComposer.classList.remove('is-multiline', 'is-scrollable', 'is-scrollbar-ready', 'is-edge-pinned', 'is-edge-releasing', 'is-box-morphing');
      noteComposer.style.width = '';
      noteComposer.style.height = '';
      noteComposer.style.left = '';
      noteComposer.style.top = '';
      noteComposerInner.style.visibility = '';
      resetNoteComposerInnerMorph();
      return false;
    }
    // Measure the menu at its final layout. openHighlightMenu already started
    // the normal toolbar entrance; cancel that show, measure, and restart it
    // with the card morph so both run on the same beat.
    highlightMenu.classList.remove('is-entering');
    var targetRect = highlightNoteCard.getBoundingClientRect();
    var targetSpan = highlightNoteButton.querySelector('.note-strip-text');
    var targetSpanRect = targetSpan ? targetSpan.getBoundingClientRect() : null;
    var targetMarkSvg = highlightNoteButton.querySelector('svg');
    var targetMarkRect = targetMarkSvg ? targetMarkSvg.getBoundingClientRect() : null;
    var targetSpanStyle = targetSpan ? getComputedStyle(targetSpan) : null;
    if (noteMotionOff() || !noteComposer.animate || !highlightNoteCard.animate) {
      var immediate = {anims: [], ghost: null, mark: null};
      noteComposerReturn = immediate;
      finishNoteComposerReturn(immediate);
      return true;
    }
    var targetW = Math.max(1, targetRect.width);
    var targetH = Math.max(1, targetRect.height);
    var fromW = Math.max(1, startWidth);
    var fromH = Math.max(1, startHeight);
    var pinned = !!highlightMenu._pinned;
    var sx = pinned ? 0 : (window.scrollX || window.pageXOffset || 0);
    var sy = pinned ? 0 : (window.scrollY || window.pageYOffset || 0);
    var fromCenterX = fromRect.left + fromRect.width / 2;
    var fromTop = fromRect.top + fromRect.height / 2 - fromH / 2;
    var toCenterX = targetRect.left + targetRect.width / 2;
    var toTop = targetRect.top;
    var targetRadius = Math.min(999, targetH / 2);
    noteComposer.classList.toggle('is-edge-pinned', pinned);
    // Base layout is the destination so cancelling the animation on finish
    // lands on exactly the menu capsule's rectangle.
    noteComposer.style.width = targetW.toFixed(2) + 'px';
    noteComposer.style.height = targetH.toFixed(2) + 'px';
    noteComposer.style.left = (toCenterX + sx).toFixed(2) + 'px';
    noteComposer.style.top = (toTop + sy).toFixed(2) + 'px';
    noteComposer.style.pointerEvents = 'none';
    // Lock the textarea's layout width so a wrapped note does not reflow as
    // the outer card clips it. Its first line is slid into the summary's text
    // position; height clipping removes the lower lines.
    noteComposerInner.style.width = innerRect.width.toFixed(2) + 'px';
    noteComposerInner.style.flex = '0 0 auto';
    noteComposerInner.style.minWidth = innerRect.width.toFixed(2) + 'px';
    highlightNoteCard.style.opacity = '0';
    highlightMenu.classList.add('is-note-returning');
    var morph = {anims: [], hid: hid, ghost: null, mark: null};
    if (hasGhostText && targetSpanRect) {
      var ghost = document.createElement('div');
      ghost.className = 'note-return-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.textContent = flatText;
      var gs = ghost.style;
      gs.left = textLeft.toFixed(2) + 'px';
      gs.top = textTop.toFixed(2) + 'px';
      gs.width = textWidth.toFixed(2) + 'px';
      gs.height = (inLine * startScale).toFixed(2) + 'px';
      gs.fontFamily = inputStyle.fontFamily;
      gs.fontSize = startFontSize.toFixed(2) + 'px';
      gs.fontWeight = inputStyle.fontWeight;
      gs.fontStyle = inputStyle.fontStyle;
      gs.letterSpacing = inputStyle.letterSpacing;
      gs.lineHeight = (inLine * startScale).toFixed(2) + 'px';
      gs.color = targetSpanStyle.color || inputStyle.color;
      gs.textOverflow = targetSpan.scrollWidth > targetSpan.clientWidth + .5 ? 'clip' : 'ellipsis';
      document.body.appendChild(ghost);
      morph.ghost = ghost;
      // The real textarea layer is hidden (not faded) while the identical
      // visible ghost carries its text; it returns only after the swap.
      noteComposerInner.style.visibility = 'hidden';
      noteComposerScroll.style.visibility = 'hidden';
      var endFontSize = parseFloat(targetSpanStyle.fontSize) || startFontSize;
      var endLine = targetSpanRect.height;
      var ghostFrames = NOTE_SPRING_STOPS.map(function (stop) {
        var p = stop[1];
        // The card itself keeps the shared spring's overshoot. The text box
        // must not narrow below the summary width on the rebound: CSS would
        // drop one more character for a few frames and put it back when the
        // spring returns, which is the tail jump this transition must avoid.
        var q = Math.min(1, p);
        return {
          offset: stop[0] / 100,
          left: (textLeft + (targetSpanRect.left - textLeft) * q).toFixed(2) + 'px',
          top: (textTop + (targetSpanRect.top - textTop) * q).toFixed(2) + 'px',
          width: (textWidth + (targetSpanRect.width - textWidth) * q).toFixed(2) + 'px',
          height: (inLine * startScale + (endLine - inLine * startScale) * q).toFixed(2) + 'px',
          lineHeight: (inLine * startScale + (endLine - inLine * startScale) * q).toFixed(2) + 'px',
          fontSize: (startFontSize + (endFontSize - startFontSize) * q).toFixed(2) + 'px'
        };
      });
      morph.anims.push(ghost.animate(ghostFrames, {duration: 440, easing: 'linear', fill: 'both'}));
    } else if (wasMultiline) {
      // Keep the actual editor text visible at full opacity for the whole
      // shrink. Only the scrollbar, a control rather than note text, is hidden.
      noteComposerScroll.style.visibility = 'hidden';
      if (targetSpanRect) {
        var dx = (targetSpanRect.left - targetRect.left) - (textLeft - fromRect.left);
        var dy = (targetSpanRect.top + targetSpanRect.height / 2 - targetRect.top) - (textLineCenter - fromRect.top);
        var shiftFrames = NOTE_SPRING_STOPS.map(function (stop) {
          var p = stop[1];
          return {offset: stop[0] / 100, transform: 'translate(' + (dx * p).toFixed(2) + 'px,' + (dy * p).toFixed(2) + 'px)'};
        });
        noteComposerInner.style.transformOrigin = '0 0';
        morph.anims.push(noteComposerInner.animate(shiftFrames, {duration: 440, easing: 'linear', fill: 'both'}));
      }
    } else {
      // Empty card: the placeholder stays visible while the pill narrows and
      // is covered by the circular pencil capsule at the destination. Only
      // this placeholder leaves with a short fade, so the empty circle does
      // not keep a clipped fragment of text.
      noteComposerScroll.style.visibility = 'hidden';
      var placeholder = noteComposerInner.animate(
        [{opacity: 1, offset: 0}, {opacity: 1, offset: .42}, {opacity: 0, offset: .8}, {opacity: 0, offset: 1}],
        {duration: 440, easing: 'linear', fill: 'both'}
      );
      morph.anims.push(placeholder);
    }
    // The pencil that the destination capsule carries fades in at its final
    // place; the capsule's background, border and radius are already supplied
    // by the morphing composer until the last frame.
    if (targetMarkRect) {
      var markEl = document.createElement('span');
      markEl.className = 'note-return-mark';
      markEl.setAttribute('aria-hidden', 'true');
      markEl.innerHTML = NOTE_ICONS.pencil;
      markEl.style.left = targetMarkRect.left.toFixed(2) + 'px';
      markEl.style.top = targetMarkRect.top.toFixed(2) + 'px';
      markEl.style.width = targetMarkRect.width.toFixed(2) + 'px';
      markEl.style.height = targetMarkRect.height.toFixed(2) + 'px';
      document.body.appendChild(markEl);
      morph.mark = markEl;
      morph.anims.push(markEl.animate([{opacity: 0}, {opacity: 1}], {duration: 440, easing: 'linear', fill: 'both'}));
    }
    var frames = NOTE_SPRING_STOPS.map(function (stop) {
      var p = stop[1];
      var q = Math.min(1, p);
      return {
        offset: stop[0] / 100,
        left: (fromCenterX + (toCenterX - fromCenterX) * p + sx).toFixed(2) + 'px',
        top: (fromTop + (toTop - fromTop) * p + sy).toFixed(2) + 'px',
        width: Math.max(1, fromW + (targetW - fromW) * p).toFixed(2) + 'px',
        height: Math.max(1, fromH + (targetH - fromH) * p).toFixed(2) + 'px',
        borderRadius: (startRadius + (targetRadius - startRadius) * q).toFixed(2) + 'px'
      };
    });
    noteComposerReturn = morph;
    var boxAnim = noteComposer.animate(frames, {duration: 440, easing: 'linear', fill: 'both'});
    morph.anims.push(boxAnim);
    // Restart the normal toolbar entrance (text-menu-in .44s) alongside the
    // card morph. The target capsule stays hidden while the group scales, so
    // finish only after both the box spring and the menu entrance have landed.
    void highlightMenu.offsetWidth;
    highlightMenu.classList.add('is-entering');
    var menuAnim = null;
    if (highlightMenu.getAnimations) {
      var running = highlightMenu.getAnimations();
      for (var k = 0; k < running.length; k++) {
        if (running[k].animationName === 'text-menu-in') { menuAnim = running[k]; break; }
      }
    }
    var remaining = menuAnim ? 2 : 1;
    var oneDone = function () {
      if (noteComposerReturn !== morph) return;
      remaining -= 1;
      if (remaining <= 0) finishNoteComposerReturn(morph);
    };
    boxAnim.onfinish = oneDone;
    boxAnim.oncancel = function () { if (noteComposerReturn === morph) finishNoteComposerReturn(morph); };
    if (menuAnim && menuAnim.finished && menuAnim.finished.then) menuAnim.finished.then(oneDone, oneDone);
    else if (menuAnim) oneDone();
    return true;
  }

  function hideNoteEditorLayer() {
    pageBackRelease('note-editor');
    if (noteEditorHideTimer) { clearTimeout(noteEditorHideTimer); noteEditorHideTimer = 0; }
    if (noteEditorAnimCleanup) { clearTimeout(noteEditorAnimCleanup); noteEditorAnimCleanup = 0; }
    if (noteEditorRowsSaveTimer) { clearTimeout(noteEditorRowsSaveTimer); noteEditorRowsSaveTimer = 0; }
    cancelNoteMorph(noteEditorCard);
    noteEditorLayer.hidden = true;
    noteEditorLayer.classList.remove('is-entering', 'is-closing', 'is-open');
    noteEditorBackdrop.hidden = true;
    noteEditorBackdrop.classList.remove('is-visible', 'is-closing');
    noteEditorCard.classList.remove('is-entering', 'is-morphing', 'is-multi');
    noteEditorList.hidden = true;
    noteEditorList.textContent = '';
    noteEditorInput.hidden = false;
    noteEditorTitle.textContent = noteText.note;
    noteEditorCard.style.transition = '';
    noteEditorCard.style.transform = '';
    noteEditorCard.style.opacity = '';
    noteEditorCard.style.translate = '';
    noteEditorCard.style.width = '';
    noteEditorCard.style.height = '';
    noteEditorBaseWidth = 0;
    noteEditorBaseHeight = 0;
    document.documentElement.classList.remove('has-note-editor');
  }

  function syncNoteEditorGeometry() {
    var vm;
    if (COARSE && COARSE.matches) {
      // On touch devices the note panel is a full-height sheet. The on-screen
      // keyboard shrinks the visual viewport (and may pan it); neither change
      // should lift the sheet's bottom edge off the physical screen bottom.
      var cw = window.innerWidth || (window.visualViewport ? window.visualViewport.width : 0);
      var ch = window.innerHeight || (window.visualViewport ? window.visualViewport.height : 0);
      if (!noteEditorOpen || !noteEditorBaseHeight || Math.abs(cw - noteEditorBaseWidth) > 1) {
        noteEditorBaseWidth = cw;
        noteEditorBaseHeight = ch;
      } else if (ch > noteEditorBaseHeight) {
        noteEditorBaseHeight = ch;
      }
      vm = {left: 0, top: 0, width: cw, height: noteEditorBaseHeight};
    } else {
      vm = noteViewport();
    }
    noteEditorLayer.style.left = vm.left + 'px';
    noteEditorLayer.style.top = vm.top + 'px';
    noteEditorLayer.style.width = vm.width + 'px';
    noteEditorLayer.style.height = vm.height + 'px';
    noteEditorBackdrop.style.left = vm.left + 'px';
    noteEditorBackdrop.style.top = vm.top + 'px';
    noteEditorBackdrop.style.width = vm.width + 'px';
  }

  function noteEditorRowLabel(index, total) {
    return noteText.note + ' ' + (index + 1) + ' / ' + total;
  }

  function resizeNoteEditorRow(input) {
    if (!input || !input.isConnected) return;
    var cs = window.getComputedStyle(input);
    var minH = parseFloat(cs.minHeight) || 0;
    var maxH = Math.max(minH, Math.round(window.innerHeight * .34));
    input.style.height = 'auto';
    var needed = Math.max(minH, input.scrollHeight);
    input.style.height = Math.min(maxH, needed) + 'px';
    input.style.overflowY = needed > maxH + .5 ? 'auto' : 'hidden';
  }

  function resizeNoteEditorRows() {
    if (!noteEditorOpen || !noteEditorState || !noteEditorState.rows) return;
    for (var i = 0; i < noteEditorState.rows.length; i++) resizeNoteEditorRow(noteEditorState.rows[i].input);
  }

  function saveNoteEditorRows() {
    if (!noteEditorOpen || !noteEditorState || !noteEditorState.rows) return true;
    if (noteEditorRowsSaveTimer) { clearTimeout(noteEditorRowsSaveTimer); noteEditorRowsSaveTimer = 0; }
    var ok = true;
    for (var i = 0; i < noteEditorState.rows.length; i++) {
      var row = noteEditorState.rows[i];
      if (!readingHighlightGroup(row.hid).length) { ok = false; continue; }
      var value = String(row.input.value || '').replace(/\r\n?/g, '\n');
      if (value.trim()) readingNotes[row.hid] = value;
      else delete readingNotes[row.hid];
      updateReadingNoteMarks(row.hid);
    }
    if (!persistReadingState()) ok = false;
    noteSaveFailed = !ok;
    setNoteStatus(ok ? 'idle' : 'error');
    return ok;
  }

  function scheduleNoteEditorRowSave(row) {
    resizeNoteEditorRow(row.input);
    setNoteStatus('idle');
    if (noteEditorRowsSaveTimer) clearTimeout(noteEditorRowsSaveTimer);
    noteEditorRowsSaveTimer = window.setTimeout(function () {
      noteEditorRowsSaveTimer = 0;
      if (noteEditorOpen && noteEditorState && noteEditorState.rows) saveNoteEditorRows();
    }, NOTE_SAVE_DELAY);
  }

  function renderNoteEditorMulti(hids) {
    noteEditorList.textContent = '';
    var rows = [];
    for (var i = 0; i < hids.length; i++) {
      (function (hid, index) {
        var item = document.createElement('section');
        item.className = 'note-editor-item';
        item.setAttribute('data-note-hid', hid);
        var quote = document.createElement('p');
        quote.className = 'note-editor-quote';
        var qt = readingHighlightGroupText(hid);
        quote.textContent = qt;
        quote.hidden = !qt;
        var input = document.createElement('textarea');
        input.className = 'note-editor-input note-editor-item-input';
        input.rows = 1;
        input.placeholder = noteText.placeholder;
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('enterkeyhint', 'enter');
        input.setAttribute('aria-label', noteEditorRowLabel(index, hids.length));
        input.value = readingNotes[hid] || '';
        item.appendChild(quote);
        item.appendChild(input);
        noteEditorList.appendChild(item);
        var row = {hid: hid, input: input, item: item};
        rows.push(row);
        input.addEventListener('input', function () { scheduleNoteEditorRowSave(row); });
        ['input', 'keyup', 'focus', 'scroll', 'mouseup', 'select'].forEach(function (name) {
          input.addEventListener(name, function () { updateInputSelectionOverlay(input); });
        });
        input.addEventListener('blur', function () { updateInputSelectionOverlay(null); });
      })(hids[i], i);
    }
    return rows;
  }

  function openNoteEditor(hid, mark, fromRect, caret, editorHids) {
    if (noteComposerReturn) finishNoteComposerReturn(noteComposerReturn);
    if ((!mark || !mark.isConnected) && hid) mark = findReadingMark(hid);
    if (!mark || !mark.isConnected) return;
    var multiHids = editorHids && editorHids.length > 1 ? editorHids.slice() : null;
    cancelHoverPreview();
    hideNotePreview();
    var openingCoarse = !!(COARSE && COARSE.matches);
    if (openingCoarse) {
      hideSelectionMenu(true);
      hideInputMenu(true);
      dismissHighlightMenuForNote(true);
    } else {
      hideSelectionMenu();
      hideInputMenu();
    }
    if (noteComposerOpen) {
      saveCurrentNote();
      cancelNoteComposerAnimations();
      noteComposerOpen = false;
      resetInputSelectionFor(noteComposerInput);
      pageBackRelease('note-composer');
      noteComposerState = null;
      noteComposer.hidden = true;
      noteComposer.classList.remove('is-closing', 'is-entering');
      activeNoteHid = null;
    }
    if (multiHids) {
      if (noteEditorRowsSaveTimer) { clearTimeout(noteEditorRowsSaveTimer); noteEditorRowsSaveTimer = 0; }
      activeNoteHid = null;
      noteDraft = '';
      noteSaveFailed = false;
      setNoteStatus('idle');
      noteEditorCard.classList.add('is-multi');
      noteEditorQuote.hidden = true;
      noteEditorInput.hidden = true;
      noteEditorList.hidden = false;
      noteEditorTitle.textContent = readingNoteCountLabel(multiHids.length);
      noteEditorState = {hid: hid, mark: mark, hids: multiHids, rows: renderNoteEditorMulti(multiHids)};
    } else {
      noteEditorCard.classList.remove('is-multi');
      noteEditorList.hidden = true;
      noteEditorList.textContent = '';
      noteEditorTitle.textContent = noteText.note;
      noteEditorInput.hidden = false;
      if (!activeNoteHid) beginNote(hid);
      noteEditorState = {hid: hid, mark: mark};
      var quote = readingHighlightGroupText(hid);
      noteEditorQuote.textContent = quote;
      noteEditorQuote.hidden = !quote;
    }
    noteEditorOpen = true;
    if (noteEditorHideTimer) { clearTimeout(noteEditorHideTimer); noteEditorHideTimer = 0; }
    if (noteEditorAnimCleanup) { clearTimeout(noteEditorAnimCleanup); noteEditorAnimCleanup = 0; }
    cancelNoteMorph(noteEditorCard);
    noteEditorLayer.classList.remove('is-closing', 'is-entering', 'is-open');
    noteEditorBackdrop.classList.remove('is-visible', 'is-closing');
    noteEditorBackdrop.hidden = true;
    noteEditorCard.style.transition = '';
    noteEditorCard.style.transform = '';
    noteEditorCard.style.opacity = '';
    noteEditorCard.style.translate = '';
    noteEditorCard.style.width = '';
    noteEditorCard.style.height = '';
    syncNoteEditorGeometry();
    noteEditorLayer.hidden = false;
    document.documentElement.classList.add('has-note-editor');
    var coarse = openingCoarse;
    if (coarse) {
      noteEditorBackdrop.hidden = false;
      // Flush the transparent top-bar backing first so it fades in with the panel.
      void noteEditorLayer.offsetWidth;
      noteEditorLayer.classList.add('is-open');
      noteEditorBackdrop.classList.add('is-visible');
    } else if (fromRect && !noteMotionOff()) {
      startNoteMorph(noteEditorCard, fromRect);
    }
    if (multiHids) {
      resizeNoteEditorRows();
      if (noteEditorState.rows.length) focusNoteInput(noteEditorState.rows[0].input, 0);
    } else {
      focusNoteInput(noteEditorInput, caret);
    }
    pageBackPush('note-editor', function () { finishNoteEditor(false); });
  }

  function finishNoteEditor(restoreFocus) {
    if (!noteEditorOpen && noteEditorLayer.hidden) return;
    if (noteEditorState && noteEditorState.rows) {
      for (var ri = 0; ri < noteEditorState.rows.length; ri++) resetInputSelectionFor(noteEditorState.rows[ri].input);
    }
    resetInputSelectionFor(noteEditorInput);
    if (noteEditorRowsSaveTimer) { clearTimeout(noteEditorRowsSaveTimer); noteEditorRowsSaveTimer = 0; }
    pageBackRelease('note-editor');
    var st = noteEditorState;
    if (noteEditorOpen) saveCurrentNote();
    noteEditorOpen = false;
    noteEditorState = null;
    activeNoteHid = null;
    noteDraft = '';
    if (noteEditorAnimCleanup) { clearTimeout(noteEditorAnimCleanup); noteEditorAnimCleanup = 0; }
    cancelNoteMorph(noteEditorCard);
    document.documentElement.classList.remove('has-note-editor');
    if (noteEditorHideTimer) { clearTimeout(noteEditorHideTimer); noteEditorHideTimer = 0; }
    if (noteEditorLayer.hidden) return;
    noteEditorLayer.classList.remove('is-entering');
    noteEditorCard.classList.remove('is-morphing');
    noteEditorCard.style.transition = '';
    noteEditorCard.style.transform = '';
    noteEditorCard.style.opacity = '';
    noteEditorCard.style.translate = '';
    noteEditorCard.style.width = '';
    noteEditorCard.style.height = '';
    if (noteMotionOff()) {
      hideNoteEditorLayer();
      if (restoreFocus && st && st.mark && st.mark.isConnected) {
        try { st.mark.focus({preventScroll: true}); } catch (e) {}
      }
      return;
    }
    noteEditorLayer.classList.add('is-closing');
    if (noteEditorBackdrop.classList.contains('is-visible')) noteEditorBackdrop.classList.add('is-closing');
    noteEditorHideTimer = window.setTimeout(function () {
      noteEditorHideTimer = 0;
      if (noteEditorOpen) return;
      hideNoteEditorLayer();
    }, 200);
    if (restoreFocus && st && st.mark && st.mark.isConnected) {
      try { st.mark.focus({preventScroll: true}); } catch (e) {}
    }
  }

  function cancelHoverPreview() {
    if (hoverPreviewTimer) { clearTimeout(hoverPreviewTimer); hoverPreviewTimer = 0; }
    notePreviewReleasePending = false;
    notePreviewReleasePoint = null;
    notePreviewReleaseAt = 0;
    hoverPreviewHid = null;
    hoverPreviewMark = null;
  }

  function clearHoverPreviewLeaveTimer() {
    if (hoverPreviewLeaveTimer) { clearTimeout(hoverPreviewLeaveTimer); hoverPreviewLeaveTimer = 0; }
  }

  function hideNotePreview() {
    clearHoverPreviewLeaveTimer();
    notePreviewReleasePending = false;
    notePreviewReleasePoint = null;
    notePreviewReleaseAt = 0;
    if (hoverPreviewHideTimer) { clearTimeout(hoverPreviewHideTimer); hoverPreviewHideTimer = 0; }
    notePreview.classList.remove('is-visible');
    if (notePreview.hidden) return;
    if (noteMotionOff()) {
      notePreview.hidden = true;
      return;
    }
    // Keep the layout box alive for the .2s fade/scale exit; visibility is
    // switched by CSS after the transition, then the attribute is cleared.
    hoverPreviewHideTimer = window.setTimeout(function () {
      hoverPreviewHideTimer = 0;
      if (!notePreview.classList.contains('is-visible')) notePreview.hidden = true;
    }, 230);
  }

  function scheduleNotePreviewHide(delay) {
    clearHoverPreviewLeaveTimer();
    hoverPreviewLeaveTimer = window.setTimeout(function () {
      hoverPreviewLeaveTimer = 0;
      if (notePreview.hidden || !notePreview.classList.contains('is-visible')) return;
      if (pressEl === notePreview && held) return;
      if (notePreview.matches && notePreview.matches(':hover')) return;
      hideNotePreview();
    }, typeof delay === 'number' ? delay : 180);
  }

  function notePreviewTransferZone(x, y) {
    var margin = 18;
    var rects = [notePreview.getBoundingClientRect()];
    if (hoverPreviewMark && hoverPreviewMark.getClientRects) {
      var marks = hoverPreviewMark.getClientRects();
      for (var i = 0; i < marks.length; i++) rects.push(marks[i]);
    }
    for (var j = 0; j < rects.length; j++) {
      var r = rects[j];
      if (x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin) return true;
    }
    return false;
  }

  function noteUiBusy() {
    return !!(noteComposerReturn || noteComposerReturnPointer
      || noteMenuState || highlightMenu.classList.contains('is-note-leaving')
      || noteComposerOpen || !noteComposer.hidden
      || noteEditorOpen || !noteEditorLayer.hidden
      || noteConfirmState || !noteConfirmLayer.hidden);
  }

  function hoverPreviewEligible(hid, mark) {
    if (!FINE_HOVER || !FINE_HOVER.matches || !mark || !mark.isConnected) return false;
    if (!hasReadingNote(hid) || noteUiBusy()) return false;
    if (document.visibilityState && document.visibilityState !== 'visible') return false;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return false;
    if (customSelectionRange && !customSelectionRange.collapsed) return false;
    if (noteComposerInput.ownerDocument.activeElement === noteComposerInput) return false;
    return true;
  }

  function showNotePreview(hid, mark) {
    if (!hoverPreviewEligible(hid, mark)) return;
    var text = readingNotes[hid] || '';
    if (!text.trim()) return;
    clearHoverPreviewLeaveTimer();
    if (hoverPreviewHideTimer) { clearTimeout(hoverPreviewHideTimer); hoverPreviewHideTimer = 0; }
    notePreviewText.textContent = text;
    notePreview.hidden = false;
    notePreview.classList.remove('is-visible');
    notePreviewReleasePending = false;
    var width = notePreview.offsetWidth;
    var rect = mark.getBoundingClientRect();
    var vm = noteViewport();
    var half = width / 2;
    var min = vm.left + 12 + half;
    var max = vm.left + vm.width - 12 - half;
    var center = min > max ? vm.left + vm.width / 2 : Math.min(max, Math.max(min, rect.left + rect.width / 2));
    placeNoteFloating(notePreview, mark, center, true);
    void notePreview.offsetWidth;
    notePreview.classList.add('is-visible');
    hoverPreviewHid = hid;
    hoverPreviewMark = mark;
  }

  function syncNoteConfirmLayer() {
    var vm = noteViewport();
    noteConfirmLayer.style.left = vm.left + 'px';
    noteConfirmLayer.style.top = vm.top + 'px';
    noteConfirmLayer.style.width = vm.width + 'px';
    noteConfirmLayer.style.height = vm.height + 'px';
  }

  function placeNoteConfirmCard(fromRect) {
    var vm = noteViewport();
    var card = noteConfirmCard;
    card.style.left = '0px';
    card.style.top = '0px';
    card.style.width = '';
    var width = card.offsetWidth;
    var height = card.offsetHeight;
    var center = fromRect ? fromRect.left + fromRect.width / 2 : vm.left + vm.width / 2;
    var half = width / 2;
    var min = vm.left + 8 + half;
    var max = vm.left + vm.width - 8 - half;
    if (min > max) center = vm.left + vm.width / 2;
    else center = Math.min(max, Math.max(min, center));
    var top = fromRect ? fromRect.top + fromRect.height / 2 - height / 2 : vm.top + vm.height / 2 - height / 2;
    var minTop = vm.top + 8;
    var maxTop = Math.max(minTop, vm.top + vm.height - height - 8);
    top = Math.min(maxTop, Math.max(minTop, top));
    card.style.left = Math.round(center - half - vm.left) + 'px';
    card.style.top = Math.round(top - vm.top) + 'px';
  }

  function openNoteConfirm(title, body, onConfirm, onCancel, fromRect, snippet) {
    cancelHoverPreview();
    hideNotePreview();
    if (noteConfirmHideTimer) { clearTimeout(noteConfirmHideTimer); noteConfirmHideTimer = 0; }
    cancelNoteMorph(noteConfirmCard);
    noteConfirmCard.setAttribute('aria-label', title);
    noteConfirmSnippet.textContent = snippet || '';
    noteConfirmNote.hidden = !(snippet && String(snippet).trim());
    var previous = document.activeElement;
    noteConfirmState = {
      onConfirm: onConfirm, onCancel: onCancel, previous: previous,
      closing: false, fromRect: fromRect || null
    };
    noteConfirmLayer.classList.remove('is-closing', 'is-entering');
    noteConfirmCard.classList.remove('is-morphing', 'is-closing');
    noteConfirmCard.style.translate = '';
    noteConfirmCard.style.width = '';
    noteConfirmCard.style.height = '';
    syncNoteConfirmLayer();
    noteConfirmLayer.hidden = false;
    placeNoteConfirmCard(fromRect);
    if (fromRect && !noteMotionOff()) startNoteMorph(noteConfirmCard, fromRect);
    try { noteConfirmCancel.focus({preventScroll: true}); } catch (e) { noteConfirmCancel.focus(); }
    pageBackPush('note-confirm', function () { closeNoteConfirm(false); });
  }

  function closeNoteConfirm(confirmed) {
    if (!noteConfirmState || noteConfirmState.closing) return;
    pageBackRelease('note-confirm');
    var st = noteConfirmState;
    st.closing = true;
    cancelNoteMorph(noteConfirmCard);
    noteConfirmCard.classList.remove('is-morphing');
    noteConfirmLayer.classList.remove('is-entering');
    if (noteMotionOff()) {
      noteConfirmLayer.hidden = true;
      noteConfirmLayer.classList.remove('is-closing', 'is-entering');
      noteConfirmState = null;
      if (confirmed) {
        if (st.onConfirm) st.onConfirm();
      } else if (st.onCancel) {
        st.onCancel();
      } else if (st.previous && st.previous.isConnected && st.previous.focus) {
        try { st.previous.focus({preventScroll: true}); } catch (e) {}
      }
      return;
    }
    noteConfirmLayer.classList.add('is-closing');
    noteConfirmHideTimer = window.setTimeout(function () {
      noteConfirmHideTimer = 0;
      noteConfirmLayer.hidden = true;
      noteConfirmLayer.classList.remove('is-closing', 'is-entering');
      noteConfirmState = null;
      if (confirmed) {
        if (st.onConfirm) st.onConfirm();
      } else {
        if (st.onCancel) st.onCancel();
        else if (st.previous && st.previous.isConnected && st.previous.focus) {
          try { st.previous.focus({preventScroll: true}); } catch (e) {}
        }
      }
    }, 185);
  }

  function resetNoteUi() {
    pageBackRelease('note-confirm');
    pageBackRelease('note-editor');
    pageBackRelease('note-composer');
    if (noteComposerReturn) finishNoteComposerReturn(noteComposerReturn);
    noteComposerReturnPointer = null;
    cancelHoverPreview();
    hideNotePreview();
    if (noteMenuHideTimer) { clearTimeout(noteMenuHideTimer); noteMenuHideTimer = 0; }
    resetNoteRemoveState();
    noteMenuState = null;
    highlightMenu.hidden = true;
    highlightMenu.classList.remove('is-entering', 'is-closing', 'is-note-leaving', 'is-note-returning');
    highlightNoteCard.style.opacity = '';
    if (noteComposerHideTimer) { clearTimeout(noteComposerHideTimer); noteComposerHideTimer = 0; }
    noteComposerOpen = false;
    noteComposerState = null;
    cancelNoteComposerAnimations();
    noteComposer.hidden = true;
    noteComposer.style.pointerEvents = '';
    noteComposer.classList.remove('is-entering', 'is-closing', 'is-pressing', 'is-field-pressing', 'is-expand-pressing', 'is-releasing');
    noteEditorOpen = false;
    noteEditorState = null;
    hideNoteEditorLayer();
    if (noteConfirmHideTimer) { clearTimeout(noteConfirmHideTimer); noteConfirmHideTimer = 0; }
    cancelNoteMorph(noteConfirmCard);
    noteConfirmCard.classList.remove('is-morphing');
    noteConfirmCard.style.width = '';
    noteConfirmCard.style.left = '';
    noteConfirmCard.style.top = '';
    noteConfirmCard.style.translate = '';
    noteConfirmState = null;
    noteConfirmLayer.hidden = true;
    noteConfirmLayer.classList.remove('is-entering', 'is-closing');
    activeNoteHid = null;
    noteDraft = '';
  }

  function searchSelectedText(text) {
    var input = document.getElementById('book-search-input');
    if (!input) return false;
    var query = text.replace(/\s+/g, ' ').trim();
    if (!query) return false;
    var sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    clearCustomSelection(true);
    input.focus();
    input.value = query;
    try { input.setSelectionRange(query.length, query.length); } catch (e) {}
    input.dispatchEvent(new Event('input', {bubbles: true}));
    return true;
  }

  function webSearchText(text) {
    var query = text.replace(/\s+/g, ' ').trim();
    if (!query) return;
    window.open('https://www.bing.com/search?q=' + encodeURIComponent(query),
      '_blank', 'noopener,noreferrer');
    hideSelectionMenu();
  }

  function locateSelectionInView() {
    var range = customSelectionRange && !customSelectionRange.collapsed ? customSelectionRange : null;
    if (!range) {
      var sel = window.getSelection();
      if (selectionIsReading(sel)) range = sel.getRangeAt(0);
    }
    if (!range) return;
    var rect = range.getBoundingClientRect();
    var vh = window.innerHeight;
    var offset = Math.max(24, Math.min(vh * 0.28, (vh - rect.height) / 2));
    var maxTop = Math.max(0, document.documentElement.scrollHeight - vh);
    var target = Math.max(0, Math.min(maxTop, (window.scrollY || window.pageYOffset || 0) + rect.top - offset));
    window.scrollTo({top: target, behavior: reduceMotion && reduceMotion.matches ? 'auto' : 'smooth'});
  }

  function runSelectionAction(action, triggerEvent) {
    if (COARSE && COARSE.matches && customSelectionRange && !customSelectionRange.collapsed) {
      lastSelectedText = customSelectionRange.toString();
    }
    if (action === 'copy') {
      if (!lastSelectedText) return;
      copySelectedText(lastSelectedText);
      hideSelectionMenu();
    } else if (action === 'highlight') {
      var range = readingSelectionRange();
      var wholeHids = range ? selectionWholeHighlightHids(range) : [];
      var wholeHasNote = false;
      for (var wh = 0; wh < wholeHids.length; wh++) {
        if (hasReadingNote(wholeHids[wh])) { wholeHasNote = true; break; }
      }
      if (wholeHasNote) {
        // First click only arms every selected group's note in the delete
        // slot (and later clicks stay on it while notes exist), matching the
        // highlight menu exactly.
        if (!selectionMenu.classList.contains('is-note-removing')) armSelectionNoteRemove(range, wholeHids);
        return;
      }
      if (selectionMenu.classList.contains('is-note-removing')) return;
      toggleReadingHighlight();
      if (menuOpen(selectionMenu)) refreshSelectionMenuPosition();
    } else if (action === 'delete-note') {
      deleteSelectionNoteFromMenu();
    } else if (action === 'note') {
      openNoteFromSelectionMenu(triggerEvent);
    } else if (action === 'all-block') {
      selectCurrentBlock();
    } else if (action === 'all') {
      // "Select all" spans blocks far outside the viewport; keep the open
      // desktop toolbar where it was until a new selection gesture.
      if (!(COARSE && COARSE.matches) && menuOpen(selectionMenu)) keepSelectionMenuPosition = true;
      selectAllReading();
    } else if (action === 'search') {
      searchSelectedText(lastSelectedText);
    } else if (action === 'web-search') {
      webSearchText(lastSelectedText);
    } else if (action === 'locate') {
      locateSelectionInView();
    }
  }

  function runInputAction(action) {
    var target = inputMenuTarget;
    if (!target) return;
    var value = target.value || '';
    var range = inputContentRange(target);
    var start = range.start;
    var end = range.end;
    if (action === 'copy') {
      if (end > start) copySelectedText(value.substring(start, end));
      hideInputMenu();
      target.focus();
    } else if (action === 'cut') {
      if (end > start) {
        copySelectedText(value.substring(start, end));
        target.value = value.slice(0, start) + value.slice(end);
        clearInputVirtualSelection();
        try { target.setSelectionRange(start, start); } catch (e) {}
        target.dispatchEvent(new Event('input', {bubbles: true}));
      }
      hideInputMenu();
      target.focus();
    } else if (action === 'paste') {
      target.focus();
      pasteIntoInput(target);
      hideInputMenu();
    } else if (action === 'all') {
      target.focus();
      setInputVirtualSelection(target, 0, target.value.length);
      try { target.setSelectionRange(target.value.length, target.value.length); } catch (e) {}
      updateInputSelectionOverlay(target);
      updateInputMenuButtons();
      showInputMenu(target);
    }
  }

  function pasteIntoInput(target) {
    function insert(text) {
      if (!target || !target.isConnected) return;
      var value = target.value || '';
      var range = inputContentRange(target);
      var start = range.start;
      var end = range.end;
      if (typeof target.setRangeText === 'function') {
        target.setRangeText(text, start, end, 'end');
      } else {
        target.value = value.slice(0, start) + text + value.slice(end);
      }
      clearInputVirtualSelection();
      try { target.setSelectionRange(start + text.length, start + text.length); } catch (e) {}
      target.dispatchEvent(new Event('input', {bubbles: true}));
      updateInputSelectionOverlay(target);
      inputMenu._w = 0;
      inputMenu._h = 0;
    }
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(insert).catch(function () {
        if (lastCopiedText) insert(lastCopiedText);
        else { try { target.focus(); document.execCommand('paste'); } catch (e) {} }
      });
    } else if (lastCopiedText) {
      insert(lastCopiedText);
    } else {
      try { target.focus(); document.execCommand('paste'); } catch (e) {}
    }
  }

  function wireTextMenu(menu) {
    menu.addEventListener('pointerdown', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-selection-action]') : null;
      if (!button) return;
      menuPressActive = true;
      if (menuPressTimer) { clearTimeout(menuPressTimer); menuPressTimer = 0; }
    });
    menu.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-selection-action]') : null;
      if (!button) return;
      event.preventDefault();
      if (menuPressTimer) { clearTimeout(menuPressTimer); menuPressTimer = 0; }
      menuPressActive = false;
      menuActionHandled = true;
      var action = button.getAttribute('data-selection-action');
      if (menu === inputMenu) {
        runInputAction(action);
      } else {
        runSelectionAction(action, event);
        if (action === 'all' || action === 'all-block') scheduleSelectionMenu();
      }
    });
  }
  wireTextMenu(selectionMenu);
  wireTextMenu(inputMenu);

  function releaseMenuPress() {
    if (!menuPressActive) return;
    if (menuPressTimer) clearTimeout(menuPressTimer);
    menuPressTimer = window.setTimeout(function () {
      menuPressTimer = 0;
      menuPressActive = false;
      if (menuActionHandled) { menuActionHandled = false; return; }
      scheduleSelectionMenu();
    }, 100);
  }
  document.addEventListener('pointerup', releaseMenuPress);
  document.addEventListener('pointercancel', releaseMenuPress);

  document.addEventListener('pointerdown', function (event) {
    if (!menuOpen(inputMenu)) return;
    if (inputMenu.contains(event.target)) return;
    hideInputMenu();
  }, true);

  function clearInputPress() {
    if (inputPressTimer) { clearTimeout(inputPressTimer); inputPressTimer = 0; }
    inputPressTarget = null;
  }
  document.addEventListener('pointerdown', function (event) {
    if (event.pointerType !== 'touch' || !COARSE || !COARSE.matches) return;
    var target = textInputFrom(event.target);
    if (!target) return;
    clearInputPress();
    inputPressTarget = target;
    inputPressX = event.clientX;
    inputPressY = event.clientY;
    inputPressTimer = window.setTimeout(function () {
      inputPressTimer = 0;
      var held = inputPressTarget;
      inputPressTarget = null;
      if (held) {
        if (held.value && !inputHasSelection(held)) {
          var pressCharacter = inputCharacterAtPoint(held, inputPressX, inputPressY);
          if (pressCharacter) {
            setInputVirtualSelection(held, pressCharacter[0], pressCharacter[1]);
            updateInputSelectionOverlay(held);
          }
        }
        showInputMenu(held);
      }
    }, 500);
  });
  document.addEventListener('pointermove', function (event) {
    if (!inputPressTimer || !inputPressTarget) return;
    if (Math.abs(event.clientX - inputPressX) + Math.abs(event.clientY - inputPressY) > 8) {
      clearInputPress();
    }
  });
  document.addEventListener('pointerup', clearInputPress);
  document.addEventListener('pointercancel', clearInputPress);

  // Mobile reading selection: long-press selects a word; keep the finger down
  // to extend the range smoothly, with early edge auto-scroll.
  var readingTouchId = null;
  var readingGestureActive = false;
  var readingLastX = 0, readingLastY = 0;
  var readingAutoTime = 0, readingAutoFrame = 0, readingSelectionFrame = 0;
  var readingLastUpdateAt = 0;
  var readingTapId = null, readingTapX = 0, readingTapY = 0, readingTapAt = 0;
  var graphemeSegmenter = null;

  function readingCancelPressTimer() {
    if (readingPressTimer) { clearTimeout(readingPressTimer); readingPressTimer = 0; }
  }
  function readingMatchTouch(list, id) {
    if (id == null) return null;
    for (var i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
    return null;
  }
  function readingStopFrames() {
    if (readingAutoFrame) { cancelAnimationFrame(readingAutoFrame); readingAutoFrame = 0; }
    if (readingSelectionFrame) { cancelAnimationFrame(readingSelectionFrame); readingSelectionFrame = 0; }
  }
  function readingEndTouch(event) {
    var wasActive = readingGestureActive;
    if (wasActive && event && event.cancelable) {
      try { event.preventDefault(); } catch (e) {}
    }
    if (wasActive) {
      suppressClickUntil = Date.now() + 400;
      suppressClickTarget = event ? event.target : null;
    }
    readingCancelPressTimer();
    readingTouchId = null;
    readingGestureActive = false;
    readingDragging = false;
    readingStopFrames();
    document.documentElement.classList.remove('is-reading-selecting');
    if (wasActive && customSelectionRange && !customSelectionRange.collapsed) {
      stabilizeReadingSelectionLayout();
      scheduleCustomSelectionOverlayRefresh();
      if (menuOpen(selectionMenu)) scheduleSelectionMenuPositionRefresh();
    }
  }
  function readingCaretAtPoint(x, y) {
    var vv = window.visualViewport;
    var vx = vv ? vv.offsetLeft : 0;
    var vy = vv ? vv.offsetTop : 0;
    var vw = vv ? vv.width : document.documentElement.clientWidth;
    var vh = vv ? vv.height : window.innerHeight;
    var minX = vx + 6, maxX = vx + vw - 6;
    var minY = vy + 6, maxY = vy + vh - 6;
    var cx = Math.min(maxX, Math.max(minX, x));
    var cy = Math.min(maxY, Math.max(minY, y));
    var outsideY = y < minY || y > maxY;
    var nearEdgeY = y <= vy + 72 || y >= vy + vh - 72;
    var caret = caretRangeAtPoint(cx, cy);
    var el = caret && caret.startContainer
      ? (caret.startContainer.nodeType === 1 ? caret.startContainer : caret.startContainer.parentElement)
      : null;
    if (caret && el && readingBlockFrom(el)) return caret;
    if (!outsideY && !nearEdgeY) return null;
    // A finger beyond the top or bottom edge has no hit-testable point in the
    // viewport. Probe inward from the clamped edge until a readable line is hit.
    var dir = y < vy + vh / 2 ? 1 : -1;
    var span = Math.min(vh * 0.4, 260);
    for (var d = 18; d <= span; d += 18) {
      var py = cy + dir * d;
      if (py < vy + 2 || py > vy + vh - 2) break;
      caret = caretRangeAtPoint(cx, py);
      el = caret && caret.startContainer
        ? (caret.startContainer.nodeType === 1 ? caret.startContainer : caret.startContainer.parentElement)
        : null;
      if (caret && el && readingBlockFrom(el)) return caret;
    }
    return null;
  }
  function updateReadingSelectionAt(x, y) {
    if (!readingGestureActive || !readingAnchorRange) return;
    var caret = readingCaretAtPoint(x, y);
    if (!caret || !caret.startContainer) return;
    var caretEl = caret.startContainer.nodeType === 1 ? caret.startContainer : caret.startContainer.parentElement;
    if (!caretEl || !readingBlockFrom(caretEl)) return;
    var cmp = readingAnchorRange.comparePoint(caret.startContainer, caret.startOffset);
    if (cmp === 0) return;
    var range = document.createRange();
    if (cmp < 0) {
      range.setStart(caret.startContainer, caret.startOffset);
      range.setEnd(readingAnchorRange.endContainer, readingAnchorRange.endOffset);
      customSelectionFocusAtStart = true;
    } else {
      range.setStart(readingAnchorRange.startContainer, readingAnchorRange.startOffset);
      range.setEnd(caret.startContainer, caret.startOffset);
      customSelectionFocusAtStart = false;
    }
    if (range.collapsed) return;
    applyCustomSelection(range);
  }
  function readingAutoScrollTick(now) {
    if (!readingGestureActive) { readingAutoFrame = 0; return; }
    var dt = readingAutoTime ? Math.min(32, now - readingAutoTime) : 16;
    readingAutoTime = now;
    var vv = window.visualViewport;
    var vy = vv ? vv.offsetTop : 0;
    var vh = vv ? vv.height : window.innerHeight;
    var zone = Math.min(240, Math.max(140, vh * 0.24));
    var bottomStart = vy + vh - zone;
    var topEnd = vy + zone;
    var speed = 0;
    if (readingLastY > bottomStart) {
      var r = Math.min(1, (readingLastY - bottomStart) / zone);
      speed = 60 + 1040 * r * r;
    } else if (readingLastY < topEnd) {
      var r2 = Math.min(1, (topEnd - readingLastY) / zone);
      speed = -(60 + 1040 * r2 * r2);
    }
    if (speed) {
      var before = window.scrollY || document.documentElement.scrollTop || 0;
      window.scrollBy({top: speed * dt / 1000, left: 0, behavior: 'instant'});
      var after = window.scrollY || document.documentElement.scrollTop || 0;
      var nowMs = performance.now();
      if (after !== before && nowMs - readingLastUpdateAt >= 42) {
        readingLastUpdateAt = nowMs;
        updateReadingSelectionAt(readingLastX, readingLastY);
      }
    }
    readingAutoFrame = requestAnimationFrame(readingAutoScrollTick);
  }
  function queueReadingSelectionUpdate() {
    if (readingSelectionFrame) return;
    readingSelectionFrame = requestAnimationFrame(function tick(now) {
      readingSelectionFrame = 0;
      if (!readingGestureActive) return;
      var t = typeof now === 'number' ? now : performance.now();
      if (t - readingLastUpdateAt < 30) {
        readingSelectionFrame = requestAnimationFrame(tick);
        return;
      }
      readingLastUpdateAt = t;
      updateReadingSelectionAt(readingLastX, readingLastY);
    });
  }
  function beginReadingSelection(x, y) {
    var selection = characterRangeAtPoint(x, y);
    if (!selection || selection.collapsed) { readingEndTouch(null); return; }
    // A long press that has just become a new body selection is no longer a
    // scroll or a tap outside the open highlight menu. Dismiss that menu with
    // its ordinary text-menu exit so it closes correctly while the new
    // selection overlay and selection toolbar begin their own entrance.
    if (noteMenuState) closeHighlightMenu(false);
    if (menuOpen(selectionMenu) && selectionMenuFullyOutsideViewport()) {
      // The old selection and its menu are entirely off-screen.  Open the new
      // selection's menu as a fresh entrance at its own place instead of
      // animating the hidden old card in from outside the screen.
      if (selectionMenu._hideTimer) { clearTimeout(selectionMenu._hideTimer); selectionMenu._hideTimer = 0; }
      selectionMenu.classList.remove('is-closing');
      selectionMenu.classList.remove('is-entering');
      selectionMenu.hidden = true;
      selectionMenu._w = 0;
      selectionMenu._h = 0;
    }
    selectionMenuPlacement = null;
    readingAnchorRange = selection.cloneRange();
    customSelectionFocusAtStart = false;
    readingGestureActive = true;
    readingDragging = true;
    readingLastX = x; readingLastY = y;
    readingTapId = null;
    readingLastUpdateAt = performance.now();
    document.documentElement.classList.add('is-reading-selecting');
    applyCustomSelection(selection);
    readingAutoTime = performance.now();
    if (!readingAutoFrame) readingAutoFrame = requestAnimationFrame(readingAutoScrollTick);
  }
  document.addEventListener('touchstart', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (!document.documentElement.classList.contains('touch-reading-select')) return;
    readingCancelPressTimer();
    if (event.touches.length !== 1) {
      if (readingGestureActive) readingEndTouch(event);
      return;
    }
    var target = event.target;
    if (!target || !target.closest) return;
    var readingChrome = target.closest('.reading-settings,.toolbar-options,#back-link,.page-scrollbar');
    if (customSelectionRange && !target.closest('.text-select-menu') && !readingChrome) {
      if (target.closest('.book-search,input,textarea,select')) {
        clearCustomSelection();
      } else {
        var tap = event.touches[0];
        readingTapId = tap.identifier;
        readingTapX = tap.clientX;
        readingTapY = tap.clientY;
        readingTapAt = performance.now();
      }
    }
    if (target.closest('.book-search,.text-select-menu,.page-scrollbar,.reading-settings,.toolbar-options,#theme-toggle,#back-link,.toc,.book-downloads,input,textarea,button,a,select,label,summary,[hidden]')) return;
    if (!readingBlockFrom(target)) return;
    var t = event.touches[0];
    readingPressX = t.clientX; readingPressY = t.clientY;
    readingTouchId = t.identifier;
    readingPressTimer = window.setTimeout(function () {
      readingPressTimer = 0;
      if (readingTouchId === null) return;
      beginReadingSelection(readingPressX, readingPressY);
    }, 380);
  }, {passive: true});
  document.addEventListener('touchmove', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (readingTapId !== null) {
      var tapTouch = readingMatchTouch(event.touches, readingTapId);
      if (tapTouch && Math.abs(tapTouch.clientX - readingTapX) + Math.abs(tapTouch.clientY - readingTapY) > 8) {
        readingTapId = null;
      }
    }
    if (readingPressTimer) {
      var pending = readingMatchTouch(event.touches, readingTouchId);
      if (pending && Math.abs(pending.clientX - readingPressX) + Math.abs(pending.clientY - readingPressY) > 8) {
        readingCancelPressTimer();
        readingTouchId = null;
      }
    }
    if (!readingGestureActive) return;
    var touch = readingMatchTouch(event.touches, readingTouchId);
    if (!touch) return;
    if (event.cancelable) event.preventDefault();
    readingLastX = touch.clientX;
    readingLastY = touch.clientY;
    queueReadingSelectionUpdate();
  }, {passive: false});
  document.addEventListener('touchend', function (event) {
    if (!COARSE || !COARSE.matches) return;
    var ourGesture = readingTouchId !== null && readingMatchTouch(event.changedTouches, readingTouchId);
    var tapEnded = readingTapId !== null && readingMatchTouch(event.changedTouches, readingTapId);
    if (!ourGesture && !tapEnded) return;
    var wasGesture = !!(ourGesture && readingGestureActive);
    if (ourGesture && (readingPressTimer || readingGestureActive)) {
      if (readingGestureActive) updateReadingSelectionAt(readingLastX, readingLastY);
      readingEndTouch(event);
      if (customSelectionRange && !customSelectionRange.collapsed) scheduleSelectionMenu();
    } else if (ourGesture) {
      readingCancelPressTimer();
      readingTouchId = null;
    }
    if (tapEnded) {
      readingTapId = null;
      if (!wasGesture && !readingGestureActive && customSelectionRange
          && performance.now() - readingTapAt < 380) {
        // A quick tap on the marked group is handed over in place by the click
        // handler. Keep the custom selection and its toolbar alive until then,
        // exactly as a mouse press does on desktop; otherwise this earlier
        // clear would start the exit animation and suppress the hand-over.
        if (!selectionMenuTapPending) clearCustomSelection();
      }
    }
  });
  document.addEventListener('touchcancel', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (readingTapId !== null && readingMatchTouch(event.changedTouches, readingTapId)) readingTapId = null;
    if (readingTouchId !== null && !readingMatchTouch(event.changedTouches, readingTouchId)) return;
    if (!readingPressTimer && !readingGestureActive) return;
    readingEndTouch(event);
  });

  // Mobile search-field selection: no native handles in the search input.
  var inputSelectTouchId = null, inputSelectTimer = 0, inputSelectActive = false;
  var inputSelectTarget = null, inputSelectAnchorStart = 0, inputSelectAnchorEnd = 0;
  var inputSelectLastX = 0, inputSelectLastY = 0, inputSelectFrame = 0;
  var inputSelectStartX = 0, inputSelectStartY = 0, inputSelectMoved = false;
  var inputSelectTapIndex = 0, inputSelectTapPending = false;
  var inputSelectScrolling = false, inputSelectScrollStartTop = 0;
  var inputSelectScrollVelocity = 0, inputSelectScrollLastTime = 0, inputSelectScrollFrame = 0;
  var inputMenuCaretStart = 0, inputMenuCaretEnd = 0;

  function inputSelectCancelTimer() {
    if (inputSelectTimer) { clearTimeout(inputSelectTimer); inputSelectTimer = 0; }
  }
  function inputSelectMatchTouch(list, id) {
    if (id == null) return null;
    for (var i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
    return null;
  }
  function inputSelectStopScrollMomentum() {
    if (inputSelectScrollFrame) {
      cancelAnimationFrame(inputSelectScrollFrame);
      inputSelectScrollFrame = 0;
    }
    inputSelectScrollVelocity = 0;
  }
  function inputSelectScrollWithTouch(input, touch) {
    var now = performance.now();
    var dt = Math.max(1, now - inputSelectScrollLastTime);
    var before = input.scrollTop;
    var max = Math.max(0, input.scrollHeight - input.clientHeight);
    input.scrollTop = Math.max(0, Math.min(max, inputSelectScrollStartTop - (touch.clientY - inputSelectStartY)));
    var actual = input.scrollTop - before;
    var dy = touch.clientY - inputSelectLastY;
    var instant = Math.abs(actual) > .01 ? dy / dt : 0;
    inputSelectScrollVelocity = inputSelectScrollVelocity * .55 + instant * .45;
    inputSelectLastY = touch.clientY;
    inputSelectScrollLastTime = now;
  }
  function inputSelectStartScrollMomentum(input) {
    var velocity = inputSelectScrollVelocity;
    inputSelectStopScrollMomentum();
    if (!(Math.abs(velocity) > .06)) return;
    var last = performance.now();
    function step(now) {
      inputSelectScrollFrame = 0;
      var dt = Math.max(1, Math.min(32, now - last));
      last = now;
      var before = input.scrollTop;
      input.scrollTop = before - velocity * dt;
      if (Math.abs(input.scrollTop - before) < .01) {
        inputSelectScrollVelocity = 0;
        return;
      }
      velocity *= Math.exp(-dt / 190);
      inputSelectScrollVelocity = velocity;
      if (Math.abs(velocity) < .02) return;
      inputSelectScrollFrame = requestAnimationFrame(step);
    }
    inputSelectScrollFrame = requestAnimationFrame(step);
  }
  function inputMirrorWidth(input, text) {
    var cs = getComputedStyle(input);
    var mirror = getInputMeasureMirror();
    var fontProps = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'textTransform', 'fontKerning'];
    for (var i = 0; i < fontProps.length; i++) mirror.style[fontProps[i]] = cs[fontProps[i]];
    mirror.textContent = text;
    return mirror.getBoundingClientRect().width;
  }
  function inputCaretIndexAt(input, clientX, clientY) {
    if (input.tagName === 'TEXTAREA') return textareaPointToIndex(input, clientX, clientY);
    var value = input.value || '';
    var rect = input.getBoundingClientRect();
    var cs = getComputedStyle(input);
    var borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    var padLeft = parseFloat(cs.paddingLeft) || 0;
    var x = clientX - (rect.left + borderLeft + padLeft) + input.scrollLeft;
    var lo = 0, hi = value.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (inputMirrorWidth(input, value.substring(0, mid)) <= x) lo = mid;
      else hi = mid - 1;
    }
    return Math.max(0, Math.min(value.length, lo));
  }
  function inputHitIndexAt(input, clientX, clientY) {
    var value = input.value || '';
    if (!value) return -1;
    if (input.tagName === 'TEXTAREA') {
      var ir = input.getBoundingClientRect();
      if (clientX < ir.left || clientX > ir.right || clientY < ir.top || clientY > ir.bottom) return -1;
      var boxes = textareaRangeClientRects(input, 0, value.length);
      if (boxes.length) {
        var top = Infinity, bottom = -Infinity;
        for (var bi = 0; bi < boxes.length; bi++) { top = Math.min(top, boxes[bi].top); bottom = Math.max(bottom, boxes[bi].bottom); }
        if (clientY < top - 2 || clientY > bottom + 2) return -1;
      }
      return textareaPointToIndex(input, clientX, clientY);
    }
    var rect = input.getBoundingClientRect();
    var cs = getComputedStyle(input);
    var borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    var padLeft = parseFloat(cs.paddingLeft) || 0;
    var x = clientX - (rect.left + borderLeft + padLeft) + input.scrollLeft;
    // Padding or blank space beyond the laid-out text is not a character;
    // do not clamp such a press onto the final glyph.
    if (x < 0 || x >= inputMirrorWidth(input, value)) return -1;
    return inputCaretIndexAt(input, clientX, clientY);
  }
  function inputCharacterAtPoint(input, clientX, clientY) {
    var value = input.value || '';
    if (!value) return null;
    var idx = input.tagName === 'TEXTAREA'
      ? inputHitIndexAt(input, clientX, clientY)
      : inputCaretIndexAt(input, clientX, clientY);
    if (idx < 0) return null;
    var first = textGraphemeBounds(value, Math.min(value.length - 1, idx));
    if (!first) return null;
    var candidates = [first];
    if (first[0] > 0) candidates.push(textGraphemeBounds(value, first[0] - 1));
    if (first[1] < value.length) candidates.push(textGraphemeBounds(value, first[1]));
    var box = input.getBoundingClientRect();
    var cs = getComputedStyle(input);
    var baseLeft = box.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0) - (input.scrollLeft || 0);
    var chosen = first, best = Infinity;
    for (var ci = 0; ci < candidates.length; ci++) {
      var cb = candidates[ci];
      if (!cb) continue;
      var rects;
      if (input.tagName === 'TEXTAREA') {
        rects = textareaRangeClientRects(input, cb[0], cb[1]);
      } else {
        var left = baseLeft + inputMirrorWidth(input, value.substring(0, cb[0]));
        var right = baseLeft + inputMirrorWidth(input, value.substring(0, cb[1]));
        rects = [{left: left, right: right, top: box.top, bottom: box.bottom}];
      }
      for (var ri = 0; ri < rects.length; ri++) {
        var rect = rects[ri];
        var dx = clientX < rect.left ? rect.left - clientX : (clientX > rect.right ? clientX - rect.right : 0);
        var dy = clientY < rect.top ? rect.top - clientY : (clientY > rect.bottom ? clientY - rect.bottom : 0);
        var dist = dx + dy;
        if (dist < best) { best = dist; chosen = cb; }
      }
    }
    return selectableGraphemeBounds(value, chosen[0]);
  }
  function beginInputSelection(input, x, y) {
    var value = input.value || '';
    if (!value) {
      clearInputVirtualSelection();
      updateInputSelectionOverlay(input);
      inputSelectTouchId = null;
      showInputMenu(input);
      return;
    }
    var character = inputCharacterAtPoint(input, x, y);
    if (!character) {
      clearInputVirtualSelection();
      updateInputSelectionOverlay(input);
      inputSelectTouchId = null;
      showInputMenu(input);
      return;
    }
    inputSelectTarget = input;
    inputSelectAnchorStart = character[0];
    inputSelectAnchorEnd = character[1];
    inputSelectActive = true;
    inputSelectMoved = false;
    inputSelectStartX = x;
    inputSelectStartY = y;
    inputSelectLastX = x;
    inputSelectLastY = y;
    try { input.focus({preventScroll: true}); } catch (e) { try { input.focus(); } catch (e2) {} }
    if (inputVirtualTarget !== input && typeof input.selectionStart === 'number'
        && typeof input.selectionEnd === 'number' && input.selectionEnd > input.selectionStart) {
      var nativeStart = input.selectionStart;
      var nativeEnd = input.selectionEnd;
      try { input.setSelectionRange(nativeEnd, nativeEnd); } catch (e) {}
      setInputVirtualSelection(input, nativeStart, nativeEnd);
    }
    if (inputVirtualTarget !== input) {
      setInputVirtualSelection(input, inputSelectAnchorStart, inputSelectAnchorEnd);
      try { input.setSelectionRange(inputSelectAnchorEnd, inputSelectAnchorEnd); } catch (e) {}
    }
    updateInputSelectionOverlay(input);
    showInputMenu(input);
  }
  function updateInputSelectionAt(x, y) {
    var input = inputSelectTarget;
    if (!inputSelectActive || !input || !inputSelectMoved) return;
    var idx = inputCaretIndexAt(input, x, y);
    var s, e;
    if (idx < inputSelectAnchorStart) { s = idx; e = inputSelectAnchorEnd; }
    else if (idx > inputSelectAnchorEnd) { s = inputSelectAnchorStart; e = idx; }
    else { s = inputSelectAnchorStart; e = inputSelectAnchorEnd; }
    if (e <= s) return;
    setInputVirtualSelection(input, s, e);
    try { input.setSelectionRange(e, e); } catch (err) {}
    updateInputSelectionOverlay(input);
    if (menuOpen(inputMenu)) updateInputMenuButtons();
  }
  function inputSelectEnd(event) {
    inputSelectCancelTimer();
    var wasActive = inputSelectActive;
    var input = inputSelectTarget;
    var tapPending = inputSelectTapPending;
    var wasScrolling = inputSelectScrolling && !wasActive;
    inputSelectTapPending = false;
    if (wasActive && event && event.cancelable) {
      try { event.preventDefault(); } catch (e) {}
    }
    if (wasActive) {
      suppressClickUntil = Date.now() + 400;
      suppressClickTarget = event ? event.target : null;
    } else if (input) {
      if (tapPending) {
        try { input.setSelectionRange(inputSelectTapIndex, inputSelectTapIndex); } catch (e) {}
      }
      if (inputVirtualTarget === input) {
        clearInputVirtualSelection();
        updateInputSelectionOverlay(input);
        if (menuOpen(inputMenu)) updateInputMenuButtons();
      }
    }
    inputSelectScrolling = false;
    if (wasScrolling && event && String(event.type || '').indexOf('touchcancel') !== 0) {
      inputSelectStartScrollMomentum(input);
    } else if (!wasScrolling) {
      inputSelectStopScrollMomentum();
    }
    if (inputSelectFrame) { cancelAnimationFrame(inputSelectFrame); inputSelectFrame = 0; }
    inputSelectTouchId = null;
    inputSelectActive = false;
    inputSelectTarget = null;
  }
  function resetInputSelectionFor(input) {
    if (!input || (inputSelectTarget !== input && inputMenuTarget !== input && inputVirtualTarget !== input)) return;
    inputSelectCancelTimer();
    inputSelectStopScrollMomentum();
    inputSelectTouchId = null;
    inputSelectActive = false;
    inputSelectScrolling = false;
    inputSelectTarget = null;
    inputSelectTapPending = false;
    if (inputSelectFrame) { cancelAnimationFrame(inputSelectFrame); inputSelectFrame = 0; }
    if (inputMenuTarget === input) hideInputMenu(true);
    clearInputVirtualSelection();
    clearInputSelectionOverlay();
    inputMenu._w = 0;
    inputMenu._h = 0;
  }
  document.addEventListener('touchstart', function () {
    if (COARSE && COARSE.matches) inputSelectStopScrollMomentum();
  }, {capture: true, passive: true});
  document.addEventListener('touchstart', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (!document.documentElement.classList.contains('touch-reading-select')) return;
    if (event.touches.length !== 1) return;
    var target = event.target;
    if (!target || !target.closest) return;
    var input = target.closest('.book-search-input, .note-composer-input, .note-editor-input');
    var inputViaForm = false;
    if (!input) {
      if (!target.closest('.book-search-form') || target.closest('.book-search-clear')) return;
      input = document.getElementById('book-search-input');
      if (!input || document.activeElement === input) return;
      inputViaForm = true;
    }
    if (document.activeElement !== input) {
      // An unfocused input has pointer-events:none, so the touch starts on the
      // form background and never triggers native input selection. Taps still
      // become the form's native click (search.js focuses the input there);
      // a held press arms our own word selection and drag.
      inputSelectCancelTimer();
      inputSelectTarget = input;
      var firstTouch = event.touches[0];
      inputSelectTapPending = inputViaForm;
      inputSelectTapIndex = inputViaForm ? inputCaretIndexAt(input, firstTouch.clientX, firstTouch.clientY) : 0;
      inputSelectTouchId = firstTouch.identifier;
      inputSelectLastX = firstTouch.clientX;
      inputSelectLastY = firstTouch.clientY;
      inputSelectTimer = window.setTimeout(function () {
        inputSelectTimer = 0;
        if (inputSelectTouchId === null) return;
        beginInputSelection(input, inputSelectLastX, inputSelectLastY);
      }, 380);
      return;
    }
    var noteTextarea = input.tagName === 'TEXTAREA';
    // Once focused, own the whole gesture so native long-press selection or
    // caret dragging cannot interrupt our virtual selection while sliding.
    // Note fields take the same path as the search field; a plain swipe is
    // scrolled inside the textarea by the handler below, while a held press
    // arms the custom selection before the browser can show native handles.
    if (event.cancelable) event.preventDefault();
    inputSelectCancelTimer();
    inputSelectTarget = input;
    var t = event.touches[0];
    var tapIndex = inputCaretIndexAt(input, t.clientX, t.clientY);
    inputSelectTapPending = false;
    inputSelectScrolling = false;
    inputSelectScrollVelocity = 0;
    clearInputVirtualSelection();
    // When DOM focus is present but the keyboard is hidden, a real blur/focus
    // transition is needed to summon it again. Avoid blurring a visible keyboard.
    if (!noteTextarea) {
      var keyboardShown = !!(window.visualViewport
        && window.visualViewport.height < document.documentElement.clientHeight - 80);
      if (!keyboardShown) { try { input.blur(); } catch (e) {} }
      try { input.focus({preventScroll: true}); } catch (e) { try { input.focus(); } catch (e2) {} }
      try { input.setSelectionRange(tapIndex, tapIndex); } catch (e) {}
    } else {
      inputSelectTapPending = true;
      inputSelectTapIndex = tapIndex;
      inputSelectScrollStartTop = input.scrollTop;
      inputSelectScrollLastTime = performance.now();
    }
    updateInputSelectionOverlay(input);
    inputSelectTouchId = t.identifier;
    inputSelectStartX = t.clientX;
    inputSelectStartY = t.clientY;
    inputSelectLastX = t.clientX;
    inputSelectLastY = t.clientY;
    inputSelectTimer = window.setTimeout(function () {
      inputSelectTimer = 0;
      if (inputSelectTouchId === null) return;
      beginInputSelection(input, inputSelectLastX, inputSelectLastY);
    }, 380);
  }, {passive: false});
  document.addEventListener('touchmove', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (inputSelectTouchId === null) return;
    var touch = inputSelectMatchTouch(event.touches, inputSelectTouchId);
    if (!touch) return;
    if (inputSelectTimer) {
      if (Math.abs(touch.clientX - inputSelectLastX) + Math.abs(touch.clientY - inputSelectLastY) > 8) {
        inputSelectCancelTimer();
        var waiting = inputSelectTarget;
        if (waiting && waiting.tagName === 'TEXTAREA') {
          inputSelectTapPending = false;
          inputSelectScrolling = true;
          inputSelectScrollStartTop = waiting.scrollTop;
          inputSelectScrollLastTime = performance.now();
          if (event.cancelable) event.preventDefault();
          inputSelectScrollWithTouch(waiting, touch);
          return;
        }
        inputSelectTouchId = null;
        inputSelectTarget = null;
        inputSelectTapPending = false;
      }
      return;
    }
    if (!inputSelectActive) {
      if (inputSelectScrolling) {
        var scrollInput = inputSelectTarget;
        if (scrollInput) {
          if (event.cancelable) event.preventDefault();
          inputSelectScrollWithTouch(scrollInput, touch);
        }
      }
      return;
    }
    if (event.cancelable) event.preventDefault();
    if (!inputSelectMoved) {
      if (Math.abs(touch.clientX - inputSelectStartX) + Math.abs(touch.clientY - inputSelectStartY) <= 8) return;
      inputSelectMoved = true;
      var input = inputSelectTarget;
      if (typeof input.selectionStart === 'number' && input.selectionEnd > input.selectionStart) {
        try { input.setSelectionRange(input.selectionEnd, input.selectionEnd); } catch (e) {}
      }
      setInputVirtualSelection(input, inputSelectAnchorStart, inputSelectAnchorEnd);
      try { input.setSelectionRange(inputSelectAnchorEnd, inputSelectAnchorEnd); } catch (e) {}
      updateInputSelectionOverlay(input);
      if (menuOpen(inputMenu)) updateInputMenuButtons();
    }
    inputSelectLastX = touch.clientX;
    inputSelectLastY = touch.clientY;
    if (!inputSelectFrame) {
      inputSelectFrame = requestAnimationFrame(function () {
        inputSelectFrame = 0;
        if (inputSelectActive) updateInputSelectionAt(inputSelectLastX, inputSelectLastY);
      });
    }
  }, {passive: false});
  document.addEventListener('touchend', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (inputSelectTouchId === null) return;
    if (!inputSelectMatchTouch(event.changedTouches, inputSelectTouchId)) return;
    inputSelectEnd(event);
  });
  document.addEventListener('touchcancel', function (event) {
    if (!COARSE || !COARSE.matches) return;
    if (inputSelectTouchId === null) return;
    if (!inputSelectMatchTouch(event.changedTouches, inputSelectTouchId)) return;
    inputSelectEnd(event);
  });

  document.addEventListener('beforeinput', function (event) {
    var input = event.target;
    if (!input || (input.tagName !== 'INPUT' && input.tagName !== 'TEXTAREA') || inputVirtualTarget !== input) return;
    if (inputVirtualEnd <= inputVirtualStart) return;
    var type = event.inputType || '';
    if (type === 'insertCompositionText') return;
    var data = null;
    if (type === 'insertText' || type === 'insertReplacementText' || type.indexOf('insertFrom') === 0) {
      data = event.data;
      if (data == null && event.dataTransfer) data = event.dataTransfer.getData('text/plain');
      if (data == null) data = '';
    } else if (type.indexOf('delete') === 0) {
      data = '';
    } else {
      return;
    }
    if (!event.cancelable) return;
    event.preventDefault();
    var start = inputVirtualStart;
    var end = inputVirtualEnd;
    var value = input.value || '';
    var text = data || '';
    try {
      input.setRangeText(text, start, end, 'end');
    } catch (e) {
      input.value = value.slice(0, start) + text + value.slice(end);
    }
    clearInputVirtualSelection();
    try { input.setSelectionRange(start + text.length, start + text.length); } catch (e) {}
    updateInputSelectionOverlay(input);
    if (menuOpen(inputMenu)) updateInputMenuButtons();
    try {
      input.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: type, data: data}));
    } catch (e) {
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }
  }, true);

  document.addEventListener('compositionstart', function (event) {
    var input = event.target;
    if (!input || inputVirtualTarget !== input || inputVirtualEnd <= inputVirtualStart) return;
    var start = inputVirtualStart;
    var end = inputVirtualEnd;
    try { input.setSelectionRange(start, end); } catch (e) {}
    clearInputVirtualSelection();
    updateInputSelectionOverlay(input);
    if (inputMenuTarget === input) hideInputMenu();
  });

  document.addEventListener('focusout', function (event) {
    var target = event.target;
    if (!target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) return;
    if (target !== inputVirtualTarget && target !== inputMenuTarget) return;
    var next = event.relatedTarget;
    if (next && inputMenu.contains(next)) return;
    clearInputVirtualSelection();
    clearInputSelectionOverlay();
    inputMenu._w = 0;
    inputMenu._h = 0;
    if (inputMenuTarget === target && menuOpen(inputMenu)) hideInputMenu();
  });

  document.addEventListener('input', function (event) {
    var input = event.target;
    if (!input || (input.tagName !== 'INPUT' && input.tagName !== 'TEXTAREA') || inputMenuTarget !== input || !menuOpen(inputMenu)) return;
    if (!inputHasSelection(input)) {
      hideInputMenu();
      return;
    }
    updateInputMenuButtons();
  });

  document.addEventListener('keydown', function (event) {
    var input = event.target;
    if (!input || (input.tagName !== 'INPUT' && input.tagName !== 'TEXTAREA')) return;
    if (input !== inputVirtualTarget && input !== inputMenuTarget) return;
    var key = event.key || '';
    var navKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
    if (navKeys.indexOf(key) >= 0) {
      if (input === inputVirtualTarget) {
        clearInputVirtualSelection();
        updateInputSelectionOverlay(input);
      }
      if (inputMenuTarget === input) hideInputMenu();
      return;
    }
    if (key === 'Escape' || key === 'Enter' || key === 'Tab') {
      if (key === 'Tab' && input === inputVirtualTarget) {
        clearInputVirtualSelection();
        updateInputSelectionOverlay(input);
      }
      if (inputMenuTarget === input) hideInputMenu();
      return;
    }
    var modifiers = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'AltGraph', 'OS', 'Fn'];
    if (modifiers.indexOf(key) < 0 && inputMenuTarget === input) hideInputMenu();
  });

  document.addEventListener('selectionchange', scheduleSelectionMenu);

  document.addEventListener('selectionchange', function () {
    var input = activeTextInput();
    if (input && inputVirtualTarget === input) {
      var start = input.selectionStart;
      var end = input.selectionEnd;
      if (typeof start !== 'number' || typeof end !== 'number') return;
      if (start !== inputVirtualEnd || end !== inputVirtualEnd) {
        // Native caret movement (e.g. a phone keyboard's trackpad or
        // space-bar swipe) or native text selection changed the field without
        // our virtual-selection code. Cancel the custom selection and menu.
        if (end > start) {
          try { input.setSelectionRange(end, end); } catch (e) {}
        }
        clearInputVirtualSelection();
        updateInputSelectionOverlay(input);
        if (inputMenuTarget === input && menuOpen(inputMenu)) hideInputMenu();
      }
      return;
    }
    if (input && inputMenuTarget === input && menuOpen(inputMenu) && !inputHasSelection(input)) {
      var s = input.selectionStart;
      var e = input.selectionEnd;
      if (typeof s === 'number' && typeof e === 'number'
          && (s !== inputMenuCaretStart || e !== inputMenuCaretEnd)) {
        hideInputMenu();
      }
    }
  });

  function selectionTargetIsReading(target) {
    var el = target && target.nodeType === 1 ? target : (target ? target.parentElement : null);
    if (!el || !el.closest) return false;
    if (el.closest('input,textarea,select,[contenteditable="true"],.text-select-menu')) return false;
    if (el.closest('a,button,.toc,.book-downloads,.book-search,.page-scrollbar,.reading-settings,.toolbar-options,#theme-toggle,#back-link,.note-composer,.note-editor-layer,.note-confirm-layer,.note-preview')) return false;
    return !!el.closest('p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,li,td,th,dd,dt');
  }

  var desktopSelectionPressed = false;
  document.addEventListener('pointerdown', function (event) {
    if (COARSE && COARSE.matches) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
    var target = event.target;
    if (!target || !target.closest) return;
    keepSelectionMenuPosition = false;
    desktopSelectionPressed = false;
    if (target.closest('.book-search-input, .note-composer-input, .note-editor-input')) {
      desktopSelectionPressed = true;
      document.documentElement.classList.add('has-input-selection');
      return;
    }
    if (selectionTargetIsReading(target)) {
      desktopSelectionPressed = true;
      document.documentElement.classList.add('has-custom-selection');
    }
  }, true);
  document.addEventListener('pointerup', function () { desktopSelectionPressed = false; }, true);
  document.addEventListener('pointercancel', function () { desktopSelectionPressed = false; }, true);
  document.addEventListener('keydown', function (event) {
    if (event.shiftKey || event.key.indexOf('Arrow') === 0
        || event.key === 'Home' || event.key === 'End'
        || event.key === 'PageUp' || event.key === 'PageDown'
        || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) {
      keepSelectionMenuPosition = false;
    }
  }, true);

  document.addEventListener('selectstart', function (event) {
    var target = event.target;
    if (COARSE && COARSE.matches) {
      if (!document.documentElement.classList.contains('touch-reading-select')) return;
      if (target && target.closest && target.closest('.book-search-input, .note-composer-input, .note-editor-input')) event.preventDefault();
      return;
    }
    if (target && target.closest && target.closest('.book-search-input, .note-composer-input, .note-editor-input')) {
      document.documentElement.classList.add('has-input-selection');
      return;
    }
    if (selectionTargetIsReading(target)) document.documentElement.classList.add('has-custom-selection');
  });

  document.addEventListener('selectionchange', function () {
    if (COARSE && COARSE.matches) return;
    var activeInput = activeTextInput();
    if (activeInput && activeInput.selectionEnd > activeInput.selectionStart) {
      document.documentElement.classList.add('has-input-selection');
    }
    var sel = window.getSelection();
    if (selectionIsReading(sel)) document.documentElement.classList.add('has-custom-selection');
  });
  document.addEventListener('selectionchange', function () {
    updateInputSelectionOverlay(activeTextInput());
  });
  document.addEventListener('mouseup', function (event) {
    updateInputSelectionOverlay(activeTextInput());
    if (COARSE && COARSE.matches) return;
    if (!(event.target && event.target.closest && event.target.closest('.text-select-menu'))) {
      scheduleSelectionMenu();
    }
    window.requestAnimationFrame(function () {
      if (!selectionOverlayActive) document.documentElement.classList.remove('has-custom-selection');
      if (!inputHasSelection(activeTextInput())) document.documentElement.classList.remove('has-input-selection');
    });
  });
  document.addEventListener('touchend', function () {
    updateInputSelectionOverlay(activeTextInput());
  });
  var searchInputForOverlay = document.getElementById('book-search-input');
  [noteComposerInput, noteEditorInput].forEach(function (noteInput) {
    ['input', 'keyup', 'focus', 'scroll', 'mouseup', 'select'].forEach(function (name) {
      noteInput.addEventListener(name, function () { updateInputSelectionOverlay(noteInput); });
    });
    noteInput.addEventListener('blur', function () { updateInputSelectionOverlay(null); });
  });
  if (searchInputForOverlay) {
    ['input', 'keyup', 'focus'].forEach(function (name) {
      searchInputForOverlay.addEventListener(name, function () {
        updateInputSelectionOverlay(searchInputForOverlay);
      });
    });
    searchInputForOverlay.addEventListener('scroll', function () {
      updateInputSelectionOverlay(searchInputForOverlay);
    });
    searchInputForOverlay.addEventListener('blur', function () {
      updateInputSelectionOverlay(null);
      if (readingLayoutReleasePending && !customSelectionRange && !readingGestureActive) {
        readingLayoutReleasePending = false;
        document.documentElement.classList.remove('has-reading-selection');
      }
    });
  }
  function refreshViewportOverlay() {
    var sel = window.getSelection();
    if ((customSelectionRange && !customSelectionRange.collapsed) || selectionIsReading(sel)) {
      scheduleCustomSelectionOverlayRefresh();
    } else if (selectionOverlayActive) {
      scheduleOverlayLayout();
    }
  }
  function refreshHiddenSelectionOnScroll() {
    if (!selectionOverlayActive || selectionOverlayRects.length) return;
    var sy = window.scrollY || window.pageYOffset || 0;
    var vh = window.innerHeight;
    if (!selectionDocBounds || selectionDocBounds.bottom < sy - 160 || selectionDocBounds.top > sy + vh + 160) return;
    scheduleCustomSelectionOverlayRefresh();
  }
  function refreshReadingSelectionForLayoutChange() {
    if (menuOpen(selectionMenu) || selectionOverlayActive
        || (customSelectionRange && !customSelectionRange.collapsed)
        || selectionIsReading(window.getSelection())) {
      refreshViewportOverlay();
      if (menuOpen(selectionMenu)) scheduleSelectionMenuPositionRefresh();
    }
  }
  var selectionScrollSettleTimer = 0;
  function refreshSelectionAfterScrollSettle() {
    if (selectionScrollSettleTimer) window.clearTimeout(selectionScrollSettleTimer);
    selectionScrollSettleTimer = window.setTimeout(function () {
      selectionScrollSettleTimer = 0;
      if (readingGestureActive) return;
      refreshReadingSelectionForLayoutChange();
    }, 120);
  }
  window.addEventListener('load', function () {
    selectionBlockCache = null;
    var warm = function () { if (!selectionBlockCache) buildSelectionBlockCache(); };
    if (window.requestIdleCallback) window.requestIdleCallback(warm, {timeout: 300});
    window.setTimeout(warm, 320);
    refreshReadingSelectionForLayoutChange();
  });
  window.addEventListener('foliaroom-reading-layout-change', function () {
    selectionBlockCache = null;
    selectionStartCache.node = null;
    selectionEndCache.node = null;
    refreshReadingSelectionForLayoutChange();
  });
  if (document.fonts) {
    if (document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(refreshReadingSelectionForLayoutChange, refreshReadingSelectionForLayoutChange);
    }
    if (document.fonts.addEventListener) {
      document.fonts.addEventListener('loadingdone', refreshReadingSelectionForLayoutChange);
    }
  }
  window.addEventListener('scroll', function () {
    if (!readingGestureActive) {
      updateSelectionMenuPin();
      // Scrolling itself only moves the document-absolute overlay and menu.
      // Re-measure after motion settles so a block revealed by
      // content-visibility cannot make the highlight shake on every frame.
      scheduleOverlayLayout();
      refreshHiddenSelectionOnScroll();
      refreshSelectionAfterScrollSettle();
      refreshInputMenuPosition();
    }
    updateInputSelectionOverlay(activeTextInput());
  }, {passive: true});
  window.addEventListener('resize', function () {
    selectionBlockCache = null;
    selectionStartCache.node = null;
    selectionEndCache.node = null;
    if (COARSE && COARSE.matches && customSelectionRange && !customSelectionRange.collapsed) {
      scheduleCustomSelectionOverlayRefresh();
      scheduleSelectionMenuPositionRefresh();
    } else {
      clearSelectionOverlay();
      scheduleSelectionMenu();
    }
    updateSelectionMenuPin();
    refreshInputMenuPosition();
    updateInputSelectionOverlay(activeTextInput());
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      refreshViewportOverlay();
      scheduleSelectionMenuPositionRefresh();
      refreshInputMenuPosition();
      updateInputSelectionOverlay(activeTextInput());
    });
    window.visualViewport.addEventListener('scroll', function () {
      updateSelectionMenuPin();
      scheduleOverlayLayout();
      refreshHiddenSelectionOnScroll();
      refreshSelectionAfterScrollSettle();
      refreshInputMenuPosition();
      updateInputSelectionOverlay(activeTextInput());
    });
  }
  // Links (notably the download cards) would otherwise start the browser's
  // native drag-and-drop on movement, which cancels the pointer press before
  // its drag offset can follow the pointer.
  document.addEventListener('dragstart', function (event) {
    if ((pressEl && pressEl.contains(event.target))
        || (containerEl && containerEl.contains(event.target))) {
      event.preventDefault();
    }
  });

  function openNoteFromSelectionMenu(triggerEvent) {
    var range = readingSelectionRange();
    var segments = range ? selectionReadingHighlightSegments(range) : [];
    var notedHids = selectionNoteHids(segments);
    var hid = (notedHids.length ? notedHids[0] : selectionNoteTargetHid(segments)) || selectionNoteCard._hid;
    if (notedHids.length > 1 && triggerEvent && triggerEvent.target && triggerEvent.target.closest) {
      var picked = triggerEvent.target.closest('.note-strip-segment');
      var pickedHid = picked ? (picked.getAttribute('data-note-hid') || '') : '';
      if (pickedHid && notedHids.indexOf(pickedHid) >= 0) hid = pickedHid;
    }
    if (!hid) return;
    var mark = findReadingMark(hid);
    if (!mark) return;
    var fromRect = selectionNoteCard.getBoundingClientRect();
    var previewSeed = notePreviewSeedFor(selectionNoteButton.querySelector('.note-strip-text'), hid);
    if (COARSE && COARSE.matches) {
      hideSelectionMenu();
      if (notedHids.length > 1) {
        // The touch editor shows one field per noted highlight in the selection.
        openNoteEditor(hid, mark, fromRect, null, notedHids);
      } else {
        beginNote(hid);
        openNoteEditor(hid, mark, fromRect);
      }
    } else {
      hideSelectionMenu();
      openNoteComposer(hid, mark, fromRect.width, true, fromRect.left + fromRect.width / 2, fromRect, previewSeed);
    }
  }

  function highlightGroupMarks(hid) {
    var marks = document.querySelectorAll('mark.reading-highlight');
    var result = [];
    for (var i = 0; i < marks.length; i++) {
      if (marks[i].getAttribute('data-highlight-id') === hid) result.push(marks[i]);
    }
    return result;
  }

  function highlightGroupRange(hid) {
    var marks = highlightGroupMarks(hid);
    if (!marks.length) return null;
    var first = marks[0];
    var last = marks[marks.length - 1];
    var range = document.createRange();
    try {
      range.setStart(first, 0);
      range.setEnd(last, last.childNodes.length);
    } catch (e) { return null; }
    return range;
  }

  function selectHighlightBlockFromNoteMenu(hid) {
    var range = highlightGroupRange(hid);
    if (!range) return;
    if (COARSE && COARSE.matches) {
      applyCustomSelection(range);
    } else {
      var sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(range);
    }
    closeHighlightMenu(false);
    selectCurrentBlock();
    scheduleSelectionMenu();
  }

  function locateHighlightInView(hid) {
    var marks = highlightGroupMarks(hid);
    if (!marks.length) return;
    var rect = marks[0].getBoundingClientRect();
    var vh = window.innerHeight;
    var offset = Math.max(24, Math.min(vh * 0.28, (vh - rect.height) / 2));
    var maxTop = Math.max(0, document.documentElement.scrollHeight - vh);
    var target = Math.max(0, Math.min(maxTop, (window.scrollY || window.pageYOffset || 0) + rect.top - offset));
    window.scrollTo({top: target, behavior: reduceMotion && reduceMotion.matches ? 'auto' : 'smooth'});
  }

  // ---- Reading note UI wiring ------------------------------------------
  // Pressing either part of the note capsule colours only that part's
  // content. The wrapper keeps the card's ordinary press feedback (scale and
  // the edge that follows the pointer), so the two parts never light up
  // together and the open trash slot alone never holds the edge accent.
  function setNotePartPressing(part) {
    var active = document.querySelectorAll('.highlight-note-open.is-note-part-pressing, .highlight-note-trash.is-note-part-pressing');
    for (var i = 0; i < active.length; i++) {
      if (active[i] !== part) active[i].classList.remove('is-note-part-pressing');
    }
    if (part) part.classList.add('is-note-part-pressing');
  }
  document.addEventListener('pointerdown', function (event) {
    var target = event.target;
    var part = target && target.closest ? target.closest('.highlight-note-open, .highlight-note-trash') : null;
    if (part) setNotePartPressing(part);
  }, true);
  document.addEventListener('pointerup', function () { setNotePartPressing(null); }, true);
  document.addEventListener('pointercancel', function () { setNotePartPressing(null); }, true);
  window.addEventListener('blur', function () { setNotePartPressing(null); });
  highlightMenu.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('button[data-highlight-action]') : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (!noteMenuState) return;
    var st = noteMenuState;
    var liveMark = findReadingMark(st.hid);
    if (liveMark) st.mark = liveMark;
    var action = button.getAttribute('data-highlight-action');
    if (action === 'unhighlight') {
      // With a note on the highlight the first click never removes anything:
      // it opens the note capsule's trash slot instead. Once that slot is
      // open, further clicks on the highlighter card leave it open. Only after
      // the note has been deleted with the trash slot (or when there never
      // was a note) does this card remove the highlight and let the toolbar
      // exit normally.
      if (hasReadingNote(st.hid)) {
        armNoteRemove();
        return;
      }
      highlightCancelButton.setAttribute('aria-pressed', 'false');
      cancelHighlightGroup(st.hid);
    } else if (action === 'delete-note') {
      deleteNoteFromHighlightMenu(st.hid);
    } else if (action === 'note') {
      var fromRect = highlightNoteCard.getBoundingClientRect();
      var previewSeed = notePreviewSeedFor(highlightNoteButton.querySelector('.note-strip-text'), st.hid);
      cancelHoverPreview();
      hideNotePreview();
      if (COARSE && COARSE.matches) {
        dismissHighlightMenuForNote(true);
        beginNote(st.hid);
        openNoteEditor(st.hid, st.mark, null);
      } else {
        dismissHighlightMenuForNote();
        openNoteComposer(st.hid, st.mark, fromRect.width, true, fromRect.left + fromRect.width / 2, fromRect, previewSeed);
      }
    } else if (action === 'copy') {
      var copyText = readingHighlightGroupText(st.hid);
      if (copyText) copySelectedText(copyText);
      closeHighlightMenu(false);
    } else if (action === 'all-block') {
      selectHighlightBlockFromNoteMenu(st.hid);
    } else if (action === 'all') {
      closeHighlightMenu(false);
      selectAllReading();
      scheduleSelectionMenu();
    } else if (action === 'search') {
      var searchText = readingHighlightGroupText(st.hid);
      if (searchSelectedText(searchText)) closeHighlightMenu(false);
    } else if (action === 'web-search') {
      var webText = readingHighlightGroupText(st.hid);
      closeHighlightMenu(false);
      webSearchText(webText);
    } else if (action === 'locate') {
      locateHighlightInView(st.hid);
    }
  });

  // Chrome's caret-reveal scroll: when a typed newline makes the focused
  // textarea's caret fall below the viewport (the textarea carries its final
  // target height while the card is still growing / about to pin upward),
  // Chrome scrolls the document too. That moved the body text down by a few
  // pixels per Enter and left it there after the composer returned to its
  // normal place. Remember the scroll position from before the keystroke,
  // restore it before layout metrics are read, and re-check over the next
  // couple of frames. Intentional user scrolling (wheel / touch / clicking
  // outside the composer) cancels the guard for that action.
  function captureNoteComposerScrollBaseline() {
    if (!noteComposerOpen || noteComposer.hidden) return;
    var g = noteComposerScrollGuard;
    var now = performance.now();
    // A wheel / touch / scrollbar gesture is in progress (or its smooth
    // scrolling tail is still settling). That scroll belongs to the user:
    // never arm the caret-scroll guard against it; the next keystroke after
    // the gesture has been quiet will record a fresh baseline.
    if (now < g.userUntil) {
      g.until = 0;
      g.armed = false;
      return;
    }
    // Keep the original baseline while a previous caret-scroll restore is
    // still pending; otherwise the browser's next-frame scroll could become
    // the baseline of the next Enter and the drift accumulates.
    if (!(g.armed && now < g.until)) g.y = window.scrollY || window.pageYOffset || 0;
    g.armed = true;
    g.until = now + 900;
  }
  function restoreNoteComposerScroll() {
    var g = noteComposerScrollGuard;
    if (!g.armed || !noteComposerOpen || noteComposer.hidden) return;
    var now = performance.now();
    if (now < g.userUntil || now > g.until) return;
    var y = window.scrollY || window.pageYOffset || 0;
    if (Math.abs(y - g.y) > 0.5) {
      window.scrollTo(window.scrollX || window.pageXOffset || 0, g.y);
    }
  }
  function scheduleNoteComposerScrollGuard() {
    var g = noteComposerScrollGuard;
    var now = performance.now();
    if (now < g.userUntil) return;
    g.until = now + 900;
    if (g.raf1) cancelAnimationFrame(g.raf1);
    if (g.raf2) cancelAnimationFrame(g.raf2);
    if (g.t1) clearTimeout(g.t1);
    if (g.t2) clearTimeout(g.t2);
    g.raf1 = window.requestAnimationFrame(function () {
      g.raf1 = 0;
      restoreNoteComposerScroll();
      g.raf2 = window.requestAnimationFrame(function () { g.raf2 = 0; restoreNoteComposerScroll(); });
    });
    g.t1 = window.setTimeout(function () { g.t1 = 0; restoreNoteComposerScroll(); }, 70);
    g.t2 = window.setTimeout(function () { g.t2 = 0; restoreNoteComposerScroll(); }, 220);
  }
  function noteComposerUserScrolled() {
    var g = noteComposerScrollGuard;
    var now = performance.now();
    g.intentAt = now;
    g.userUntil = now + 260;
    g.until = 0;
    g.armed = false;
  }
  document.addEventListener('wheel', noteComposerUserScrolled, {passive: true, capture: true});
  document.addEventListener('touchmove', noteComposerUserScrolled, {passive: true, capture: true});
  window.addEventListener('scroll', function () {
    var g = noteComposerScrollGuard;
    var now = performance.now();
    if (noteComposerOpen && !noteComposer.hidden && now < g.userUntil) {
      // Keep the gesture alive across its smooth-scroll / inertia tail:
      // every scroll event that follows a user wheel or touch extends the
      // window, so a trailing event is never mistaken for caret reveal.
      g.userUntil = now + 260;
      if (g.armed) g.y = window.scrollY || window.pageYOffset || 0;
      return;
    }
    if (!g.armed || !noteComposerOpen || noteComposer.hidden) return;
    if (now > g.until) return;
    restoreNoteComposerScroll();
  }, {passive: true});
  document.addEventListener('pointerdown', function (event) {
    if (noteComposerOpen && !noteComposer.contains(event.target)) noteComposerUserScrolled();
  }, true);
  noteComposerInput.addEventListener('beforeinput', captureNoteComposerScrollBaseline);
  noteComposerInput.addEventListener('input', function () {
    if (!noteComposerScrollGuard.armed) captureNoteComposerScrollBaseline();
    restoreNoteComposerScroll();
    onNoteInput(noteComposerInput.value, noteComposerInput);
    updateNoteComposerGrowth();
    scheduleNoteComposerScrollGuard();
  });
  noteComposerInput.addEventListener('keydown', function (event) {
    if (event.key === 'PageUp' || event.key === 'PageDown') { noteComposerUserScrolled(); return; }
    captureNoteComposerScrollBaseline();
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Enter') return;
    // Plain Enter and Shift+Enter insert a newline in every state, including
    // the compact single-line pill. Ctrl/Cmd+Enter, Escape and clicking
    // outside finish editing.
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      finishNoteComposer(true, true);
    }
  });
  noteComposerInput.addEventListener('scroll', updateNoteComposerScrollbar);
  function endNoteScrollDrag(event) {
    if (!noteScrollDrag && !noteComposerScrollThumb.classList.contains('is-pressing') && !noteComposerScrollThumb.classList.contains('is-dragging')) return;
    noteScrollDrag = null;
    noteComposerScrollThumb.classList.remove('is-dragging');
    if (noteScrollPress) noteScrollPress.end();
    else noteComposerScrollThumb.classList.remove('is-pressing');
    if (event && event.pointerId !== undefined) {
      try { noteComposerScroll.releasePointerCapture(event.pointerId); } catch (e) {}
    }
  }
  noteComposerScroll.addEventListener('pointerdown', function (event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (!noteComposerState || !noteComposerState.scrollable) return;
    event.preventDefault();
    event.stopPropagation();
    var maxScroll = Math.max(0, noteComposerInput.scrollHeight - noteComposerInput.clientHeight);
    if (maxScroll <= 0) return;
    var trackH = noteComposerScroll.clientHeight;
    var thumbH = noteComposerScrollThumb.getBoundingClientRect().height;
    var travel = Math.max(0, trackH - thumbH);
    var rect = noteComposerScroll.getBoundingClientRect();
    var thumbTop = noteComposerScrollThumb.getBoundingClientRect().top - rect.top;
    var onThumb = event.clientY >= rect.top + thumbTop - 2 && event.clientY <= rect.top + thumbTop + thumbH + 2;
    if (!onThumb) {
      var clickTop = Math.max(0, Math.min(travel, event.clientY - rect.top - thumbH / 2));
      noteComposerInput.scrollTop = travel > 0 ? clickTop / travel * maxScroll : 0;
      updateNoteComposerScrollbar();
      // Track press mirrors the shared scrollbar's press feedback; only a
      // press that starts on the thumb begins a drag.
      if (noteScrollPress) noteScrollPress.start();
      else noteComposerScrollThumb.classList.add('is-pressing');
      try { noteComposerScroll.setPointerCapture(event.pointerId); } catch (e) {}
      return;
    }
    noteScrollDrag = {startY: event.clientY, startScroll: noteComposerInput.scrollTop, travel: travel, maxScroll: maxScroll};
    noteComposerScrollThumb.classList.add('is-dragging');
    if (noteScrollPress) noteScrollPress.start();
    else noteComposerScrollThumb.classList.add('is-pressing');
    try { noteComposerScroll.setPointerCapture(event.pointerId); } catch (e) {}
  });
  noteComposerScroll.addEventListener('pointermove', function (event) {
    if (!noteScrollDrag) return;
    event.preventDefault();
    var dy = event.clientY - noteScrollDrag.startY;
    if (noteScrollDrag.travel > 0) {
      noteComposerInput.scrollTop = noteScrollDrag.startScroll + dy / noteScrollDrag.travel * noteScrollDrag.maxScroll;
    }
    updateNoteComposerScrollbar();
  });
  noteComposerScroll.addEventListener('pointerup', endNoteScrollDrag);
  noteComposerScroll.addEventListener('pointercancel', endNoteScrollDrag);
  window.addEventListener('pointerup', endNoteScrollDrag);
  window.addEventListener('pointercancel', endNoteScrollDrag);
  window.addEventListener('blur', endNoteScrollDrag);
  noteComposerScroll.addEventListener('wheel', function (event) {
    if (!event.deltaY) return;
    noteComposerInput.scrollTop += event.deltaY;
    updateNoteComposerScrollbar();
    event.preventDefault();
  }, {passive: false});
  noteComposer.addEventListener('mousedown', function (event) {
    if (event.target && event.target.closest && event.target.closest('textarea,button,.note-composer-scrollbar')) return;
    event.preventDefault();
    try { noteComposerInput.focus({preventScroll: true}); } catch (e) {}
  });
  noteComposer.addEventListener('focusout', function (event) {
    if (!noteComposerOpen) return;
    // A press on this note's own highlight is asking for the card to return
    // to the highlight menu; the click that follows performs that hand-over.
    if (noteComposerReturnPointer) return;
    var next = event.relatedTarget;
    if (next && noteComposer.contains(next)) return;
    window.setTimeout(function () {
      if (!noteComposerOpen || noteComposerReturnPointer) return;
      var active = document.activeElement;
      if (active && noteComposer.contains(active)) return;
      finishNoteComposer(false, true);
    }, 0);
  });

  noteEditorInput.addEventListener('input', function () {
    onNoteInput(noteEditorInput.value, noteEditorInput);
  });
  noteEditorScrim.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    finishNoteEditor(false, false);
  });
  noteEditorDone.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    finishNoteEditor(true, false);
  });
  noteEditorMobileDone.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    finishNoteEditor(true, false);
  });

  noteConfirmCancel.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closeNoteConfirm(false);
  });
  noteConfirmDelete.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closeNoteConfirm(true);
  });
  noteConfirmScrim.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closeNoteConfirm(false);
  });

  function noteFocusTrap(event, card) {
    var candidates = card.querySelectorAll('button:not([hidden]):not([disabled]),textarea:not([hidden]):not([disabled])');
    var list = [];
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i].getClientRects().length) list.push(candidates[i]);
    }
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    var active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !card.contains(active)) {
        event.preventDefault();
        try { last.focus({preventScroll: true}); } catch (e) { last.focus(); }
      }
    } else if (active === last || !card.contains(active)) {
      event.preventDefault();
      try { first.focus({preventScroll: true}); } catch (e) { first.focus(); }
    }
  }

  document.addEventListener('pointerdown', function (event) {
    if (noteComposerReturn) return;
    var downOnPreview = !!(event.target && event.target.closest && event.target.closest('.note-preview'));
    if (!downOnPreview) {
      cancelHoverPreview();
      hideNotePreview();
    }
    if (event.button !== undefined && event.button !== 0) return;
    var target = event.target;
    if (!target || !target.closest) return;
    var downMark = target.closest('mark.reading-highlight');
    noteMarkPointerDown = downMark ? {
      hid: downMark.getAttribute('data-highlight-id') || '',
      x: event.clientX, y: event.clientY, moved: false
    } : null;
    selectionMenuTapPending = selectionMenuTapCandidate(target);
    if (noteConfirmState) {
      if (target.closest('.note-confirm-card')) return;
      closeNoteConfirm(false);
      return;
    }
    if (noteEditorOpen) {
      if (target.closest('.note-editor') || target.closest('.input-select-menu')) return;
      finishNoteEditor(false);
      return;
    }
    if (noteComposerOpen) {
      if (target.closest('.note-composer') || target.closest('.input-select-menu')) return;
      var downHighlight = target.closest('mark.reading-highlight');
      if (downHighlight && noteComposerState
          && (downHighlight.getAttribute('data-highlight-id') || '') === noteComposerState.hid) {
        // Do not finish the composer on pointerdown: the click on the same
        // highlight will shrink this card back into the menu's note capsule.
        noteComposerReturnPointer = {
          pointerId: event.pointerId, hid: noteComposerState.hid,
          x: event.clientX, y: event.clientY
        };
        return;
      }
      finishNoteComposer(false, true);
      return;
    }
    if (noteMenuState) {
      if (target.closest('.highlight-menu')) return;
      var mark = target.closest('mark.reading-highlight');
      if (mark && mark.getAttribute('data-highlight-id') === noteMenuState.hid) return;
      if (event.pointerType === 'touch') {
        // A touch that starts outside the menu usually scrolls the page.
        // Dismiss the menu only if that touch turns out to be a stationary
        // tap; a swipe keeps the menu open while the page moves under it.
        noteMenuDismissPointer = {
          pointerId: event.pointerId, x: event.clientX, y: event.clientY,
          hid: noteMenuState.hid, moved: false
        };
      } else {
        closeHighlightMenu(false);
      }
    }
  }, true);

  document.addEventListener('pointermove', function (event) {
    if (noteComposerReturnPointer && event.pointerId === noteComposerReturnPointer.pointerId
        && Math.abs(event.clientX - noteComposerReturnPointer.x) + Math.abs(event.clientY - noteComposerReturnPointer.y) > 6) {
      noteComposerReturnPointer = null;
      if (noteComposerOpen) finishNoteComposer(false, true);
    }
    if (noteMenuDismissPointer && event.pointerId === noteMenuDismissPointer.pointerId
        && Math.abs(event.clientX - noteMenuDismissPointer.x) + Math.abs(event.clientY - noteMenuDismissPointer.y) > 8) {
      noteMenuDismissPointer.moved = true;
    }
    if (!noteMarkPointerDown || noteMarkPointerDown.moved) return;
    if (Math.abs(event.clientX - noteMarkPointerDown.x) + Math.abs(event.clientY - noteMarkPointerDown.y) > 6) {
      noteMarkPointerDown.moved = true;
      if (selectionMenuTapPending) {
        selectionMenuTapPending = null;
        scheduleSelectionMenu();
      }
    }
  }, true);
  document.addEventListener('pointerup', function (event) {
    var returnPending = noteComposerReturnPointer;
    if (!returnPending) return;
    if (event.pointerId !== undefined && returnPending.pointerId !== undefined && event.pointerId !== returnPending.pointerId) return;
    // The click event runs before this timer. If no click followed (for
    // example the press ended on another element), finish the edit normally.
    window.setTimeout(function () {
      if (noteComposerReturnPointer !== returnPending) return;
      noteComposerReturnPointer = null;
      if (noteComposerOpen) finishNoteComposer(false, true);
    }, 0);
  }, true);
  document.addEventListener('pointerup', function (event) {
    var pending = noteMenuDismissPointer;
    if (!pending || event.pointerId !== pending.pointerId) return;
    noteMenuDismissPointer = null;
    if (pending.moved) return;
    if (Math.abs(event.clientX - pending.x) + Math.abs(event.clientY - pending.y) > 8) return;
    if (!noteMenuState || noteMenuState.hid !== pending.hid) return;
    var target = event.target;
    if (target && target.closest && (target.closest('.highlight-menu')
        || (target.closest('mark.reading-highlight')
          && target.closest('mark.reading-highlight').getAttribute('data-highlight-id') === pending.hid))) return;
    closeHighlightMenu(false);
  }, true);
  document.addEventListener('pointercancel', function (event) {
    if (noteComposerReturnPointer && event.pointerId === noteComposerReturnPointer.pointerId) {
      noteComposerReturnPointer = null;
      if (noteComposerOpen) finishNoteComposer(false, true);
    }
    noteMarkPointerDown = null;
    if (noteMenuDismissPointer && event.pointerId === noteMenuDismissPointer.pointerId) noteMenuDismissPointer = null;
    if (selectionMenuTapPending) {
      selectionMenuTapPending = null;
      scheduleSelectionMenu();
    }
  }, true);
  document.addEventListener('pointerup', function () {
    var pending = selectionMenuTapPending;
    if (!pending) return;
    // Let the click that follows this pointerup consume the pending hand-over
    // first; a release without a click simply reconciles the selection menu.
    window.setTimeout(function () {
      if (selectionMenuTapPending === pending) {
        selectionMenuTapPending = null;
        scheduleSelectionMenu();
      }
    }, 0);
  }, true);

  document.addEventListener('click', function (event) {
    var handover = selectionMenuTapPending;
    selectionMenuTapPending = null;
    if (event.defaultPrevented) { if (handover) scheduleSelectionMenu(); return; }
    if (event.button !== undefined && event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (noteComposerReturn) return;
    var pointer = noteMarkPointerDown;
    noteMarkPointerDown = null;
    if (pointer && (pointer.moved
        || Math.abs(event.clientX - pointer.x) + Math.abs(event.clientY - pointer.y) > 6)) {
      if (handover) scheduleSelectionMenu();
      return; // This click ended a text-selection drag, not a card tap.
    }
    var pendingReturn = noteComposerReturnPointer;
    noteComposerReturnPointer = null;
    var mark = event.target && event.target.closest ? event.target.closest('mark.reading-highlight') : null;
    if (!mark) {
      if (pendingReturn && noteComposerOpen) finishNoteComposer(false, true);
      if (handover) scheduleSelectionMenu();
      return;
    }
    if (mark.closest('a,button') || mark.classList.contains('is-inline-anchor')) {
      if (pendingReturn && noteComposerOpen) finishNoteComposer(false, true);
      return;
    }
    var hid = mark.getAttribute('data-highlight-id');
    if (!hid) {
      if (pendingReturn && noteComposerOpen) finishNoteComposer(false, true);
      return;
    }
    if (noteComposerOpen && noteComposerState && noteComposerState.hid === hid) {
      returnNoteComposerToMenu(mark);
      return;
    }
    if (pendingReturn && noteComposerOpen) { finishNoteComposer(false, true); return; }
    if (noteEditorOpen || noteConfirmState || noteComposerOpen) return;
    // When the press landed inside a selection that covers exactly this
    // highlight group, the two toolbars have the same cards in the same order.
    // Hand the visible toolbar over in place: hide the selection one without
    // its exit, show the highlight one at the same rect without its entrance,
    // then clear the selection. No collapse-then-reopen flicker.
    if (handover && handover.hid === hid && !selectionMenu.hidden && !selectionMenu.classList.contains('is-closing')) {
      var mirror = selectionMenu.getBoundingClientRect();
      hideSelectionMenu(true);
      if (customSelectionRange && !customSelectionRange.collapsed) clearCustomSelection();
      var handoverSel = window.getSelection();
      if (handoverSel && !handoverSel.isCollapsed) handoverSel.removeAllRanges();
      openHighlightMenu(hid, mark, false, {left: mirror.left, top: mirror.top});
      return;
    }
    // A plain click on a highlighted passage is an action on that card.
    // Clear the selection, let the text toolbar withdraw alongside, and open
    // the highlight menu in the same click.
    if (customSelectionRange && !customSelectionRange.collapsed) clearCustomSelection();
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
    if (!selectionMenu.hidden) hideSelectionMenu();
    openHighlightMenu(hid, mark, false);
  });

  document.addEventListener('keydown', function (event) {
    if (noteComposerReturn) return;
    if (event.key === 'Escape') {
      if (noteConfirmState) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeNoteConfirm(false);
        return;
      }
      if (noteEditorOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        finishNoteEditor(true, false);
        return;
      }
      if (noteComposerOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        finishNoteComposer(true, true);
        return;
      }
      if (noteMenuState) {
        event.preventDefault();
        event.stopImmediatePropagation();
        var menuMark = noteMenuState.mark;
        var focusInMenu = highlightMenu.contains(document.activeElement);
        closeHighlightMenu(false);
        if (focusInMenu && menuMark && menuMark.isConnected) {
          try { menuMark.focus({preventScroll: true}); } catch (e) {}
        }
        return;
      }
      return;
    }
    if (noteEditorOpen) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
        event.preventDefault();
        finishNoteEditor(true, false);
        return;
      }
    }
    if (!noteEditorOpen && !noteConfirmState && !noteComposerOpen
        && (event.key === 'Enter' || event.key === ' ') && !event.isComposing
        && event.target && event.target.closest) {
      var targetMark = event.target.closest('mark.reading-highlight');
      if (targetMark) {
        event.preventDefault();
        openHighlightMenu(targetMark.getAttribute('data-highlight-id'), targetMark, true);
      }
    }
  }, true);

  document.addEventListener('pointermove', function (event) {
    if (!FINE_HOVER || !FINE_HOVER.matches) return;
    if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
    var targetEl = event.target && event.target.closest ? event.target : null;
    var overPreview = !!(targetEl && targetEl.closest && targetEl.closest('.note-preview'));
    var previewVisible = !notePreview.hidden && notePreview.classList.contains('is-visible');
    if (previewVisible) {
      if (overPreview || (pressEl === notePreview && event.buttons)) {
        notePreviewReleasePending = false;
        notePreviewReleasePoint = null;
        notePreviewReleaseAt = 0;
        clearHoverPreviewLeaveTimer();
        if (hoverPreviewTimer) { clearTimeout(hoverPreviewTimer); hoverPreviewTimer = 0; }
        return;
      }
      if (notePreviewReleasePending) {
        // The card was dragged and released outside. It stays where it was
        // left; the first real pointer movement from there dismisses it.
        // Windows can deliver a final pointermove at the exact release point
        // after mouseup; that is not a movement and must not dismiss the card.
        var releaseTravel = notePreviewReleasePoint
          ? Math.abs(event.clientX - notePreviewReleasePoint.x) + Math.abs(event.clientY - notePreviewReleasePoint.y) : Infinity;
        if (releaseTravel < 1.5) return;
        if (releaseTravel < 8 && Date.now() - notePreviewReleaseAt < 120) {
          // Ignore a tiny finger/mouse-settle move immediately around mouseup.
          return;
        }
        notePreviewReleasePoint = null;
        hideNotePreview();
        return;
      }
      var hoveredMark = targetEl && targetEl.closest ? targetEl.closest('mark.reading-highlight') : null;
      var hoveredHid = hoveredMark ? hoveredMark.getAttribute('data-highlight-id') : '';
      if (hoveredMark && hoveredHid && hasReadingNote(hoveredHid)) {
        notePreviewReleasePending = false;
        clearHoverPreviewLeaveTimer();
        if (hoverPreviewTimer) { clearTimeout(hoverPreviewTimer); hoverPreviewTimer = 0; }
        return;
      }
      if (notePreviewTransferZone(event.clientX, event.clientY)) {
        scheduleNotePreviewHide(180);
        return;
      }
      cancelHoverPreview();
      hideNotePreview();
      return;
    }
    cancelHoverPreview();
    hideNotePreview();
    if (event.buttons) return;
    if (noteUiBusy()) return;
    if (customSelectionRange && !customSelectionRange.collapsed) return;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    var mark = event.target && event.target.closest ? event.target.closest('mark.reading-highlight') : null;
    if (!mark) return;
    var hid = mark.getAttribute('data-highlight-id');
    if (!hid || !hasReadingNote(hid)) return;
    hoverPreviewHid = hid;
    hoverPreviewMark = mark;
    hoverPreviewTimer = window.setTimeout(function () {
      hoverPreviewTimer = 0;
      var h = hoverPreviewHid;
      var m = hoverPreviewMark;
      if (!h || !m || !hoverPreviewEligible(h, m)) return;
      if (!m.matches(':hover')) return;
      showNotePreview(h, m);
    }, NOTE_HOVER_DELAY);
  }, {passive: true});

  document.addEventListener('pointerup', function (event) {
    var releasedPreviewPress = notePreviewPressed;
    notePreviewPressed = false;
    if (notePreview.hidden || !notePreview.classList.contains('is-visible')) return;
    var t = event.target;
    if (t && t.closest && t.closest('.note-preview')) {
      notePreviewReleasePending = false;
      notePreviewReleasePoint = null;
      notePreviewReleaseAt = 0;
      clearHoverPreviewLeaveTimer();
      return;
    }
    if (releasedPreviewPress) {
      // Releasing a drag outside the card must not dismiss it by itself.
      // Keep it alive until the pointer moves again.
      notePreviewReleasePending = true;
      notePreviewReleasePoint = {x: event.clientX, y: event.clientY};
      notePreviewReleaseAt = Date.now();
      clearHoverPreviewLeaveTimer();
      return;
    }
    if (t && t.closest && t.closest('mark.reading-highlight')) {
      notePreviewReleasePending = false;
      notePreviewReleasePoint = null;
      notePreviewReleaseAt = 0;
      clearHoverPreviewLeaveTimer();
      return;
    }
    notePreviewReleasePending = false;
    notePreviewReleasePoint = null;
    notePreviewReleaseAt = 0;
    scheduleNotePreviewHide(120);
  });
  document.addEventListener('pointercancel', function () {
    notePreviewPressed = false;
  });

  document.addEventListener('pointerout', function (event) {
    if (event.relatedTarget) return;
    cancelHoverPreview();
    hideNotePreview();
  }, true);

  document.addEventListener('selectionchange', function () {
    var sel = window.getSelection();
    if ((sel && !sel.isCollapsed) || (customSelectionRange && !customSelectionRange.collapsed)) {
      cancelHoverPreview();
      hideNotePreview();
    }
  });

  window.addEventListener('scroll', function () {
    cancelHoverPreview();
    hideNotePreview();
    updateHighlightMenuPin();
    if (noteComposerOpen && noteComposerExpandAnim) noteComposerPlaceAtLiveHeight();
    updateNoteComposerPin();
  }, {passive: true});

  function refreshNoteLayoutForViewport() {
    if (noteEditorOpen) syncNoteEditorGeometry();
    cancelHoverPreview();
    hideNotePreview();
    refreshNoteFloatingLayout();
  }
  window.addEventListener('resize', refreshNoteLayoutForViewport);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', refreshNoteLayoutForViewport);
    window.visualViewport.addEventListener('scroll', function () {
      if (noteEditorOpen) syncNoteEditorGeometry();
      cancelHoverPreview();
      hideNotePreview();
      updateHighlightMenuPin();
      if (noteComposerOpen && noteComposerExpandAnim) noteComposerPlaceAtLiveHeight();
      updateNoteComposerPin();
    });
  }
  window.addEventListener('blur', function () {
    cancelHoverPreview();
    hideNotePreview();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') {
      cancelHoverPreview();
      hideNotePreview();
    }
  });
  window.addEventListener('pagehide', function () {
    if (noteComposerOpen || noteEditorOpen) saveCurrentNote();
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
    var functional = event.target.closest('a,button,input,textarea,select,label,summary,mark.reading-highlight,.highlight-menu,.note-composer,.note-preview,.note-editor,.note-editor-layer,.note-confirm-card,.text-select-menu,.text-selection-overlay,.input-selection-overlay,.book-search,.book-search-form,.book-search-results,.book-search-result,.page-scrollbar,.toc,.translator-note,.book-downloads');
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

  // Enter exits search input (and closes the on-screen keyboard on touch).
  function armReadingNoteSearchEnter() {
    if (!document.querySelector('main.book, #book-title')) return;
    var bookSearchInput = document.getElementById('book-search-input');
    if (!bookSearchInput || bookSearchInput._readingNoteEnterBound) return;
    bookSearchInput._readingNoteEnterBound = true;
    bookSearchInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      bookSearchInput.blur();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', armReadingNoteSearchEnter);
  else armReadingNoteSearchEnter();

  updateNoteMenuButton('');
  loadReadingHighlights();
  observeReadingHighlightChanges();
  window.addEventListener('storage', function (event) {
    if (event.key !== readingHighlightStorageKey && event.key !== readingNoteStorageKey) return;
    resetNoteUi();
    loadReadingHighlights();
    var range = readingSelectionRange();
    if (range) updateHighlightButtonState(range);
  });
  window.addEventListener('pageshow', function (event) {
    if (event && event.persisted) resetNoteUi();
    loadReadingHighlights();
    observeReadingHighlightChanges();
  });
})();
