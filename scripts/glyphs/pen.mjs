/*
 * A small ink pen for Spell-Box's glyphs.
 *
 * Every icon is drawn as centre lines that a broad, slightly soft nib is dragged along (held at
 * one angle, like a dip pen), so lines swell and thin the way a hand-inked mark does. A little
 * seeded wobble keeps the lines from sitting on the grid. Fills, cut-outs (engraved highlights)
 * and dots are added on top, and the whole lot is merged into one compact path per layer.
 *
 * This only runs when someone changes a glyph (`pnpm glyphs`). The game just gets path data.
 */
import pc from 'polygon-clipping';
import { svgPathProperties } from 'svg-path-properties';

const NIB_ANGLE = (-38 * Math.PI) / 180;

/** Seeded random numbers, so a glyph comes out the same every build. */
function rng(seedText) {
  let h = 2166136261;
  for (const c of seedText) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth, low wobble along a line: a couple of slow sines with random phases. */
function wobble(rand, amp) {
  const parts = [0, 1, 2].map(() => ({ f: 0.12 + rand() * 0.35, p: rand() * Math.PI * 2, a: amp * (0.4 + rand() * 0.6) }));
  return (s) => parts.reduce((sum, w) => sum + w.a * Math.sin(s * w.f + w.p), 0);
}

function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  const ring = lower.concat(upper);
  ring.push(ring[0]);
  return ring;
}

function nibAt(x, y, major, minor, angle) {
  const pts = [];
  const ca = Math.cos(angle), sa = Math.sin(angle);
  for (let i = 0; i < 14; i++) {
    const t = (i / 14) * Math.PI * 2;
    const u = Math.cos(t) * major, v = Math.sin(t) * minor;
    pts.push([x + u * ca - v * sa, y + u * sa + v * ca]);
  }
  return pts;
}

/** Split an SVG path string into its subpaths (each starts with M or m, made absolute). */
function subpaths(d) {
  const props = new svgPathProperties(d);
  const parts = props.getParts();
  const out = [];
  let cur = null, last = null;
  for (const part of parts) {
    if (part.length === 0) continue;
    const start = part.start;
    if (!cur || !last || Math.hypot(start.x - last.x, start.y - last.y) > 0.01) { cur = []; out.push(cur); }
    cur.push(part);
    last = part.end;
  }
  return out;
}

function sampleParts(parts, step) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const n = Math.max(2, Math.ceil(total / step));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    let at = (i / n) * total;
    for (const p of parts) {
      if (at <= p.length + 1e-9) { const q = p.getPointAtLength(Math.min(at, p.length)); pts.push([q.x, q.y]); break; }
      at -= p.length;
    }
  }
  return { pts, total };
}

const ringArea = (r) => { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2; };

function simplify(ring, eps) {
  if (ring.length < 4) return ring;
  // A closed ring starts and ends on the same point: split it at the point farthest from there.
  let far = 0, fd = 0;
  for (let i = 1; i < ring.length - 1; i++) { const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]); if (d > fd) { fd = d; far = i; } }
  return simplifyOpen(ring.slice(0, far + 1), eps).concat(simplifyOpen(ring.slice(far), eps).slice(1));
}

function simplifyOpen(ring, eps) {
  if (ring.length < 3) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const [x1, y1] = ring[a], [x2, y2] = ring[b];
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * ring[i][0] - dx * ring[i][1] + x2 * y1 - y2 * x1) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return ring.filter((_, i) => keep[i]);
}

/** Straight engraving lines as thin quads (much faster than sweeping the nib). */
function lineQuads(angleDeg, gap, w, rand) {
  const a = (angleDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const out = [];
  for (let c = -64; c <= 64; c += gap) {
    const h = (w / 2) * (0.85 + rand() * 0.3);
    const px = -sa, py = ca;
    const mx = 16 + px * c, my = 16 + py * c;
    const ax = mx - ca * 64, ay = my - sa * 64, bx = mx + ca * 64, by = my + sa * 64;
    out.push([[[ax + px * h, ay + py * h], [bx + px * h, by + py * h], [bx - px * h, by - py * h], [ax - px * h, ay - py * h], [ax + px * h, ay + py * h]]]);
  }
  return out;
}

export class Pen {
  constructor(name) {
    this.rand = rng(name);
    this.ink = [];
    this.cuts = [];
    this.shadeCuts = [];
    this.toneInk = [];
    this.toneCuts = [];
  }

  /**
   * Drag the nib along a path. w = full width across the nib, thin = width along it.
   * taper = [start, end] pressure at the ends (1 = no taper). jitter = wobble in units.
   */
  #sweep(d, { w = 2.3, thin = 0.85, taper = [0.45, 0.5], jitter = 0.14, angle = NIB_ANGLE, press = null } = {}) {
    const polys = [];
    for (const parts of subpaths(d)) {
      const { pts, total } = sampleParts(parts, 0.3);
      const wx = wobble(this.rand, jitter), wy = wobble(this.rand, jitter), ww = wobble(this.rand, 0.12);
      const n = pts.length - 1;
      const rampLen = Math.min(3.2, total * 0.4);
      const nibs = pts.map(([x, y], i) => {
        const s = (i / n) * total;
        let p = 1;
        if (s < rampLen) p = taper[0] + (1 - taper[0]) * Math.sin((s / rampLen) * Math.PI / 2);
        const e = total - s;
        if (e < rampLen) p = Math.min(p, taper[1] + (1 - taper[1]) * Math.sin((e / rampLen) * Math.PI / 2));
        if (press) p *= press(i / n);
        const k = 1 + ww(s);
        return nibAt(x + wx(s), y + wy(s), (w / 2) * p * k, (thin / 2) * Math.max(p, 0.7) * k, angle);
      });
      for (let i = 0; i < nibs.length - 1; i++) polys.push([hull(nibs[i].concat(nibs[i + 1]))]);
    }
    return polys;
  }

  #shape(d, jitter = 0.08) {
    const polys = [];
    for (const parts of subpaths(d)) {
      const { pts, total } = sampleParts(parts, 0.25);
      const wx = wobble(this.rand, jitter), wy = wobble(this.rand, jitter);
      const ring = pts.map(([x, y], i) => [x + wx((i / pts.length) * total), y + wy((i / pts.length) * total)]);
      ring.push(ring[0]);
      polys.push([ring]);
    }
    return polys;
  }

  #dot(x, y, r) {
    const ring = [];
    const k = 0.12;
    const a = this.rand() * 6;
    for (let i = 0; i < 18; i++) {
      const t = (i / 18) * Math.PI * 2;
      const rr = r * (1 + k * Math.sin(t * 2 + a) + 0.06 * Math.sin(t * 3 + a * 2));
      ring.push([x + Math.cos(t) * rr, y + Math.sin(t) * rr]);
    }
    ring.push(ring[0]);
    return [[ring]];
  }

  stroke(d, o) { this.ink.push(...this.#sweep(d, o)); return this; }
  /** A solid shape with engraved shading on its shadow side. */
  fillS(d, o) { this.fill(d); return this.shade(d, o); }
  fill(d, j) { this.ink.push(...this.#shape(d, j)); return this; }
  dot(x, y, r = 1.1) { this.ink.push(...this.#dot(x, y, r)); return this; }
  cut(d, o) { this.cuts.push(...this.#sweep(d, { w: 1.1, thin: 0.5, taper: [0.3, 0.3], jitter: 0.06, ...o })); return this; }
  hole(d, j) { this.cuts.push(...this.#shape(d, j)); return this; }
  holeDot(x, y, r = 0.8) { this.cuts.push(...this.#dot(x, y, r)); return this; }
  /** The second, quieter layer (drawn at lower opacity): shading, liquid, glass. */
  toneFill(d, j) { this.toneInk.push(...this.#shape(d, j)); return this; }
  toneStroke(d, o) { this.toneInk.push(...this.#sweep(d, o)); return this; }
  /** Engraver's hatching inside a shape, on the tone layer. */
  hatch(d, { angle = 50, gap = 1.6, w = 0.55, layer = 'cut' } = {}) {
    const clipped = pc.intersection(pc.union(...lineQuads(angle, gap, w, this.rand)), pc.union(...this.#shape(d, 0.02)));
    ({ tone: this.toneInk, ink: this.ink, cut: this.shadeCuts })[layer].push(...clipped);
    return this;
  }
  /**
   * Engraver's shading: hatch lines carved into the side of a shape away from the light
   * (the light comes from the top left). frac = how much of the shape gets shaded.
   */
  shade(d, { frac = 0.4, angle = -45, gap = 1.55, w = 0.5 } = {}) {
    const pts = this.#shape(d, 0)[0][0];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    // A diagonal edge: everything below and right of it is in shadow.
    const k = 1 - frac, cx = x0 + (x1 - x0) * k, cy = y0 + (y1 - y0) * k, r = 64;
    const half = `M${cx + r} ${cy - r}L${cx + r} ${cy + r}L${cx - r} ${cy + r}Z`;
    const strokes = lineQuads(angle, gap, w, this.rand);
    const region = pc.intersection(pc.union(...this.#shape(d, 0)), pc.union(...this.#shape(half, 0)));
    if (region.length) this.shadeCuts.push(...pc.intersection(pc.union(...strokes), region));
    return this;
  }
  /** Cut the shape out of the tone layer too (so a tone sits behind the ink, never on top of it). */
  toneHole(d, j) { this.toneCuts.push(...this.#shape(d, j)); return this; }

  #render(ink, cuts, eps) {
    if (!ink.length) return '';
    let shape = pc.union(...ink);
    if (cuts.length) shape = pc.difference(shape, ...cuts);
    const out = [];
    for (const poly of shape) {
      for (const ring of poly) {
        const r = simplify(ring, eps);
        if (r.length < 4 || Math.abs(ringArea(r)) < 0.04) continue;
        let s = '', px = 0, py = 0;
        r.slice(0, -1).forEach(([x, y], i) => {
          const X = Math.round(x * 10), Y = Math.round(y * 10);
          if (i === 0) s += `M${X / 10} ${Y / 10}`;
          else if (X !== px || Y !== py) s += `l${((X - px) / 10)} ${((Y - py) / 10)}`;
          px = X; py = Y;
        });
        out.push(s.replace(/ -/g, '-') + 'z');
      }
    }
    return out.join('');
  }

  render() {
    const ink = this.#render(this.ink, [...this.cuts, ...this.shadeCuts], 0.06);
    // Without the engraved shading: for small sizes, where hatching turns to mush.
    const lite = this.shadeCuts.length ? this.#render(this.ink, this.cuts, 0.06) : '';
    const tone = this.#render(this.toneInk, this.toneCuts, 0.05);
    return { ink, lite, tone };
  }
}
