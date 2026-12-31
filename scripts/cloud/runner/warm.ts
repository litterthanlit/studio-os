/** Offline only. VM transport uses a recording SDK, browser runs the fixed
 * checked-in checkout fixture. No downloaded project or model input runs. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { mock } from "node:test";
import { promisify } from "node:util";
import type { Sandbox } from "@vercel/sandbox";
import sharp from "sharp";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { privatePool } from "../../../lib/cloud/runner/lease";
import { preparePlan } from "../../../lib/cloud/runner/preview";
import { runIsolated } from "../../../lib/cloud/runner/sandbox";
import type { CloudFrame, RenderInput } from "../../../lib/cloud/types";
import { launchBrowser } from "./browser";
import { loadFixture } from "./index";

const path = "src/Checkout.jsx";
const execute = promisify(execFile);

// Use one actual Vite process across edits, including restoration of prior bytes.
async function vite(input: RenderInput) {
  const { createServer } = await import("vite");
  const temp = await mkdtemp(join(tmpdir(), "studio-warm-"));
  const project = join(temp, "project");
  const incoming = join(temp, "incoming");
  const browser = await launchBrowser();
  try {
    await mkdir(join(project, "src"), { recursive: true });
    await mkdir(join(incoming, "src"), { recursive: true });
    await symlink(resolve("node_modules"), join(project, "node_modules"), "dir");
    for (const [name, bytes] of Object.entries(input.files)) await writeFile(join(project, name), bytes);
    // Both the animation frame and the layout must survive a cold rebuild.
    await writeFile(join(project, "art.html"), `<!doctype html>
      <canvas width="360" height="180"></canvas><script type="module">
        const ctx = document.querySelector("canvas").getContext("2d");
        const points = Array.from({length: 100}, () => [Math.random()*350, Math.random()*170]);
        const size = location.search === "?larger" ? 9 : 3;
        if (location.search === "?late") {
          document.body.setAttribute("aria-busy", "true");
          setTimeout(() => document.body.removeAttribute("aria-busy"), 320);
        }
        function paint(time) {
          ctx.clearRect(0,0,360,180);
          ctx.fillStyle = "hsl("+time/10+" 80% 50%)";
          for (const [x,y] of points) ctx.fillRect(x,y,size,size);
          // Both the exact clock phase and the frame count affect the PNG.
          ctx.fillRect(time % 300, 175, 1, 5);
          ctx.fillRect(Math.floor(Math.random()*300), 0, 1, 5);
          requestAnimationFrame(paint);
        }
        requestAnimationFrame(paint);
      </script>`);
    await writeFile(join(project, "loading.html"), `<!doctype html>
      <main style="min-height:1800px"></main><script>
        const main = document.querySelector("main");
        const mode = location.search.slice(1);
        function show() {
          main.innerHTML = '<h1>Loaded</h1>';
          const start = performance.now();
          requestAnimationFrame(function tick(t) {
            main.querySelector("h1").textContent = "Loaded " + (t - start);
            requestAnimationFrame(tick);
          });
        }
        if (mode === "ready") show();
        if (mode === "worker") {
          const worker = new Worker(URL.createObjectURL(new Blob(["postMessage('ready')"])));
          worker.onmessage = show;
        }
        if (mode === "empty") setTimeout(show, 2000);
        if (mode === "busy") fetch("/slow-data").then(r => r.text()).then(show);
        if (mode === "late") setTimeout(() => import("/slow-module.js").then(show), 1200);
        if (mode === "header" || mode === "boundary") {
          main.textContent = "Loading";
          setTimeout(() => fetch("/slow-data").then(r => r.text()).then(show), mode === "boundary" ? 330 : 300);
        }
        if (mode === "last") {
          main.textContent = "Loading";
          setTimeout(() => fetch("/slow-data").then(r => r.text()).then(show), 1515);
        }
        if (mode === "reveal") {
          main.innerHTML = '<h1 style="position:absolute;top:1250px;margin:0;opacity:0;border-left:20px solid black">Heading</h1>';
          const heading = main.firstChild;
          new IntersectionObserver(([entry], observer) => {
            if (!entry.isIntersecting) return;
            observer.disconnect();
            const start = performance.now();
            requestAnimationFrame(function fade(t) {
              heading.style.opacity = Math.min(1, (t - start) / 600);
              if (t - start < 600) requestAnimationFrame(fade);
            });
          }).observe(heading);
        }
      </script>`);
    await writeFile(join(project, "step.html"), `<!doctype html>
      <body style="margin:0"><canvas width="640" height="180"></canvas><script>
        const ctx = document.querySelector("canvas").getContext("2d");
        let x = 0;
        requestAnimationFrame(function draw() {
          ctx.clearRect(0,0,640,180);
          ctx.fillRect(x += 4,0,24,180);
          requestAnimationFrame(draw);
        });
      </script>`);
    // A single large clock jump skips chained timers and triggers GSAP's
    // lag smoothing. Compare all intros against their fully visible state.
    await copyFile(resolve("node_modules/gsap/dist/gsap.min.js"), join(project, "gsap.js"));
    // Put the reference and the fading text on the same kind of layer.
    // The solid edge also gives each row a font-independent opacity sample.
    await writeFile(join(project, "intro.html"), `<!doctype html>
      <style>h1,p { will-change: opacity; border-left: 8px solid black }</style>
      <main>
        <h1>Welcome</h1><p>Ready to explore</p>
        <p id="single">Tween</p><p id="sequence">Timeline</p>
        <p id="delayed">Delayed</p><p id="chain">Chained</p>
        <p id="eased">Eased</p><p id="capped">Capped step</p>
        <p id="interval">Interval</p><p id="clock">Clock</p>
        <p id="native">Native handoff</p>
      </main>
      <script src="/gsap.js"></script>
      <script>
        if (!location.search) {
          function fade(el, start, duration = 1200) {
            el.style.opacity = 0;
            requestAnimationFrame(function tick(t) {
              start ??= t;
              const opacity = Math.min(1, (t - start) / duration);
              el.style.opacity = opacity;
              if (opacity < 1) requestAnimationFrame(tick);
            });
          }
          fade(document.querySelector("h1"), performance.now());
          fade(document.querySelector("p"));
          const byId = id => document.getElementById(id);
          for (const el of document.querySelectorAll("p[id]")) el.style.opacity = 0;
          // Framer Motion releases the native effect, then writes the
          // final style on a script frame after the finish event.
          requestAnimationFrame(() => {
            const el = byId("native");
            const effect = el.animate({ opacity: [0, 1] }, { duration: 600, fill: "both" });
            // Keep slow test machines from finishing it before capture.
            effect.pause();
            effect.onfinish = () => {
              effect.cancel();
              requestAnimationFrame(() => el.style.opacity = 1);
            };
          });
          gsap.to("#single", { opacity: 1, duration: .6 });
          gsap.timeline().to("#sequence", { opacity: .5, duration: .4 })
            .to("#sequence", { opacity: 1, duration: .4 });
          setTimeout(() => fade(byId("delayed"), performance.now(), 600), 300);
          let count = 0;
          setTimeout(function next() {
            byId("chain").style.opacity = ++count / 5;
            if (count < 5) setTimeout(next, 100);
          }, 100);
          const start = performance.now();
          const frames = matchMedia("(prefers-reduced-motion: reduce)").matches ? 48 : 95;
          let draws = 0;
          requestAnimationFrame(function check(t) {
            draws++;
            if (t < 1520) requestAnimationFrame(check);
            else if (start === 0 && t === 1520 && draws === frames) byId("clock").style.opacity = 1;
          });
          const timer = setInterval(() => {
            clearInterval(timer);
            if (performance.now() > start) byId("interval").style.opacity = 1;
          }, 0);
          let eased = 0, capped = 0, last = start;
          requestAnimationFrame(function tick(t) {
            eased += (1 - eased) * .1;
            capped = Math.min(1, capped + Math.min(50, t - last) / 600);
            last = t;
            byId("eased").style.opacity = eased > .99 ? 1 : eased;
            byId("capped").style.opacity = capped;
            if (eased <= .99 || capped < 1) requestAnimationFrame(tick);
          });
        }
      </script>`);
    const server = await createServer({
      root: project, configFile: false, logLevel: "silent", cacheDir: join(temp, "deps"),
      server: { host: "127.0.0.1", port: 0 },
      plugins: [{
        name: "delayed-resources",
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            if (req.url !== "/slow-data" && req.url !== "/slow-module.js") return next();
            res.setHeader("Content-Type", "text/javascript");
            setTimeout(() => res.end("export default 1"), 260);
          });
        },
      }],
    });
    try {
      await server.listen();
      const addr = server.httpServer!.address();
      assert(addr && typeof addr !== "string");
      const origin = "http://127.0.0.1:" + addr.port;
      const view = (warm: boolean) => capture(browser, origin, {
        route: "/", reducedMotion: true, theme: "light", pressSelector: "#place-order", warm,
      });
      const base = Buffer.from(input.files[path]).toString();
      const before = await view(false);
      assert.equal(before.pressedScale, 0.99);
      const replace = async (target: string) => {
        await execute(process.execPath, [resolve("lib/cloud/runner/tools/refresh.mjs"), target], {
          cwd: project, env: { NODE_ENV: "test" },
        });
      };
      const times: number[] = [];
      for (const scale of [0.97, 0.94, 0.99]) {
        const start = Date.now();
        await writeFile(join(incoming, path), base.replace("scale(0.99)", "scale(" + scale + ")"));
        await replace(path);
        await new Promise(resolve => setTimeout(resolve, 125));
        const latest = await view(true);
        assert.equal(latest.pressedScale, scale);
        assert.equal(latest.image === before.image, true);
        assert.equal(latest.pressImage === before.pressImage, scale === 0.99);
        times.push(Date.now() - start);
      }
      await writeFile(join(incoming, "escape.jsx"), "never copied");
      await symlink(join(project, path), join(project, "escape.jsx"));
      await assert.rejects(replace("escape.jsx"));
      await assert.rejects(replace("../outside.jsx"));
      assert.equal(await readFile(join(project, path), "utf8"), base);
      console.log("Warm Vite and Chromium, measured presses 0.99 → 0.97 → 0.94 → 0.99 (ms)", times);
      const art = { theme: "light", route: "/art.html", reducedMotion: false, adaptiveFrame: true };
      const loading = (mode: string, warm: boolean, scrollY = 0) => capture(browser, origin, {
        ...art, route: "/loading.html?" + mode, warm, scrollY, reducedMotion: true,
      });
      const ready = await loading("ready", true);
      assert(ready.targets.some(t => t.label === "Loaded 1520"));
      for (const warm of [false, true]) {
        const revealed = await loading("reveal", warm, 1000);
        assert.equal(revealed.scrollY, 1000);
        const heading = revealed.targets.find(t => t.label === "Heading");
        assert(heading);
        // An invisible heading is still a hit target. Measure its solid black border.
        const edge = await sharp(Buffer.from(revealed.image.split(",")[1], "base64"))
          .extract({ left: Math.floor(heading.x) + 5, top: Math.floor(heading.y) + 5, width: 1, height: 1 })
          .greyscale().raw().toBuffer();
        assert.equal(edge[0], 0, "Scroll-triggered heading must be fully visible");
        const busy = await loading("busy", warm);
        assert(busy.image === ready.image, "Loading a blank screen must not advance the artwork");
        for (const mode of ["worker", "header", "boundary", "late", "last"]) {
          const loaded = await loading(mode, warm);
          assert(loaded.targets.some(t => mode === "last" ? t.label === "Loaded" : t.label.startsWith("Loaded ")), mode);
          if (mode === "header" || mode === "boundary")
            assert(loaded.targets.some(t => t.label === "Loaded 1184"), "Start on the same clock step");
        }
      }
      await assert.rejects(loading("empty", true), /App unavailable/);
      const scrolled = await loading("ready", true, 10);
      assert.equal(scrolled.scrollY, 10);
      assert(scrolled.targets.some(t => t.label === "Loaded 1520"));
      const intro = { ...art, route: "/intro.html" };
      const reference = await capture(browser, origin, { ...intro, route: "/intro.html?done", adaptiveFrame: false });
      for (const mode of [{ warm: true }, { warm: false }, { frozenWebGL: true, reducedMotion: true }]) {
        const saved = await capture(browser, origin, { ...intro, ...mode });
        if (saved.image !== reference.image) {
          // Keep the byte-exact check, but name the rows that differ in CI.
          const pixels = (frame: CloudFrame) =>
            sharp(Buffer.from(frame.image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
          const [expected, actual] = await Promise.all([pixels(reference), pixels(saved)]);
          const changed = reference.targets.flatMap(({ selector, label, x, y, height }) => {
            if (selector.startsWith("main:") && !selector.includes(">")) return [];
            const start = Math.floor(y) * reference.width * 4;
            const end = Math.ceil(y + height) * reference.width * 4;
            if (expected.subarray(start, end).equals(actual.subarray(start, end))) return [];
            const edge = (Math.floor(y + height / 2) * reference.width + Math.floor(x) + 4) * 4;
            return [`${label} (${Math.round(100 - actual[edge] / 2.55)}%)`];
          });
          assert.fail(`Scripted intro mismatch ${JSON.stringify(mode)}. Changed rows: ${changed.join(", ")}`);
        }
      }
      let firstImage = "";
      const tuned = await capture(browser, origin, { ...art, warm: true }, async frame => {
        assert.equal(frame.motion, undefined);
        firstImage = frame.image;
        return true;
      });
      assert(firstImage === tuned.image, "Deliver the actual PNG before optional sampling");
      const still = await capture(browser, origin, { ...art, warm: true }, async () => false);
      assert(still.image === tuned.image && !still.motion, "Keep the PNG when the clip budget runs out");
      assert(tuned.motion?.length, "The preview should continue to animate after capture");
      const step = await capture(browser, origin, { ...art, route: "/step.html", warm: true });
      assert(step.motion && step.motion.length >= 3);
      for (const { ms, image } of step.motion) {
        const { data, info } = await sharp(Buffer.from(image.split(",")[1], "base64"))
          .greyscale().raw().toBuffer({ resolveWithObject: true });
        const left = data.subarray(20 * info.width, 21 * info.width).findIndex(value => value < 100);
        // 95 intro frames, then 4 pixels every 16 ms. JPEGs are half resolution.
        assert.equal(left * 2, 380 + ms / 4, "Motion must advance every frame at the advertised speed");
      }
      const rebuilt = await capture(browser, origin, art);
      assert(tuned.image === rebuilt.image, "Rebuilding seeded animation must reproduce the exact PNG");
      const late = await capture(browser, origin, { ...art, route: "/art.html?late", warm: true });
      assert(late.image === rebuilt.image, "Waiting for a busy screen must not shift the saved frame");
      const changed = await capture(browser, origin, { ...art, route: "/art.html?larger", warm: true });
      assert(changed.image !== tuned.image, "A different drawing must still fail pixel verification");
      console.log("Adaptive Vite artwork retained motion, matched rebuilt pixels and detected a changed drawing.");
      return before;
    } finally {
      await server.close();
    }
  } finally {
    await browser.close();
    await rm(temp, { recursive: true, force: true });
  }
}

async function transport(input: RenderInput, frame: CloudFrame) {
  const scope = "1".repeat(64);
  const responses: string[] = [];
  const updated: string[][] = [];
  let starts = 0, installs = 0, servers = 0, stops = 0, gets = 0;
  let lookupSignal: AbortSignal | undefined;
  let warm = false;
  let response: unknown = frame;
  const session = {
    sessionId: "vm-123", status: "running", routes: [] as string[],
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    async stop({ signal }: { signal: AbortSignal }) {
      assert(signal && !signal.aborted);
      assert.notEqual(signal, lookupSignal, "lookup time must not consume the shutdown budget");
      stops++;
      return { session: { status: "stopped" } };
    },
    async update() { this.networkPolicy = "deny-all"; },
    async writeFiles(files: Array<{path: string; content: Buffer}>) {
      for (const file of files) {
        if (file.path.includes("/incoming/")) assert.equal(this.networkPolicy, "deny-all");
        if (warm) assert(!file.path.includes("/project/"));
        if (file.path.includes("/request-")) {
          const request = JSON.parse(file.content.toString());
          assert.equal(Boolean(request.warm), warm);
          assert(!file.content.includes("vm-123"));
          responses.push(file.path.replace("request-", "frame-"));
        }
      }
    },
    async runCommand(job: {cmd: string; args: string[]; cwd: string}) {
      if (job.args.includes("ci")) installs++;
      if (job.args.some(a => a.endsWith("vite.js"))) servers++;
      const refresh = job.args.findIndex(a => a.endsWith("/refresh.mjs"));
      if (refresh !== -1) {
        assert(job.args.includes("studioapp"));
        assert(job.cwd.endsWith("/project"));
        updated.push(job.args.slice(refresh + 1));
      }
      return { wait: async ({signal}: {signal: AbortSignal}) => {
        signal.throwIfAborted();
        return { exitCode: 0 };
      } };
    },
    async readFile({path}: {path: string}) {
      assert.equal(path, responses.at(-1));
      return Readable.from([Buffer.from(JSON.stringify(response))]);
    },
  };
  const vm = { name: "test-vm", persistent: false, currentSession: () => session,
    stop: async (options: { signal: AbortSignal }) => (await session.stop(options)).session } as unknown as Sandbox;
  const create = async () => {
    starts++;
    session.networkPolicy = { allow: ["registry.npmjs.org"] };
    return vm;
  };
  const get = async ({name, resume, signal}: {name: string; resume: boolean; signal: AbortSignal}) => {
    lookupSignal = signal;
    assert.equal(name, "test-vm");
    assert.equal(resume, false);
    gets++;
    return vm;
  };
  const pool = privatePool("owner", "private-test-key", get);
  let ticket: string | undefined;
  async function render(paths: string[]) {
    return runIsolated(input, create, {
      pool, edit: {scope, ticket, paths, retain: value => { ticket = value; }},
    });
  }
  await render([]);
  assert(ticket);
  const first = pool.valid(ticket, scope);
  assert(first);
  assert(!pool.valid(ticket, "2".repeat(64)));
  assert(!privatePool("different", "private-test-key", get).valid(ticket, scope));
  assert(!pool.valid(ticket + "Z", scope));
  assert(!pool.valid(pool.seal({...first, expiresAt:Date.now()}), scope));
  warm = true;
  await render([path]);
  await render(["src/main.jsx"]);
  await render([]);
  assert.deepEqual(updated, [[path], [path, "src/main.jsx"], ["src/main.jsx"]]);
  assert.deepEqual([starts, installs, servers, gets, stops], [1,2,1,3,0]);
  assert.equal(new Set(responses).size, 4);
  session.sessionId = "different-instance";
  await assert.rejects(render([]), /expired/);
  session.sessionId = first.sessionId;
  session.networkPolicy = "allow-all";
  await assert.rejects(render([]), /expired/);
  session.networkPolicy = "deny-all";
  session.routes.push("public");
  await assert.rejects(render([]), /expired/);
  session.routes.pop();
  assert.equal(stops, 0, "Never stop a mismatched session");
  await pool.release(ticket);
  assert.deepEqual([starts, stops], [1, 1]);
  console.log("One VM and dev server, four frames. Scope, network, expiry, reset and shutdown checks passed.");

  // The trusted launcher finished writing the PNG but failed to exit in time.
  warm = false;
  const collect = () => runIsolated({ ...input, pressSelector: undefined, reducedMotion: false }, create, {
    pool, edit: { scope, paths: [], retain: () => assert.fail("Never reuse a stalled runner") },
  });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const clock = mock.method(AbortSignal, "timeout", (ms: number) =>
    ms === 64_000 ? AbortSignal.abort(new DOMException("Clip deadline", "TimeoutError")) : timeout(ms));
  try {
    assert.equal((await collect()).image, frame.image);
    response = { image: "partial" };
    await assert.rejects(collect(), /did not render/);
    assert.equal(stops, 3, "Stop the stalled VM even when the frame is valid");
  } finally {
    clock.mock.restore();
  }
}

export async function verifyWarmRunner() {
  const input = await loadFixture("vite");
  const scene = { ...input.files, "src/art.js": Buffer.from("new THREE.InstancedMesh()") };
  assert(preparePlan(scene, "").fixedFrame);
  assert.equal(preparePlan(input.files, "").fixedFrame, undefined);
  const frame = await vite(input);
  await transport(input, frame);
}
