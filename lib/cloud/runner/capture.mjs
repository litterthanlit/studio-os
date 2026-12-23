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
          .matchAll(/(?:https?:\/\/[^/]+\/|file:\/\/\/|webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?)([^?:\s)]+\.[jt]sx?)\b/g)) {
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

export async function capture(browser, origin, { theme, route, reducedMotion, pressSelector }) {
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
    await page.waitForFunction(
      () => document.body?.innerText.trim().length > 0 || !!document.querySelector("img,canvas"),
      null,
      { timeout: 6500 },
    );
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const pixels = await page.screenshot({ type: "png", animations: "disabled", timeout: 8000 });
    const targets = await page.evaluate(inspect);
    const frame = { ...viewport, targets, image: "data:image/png;base64," + pixels.toString("base64") };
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
