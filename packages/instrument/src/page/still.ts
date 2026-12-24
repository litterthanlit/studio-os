// Takes the clock and chance away from a page, so the same code always draws the same picture. Used to test what
// a number does and to compare a kept change with what was on screen. Never used while someone plays.
export function still() {
  let now = 0;
  let seed = 7;
  let ids = 0;
  let frames: { id: number; run: FrameRequestCallback }[] = [];
  let batch: typeof frames = [];
  let timers: { id: number; at: number; every?: number; run: () => void }[] = [];
  const epoch = 1767225600000;
  const RealDate = Date;
  const time = performance.now.bind(performance);
  performance.now = () => now;
  Date.now = () => epoch + now;
  globalThis.Date = new Proxy(RealDate, { construct: (target, args) => Reflect.construct(target, args.length ? args : [epoch + now]) });
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  globalThis.requestAnimationFrame = (run) => (frames.push({ id: (ids += 1), run }), ids);
  globalThis.cancelAnimationFrame = (id) => {
    for (const list of [frames, batch]) list.splice(0, list.length, ...list.filter((f) => f.id !== id));
  };
  const timer = (every: boolean) =>
    ((run: () => void, wait = 0, ...args: unknown[]) => {
      const at = Math.max(1, Number(wait) || 0);
      timers.push({ id: (ids += 1), at: now + at, ...(every ? { every: at } : {}), run: () => (run as (...a: unknown[]) => void)(...args) });
      return ids;
    }) as unknown as typeof setTimeout;
  globalThis.setTimeout = timer(false);
  globalThis.setInterval = timer(true) as unknown as typeof setInterval;
  globalThis.clearTimeout = globalThis.clearInterval = (id) => void (timers = timers.filter((t) => t.id !== id));
  // Only the last of many frames is looked at. The ones before it still run, but do not draw to the screen.
  let unseen = false;
  for (const kind of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
    if (!kind) continue;
    const gl = kind.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    const target = new WeakMap<object, unknown>();
    const bind = gl.bindFramebuffer;
    gl.bindFramebuffer = function (at, buffer) {
      if (at !== (this as unknown as WebGL2RenderingContext).READ_FRAMEBUFFER) target.set(this, buffer);
      return bind.call(this, at, buffer);
    };
    for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) {
      const draw = gl[name];
      if (draw)
        gl[name] = function (...args) {
          // A picture that is built up over many frames needs all of them.
          if (unseen && !target.get(this) && !(this as unknown as WebGL2RenderingContext).getContextAttributes()?.preserveDrawingBuffer) return;
          return draw.apply(this, args);
        };
    }
  }
  const settle = new MessageChannel();
  const breath = () => new Promise<void>((resolve) => ((settle.port1.onmessage = () => resolve()), settle.port2.postMessage(0)));
  (globalThis as Record<string, unknown>).__still = {
    time,
    pending: () => frames.length,
    async step(count = 1, each = 1000 / 60) {
      for (let i = 0; i < count; i += 1) {
        now += each;
        unseen = i < count - 1;
        for (const due of timers.filter((t) => t.at <= now)) {
          timers = due.every ? timers.map((t) => (t === due ? { ...t, at: now + due.every! } : t)) : timers.filter((t) => t !== due);
          due.run();
        }
        batch = frames;
        frames = [];
        for (let next = batch.shift(); next; next = batch.shift()) next.run(now);
        await breath();
      }
    },
  };
}
