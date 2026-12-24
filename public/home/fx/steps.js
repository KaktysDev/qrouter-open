/* Agency: one small, different picture for each step. White, grey and a single green. */
(function () {
  "use strict";
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const WHITE = '#f5f5f7', DIM = '#86868b', TILE = '#161618', GREY = '#3a3a3e', GREEN = '#42e59e';
  const FONT = '500 17px -apple-system,BlinkMacSystemFont,"Inter","Helvetica Neue",sans-serif';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const spring = (o, target, dt, k, c) => { o.v += ((target - o.x) * k - o.v * c) * dt; o.x += o.v * dt; };
  const s = (x = 0) => ({ x, v: 0 });

  function box(ctx, x, y, w, h, r, fill) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  const dot = (ctx, x, y, r, fill) => { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = fill; ctx.fill(); };
  function label(ctx, text, x, y, color, align) {
    ctx.font = FONT;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
  }

  /* Scope: many parts, one of them is lifted out */
  function scope() {
    const COLS = 5, ROWS = 4, PICK = 7;
    const tiles = Array.from({ length: COLS * ROWS }, () => s(0));
    return (ctx, w, h, t, dt) => {
      const gap = 12, size = Math.min((w - gap * (COLS - 1)) / COLS, (h - gap * (ROWS - 1)) / ROWS, 92);
      const ox = (w - COLS * size - (COLS - 1) * gap) / 2, oy = (h - ROWS * size - (ROWS - 1) * gap) / 2;
      const chosen = t > 1.6 || still;
      const scan = Math.floor(t / 0.13) % tiles.length;
      tiles.forEach((o, i) => {
        const up = chosen ? (i === PICK ? 1 : 0) : (i === scan ? 0.35 : 0);
        if (still) o.x = up; else spring(o, up, dt, 150, 13);
      });
      const order = tiles.map((_, i) => i).sort((a, b) => tiles[a].x - tiles[b].x);
      for (const i of order) {
        const o = tiles[i], x = ox + (i % COLS) * (size + gap), y = oy + Math.floor(i / COLS) * (size + gap);
        const k = clamp(o.x, 0, 1.4), grow = k * 14, lift = k * 12;
        const on = chosen && i === PICK;
        box(ctx, x - grow / 2, y - grow / 2 - lift, size + grow, size + grow, 16, on ? GREEN : k > 0.05 ? GREY : TILE);
        if (on) label(ctx, 'One part', x + size / 2, y + size / 2 - lift, '#000');
      }
    };
  }

  /* Compare: today against quantum; neither one always wins */
  function compare() {
    const rounds = [[0.78, 0.58], [0.55, 0.72], [0.66, 0.66], [0.82, 0.49]];
    const a = s(0), b = s(0);
    return (ctx, w, h, t, dt) => {
      const r = rounds[still ? 0 : Math.floor(t / 2.6) % rounds.length];
      if (still) { a.x = r[0]; b.x = r[1]; } else { spring(a, r[0], dt, 70, 8); spring(b, r[1], dt, 70, 8); }
      const bw = Math.min(150, w * 0.26), base = h - 44, max = h - 80, gap = bw * 0.45;
      const x1 = w / 2 - gap / 2 - bw, x2 = w / 2 + gap / 2;
      ctx.fillStyle = 'rgba(255,255,255,.16)';
      ctx.fillRect(x1 - 30, base, bw * 2 + gap + 60, 1);
      [[x1, a.x, WHITE, 'Today'], [x2, b.x, GREEN, 'Quantum']].forEach(([x, v, color, name]) => {
        const bh = Math.max(20, v * max);
        box(ctx, x, base - bh, bw, bh, 14, color);
        label(ctx, name, x + bw / 2, base + 24, DIM);
      });
    };
  }

  /* Verify: run it again and again; every run drops one more dot onto the record */
  function verify() {
    const BINS = 9, SHAPE = [4, 5, 3, 6, 4, 2, 5, 4, 3, 5, 4, 6, 3, 4, 5, 4, 4, 3, 5, 4, 2, 6, 4, 5, 3, 4, 4, 5, 3, 4, 7, 4, 3, 5, 4, 1];
    let balls = [], count = new Array(BINS).fill(0), spawn = 0, n = 0, rest = 0;
    return (ctx, w, h, t, dt) => {
      const step = Math.min(44, w / (BINS + 1)), base = h - 40, r = Math.min(step * 0.34, (base - 16) / 14 / 2.2);
      const ox = w / 2 - (BINS - 1) * step / 2;
      if (still && !balls.length) {
        SHAPE.forEach(k => balls.push({ bin: k, row: count[k]++, y: null }));
        balls.forEach(p => { p.y = base - r - p.row * r * 2.2; p.v = 0; });
      }
      if (!still) {
        spawn += dt;
        if (n < SHAPE.length && spawn > 0.14) {
          spawn = 0;
          const bin = SHAPE[n++];
          balls.push({ bin, row: count[bin]++, y: -10, v: 0 });
        }
        if (n >= SHAPE.length) {
          rest += dt;
          if (rest > 3.2) { balls = []; count = new Array(BINS).fill(0); n = 0; rest = 0; }
        }
        for (const p of balls) {
          const floor = base - r - p.row * r * 2.2;
          p.v += 1800 * dt;
          p.y += p.v * dt;
          if (p.y > floor) { p.y = floor; p.v = p.v > 140 ? -p.v * 0.36 : 0; }
        }
      }
      ctx.fillStyle = 'rgba(255,255,255,.16)';
      ctx.fillRect(ox - step, base, step * (BINS + 1), 1);
      balls.forEach((p, i) => dot(ctx, ox + p.bin * step, p.y, r, i === balls.length - 1 && !still ? GREEN : WHITE));
      label(ctx, 'The record', w / 2, base + 24, DIM);
    };
  }

  /* Propose: one road to one recommendation */
  function propose() {
    return (ctx, w, h, t) => {
      const cy = h / 2, x0 = w * 0.06, x1 = w * 0.66;
      const k = still ? 1 : clamp((t % 3.2) / 1.7, 0, 1);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      const line = (to, color) => { ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(x0, cy); ctx.lineTo(to, cy); ctx.stroke(); };
      line(x1, GREY);
      line(x0 + (x1 - x0) * e, GREEN);
      dot(ctx, x1, cy, k > 0.98 ? 13 : 8, k > 0.98 ? GREEN : GREY);
      dot(ctx, x0 + (x1 - x0) * e, cy, 11, GREEN);
      label(ctx, 'Our proposal', x1 + 28, cy, k > 0.98 ? WHITE : DIM, 'left');
    };
  }

  const make = { scope, compare, verify, propose };
  document.querySelectorAll('.gfx[data-gfx]').forEach(host => {
    const factory = make[host.dataset.gfx];
    if (!factory) return;
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let paint = factory(), w = 0, h = 0, raf = 0, last = 0, t = 0, on = false;
    function size() {
      const dpr = Math.min(2, devicePixelRatio || 1);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function frame(now) {
      raf = 0;
      if (!on || document.hidden) return;
      const sec = now / 1000, dt = still ? 0 : Math.min(0.033, last ? sec - last : 0.016);
      last = sec;
      t += dt;
      if (host.clientWidth !== w || host.clientHeight !== h) size();
      if (w && h) {
        ctx.clearRect(0, 0, w, h);
        paint(ctx, w, h, t, dt);
      }
      if (!still) raf = requestAnimationFrame(frame);
    }
    new IntersectionObserver(entries => {
      const seen = entries[entries.length - 1].isIntersecting;
      if (seen && !on) { paint = factory(); t = 0; last = 0; }
      on = seen;
      if (on && !raf) raf = requestAnimationFrame(frame);
    }, { threshold: 0.2 }).observe(host);
    document.addEventListener('visibilitychange', () => { last = 0; if (on && !raf) raf = requestAnimationFrame(frame); });
    new ResizeObserver(() => { if (still && on && !raf) { paint = factory(); raf = requestAnimationFrame(frame); } }).observe(host);
  });
})();
