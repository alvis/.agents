// tap-marker.js — mark every tap and click in a walkthrough recording and
// buffer layout shifts for the recorder to drain.
//
// Strategy:
//   1. Install once per document: a second injection finds the installed
//      marker and only reports `installed: false`, so the recorder injects
//      after every action and learns from the result whether a new document
//      replaced the old one.
//   2. Draw a ring at each pointerdown, and at each touchstart for engines
//      without pointer events. Clicks are not listened to, so a key press that
//      activates a control draws nothing. One touch fires both events, so a
//      ring within DEDUPE_MS and DEDUPE_PX of the previous one is skipped.
//      Each ring's epoch time, position, and input (`tap` for touch and pen,
//      `click` for mouse) is appended to `window.__walkthroughTaps`, so frames
//      can land on the visible ring. A tap that opens another page would take
//      the buffer with it, so `pagehide` moves the buffer to sessionStorage,
//      where the recorder finds it from the next page of the same origin.
//   3. Expose `mark(x, y)`, which draws the same ring without logging a tap.
//      The recorder calls it just before it taps, because a tap that opens a
//      page replaces the document before its own ring is painted.
//   4. Observe `layout-shift` entries with `buffered: true`, so shifts during
//      the load that preceded injection are kept, and append them to
//      `window.__walkthroughLayoutShifts`. The recorder splices both buffers.
//
// The overlay is aria-hidden, inert, and pointer-events: none on the top
// z-index; styles go through the CSSOM and the Web Animations API, which a
// strict style-src policy does not block.
//
// Contract: pure expression (IIFE), returns:
//   { installed: boolean, layout_shift_supported: boolean }

(function () {
  const MARKER_KEY = '__walkthroughTapMarker';
  const SHIFTS_KEY = '__walkthroughLayoutShifts';
  const TAPS_KEY = '__walkthroughTaps';
  // the ring is gone before a human would perceive it as a second element on
  // the page, and well inside the half second between recorded actions.
  const RING_MS = 450;
  const RING_PX = 44;
  // pointerdown and touchstart of one touch land within a few milliseconds
  // and pixels of each other; a second, distinct touch does not.
  const DEDUPE_MS = 300;
  const DEDUPE_PX = 16;
  // the highest z-index a 32-bit signed integer allows.
  const TOP_Z_INDEX = '2147483647';

  if (window[MARKER_KEY]) {
    return {
      installed: false,
      layout_shift_supported: window[MARKER_KEY].layout_shift_supported,
    };
  }

  const shifts = Array.isArray(window[SHIFTS_KEY]) ? window[SHIFTS_KEY] : [];
  window[SHIFTS_KEY] = shifts;
  const taps = Array.isArray(window[TAPS_KEY]) ? window[TAPS_KEY] : [];
  window[TAPS_KEY] = taps;

  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.setAttribute('data-walkthrough-marker', '');
  layer.inert = true;
  const layerStyle = layer.style;
  layerStyle.position = 'fixed';
  layerStyle.inset = '0';
  layerStyle.pointerEvents = 'none';
  layerStyle.zIndex = TOP_Z_INDEX;
  layerStyle.overflow = 'hidden';
  (document.body || document.documentElement).appendChild(layer);

  let last = { at: -Infinity, x: 0, y: 0 };

  function ring(x, y, input) {
    const now = performance.now();
    if (
      now - last.at < DEDUPE_MS &&
      Math.abs(x - last.x) < DEDUPE_PX &&
      Math.abs(y - last.y) < DEDUPE_PX
    ) {
      return;
    }
    last = { at: now, x: x, y: y };
    taps.push({
      at: performance.timeOrigin + now,
      x: Math.round(x),
      y: Math.round(y),
      input: input,
    });
    draw(x, y);
  }

  function draw(x, y) {
    if (!layer.isConnected) {
      (document.body || document.documentElement).appendChild(layer);
    }
    const dot = document.createElement('div');
    const style = dot.style;
    style.position = 'absolute';
    style.left = x - RING_PX / 2 + 'px';
    style.top = y - RING_PX / 2 + 'px';
    style.width = RING_PX + 'px';
    style.height = RING_PX + 'px';
    style.boxSizing = 'border-box';
    style.borderRadius = '50%';
    style.border = '4px solid rgb(255, 45, 85)';
    style.boxShadow = '0 0 0 2px rgb(255, 255, 255), inset 0 0 0 2px rgb(255, 255, 255)';
    style.background = 'rgba(255, 45, 85, 0.25)';
    layer.appendChild(dot);
    const done = function () {
      dot.remove();
    };
    if (typeof dot.animate === 'function') {
      const animation = dot.animate(
        [
          { opacity: 1, transform: 'scale(0.6)' },
          { opacity: 1, transform: 'scale(1)', offset: 0.35 },
          { opacity: 0, transform: 'scale(1.3)' },
        ],
        { duration: RING_MS, easing: 'ease-out' },
      );
      animation.onfinish = done;
    } else {
      setTimeout(done, RING_MS);
    }
  }

  function onPointer(event) {
    if (event.type === 'touchstart') {
      const touch = event.touches[0];
      if (touch) ring(touch.clientX, touch.clientY, 'tap');
      return;
    }
    ring(event.clientX, event.clientY, event.pointerType === 'mouse' ? 'click' : 'tap');
  }

  const listen = { capture: true, passive: true };
  window.addEventListener('pointerdown', onPointer, listen);
  window.addEventListener('touchstart', onPointer, listen);
  window.addEventListener('pagehide', function () {
    if (taps.length === 0) return;
    try {
      sessionStorage.setItem(TAPS_KEY, JSON.stringify(taps.splice(0)));
    } catch (_e) {
      /* a document without storage access loses its last tap */
    }
  });

  function describeNode(node) {
    if (!node || node.nodeType !== 1) return node ? node.nodeName : null;
    const id = node.id ? '#' + node.id : '';
    const classes =
      typeof node.className === 'string' && node.className.trim()
        ? '.' + node.className.trim().split(/\s+/).slice(0, 3).join('.')
        : '';
    return node.tagName.toLowerCase() + id + classes;
  }

  let layoutShiftSupported = false;
  try {
    const observer = new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        shifts.push({
          value: entry.value,
          start_time: entry.startTime,
          had_recent_input: entry.hadRecentInput,
          sources: (entry.sources || []).map(function (source) {
            return describeNode(source.node);
          }),
        });
      });
    });
    observer.observe({ type: 'layout-shift', buffered: true });
    layoutShiftSupported = true;
  } catch (_e) {
    /* engine without layout-shift entries */
  }

  window[MARKER_KEY] = {
    layout_shift_supported: layoutShiftSupported,
    // settles once the ring is fully drawn, 35% into its animation
    mark: function (x, y) {
      draw(x, y);
      return new Promise(function (done) {
        setTimeout(done, RING_MS * 0.35);
      });
    },
  };
  return { installed: true, layout_shift_supported: layoutShiftSupported };
})()
