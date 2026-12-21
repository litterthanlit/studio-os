import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import sharp from "sharp";
import {
  type AssertionMeasurement,
  type BehaviorAssertion,
  type LiveComponentDecision,
  sha256Hex,
} from "../contract/decision";
import { buildMinimalSubprocessEnv } from "./builder";
import type { FixtureControl, RepositoryFixture } from "../contract/fixture";
import type {
  BehaviorCheckResult,
  DimensionStatus,
  RuntimeErrors,
  VisualCheckResult,
} from "../contract/report";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

function resolveChromeExecutable(): string {
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  for (const candidate of [
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ]) {
    if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) return candidate;
  }
  throw new Error("No Chromium/Chrome executable found. Set PUPPETEER_EXECUTABLE_PATH.");
}

async function startStaticServer(
  distDir: string,
  entryFile: string,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const resolvedRoot = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = decodeURIComponent(rawUrl.split("?")[0] ?? "/");
    const rel = pathname === "/" ? entryFile : pathname.replace(/^\/+/, "");
    const candidatePath = path.resolve(resolvedRoot, rel);
    if (!candidatePath.startsWith(resolvedRoot)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    let filePath = candidatePath;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (!path.extname(rel)) {
        filePath = path.resolve(resolvedRoot, entryFile);
      } else {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function pauseNamedAnimations(page: Page, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const paused = await page.evaluate((targetNames) => {
    const allowed = new Set(targetNames);
    const pausedNames: string[] = [];
    for (const anim of document.getAnimations()) {
      const cssName = "animationName" in anim ? String((anim as CSSAnimation).animationName) : "";
      if (cssName && allowed.has(cssName)) {
        try {
          anim.pause();
          anim.currentTime = 0;
          if (!pausedNames.includes(cssName)) pausedNames.push(cssName);
        } catch {
          // ignore unpausable animations
        }
      }
    }
    return pausedNames.sort();
  }, names);
  if (paused.length > 0) {
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  }
  return paused;
}

export async function captureRgbDigest(
  pngBuffer: Buffer,
): Promise<{ rgbSha256: string; rgb: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(pngBuffer)
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    rgbSha256: sha256Hex(data),
    rgb: data,
    width: info.width,
    height: info.height,
  };
}

function computeRgbDiffShare(
  a: { rgb: Buffer; width: number; height: number },
  b: { rgb: Buffer; width: number; height: number },
): number | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const totalPixels = a.width * a.height;
  if (totalPixels === 0) return 0;
  let differing = 0;
  for (let i = 0; i < totalPixels * 3; i += 3) {
    if (a.rgb[i] !== b.rgb[i] || a.rgb[i + 1] !== b.rgb[i + 1] || a.rgb[i + 2] !== b.rgb[i + 2]) {
      differing++;
    }
  }
  return differing / totalPixels;
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sample the CSS animation timeline at the approved offset. Normal page timers
 * and the subsequent interactive behavior assertions still run in real time.
 */
async function captureFrame(page: Page, holdMs?: number): Promise<Buffer> {
  const client = await page.createCDPSession();
  let pressed = false;
  try {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      // Settle finite entry and hover transitions before the press starts.
      for (const animation of document.getAnimations()) {
        if (animation.playState === "running" &&
            Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
    });
    await client.send("Animation.enable");
    await client.send("Animation.setPlaybackRate", { playbackRate: 0 });
    if (holdMs !== undefined) {
      await page.mouse.down();
      pressed = true;
      await sleep(holdMs);
      await page.evaluate((offset) => {
        for (const animation of document.getAnimations()) {
          if (animation.playState !== "running") continue;
          const end = Number(animation.effect?.getComputedTiming().endTime);
          if (Number.isFinite(end)) animation.currentTime = Math.min(end, offset);
        }
      }, holdMs);
    }
    return Buffer.from(await page.screenshot({ type: "png" }));
  } finally {
    try {
      await client.send("Animation.setPlaybackRate", { playbackRate: 1 });
    } catch {
      // Ignore CDP teardown errors so the original capture failure is preserved.
    }
    try {
      await client.detach();
    } catch {
      // Ignore detach errors.
    }
    if (pressed) {
      try {
        await page.mouse.up();
      } catch {
        // Ignore mouse release errors if page already closed.
      }
    }
  }
}

function resolveRouteUrl(baseUrl: string, defaultRoute: string, targetRoute?: string): string {
  const raw = targetRoute ?? defaultRoute;
  if (raw.startsWith("#")) {
    const basePath = defaultRoute.split("#")[0] ?? "/";
    const normalizedPath = basePath.startsWith("/") ? basePath : `/${basePath}`;
    return `${baseUrl}${normalizedPath}${raw}`;
  }
  const normalized = raw.startsWith("/") ? raw : `/${raw}`;
  return `${baseUrl}${normalized}`;
}

async function ensureRoute(
  page: Page,
  baseUrl: string,
  defaultRoute: string,
  targetRoute: string | undefined,
  waitSelector: string,
  pauseAnimations: string[],
): Promise<{ ok: boolean; pausedAnimations: string[]; route: string; reason?: string }> {
  const desiredUrl = resolveRouteUrl(baseUrl, defaultRoute, targetRoute);
  const currentUrl = page.url();
  const desiredRoute = targetRoute ?? defaultRoute;

  if (currentUrl !== desiredUrl) {
    const currentBase = currentUrl.split("#")[0];
    const desiredBase = desiredUrl.split("#")[0];
    if (currentBase === desiredBase) {
      const nextHash = desiredUrl.includes("#") ? desiredUrl.slice(desiredUrl.indexOf("#")) : "";
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, nextHash);
      await sleep(80);
    } else {
      await page.goto(desiredUrl, { waitUntil: "networkidle0", timeout: 20_000 });
    }
  }

  try {
    await page.waitForSelector(waitSelector, { timeout: 2_500 });
  } catch {
    return {
      ok: false,
      pausedAnimations: [],
      route: desiredRoute,
      reason: `Selector "${waitSelector}" did not mount at route "${desiredRoute}".`,
    };
  }

  await page.evaluate(async () => {
    if ("fonts" in document) {
      await document.fonts.ready;
    }
  });
  await sleep(60);
  const pausedAnimations = await pauseNamedAnimations(page, pauseAnimations);
  return { ok: true, pausedAnimations, route: desiredRoute };
}

async function getControlHitPoint(
  page: Page,
  control: FixtureControl,
): Promise<{ x: number; y: number } | null> {
  const rect = await page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  }, control.selector);
  if (!rect) return null;
  const xRatio = control.pressOffset?.xRatio ?? 0.5;
  const yRatio = control.pressOffset?.yRatio ?? 0.5;
  return {
    x: rect.x + rect.width * xRatio,
    y: rect.y + rect.height * yRatio,
  };
}

async function sampleComputedScale(page: Page, selector: string): Promise<number | "none" | "unsupported" | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const style = getComputedStyle(el);
    const scaleProp = style.scale.trim();
    const transform = style.transform.trim();
    if (!scaleProp || !transform) return "unsupported";
    if (scaleProp === "none" && transform === "none") return "none";

    // The individual scale property and transform compose. A single number
    // cannot describe a non-uniform, skewed or three-dimensional transform.
    const axes = scaleProp === "none" ? [1] : scaleProp.split(/\s+/).map(Number);
    if (!axes.every(Number.isFinite) || axes.length > 2 || (axes.length === 2 && axes[0] !== axes[1])) {
      return "unsupported";
    }
    if (transform === "none") return axes[0]!;
    const matrix = new DOMMatrixReadOnly(transform);
    if (!matrix.is2D || Math.abs(matrix.a - matrix.d) > 1e-6 || Math.abs(matrix.b + matrix.c) > 1e-6) {
      return "unsupported";
    }
    const scale = axes[0]! * Math.hypot(matrix.a, matrix.b);
    if (scaleProp === "none" && Math.abs(scale - 1) < 1e-6) return "none";
    return scale;
  }, selector);
}

async function sampleComputedTranslateY(page: Page, selector: string): Promise<number | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const style = getComputedStyle(el);
    let total = 0;
    const translateProp = style.translate?.trim();
    if (translateProp && translateProp !== "none") {
      const parts = translateProp.split(/\s+/);
      if (parts.length >= 2) {
        const py = Number.parseFloat(parts[1]!);
        if (Number.isFinite(py)) total += py;
      }
    }
    const transform = style.transform?.trim();
    if (transform && transform !== "none") {
      const m = /^matrix\(([^)]+)\)$/.exec(transform);
      if (m) {
        const nums = m[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
        if (nums.length === 6 && Number.isFinite(nums[5])) {
          total += nums[5]!;
        }
      }
    }
    return Number(total.toFixed(3));
  }, selector);
}

async function sampleCssProperty(page: Page, selector: string, property: string): Promise<string | null> {
  return page.evaluate(
    ({ sel, prop }) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return getComputedStyle(el).getPropertyValue(prop).trim();
    },
    { sel: selector, prop: property },
  );
}

async function sampleAttribute(page: Page, selector: string, name: string): Promise<string | null | undefined> {
  return page.evaluate(
    ({ sel, attr }) => {
      const el = document.querySelector(sel);
      if (!el) return undefined;
      return el.getAttribute(attr);
    },
    { sel: selector, attr: name },
  );
}

async function readActivationCount(page: Page, control: FixtureControl): Promise<number | null> {
  return page.evaluate(
    ({ selector, counterSelector }) => {
      if (counterSelector) {
        const counter = document.querySelector(counterSelector);
        if (!counter) return null;
        const parsed = Number.parseInt((counter.textContent ?? "").trim(), 10);
        return Number.isFinite(parsed) ? parsed : null;
      }
      const el = document.querySelector(selector);
      if (!el) return null;
      const attr = el.getAttribute("data-activation-count");
      if (attr === null) return null;
      const parsed = Number.parseInt(attr, 10);
      return Number.isFinite(parsed) ? parsed : null;
    },
    { selector: control.selector, counterSelector: control.activationCounterSelector },
  );
}

async function checkFocusable(page: Page, selector: string): Promise<boolean | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el || !(el instanceof HTMLElement)) return null;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    el.focus();
    const active = document.activeElement;
    return active === el || (active !== null && el.contains(active));
  }, selector);
}

async function evaluateMeasurement(
  page: Page,
  control: FixtureControl | undefined,
  measurement: AssertionMeasurement,
  runtimeErrors: RuntimeErrors,
  activationBefore: number | null,
): Promise<{ status: DimensionStatus; expected: string; observed: string; reason: string }> {
  if (measurement.kind === "no-runtime-errors") {
    const total =
      runtimeErrors.pageErrors.length +
      runtimeErrors.consoleErrors.length +
      runtimeErrors.failedRequests.length;
    if (total === 0) {
      return {
        status: "passed",
        expected: "0 runtime/console/network errors",
        observed: "0 errors",
        reason: "No page errors, console errors, or failed local requests occurred.",
      };
    }
    const samples = [
      ...runtimeErrors.pageErrors.map((e) => `pageerror: ${e}`),
      ...runtimeErrors.consoleErrors.map((e) => `console.error: ${e}`),
      ...runtimeErrors.failedRequests.map((e) => `request: ${e}`),
    ];
    return {
      status: "failed",
      expected: "0 runtime/console/network errors",
      observed: `${total} error(s): ${samples.slice(0, 3).join(" | ")}`,
      reason: `Detected ${total} unexpected browser runtime error(s).`,
    };
  }

  if (!control) {
    return {
      status: "unverified",
      expected: JSON.stringify(measurement),
      observed: "missing-control",
      reason: "Assertion references a controlId that does not exist in the repository fixture.",
    };
  }

  const styleSel = control.styleTargetSelector ?? control.selector;

  switch (measurement.kind) {
    case "css-scale": {
      const sample = await sampleComputedScale(page, styleSel);
      if (sample === null || sample === "unsupported") {
        return {
          status: "unverified",
          expected: String(measurement.expected),
          observed: sample ?? "element-not-found",
          reason: sample === null
            ? `Selector "${styleSel}" was not found in the rendered DOM.`
            : `Selector "${styleSel}" has no measurable uniform 2D scale.`,
        };
      }
      // When a transition completes, Chrome reports "none" for an unscaled
      // control. Its numeric scale is 1. Keep literal checks distinct.
      const observed = sample === "none" && measurement.expected !== "none" ? 1 : sample;
      if (measurement.expected === "none") {
        const ok = observed === "none";
        return {
          status: ok ? "passed" : "failed",
          expected: "none",
          observed: String(observed),
          reason: ok
            ? "No CSS scale transform applied."
            : `Expected no scale ("none"), observed "${observed}".`,
        };
      }
      const tol = measurement.tolerance ?? 0.005;
      const numericOk = typeof observed === "number" && Math.abs(observed - measurement.expected) <= tol;
      return {
        status: numericOk ? "passed" : "failed",
        expected: String(measurement.expected),
        observed: String(observed),
        reason: numericOk
          ? `Observed scale ${observed} matches expected ${measurement.expected} (±${tol}).`
          : `Expected scale ${measurement.expected} (±${tol}), observed ${observed}.`,
      };
    }

    case "css-translate-y": {
      const observed = await sampleComputedTranslateY(page, styleSel);
      if (observed === null) {
        return {
          status: "unverified",
          expected: `${measurement.expectedPx}px`,
          observed: "element-not-found",
          reason: `Selector "${styleSel}" was not found in the rendered DOM.`,
        };
      }
      const tol = measurement.tolerancePx ?? 0.5;
      const ok = Math.abs(observed - measurement.expectedPx) <= tol;
      return {
        status: ok ? "passed" : "failed",
        expected: `${measurement.expectedPx}px`,
        observed: `${observed}px`,
        reason: ok
          ? `Observed translateY ${observed}px matches ${measurement.expectedPx}px (±${tol}px).`
          : `Expected translateY ${measurement.expectedPx}px (±${tol}px), observed ${observed}px.`,
      };
    }

    case "css-property": {
      const observed = await sampleCssProperty(page, styleSel, measurement.property);
      if (observed === null) {
        return {
          status: "unverified",
          expected: measurement.expected,
          observed: "element-not-found",
          reason: `Selector "${styleSel}" was not found in the rendered DOM.`,
        };
      }
      const ok = observed === measurement.expected;
      return {
        status: ok ? "passed" : "failed",
        expected: measurement.expected,
        observed,
        reason: ok
          ? `Computed ${measurement.property} matches "${measurement.expected}".`
          : `Expected ${measurement.property}="${measurement.expected}", observed "${observed}".`,
      };
    }

    case "activation-count-delta": {
      const after = await readActivationCount(page, control);
      if (activationBefore === null || after === null) {
        return {
          status: "unverified",
          expected: `+${measurement.expected}`,
          observed: "counter-unavailable",
          reason: `Could not read activation counter for control "${control.id}".`,
        };
      }
      const delta = after - activationBefore;
      const ok = delta === measurement.expected;
      return {
        status: ok ? "passed" : "failed",
        expected: `+${measurement.expected}`,
        observed: `+${delta}`,
        reason: ok
          ? `Activation count changed by +${delta} as expected.`
          : `Expected activation count delta +${measurement.expected}, observed +${delta}.`,
      };
    }

    case "attribute": {
      const observed = await sampleAttribute(page, control.selector, measurement.name);
      if (observed === undefined) {
        return {
          status: "unverified",
          expected: measurement.expected === null ? "(absent)" : measurement.expected,
          observed: "element-not-found",
          reason: `Selector "${control.selector}" was not found in the rendered DOM.`,
        };
      }
      const ok = observed === measurement.expected;
      return {
        status: ok ? "passed" : "failed",
        expected: measurement.expected === null ? "(absent)" : measurement.expected,
        observed: observed === null ? "(absent)" : observed,
        reason: ok
          ? `Attribute "${measurement.name}" matched expected value.`
          : `Expected attribute "${measurement.name}"=${String(measurement.expected)}, observed ${String(observed)}.`,
      };
    }

    case "focusable": {
      const focused = await checkFocusable(page, control.selector);
      if (focused === null) {
        return {
          status: "unverified",
          expected: String(measurement.expected),
          observed: "element-not-found",
          reason: `Selector "${control.selector}" was not found in the rendered DOM.`,
        };
      }
      const ok = focused === measurement.expected;
      return {
        status: ok ? "passed" : "failed",
        expected: String(measurement.expected),
        observed: String(focused),
        reason: ok
          ? `Keyboard focusability matched (${focused}).`
          : `Expected focusable=${measurement.expected}, observed ${focused}.`,
      };
    }
  }
}

async function runBehaviorAssertion(
  page: Page,
  baseUrl: string,
  decision: LiveComponentDecision,
  fixture: RepositoryFixture,
  assertion: BehaviorAssertion,
  runtimeErrors: RuntimeErrors,
): Promise<BehaviorCheckResult> {
  const control = assertion.controlId ? fixture.controls[assertion.controlId] : undefined;
  const holdMs = assertion.holdMs ?? 275;

  if (assertion.controlId && !control) {
    return {
      id: assertion.id,
      label: assertion.label,
      category: assertion.category,
      controlId: assertion.controlId,
      trigger: assertion.trigger,
      status: "unverified",
      expected: JSON.stringify(assertion.measurement),
      observed: "missing-fixture-control",
      reason: `Control "${assertion.controlId}" is not mapped in fixture "${fixture.fixtureId}".`,
    };
  }

  let resolvedRoute = decision.exampleState.route;
  if (control) {
    const nav = await ensureRoute(
      page,
      baseUrl,
      decision.exampleState.route,
      control.route,
      control.selector,
      decision.exampleState.pauseUnrelatedAnimations,
    );
    resolvedRoute = nav.route;
    if (!nav.ok) {
      return {
        id: assertion.id,
        label: assertion.label,
        category: assertion.category,
        controlId: assertion.controlId,
        route: resolvedRoute,
        trigger: assertion.trigger,
        status: "unverified",
        expected: JSON.stringify(assertion.measurement),
        observed: "route-or-control-unavailable",
        reason: nav.reason ?? `Protected example for "${control.id}" could not be mounted.`,
      };
    }
  }

  const resetPointerAndFocus = async () => {
    await page.mouse.move(1, 1);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await sleep(40);
  };

  if (assertion.trigger === "idle") {
    await resetPointerAndFocus();
    const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, null);
    return {
      id: assertion.id,
      label: assertion.label,
      category: assertion.category,
      controlId: assertion.controlId,
      route: resolvedRoute,
      trigger: assertion.trigger,
      ...res,
    };
  }

  if (!control) {
    return {
      id: assertion.id,
      label: assertion.label,
      category: assertion.category,
      controlId: assertion.controlId,
      route: resolvedRoute,
      trigger: assertion.trigger,
      status: "unverified",
      expected: JSON.stringify(assertion.measurement),
      observed: "no-control-target",
      reason: `Trigger "${assertion.trigger}" requires a controlId.`,
    };
  }

  const reducedMotion =
    assertion.trigger === "reduced-motion-pointer-hold" ||
    assertion.trigger === "reduced-motion-keyboard-space";

  if (reducedMotion) {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await sleep(40);
  }

  try {
    await resetPointerAndFocus();
    const activationBefore =
      assertion.measurement.kind === "activation-count-delta"
        ? await readActivationCount(page, control)
        : null;

    if (
      assertion.trigger === "pointer-hold" ||
      assertion.trigger === "reduced-motion-pointer-hold"
    ) {
      const hit = await getControlHitPoint(page, control);
      if (!hit) {
        return {
          id: assertion.id,
          label: assertion.label,
          category: assertion.category,
          controlId: assertion.controlId,
          route: resolvedRoute,
          trigger: assertion.trigger,
          status: "unverified",
          expected: JSON.stringify(assertion.measurement),
          observed: "not-visible",
          reason: `Control "${control.id}" (${control.selector}) had no visible bounding box.`,
        };
      }
      await page.mouse.move(hit.x, hit.y);
      await page.mouse.down();
      await sleep(holdMs);
      const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, activationBefore);
      await page.mouse.up();
      await page.mouse.move(1, 1);
      await sleep(Math.min(220, holdMs));
      return {
        id: assertion.id,
        label: assertion.label,
        category: assertion.category,
        controlId: assertion.controlId,
        route: resolvedRoute,
        trigger: assertion.trigger,
        ...res,
      };
    }

    if (assertion.trigger === "pointer-press-release") {
      const hit = await getControlHitPoint(page, control);
      if (!hit) {
        return {
          id: assertion.id,
          label: assertion.label,
          category: assertion.category,
          controlId: assertion.controlId,
          route: resolvedRoute,
          trigger: assertion.trigger,
          status: "unverified",
          expected: JSON.stringify(assertion.measurement),
          observed: "not-visible",
          reason: `Control "${control.id}" (${control.selector}) had no visible bounding box.`,
        };
      }
      await page.mouse.move(hit.x, hit.y);
      await page.mouse.down();
      await sleep(holdMs);
      await page.mouse.up();
      await page.mouse.move(1, 1);
      await sleep(holdMs);
      const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, activationBefore);
      return {
        id: assertion.id,
        label: assertion.label,
        category: assertion.category,
        controlId: assertion.controlId,
        route: resolvedRoute,
        trigger: assertion.trigger,
        ...res,
      };
    }

    if (assertion.trigger === "pointer-click") {
      const hit = await getControlHitPoint(page, control);
      if (!hit) {
        return {
          id: assertion.id,
          label: assertion.label,
          category: assertion.category,
          controlId: assertion.controlId,
          route: resolvedRoute,
          trigger: assertion.trigger,
          status: "unverified",
          expected: JSON.stringify(assertion.measurement),
          observed: "not-visible",
          reason: `Control "${control.id}" (${control.selector}) had no visible bounding box.`,
        };
      }
      await page.mouse.move(hit.x, hit.y);
      await page.mouse.down();
      await sleep(40);
      await page.mouse.up();
      await sleep(80);
      const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, activationBefore);
      return {
        id: assertion.id,
        label: assertion.label,
        category: assertion.category,
        controlId: assertion.controlId,
        route: resolvedRoute,
        trigger: assertion.trigger,
        ...res,
      };
    }

    if (
      assertion.trigger === "keyboard-enter" ||
      assertion.trigger === "keyboard-space" ||
      assertion.trigger === "reduced-motion-keyboard-space"
    ) {
      const focused = await checkFocusable(page, control.selector);
      if (focused === null) {
        return {
          id: assertion.id,
          label: assertion.label,
          category: assertion.category,
          controlId: assertion.controlId,
          route: resolvedRoute,
          trigger: assertion.trigger,
          status: "unverified",
          expected: JSON.stringify(assertion.measurement),
          observed: "element-not-found",
          reason: `Control "${control.id}" (${control.selector}) was not found.`,
        };
      }
      const key = assertion.trigger === "keyboard-enter" ? "Enter" : "Space";
      if (focused) {
        await page.keyboard.down(key);
        await sleep(assertion.holdMs ?? 60);
        if (
          assertion.measurement.kind === "css-scale" ||
          assertion.measurement.kind === "css-translate-y" ||
          assertion.measurement.kind === "css-property"
        ) {
          const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, activationBefore);
          await page.keyboard.up(key);
          await sleep(60);
          return {
            id: assertion.id,
            label: assertion.label,
            category: assertion.category,
            controlId: assertion.controlId,
            route: resolvedRoute,
            trigger: assertion.trigger,
            ...res,
          };
        }
        await page.keyboard.up(key);
        await sleep(80);
      }
      const res = await evaluateMeasurement(page, control, assertion.measurement, runtimeErrors, activationBefore);
      return {
        id: assertion.id,
        label: assertion.label,
        category: assertion.category,
        controlId: assertion.controlId,
        route: resolvedRoute,
        trigger: assertion.trigger,
        ...res,
      };
    }

    return {
      id: assertion.id,
      label: assertion.label,
      category: assertion.category,
      controlId: assertion.controlId,
      route: resolvedRoute,
      trigger: assertion.trigger,
      status: "unverified",
      expected: JSON.stringify(assertion.measurement),
      observed: "unsupported-trigger",
      reason: `Unsupported trigger "${assertion.trigger}".`,
    };
  } finally {
    if (reducedMotion) {
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      await sleep(40);
    }
  }
}

export type BrowserRunOptions = {
  distDir: string;
  entryFile: string;
  fixture: RepositoryFixture;
  decision: LiveComponentDecision;
  /** Optional directory where captured PNG screenshots should be saved. */
  screenshotOutDir?: string;
  /** Optional externally provided visual baseline RGB SHA-256 map keyed by visual expectation id. */
  runtimeVisualBaselines?: Record<string, { rgbSha256?: string; pngBuffer?: Buffer }>;
  /** Resolve literal JSX children against the unique controls on the initial route. */
  collectControlText?: boolean;
};

export type BrowserRunOutput = {
  controlText?: Record<string, string>;
  browserVersion: string;
  previewOverridesDetectedAtRuntime: boolean;
  visualChecks: VisualCheckResult[];
  behaviorChecks: BehaviorCheckResult[];
  runtimeErrors: RuntimeErrors;
  capturedVisuals: Record<string, { rgbSha256: string; pngBuffer: Buffer }>;
};

/**
 * Serves the clean candidate build over loopback HTTP (blocking external network requests),
 * runs headless Chromium at the decision's viewport, captures selective-pause visual digests,
 * replays every single- or multi-route interaction assertion, and records all runtime errors.
 */
export async function runHeadlessBrowserVerification(
  options: BrowserRunOptions,
): Promise<BrowserRunOutput> {
  const { distDir, entryFile, fixture, decision, screenshotOutDir, runtimeVisualBaselines } = options;
  const server = await startStaticServer(distDir, entryFile);
  const browserSandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-live-browser-"));
  let browser: Browser | null = null;

  try {
    const executablePath = resolveChromeExecutable();
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      env: buildMinimalSubprocessEnv(browserSandboxDir),
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--font-render-hinting=none",
        "--lang=en-US",
      ],
    });
    const browserVersion = await browser.version();
    const page = await browser.newPage();
    await page.setViewport({
      width: decision.exampleState.viewport.width,
      height: decision.exampleState.viewport.height,
      deviceScaleFactor: decision.exampleState.viewport.dpr,
    });

    // Block all external network traffic: only local loopback requests and data: URLs are permitted.
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith(server.baseUrl) || url.startsWith("data:") || url.startsWith("about:")) {
        req.continue().catch(() => undefined);
      } else {
        req.abort("blockedbyclient").catch(() => undefined);
      }
    });

    const runtimeErrors: RuntimeErrors = {
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
    };
    page.on("pageerror", (error: unknown) => {
      runtimeErrors.pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        runtimeErrors.consoleErrors.push(msg.text());
      }
    });
    page.on("requestfailed", (req) => {
      const url = req.url();
      if (url.startsWith(server.baseUrl)) {
        runtimeErrors.failedRequests.push(`${req.method()} ${url} (${req.failure()?.errorText ?? "failed"})`);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) {
        runtimeErrors.failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    const initial = await ensureRoute(
      page,
      server.baseUrl,
      decision.exampleState.route,
      decision.exampleState.route,
      fixture.readySelector,
      decision.exampleState.pauseUnrelatedAnimations,
    );
    if (!initial.ok) {
      throw new Error(initial.reason ?? `Ready selector "${fixture.readySelector}" did not appear.`);
    }

    const controlText = options.collectControlText
      ? await page.evaluate((controls) => {
          const entries: [string, string][] = [];
          for (const [id, control] of Object.entries(controls)) {
            const nodes = document.querySelectorAll(control.selector);
            if (nodes.length === 1) {
              entries.push([id, (nodes[0]!.textContent ?? "").trim().replace(/\s+/g, " ")]);
            }
          }
          return Object.fromEntries(entries);
        }, fixture.controls)
      : undefined;

    const previewOverridesDetectedAtRuntime = await page.evaluate((globalName) => {
      const value = (window as unknown as Record<string, unknown>)[globalName];
      return value !== undefined && value !== null;
    }, fixture.previewOverrideGlobal);

    if (screenshotOutDir) {
      fs.mkdirSync(screenshotOutDir, { recursive: true });
    }

    const visualChecks: VisualCheckResult[] = [];
    const capturedVisuals: Record<string, { rgbSha256: string; pngBuffer: Buffer }> = {};

    for (const expectation of decision.visualExpectations) {
      const control = expectation.controlId ? fixture.controls[expectation.controlId] : undefined;
      const nav = await ensureRoute(
        page,
        server.baseUrl,
        decision.exampleState.route,
        expectation.route ?? control?.route,
        control?.selector ?? fixture.readySelector,
        decision.exampleState.pauseUnrelatedAnimations,
      );
      if (!nav.ok) {
        visualChecks.push({
          id: expectation.id,
          label: expectation.label,
          mode: expectation.mode,
          controlId: expectation.controlId,
          route: nav.route,
          status: "unverified",
          observedRgbSha256: null,
          expectedRgbSha256: expectation.expectedRgbSha256 ?? null,
          diffShare: null,
          pausedAnimations: [],
          reason: nav.reason ?? "Route or control unavailable for visual capture.",
        });
        continue;
      }

      let pngBuffer: Buffer;
      if (expectation.mode === "idle") {
        await page.mouse.move(1, 1);
        pngBuffer = await captureFrame(page);
      } else {
        const hit = control ? await getControlHitPoint(page, control) : null;
        if (!control || !hit) {
          visualChecks.push({
            id: expectation.id,
            label: expectation.label,
            mode: expectation.mode,
            controlId: expectation.controlId,
            route: nav.route,
            status: "unverified",
            observedRgbSha256: null,
            expectedRgbSha256: expectation.expectedRgbSha256 ?? null,
            diffShare: null,
            pausedAnimations: nav.pausedAnimations,
            reason: `Control "${expectation.controlId ?? ""}" was unavailable for held screenshot.`,
          });
          continue;
        }
        await page.mouse.move(hit.x, hit.y);
        pngBuffer = await captureFrame(page, expectation.holdMs ?? 275);
        await page.mouse.move(1, 1);
        await sleep(Math.min(220, expectation.holdMs ?? 275));
      }

      const observed = await captureRgbDigest(pngBuffer);
      capturedVisuals[expectation.id] = { rgbSha256: observed.rgbSha256, pngBuffer };

      let screenshotPath: string | undefined;
      if (screenshotOutDir) {
        screenshotPath = path.join(screenshotOutDir, `${expectation.id}.png`);
        fs.writeFileSync(screenshotPath, pngBuffer);
      }

      const runtimeBaseline = runtimeVisualBaselines?.[expectation.id];
      const expectedSha = expectation.expectedRgbSha256 ?? runtimeBaseline?.rgbSha256 ?? null;
      const baselinePngBuf =
        runtimeBaseline?.pngBuffer ??
        (expectation.baselinePngPath && fs.existsSync(expectation.baselinePngPath)
          ? fs.readFileSync(expectation.baselinePngPath)
          : null);

      if (expectedSha) {
        const exactMatch = observed.rgbSha256 === expectedSha;
        let diffShare: number | null = exactMatch ? 0 : null;
        if (baselinePngBuf) {
          const baseRgb = await captureRgbDigest(baselinePngBuf);
          if (baseRgb.rgbSha256 !== expectedSha) {
            throw new Error(`Baseline PNG for ${expectation.id} differs from its approved RGB digest.`);
          }
          diffShare = computeRgbDiffShare(observed, baseRgb);
        }
        const maxDiff = expectation.maxDiffShare ?? 0;
        const passed = exactMatch || (diffShare !== null && diffShare <= maxDiff);
        visualChecks.push({
          id: expectation.id,
          label: expectation.label,
          mode: expectation.mode,
          controlId: expectation.controlId,
          route: nav.route,
          status: passed ? "passed" : "failed",
          observedRgbSha256: observed.rgbSha256,
          expectedRgbSha256: expectedSha,
          diffShare,
          pausedAnimations: nav.pausedAnimations,
          screenshotPath,
          reason: exactMatch
            ? "Exact RGB viewport digest match."
            : passed
              ? `RGB pixel diff share ${diffShare} within maxDiffShare ${maxDiff}.`
              : `RGB viewport digest differed (observed ${observed.rgbSha256.slice(0, 12)}, expected ${expectedSha.slice(0, 12)}).`,
        });
      } else if (baselinePngBuf) {
        const baseRgb = await captureRgbDigest(baselinePngBuf);
        const diffShare = computeRgbDiffShare(observed, baseRgb);
        const maxDiff = expectation.maxDiffShare ?? 0;
        if (diffShare === null) {
          visualChecks.push({
            id: expectation.id,
            label: expectation.label,
            mode: expectation.mode,
            controlId: expectation.controlId,
            route: nav.route,
            status: "unverified",
            observedRgbSha256: observed.rgbSha256,
            expectedRgbSha256: baseRgb.rgbSha256,
            diffShare: null,
            pausedAnimations: nav.pausedAnimations,
            screenshotPath,
            reason: "Viewport dimensions did not match baseline PNG.",
          });
        } else {
          const passed = diffShare <= maxDiff;
          visualChecks.push({
            id: expectation.id,
            label: expectation.label,
            mode: expectation.mode,
            controlId: expectation.controlId,
            route: nav.route,
            status: passed ? "passed" : "failed",
            observedRgbSha256: observed.rgbSha256,
            expectedRgbSha256: baseRgb.rgbSha256,
            diffShare,
            pausedAnimations: nav.pausedAnimations,
            screenshotPath,
            reason: passed
              ? `Baseline PNG diff share ${diffShare} within tolerance ${maxDiff}.`
              : `Baseline PNG diff share ${diffShare} exceeded tolerance ${maxDiff}.`,
          });
        }
      } else {
        visualChecks.push({
          id: expectation.id,
          label: expectation.label,
          mode: expectation.mode,
          controlId: expectation.controlId,
          route: nav.route,
          status: "unverified",
          observedRgbSha256: observed.rgbSha256,
          expectedRgbSha256: null,
          diffShare: null,
          pausedAnimations: nav.pausedAnimations,
          screenshotPath,
          reason: "No approved visual baseline digest or PNG was provided; cannot verify visual fidelity.",
        });
      }
    }

    // Run non-runtime assertions first, then evaluate runtime assertions last so all errors are captured.
    const orderedAssertions = [
      ...decision.behaviorAssertions.filter((a) => a.measurement.kind !== "no-runtime-errors"),
      ...decision.behaviorAssertions.filter((a) => a.measurement.kind === "no-runtime-errors"),
    ];
    const behaviorChecks: BehaviorCheckResult[] = [];
    for (const assertion of orderedAssertions) {
      behaviorChecks.push(
        await runBehaviorAssertion(page, server.baseUrl, decision, fixture, assertion, runtimeErrors),
      );
    }

    return {
      browserVersion,
      ...(controlText ? { controlText } : {}),
      previewOverridesDetectedAtRuntime,
      visualChecks,
      behaviorChecks,
      runtimeErrors,
      capturedVisuals,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    await server.close();
    fs.rmSync(browserSandboxDir, { recursive: true, force: true });
  }
}
