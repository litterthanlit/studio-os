import assert from "node:assert/strict";
import { launchBrowser } from "./runner/browser";
import { fixtureRunner, loadFixture } from "./runner";
import { layoutOptionForSource, validateLayoutLive } from "../../lib/cloud/layout-live/validate";
import type { CloudOption } from "../../lib/cloud/types";
import { openMirror } from "./layout-live-proof";

// Unmodified checked-in examples. Only the current style literal is exposed
// as adjustable. The test never passes edited app code to a local process.
async function framework(name: "vite" | "next") {
  const app = await loadFixture(name);
  const width = name === "vite" ? 210 : 560;
  const target = name === "vite" ? ".tin" : "main";
  const dark = name === "vite" ? "rgb(22, 32, 25)" : "rgb(50, 40, 29)";
  const option: CloudOption = {
    id: name, title: "Checkout", summary: "Adjust width",
    controls: [{id: "width", label: "Width", unit: "px", min: 20, max: 800, step: 1, value: width}],
    edits: [{path: "src/Checkout.jsx", find: "width:" + width + "px;", replace: "width:{{width}}px;"}],
  };
  const live = layoutOptionForSource(app.files, option);
  const input = { ...app, theme: "dark" as const, reducedMotion: true, live };
  const shot = await fixtureRunner.render(input);
  assert("liveLayout" in shot && shot.liveLayout);
  const layout = validateLayoutLive(shot.liveLayout, live);
  assert(layout);
  const browser = await launchBrowser();
  try {
    const { frame, adjust, close } = await openMirror(browser, layout, [{ id: "width", value: width }]);
    const measured = (selector: string) => ({
      background: getComputedStyle(document.body).backgroundColor,
      width: getComputedStyle(document.querySelector(selector)!).width,
    });
    assert.deepEqual(await frame.evaluate(measured, target), { background: dark, width: width + "px" });
    await adjust([{ id: "width", value: width + 60 }]);
    await frame.waitForFunction(([selector, size]) =>
      getComputedStyle(document.querySelector(selector)!).width === size, [target, width + 60 + "px"]);
    assert.deepEqual(await frame.evaluate(measured, target), { background: dark, width: width + 60 + "px" });
    await close();
    console.log("PASS", name, "dark mode CSS and local width reflow");
  } finally { await browser.close(); }
}

framework("vite").then(() => framework("next")).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
