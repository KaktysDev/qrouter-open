/* Magnetic lines: a quiet grid of short needles behind the page that turn to face the cursor. */
(function () {
  "use strict";
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const canvas = document.createElement('canvas');
  canvas.id = 'field';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = document.getElementById('gl');
  document.body.insertBefore(canvas, gl || document.body.firstChild);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const GAP = 34, HALF = 4, REACH = 260;
  const SHADES = 8; // needles of similar brightness share one stroke
  let W = 0, H = 0, needles = [], raf = 0, last = 0, scrollPush = 0, lastY = scrollY;
  const pointer = { x: -9999, y: -9999, on: false };

  function build() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = document.documentElement.clientWidth;
    H = innerHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    needles = [];
    const cols = Math.ceil(W / GAP) + 1, rows = Math.ceil(H / GAP) + 1;
    const ox = (W - (cols - 1) * GAP) / 2, oy = (H - (rows - 1) * GAP) / 2;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = ox + i * GAP, y = oy + j * GAP;
        needles.push({ x, y, a: rest(x, y, 0), v: 0 });
      }
    }
    kick();
  }

  /* with no cursor they lie in a slow, smooth field */
  function rest(x, y, t) {
    return Math.sin(x * 0.0041 + t * 0.11) * 1.1 + Math.cos(y * 0.0053 - t * 0.09) * 0.9;
  }

  /* shortest turn between two undirected lines */
  function turn(from, to) {
    let d = (to - from) % Math.PI;
    if (d > Math.PI / 2) d -= Math.PI;
    if (d < -Math.PI / 2) d += Math.PI;
    return d;
  }

  function draw(now) {
    raf = 0;
    if (document.hidden) return;
    const t = now / 1000, dt = still ? 0 : Math.min(0.033, last ? t - last : 0.016);
    last = t;
    const dy = scrollY - lastY;
    lastY = scrollY;
    scrollPush += (dy - scrollPush) * 0.2;
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1;
    const paths = Array.from({ length: SHADES }, () => new Path2D());
    for (const n of needles) {
      let near = 0, target = rest(n.x, n.y, t);
      if (pointer.on) {
        const dx = pointer.x - n.x, py = pointer.y - n.y, d = Math.hypot(dx, py);
        near = Math.max(0, 1 - d / REACH);
        near *= near;
        const toward = Math.atan2(py, dx);
        const pull = Math.min(1, 0.25 + Math.max(0, 1 - d / (REACH * 2.4)));
        target += turn(target, toward) * pull;
      }
      if (dt) {
        n.v += (turn(n.a, target) * 34 - n.v * 7.5 + scrollPush * 0.05 * Math.sin(n.x * 0.02)) * dt;
        n.a += n.v * dt;
      } else {
        n.a = target;
      }
      const len = HALF * (1 + near * 0.4), cx = Math.cos(n.a) * len, cy = Math.sin(n.a) * len;
      const path = paths[Math.round(near * (SHADES - 1))];
      path.moveTo(n.x - cx, n.y - cy);
      path.lineTo(n.x + cx, n.y + cy);
    }
    /* white and barely there; a soft green close to the cursor */
    paths.forEach((path, k) => {
      const near = k / (SHADES - 1);
      const r = Math.round(235 - near * 169), g = Math.round(235 - near * 6), b = Math.round(240 - near * 82);
      ctx.strokeStyle = `rgba(${r},${g},${b},${(0.09 + near * 0.27).toFixed(3)})`;
      ctx.stroke(path);
    });
    if (!still) raf = requestAnimationFrame(draw);
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(draw);
  }

  addEventListener('pointermove', e => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.on = e.pointerType !== 'touch';
    if (!still) kick();
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { pointer.on = false; });
  document.addEventListener('visibilitychange', () => { last = 0; kick(); });
  addEventListener('resize', build);
  build();
})();
