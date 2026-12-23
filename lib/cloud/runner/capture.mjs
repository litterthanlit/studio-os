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
    const edge = async () => {
      const {
        model: { border },
      } = await cdp.send("DOM.getBoxModel", { nodeId });
      return Math.hypot(border[0] - border[2], border[1] - border[3]);
    };
    const original = await edge();
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
    await page.evaluate(async (selector) => {
      const element = document.querySelector(selector);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.race([
        Promise.allSettled(element.getAnimations().map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 900)),
      ]);
    }, target.selector);
    const ratio = (await edge()) / original;
    if (!Number.isFinite(ratio)) throw new Error("No measured value");
    const pressedScale = Math.round(ratio * 10000) / 10000;
    const { x, y, width, height } = target;
    if (width === undefined) return { pressedScale };
    const pixels = await page.screenshot({ type: "png", clip: { x, y, width, height }, timeout: 5000 });
    return { pressedScale, pressImage: "data:image/png;base64," + pixels.toString("base64") };
  } finally {
    await cdp.detach();
  }
}

export async function capture(browser, origin, { theme, route, reducedMotion, pressSelector, scrollY = 0 }) {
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
    await ctx.route("**/*", (request) =>
      new URL(request.request().url()).origin === origin ? request.continue() : request.abort(),
    );
    await ctx.routeWebSocket("**/*", (socket) => socket.close());
    const page = await ctx.newPage();
    // A load event may precede the route component, and the route can trigger
    // further dynamic imports. Track rendering resources, not polling or sockets.
    const pending = new Set();
    let lastResource = 0;
    page.on("request", (request) => {
      if (["script", "stylesheet", "font", "image"].includes(request.resourceType())) pending.add(request);
    });
    const finish = (request) => {
      if (pending.delete(request)) lastResource = Date.now();
    };
    page.on("requestfailed", finish);
    page.on("requestfinished", finish);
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
    await page.waitForFunction(
      () => {
        const main = document.querySelector("main:not([hidden]),[role=main]:not([hidden])");
        const region = main?.getClientRects().length ? main : document.body;
        return (
          region &&
          region.getAttribute("aria-busy") !== "true" &&
          (region.innerText?.trim().length > 0 || !!region.querySelector("img,canvas,video,svg"))
        );
      },
      null,
      { timeout: 15_000 },
    );
    const settle = async () => {
      lastResource = Date.now();
      const settleBy = lastResource + 12_000;
      while ((pending.size || Date.now() - lastResource < 850) && Date.now() < settleBy)
        await page.waitForTimeout(100);
      await page.evaluate(() => document.fonts.ready);
      // Allow React commits and Chromium's temporary compositing layers to settle
      // before capturing a fresh image for byte-exact verification.
      await page.evaluate(
        () => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 750 })),
      );
      await page.waitForTimeout(reducedMotion ? 1500 : 350);
    };
    await settle();
    if (scrollY) {
      // A lazy grid may change the document height as lower content mounts.
      // Settle those chunks before placing the requested viewport one last time.
      const move = () => page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), scrollY);
      await move();
      await settle();
      await move();
      await page.waitForTimeout(150);
    }
    const position = await page.evaluate(() => ({
      scrollY: Math.round(window.scrollY),
      scrollHeight: Math.max(document.scrollingElement?.scrollHeight || 0, innerHeight),
    }));
    const pixels = await page.screenshot({ type: "png", animations: "disabled", timeout: 8000 });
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
    return frame;
  } finally {
    await ctx.close();
  }
}
