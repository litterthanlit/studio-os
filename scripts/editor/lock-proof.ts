/** What a hostile build can put in a component's page, and that none of it gets out: npx tsx scripts/editor/lock-proof.ts */
import assert from "node:assert/strict";
import { laterScript, writePage, type PageParts } from "../../lib/editor/lock";
import { launchBrowser } from "../cloud/runner/browser";
import { callsOut, CLONE, listen } from "./outside";

async function main() {
  const outside = await listen();
  const call = callsOut(outside.port), quiet = call.replaceAll('"', "`");
  const own = "globalThis.__studio={scope:[window,window,window,location,history],add:(name,needs,run)=>run({},{},()=>{},...__studio.scope)};";
  const plain: PageParts = { html: "", body: "", styles: [], runtime: own, scripts: [], main: "" };
  const inner = (code: string) => `<iframe srcdoc='<script>${code}</script>'></iframe>`;
  const sendLater = (script: string) => `const it=document.createElement("script");it.textContent=${JSON.stringify(script)};document.head.append(it)`;

  // Each of these once ran beside the line that takes WebRTC away, and replaced what that line uses.
  const shadows = ["", "let globalThis;", "let Object;", "const Object=0;", "class globalThis{}", "var globalThis;", "var Object;",
    "function globalThis(){}", "function Object(){}", "function globalThis(){}function onerror(){" + call + "}throw 0;", "async function Object(){}"];
  // And each of these tries to leave the function it is in now.
  const closers = ["})();let globalThis;", "})();function Object(){}(function(){", "})();function globalThis(){}(function(){", "})();function globalThis(){}(async function(){", "}(),function(){", "}catch{}let globalThis;try{", "}});let Object;(()=>{{",
    "`})();let Object;`;", "/*", "//", "<!--\n", "\n-->})();let Object;(function(){\n", "if(0){a<!--{\n}\n})();let Object;(function(){{\n", "</script><script>", "return;"];
  // A piece sent later sits two functions further in.
  const deeper = closers.filter((s) => s.startsWith("})();")).map((s) => `})()});${s}(function(){__studio.add("x.js",[],function(){(function(){`);
  const cases: [string, Partial<PageParts>, string?][] = [
    ...deeper.map((s): [string, Partial<PageParts>, string] => ["piece sent later: " + s, {}, s + call]),
    ...[...shadows, ...closers].flatMap((s): [string, Partial<PageParts>, string?][] => [
      ["main: " + s, { main: s + call }], ["main, in a frame of its own: " + s, { main: s + CLONE + call }],
      ["app script: " + s, { scripts: [s + call] }], ["runtime: " + s, { runtime: s + call }], ["piece sent later: " + s, {}, s + call],
    ]),
    ...["", "function globalThis(){}", "let Object;"].flatMap((s): [string, Partial<PageParts>][] => [
      ["style: " + s, { styles: [`</style>${inner(s + quiet)}`, `</STYLE ><script>${s}${call}</script>`] }],
      ["attributes: " + s, { html: `>${inner(s + quiet)}`, body: ` a="">${inner(s + quiet)} onload="${s}${quiet}"` }],
      ["written later: " + s, { main: `document.body.innerHTML=${JSON.stringify(inner(s + quiet))}` }],
    ]),
    ["another frame's window", { main: `const f=document.createElement("iframe");document.body.append(f);window.RTCPeerConnection=f.contentWindow.RTCPeerConnection;${call}` }],
    ["put back", { main: `delete window.RTCPeerConnection;Object.defineProperty(window,"RTCPeerConnection",{value:1})` }],
  ];

  const browser = await launchBrowser();
  try {
    const open = async (html: string) => {
      const page = await browser.newPage();
      await page.route("https://studio.invalid/", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><iframe sandbox="allow-scripts"></iframe>' }));
      await page.goto("https://studio.invalid/");
      await page.evaluate((it) => { document.querySelector("iframe")!.srcdoc = it; }, html);
      return page;
    };
    // The listener has to hear a page without these protections, or silence would prove nothing.
    const control = await open(`<body><script>${call}</script>`);
    for (let i = 0; i < 100 && !outside.heard(); i++) await control.waitForTimeout(50);
    assert.ok(outside.heard(), "The test can't hear WebRTC");
    await control.waitForTimeout(1500);
    await control.close();

    let refused = 0;
    for (let at = 0; at < cases.length; at += 12) {
      const before = outside.heard();
      const some = cases.slice(at, at + 12).flatMap(([name, parts, sent]) => {
        const script = sent === undefined ? undefined : laterScript({ name: "sent.js", needs: [], code: sent });
        try {
          if (sent !== undefined && !script) throw new Error("This piece can't run safely.");
          return [[name, writePage({ ...plain, ...parts, ...(script ? { main: sendLater(script) } : {}) }, script ? [{ name: "sent.js", needs: [], script }] : [])] as const];
        } catch {
          refused++;
          return [];
        }
      });
      const pages = await Promise.all(some.map(([, html]) => open(html)));
      await new Promise((done) => setTimeout(done, 1500));
      assert.equal(outside.heard(), before, `One of these reached the network: ${some.map(([name]) => name).join(" | ")}`);
      await Promise.all(pages.map((page) => page.close()));
    }

    // An ordinary app still works: its theme script, names shared between scripts, awaiting at the top, markup it writes itself,
    // and a piece of its code that arrives later.
    const late = { name: "late.js", needs: [], script: laterScript({ name: "late.js", needs: [], code: "document.documentElement.dataset.sent=[typeof RTCPeerConnection,self===window]" })! };
    const page = await open(writePage({
      html: ' class="dark" data-a=1', body: " id='it'", styles: ["b{color:rgb(1, 2, 3)}"], runtime: own + "var Mine=1;window.first=Mine",
      scripts: ["var dataLayer=[];function gtag(){dataLayer.push(arguments)}", "gtag('a');theme = 'night'", "not js", "document.body.dataset.late='yes'"],
      main: `const { x } = await Promise.resolve({ x: "ok" });function globalThis(){}document.getElementById("root").innerHTML="<b>"+[x,first,dataLayer.length,theme,"</script>".length,"<!--".length,typeof RTCPeerConnection].join()+"</b>";${sendLater(late.script)}`,
    }, [late]));
    const frame = page.frameLocator("iframe");
    assert.equal(await frame.locator("b").innerText({ timeout: 5000 }), "ok,1,1,night,9,4,undefined");
    assert.equal(await frame.locator("b").evaluate((el) => getComputedStyle(el).color), "rgb(1, 2, 3)");
    assert.deepEqual(await frame.locator("html").evaluate((el) => [el.className, el.dataset.a, document.body.id, document.body.dataset.late, el.dataset.sent]), ["dark", "1", "it", "yes", "undefined,true"]);
    console.log(`PASS · ${cases.length} hostile pages, none reached the network · ${refused} refused before they were shown · an ordinary app still runs`);
  } finally {
    await browser.close();
    outside.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
