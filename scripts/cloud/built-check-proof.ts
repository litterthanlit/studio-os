/** Real locked-down Chromium opens each fixture the way the owner's viewer does. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { checkBuild } from "../../lib/cloud/built/check";

const build = (files: Record<string, string>) =>
  Object.entries(files).map(([path, value]) => ({ path, data: Buffer.from(value).toString("base64") }));
const text = "<h1>Send money</h1>";

async function diagnose() {
  const { launchRenderBrowser } = await import("../../lib/render/browser");
  const { default: sharp } = await import("sharp");
  const browser = await launchRenderBrowser();
  console.log("DIAG", await browser.version());
  const h1 = '<h1 style="color:#fff;background:#fff">Hidden</h1>';
  const wrap = (body: string) => `<style>*{margin:0}iframe{display:block;width:100vw;height:100vh;border:0;background:#fff}</style><iframe sandbox="allow-scripts" srcdoc='${body}'></iframe>`;
  for (const [name, html, mobile] of [["frame", wrap(h1), true], ["top", h1, true], ["desktop", wrap(h1), false], ["no-bg", wrap('<h1 style="color:#fff">Hidden</h1>'), true],
    ["div", wrap('<div style="color:#fff;background:#fff">Hidden</div>'), true], ["no-text", wrap('<h1 style="background:#fff;height:40px"></h1>'), true], ["visibility", wrap('<h1 style="visibility:hidden">Hidden</h1>'), true]] as const) {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: mobile, hasTouch: mobile });
    await page.setContent(html);
    await new Promise(resolve => setTimeout(resolve, 900));
    const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const colors = new Map<string, number>(); let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let i = 0; i < data.length; i += info.channels) {
      const c = [data[i], data[i + 1], data[i + 2]].join(",");
      if (c === "255,255,255") continue;
      colors.set(c, (colors.get(c) ?? 0) + 1);
      const x = i / info.channels % info.width, y = Math.floor(i / info.channels / info.width);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    console.log("DIAG", name, "box", x1 < 0 ? "none" : [x0, y0, x1, y1].join(","), JSON.stringify([...colors].sort((a, b) => b[1] - a[1]).slice(0, 8)));
    await page.close();
  }
  await browser.close();
}

async function proof() {
  await diagnose();
  let hits = 0;
  const outside = http.createServer((_, res) => { hits++; res.end("window.reached = true"); });
  await new Promise<void>(resolve => outside.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/cdn.js`;
  const cases: [string, Record<string, string>, { problems?: (string | RegExp)[]; notes?: RegExp; omitted?: string[] }][] = [
    ["a complete page", {
      "index.html": `<link rel="stylesheet" href="a/site.css"><script type="module" src="a/main.js"></script>${text}<a href="#plans">Plans</a><p id="plans">Plans</p>`,
      "a/site.css": 'h1 { background: url("mark.svg") }',
      "a/mark.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
      "a/main.js": 'import "./part.js"; localStorage.setItem("seen", "1"); document.body.insertAdjacentHTML("beforeend", "<img src=a/mark.svg>")',
      "a/part.js": "export {}",
    }, {}],
    ["missing script, style and image", {
      "index.html": `<link rel="stylesheet" href="site.css"><script src="/app.js"></script>${text}<img src="photo.png">`,
    }, { problems: [/^app\.js is missing/, /^photo\.png is missing/, /^site\.css is missing/] }],
    ["a script Studio leaves out", { "index.html": `${text}<script type="module" src="src/main.js"></script>` },
      { omitted: ["src/main.js", "LICENSE"], problems: [/^src\/main\.js was left out because of its name or folder/] }],
    ["an import Studio leaves out", { "index.html": `${text}<script type="module" src="app.js"></script>`, "app.js": 'import "./config.js"' },
      { omitted: ["config.js"], problems: [/^config\.js was left out/] }],
    ["a script from a CDN", { "index.html": `${text}<script src="${url}"></script>` },
      { problems: [`Blocked from outside the build: ${url}. Include it in the build folder.`] }],
    ["a failing script", { "index.html": `${text}<script src="app.js"></script>`, "app.js": "missingFunction()" },
      { problems: [/^A script failed: .*missingFunction is not defined/] }],
    ["a rejected promise", { "index.html": `${text}<script>Promise.reject(new Error("no rates"))</script>` },
      { problems: ["A script failed: no rates"] }],
    ["a file only a script's stylesheet uses", { "mark.svg": "<svg/>",
      "index.html": `${text}<script>const s = document.createElement("style"); s.textContent = "h1{background:url(mark.svg)}"; document.head.append(s)</script>` },
      { problems: [/^mark\.svg is in the build, but/] }],
    ["an empty page", { "index.html": '<div id="root"></div>' }, { problems: ["The page is blank on a phone."] }],
    ["white text on white", { "index.html": '<h1 style="color:#fff;background:#fff">Hidden</h1>' }, { problems: ["The page is blank on a phone."] }],
    ["pale grey text on white", { "index.html": '<h1 style="color:#ddd;background:#fff">Pale</h1>' }, {}],
    ["a page that never finishes", { "index.html": `${text}<script>for (;;);</script>` },
      { problems: ["The page did not finish loading within 10 seconds."] }],
    ["a second page", { "index.html": `${text}<a href="about.html">About</a><a href="https://example.com/">Elsewhere</a>` },
      { notes: /^Links to other pages do nothing in the preview: about\.html$/ }],
    ["a page that posts to its parent", { "index.html": `${text}<script>parent.postMessage({ kind: "hello" }, "*"); parent.postMessage(null, "*")</script>` }, {}],
  ];
  try {
    for (const [name, files, { problems = [], notes, omitted }] of cases) {
      const start = Date.now();
      const result = await checkBuild(build(files), omitted);
      assert.ok(result, name + ": the browser must open");
      const found = [...result.problems].sort(), message = name + ": " + JSON.stringify(result);
      assert.equal(found.length, problems.length, message);
      problems.forEach((want, i) => typeof want === "string" ? assert.equal(found[i], want, message) : assert.match(found[i], want, message));
      if (notes) assert.match(result.notes.join("\n"), notes, message); else assert.deepEqual(result.notes, [], message);
      console.log(`PASS · ${name} (${Date.now() - start} ms)`);
    }
    assert.equal(hits, 0, "the page must never reach the network");

    const page = build({ "index.html": text });
    const together = await Promise.all([checkBuild(page), checkBuild(page), checkBuild(page)]);
    assert.ok(together.every(result => result?.problems.length === 0));
    assert.equal(await checkBuild(page, [], 1), undefined);
    assert.deepEqual((await checkBuild(page))?.problems, []);
    console.log("PASS · parallel calls queue, a missed deadline says nothing about the page, and the next call still works");
  } finally { outside.close(); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
