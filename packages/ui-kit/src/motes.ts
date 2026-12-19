/**
 * Floating candle motes behind the full-screen pages. Respects reduced motion.
 *
 * Cheap on purpose: the glow is painted once into a small sprite and stamped with drawImage
 * (no gradient objects per mote per frame), movement is scaled by real elapsed time so a 144 Hz
 * screen doesn't drift three times faster than a 60 Hz one, and nothing runs while the page is
 * hidden or the motes are stopped.
 */
export function createMotes(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COUNT = 70;
  /** The sprite's radius in pixels; each mote is drawn at r * 5 like the old radial gradient. */
  const SPRITE_R = 32;
  let running = false;
  let frameId = 0;
  let lastAt = 0;
  let w = 0;
  let h = 0;
  let dots: { x: number; y: number; r: number; vy: number; vx: number; a: number; t: number }[] = [];

  let sprite: HTMLCanvasElement | null = null;
  const glow = () => {
    if (sprite) return sprite;
    sprite = document.createElement('canvas');
    sprite.width = sprite.height = SPRITE_R * 2;
    const s = sprite.getContext('2d')!;
    const g = s.createRadialGradient(SPRITE_R, SPRITE_R, 0, SPRITE_R, SPRITE_R, SPRITE_R);
    g.addColorStop(0, 'rgba(255,236,170,1)');
    g.addColorStop(1, 'rgba(212,175,55,0)');
    s.fillStyle = g;
    s.fillRect(0, 0, SPRITE_R * 2, SPRITE_R * 2);
    return sprite;
  };

  const resize = () => {
    w = innerWidth; h = innerHeight;
    // Setting the size clears the canvas even when it doesn't change, so only touch it when it did.
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  };
  const spawn = (y = Math.random() * innerHeight) => ({ x: Math.random() * innerWidth, y, r: Math.random() * 1.8 + .4, vy: -(Math.random() * .25 + .05), vx: (Math.random() - .5) * .15, a: Math.random() * .6 + .2, t: Math.random() * 6 });

  const frame = (at: number) => {
    frameId = 0;
    if (!running) return;
    // Steps of one 60 Hz frame; a long stall (tab hidden, a hitch) is capped so nothing jumps.
    const step = lastAt ? Math.min((at - lastAt) / (1000 / 60), 4) : 1;
    lastAt = at;
    const img = glow();
    ctx.clearRect(0, 0, w, h);
    for (const d of dots) {
      d.y += d.vy * step; d.x += d.vx * step; d.t += .02 * step;
      if (d.y < -10) Object.assign(d, spawn(h + 10));
      const size = d.r * 5;
      ctx.globalAlpha = d.a * (0.6 + 0.4 * Math.sin(d.t));
      ctx.drawImage(img, d.x - size, d.y - size, size * 2, size * 2);
    }
    ctx.globalAlpha = 1;
    frameId = requestAnimationFrame(frame);
  };
  const loop = () => {
    // Exactly one loop at a time, however quickly start and stop follow each other.
    if (frameId || !running || document.hidden) return;
    lastAt = 0;
    frameId = requestAnimationFrame(frame);
  };
  const halt = () => { if (frameId) { cancelAnimationFrame(frameId); frameId = 0; } };

  let resizeQueued = false;
  addEventListener('resize', () => {
    if (!running || resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; if (running) resize(); });
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) halt(); else loop(); });

  return {
    start() {
      if (running || calm) return;
      resize();
      if (dots.length !== COUNT) dots = Array.from({ length: COUNT }, () => spawn());
      running = true; canvas.hidden = false;
      loop();
    },
    stop() {
      running = false; canvas.hidden = true;
      halt();
    },
  };
}
