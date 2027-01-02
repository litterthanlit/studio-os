/** A frame in the editor is as tall as its page. The page still has to look as it does in the window of a laptop or a
 *  phone, so each of these is drawn in both and every part has to be in the same place. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { buildSync } from "esbuild";
import type { Browser } from "playwright";
import { launchBrowser } from "./browser";
import { framed, nextFiles, smallApp, viteFiles, type Files } from "./small-app";

const WINDOWS = [[1440, 900], [390, 844], [1440, 900]] as const;
let browser: Promise<Browser> | undefined;
after(async () => (await browser)?.close());

type Case = { css: string; page: string; /** What the layout puts in the body. */ body?: string; html?: string; pages?: boolean; vite?: boolean; local?: boolean; /** Code that runs before the page is drawn. */ before?: string };
const rows = (n: number) => `{Array.from({ length: ${n} }, (_, i) => <p key={i} style={{ height: 40, margin: 0 }}>Row {i}</p>)}`;
const column = "display:flex;flex-direction:column;justify-content:space-between";
const cases: Record<string, Case> = {
  "the Next.js starter": { html: ` className="h"`, body: `<body className="b">{children}</body>`,
    css: `body{margin:0}.h{height:100%}.b{min-height:100%;display:flex;flex-direction:column}.p{flex:1;${column}}`, page: `<div className="p"><h1>Top</h1><h2>Middle</h2><h3>Bottom</h3></div>` },
  "a footer at the bottom": { body: `<body><h1>Top</h1><main>{children}</main><h3>Bottom</h3></body>`,
    css: "body{margin:0;min-height:100vh;display:flex;flex-direction:column}main{flex:1}", page: `<h2>Middle</h2>` },
  "a menu beside the page": { body: `<body><h1>Side</h1><main>{children}</main></body>`,
    css: "body{margin:0;display:flex}h1{width:240px;margin:0}main{flex:1}h2{margin:0}", page: `<h2>Middle</h2>` },
  "a menu beside a page that scrolls": { body: `<body><h1>Side</h1><main>{children}</main></body>`,
    css: "html,body{height:100%;margin:0}body{display:flex}h1{width:200px;margin:0}main{flex:1;overflow:auto}", page: `<div>${rows(40)}<h3>Bottom</h3></div>` },
  "a page that fills its parents": { css: `html,body{height:100%;margin:0}.p{min-height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a longer page in the same parents": { css: "html,body{height:100%;margin:0;overflow-x:hidden}.p{min-height:100%}h3{margin:0}", page: `<div className="p"><h1>Top</h1>${rows(40)}<h3>Bottom</h3></div>` },
  "a document with a height of its own": { css: `html{height:1200px}body{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a document that leaves some of its window": { css: `html{height:calc(100% - 100px)}body{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a document that fills what there is": { css: `html{height:-webkit-fill-available}body{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a tall document": { css: "html{min-height:100%;background:#eee}body{margin:0}h1{height:2000px}@media(min-width:800px){h1{height:100px}}", page: `<div><h1>Top</h1><h3>Bottom</h3></div>` },
  "a short page": { css: "body{margin:0}", page: `<div><h1>Top</h1><h3>Bottom</h3></div>` },
  "a section as tall as the window": { css: "body{margin:0}section{min-height:100vh}", page: `<div><section><h1>Top</h1></section>${rows(20)}<h3>Bottom</h3></div>` },
  "the same height, written in the code": { css: "body{margin:0}", page: `<div><section style={{ minHeight: "100dvh" }}><h1>Top</h1></section>${rows(20)}<h3>Bottom</h3></div>` },
  "styles that come with the page": { css: "body{margin:0}", page: `<div><style>{"section{min-height:100vh}"}</style><section><h1>Top</h1></section>${rows(20)}<h3>Bottom</h3></div>` },
  "an older Next.js app": { pages: true, css: `html,body,#__next{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },

  "a Vite app that fills its parents": { vite: true, css: `html,body,#root{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "the same app on a person's own machine": { vite: true, local: true, css: `html,body,#root{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a Vite app that says so in its own page": { vite: true, html: ` style="height:100%"`, css: `body,#root{height:100%;margin:0}.p{height:100%;${column}}`, page: `<div className="p"><h1>Top</h1><h3>Bottom</h3></div>` },
  "a longer Vite app in the same parents": { vite: true, css: "html,body,#root{height:100%;margin:0}", page: `<div><h1>Top</h1>${rows(40)}<h3>Bottom</h3></div>` },
  "styles a library writes as it runs": { vite: true, css: "body{margin:0}", before: `const own = document.head.appendChild(document.createElement("style"));\nown.sheet.insertRule("section{min-height:100vh}");`,
    page: `<div><section><h1>Top</h1></section>${rows(20)}<h3>Bottom</h3></div>` },
  "a height asked of the window": { vite: true, css: "body{margin:0}section{min-height:calc(var(--vh) * 100)}",
    before: `const tell = () => document.documentElement.style.setProperty("--vh", window.innerHeight / 100 + "px");\ntell();\naddEventListener("resize", tell);`,
    page: `<div><section><h1>Top</h1></section>${rows(20)}<h3>Bottom</h3></div>` },
  "the older Vite starter": { vite: true, css: "body{margin:0;display:flex;place-items:center;min-width:320px;min-height:100vh}#root{max-width:1280px;margin:0 auto;padding:2rem;text-align:center}", page: `<><h1>Top</h1><h3>Bottom</h3></>` },
};

/** A body can be the one that scrolls. */
const tall = () => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
const places = () => [...document.querySelectorAll("h1,h2,h3")].map(it => {
  const { left, top, width } = it.getBoundingClientRect();
  return [it.textContent, Math.round(left), Math.round(top + scrollY), Math.round(width)];
});

async function inWindow(files: Files, { css, vite, pages, html: own = "" }: Case, folder: string) {
  const js = (contents: string, format: "iife" | "cjs") => buildSync({ stdin: { contents, resolveDir: folder, loader: "jsx" }, bundle: true, write: false, format,
    platform: format === "cjs" ? "node" : "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, loader: { ".css": "empty", ".js": "jsx" } }).outputFiles[0].text;
  const head = `<head><style>${css}</style></head>`;
  let html = `<html lang="en"${own}>${head}<body><div id="root"></div></body></html>`, run = "";
  if (vite) run = js(String(files["src/main.jsx"]).replaceAll(`"./`, `"./src/`), "iife");
  else {
    const built = { exports: {} as { default: string } };
    new Function("module", "exports", "require", js(`import { createElement as h } from "react"; import { renderToStaticMarkup as markup } from "react-dom/server";
      ${pages ? `import Page from "./pages/index"; export default markup(h("html", null, h("body", null, h("div", { id: "__next" }, h(Page)))));`
        : `import Layout from "./app/layout"; import Page from "./app/page"; export default markup(h(Layout, null, h(Page)));`}`, "cjs"))(built, built.exports, require);
    html = built.exports.default.replace("<body", head + "<body");
  }
  const seen = [];
  for (const [width, height] of WINDOWS) {
    const page = await (await (browser ??= launchBrowser())).newPage({ viewport: { width, height } });
    await page.setContent("<!doctype html>" + html);
    if (run) await page.addScriptTag({ content: run });
    await page.locator("h1,h2").first().waitFor();
    seen.push({ width, height: await page.evaluate(tall), parts: await page.evaluate(places) });
    await page.close();
  }
  return seen;
}

for (const [name, it] of Object.entries(cases)) test(name, () => {
  const source = `${it.before ?? ""}\nexport default function Page() { return ${it.page}; }`;
  const files = it.vite ? viteFiles({ "src/index.css": it.css, "src/App.jsx": source }, it.html)
    : it.pages ? nextFiles({ "styles.css": it.css, "pages/_app.jsx": `import "../styles.css";\nexport default function App({ Component, pageProps }) { return <Component {...pageProps} />; }`, "pages/index.jsx": source })
    : nextFiles({ "app/globals.css": it.css, "app/page.jsx": source,
      "app/layout.jsx": `import "./globals.css";\nexport default function Layout({ children }) { return <html lang="en"${it.html ?? ""}>${it.body ?? "<body>{children}</body>"}</html>; }` });
  return smallApp(files, async (folder, open) => {
    const { html } = await open({ file: it.vite ? "src/App.jsx" : it.pages ? "pages/index.jsx" : "app/page.jsx", name: "default", ...(it.vite ? {} : { next: true }) }, { local: it.local });
    const wanted = await inWindow(files, it, folder);
    const { page, app, height, resize, problems } = await framed(await browser!, html);
    const seen = [];
    for (const [width] of WINDOWS) {
      await resize(width);
      seen.push({ width, height: await height(), parts: await app.evaluate(places) });
    }
    assert.deepEqual(seen, wanted);
    assert.deepEqual(problems, []);
    await page.close();
  });
});

for (const local of [false, true]) test(`a part of a page is as tall as what it draws${local ? ", also on a person's own machine" : ""}`, () => smallApp(viteFiles({
  "src/index.css": "body,h2{margin:0}", "src/App.jsx": `import Card from "./pages/home/Card";\nexport default function App() { return <Card />; }`,
  "src/pages/home/Card.jsx": `export default function Card() { return <section style={{ height: 120 }}><h2>Card</h2></section>; }` }), async (_, open) => {
  const { page, height } = await framed(await (browser ??= launchBrowser()), (await open({ file: "src/pages/home/Card.jsx", name: "default" }, { local })).html);
  assert.equal(await height(), 120);
  await page.close();
}));
