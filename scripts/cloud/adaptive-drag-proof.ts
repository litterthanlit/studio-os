import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import sharp from "sharp";
import type { Adaptive, startAdaptive } from "../../app/cloud/adaptive-host";

// Exercise the shipped host and page runtime through both opaque frames. Read
// only the compositor output. Red encodes the exact control value, green
// indicates a smaller backing buffer and blue catches a changed aspect ratio.
async function bundle(contents: string) {
  const built = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false });
  return built.outputFiles[0].text;
}

type Scene = "style" | "adaptive" | "pixel-space";

async function fixture(scene: Scene): Promise<Adaptive> {
  const key = "test-drag";
  const styles = scene === "style" ? [[0, "", 128]] : [];
  const runtime = await bundle(`
    import { start } from "./packages/instrument/src/page/runtime";
    start({key:"${key}", room:1, styles:${JSON.stringify(styles)}, replays:[], clocks:[]});
  `);
  const html = scene === "style" ?
    `<style>body{margin:0;background:rgb(var(--s0,128) 0 255)}</style><script>${runtime}</script>` :
    `<style>body{margin:0}</style>
    <canvas width="800" height="512" style="width:800px;height:512px"></canvas>
    <script>
      // An intentionally late renderer. The host can keep receiving inputs
      // while this frame is busy, even on a fast GPU.
      const nativeFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = run => setTimeout(() => nativeFrame(run), 36);
      ${runtime}
      window.__studio.add([[0,128]]);
      const c = document.querySelector("canvas");
      const gl = c.getContext("webgl2", { alpha: false, antialias: false });
      const p = gl.createProgram();
      function attach(type, code) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, "#version 300 es\\n" + code);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        gl.attachShader(p, shader);
      }
      attach(gl.VERTEX_SHADER, "void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}");
      attach(gl.FRAGMENT_SHADER, "precision highp float; uniform vec2 gb; out vec4 rgb; void main(){rgb=vec4(studio_s0/255.,gb,1.);${scene === "pixel-space" ? "if(gl_FragCoord.x<1.)rgb.r=0.;" : ""}}");
      gl.linkProgram(p);
      const gb = gl.getUniformLocation(p,"gb");
      function draw() {
        gl.useProgram(p);
        gl.uniform2f(gb, gl.drawingBufferWidth === 400 ? 1 : 0,
          gl.drawingBufferWidth*512 === gl.drawingBufferHeight*800 && c.clientWidth===800 && c.clientHeight===512 ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES,0,3);
        requestAnimationFrame(draw);
      }
      requestAnimationFrame(draw);
    </script>`;
  return { kind: "adaptive", key, html,
    sheet: { title: "Test", version: 1, bindings: { shade: { how: "live" } }, limits: {},
      controls: [{ id: "red", label: "Red", parts: [{ cell: "shade", low: 0, high: 256 }] }] },
    cells: [{ id: "shade", slot: 0, text: "128", value: 128, lang: scene === "style" ? "css" : "glsl", kind: "number", file: "draw.js",
      name: "shade", start: 0, end: 3, line: 1, inside: "", code: "" }] };
}

async function color(bytes: Buffer) {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3;
  return Array.from(data.subarray(i, i + 3));
}
async function waitForColor(page: Page, red: number, green: number) {
  const end = Date.now() + 5000;
  let actual;
  do {
    actual = await color(await page.screenshot({ clip: { x: 200, y: 200, width: 8, height: 8 } }));
    if (actual[0] === red && actual[1] === green) break;
  } while (Date.now() < end);
  assert.deepEqual(actual, [red, green, 255]);
}

async function run(browser: Browser, scene: Scene) {
  const page = await browser.newPage({ viewport: { width: 800, height: 512 } });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    if (route.request().url() === "https://studio.test/") return route.fulfill({
      contentType: "text/html", body: "<style>body{margin:0}iframe{width:800px;height:512px;border:0}</style>",
    });
    errors.push("unexpected request");
    return route.abort();
  });
  await page.goto("https://studio.test/");
  await page.addScriptTag({ content: await bundle(`
    import { startAdaptive } from "./app/cloud/adaptive-host";
    window.startAdaptive = startAdaptive;
  `) });
  const player = await page.evaluateHandle(async live => {
    const frame = document.createElement("iframe");
    const start = (window as typeof window & { startAdaptive: typeof startAdaptive }).startAdaptive;
    const samples: [number, number][] = [];
    const timings: number[] = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntriesByName("studio:adaptive-drag-frame")) timings.push(entry.duration);
    });
    observer.observe({ entryTypes: ["measure"] });
    const api = await new Promise<ReturnType<typeof startAdaptive>>((resolve, reject) => {
      const host = start(frame, live, [{ id: "red", value: 0 }], () => resolve(host), () => reject(Error("Preview failed")));
      document.body.appendChild(frame);
    });
    const player = {
      set(red: number, at?: number) { api.update([{ id: "red", value: (red - 128) / 128 }], at); },
      report() { return { samples, timings }; },
      stop() { observer.disconnect(); window.onpointermove = null; api.stop(); },
    };
    window.onpointermove = e => {
      if (!e.buttons) return;
      const red = Math.round(e.clientX);
      samples.push([red, performance.timeOrigin + e.timeStamp]);
      player.set(red, e.timeStamp);
    };
    return player;
  }, await fixture(scene));
  const original = page.frames();
  page.on("request", () => errors.push("network during drag"));
  page.on("framenavigated", () => errors.push("reload during drag"));
  await waitForColor(page, 128, 0);
  const cdp = await page.context().newCDPSession(page);
  const frames: { at: number; bytes: Buffer }[] = [];
  cdp.on("Page.screencastFrame", ({ metadata, sessionId, data }) => {
    if (metadata.timestamp) frames.push({ at: metadata.timestamp * 1000, bytes: Buffer.from(data, "base64") });
    void cdp.send("Page.screencastFrameAck", { sessionId });
  });
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: 80, maxHeight: 52, everyNthFrame: 1 });
  await page.mouse.move(128, 150);
  await page.mouse.down();
  await page.mouse.move(224, 150, { steps: 48 });
  await page.mouse.up();
  await player.evaluate(host => host.set(224)); // same numbers, release must still restore resolution
  await waitForColor(page, 224, 0);
  await cdp.send("Page.stopScreencast");
  const { samples, timings } = await player.evaluate(host => host.report());
  const inputs = new Map(samples);
  const visible: number[] = [];
  let previous = 128, reduced = false, lastVisible = 0;
  for (const frame of frames) {
    const [red, green, blue] = await color(frame.bytes);
    const start = inputs.get(red);
    if (!start) continue;
    assert.equal(blue, 255, "keep canvas size and aspect");
    assert(red >= previous, "an older frame must never supersede a newer one");
    if (green === 255) reduced = true;
    if (red !== previous) {
      visible.push(frame.at - start);
      lastVisible = frame.at;
    }
    previous = red;
  }
  assert.equal(reduced, scene === "adaptive", "only supported shaders can reduce backing pixels");
  assert(timings.length && timings.length <= samples.length);
  assert(visible.length && visible.every(t => Number.isFinite(t) && t >= 0));
  visible.sort((a, b) => a - b);
  const p = (fraction: number) => visible[Math.ceil(visible.length * fraction) - 1].toFixed(1);
  const elapsed = Math.round(lastVisible - samples[0][1]);
  const name = scene === "style" ? "CSS" : scene + " shader under load";
  console.log(`Chromium ${name}, ${samples.length} events, ${timings.length} draw acks, ${visible.length} distinct screencast frames over ${elapsed} ms, input to compositor sample p50 ${p(.5)} ms p95 ${p(.95)} ms`);

  await player.evaluate(host => {
    for (let i = 0; i < 80; i++) host.set(40 + i, performance.now());
    host.set(48); // a fast release replaces all unrendered values
  });
  await waitForColor(page, 48, 0);
  await player.evaluate(host => host.set(200, performance.now()));
  await waitForColor(page, 200, 0); // idle restores the buffer even without a release
  await player.evaluate(host => { host.set(160, performance.now()); host.set(128); });
  await waitForColor(page, 128, 0);
  assert(original.every(frame => !frame.isDetached()));
  await player.evaluate(host => { host.set(192, performance.now()); host.stop(); host.set(32); });
  assert.equal(await page.locator("iframe").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    await run(browser, "style");
    await run(browser, "adaptive");
    await run(browser, "pixel-space");
    console.log("PASS isolated adaptive drags, latest release, reset, idle restoration and teardown");
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
