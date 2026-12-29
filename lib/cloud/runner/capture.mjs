// Runs in the disposable browser environment. The trusted editor receives only pixels and
// candidate geometry. A page may lie about labels and source hints; neither grants access.
const viewport = { width: 1280, height: 800 };

function inspect() {
  const fields = {
    hint(el) {
      const source = el.closest("[data-source-file]")?.getAttribute("data-source-file");
      if (source) return source.slice(0, 320);
      const key = Object.keys(el).find((name) => name.startsWith("__reactFiber$"));
      let fiber = key && el[key];
      for (let depth = 0; fiber && depth < 8; depth++, fiber = fiber.return) {
        const file = fiber._debugSource?.fileName;
        if (typeof file === "string") return file.slice(-320);
        const stack = fiber._debugStack?.stack;
        if (typeof stack !== "string") continue;
        for (const match of stack
          .slice(0, 3000)
          .matchAll(
            /(?:https?:\/\/[^/]+\/|file:\/\/\/|webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?)([^?:\s)]+\.[jt]sx?)\b/g,
          )) {
          if (!/node_modules|_next|@vite/.test(match[1])) return match[1].slice(-320);
        }
      }
    },
    path(el) {
      const steps = [];
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        if (/^[A-Za-z][\w-]{0,80}$/.test(node.id) && document.querySelectorAll("#" + node.id).length === 1) {
          steps.unshift("#" + node.id);
          break;
        }
        const index = Array.prototype.indexOf.call(node.parentElement.children, node);
        steps.unshift(node.localName + ":nth-child(" + (index + 1) + ")");
        if (steps.length > 18) return "";
      }
      return steps.join(">");
    },
  };
  const targets = [];
  for (const el of document.body.querySelectorAll(
    "button,a,input,select,textarea,[role=button],h1,h2,h3,p,label,img,figure,canvas,video,li,section,article,nav,header,footer,main,[data-source-file],[aria-label],[role],summary,[tabindex]",
  )) {
    if (targets.length >= 160) break;
    const { x, y, width, height } = el.getBoundingClientRect();
    if (width < 2 || height < 2 || x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight)
      continue;
    if (!el.contains(document.elementFromPoint(x + width / 2, y + height / 2))) continue;
    const selector = fields.path(el);
    if (!selector || selector.length > 400) continue;
    const label = (el.getAttribute("aria-label") || el.getAttribute("alt") || el.innerText || el.localName)
      .trim()
      .slice(0, 90);
    targets.push({ selector, label, x, y, width, height, path: fields.hint(el) });
  }
  return targets.sort((a, b) => Number(a.selector.includes(">")) - Number(b.selector.includes(">")));
}

// Force CSS state in Chromium. No mouse events, form submission, or pointer handlers.
export async function measure(page, target) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: target.selector,
    });
    if (!nodeId) throw new Error("Selection changed");
    const box = async () => {
      const {
        model: { border, width, height },
      } = await cdp.send("DOM.getBoxModel", { nodeId });
      // The quad includes transforms, while the layout dimensions do not.
      // Measure the actual edges so rotating a button doesn't change its size.
      return {
        width, height,
        x: Math.hypot(border[0] - border[2], border[1] - border[3]),
        y: Math.hypot(border[0] - border[6], border[1] - border[7]),
      };
    };
    const settle = () => page.evaluate(async (selector) => {
      const element = document.querySelector(selector);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.race([
        Promise.allSettled(element.getAnimations().map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 900)),
      ]);
    }, target.selector);
    const original = await box();
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
    await settle();
    const pressed = await box();
    const { x, y, width, height } = target;
    const pixels = width === undefined ? undefined :
      await page.screenshot({ type: "png", clip: { x, y, width, height }, timeout: 5000 });
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    await settle();
    const released = await box();
    const sx = pressed.x / original.x, sy = pressed.y / original.y;
    // Keep the picture for other kinds of feedback, but only a uniform
    // transform can verify a scalar press control.
    const uniform = original.width === pressed.width && original.height === pressed.height &&
      Number.isFinite(sx) && Number.isFinite(sy) && Math.abs(sx - sy) < 0.0001;
    const restored = original.width === released.width && original.height === released.height &&
      Math.abs(original.x - released.x) < 0.01 && Math.abs(original.y - released.y) < 0.01;
    return {
      ...(uniform && restored ? { pressedScale: Math.round(sx * 10000) / 10000 } : {}),
      ...(pixels ? { pressImage: "data:image/png;base64," + pixels.toString("base64") } : {}),
    };
  } finally {
    await cdp.detach();
  }
}

// Short, owner-only samples of moving surfaces. The full PNG remains the sole
// source for selection, agent sharing, and verification. Never stream page code.
async function sampleMotion(page, frame, scene, stepped) {
  let remaining = Math.min(300000, 925000 - Buffer.byteLength(JSON.stringify(frame)));
  if (remaining < 30000) return;
  const visible = await page.evaluate(() => Array.from(document.querySelectorAll("canvas,video")).some(el => {
    const rect = el.getBoundingClientRect();
    return Math.min(rect.right, innerWidth) - Math.max(rect.left, 0) >= 160 &&
      Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0) >= 90;
  }));
  if (!visible) return;
  if (scene) {
    // The Studio scene viewer holds time still until the verification PNG is recorded.
    await page.evaluate(() => document.getElementById("studio-shader")?.dispatchEvent(new Event("studio:motion")));
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const start = Date.now();
    const samples = [];
    const sampleMs = 64; // Four 16 ms animation frames per sample.
    while (samples.length < 12 && Date.now() - start < 8000) {
      const tick = Date.now();
      // Keep Play's clock paused between samples. Free-running WebGL can
      // queue enough unseen draws to exhaust the command budget on close.
      if (stepped && samples.length) await page.clock.runFor(sampleMs);
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "jpeg", quality: 60,
        clip: { x: 0, y: frame.scrollY, ...viewport, scale: 0.5 },
      });
      if ((remaining -= data.length + 100) < 0 || data.length > 96000) break;
      samples.push({ ms: stepped ? samples.length * sampleMs : tick - start, image: "data:image/jpeg;base64," + data });
      await page.waitForTimeout(Math.max(0, 125 - (Date.now() - tick)));
    }
    if (samples.length >= 3 && samples.some(s => s.image !== samples[0].image)) frame.motion = samples;
  } finally {
    await cdp.detach();
  }
}

// Use one virtual timeline, including blank startup and lazy content.
// Hold it still for real I/O, even if an earlier header is already visible.
async function runIntro(page, drain, move, network) {
  const finalDrawMs = 32; // One reduced-motion 3D frame or two normal frames.
  const advance = async (ms) => {
    await page.clock.runFor(ms);
    // Round-trip through the renderer on the same connection as the
    // request events, including for timers fired on the final draw.
    await network.send("Runtime.evaluate", { expression: "void 0" });
    await drain();
  };
  for (let left = 1520 - finalDrawMs; left > 0; left -= 48) {
    // Reveal the target early. Retry while the page is growing, without
    // running a second intro or advancing the clock during lazy loads.
    if (move && await move()) {
      await page.waitForTimeout(60);
      await drain();
    }
    await advance(Math.min(48, left));
  }
  if (move) {
    await move();
    await page.waitForTimeout(60);
    await drain();
  }

  // Native animations use the compositor clock. Finish finite ones as
  // screenshot() would, leaving a draw for libraries like Framer Motion
  // that commit the final style on the frame after the finish event.
  const finished = page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(animation => {
      if (animation.playState === "finished" || animation.playState === "idle") return;
      if (!animation.playbackRate || !Number.isFinite(animation.effect?.getComputedTiming().endTime)) return;
      return new Promise(resolve => {
        // The finished promise resolves before the finish event is dispatched.
        animation.addEventListener("finish", resolve, { once: true });
        animation.addEventListener("cancel", resolve, { once: true });
        try { animation.finish(); } catch { resolve(); }
      });
    }));
  });
  // A page can swallow the event. Never wait indefinitely for its handler.
  await Promise.race([finished, page.waitForTimeout(500)]);
  await drain();
  await advance(finalDrawMs);
}

/**
 * @param {import("playwright-core").Browser} browser
 * @param {string} origin
 * @param {{ theme: string, route: string, reducedMotion: boolean, pressSelector?: string,
 *   scrollY?: number, scene?: boolean, frozenWebGL?: boolean, adaptiveFrame?: boolean, warm?: boolean,
 *   timedCanvas?: string, runtime?: import("../types").CloudRuntime, live?: import("../types").CloudOption }} settings
 * @param {(frame: import("../types").CloudFrame) => Promise<boolean>} [onStill] Save the PNG first. Return false to skip optional motion.
 * @returns {Promise<import("../types").CloudFrame & { liveLayout?: unknown }>}
 */
export async function capture(browser, origin, { theme, route, reducedMotion, pressSelector, scrollY = 0, scene = false, frozenWebGL = false, adaptiveFrame = false, warm = false, timedCanvas = undefined, runtime = undefined, live = undefined }, onStill) {
  if (!Number.isInteger(scrollY) || scrollY < 0 || scrollY > 40_000)
    throw new Error("Invalid scroll position");
  const url = new URL(route, origin);
  if (url.origin !== origin || url.username || url.password) throw new Error("Invalid route");
  const ctx = await browser.newContext({
    viewport,
    colorScheme: theme,
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  try {
    if (runtime) {
      if ((!scene && !/^#[A-Za-z][\w-]{0,80}$/.test(timedCanvas ?? "")) || !Number.isInteger(runtime.timeMs) || runtime.timeMs < 0 ||
          runtime.timeMs > 86400000 || runtime.seed !== undefined) throw new Error("Unsupported preview time");
      await ctx.addInitScript(ms => {
        Object.defineProperty(globalThis, "__studioTimeMs", { value: ms });
      }, runtime.timeMs);
    }
    await ctx.route("**/*", (request) =>
      new URL(request.request().url()).origin === origin ? request.continue() : request.abort(),
    );
    await ctx.routeWebSocket("**/*", (socket) => socket.close());
    // Keep heavy instanced scenes from starving the screenshot. Adaptive Play
    // also needs one repeatable frame for a byte-exact cold approval, even
    // when the artwork uses a random particle layout and a running clock.
    const stepped = (adaptiveFrame || (frozenWebGL && reducedMotion)) && !pressSelector;
    // Pause before the first document. A running clock between install and
    // pause shifts the phase of the first frame by a few real milliseconds.
    const start = new Date("2026-01-01T00:01:00Z");
    if (stepped && adaptiveFrame) await ctx.clock.pauseAt(start);
    const page = await ctx.newPage();
    if (stepped && !adaptiveFrame) {
      await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
      await page.clock.pauseAt(start);
    } else if (stepped) {
      // Same sequence as packages/instrument/src/page/still.ts. Confine it
      // to the disposable capture page. Live Play keeps its own randomness.
      await page.addInitScript(reduced3D => {
        // Playwright replays the pause lazily on the first clock read.
        // Read it before a slow module or fetch can shift the first frame.
        performance.now();
        // Playwright reschedules zero-delay intervals at the same tick
        // forever. Let the virtual clock advance as it would in a browser.
        const interval = globalThis.setInterval.bind(globalThis);
        globalThis.setInterval = (run, ms, ...args) =>
          interval(run, Number(ms) >= 1 ? ms : 4, ...args);
        // For instanced 3D with reduced motion, draw at half rate to avoid
        // queuing too much GPU work. Keep the same first and last frame
        // (16, 48, …, 1520 ms) and run intervening timers normally.
        if (reduced3D) {
          const later = globalThis.setTimeout.bind(globalThis);
          globalThis.requestAnimationFrame = run =>
            later(() => run(performance.now()), 32 - (performance.now() + 16) % 32);
          globalThis.cancelAnimationFrame = globalThis.clearTimeout.bind(globalThis);
        }
        let seed = 7;
        Math.random = () => {
          seed = (seed + 0x6d2b79f5) | 0;
          let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }, frozenWebGL && reducedMotion);
    }
    // A load event may precede the route component, and the route can trigger
    // further dynamic imports. Track rendering resources, not polling or sockets.
    const pending = new Set();
    let lastResource = 0;
    page.on("request", (request) => {
      if (["script", "stylesheet", "font", "image"].includes(request.resourceType()) ||
          (stepped && ["xhr", "fetch"].includes(request.resourceType()))) pending.add(request);
    });
    const finish = (request) => {
      if (pending.delete(request)) lastResource = Date.now();
    };
    page.on("requestfailed", finish);
    page.on("requestfinished", finish);
    // Playwright waits for interception before emitting "request". Chromium
    // already knows the request started, even if the network process is busy.
    const network = stepped && adaptiveFrame ? await ctx.newCDPSession(page) : null;
    if (network) {
      network.on("Network.requestWillBeSent", ({ requestId, type, loaderId }) => {
        // A worker's own script finishes in the worker target, never here.
        if (loaderId && ["Fetch", "XHR", "Script", "Stylesheet", "Font", "Image"].includes(type)) pending.add(requestId);
      });
      network.on("Network.loadingFinished", ({ requestId }) => finish(requestId));
      network.on("Network.loadingFailed", ({ requestId }) => finish(requestId));
      await network.send("Network.enable");
    }
    let response;
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      try {
        response = await page.goto(url.href, { waitUntil: "load", timeout: 35_000 });
        break;
      } catch {
        if (!browser.isConnected()) throw new Error("Cancelled");
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    if (!response?.ok() || new URL(page.url()).origin !== origin) throw new Error("App unavailable");
    // A React shell (e.g. just a nav bar) can contain text while the actual page
    // chunk is still compiling. An empty main landmark must not count as a screen.
    const ready = () => {
        const main = document.querySelector("main:not([hidden]),[role=main]:not([hidden])");
        const region = main?.getClientRects().length ? main : document.body;
        return (
          region &&
          region.getAttribute("aria-busy") !== "true" &&
          (region.innerText?.trim().length > 0 || !!region.querySelector("img,canvas,video,svg"))
        );
    };
    if (!stepped) await page.waitForFunction(ready, null, { timeout: 15_000 });
    else if (!adaptiveFrame) {
      for (let attempt = 0; attempt < 4 && !(await page.evaluate(ready)); attempt++) {
        await page.clock.fastForward(250);
        await page.waitForTimeout(100);
      }
      if (!(await page.evaluate(ready))) throw new Error("App unavailable");
    }
    const move = () => page.evaluate((top) => {
      const before = window.scrollY;
      if (before !== top) window.scrollTo({ top, behavior: "instant" });
      return window.scrollY !== before;
    }, scrollY);
    const settle = async () => {
      // Share one wait budget across startup and all intro steps. Drawing
      // a heavy scene must not spend the allowance for late resources.
      let remaining = 12_000;
      const drain = async (quietMs = 60) => {
        while (pending.size || Date.now() - lastResource < quietMs) {
          if (remaining <= 0) {
            if (stepped && pending.size) throw new Error("Unfinished artwork resources");
            return;
          }
          const before = performance.now();
          await page.waitForTimeout(Math.min(15, remaining));
          remaining -= performance.now() - before;
        }
      };
      lastResource = Date.now();
      await drain(warm ? 120 : 850);
      await page.evaluate(() => document.fonts.ready);
      if (stepped) {
        if (adaptiveFrame) {
          await runIntro(page, drain, scrollY ? move : undefined, network);
          if (!(await page.evaluate(ready))) throw new Error("App unavailable");
        } else {
          await page.clock.fastForward(250);
        }
        await page.evaluate(() => document.fonts.ready);
        return;
      }
      // Allow React commits and Chromium's temporary compositing layers to settle
      // before capturing a fresh image for byte-exact verification.
      await page.evaluate(
        () => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 750 })),
      );
      await page.waitForTimeout(warm ? 50 : reducedMotion ? 1500 : 350);
    };
    await settle();
    await network?.detach();
    if (scrollY) {
      // A lazy grid may change the document height as lower content mounts.
      // Settle those chunks before placing the requested viewport one last time.
      if (!stepped || !adaptiveFrame) {
        await move();
        await settle();
      }
      await move();
      await page.waitForTimeout(150);
    }
    const position = await page.evaluate(() => ({
      scrollY: Math.round(window.scrollY),
      scrollHeight: Math.max(document.scrollingElement?.scrollHeight || 0, innerHeight),
    }));
    // A project may declare a seekable module while its page still draws
    // from requestAnimationFrame. Require the host's completed-draw signal
    // on the same visible canvas on both sides of the screenshot. This is a
    // compatibility check. The independent approval render still compares PNGs.
    const mounted = runtime && !scene
      ? await page.evaluateHandle(selector => document.querySelector(selector), timedCanvas)
      : undefined;
    const checkPlayhead = async () => {
      const current = await mounted.evaluate((canvas, { selector, timeMs }) => {
        const matches = document.querySelectorAll(selector);
        if (!(canvas instanceof HTMLCanvasElement) || matches.length !== 1 || matches[0] !== canvas ||
            canvas.dataset.studioTimeMs !== String(timeMs)) return false;
        const rect = canvas.getBoundingClientRect();
        return !window.scrollX && !window.scrollY && rect.x === 0 && rect.y === 0 &&
          rect.width === innerWidth && rect.height === innerHeight &&
          canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          document.elementFromPoint(innerWidth / 2, innerHeight / 2) === canvas;
      }, { selector: timedCanvas, timeMs: runtime.timeMs });
      if (!current) throw new Error("The canvas did not confirm the requested playhead.");
    };
    if (mounted) await checkPlayhead();
    const pixels = await page.screenshot({ type: "png", animations: "disabled", timeout: 40000 });
    if (mounted) await checkPlayhead();
    const targets = await page.evaluate(inspect);
    const frame = {
      ...viewport,
      ...position,
      targets,
      image: "data:image/png;base64," + pixels.toString("base64"),
    };
    if (pressSelector) {
      const target = targets.find((t) => t.selector === pressSelector);
      if (!target) throw new Error("Selection changed");
      Object.assign(frame, await measure(page, target));
    }
    // Extract only on an explicit Play request. This private sidecar is
    // validated separately and must never enter the stored verification PNG.
    if (live) {
      const { layoutLive } = await import("../layout-live/extract.mjs");
      frame.liveLayout = await layoutLive(page, live).catch(() => null);
    }
    if (!pressSelector && !reducedMotion && !runtime && !live) {
      // Deliver the PNG before sampling motion. Limit the entire clip,
      // including a single slow CDP call, to the eight-second budget.
      if (onStill && !(await onStill(frame))) return frame;
      const preview = { ...frame };
      const clip = async () => {
        await sampleMotion(page, preview, scene, stepped);
        return preview;
      };
      return await Promise.race([clip(), page.waitForTimeout(8000).then(() => frame)]).catch(() => frame);
    }
    return frame;
  } finally {
    await ctx.close();
  }
}
