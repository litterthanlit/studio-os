import assert from "node:assert/strict";
import { build } from "esbuild";
import type { Browser } from "playwright";
import { layoutLive } from "../../lib/cloud/layout-live/extract.mjs";
import { layoutOptionForSource, validateLayoutLive, type LayoutLive } from "../../lib/cloud/layout-live/validate";
import type { CloudOption, CloudValue } from "../../lib/cloud/types";
import { launchBrowser } from "./runner/browser";

async function mountMirror(browser: Browser, layout: LayoutLive, initial: CloudValue[]) {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { LiveLayout } from "./lib/cloud/layout-live/LiveLayout";
        const root = createRoot(document.querySelector("main"));
        window.mount = (layout, initial) => {
          window.adjust = values => root.render(<LiveLayout layout={layout} values={values}
            onReady={ok => { document.body.dataset.ready = String(ok); }} />);
          window.adjust(initial);
        };`,
      resolveDir: process.cwd(), loader: "tsx",
    },
    define: { "process.env.NODE_ENV": '"production"' },
    write: false, jsx: "automatic", bundle: true, minify: true,
  });
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0}main{position:relative;width:1280px;height:800px}</style>
    <main></main><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script>`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests: string[] = [];
  const failures: string[] = [];
  page.on("pageerror", e => failures.push(e.message));
  await page.route("**/*", route => {
    if (route.request().url() === "http://studio.invalid/")
      return route.fulfill({ contentType: "text/html", body: html });
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto("http://studio.invalid");
  await page.evaluate(([layout, values]) => {
    (window as unknown as {mount: (layout: LayoutLive, initial: CloudValue[]) => void}).mount(layout, values);
  }, [layout, initial] as const);
  await page.waitForFunction(() => !!document.body.dataset.ready, undefined, { timeout: 10000 });
  const close = async () => {
    await page.close();
    assert.deepEqual(requests, [], "the mirror made no requests");
    assert.deepEqual(failures, [], "no client exceptions");
  };
  return { page, failures, close };
}

export async function openMirror(browser: Browser, layout: LayoutLive, initial: CloudValue[]) {
  const { page, failures, close } = await mountMirror(browser, layout, initial);
  assert.equal(await page.locator("body").getAttribute("data-ready"), "true", failures.join(", "));
  const frame = page.frames()[1];
  assert(frame, "opaque trusted controller mounted");
  const adjust = (values: CloudValue[]) => page.evaluate(values => {
    (window as unknown as {adjust: (values: CloudValue[]) => void}).adjust(values);
  }, values);
  return { page, frame, adjust, close };
}

async function example(browser: Browser) {
  const option: CloudOption = {
    id: "initial", title: "Headline", summary: "Adjust text, spacing and column width",
    controls: [
      ...["spacing", "width", "title"].map((id, i) => ({
        id, label: id, min: 8, max: 640, step: 1, unit: "px" as const, value: [12, 340, 24][i],
      })),
      { id: "count", label: "Columns", min: 1, max: 4, step: 1, unit: "number", value: 1 },
    ],
    edits: [
      { path: "style.css", find: "8px", replace: "{{spacing}}px" },
      { path: "style.css", find: ".stack { width: 320px }", replace: ".stack { width: {{width}}px }" },
      { path: "index.html", find: "<h1>", replace: '<h1 id="heading" style="font-size:{{title}}px">' },
      { path: "style.css", find: "1fr", replace: "repeat({{count}},minmax(0,1fr))" },
    ],
  };
  const css = `:root { --space: 12px; }
    @media(min-width: 800px) { .stack { width: 340px } }
    .stack { display: grid; gap:var(--space); }
    [data-observer][data-density="compact"] { color:rgb(24 27 30) }
    [data-density=compact] .palette { display:grid;grid-template-columns:repeat(1,minmax(0,1fr)) }
    body{margin:0} h1{line-height:1;margin:0}
    p{margin:0; background-image:url('https://static.invalid/image.png')}
    article{height:2200px}`;
  const html = `<!doctype html><head><meta charset="utf-8"><style>${css}</style>
    <link rel="stylesheet" href="https://unavailable.invalid/blocked.css"></head>
    <body><article><section class="stack" data-observer="SAMPLE_OBSERVER" data-density="compact">
      <h1 id="heading" style="font-size:24px">Hello world, hello world</h1>
      <p>Two</p>
      <div class="palette"><i>A</i><i>B</i><i>C</i></div>
      <button onclick="void 0">Three</button>
    </section>
    <form action="https://unavailable.invalid/submit"><input type="password" value="SAMPLE_PASSWORD">
      <textarea>SAMPLE_TEXT</textarea><input type="hidden" name="key" value="SAMPLE_KEY"></form>
    <a href="https://unavailable.invalid/page">link</a><div hidden>SAMPLE_HIDDEN</div>
    <img height="2" width="2" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
    <script>document.body.dataset.hydrated="SAMPLE_CODE"</script></article>`;
  const checked = layoutOptionForSource({ "index.html": Buffer.from(html), "style.css": Buffer.from(css) }, option);
  const source = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await source.route("**/*", r => r.abort());
  await source.setContent(html);
  const raw = await layoutLive(source, checked);
  const layout = validateLayoutLive(raw, checked);
  assert(layout, "valid reflow packet");
  assert.deepEqual(layout.ids.sort(), ["count", "spacing", "title", "width"]);
  assert.doesNotMatch(JSON.stringify(layout), /SAMPLE_|\.invalid|onclick|<script|https?:/);
  const bad = (fields: object) => assert.equal(validateLayoutLive({ ...raw, ...fields }, checked), null);
  bad({ extra: "unreviewed" });
  bad({ nodes: [...raw.nodes, [1, "script", {}]] });
  bad({ nodes: [...raw.nodes, [1, "button", { onclick: "void 0" }]] });
  bad({ nodes: [...raw.nodes, [1, "span", { "data-observer": "SAMPLE_OBSERVER" }]] });
  bad({ nodes: [...raw.nodes, [1, "img", { src: "https://example.invalid/" }]] });
  bad({ styles: ["@import 'https://example.invalid/foo.css';"] });
  bad({ nodes: [...raw.nodes, [1, "#", "x".repeat(2400000)]] });
  bad({ scrollY: -10 });
  bad({ locations: [[1],[1],[1]] });
  const initial = option.controls.map(({ id, value }) => ({ id, value }));
  const { page, frame, adjust, close } = await openMirror(browser, layout, initial);
  assert.deepEqual(await frame.evaluate(() => ({
    origin: window.origin, referrer: document.referrer, inert: document.body.inert,
    controls: document.querySelectorAll("form,input,textarea,select,script,[href],[onclick]").length,
  })), { origin: "null", referrer: "", inert: true, controls: 0 });
  assert.equal(await page.locator("iframe").getAttribute("sandbox"), "allow-scripts");
  assert(await page.evaluate(() => document.querySelector("iframe")!.contentDocument === null));
  assert.equal(await page.evaluate(() => document.elementFromPoint(10, 10)?.tagName), "MAIN");
  const metrics = () => ({
    columns: getComputedStyle(document.querySelector(".palette")!).gridTemplateColumns.split(" ").length,
    color: getComputedStyle(document.querySelector(".stack")!).color,
    gap: getComputedStyle(document.querySelector(".stack")!).gap,
    title: getComputedStyle(document.querySelector("h1")!).fontSize,
    next: document.querySelector("p")!.getBoundingClientRect().top,
    width: document.querySelector(".stack")!.getBoundingClientRect().width,
  });
  const before = await source.evaluate(metrics);
  assert.deepEqual(await frame.evaluate(metrics), before);
  await adjust([{ id: "title", value: 44 }, { id: "spacing", value: 38 }, { id: "width", value: 230 },
    { id: "count", value: 3 }]);
  await frame.waitForFunction(() => getComputedStyle(document.querySelector("h1")!).fontSize === "44px");
  const after = await frame.evaluate(metrics);
  assert.equal(after.width, 230);
  assert.equal(after.columns, 3);
  assert.equal(after.gap, "38px");
  assert(after.next > before.next + 60, "headline wraps in the real mirrored layout and moves its sibling");
  await adjust(initial);
  await frame.waitForFunction(() => getComputedStyle(document.querySelector("h1")!).fontSize === "24px");
  assert.deepEqual(await frame.evaluate(metrics), before);
  assert.equal(page.frames()[1], frame);
  // Sample the real CSSOM and layout inside the isolated frame, including the
  // React update and message hop. This is diagnostic, not a CPU-dependent FPS gate.
  await frame.evaluate(() => {
    const heading = document.querySelector("h1")!;
    const sizes: Record<number, number> = {};
    Object.assign(window, { samples: sizes });
    const observer = new MutationObserver(() => {
      const type = parseFloat(getComputedStyle(heading).fontSize);
      if (heading.offsetHeight > 0) sizes[type] = performance.timeOrigin + performance.now();
    });
    observer.observe(heading, { attributeFilter: ["style"] });
  });
  const starts = await page.evaluate(async () => {
    const times: Record<number, number> = {};
    for (let value = 25; value <= 64; value++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      times[value] = performance.timeOrigin + performance.now();
      (window as unknown as {adjust: (values: CloudValue[]) => void}).adjust([{ id: "title", value }]);
    }
    return times;
  });
  await frame.waitForFunction(() => getComputedStyle(document.querySelector("h1")!).fontSize === "64px");
  const ends = await frame.evaluate(() => (window as unknown as { samples: Record<number, number> }).samples);
  const elapsed = Object.keys(ends).map(k => ends[+k] - starts[+k]).sort((a, b) => a - b);
  assert(elapsed.length > 1);
  console.log("Continuous updates", elapsed.length + "/40", "median ms from input to child layout",
    elapsed[Math.floor(elapsed.length / 2)].toFixed(2));
  await close();

  await source.evaluate(() => scrollTo(0, 800));
  const below = validateLayoutLive(await layoutLive(source, checked), checked);
  assert(below);
  const lower = await openMirror(browser, below, initial);
  assert.equal(await lower.frame.evaluate(() => scrollY), 800);
  await lower.close();

  // Custom properties consumed only by application code cannot be played
  // by a script-free copy, even when the binding matches the declaration.
  await source.addStyleTag({ content: ":root { --unused: 12px }" });
  const unused = { ...option, edits: [
    { ...option.edits[0], replace: ":root { --unused: {{spacing}}px }" },
  ] };
  const declaration = await layoutLive(source, unused);
  assert(declaration);
  assert.equal(validateLayoutLive(declaration, unused), null);
  await source.locator(".stack").evaluate(el => el.setAttribute("style", "padding:var(--unused, 0)"));
  assert.deepEqual(validateLayoutLive(await layoutLive(source, unused), unused)?.ids, ["spacing"]);
  await source.locator(".stack").evaluate(el => el.removeAttribute("style"));

  // A real declaration loses to a stronger selector. Reject the inert copy
  // before showing it, without probing values on the app's original DOM.
  const only = { ...option, edits: [option.edits[1]] };
  await source.addStyleTag({ content: ".stack[data-density] { width:240px }" });
  const unchanged = () => [...document.styleSheets].filter(s => !s.href)
    .map(s => [...s.cssRules].map(r => r.cssText));
  const cssBefore = await source.evaluate(unchanged);
  const loses = validateLayoutLive(await layoutLive(source, only), only);
  assert(loses);
  const blocked = await mountMirror(browser, loses, [{ id: "width", value: 340 }]);
  assert.equal(await blocked.page.locator("body").getAttribute("data-ready"), "false");
  assert.equal(await blocked.page.locator("iframe").count(), 0);
  assert.deepEqual(await source.evaluate(unchanged), cssBefore);
  assert.equal((await source.evaluate(metrics)).width, 240);
  await blocked.close();

  // An ambiguous rule or a computed expression has no live binding.
  await source.addStyleTag({ content: ".stack { width: 340px; }" });
  assert.equal(await layoutLive(source, only), null);
  assert.equal(await layoutLive(source, { ...only, edits: [
    { ...only.edits[0], replace: ".stack { width: calc({{width}}px * 2) }" },
  ] }), null);
  await source.close();
  console.log("PASS isolated live layout • typed transport, inert controls, no requests, CSS tokens, text wrapping, media rule, scrolling, rollback");
}

async function main() {
  const browser = await launchBrowser();
  try { await example(browser); } finally { await browser.close(); }
}

if (process.argv[1]?.endsWith("layout-live-proof.ts")) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
