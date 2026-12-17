/** Floating candle motes behind the full-screen pages. Respects reduced motion. */
export function createMotes(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let running = false;
  let dots: { x: number; y: number; r: number; vy: number; vx: number; a: number; t: number }[] = [];
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  const spawn = (y = Math.random() * innerHeight) => ({ x: Math.random() * innerWidth, y, r: Math.random() * 1.8 + .4, vy: -(Math.random() * .25 + .05), vx: (Math.random() - .5) * .15, a: Math.random() * .6 + .2, t: Math.random() * 6 });
  const frame = () => {
    if (!running) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const d of dots) {
      d.y += d.vy; d.x += d.vx; d.t += .02;
      if (d.y < -10) Object.assign(d, spawn(innerHeight + 10));
      const alpha = d.a * (0.6 + 0.4 * Math.sin(d.t));
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 5);
      g.addColorStop(0, `rgba(255,236,170,${alpha})`);
      g.addColorStop(1, 'rgba(212,175,55,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r * 5, 0, Math.PI * 2); ctx.fill();
    }
    requestAnimationFrame(frame);
  };
  addEventListener('resize', resize);
  return {
    start() {
      if (running || calm) return;
      resize();
      dots = Array.from({ length: 70 }, () => spawn());
      running = true; canvas.hidden = false; frame();
    },
    stop() { running = false; canvas.hidden = true; },
  };
}
