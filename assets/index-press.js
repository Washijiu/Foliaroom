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
})();
