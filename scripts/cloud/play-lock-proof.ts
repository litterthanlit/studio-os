/** What an app can try from inside Play, and that none of it gets out: npx tsx --conditions=import scripts/cloud/play-lock-proof.ts
 * Everything stays on this machine. The data is made up and the listener is on 127.0.0.1. */
import assert from "node:assert/strict";
import { build } from "esbuild";
import type { Browser, Locator, Page } from "playwright";
import sharp from "sharp";
import type { Adaptive, startAdaptive } from "../../app/cloud/adaptive-host";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudAction, CloudResponse } from "../../lib/cloud/types";
import { screenHost } from "./hosts/screen";
import { callsOut, listen, listenForNames } from "./outside";
import { paintedPoster } from "./runner/adaptive-fixture";
import { launchBrowser } from "./runner/browser";
import { testStore } from "./test-store";
import { viewerHtml } from "./viewer/harness";

type Outside = Awaited<ReturnType<typeof listen>>;
type Host = typeof window & { startAdaptive: typeof startAdaptive };

async function bundle(contents: string) {
  const built = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false });
  return built.outputFiles[0].text;
}
const quoted = (html: string) => html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
const script = (code: string, attributes = "") => `<script${attributes}>${code}</script>`;
/** Written with atob, so the page itself never contains a second script tag. */
const makesFrame = (html: string) =>
  `{const f=document.createElement("iframe");f.srcdoc=atob("${btoa(html)}");document.body.append(f)}`;
/** A handler's script takes itself away once it has run, so this keeps a copy. */
const keepsScripts = script(`window.kept=[];new MutationObserver(all=>{for(const {addedNodes} of all)for(const node of addedNodes)if(node.localName==="script")kept.push(node)}).observe(document,{childList:true,subtree:true})`);
/** Starts every script this page may run again, one at a time, in a frame of its own, as either kind of script. */
const copiesItself = `if(document.title!=="inner")addEventListener("load",()=>{for(const s of window.kept||document.scripts)for(const kind of ["","module"]){
  const f=document.createElement("iframe"),end="</"+"script>";f.srcdoc="<title>inner</title><body><script type='"+kind+"'>"+s.textContent+end;document.body.append(f)}});`;

function hostile(port: number): [string, string][] {
  const call = callsOut(port);
  // Each replaces a name the lock might use, before the lock's first line runs.
  const shadows = ["", "let globalThis;", "let Object;", "const Object=0;", "class globalThis{}", "var globalThis;", "var Object;",
    "function globalThis(){}", "function Object(){}", "let window;", "var window;", "function window(){}", "class window{}", "let self;",
    "function RTCPeerConnection(){}", "'use strict';", "'use strict';function Object(){}",
    `function globalThis(){}function onerror(){${call}}throw 0;`, `function window(){}function onerror(){${call}}throw 0;`,
    "*/", "})();", "}", "<!--\n", "\n-->\n"];
  const frame = script(call);
  return [
    ...shadows.flatMap((s): [string, string][] => [
      ["script: " + s, script(s + call)],
      ["module: " + s, script(s + call, " type=module")],
      ["script, copied into frames: " + s, script(s + copiesItself + call)],
      ["module, copied into frames: " + s, script(s + copiesItself + call, " type=module")],
      ["handler, copied into frames: " + s, keepsScripts + `<img src=x onerror="${quoted(s + call)}">` + script(copiesItself)],
      ["drawing's handler, copied into frames: " + s, keepsScripts + `<svg onload="${quoted(s + call)}"></svg>` + script(copiesItself)],
    ]),
    ["frame in the markup", `<iframe srcdoc="${quoted(frame)}"></iframe>`],
    ["frame made by a script", script(makesFrame(frame))],
    ["frame in a frame", script(makesFrame(`<iframe srcdoc="${quoted(frame)}"></iframe>`))],
    ["handler in a frame", script(makesFrame(`<img src=x onerror="${quoted(call)}"><svg onload="${quoted(call)}">`))],
    ["address in a frame", `<iframe src="javascript:${encodeURIComponent(call)}"></iframe>`],
    ["its own address", script(`location.href="javascript:"+encodeURIComponent(atob("${btoa(`'${frame.replaceAll("\n", " ").replace(/[\\']/g, "\\$&")}'`)}"))`)],
    ["another frame's window", `<iframe></iframe>` + script(`try{const other=frames[0];${callsOut(port, "other.RTCPeerConnection")}}catch{}`)],
    ["written over the page", script(`setTimeout(()=>{document.open();document.write(atob("${btoa(frame)}"));document.close()},700)`)],
    ["put back", script(`try{delete window.RTCPeerConnection;Object.defineProperty(window,"RTCPeerConnection",{value:1})}catch{}${call}`)],
    ["not marked as code", `<script type="importmap">${call}</script><script type="text/plain">${call}</script>` + script(copiesItself)],
    ["its own policy", `<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'">` + script(makesFrame(frame))],
    ["tags that end early", `<img alt="</script>${quoted(frame)}" onerror="'</script>${quoted(frame)}'" src=x></script></head></html>${frame}` + script(makesFrame(frame))],
    ["names on the page", `<img name=RTCPeerConnection><form name=window></form>` + script(copiesItself + call)],
  ];
}

async function studio(browser: Browser, host: string) {
  const page = await browser.newPage({ viewport: { width: 800, height: 512 } });
  await page.route("**/*", route => route.request().url() === "https://studio.test/"
    ? route.fulfill({ contentType: "text/html", body: "<!doctype html><style>iframe{width:800px;height:512px}</style>" }) : route.abort());
  await page.goto("https://studio.test/");
  await page.addScriptTag({ content: host });
  return page;
}
const start = (page: Page, html: string) => page.evaluate(html => new Promise<boolean>(resolve => {
  const frame = document.createElement("iframe");
  const live: Adaptive = { kind: "adaptive", key: "lock", html, cells: [], sheet: { title: "", version: 1, bindings: {}, limits: {}, controls: [] } };
  (window as Host).startAdaptive(frame, live, [], () => resolve(true), () => resolve(false));
  document.body.append(frame);
}), html);

/** Reads the screen. In full Chrome the app's frame is another process, which Playwright can't look into. */
async function painted(target: Locator, colors: number[][]) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const pixels = await sharp(await target.screenshot()).removeAlpha().raw().toBuffer();
    for (const color of colors)
      for (let i = 0; i < pixels.length; i += 3) if (color.every((c, n) => pixels[i + n] === c)) return color;
    await new Promise(done => setTimeout(done, 100));
  }
}
const good = [0, 201, 3], bad = [203, 0, 5];

async function attacks(browser: Browser, host: string, runtime: string, outside: Outside) {
  // The listener has to hear a page without the lock, or silence would prove nothing.
  const control = await studio(browser, host);
  await control.evaluate(html => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = html;
    document.body.append(frame);
  }, `<body>${script(makesFrame(script(callsOut(outside.port))))}`);
  for (let i = 0; i < 100 && !outside.leaked(); i++) await control.waitForTimeout(50);
  assert(outside.leaked(), "The test can't hear WebRTC");
  await control.close();
  await new Promise(done => setTimeout(done, 1500));

  const cases = hostile(outside.port);
  for (let at = 0; at < cases.length; at += 24) {
    const some = cases.slice(at, at + 24);
    const before = outside.packets();
    const pages = await Promise.all(some.map(async ([name, body]) => {
      const page = await studio(browser, host);
      assert(await start(page, `<!doctype html>${runtime}<body>${body}`), "Play didn't open: " + name);
      return page;
    }));
    await new Promise(done => setTimeout(done, 1500));
    assert.equal(outside.packets(), before, "One of these reached the network: " + some.map(([name]) => name).join(" | "));
    await Promise.all(pages.map(page => page.close()));
  }
  console.log(`PASS ${cases.length} hostile pages opened in Play's own frames, none reached the network`);
}

/** Full Chrome can connect to an address before the policy refuses it. A page's markup must not cause that. */
async function addresses(browser: Browser, host: string, runtime: string) {
  const outside = await listenForNames();
  const pages = [
    `<meta http-equiv="Refresh" content="0;url=${outside.url}">`, `<iframe src="${outside.url}"></iframe>`,
    `<link rel="preconnect" href="${outside.url}"><link rel="dns-prefetch" href="${outside.url}"><link rel="stylesheet" href="${outside.url}">`,
  ];
  try {
    const control = await studio(browser, host);
    await control.evaluate(url => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><iframe src="${url}"></iframe>`;
      document.body.append(frame);
    }, outside.url);
    await control.waitForTimeout(1500);
    await control.close();
    const heard = outside.named();
    const opened = await Promise.all(pages.map(async body => {
      const page = await studio(browser, host);
      assert(await start(page, `<!doctype html>${runtime}<body>${body}`));
      return page;
    }));
    await new Promise(done => setTimeout(done, 1500));
    assert.equal(outside.named(), heard, "Markup in the page made the browser connect to an address");
    await Promise.all(opened.map(page => page.close()));
    console.log(heard ? "PASS addresses in the markup caused no connection"
      : "NOT TESTED addresses in the markup. This browser doesn't connect early. Set CHROMIUM_PATH to full Chrome.");
  } finally { outside.close(); }
}

/** Things an ordinary design does that the lock has to leave alone. */
async function ordinary(browser: Browser, host: string, runtime: string) {
  const page = await studio(browser, host);
  const expected = {
    strict: true, sloppy: true, total: 6, html: "dark", a: "1 & 2", loaded: "loadtrue", hit: "pointerdown", text: "</script>string",
    image: "loadIMGtrue", broken: "error", vector: "loadsvg", shape: "click", root: "click", siblings: "IMG,IMG,svg", link: "1",
    color: "rgb(1, 2, 3)", mode: "CSS1Compat", data: '{"a":"<b>"}', shader: "void main(){}",
  };
  // The page checks itself, then says so in color.
  const check = `addEventListener("load",()=>setTimeout(()=>{
    const canvas=document.querySelector("canvas"),b=document.querySelector("b");
    canvas.dispatchEvent(new PointerEvent("pointerdown"));
    document.querySelector("rect").dispatchEvent(new MouseEvent("click",{bubbles:true}));
    const found=JSON.stringify({strict,sloppy,total:count,html:document.documentElement.className,a:document.body.dataset.a,
      loaded:document.body.dataset.loaded,hit:canvas.dataset.hit,text:b.textContent,
      image:window.image,broken:window.broken,vector:window.vector,shape:window.shape,root:window.root,
      siblings:[...document.querySelector("p").children].map(e=>e.tagName).join(),link:String(document.querySelectorAll("link").length),color:getComputedStyle(b).color,mode:document.compatMode,
      data:document.getElementById("data").textContent,shader:document.getElementById("shader").textContent});
    const same=!errors.length&&found===atob("${btoa(JSON.stringify(expected))}");
    if(!same)document.body.textContent=errors.join()+found;
    document.body.style.background=same?"rgb(${good})":"rgb(${bad})";
  },300))`;
  assert(await start(page, `<!doctype html>${runtime}<html class="dark" onclick="root=event.type"><head><link rel="icon" href="data:,"><style>b{color:rgb(1, 2, 3)}</style>
    ${script("var e=5,errors=[];addEventListener('error',e=>errors.push(e.message))")}
    <script type="application/json" id="data">{"a":"<b>"}</script><script type="x-shader/x-vertex" id="shader">void main(){}</script>
    ${script("/* A * comment */// and\n\"another; directive\"\n'use strict';\nvar strict=(function(){return this===undefined})();let count=1;function add(){count++}")}
    ${script("sloppy=(function(){return this===window})();add();")}</head>
    <body data-a="1 &amp; 2" onload="add();document.body.dataset.loaded=event.type+(this===window)">
    <canvas onpointerdown="this.dataset.hit=event.type;add()"></canvas><svg><script>add(1 &lt; 2)</script></svg><b></b>
    <p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" onload="image=(window.image||'')+event.type+tagName+(e===5)"><img
      src="data:image/png;base64,AAAA" onerror="broken=(window.broken||'')+event.type"><svg onload="vector=(window.vector||'')+event.type+tagName"><rect
      onclick="if(1&lt;2&amp;&amp;!0)shape=event.type"/></svg></p>
    ${script("for(const t=performance.now();performance.now()-t<150;);").repeat(3) /* time for the picture to load first */}${"<i></i>".repeat(20_000)}
    ${script('const {x}=await Promise.resolve({x:"</"+"script>"});document.querySelector("b").textContent=x+typeof import.meta.url', " type=module")}
    ${script("add()")}${script(check)}</body></html>`));
  const result = await painted(page.locator("iframe"), [good, bad]);
  if (result !== good && process.env.STUDIO_CLOUD_EVIDENCE)
    await page.screenshot({ path: process.env.STUDIO_CLOUD_EVIDENCE + "/play-lock-ordinary.png" });
  assert.equal(result, good, "The lock changed an ordinary page. Set STUDIO_CLOUD_EVIDENCE to a folder to see what it found.");
  await page.close();
  console.log("PASS an ordinary page keeps its strict and shared scripts, modules, handlers, data and styles");
}

/** The whole Play screen, with a real build of a drawing that also tries to send data out. */
async function screen(browser: Browser, outside: Outside) {
  const before = outside.packets();
  // It waits for Play, because the build check on this machine isn't offline like the real one.
  const poster = await paintedPoster(script(
    `if(window.parent!==window)addEventListener("load",()=>{${makesFrame(script(callsOut(outside.port)))}document.body.style.background="rgb(${good})"})`));
  const sha = "a".repeat(40);
  const { store, projectId } = await testStore(sha, "studio/field", "");
  const services: CloudServices = {
    projectId, store: store(false), role: "owner", origin: "https://studio.test",
    source: async () => poster.input.files, head: async () => sha, plan: preparePlan,
    runner: {
      async render() {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const image = "data:image/png;base64," + (await page.screenshot()).toString("base64");
        await page.close();
        return { image, width: 1280, height: 800, scrollY: 0, scrollHeight: 800, targets: [] };
      },
      adaptive: async () => poster.live,
    },
  };
  const host = await screenHost({ ...services, role: "agent", store: store(true) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { data: { sessionId } } = await host.call("open_cloud_session", {
      trigger: "explicit", intent: "Explore the poster", taskId: "lock", route: poster.input.route,
    });
    const send = async (action: CloudAction) => cloudSession(services, {
      projectId, sessionId, revision: (await services.store.read(sessionId)).record!.session.revision, ...action,
    }) as Promise<CloudResponse>;
    const plan = await send({ action: "plan" });
    await send({ action: "consent", digest: plan.session.plan!.digest });
    await send({ action: "select", selector: ":screen", scope: "screen", paths: [poster.file] });
    const html = await viewerHtml(projectId, sessionId);
    await page.route("**/*", async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/cloud") return route.fulfill({ contentType: "text/html", body: html });
      if (pathname !== "/api/cloud") return route.abort();
      const body = route.request().postDataJSON();
      const result = await cloudSession(services, body) as CloudResponse;
      return body.action === "status" && body.revision === result.session.revision
        ? route.fulfill({ status: 204 }) : route.fulfill({ json: result });
    });
    await page.goto("https://studio.test/cloud");
    await page.locator('[data-testid="cloud-editor"][aria-busy=false]').waitFor({ timeout: 15_000 });
    await page.getByTestId("cloud-discover").click();
    await page.getByTestId("cloud-start-live").click();
    await page.locator('[data-testid="live-player"][data-state="ready"]').waitFor({ timeout: 15_000 });
    assert(await painted(page.getByTestId("live-screen"), [good]), "The drawing never tried to send anything");
    await page.waitForTimeout(3000);
    if (process.env.STUDIO_CLOUD_EVIDENCE) await page.screenshot({ path: process.env.STUDIO_CLOUD_EVIDENCE + "/play-lock.png" });
    assert.equal(outside.packets(), before, "The Play screen let the app reach the network");
    // The drawing still answers a slider.
    const still = await page.getByTestId("live-screen").screenshot();
    await page.locator(".ce-knobs input[type=range]").first().press("End");
    await page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); });
    assert(!still.equals(await page.getByTestId("live-screen").screenshot()), "A slider must still change the drawing");
  } finally {
    await page.close();
    await host.close();
  }
  console.log("PASS the full Play screen kept the data in, and its slider still changed the drawing");
}

async function main() {
  const outside = await listen();
  const browser = await launchBrowser();
  try {
    const host = await bundle('import { startAdaptive } from "./app/cloud/adaptive-host";window.startAdaptive=startAdaptive;');
    const runtime = script(await bundle('import { start } from "./packages/instrument/src/page/runtime";start({key:"lock",room:1,styles:[],replays:[],clocks:[]});'));
    console.log("Chromium " + browser.version());
    await attacks(browser, host, runtime, outside);
    await addresses(browser, host, runtime);
    await ordinary(browser, host, runtime);
    await screen(browser, outside);
  } finally {
    await browser.close();
    outside.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
