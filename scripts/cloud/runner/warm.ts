/** Offline only. VM transport uses a recording SDK, browser runs the fixed
 * checked-in checkout fixture. No downloaded project or model input runs. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import type { Sandbox } from "@vercel/sandbox";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { privatePool } from "../../../lib/cloud/runner/lease";
import { preparePlan } from "../../../lib/cloud/runner/plan";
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
        const size = location.search ? 9 : 3;
        function paint(time) {
          ctx.clearRect(0,0,360,180);
          ctx.fillStyle = "hsl("+time/10+" 80% 50%)";
          for (const [x,y] of points) ctx.fillRect(x,y,size,size);
          requestAnimationFrame(paint);
        }
        requestAnimationFrame(paint);
      </script>`);
    // One fade starts on load, the other only receives its start time on
    // the first frame. Compare both against a fully visible reference.
    await writeFile(join(project, "intro.html"), `<!doctype html>
      <main><h1>Welcome</h1><p>Ready to explore</p></main>
      <script>
        if (!location.search) {
          function fade(el, start) {
            el.style.opacity = 0;
            requestAnimationFrame(function tick(t) {
              start ??= t;
              const opacity = Math.min(1, (t - start) / 1200);
              el.style.opacity = opacity;
              if (opacity < 1) requestAnimationFrame(tick);
            });
          }
          fade(document.querySelector("h1"), performance.now());
          fade(document.querySelector("p"));
        }
      </script>`);
    const server = await createServer({
      root: project, configFile: false, logLevel: "silent", cacheDir: join(temp, "deps"),
      server: { host: "127.0.0.1", port: 0 },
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
      const intro = { ...art, route: "/intro.html" };
      const reference = await capture(browser, origin, { ...intro, route: "/intro.html?done", adaptiveFrame: false });
      for (const warm of [true, false]) {
        const saved = await capture(browser, origin, { ...intro, warm });
        assert(saved.image === reference.image, "Adaptive capture must show the finished scripted intro");
      }
      const tuned = await capture(browser, origin, { ...art, warm: true });
      assert(tuned.motion?.length, "The preview should continue to animate after capture");
      const rebuilt = await capture(browser, origin, art);
      assert(tuned.image === rebuilt.image, "Rebuilding seeded animation must reproduce the exact PNG");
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
  const session = {
    sessionId: "vm-123", status: "running", routes: [] as string[],
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    async stop({ signal }: { signal: AbortSignal }) {
      assert(signal && !signal.aborted);
      assert.notEqual(signal, lookupSignal, "lookup time must not consume the shutdown budget");
      stops++;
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
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile({path}: {path: string}) {
      assert.equal(path, responses.at(-1));
      return Readable.from([Buffer.from(JSON.stringify(frame))]);
    },
  };
  const vm = { name: "test-vm", persistent: false, currentSession: () => session, stop: session.stop } as unknown as Sandbox;
  const create = async () => { starts++; return vm; };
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
}

export async function verifyWarmRunner() {
  const input = await loadFixture("vite");
  const scene = { ...input.files, "src/art.js": Buffer.from("new THREE.InstancedMesh()") };
  assert(preparePlan(scene, "").fixedFrame);
  assert.equal(preparePlan(input.files, "").fixedFrame, undefined);
  const frame = await vite(input);
  await transport(input, frame);
}
