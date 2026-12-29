import { PROTOCOL, type Change, type FromPage, type Setup, type ToPage } from "../protocol";

// Runs in the app's page before the app does. The app's source reads its numbers from here, so a new number is
// in the next frame. Nothing here knows which app it is.

type Site = number[];
type Made = Record<string, unknown>;
type Kept = { slots: Site; make: () => Made; whole: boolean };
type Clock = { t: number; grew: number; at: number };
type Program = { gl: WebGL2RenderingContext; program: WebGLProgram; slots: Set<number>; places?: Map<number, WebGLUniformLocation> };

export function start(setup: Setup) {
  const numbers = new Float64Array(setup.room);
  const words: string[] = [];
  const read = new Set<number>();
  const v = setup.discover ? watched(numbers, read) : numbers;

  const asked = new Map<number, number | string>();
  /** For `check`: the app starts with these, as if they were in its code. */
  const given = new Map((setup.workshop && (globalThis as { __studioGiven?: Change[] }).__studioGiven) || []);
  const known = new Set<number>();
  /** What the code itself says, which an edit can change while the app runs. */
  const code = new Map<number, number | string>();
  const units = new Map(setup.styles.map(([slot, unit]) => [slot, unit]));
  const replays = new Map(setup.replays);
  const shaderClocks = new Map(setup.clocks);

  /* Copies the app made of a number */

  const again: { slots: Site; run: () => void }[] = [];
  const owners = new Map<number, Set<WeakRef<object>>>();
  const keptBy = new WeakMap<object, Kept[]>();
  const busy = new WeakMap<Site, { run: number; last: number; off: boolean }>();
  let frames = 0;

  function keep(owner: object, slots: Site, make: () => Made, whole = false) {
    // What is made in every frame picks up new numbers by itself. Following it would only cost time.
    const site = busy.get(slots) ?? { run: 0, last: -1, off: false };
    busy.set(slots, site);
    if (site.off) return;
    if (site.last !== frames) (site.run = site.last === frames - 1 ? site.run + 1 : 1), (site.last = frames);
    if (site.run > 30) return void (site.off = true);
    const kept = keptBy.get(owner);
    if (kept) kept.push({ slots, make, whole });
    else keptBy.set(owner, [{ slots, make, whole }]);
    const ref = new WeakRef(owner);
    for (const slot of slots) {
      const all = (owners.get(slot) ?? new Set()).add(ref);
      owners.set(slot, all);
      if (all.size % 4096 === 0) for (const old of all) if (!old.deref()) all.delete(old);
    }
  }

  /* Clocks. A number that multiplies a running clock is a speed, and `a` keeps its motion where it was. */

  const clocks = new Map<number, Clock>();
  const uniformClocks = new Map<string, Clock>();
  const phase = new Map<number, number>();
  // A name such as `time` promises little. Only what has kept growing, and grew just now, is a clock.
  const tick = (clock: Clock, t: number) => {
    if (t < clock.t) clock.grew = 0;
    else if (t > clock.t && clock.at !== frames) (clock.grew += 1), (clock.at = frames);
    clock.t = t;
  };
  const clockAt = (slot: number) => {
    const clock = clocks.get(slot) ?? uniformClocks.get(shaderClocks.get(slot) ?? "");
    return clock && clock.grew > 12 && clock.at >= frames - 2 ? clock.t : undefined;
  };
  const shown = (slot: number) => {
    const to = asked.get(slot) as number;
    const a = phase.get(slot);
    const t = a ? (clocks.get(slot) ?? uniformClocks.get(shaderClocks.get(slot) ?? ""))?.t : undefined;
    return a && t ? to + a / t : to;
  };

  /* Setting values */

  let waiting = new Map<number, number | string>();
  const calls = new Map<number, () => void>();
  let replaying = false;

  function flush() {
    const changed = new Set<number>();
    for (const [slot, value] of waiting) {
      if (Object.is(asked.get(slot), value)) continue;
      const t = typeof value === "number" ? clockAt(slot) : undefined;
      if (t) phase.set(slot, (numbers[slot] - (value as number)) * t);
      else phase.delete(slot);
      asked.set(slot, value);
      changed.add(slot);
    }
    waiting = new Map();
    for (const [slot, a] of phase) if (a) changed.add(slot);
    if (changed.size === 0) return;

    const moved: { owner: Record<string, unknown>; kept: Kept; before: Made }[] = [];
    const looked = new Set<object>();
    for (const slot of changed) {
      for (const ref of owners.get(slot) ?? []) {
        const owner = ref.deref();
        if (!owner) owners.get(slot)!.delete(ref);
        else if (!looked.has(owner)) {
          looked.add(owner);
          for (const kept of keptBy.get(owner)!) if (kept.slots.some((s) => changed.has(s))) moved.push({ owner: owner as Made, kept, before: kept.make() });
        }
      }
    }
    for (const slot of changed) {
      const value = asked.get(slot)!;
      if (typeof value === "string") words[slot] = value;
      else numbers[slot] = shown(slot);
      if (units.has(slot)) document.documentElement.style.setProperty(`--s${slot}`, `${value}${units.get(slot)}`);
    }
    for (const { slots, run } of again) if (slots.some((slot) => changed.has(slot))) run();
    // A copy the app has changed since is the app's own state now, so it stays.
    for (const { owner, kept, before } of moved) if (!graft(owner, before, kept.make(), 0) && kept.whole) rework(owner);
    for (const program of programs) upload(program, changed);
    const runs = new Set([...changed].filter((s) => replays.has(s)).map((s) => replays.get(s)!));
    replaying = true;
    for (const run of runs) attempt(() => calls.get(run)?.());
    replaying = false;
  }

  /** Says whether every part worked out from the number could be put in place. */
  function graft(into: Made, before: Made, after: Made, depth: number): boolean {
    let whole = true;
    for (const key of Object.keys(after)) {
      const [now, was, next] = [into[key], before[key], after[key]];
      if (Object.is(was, next)) continue;
      if (typeof next !== "object" || next === null) {
        if (Object.is(now, was)) into[key] = next;
        else if (depth > 0) whole = false;
      } else if (ArrayBuffer.isView(next) && ArrayBuffer.isView(now) && now.byteLength === next.byteLength) {
        (now as Float32Array).set(next as Float32Array);
        resend(now);
      } else if (depth < 4 && typeof now === "object" && now !== null && typeof was === "object" && was !== null) whole = graft(now as Made, was as Made, next as Made, depth + 1) && whole;
    }
    return whole;
  }

  // A camera works its matrix out from its angle and from the shape of the window. The app has set the window since,
  // so the matrix can't be copied from a new camera. Objects like that have a method
  // that works it out again. A plain `update()` often moves the app one step on, so it is left alone.
  function rework(owner: Made) {
    const names = new Set<string>();
    for (let at = Object.getPrototypeOf(owner) as object | null; at && at !== Object.prototype; at = Object.getPrototypeOf(at) as object | null) for (const name of Object.getOwnPropertyNames(at)) names.add(name);
    for (const name of names) if (/^update[A-Z]/.test(name) && typeof owner[name] === "function" && (owner[name] as () => void).length === 0) attempt(() => (owner[name] as () => void)());
  }

  /* Shaders */

  const programs = new Set<Program>();
  const inShader = new WeakMap<WebGLShader, Set<number>>();
  const inProgram = new WeakMap<WebGLProgram, Program>();
  const current = new WeakMap<object, WebGLProgram | null>();
  const placeNames = new WeakMap<WebGLUniformLocation, string>();
  const placeClocks = new WeakMap<WebGLUniformLocation, Clock>();
  const sent = new WeakMap<ArrayBufferView, { gl: WebGL2RenderingContext; buffer: WebGLBuffer }>();
  const use = new WeakMap<object, (program: WebGLProgram | null) => void>();
  const made = { count: 0 };
  const pixelDependent = new WeakSet<WebGL2RenderingContext>();
  const lastUse = new WeakMap<WebGL2RenderingContext, number>();

  function upload(it: Program, only?: Set<number>) {
    if (!it.places) return;
    const { gl } = it;
    const before = current.get(gl) ?? null;
    const slots = only ? [...only].filter((s) => it.places!.has(s)) : [...it.places.keys()];
    if (slots.length === 0) return;
    const set = use.get(gl)!;
    if (before !== it.program) set(it.program);
    for (const slot of slots) gl.uniform1f(it.places.get(slot)!, numbers[slot]);
    if (before !== it.program) set(before);
  }

  function resend(data: ArrayBufferView) {
    const at = sent.get(data);
    if (!at) return;
    const bound = at.gl.getParameter(at.gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    at.gl.bindBuffer(at.gl.ARRAY_BUFFER, at.buffer);
    at.gl.bufferSubData(at.gl.ARRAY_BUFFER, 0, data);
    at.gl.bindBuffer(at.gl.ARRAY_BUFFER, bound);
  }

  for (const kind of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
    if (!kind) continue;
    const gl = kind.prototype as WebGL2RenderingContext;
    const real = { shaderSource: gl.shaderSource, attachShader: gl.attachShader, linkProgram: gl.linkProgram, useProgram: gl.useProgram, deleteProgram: gl.deleteProgram, getUniformLocation: gl.getUniformLocation, uniform1f: gl.uniform1f, bufferData: gl.bufferData };
    gl.shaderSource = function (shader, source) {
      if (usesPixelCoordinates(source)) pixelDependent.add(this);
      const slots = new Set([...source.matchAll(/\bstudio_s(\d+)\b/g)].map((m) => Number(m[1])));
      if (slots.size === 0) return real.shaderSource.call(this, shader, source);
      inShader.set(shader, slots);
      const at = afterHead(source);
      const names = [...slots].map((s) => `uniform highp float studio_s${s};`).join(" ");
      real.shaderSource.call(this, shader, `${source.slice(0, at)}${names}\n${source.slice(at)}`);
    };
    gl.attachShader = function (program, shader) {
      const slots = inShader.get(shader);
      if (slots) {
        const it = inProgram.get(program) ?? { gl: this, program, slots: new Set<number>() };
        for (const slot of slots) it.slots.add(slot);
        inProgram.set(program, it);
      }
      real.attachShader.call(this, program, shader);
    };
    gl.linkProgram = function (program) {
      const it = inProgram.get(program);
      if (it) (it.places = undefined), programs.add(it);
      real.linkProgram.call(this, program);
    };
    gl.useProgram = function (program) {
      use.set(this, (p) => real.useProgram.call(this, p));
      real.useProgram.call(this, program);
      current.set(this, program);
      const it = program && inProgram.get(program);
      if (it) lastUse.set(this, frames);
      if (!it || it.places) return;
      it.places = new Map();
      for (const slot of it.slots) {
        const place = real.getUniformLocation.call(this, program!, `studio_s${slot}`);
        if (place) it.places.set(slot, place);
      }
      upload(it);
    };
    gl.deleteProgram = function (program) {
      const it = program && inProgram.get(program);
      if (it) programs.delete(it);
      real.deleteProgram.call(this, program);
    };
    if (shaderClocks.size > 0 || setup.discover) {
      const watchedNames = new Set(shaderClocks.values());
      gl.getUniformLocation = function (program, name) {
        const place = real.getUniformLocation.call(this, program, name);
        if (place && watchedNames.has(name)) placeNames.set(place, name);
        return place;
      };
      gl.uniform1f = function (place, x) {
        const name = place && placeNames.get(place);
        if (name) {
          const clock = placeClocks.get(place!) ?? { t: x, grew: 0, at: 0 };
          tick(clock, x);
          placeClocks.set(place!, clock);
          uniformClocks.set(name, clock);
        }
        real.uniform1f.call(this, place, x);
      };
    }
    gl.bufferData = function (this: WebGL2RenderingContext, target: number, data: unknown, ...rest: unknown[]) {
      if (target === this.ARRAY_BUFFER && ArrayBuffer.isView(data)) {
        const buffer = this.getParameter(this.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
        if (buffer) sent.set(data, { gl: this, buffer });
      }
      (real.bufferData as (...args: unknown[]) => void).call(this, target, data, ...rest);
    } as typeof gl.bufferData;
    if (setup.discover)
      for (const name of ["createBuffer", "createTexture", "createFramebuffer", "createProgram"] as const) {
        const create = gl[name] as () => unknown;
        (gl as unknown as Record<string, unknown>)[name] = function (this: unknown) {
          made.count += 1;
          return create.call(this);
        };
        const gone = name.replace("create", "delete") as "deleteBuffer";
        const remove = gl[gone] as (it: unknown) => void;
        (gl as unknown as Record<string, unknown>)[gone] = function (this: unknown, it: unknown) {
          if (it) made.count -= 1;
          remove.call(this, it);
        };
      }
  }

  /* Frames */

  const realFrame = globalThis.requestAnimationFrame.bind(globalThis);
  const realNow = performance.now.bind(performance);
  const realDate = Date.now;
  let queue: { id: number; run: FrameRequestCallback }[] = [];
  let batch: typeof queue = [];
  let ids = 0;
  let booked = false;
  let held: number | undefined;
  let heldDate = 0;
  const after: (() => void)[] = [];

  // Only a live, continuously redrawing shader may borrow a smaller backing
  // buffer. Preserve the CSS viewport, camera, shader values and aspect.
  // Never resize a replay, a fixed image, a probe or an offscreen target.
  let interactive = false, settleAt = 0, lastFrame = 0, slowUntil = 0;
  const sized = /^(?:\d+(?:\.\d+)?)(?:px|%|vw|vh)$/;
  let reduced: { gl: WebGL2RenderingContext; canvas: HTMLCanvasElement; width: number; height: number } | undefined;
  function resolution(now: number) {
    if (lastFrame && now - lastFrame > 34) slowUntil = now + 500;
    lastFrame = now;
    // Start the idle grace period on draw, not receipt. An overloaded
    // renderer can take longer than the grace period to reach this frame.
    if (acknowledge) settleAt = interactive ? now + 250 : 0;
    const moving = settleAt > now && !document.hidden;
    if (reduced) {
      const { gl, canvas, width, height } = reduced;
      if (canvas.width * 2 !== width || canvas.height * 2 !== height) {
        reduced = undefined; // The app took ownership of its buffer again.
      } else if (!moving || pixelDependent.has(gl) || gl.isContextLost()) {
        reduced = undefined;
        canvas.width = width;
        canvas.height = height;
        if (!gl.isContextLost()) gl.viewport(0, 0, width, height);
      }
      return;
    }
    if (!moving || now > slowUntil || !queue.length || frames < 4 || !programs.size) return;
    const [{ gl }] = programs;
    const canvas = gl.canvas;
    if (lastUse.get(gl) !== frames - 1 || pixelDependent.has(gl) || gl.isContextLost() ||
      !(canvas instanceof HTMLCanvasElement) || !canvas.isConnected ||
      !sized.test(canvas.style.width) || !sized.test(canvas.style.height) ||
      document.querySelectorAll("canvas").length !== 1) return;
    const { width, height } = canvas;
    if (width * height < 400000 || width % 2 || height % 2 ||
      gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height ||
      gl.getContextAttributes()?.preserveDrawingBuffer !== false || gl.getParameter(gl.FRAMEBUFFER_BINDING) ||
      gl.isEnabled(gl.SCISSOR_TEST)) return;
    const viewport = gl.getParameter(gl.VIEWPORT);
    if (!viewport || viewport[0] || viewport[1] || viewport[2] !== width || viewport[3] !== height) return;
    reduced = { gl, canvas, width, height };
    canvas.width = width / 2;
    canvas.height = height / 2;
    gl.viewport(0, 0, width / 2, height / 2);
  }

  performance.now = () => held ?? realNow();
  Date.now = () => (held === undefined ? realDate() : heldDate);
  const book = () => {
    if (!booked) (booked = true), realFrame(frame);
  };
  globalThis.requestAnimationFrame = (run) => {
    queue.push({ id: (ids += 1), run });
    book();
    return ids;
  };
  // One callback can cancel another that waits for the same frame.
  globalThis.cancelAnimationFrame = (id) => {
    for (const list of [queue, batch]) list.splice(0, list.length, ...list.filter((q) => q.id !== id));
  };

  function runQueue(now: number) {
    batch = queue;
    queue = [];
    for (let one = batch.shift(); one; one = batch.shift()) {
      const fine = attempt(() => one!.run(now));
      // While numbers are being tried, one that breaks a frame must not end the app's loop.
      if (!fine && setup.discover && !queue.some((q) => q.run === one!.run)) queue.push(one);
    }
  }

  function frame(now: number) {
    booked = false;
    frames += 1;
    if (setup.discover) read.clear();
    resolution(realNow());
    attempt(flush);
    runQueue(now);
    if (acknowledge) say({ type: "frame", seq: acknowledge, at: performance.timeOrigin + realNow() }), (acknowledge = 0);
    for (const run of after.splice(0)) attempt(run);
  }

  /** Draws the same moment again. Only the last drawing of a frame reaches the screen. */
  function redraw() {
    attempt(flush);
    runQueue(held ?? realNow());
  }

  function attempt(run: () => void) {
    try {
      run();
      return true;
    } catch (error) {
      problems.push(String((error as Error)?.stack ?? error).slice(0, 400));
      say({ type: "problem", message: String((error as Error)?.message ?? error).slice(0, 300) });
      if (!replaying && !setup.discover) globalThis.reportError?.(error);
      return false;
    }
  }
  const problems: string[] = [];

  /* Pictures */

  const stage = () => [...document.querySelectorAll("canvas")].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const small = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  function look(width: number) {
    const canvas = stage();
    if (!canvas?.width) return;
    const height = Math.max(1, Math.round((width * canvas.height) / canvas.width));
    if (small.canvas.width !== width || small.canvas.height !== height) (small.canvas.width = width), (small.canvas.height = height);
    small.globalCompositeOperation = "copy";
    small.drawImage(canvas, 0, 0, width, height);
    return small.getImageData(0, 0, width, height);
  }

  /* The other side */

  let port: MessagePort | undefined;
  let acknowledge = 0;
  let hand = false;
  const say = (message: FromPage, transfer: Transferable[] = []) => port?.postMessage(message, transfer);

  function hear(message: ToPage) {
    if (message.type === "set") {
      interactive = message.interactive === true && !setup.discover && !setup.workshop;
      for (const [slot, value] of message.changes) if (known.has(slot) && typeof value === typeof asked.get(slot) && (typeof value === "string" || Number.isFinite(value))) waiting.set(slot, value);
      acknowledge = message.seq;
      book();
    } else if (message.type === "picture")
      after.push(() => {
        const canvas = stage();
        if (!canvas?.width) return say({ type: "picture", seq: message.seq, picture: null });
        void createImageBitmap(canvas, { resizeWidth: message.width, resizeQuality: "medium" }).then((picture) => say({ type: "picture", seq: message.seq, picture }, [picture]), () => say({ type: "picture", seq: message.seq, picture: null }));
      }),
        book();
    else if (message.type === "kept") for (const [slot, value] of message.code) code.set(slot, value);
    else hand = message.on;
  }

  const listen = globalThis.addEventListener.bind(globalThis);
  if (window.parent !== window) {
    listen("message", (event) => {
      if (event.source !== window.parent || event.data?.studio !== "open" || event.data.key !== setup.key || !event.ports[0]) return;
      event.stopImmediatePropagation();
      port?.close();
      port = event.ports[0];
      port.onmessage = (e) => hear(e.data as ToPage);
      say({ type: "ready", protocol: PROTOCOL, code: [...code] });
    });
    window.parent.postMessage({ studio: "here", protocol: PROTOCOL }, "*");
  }
  for (const type of ["pointermove", "pointerdown", "pointerup", "pointerrawupdate"] as "pointermove"[])
    listen(type, (event) => {
      if (!event.isTrusted || !port || (event.type === "pointerrawupdate" && !event.altKey)) return;
      say({ type: "pointer", x: event.clientX / innerWidth, y: event.clientY / innerHeight, alt: event.altKey, down: event.buttons > 0 });
      // The hand is on a control now, so the app does not also turn or hover.
      if (hand && event.altKey) event.stopImmediatePropagation();
    }, { capture: true, passive: true });
  for (const type of ["mousemove", "touchmove"] as const) listen(type, (event) => void (hand && event.isTrusted && event.altKey && event.stopImmediatePropagation()), { capture: true, passive: true });
  for (const type of ["keydown", "keyup"] as const)
    listen(type, (event) => {
      if (!event.isTrusted || !port) return;
      const undo = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z";
      if (!undo && event.key !== "Alt") return;
      if (undo) event.preventDefault(), event.stopImmediatePropagation();
      if (type === "keydown" || event.key === "Alt") say({ type: "key", key: type === "keyup" ? "AltUp" : event.key, meta: event.metaKey || event.ctrlKey, shift: event.shiftKey });
    }, { capture: true });

  for (const [slot, unit, value] of setup.styles) {
    known.add(slot);
    code.set(slot, value);
    asked.set(slot, given.get(slot) ?? value);
    if (given.has(slot)) document.documentElement.style.setProperty(`--s${slot}`, `${given.get(slot)}${unit}`);
  }

  const studio = {
    v,
    c: words,
    add(cells: Change[]) {
      for (const [slot, value] of cells) {
        known.add(slot);
        // The same file can run again after an edit. A number the builder just wrote wins over what was asked.
        const same = Object.is(code.get(slot) ?? value, value);
        code.set(slot, value);
        const from = (same ? asked.get(slot) : undefined) ?? given.get(slot) ?? value;
        asked.set(slot, from);
        phase.delete(slot);
        if (typeof from === "string") words[slot] = from;
        else numbers[slot] = from;
      }
      if (port) say({ type: "ready", protocol: PROTOCOL, code: [...code] });
    },
    again: (slots: Site, run: () => void) => void again.push({ slots, run }),
    own<T extends object>(owner: T, slots: Site, make: () => Made) {
      keep(owner, slots, make);
      return owner;
    },
    made<T extends object>(owner: T, slots: Site, make: () => Made) {
      keep(owner, slots, make, true);
      return owner;
    },
    put(owner: Made, key: string, value: unknown, slots: Site, make: () => Made) {
      owner[key] = value;
      if (owner && typeof owner === "object") keep(owner, slots, make);
      return value;
    },
    field(owner: object, value: unknown, slots: Site, make: () => Made) {
      keep(owner, slots, make);
      return value;
    },
    last(slot: number, run: () => void) {
      if (!replaying) calls.set(slot, run);
    },
    t(slots: number[], value: number) {
      for (const slot of slots) {
        const clock = clocks.get(slot);
        if (clock) tick(clock, value);
        else clocks.set(slot, { t: value, grew: 0, at: 0 });
      }
      return value;
    },
    ...(setup.workshop ? { workshop: { set: (changes: Change[]) => changes.forEach(([s, x]) => waiting.set(s, x)), redraw, look, read, known: () => known, time: () => (globalThis as unknown as { __still: { time(): number } }).__still.time(), calls, replays, problems, made, owned: (slot: number) => [...(owners.get(slot) ?? [])].some((ref) => ref.deref()), hold: (on: boolean) => ((held = on ? realNow() : undefined), (heldDate = realDate())) } } : {}),
  };
  (globalThis as Record<string, unknown>).__studio = studio;
  if ("workshop" in studio) (globalThis as Record<string, unknown>).workshop = () => studio.workshop;
}

const watched = (numbers: Float64Array, read: Set<number>) =>
  new Proxy(numbers, {
    get(target, key) {
      const slot = Number(key);
      read.add(slot);
      return target[slot];
    },
  });

// Depth is independent of the canvas size. Shader libraries also include
// unused helpers for effects like dithering. Ignore only simple, definitely
// inactive blocks, keeping nested conditionals and implementation defines.
function usesPixelCoordinates(source: string) {
  const pixels = /\bgl_(?:FragCoord\b(?!\.[zw]\b)|PointSize\b)/;
  if (!pixels.test(source)) return false;
  const names = new Set([...source.matchAll(/#\s*define\s+(\w+)/g)].map(m => m[1]));
  return pixels.test(source.replace(/#\s*ifdef\s+([A-Z]\w*)\s*\n[^#]*#\s*endif\b/g,
    (block, name: string) => name.startsWith("GL_") || names.has(name) ? block : ""));
}

/** Past the lines that have to come first in a shader, and past the condition they may stand in. */
function afterHead(source: string) {
  let [at, depth, waiting] = [0, 0, false];
  for (const { 0: line, 1: word, index } of source.matchAll(/^[ \t]*#[ \t]*(\w+)[^\n]*(?:\n|$)/gm)) {
    if (/^if/.test(word)) depth += 1;
    else if (word === "endif") depth -= 1;
    else if (word === "version" || word === "extension") waiting = true;
    if (waiting && depth === 0) (at = index + line.length), (waiting = false);
  }
  return at;
}
