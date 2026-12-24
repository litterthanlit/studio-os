import assert from "node:assert/strict";
import { build } from "esbuild";
import { launchBrowser } from "./runner/browser";

async function proof() {
  const script = await build({
    entryPoints: ["app/cloud/instrument-host.ts"], format: "iife", globalName: "StudioTest",
    bundle: true, minify: true, write: false,
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
    const extra: string[] = [];
    await page.route("**/*", route => {
      if (route.request().url() === "https://studio.test/player") {
        return route.fulfill({ contentType: "text/html", body:
          '<!doctype html><style>body{margin:0}iframe{border:none}</style><iframe sandbox="allow-scripts" width="320" height="240"></iframe>' });
      }
      extra.push(route.request().url());
      return route.abort();
    });
    await page.goto("https://studio.test/player");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    const code = `(canvas, params) => {
      const ctx = canvas.getContext("2d");
      const sentinel = "</script><p>A file is not HTML here</p>";
      if (typeof document !== "undefined" || typeof window !== "undefined" ||
        typeof fetch !== "undefined" || typeof Worker !== "undefined" || typeof WebSocket !== "undefined") throw Error();
      return ms => {
        ctx.fillStyle = "rgb(" + params.tint + "," + ms + ",37)";
        ctx.fillRect(0,0,320,240);
        return true;
      };
    }`;
    await page.evaluate(source => {
      const win = window as typeof window & {
        StudioTest: typeof import("../../app/cloud/instrument-host");
        ticks: number[];
        machine: ReturnType<typeof import("../../app/cloud/instrument-host").startInstrument>;
      };
      win.ticks = [];
      win.machine = win.StudioTest.startInstrument(document.querySelector("iframe")!, {
        source, kind: "canvas", controls: ["tint"], timeMs: 120, width: 320, height: 240, isSeekable: false,
      }, { values: [{ id: "tint", value: 30 }], timeMs: 120 }, false, {
        onFrame(frame) { win.ticks.push(frame.timeMs); },
        onFailure() { win.ticks.push(-1); },
      });
    }, code);
    const tick = (count: number) => page.waitForFunction(
      n => (window as unknown as {ticks:number[]}).ticks.length >= n, count, { timeout: 14_000 },
    );
    await tick(1);
    const probe = async () => {
      const sharp = (await import("sharp")).default;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const rgb = await sharp(await page.screenshot()).extract({ left: 100, top: 100, width: 1, height: 1 })
        .removeAlpha().raw().toBuffer();
      return [...rgb];
    };
    assert.deepEqual(await probe(), [30, 120, 37]);
    await page.evaluate("machine.update([{id:'tint',value:206}]); machine.seek(17)");
    await tick(2);
    assert.deepEqual(await probe(), [206, 17, 37]);
    assert.deepEqual(await page.evaluate("ticks"), [120,17]);
    await page.evaluate("machine.playback(true)");
    await tick(10);
    await page.evaluate("machine.playback(false)");
    assert.equal(await page.evaluate("document.querySelector('iframe').contentDocument === null"), true);
    assert.equal(await page.locator("p").count(), 0);
    assert.equal(await page.frames()[1].locator("p").count(), 0);
    assert.deepEqual(extra, []);
    await page.evaluate("machine.stop()");
    console.log("Opaque worker isolation, exact RGB, live update, single draw per pause, play, seek, no outbound requests and cleanup passed.");
  } finally { await browser.close(); }
}
void proof().catch(error => { console.error(error); process.exitCode = 1; });
