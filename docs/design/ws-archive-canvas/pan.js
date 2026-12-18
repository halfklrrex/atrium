/* Atrium design canvas: infinite-canvas navigation (hand tool, zoom, fit).
   Plain JS, no network, safe in a sandboxed iframe. Everything is scoped to html.pz, which this
   file adds, so the page still scrolls normally if the script fails to run.
   Hand tool  (H): drag anywhere to pan; the cursor is the little hand.
   Select tool (V): use the artboards (prototype, logo playground); hold Space or the middle
   mouse button to pan, or use two fingers on a touch screen.
   Wheel / trackpad: scroll pans; Ctrl or Cmd + wheel (or pinch) zooms at the pointer.
   Keys: H, V, + / -, 0 (100%), 1 (fit width). */
(function () {
  'use strict';
  var vp = document.getElementById('viewport');
  var world = document.getElementById('world');
  if (!vp || !world) return;
  var root = document.documentElement;
  root.classList.add('pz');

  var reduced = false;
  try {
    reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {}

  var MIN = 0.08,
    MAX = 4;
  var W = world.offsetWidth || 4200,
    H = world.offsetHeight || 6000;
  var s = 1,
    x = 0,
    y = 0;
  var tool = 'hand',
    spaceDown = false,
    panning = false;
  var pointers = {},
    last = null,
    pinch = null,
    anim = 0;

  var readout = document.getElementById('zbPct');
  var btnHand = document.getElementById('zbHand');
  var btnSel = document.getElementById('zbSel');

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }
  function vw() {
    return vp.clientWidth;
  }
  function vh() {
    return vp.clientHeight;
  }

  function apply() {
    // keep part of the canvas on screen so it can never be lost
    var mx = Math.min(240, vw() * 0.25),
      my = Math.min(240, vh() * 0.25);
    x = clamp(x, mx - W * s, vw() - mx);
    y = clamp(y, my - H * s, vh() - my);
    world.style.transform =
      'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + s.toFixed(5) + ')';
    if (readout) readout.textContent = Math.round(s * 100) + '%';
  }

  function zoomAt(cx, cy, ns) {
    ns = clamp(ns, MIN, MAX);
    var k = ns / s;
    x = cx - (cx - x) * k;
    y = cy - (cy - y) * k;
    s = ns;
    apply();
  }

  function fly(tx, ty, ts) {
    cancelAnimationFrame(anim);
    ts = clamp(ts, MIN, MAX);
    if (reduced) {
      x = tx;
      y = ty;
      s = ts;
      apply();
      return;
    }
    var x0 = x,
      y0 = y,
      s0 = s,
      t0 = performance.now(),
      dur = 480;
    (function step(now) {
      var p = clamp((now - t0) / dur, 0, 1),
        e = 1 - Math.pow(1 - p, 3);
      // interpolate scale geometrically so zoom feels even
      s = s0 * Math.pow(ts / s0, e);
      x = x0 + (tx - x0) * e;
      y = y0 + (ty - y0) * e;
      apply();
      if (p < 1) anim = requestAnimationFrame(step);
    })(t0);
  }

  function fitWidth() {
    var ns = clamp((vw() - 48) / W, MIN, 1);
    fly((vw() - W * ns) / 2, 24, ns);
  }

  // Fly to an element: centre it horizontally, fit its width, top a little below the screen top.
  function goTo(el) {
    var wr = world.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    var ex = (r.left - wr.left) / s,
      ey = (r.top - wr.top) / s;
    var ew = r.width / s;
    var ns = clamp((vw() - 64) / ew, 0.2, 1);
    fly((vw() - ew * ns) / 2 - ex * ns, 84 - ey * ns, ns);
  }
  window.__canvasGoTo = goTo;

  // 100% about the centre of the screen
  function zoom100() {
    var cx = vw() / 2,
      cy = vh() / 2;
    fly(cx - (cx - x) / s, cy - (cy - y) / s, 1);
  }

  /* ------------------------------------------------------------ tool state */
  function handActive() {
    return tool === 'hand' || spaceDown;
  }
  function refreshTool() {
    var h = handActive();
    root.classList.toggle('pz-hand', h);
    root.classList.toggle('pz-panning', panning);
    if (btnHand) {
      btnHand.classList.toggle('on', tool === 'hand');
      btnHand.setAttribute('aria-pressed', tool === 'hand');
    }
    if (btnSel) {
      btnSel.classList.toggle('on', tool === 'select');
      btnSel.setAttribute('aria-pressed', tool === 'select');
    }
  }
  function setTool(t) {
    tool = t;
    refreshTool();
  }
  if (btnHand)
    btnHand.addEventListener('click', function () {
      setTool('hand');
    });
  if (btnSel)
    btnSel.addEventListener('click', function () {
      setTool('select');
    });

  /* ------------------------------------------------------------- pointers */
  function ids() {
    return Object.keys(pointers);
  }
  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  vp.addEventListener(
    'pointerdown',
    function (e) {
      var wantPan = e.button === 1 || (e.button === 0 && handActive());
      var touchSel = e.pointerType === 'touch'; // a second finger starts a pinch even in Select
      if (!wantPan && !touchSel) return;
      if (!wantPan && ids().length === 0 && touchSel) {
        pointers[e.pointerId] = { x: e.clientX, y: e.clientY }; // may become a pinch
        return;
      }
      cancelAnimationFrame(anim);
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      try {
        vp.setPointerCapture(e.pointerId);
      } catch (err) {}
      if (ids().length === 2) {
        var p = ids().map(function (k) {
          return pointers[k];
        });
        pinch = { d: dist(p[0], p[1]), mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2 };
      } else {
        last = { x: e.clientX, y: e.clientY };
      }
      panning = true;
      refreshTool();
      e.preventDefault();
    },
    true,
  );

  vp.addEventListener('pointermove', function (e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var keys = ids();
    if (keys.length >= 2) {
      var p = [pointers[keys[0]], pointers[keys[1]]];
      var d = dist(p[0], p[1]),
        mx = (p[0].x + p[1].x) / 2,
        my = (p[0].y + p[1].y) / 2;
      if (!pinch) {
        pinch = { d: d, mx: mx, my: my };
        return;
      }
      x += mx - pinch.mx;
      y += my - pinch.my;
      zoomAt(mx, my, s * (d / pinch.d));
      pinch = { d: d, mx: mx, my: my };
      e.preventDefault();
    } else if (panning && last) {
      x += e.clientX - last.x;
      y += e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      apply();
    }
  });

  function endPointer(e) {
    if (!pointers[e.pointerId]) return;
    delete pointers[e.pointerId];
    try {
      vp.releasePointerCapture(e.pointerId);
    } catch (err) {}
    pinch = null;
    var keys = ids();
    last = keys.length === 1 ? { x: pointers[keys[0]].x, y: pointers[keys[0]].y } : null;
    if (!keys.length) {
      panning = false;
      refreshTool();
    }
  }
  vp.addEventListener('pointerup', endPointer);
  vp.addEventListener('pointercancel', endPointer);
  vp.addEventListener('auxclick', function (e) {
    if (e.button === 1) e.preventDefault();
  });

  /* ---------------------------------------------------------------- wheel */
  vp.addEventListener(
    'wheel',
    function (e) {
      e.preventDefault();
      cancelAnimationFrame(anim);
      var k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vh() : 1;
      var dx = e.deltaX * k,
        dy = e.deltaY * k;
      if (e.ctrlKey || e.metaKey) {
        // pinch on a trackpad arrives as ctrl+wheel with small deltas
        zoomAt(e.clientX, e.clientY, s * Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0016)));
      } else {
        if (e.shiftKey && !dx) {
          dx = dy;
          dy = 0;
        }
        x -= dx;
        y -= dy;
        apply();
      }
    },
    { passive: false },
  );

  /* ------------------------------------------------------------- keyboard */
  function typing(t) {
    return t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
  }
  window.addEventListener('keydown', function (e) {
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key;
    if (k === ' ' && !/^(BUTTON|A)$/.test(e.target.tagName)) {
      if (!spaceDown) {
        spaceDown = true;
        refreshTool();
      }
      e.preventDefault();
    } else if (k === 'h' || k === 'H') setTool('hand');
    else if (k === 'v' || k === 'V') setTool('select');
    else if (k === '+' || k === '=') zoomAt(vw() / 2, vh() / 2, s * 1.25);
    else if (k === '-' || k === '_') zoomAt(vw() / 2, vh() / 2, s / 1.25);
    else if (k === '0') zoom100();
    else if (k === '1') fitWidth();
  });
  window.addEventListener('keyup', function (e) {
    if (e.key === ' ') {
      spaceDown = false;
      refreshTool();
    }
  });
  window.addEventListener('blur', function () {
    spaceDown = false;
    refreshTool();
  });

  /* -------------------------------------------------------------- buttons */
  function bind(id, fn) {
    var b = document.getElementById(id);
    if (b) b.addEventListener('click', fn);
  }
  bind('zbIn', function () {
    zoomAt(vw() / 2, vh() / 2, s * 1.25);
  });
  bind('zbOut', function () {
    zoomAt(vw() / 2, vh() / 2, s / 1.25);
  });
  bind('zbFit', fitWidth);
  bind('zb100', zoom100);

  /* ----------------------------------------------------------------- init */
  function measure() {
    H = world.offsetHeight || H;
  }
  window.addEventListener('resize', function () {
    measure();
    apply();
  });
  window.addEventListener('load', function () {
    measure();
    apply();
  });
  measure();
  var ns0 = clamp((vw() - 48) / W, MIN, 1);
  s = ns0;
  x = (vw() - W * s) / 2;
  y = 24;
  refreshTool();
  apply();

  var hint = document.getElementById('zbHint');
  if (hint)
    setTimeout(function () {
      hint.classList.add('gone');
    }, 6500);
})();
