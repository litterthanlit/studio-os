/** The helper opens the running app and hands its picture to Studio's page, and to no other. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { chromium, type Dialog, type Page } from "playwright";
import sharp from "sharp";
import { openAppCommand, saveFilesCommand, tryIdeasCommand } from "../lib/verify/helper";
import type { CaptureMetadata } from "../lib/verify/approval";
import { parseArgs } from "../packages/connect/src/args";
import { look, serve } from "../packages/connect/src/look";
import { helperPort } from "../packages/connect/src/protocol";
import { buildHelper } from "./build-helper";

const root = process.cwd();
const project = `proof${process.pid}`;
const helperUrl = `http://127.0.0.1:${helperPort(project)}`;
const stateKey = "11111111-1111-4111-8111-111111111111";
const wanted = { width: 800, height: 600, scrollX: 0, scrollY: 240, stateKey };

async function commands(home: string) {
  const typed = (command: string) => parseArgs(command.slice(command.indexOf(".tgz ") + 5).replaceAll('"', "").split(" "));
  assert.deepEqual(typed(openAppCommand("https://studio-os.io", project)).look,
    { url: "http://localhost:3000/", project, studio: "https://studio-os.io" });
  assert.equal(typed(openAppCommand("http://localhost:3400", project)).look!.studio, "http://localhost:3400");
  assert.deepEqual(typed(tryIdeasCommand("https://studio-os.io", project)).ideas, { url: "http://localhost:3000/", project, studio: "https://studio-os.io", wait: 100 });
  assert.equal(typed(openAppCommand("https://studio-os.io", project, "https://ideas.test/b?v=2#top")).look!.url, "https://ideas.test/b?v=2#top");
  for (const address of ['https://a.test/"; id; "', "https://a.test/$(id)", "https://a.test/`id`", "https://a.test/a\\b", "https://a.test/!1", "javascript:alert(1)"]) {
    assert.equal(openAppCommand("https://studio-os.io", project, address), openAppCommand("https://studio-os.io", project), address);
  }
  assert.deepEqual(typed(saveFilesCommand("https://studio-os.io", wanted)).capture, { stateKey, viewport: { width: 800, height: 600 } });
  assert.equal(parseArgs(["look", "localhost:5173/a?b=1", "--project", project]).look!.url, "http://localhost:5173/a?b=1");
  for (const args of [
    ["look", "--project", project], ["look", "file:///etc/passwd", "--project", project], ["look", "localhost:3000"],
    ["look", "localhost:3000", "--project", "../../secret"], ["look", "localhost:3000", "--project", project, "--url", "http://elsewhere.test"],
    ["look", "localhost:3000", "--project", project, "--token", "secret"], ["look", "a", "b", "--project", project],
  ]) {
    assert.throws(() => parseArgs(args), (error: Error) => !/secret|passwd|elsewhere/.test(error.message), args.join(" "));
  }

  const build = await buildHelper(root);
  assert.equal(await buildHelper(root), build, "the same code keeps its address");
  const folder = path.join(home, "package-check");
  await mkdir(folder);
  execFileSync("tar", ["xzf", path.join(root, "public", "helper", `${build}.tgz`), "-C", folder]);
  const packed = JSON.parse(await readFile(path.join(folder, "package", "package.json"), "utf8"));
  assert.deepEqual(Object.keys(packed.dependencies), ["playwright-core"]);
  const help = execFileSync(process.execPath, [path.join(folder, "package", packed.bin["studio-os"]), "--help"], { encoding: "utf8" });
  assert.match(help, /studio-os look/, "the packed command runs");
}

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.close(); server.closeAllConnections(); } };
}

/** Node's fetch does not let a caller choose Host. */
const send = (method: string, target: string, headers: Record<string, string> = {}, body = "") =>
  new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((resolve, reject) => {
    httpRequest(helperUrl + target, { method, headers }, (res) => {
      let text = "";
      res.setEncoding("latin1").on("data", (chunk) => { text += chunk; }).on("end", () => resolve({ status: res.statusCode!, text, headers: res.headers }));
    }).on("error", reject).end(body);
  });

declare const ownList: () => HTMLElement;
const appPage = `<!doctype html><body style="margin:0;height:2000px;background:linear-gradient(#ffe,#eef)">
  <h1>Invoices</h1><p id="size"></p><button onclick="document.querySelector('dialog').showModal()">Inspect</button><dialog>Overdue</dialog>
  <div id="list" style="height:80px;overflow:auto"><div style="height:900px">Rows</div></div>
  <my-list><template shadowrootmode="open"><div style="height:50vh;overflow:auto"><div style="height:100vh">Own rows</div></div></template></my-list>
  <style>@keyframes spin { from { transform: translateX(9px) } to { transform: translateX(400px) } } @keyframes leave { to { opacity: 0 } }
    #spinner { position: fixed; top: 9px; width: 9px; height: 9px; background: #00f; animation: spin 1s infinite } #toast { position: absolute; top: 0; animation: leave 60s }</style>
  <div id="spinner"></div><div id="toast" onanimationend="this.remove()">Saved</div>
  <nextjs-portal></nextjs-portal><script>
    const ownList = () => document.querySelector("my-list").shadowRoot.firstChild;
    const badge = document.querySelector("nextjs-portal").attachShadow({ mode: "open" });
    if (!location.search.includes("clean")) badge.innerHTML = "<div data-next-badge-root style='position:fixed;left:20px;bottom:20px;width:40px;height:40px;background:#000'></div>";
    let timer; const moving = document.querySelector("#size");
    const settle = () => { clearInterval(timer); let left = 6; timer = setInterval(() => { moving.textContent = --left ? "moving " + left : innerWidth + " wide"; if (!left) clearInterval(timer); }, 60); };
    addEventListener("resize", settle); settle();
  </script></body>`;

async function browserProof(home: string) {
  const executablePath = [process.env.PUPPETEER_EXECUTABLE_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome"].find((file) => file && existsSync(file));
  const visits: string[] = [];
  const app = await listen((req, res) => {
    if (req.url !== "/favicon.ico") visits.push(req.url!);
    res.setHeader("Content-Type", "text/html");
    if (req.url === "/login") return res.writeHead(302, { "Set-Cookie": "auth=yes; Path=/", Location: "/invoices" }).end();
    if (!req.headers.cookie?.includes("auth=yes")) return res.writeHead(401).end("Sign in");
    res.end(appPage);
  });
  const script = buildSync({
    stdin: { contents: `import { takePicture, HelperNotRunning } from "./lib/verify/helper"; Object.assign(window, { takePicture, HelperNotRunning });`, resolveDir: root },
    bundle: true, write: false, format: "iife", define: { "process.env.STUDIO_HELPER_BUILD": '"x"' }, tsconfig: path.join(root, "tsconfig.json"),
  }).outputFiles[0]!.text;
  const site: RequestListener = (req, res) => {
    if (req.url === "/app.js") return res.setHeader("Content-Type", "text/javascript").end(script);
    res.setHeader("Content-Type", "text/html").end('<!doctype html><button>Go</button><script src="/app.js"></script>');
  };
  const [studio, stranger] = [await listen(site), await listen(site)];
  const appWindow = await chromium.launchPersistentContext(path.join(home, "profile"), {
    executablePath, headless: true, viewport: null, args: ["--window-size=1000,700"], ignoreDefaultArgs: ["--hide-scrollbars"],
  });
  // The browser treats Studio as a public website, as it does in production.
  const people = await chromium.launch({
    executablePath, args: [`--ip-address-space-overrides=${[studio, stranger].map(({ url }) => `${new URL(url).host}=public`).join(",")}`],
  });
  try {
    const helper = await serve({ project, studio: studio.url }, async () => appWindow);
    await assert.rejects(serve({ project, studio: studio.url }, () => assert.fail("one window for each project")), /EADDRINUSE/);
    const logs: string[] = [];
    const open = (url: string) => look({ home, log: (line) => logs.push(line), fetch, getEnv: () => undefined }, { url, project, studio: studio.url });
    assert.equal(await open(`${app.url}/login`), true);
    const page = appWindow.pages()[0]!;
    assert.equal(page.url(), `${app.url}/invoices`);
    await page.click("button");
    await page.getByText(/^\d+ wide$/).waitFor();
    await page.evaluate(() => { scrollTo(0, 90); document.querySelector("#list")!.scrollTop = 333; ownList().scrollTop = 9999; });
    const leftAs = () => page.evaluate((): unknown[] => [
      innerWidth, innerHeight, scrollY, document.querySelector("#list")!.scrollTop, ownList().scrollTop, document.querySelector("dialog")!.open,
      Boolean(document.querySelector("#toast")), document.querySelector("#spinner")!.getAnimations()[0]?.playState, document.querySelector("#spinner")!.getAnimations()[0]?.playbackRate,
    ]);
    const natural = await leftAs();

    const person = await people.newPage();
    await person.goto(studio.url);
    assert.match(await person.evaluate((url) => fetch(url).then(() => "reached", String), helperUrl), /Failed to fetch/, "a website cannot reach the helper directly");
    const ask = async (on: Page, args: object, into = project) => {
      await on.evaluate(([to, look]) => {
        const w = window as unknown as { takePicture: (to: string, look: object, wait?: object) => Promise<{ png: ArrayBuffer; metadata: object }>; HelperNotRunning: new () => Error; answer: unknown };
        document.querySelector("button")!.onclick = () => {
          w.answer = w.takePicture(to as string, look as object, { answer: 1500, picture: 20_000 }).then(
            ({ png, metadata }) => ({ png: Array.from(new Uint8Array(png)), metadata }),
            (error) => ({ problem: error instanceof w.HelperNotRunning ? "not running" : error.message }));
        };
      }, [into, args] as const);
      await on.click("button");
      const answer = await on.evaluate(() => (window as unknown as { answer: unknown }).answer) as { png?: number[]; metadata?: CaptureMetadata; problem?: string };
      const small = on.context().pages().find((other) => other !== on);
      if (small && !small.isClosed()) await small.waitForEvent("close", { timeout: 2000 });
      return answer;
    };
    const pixels = async (png: Buffer | number[]) => (await sharp(Buffer.from(png as Buffer)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }));

    const taken = await ask(person, wanted);
    assert.equal(taken.problem, undefined);
    const { sha256, ...metadata } = taken.metadata!;
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(metadata, { version: 1, scope: "viewport", dpr: 1, pixelWidth: 800, pixelHeight: 600, ...wanted });
    assert.deepEqual(await leftAs(), natural, "the window goes back to how the person left it");
    await page.evaluate(() => { document.querySelector<HTMLElement>("#spinner")!.style.animationPlayState = "paused"; });
    assert.equal((await leftAs()).at(-2), "paused", "the page still decides when its own animations rest");
    assert.deepEqual([natural.slice(2, 4), natural.slice(5)], [[90, 333], [true, true, "running", 1]]);
    assert.ok(Number(natural[4]) > 300, "a place that the smaller picture cannot show");

    // The same state in a plain 800 × 600 browser is the picture Studio compares with.
    const plain = await people.newPage({ viewport: { width: 800, height: 600 } });
    await plain.goto(`${app.url}/login`);
    await plain.goto(`${app.url}/invoices?clean`);
    await plain.click("button");
    await plain.getByText("800 wide").waitFor();
    await plain.evaluate(() => { scrollTo(0, 240); document.querySelector("#list")!.scrollTop = 333; ownList().scrollTop = 9999; Object.assign(document.querySelector("#spinner")!.getAnimations()[0]!, { playbackRate: 0, currentTime: 0 }); });
    const [mine, theirs] = [await pixels(taken.png!), await pixels(await plain.screenshot())];
    assert.deepEqual(mine.info, theirs.info);
    assert.ok(mine.data.equals(theirs.data), "no scrollbar, no development badge, and nothing still moving");

    const second = await appWindow.newPage();
    await second.goto(`${app.url}/invoices?clean`);
    assert.match((await ask(person, wanted)).problem!, /more than one tab/, "never a guess about which screen");
    await second.close();

    assert.match((await ask(person, { ...wanted, width: 10 })).problem!, /can’t take/);

    // The person answers their app's questions, not the browser.
    let question: Dialog | undefined;
    page.once("dialog", (dialog) => { question = dialog; });
    const answered = page.evaluate(() => confirm("Delete it?"));
    assert.match((await ask(person, wanted)).problem!, /isn’t answering/);
    await question!.accept();
    assert.equal(await answered, true);
    assert.equal((await ask(person, wanted)).problem, undefined, "and then it carries on");

    await page.goto("about:blank");
    assert.match((await ask(person, wanted)).problem!, /Open your app in its window first/);

    // Another website can open the small window too. It hears nothing and cannot ask.
    const other = await people.newPage();
    await other.goto(stranger.url);
    assert.equal((await ask(other, wanted)).problem, "not running");
    await other.evaluate(([url, request]) => {
      const heard: unknown[] = [];
      Object.assign(window, { heard });
      addEventListener("message", (event) => heard.push(event.data));
      document.querySelector("button")!.onclick = () => {
        const popup = window.open(url as string)!;
        setInterval(() => popup.postMessage(request, "*"), 50);
      };
    }, [helperUrl, { ...wanted, project }] as const);
    await other.click("button");
    await other.waitForTimeout(700);
    assert.deepEqual(await other.evaluate(() => (window as unknown as { heard: unknown[] }).heard), []);

    const own = { Origin: helperUrl };
    const body = JSON.stringify({ ...wanted, project });
    const relay = await send("GET", "/");
    assert.match(String(relay.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
    for (const [what, status, ...call] of [
      ["no origin", 404, "POST", "/picture", {}, body],
      ["another website", 404, "POST", "/picture", { Origin: stranger.url }, body],
      ["another name for this computer", 403, "POST", "/picture", { ...own, Host: "rebound.test" }, body],
      ["another project", 409, "POST", "/picture", own, JSON.stringify({ ...wanted, project: "other" })],
      ["a huge request", 500, "POST", "/picture", own, " ".repeat(20_000)],
      ["a website that opens an address", 404, "POST", "/open", { ...own, "x-studio-helper": "1" }, "{}"],
      ["a website that looks for the helper", 404, "GET", "/status"],
      ["a file on this computer", 500, "POST", "/open", { "x-studio-helper": "1" }, JSON.stringify({ project, studio: studio.url, url: "file:///etc/passwd" })],
      ["another website as Studio", 500, "POST", "/open", { "x-studio-helper": "1" }, JSON.stringify({ project, studio: "http://elsewhere.test", url: app.url })],
    ] as Array<[string, number, string, string, Record<string, string>?, string?]>) {
      const answer = await send(...call as Parameters<typeof send>);
      assert.equal(answer.status, status, what);
      assert.equal(answer.headers["access-control-allow-origin"], undefined, what);
    }

    // Screens draw at other scales, and people zoom. The picture keeps the approved size, or says why it cannot.
    // 1117 is a height that a page at 125% reports as 1118.
    const tall = { ...wanted, width: 1728, height: 1117 };
    for (const [scale, zoom] of [[2, 0], [1.25, 0], [1, -1]] as const) {
      const folder = path.join(home, `scale${scale}${zoom}`);
      await mkdir(path.join(folder, "Default"), { recursive: true });
      await writeFile(path.join(folder, "Default", "Preferences"), JSON.stringify({ partition: { default_zoom_level: { x: zoom } } }));
      const context = await chromium.launchPersistentContext(folder, { executablePath, headless: true, viewport: null, args: [`--force-device-scale-factor=${scale}`] });
      const into = `${project}scale`;
      const scaled = await serve({ project: into, studio: studio.url }, async () => context);
      await scaled.open(`${app.url}/login`);
      const ratio = await context.pages()[0]!.evaluate(() => devicePixelRatio);
      assert.ok(Math.abs(ratio - (zoom ? 1 / 1.2 : scale)) < 0.01, `the window has scale ${ratio}`);
      const answer = await ask(person, tall, into);
      if (zoom) assert.match(answer.problem!, /zoom of your app’s window to 100%/);
      else {
        assert.equal(answer.problem, undefined, `scale ${scale}`);
        const { info } = await pixels(answer.png!);
        assert.deepEqual([info.width, info.height, answer.metadata!.dpr], [1728, 1117, 1]);
      }
      await context.close();
      await scaled.closed;
    }

    // Running the command again brings the same window up to date.
    assert.equal(await open(`${app.url}/invoices`), true);
    visits.length = 0;
    assert.equal(await open(`${app.url}/invoices`), true);
    assert.deepEqual(visits, ["/invoices"], "the same address reloads");
    assert.equal(appWindow.pages().length, 1);
    // A page that hangs is replaced.
    void appWindow.pages()[0]!.evaluate(() => { for (;;); }).catch(() => undefined);
    assert.equal(await open(`${app.url}/invoices`), true);
    assert.equal(appWindow.pages().length, 1);
    assert.equal((await ask(person, wanted)).problem, undefined, "and can be pictured again");

    app.close();
    assert.equal(await open(`${app.url}/invoices`), false);
    assert.match(logs.at(-1)!, /Start your app, then run this again/);
    assert.equal(logs.join().includes(app.url), false, "addresses stay out of the output");

    await appWindow.pages()[0]!.waitForURL(/^chrome-error:/);
    await appWindow.pages()[0]!.goto(studio.url);
    const last = ask(person, wanted);
    await person.waitForEvent("popup");
    await appWindow.pages()[0]!.close();
    await helper.closed;
    assert.equal((await last).problem, "not running", "closing the window while it is being pictured");
    assert.equal((await ask(person, wanted)).problem, "not running");
  } finally {
    await Promise.allSettled([appWindow.close(), people.close()]);
    for (const server of [app, studio, stranger]) server.close();
  }
}

async function main() {
  const home = await mkdtemp(path.join(tmpdir(), "studio-helper-proof-"));
  try {
    await commands(home);
    if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
      console.log("Helper commands and package passed. Skipping the browser checks (screenshots are off).");
      return;
    }
    await browserProof(home);
    console.log("Helper proof passed. Pictures match a plain browser, and only Studio can ask for one.");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
