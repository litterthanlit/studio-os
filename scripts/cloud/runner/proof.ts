import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { unpack } from "../../../lib/cloud/github";
import type { Sandbox } from "@vercel/sandbox";
import { applyEdits, editable, exactEdits } from "../../../lib/cloud/edits";
import { preparePlan } from "../../../lib/cloud/runner";
import { previewRuntime } from "../../../lib/cloud/runner/preview";
import { screenLaunch, screenRoute } from "../../../lib/cloud/canvas";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import type { CloudRecord } from "../../../lib/cloud/store";
import { buildCaptureReferences } from "../../../lib/repo/setup-steps";
import { runIsolated, sanitizeFrame } from "../../../lib/cloud/runner/sandbox";
import { capture, measure } from "../../../lib/cloud/runner/capture.mjs";
import { launchBrowser } from "./browser";
import type { CloudFrame, RenderInput } from "../../../lib/cloud/types";
import { fixtureRunner, loadFixture, paymentFixture, renderPayScreen, sampleOptions, sampleRefinement } from "./index";
import { verifyWarmRunner } from "./warm";

async function transport(input: RenderInput, fixture: CloudFrame) {
  // No SDK calls. Exercise the same upload/boot/read/stop code with recorded bytes.
  for (const test of ["ok", "ports", "egress", "exit", "cancel", "credential", "invalid frame", "shutdown"]) {
    let stops = 0,
      installs = 0,
      launches = 0;
    let privateCode = false;
    const commands: string[][] = [];
    const uploaded = new Set<string>();
    const controller = new AbortController();
    const vm = {
      persistent: false,
      currentSession() {
        return {
          networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
          routes: test === "ports" ? [3000] : [],
          async writeFiles(files: { path: string; content: Buffer }[]) {
            for (const file of files) {
              assert(!file.path.endsWith(".env"));
              if (file.path.includes("/incoming/")) {
                privateCode = true;
                uploaded.add(file.path.split("/incoming/")[1]);
                assert.equal(this.networkPolicy, "deny-all");
              }
            }
          },
          async runCommand(job: { cmd: string; args: string[]; detached: boolean; cwd: string }) {
            if (job.args.includes("ci")) installs++;
            if (job.args.includes("studioapp") && job.args.includes("node")) {
              assert(privateCode);
              assert.equal(this.networkPolicy, "deny-all");
              assert(job.cwd.endsWith(input.rootPath ? "/project/" + input.rootPath : "/project"));
              commands.push(job.args.slice(job.args.indexOf("node") + 1));
              launches++;
            }
            assert(job.detached);
            if (test === "credential") throw new Error("DO_NOT_RETURN");
            return { wait: async () => ({ exitCode: test === "exit" ? 1 : 0 }) };
          },
          async update({ networkPolicy }: { networkPolicy: string }) {
            assert.equal(networkPolicy, "deny-all");
            if (test === "cancel") {
              controller.abort();
              throw new Error();
            }
            if (test !== "egress") this.networkPolicy = networkPolicy;
          },
          async readFile() {
            const payload =
              test === "invalid frame" ? { ...fixture, image: "data:text/html;base64,QQ==" } : fixture;
            return Readable.from([Buffer.from(JSON.stringify(payload))]);
          },
        };
      },
      async stop() {
        stops++;
        return { status: test === "shutdown" ? "stopping" : "stopped" };
      },
    };
    const run = runIsolated({ ...input, signal: controller.signal }, async (options) => {
      assert.equal(options.persistent, false);
      assert.deepEqual(options.ports, []);
      assert.deepEqual(options.networkPolicy, { allow: ["registry.npmjs.org"] });
      return vm as unknown as Sandbox;
    });
    if (test === "ok") {
      const result = await run;
      assert.equal(result.pressedScale, fixture.pressedScale);
      assert.equal(result.pressImage, fixture.pressImage);
      assert.equal(installs, 2);
      if (input.rootPath) {
        assert.equal(launches, 3);
        assert.deepEqual(commands.slice(0, 2), [["scripts/theme.mjs"], ["scripts/docs.cjs"]]);
        assert(commands[2][0].endsWith("vite.js"));
        assert(uploaded.has("ui/src/Checkout.jsx"));
        assert(uploaded.has("tokens/theme.css") && uploaded.has("tokens/brand.css"));
        assert(!uploaded.has("tokens/tools.js") && !uploaded.has("unrelated/data.css"));
      } else assert.equal(launches, 1);
    } else if (test === "shutdown") {
      await assert.rejects(run, /Sandbox shutdown unconfirmed/);
      assert(privateCode, "An ordinary preview still requires confirmed shutdown even after rendering");
    } else {
      await assert.rejects(run, (error: Error) => !error.message.includes("DO_NOT_RETURN"));
      if (test !== "invalid frame") assert.equal(privateCode, false);
    }
    assert.equal(stops, 1);
  }
  console.log(
    "Sandbox SDK transport fixture passed. Eight simulated outcomes including cancellation and cleanup.",
  );
}

async function nestedApp(input: RenderInput, fixture: CloudFrame) {
  const pkg = JSON.parse(Buffer.from(input.files["package.json"]).toString());
  const lock = JSON.parse(Buffer.from(input.files["package-lock.json"]).toString());
  pkg.scripts.predev = "npm run -s tokens && node scripts/docs.cjs";
  pkg.scripts.tokens = "node scripts/theme.mjs";
  lock.packages["node_modules/vite"].bundleDependencies = ["parser"];
  const child = "node_modules/vite/node_modules/parser";
  lock.packages[child] = { inBundle: true, version: "1.0.0" };
  const root = "ui";
  const packed = pack();
  const stream = packed.pipe(createGzip());
  const contents = {
    "tokens/theme.css": ":root{}",
    "tokens/brand.css": "body{}",
    "tokens/tools.js": "ignored",
    "unrelated/data.css": "ignored",
    "ui/package.json": JSON.stringify(pkg),
    "ui/package-lock.json": JSON.stringify(lock),
    "ui/scripts/theme.mjs": "// Generator",
    "ui/scripts/docs.cjs": "// Generator",
    "ui/vite.config.ts": 'const css = "../tokens/theme.css";',
    "ui/src/Checkout.jsx": "export default 0",
  };
  for (const [path, data] of Object.entries(contents)) packed.entry({ name: "source/" + path }, data);
  packed.finalize();
  const files = await unpack(stream, root);
  assert(!files["tokens/tools.js"] && !files["unrelated/data.css"]);
  const plan = preparePlan(files, root);
  assert.match(plan.command, /tokens\/brand.css, tokens\/theme.css/);
  assert.match(plan.command, /node scripts\/theme.mjs\nnode scripts\/docs.cjs/);
  const changed = (path: string, value: string) =>
    preparePlan({ ...files, [path]: Buffer.from(value) }, root);
  const withDev = (dev: string) => changed("ui/package.json", JSON.stringify({
    ...pkg, scripts: { ...pkg.scripts, dev },
  }));
  assert.equal(withDev("vite --host 127.0.0.1").command, plan.command);
  assert.throws(() => withDev("vite --host 0.0.0.0"));
  assert.throws(() => withDev("vite --host localhost && other"));
  for (const ext of ["glsl", "vert", "frag", "wgsl", "html"]) {
    assert(editable("ui/src/scene." + ext, root));
    assert(!editable("another/src/scene." + ext, root));
    assert(!editable("ui/../scene." + ext, root));
  }
  assert.notEqual(changed("ui/scripts/theme.mjs", "// change").digest, plan.digest);
  assert.notEqual(changed("tokens/brand.css", "a{}").digest, plan.digest);
  assert.equal(changed("ui/src/Checkout.jsx", "export default 1").digest, plan.digest);
  for (const unsafe of [
    "node ../other.js",
    "sh script.sh",
    "node script.js; echo bad",
    "node --eval.js",
    "node missing.mjs",
    "npm run -s missing",
  ]) {
    pkg.scripts.predev = unsafe;
    assert.throws(() => changed("ui/package.json", JSON.stringify(pkg)), /preparation/);
  }
  lock.packages[child].resolved = "https://example.invalid/";
  assert.throws(() => changed("ui/package-lock.json", JSON.stringify(lock)), /public npm registry/);
  delete lock.packages[child].resolved;
  delete lock.packages["node_modules/vite"].bundleDependencies;
  assert.throws(() => changed("ui/package-lock.json", JSON.stringify(lock)), /public npm registry/);
  await transport({ ...input, files, rootPath: root }, fixture);
}

async function verifyPressAxes(browser: Awaited<ReturnType<typeof launchBrowser>>) {
  const page = await browser.newPage();
  for (const [effect, expected] of [
    ["transform: rotate(15deg) scale(.94)", 0.94],
    ["transform: scale(.94,.7)", undefined],
    ["transform: scaleX(.94)", undefined],
    ["width: 94px", undefined],
    ["width: 94px; height: 47px", undefined],
  ] as const) {
    await page.setContent(`<style>button { width:100px; height:50px; transform:rotate(15deg); transition:transform 30ms }
      button:active { ${effect} }</style><button onpointerdown="this.remove()">Sample</button>`);
    const { pressedScale } = await measure(page, { selector: "button" });
    assert.equal(pressedScale, expected, effect);
    assert.equal(await page.locator("button").evaluate(el => el.matches(":active")), false);
  }
  await page.setContent(`<style>button { transition: transform 8s }
    button:active { transition: none; transform: scale(.94) }</style><button>Slow release</button>`);
  assert.equal((await measure(page, { selector: "button" })).pressedScale, undefined);
  await page.close();
}

async function longPage(input: RenderInput) {
  // The navigation paints immediately. The route and its first tile arrive separately.
  const server = createServer((request, response) => {
    if (request.url === "/motion") {
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><canvas width="360" height="180"></canvas><script>
        const ctx=document.querySelector('canvas').getContext('2d');
        function tick(time){ctx.fillStyle='hsl('+time/10+' 80% 50%)';ctx.fillRect(0,0,360,180);requestAnimationFrame(tick)}
        requestAnimationFrame(tick)
      </script>`);
    } else if (request.url === "/tile.js") {
      response.setHeader("Content-Type", "text/javascript");
      setTimeout(
        () =>
          response.end(
            `document.querySelector("main").innerHTML='<h1 id="top">Collection</h1><h2 id="bottom" style="position:absolute;top:1250px">More studies</h2>';`,
          ),
        1200,
      );
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><body style="height:1800px;margin:0"><nav>Shop</nav>
        <main style="min-height:100vh"></main><script>setTimeout(() => {
        document.querySelector("main").textContent="Loading";
        document.head.appendChild(Object.assign(document.createElement("script"),{src:"/tile.js"}));
      },400)</script></body>`);
    }
  });
  const browser = await launchBrowser();
  try {
    await verifyPressAxes(browser);
    await new Promise<void>((ready, reject) => server.on("error", reject).listen(0, "127.0.0.1", ready));
    const address = server.address();
    assert(address && typeof address !== "string");
    const render = async (scrollY: number) => {
      const current = { ...input, scrollY, pressSelector: undefined };
      const raw = await capture(browser, "http://127.0.0.1:" + address.port, current);
      return sanitizeFrame(raw, current);
    };
    const moving = { ...input, route: "/motion", pressSelector: undefined, reducedMotion: false };
    const origin = "http://127.0.0.1:" + address.port;
    const raw = await capture(browser, origin, moving);
    const samples = sanitizeFrame(raw, moving).motion;
    assert(samples && samples.length >= 3);
    assert(new Set(samples.map(s => s.image)).size > 1);
    assert.throws(() => sanitizeFrame({ ...raw, motion: [...samples].reverse() }, moving));
    assert.throws(() => sanitizeFrame({ ...raw, motion: samples.map(s => ({ ...s, image: "https://example.com" })) }, moving));
    const still = { ...moving, reducedMotion: true };
    assert.throws(() => sanitizeFrame(raw, still));
    assert.equal(sanitizeFrame(await capture(browser, origin, still), still).motion, undefined);
    const top = await render(0);
    const bottom = await render(40_000);
    assert.equal(top.motion, undefined);
    assert.equal(top.scrollY, 0);
    assert(top.targets.some((t) => t.selector === "#top"));
    assert.equal(bottom.scrollHeight, 1800);
    assert.equal(bottom.scrollY, 1000);
    assert(bottom.targets.some((t) => t.selector === "#bottom"));
    assert(!bottom.targets.some((t) => t.selector === "#top"));
    assert.notEqual(bottom.image, top.image);
    for (const scrollY of [-1, 0.5, 40_001]) await assert.rejects(render(scrollY), /scroll/);
    assert.throws(() => sanitizeFrame({ ...bottom, scrollHeight: 900 }, input), /viewport/);
    assert.throws(() => sanitizeFrame({ ...bottom, scrollY: undefined }, input), /viewport/);
    console.log(
      "Chromium loaded a delayed screen and its nested tile. Scroll, bounds and visible targets passed.",
    );
  } finally {
    server.close();
    await browser.close();
  }
}

// Exercise the real open → plan boundary with an in-memory session. The
// runner must see the same app route if the owner reviews startup twice.
async function plannedRoute(files: RenderInput["files"], launch: NonNullable<ReturnType<typeof screenLaunch>>) {
  const link = { repoKey: "sample/checkout", baseSha: "a".repeat(40), repoId: 7, branch: "main", installationId: 1, rootPath: "" };
  let saved: CloudRecord | undefined;
  const services: CloudServices = {
    projectId: "project", role: "owner", origin: "https://studio.invalid",
    store: {
      async read() { return { record: saved, link, preference: "manual" }; },
      async write({ record }) { saved = structuredClone(record); },
    },
    source: async () => files, head: async () => link.baseSha, plan: preparePlan,
    runner: { render: async () => { throw new Error("Cannot render before consent"); } },
  };
  await cloudSession(services, { action: "open", projectId: "project", taskId: "charge", intent: "Checkout",
    ...launch });
  const plan = async () => {
    const { sessionId, revision } = saved!.session;
    await cloudSession(services, { action: "plan", projectId: "project", sessionId, revision });
    assert.equal(saved!.session.status, "consent");
    return saved!.session.route;
  };
  const path = await plan();
  assert.equal(await plan(), path);
  return path;
}

async function basePaths() {
  const [fresh] = buildCaptureReferences([
    { path: "/pay", imageUrl: "https://images.invalid/pay.jpg", width: 1440, height: 900 },
  ], "https://me.github.io/repo/");
  // Older screens recorded only the public URL, which includes the mount point.
  const older = { ...fresh };
  delete older.captureSourceRoute;
  const currentPage = screenRoute(fresh);
  const olderPage = screenRoute(older);
  assert.equal(currentPage, "/pay");
  assert.equal(olderPage, "/repo/pay");
  assert.deepEqual(screenLaunch(older), { route: "/repo/pay", legacyCapture: true });
  assert.deepEqual(screenLaunch({ ...older, sourceUrl: undefined, title: "/repo/pay" }), { route: "/repo/pay" });
  for (const name of ["vite", "next"] as const) {
    // Both deployments exposed /repo/pay, but only one dev server mounts /repo.
    for (const configured of [false, true]) {
      const frame = await renderPayScreen(name, configured, currentPage);
      assert(frame.targets.some(t => t.label === "Pay"), name + " must open the payment screen");
    }
    const mounted = (await paymentFixture(name, true)).files;
    // The very same pathname has different meanings depending on its origin.
    const normalized = await plannedRoute(mounted, screenLaunch(older)!);
    assert.equal(normalized, "/pay");
    const legacy = await renderPayScreen(name, true, normalized);
    assert(legacy.targets.some(t => t.label === "Pay"), name + " must reopen an older payment screen");
    const [repeated] = buildCaptureReferences([
      { path: "/repo/pay", imageUrl: fresh.imageUrl, width: 1440, height: 900 },
    ], "https://me.github.io/repo/");
    const nestedPage = await plannedRoute(mounted, screenLaunch(repeated)!);
    assert.equal(nestedPage, olderPage);
    const repeatedFrame = await renderPayScreen(name, true, nestedPage);
    assert(repeatedFrame.targets.some(t => t.label === "Nested payment"), name + " must keep the app's own /repo");
    assert.equal(await plannedRoute(mounted, { route: "/repo" }), "/repo");
    assert.equal(await plannedRoute(mounted, { route: "/repo", legacyCapture: true }), "/");
    assert.equal(await plannedRoute(mounted, { route: "/repo/repo/pay", legacyCapture: true }), "/repo/pay");
    assert.equal(await plannedRoute(mounted, { route: "/repository/pay", legacyCapture: true }), "/repository/pay");
    await assert.rejects(plannedRoute(mounted, { route: "/repo/_studio/scene/halo", legacyCapture: true }), /local app route/);
    const { files } = await loadFixture(name);
    const nested = Object.fromEntries(Object.entries(files).map(([p, bytes]) => ["app/" + p, bytes]));
    const config = name === "vite" ? "vite.config.ts" : "next.config.mjs";
    const key = name === "vite" ? "base" : "basePath";
    const route = (source: string, page = "/pay") => previewRuntime({
      ...nested, [config]: Buffer.from('export default { ' + key + ': "/wrong" }'),
      ["app/" + config]: Buffer.from(source),
    }, "app", page).route;
    const literal = name === "vite"
      ? 'export default defineConfig({ base: "/a/b/" })'
      : 'module.exports = { "basePath": "/a/b" }';
    assert.equal(route(literal), "/a/b/pay");
    assert.equal(route(literal, "/"), "/a/b/");
    assert.equal(route(literal, "/a/b"), "/a/b/a/b");
    assert.equal(route(literal, "/a/b/pay"), "/a/b/a/b/pay");
    assert.equal(route(literal, "/a/beta/pay"), "/a/b/a/beta/pay");
    assert.equal(route('const ' + key + ' = "/repo"; export default { ' + key + ' }'), "/repo/pay");
    if (name === "vite") {
      assert.equal(route('export default defineConfig(({ mode }) => ({ base: "/repo/" }))'), "/repo/pay");
      assert.equal(route('export default defineConfig(({ command }) => ({ base: command === "build" ? "/repo/" : "/" }))'), "/pay");
    }
    assert.equal(route('const app = { ' + key + ': `/shop` } as const; export default app'), "/shop/pay");
    assert.throws(() => route(literal, "//foreign.invalid"), /local app route/);
    for (const source of [
      '// ' + key + ': "/wrong"\nexport default { nested: { ' + key + ': "/wrong" } }',
      'export default { ' + key + ': process.env.BUILD ? "/prod/" : "/" }',
      'export default { ' + key + ': "/repo", ...dynamic }',
      ...["//foreign", "/../admin", "/shop?x", "https://foreign", "/a//b", "/.hidden", "/_studio/scene"].map(
        path => 'export default { ' + key + ': "' + path + '" }'),
    ]) assert.equal(route(source), "/pay");
  }
  console.log("Chromium opened /pay on Vite and Next.js with configured and deployment-only prefixes.");
}

async function main() {
  await basePaths();
  const original = await loadFixture("vite");
  await verifyWarmRunner();
  await longPage(original);
  const bytes = original.files["package.json"];
  const plan = preparePlan(original.files, "");
  const files = { ...original.files, "package.json": Buffer.from(Buffer.from(bytes).toString() + "\n") };
  assert.notEqual(preparePlan(files, "").digest, plan.digest);
  await assert.rejects(fixtureRunner.render({ ...original, files }), /Not an offline fixture/);
  const lock = Buffer.from(original.files["package-lock.json"])
    .toString()
    .replace("registry.npmjs.org", "example.invalid");
  assert.throws(() => preparePlan({ ...files, "package-lock.json": Buffer.from(lock) }, ""), /public npm registry/);
  assert.throws(() => preparePlan(files, "../"));
  let simulated = false;
  await assert.rejects(
    runIsolated({ ...original, route: "//invalid" }, async () => {
      simulated = true;
      throw new Error();
    }),
  );
  assert.equal(simulated, false);
  await assert.rejects(fixtureRunner.render({ ...original, signal: AbortSignal.abort() }));
  for (const name of ["vite", "next"] as const) {
    const input = await loadFixture(name);
    const plan = preparePlan(input.files, "");
    assert(plan.command.includes(name));
    const option = sampleOptions(name)[1];
    let last: CloudFrame | undefined;
    for (const value of [0.97, 0.94]) {
      option.controls[0].value = value;
      const edits = exactEdits(option);
      const files = applyEdits(input.files, { paths: ["src/Checkout.jsx"], rootPath: "" }, edits);
      const frame = await fixtureRunner.render({
        ...input,
        files,
        pressSelector: "#place-order",
        reducedMotion: true,
      });
      const target = frame.targets.find((t) => t.selector === "#place-order");
      assert.equal(target?.path, "src/Checkout.jsx");
      assert.equal(target.label, "Place order");
      assert(frame.pressImage?.startsWith("data:image/png;base64,"));
      assert.equal(frame.pressedScale, value);
      if (last) {
        assert.equal(frame.image === last.image, true, "Resting view should not change");
        assert.notEqual(frame.pressImage === last.pressImage, true, "Press feedback must be rendered");
      }
      last = frame;
      console.log("Local Chromium", name, target.label, value, "measured", frame.pressedScale);
    }
    if (name === "vite" && last) {
      await transport({ ...original, files: { ...original.files, ".env": Buffer.from("fake") } }, last);
      await nestedApp(original, last);
      const refined = sampleRefinement(option, sampleOptions(name)[2]);
      assert.equal(option.edits[0].replace.includes("letter-spacing"), false);
      const files = applyEdits(
        input.files,
        { paths: ["src/Checkout.jsx"], rootPath: "" },
        exactEdits(refined),
      );
      const combined = await fixtureRunner.render({ ...input, files, pressSelector: "#place-order" });
      assert.equal(combined.pressedScale, 0.94);
      assert.notEqual(combined.image === last.image, true, "Spacing must also affect the resting label");
      console.log("Simulated refinement D preserved B at .94 while applying C’s spacing.");
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
