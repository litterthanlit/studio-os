import assert from "node:assert/strict";
import type { Page } from "playwright";
import { isPreviewView } from "../../lib/cloud/preview-view";

// Run on the opened fixture in adaptive-journey, before the first adjustment.
// Inspect the outer player and visible pixels only, never the isolated app.
export async function proveAdaptiveRuntime(page: Page) {
  const home = { x: 0, y: 0, scale: 1 };
  assert(isPreviewView(home));
  assert(isPreviewView({ x: -3, y: 3, scale: 6 }));
  for (const invalid of [null, [], {}, { ...home, x: NaN }, { ...home, y: Infinity }, { ...home, scale: .49 },
    { ...home, x: .501 }, { ...home, scale: 6.01 }, { ...home, camera: [] }]) assert(!isPreviewView(invalid));

  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const stage = page.getByTestId("live-screen");
  const controls = page.locator(".ce-knobs input[type=range]");
  const settings = () => controls.evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).valueAsNumber));
  const undo = button("Undo adjustment");
  const wander = page.getByTestId("live-wander");
  const frames = page.frames();
  const initial = await settings();
  const original = await stage.screenshot();
  const draw = () => page.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
  const timings = await page.evaluateHandle(() => {
    const readings: number[] = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntriesByName("studio:adaptive-drag-frame")) readings.push(entry.duration);
    });
    observer.observe({ entryTypes: ["measure"] });
    return () => { observer.disconnect(); return readings; };
  });
  const area = (await page.getByTestId("live-surface-drag").boundingBox())!;
  // The discs can move into the center, so it now selects Spread. Start
  // at the checked empty patch (640, 600) to exercise both default axes.
  const x = area.x + area.width / 2, y = area.y + area.height * .75;
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert(await wander.isDisabled());
  assert(await page.getByLabel("Horizontal drag control").isDisabled());
  await page.mouse.move(x + area.width * .25, y - area.height * .25, { steps: 30 });
  await draw();
  assert(!original.equals(await stage.screenshot()), "Tune must change visible pixels before release");
  assert(await undo.isDisabled());
  const samples = await timings.evaluate(stop => stop());
  await timings.dispose();
  assert(samples.length && samples.length <= 30 && samples.every(t => Number.isFinite(t) && t >= 0));
  samples.sort((a, b) => a - b);
  const percentile = (fraction: number) => samples[Math.ceil(samples.length * fraction) - 1].toFixed(1);
  console.log(`Adaptive drag to frame acknowledgement, ${samples.length} samples, p50 ${percentile(.5)} ms, p95 ${percentile(.95)} ms`);
  assert.equal(await page.evaluate(() => performance.getEntriesByName("studio:adaptive-drag-frame").length), 1);
  // A fast release must win over a pending preview and make just one undo step.
  await page.mouse.move(x + area.width, y + area.height);
  await page.mouse.up();
  await draw();
  const after = await settings();
  assert.equal(after[0], Number(await controls.nth(0).getAttribute("max")));
  assert.equal(after[1], Number(await controls.nth(1).getAttribute("min")));
  await undo.click();
  await draw();
  assert.deepEqual(await settings(), initial);
  assert(await undo.isDisabled());
  assert(original.equals(await stage.screenshot()));

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 75, y);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  await draw();
  assert.deepEqual(await settings(), initial, "a lost drag must leave no edit");
  assert(original.equals(await stage.screenshot()), "cancellation must restore the drawing too");

  await wander.focus();
  await page.keyboard.down("Space");
  await draw();
  assert.notDeepEqual(await settings(), initial);
  await page.keyboard.up("Space");
  await undo.click();
  assert.deepEqual(await settings(), initial);

  await button("Pan").click();
  const surface = page.getByTestId("live-navigation");
  const transform = () => stage.locator(".ce-instrument").evaluate(el => el.style.transform);
  const before = await transform();
  await surface.press("Shift+ArrowRight");
  await draw();
  assert.notEqual(await transform(), before);
  await surface.press("Home");
  await draw();
  assert.equal(await transform(), before);
  await surface.dispatchEvent("wheel", { deltaY: -5000, clientX: x, clientY: y });
  await draw();
  assert(await button("Zoom in").isDisabled());
  await surface.dispatchEvent("wheel", { deltaY: 5000, clientX: x, clientY: y });
  await draw();
  assert(await button("Zoom out").isDisabled());
  await button("Fit").click();

  // A two-finger pinch on a narrow phone must change only the local view.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = (await surface.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  const points = (distance: number) => [-1, 1].map((sign, id) => ({
    id, x: phone.x + phone.width / 2 + sign * distance, y: phone.y + phone.height / 2,
  }));
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(35) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(70) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await touch.detach();
  await draw();
  assert.equal(await page.getByLabel("Preview zoom").innerText(), "200%");
  await button("Fit").click();
  await page.setViewportSize(desktop);
  await button("Tune").click();
  assert.equal(await transform(), before);
  assert.deepEqual(await settings(), initial);
  assert(await undo.isDisabled());
  assert(frames.every(frame => !frame.isDetached()), "keep the preview mounted throughout play");
}
