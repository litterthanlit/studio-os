/** Real locked-down Chromium opens each fixture the way the owner's viewer does. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { blankBelow, checkBuild, drawnPixels } from "../../lib/cloud/built/check";

const build = (files: Record<string, string>) =>
  Object.entries(files).map(([path, value]) => ({ path, data: Buffer.from(value).toString("base64") }));
const text = "<h1>Send money</h1>";

async function proof() {
  // The exact pixels GitHub's Chrome left for one white heading on white.
  const fringe = new Uint8Array(390 * 844 * 3).fill(255);
  [[253, 253], [253, 253], [253, 253], [253, 253], [253, 253], [253, 253], [248, 248], [248, 248], [238, 246], [235, 244]]
    .forEach(([r, g], i) => fringe.set([r, g], i * 3));
  assert.ok(drawnPixels(fringe) < blankBelow);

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
    ["one short word", { "index.html": '<meta name="viewport" content="width=device-width"><p>Hi' }, {}],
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
      console.log(`PASS · ${name} (${Date.now() - start} ms, ${result.drawn ?? "no"} pixels drawn)`);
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
