import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import type { Browser } from "playwright";
import { applyEdits } from "../../lib/cloud/edits";
import { unpackEditor } from "../../lib/cloud/github";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { applyOps } from "../../lib/editor/document";
import { stylesFromHtml } from "../../lib/editor/source/rebuild";
import { compiledClassesOf } from "../../lib/editor/source/tailwind-theme";
import { changeFor } from "../../lib/editor/source/write";
import { launchBrowser } from "./browser";
import { journey, type Checkout } from "./next-journey";
import { refusals } from "./next-errors";
import { packageBoundaries, quietPackages } from "./next-packages";
import { testBuild } from "./test-build";

const root = "apps/shop";
const folders = [root, "packages/content", "packages/labels"];
const forbidden = /unrelated-sibling|apps\/other|private-value/;
async function fixture(dir = "scripts/editor/next-workspace", app = root) {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(file.parentPath, file.name);
    const name = relative(dir, path).replaceAll("\\", "/");
    if (file.isFile() && !/(^|\/)(node_modules|\.)/.test(name))
      tar.entry({ name: "test-shop/" + name.replace(/\.fixture$/, "") }, readFileSync(path));
  }
  if (app) for (const path of ["apps/other/secret.jsx", "packages/content/id_ed25519", "apps/shop/.env", "packages/labels/upload.jks"])
    tar.entry({ name: "test-shop/" + path }, "private-value");
  tar.finalize();
  return unpackEditor(stream, app);
}

/** Pages that need what their layouts put around them. */
const framed = Object.fromEntries(Object.entries({
  "layout.jsx": `import "./globals.css";
import { Session } from "../ui/Session";
import { Header } from "../ui/Header";
export const metadata = { title: "Shop" };
export default function Layout({ children }) {
  return <html lang="en"><head><meta name="theme-color" content="white" /></head><body><Session name="Ada"><Header />{children}<footer>Open until six</footer></Session></body></html>;
}
`,
  "../ui/Session.jsx": `"use client";
import { createContext, useContext } from "react";
const Context = createContext(null);
export const Session = ({ name, children }) => <Context.Provider value={{ name }}>{children}</Context.Provider>;
export const useSession = () => { const it = useContext(Context); if (!it) throw new Error("No session"); return it; };
`,
  "../ui/Header.jsx": `export const Header = () => <header>Harvest shop</header>;
`,
  "about/page.jsx": `"use client";
import { useSession } from "../../ui/Session";
export default function About() {
  return <main style={{ boxSizing: "border-box" }} className="about"><h1 style={{ fontSize: 40 }}>Picked by {useSession().name}</h1></main>;
}
`,
  "about/layout.jsx": `import "./about.css";
export default function AboutLayout({ children }) { return <section>{children}</section>; }
`,
  "about/about.css": `.about { min-height: 100vh; }
`,
  "club/layout.jsx": `"use client";
import { useState } from "react";
export default function Gate({ children }) { const [member] = useState(null); return member ? children : <p>Checking your membership</p>; }
`,
  "club/page.jsx": `"use client";
import { useSession } from "../../ui/Session";
export default function Club() { return <h1 style={{ fontSize: 40 }}>Club of {useSession().name}</h1>; }
`,
}).map(([path, text]) => [join(root, "src/app", path), Buffer.from(text)]));

/** End-to-end Tailwind v3 (`tailwindcss@3.4.19`, `prefix: "tw-"`) Keep build, rebuild, compiled CSS and Chromium check. */
async function tailwindV3Keep(browser: Browser, checkout: Checkout) {
  const file = "src/ui/HarvestCard.jsx";
  const wanted = { file, name: "HarvestCard" };
  const opened = await testBuild(
    { files: checkout.files, rootPath: checkout.root, repo: checkout.repo, commit: checkout.commit, wanted },
    checkout.folders,
    checkout.forbidden,
  );
  assert.equal(opened.doc.source.look.tailwind, true);
  assert.equal(opened.doc.source.look.v4, false);
  assert.equal(opened.doc.source.look.theme?.prefix, "tw-");
  assert.equal(opened.doc.source.look.theme?.colors?.leaf, "#244a40");

  const buttonId = Object.keys(opened.doc.parts).find((id) => id.endsWith(".button.1"));
  assert.ok(buttonId, "Expected HarvestCard button part");
  const { doc: edited, refused } = applyOps(opened.doc, {
    op: "style",
    part: buttonId,
    set: { padding: 18, borderRadius: 4, background: "#2563eb", fontSize: 18 },
  });
  assert.deepEqual(refused, []);
  const change = changeFor(edited, checkout.files, []);
  assert.ok(change.ok, JSON.stringify(change));
  assert.deepEqual(change.unresolved, []);
  assert.match(
    change.diff,
    /<button className="tw-rounded tw-p-\[18px\] tw-bg-blue-600 tw-text-white tw-text-lg\/\[inherit\]" onClick=\{\(\) => setBags\(bags \+ 1\)\}>/,
  );

  const paths = [...new Set(change.edits.map((e) => e.path))];
  const after = applyEdits(checkout.files, { rootPath: checkout.root, paths }, change.edits);
  const rebuilt = await testBuild(
    { files: after, rootPath: checkout.root, repo: checkout.repo, commit: checkout.commit, wanted },
    checkout.folders,
    checkout.forbidden,
  );
  const compiled = compiledClassesOf(stylesFromHtml(rebuilt.html));
  for (const cls of ["tw-rounded", "tw-p-[18px]", "tw-bg-blue-600", "tw-text-lg/[inherit]"]) {
    assert.ok(compiled.has(cls), `Expected ${cls} to be compiled by Tailwind v3`);
  }

  const page = await browser.newPage();
  try {
    await page.setContent(rebuilt.html);
    await page.locator("button").waitFor();
    const computed = await page.locator("button").evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        paddingTop: style.paddingTop,
        borderRadius: style.borderTopLeftRadius,
        backgroundColor: style.backgroundColor,
        fontSize: style.fontSize,
      };
    });
    assert.deepEqual(computed, {
      paddingTop: "18px",
      borderRadius: "4px",
      backgroundColor: "rgb(37, 99, 235)",
      fontSize: "18px",
    });
  } finally {
    await page.close();
  }
  console.log("PASS HarvestCard Tailwind v3 (prefix tw-) compiled & verified in Chromium");
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  await packageBoundaries();
  const files = await fixture();
  const checkout = { files, root, repo: "test/shop", commit: "a".repeat(40), folders, forbidden };
  const browser = await launchBrowser();
  try {
    await quietPackages(browser);
    // create-next-app 16.5.3 --yes --use-npm. Preserve its optional npm
    // aliases, Turbopack rule, fonts and the exact generated page source.
    const fresh = await fixture("scripts/editor/fresh-next", "");
    const before = '<h1 className="max-w-xs text-3xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">';
    await journey(browser, { files: fresh, root: "", repo: "test/fresh-next", commit: "b".repeat(40), folders: [], forbidden }, {
      file: "app/page.tsx", name: "default", selector: "h1", text: "To get started, edit the page.tsx file.",
      font: "Geist", size: 30, edit: 36, change: { before, after: before.replace("text-3xl", "text-4xl") },
      async inspect(frame) {
        assert.equal(await frame.locator("main").evaluate(el => getComputedStyle(el).paddingTop), "128px");
        assert.equal(await frame.locator("main").evaluate(el => getComputedStyle(el).display), "flex");
      },
    });
    await tailwindV3Keep(browser, checkout);
    await journey(browser, checkout, {
      file: "src/ui/HarvestCard.jsx", name: "HarvestCard", selector: "h2", text: "Spring harvest",
      font: "Inter", size: 24, edit: 32, change: { file: "src/ui/HarvestCard.module.css", before: "font-size: 24px", after: "font-size: 32px" },
      async inspect(frame) {
        // JSX in .js from the app and a linked package, both without a React import.
        assert.equal(await frame.locator("p > span").textContent(), "Fresh leaves, a delicate sweetness and a hint of citrus.");
        assert.equal(await frame.locator("h2 > span").textContent(), "Spring harvest");
        assert.equal(await frame.locator("output").textContent(), "/");
        // crypto-js uses a browser-disabled require("crypto") in its CommonJS core.
        assert.equal(await frame.locator("output").getAttribute("data-digest"), "900150983cd24fb0d6963f7d28e17f72");
        assert.equal(await frame.locator("button").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(36, 74, 64)");
        assert.equal(await frame.locator("small").evaluate(el => getComputedStyle(el).fontFamily), '"Geist Mono"');
        assert.equal(await frame.locator("body").evaluate(el => getComputedStyle(el).padding), "32px");
        assert(await frame.locator("a").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
        assert.equal(await frame.locator("img").evaluate(async el => {
          await (el as HTMLImageElement).decode();
          return (el as HTMLImageElement).naturalWidth;
        }), 52);
        await frame.locator("a").evaluate(el => (el as HTMLElement).click());
        assert.equal(await frame.locator("a").getAttribute("href"), "/tea");
        await frame.locator("button").evaluate(el => (el as HTMLElement).click());
        await frame.getByText("Add a bag (1)").waitFor();
      },
    });
    await journey(browser, { ...checkout, files: { ...files, ...framed } }, {
      file: "src/app/about/page.jsx", name: "default", selector: "h1", text: "Picked by Ada",
      size: 40, edit: 52, change: { before: "fontSize: 40", after: "fontSize: 52" },
      async inspect(frame) {
        await frame.getByText("Harvest shop").waitFor();
        await frame.getByText("Open until six").waitFor();
        // A section as tall as the window doesn't grow with the page around it.
        assert.equal(await frame.locator("main").evaluate(el => el.getBoundingClientRect().height), 900);
        assert.equal(await frame.locator("html html, div body").count(), 0);
      },
    });
    // A layout that waits for a sign-in it can't have here must not hide the page.
    await journey(browser, { ...checkout, files: { ...files, ...framed } }, {
      file: "src/app/club/page.jsx", name: "default", selector: "h1", text: "Club of Ada",
      size: 40, edit: 52, change: { before: "fontSize: 40", after: "fontSize: 52" },
    });
    await refusals(browser, checkout);
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
