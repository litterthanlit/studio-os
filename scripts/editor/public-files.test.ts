/** An app names the files in its public folder in many ways, and its own site answers all of them. A page in the editor
 *  has no site to ask, and still has to show every one. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import type { Browser } from "playwright";
import { packedPage } from "../../lib/editor/cloud/store";
import { launchBrowser } from "./browser";
import { framed, nextFiles, smallApp, viteFiles, type Files } from "./small-app";

let browser: Promise<Browser> | undefined;
after(async () => (await browser)?.close());

const leaf = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" viewBox="0 0 40 30"><rect width="40" height="30" fill="red"/></svg>`;
const icons = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="ink"><stop stop-color="red"/></linearGradient></defs>
  <symbol id="leaf" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="url(#ink)"/></symbol></svg>`;
/** Every way to name one, as an app writes it. */
const ways = {
  "an image": `<img src="/leaf.svg" />`,
  "an image from a list": `<img src={list[0].image} />`,
  "an image with a name put together": "<img src={`/flags/${code}.svg`} />",
  "an image with a name from the data": `<img src={"/flags/" + list[0].flag} />`,
  "an image with a name and a folder put together": "<img src={`${folder}${code}-${20 * 2}.svg`} />",
  "an image with a name and a folder added up": `<img src={folder + code + "-" + 30 + ".svg"} />`,
  "an image from an app in a folder of its site": `<img src="/shop/leaf.svg" />`,
  "an image with the whole address": `<img src={window.location.origin + "/leaf.svg"} />`,
  "an image beside the page": `<img src="leaf.svg?v=2" />`,
  "an image with a space in its name": `<img src="/my leaf (1).svg" />`,
  "an image that says when it fails": `<img src="/leaf.svg" onError={(e) => e.currentTarget.remove()} />`,
  "an image in two sizes": `<img srcSet="/leaf.svg 1x, /flags/nl.svg 2x" />`,
  "a picture": `<picture><source srcSet="/leaf.svg" type="image/svg+xml" /><img src="/none.png" /></picture>`,
  "an image loaded by a script": `<Loaded />`,
  "a background in a style file": `<b className="bg" />`,
  "an image that a style file knows by its address": `<img className="known" src="/leaf.svg" />`,
  "a background in a style prop": `<b style={{ backgroundImage: "url(/leaf.svg)" }} />`,
  "a background in the page's own styles": `<b className="own" />`,
  "an icon from a sheet": `<svg><use href="/icons.svg#leaf" /></svg>`,
  "an icon from a sheet, by name": "<svg><use href={`/icons.svg#${list[0].icon}`} /></svg>",
  "an icon from a sheet, the older way": `<svg><use xlinkHref="/icons.svg#leaf" /></svg>`,
  "an image in a drawing": `<svg><image href="/leaf.svg" width="40" height="30" /></svg>`,
  "a picture before a film": `<video poster="/leaf.svg" />`,
};
const inVite = { "an imported address": `<img src={logo} />`, "an icon from an imported sheet": `<svg><use href={sheet + "#leaf"} /></svg>` };
const inNext = { "Next.js's own image": `<Image alt="" src="/leaf.svg" width={40} height={30} />` };

const source = (ways: Record<string, string>, imports: string) => `"use client";
import { useEffect, useState } from "react";
${imports}
const code = "nl", folder = "/plates/", list = [{ image: "/leaf.svg", flag: "nl.svg", icon: "leaf" }];
function Loaded() {
  const [at, show] = useState("");
  useEffect(() => { const it = new window.Image(); it.onload = () => show(it.src); it.src = "/leaf.svg"; }, []);
  return at && <img src={at} />;
}
export default function App() {
  return (
    <main>
      <style>{".own { background: url('/leaf.svg') }"}</style>
      <i id="leaf">The page has a leaf of its own</i>
${Object.entries(ways).map(([name, code]) => `      <p title=${JSON.stringify(name)}>${code}</p>`).join("\n")}
    </main>
  );
}
`;
const shared: Files = { "public/leaf.svg": leaf, "public/my leaf (1).svg": leaf, "public/flags/nl.svg": leaf, "public/flags/be.svg": leaf, "public/icons.svg": icons,
  "public/plates/nl-30.svg": leaf, "public/plates/nl-40.svg": leaf, "public/share.svg": leaf, "public/plates/cover.svg": leaf };
const css = `main { display: block } .bg { background-image: url("/leaf.svg") } .known { display: none } .known[src*="leaf"] { display: inline }`;

/** The ways that don't show their picture. */
const missing = () => Promise.all([...document.querySelectorAll("p")].map(async p => {
  const it = p.querySelector("b,use,image,video,img");
  if (it instanceof HTMLImageElement) await it.decode().catch(() => {});
  const shows = it instanceof HTMLImageElement ? it.width > 0 && (it.naturalWidth === 40 || it.naturalWidth === 20)
    : it instanceof HTMLVideoElement ? it.poster.startsWith("blob:")
    : it instanceof SVGImageElement ? it.href.baseVal.startsWith("blob:")
    : it instanceof SVGUseElement ? it.getBBox().width > 0
    : !!it && /^url\("(?:blob:|data:image\/)/.test(getComputedStyle(it).backgroundImage);
  return shows ? [] : [p.title];
})).then(it => it.flat());

for (const next of [false, true]) test((next ? "Next.js" : "Vite") + " shows a public file however the app names it", () => smallApp(next
  ? nextFiles({ ...shared, "app/globals.css": css, "app/layout.jsx": `import "./globals.css";\nexport default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
    "app/page.jsx": source({ ...ways, ...inNext }, `import Image from "next/image";`) })
  : viteFiles({ ...shared, "src/index.css": css, "src/sheet.svg": icons, "src/App.jsx": source({ ...ways, ...inVite }, `import logo from "/leaf.svg";\nimport sheet from "./sheet.svg";`) }),
async (_, open) => {
  const { html, reads } = await open({ file: next ? "app/page.jsx" : "src/App.jsx", name: "default", ...(next ? { next } : {}) });
  const { page, app, height, problems, compared } = await framed(await (browser ??= launchBrowser()), html);
  await app.locator("main").waitFor();
  await height();
  assert.deepEqual(await app.evaluate(missing), []);
  assert.equal((await compared()).words, "Stays as it is.", "A copy of the page, where the files have other addresses");
  assert.equal(await app.evaluate(() => document.getElementById("leaf")!.localName), "i", "The names on a sheet stay out of the app's way");
  assert.deepEqual(problems, []);
  // The page doesn't carry what nothing names. A change to one it shows means there is newer code.
  assert.deepEqual(reads.filter(it => it.startsWith("public/")), ["public/flags/be.svg", "public/flags/nl.svg", "public/icons.svg", "public/leaf.svg", "public/my leaf (1).svg", "public/plates/nl-30.svg", "public/plates/nl-40.svg"]);
  await page.close();
}));

/** A picture that can't be made smaller, as a photo is. */
function photo(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const row = 1 + width * 3, rows = randomBytes(height * row);
  for (let at = 0; at < rows.length; at += row) rows[at] = 0;
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

test("pictures that don't fit keep their place, and the page still opens", () => smallApp(viteFiles({
  "public/big.png": photo(900, 700), "public/small.png": photo(200, 100), "public/wide.png": photo(700, 500),
  "src/index.css": ".wide { background: url(/wide.png) }",
  "src/App.jsx": `const elsewhere = "https://example.com/big.png";
export default function App() { return <main title={elsewhere}><img src="/big.png" /><img src="/small.png" /><img src="/big.png" srcSet="/small.png 200w, /big.png 900w" sizes="900px" /><img src="/wide.png" /><b className="wide">Tea</b></main>; }`,
}), async (_, open) => {
  for (const large of [true, false]) {
    const { html } = await open({ file: "src/App.jsx", name: "default" }, { large });
    const size = (await packedPage(html)).length;
    assert(size <= (large ? 2_400_000 : 1_000_000), `The page is ${size} characters`);
    const { page, app, height } = await framed(await browser!, html);
    await app.locator("main").waitFor();
    await height();
    const shown = await app.evaluate(async () => Promise.all([...document.querySelectorAll("img")].map(async it => { await it.decode(); return [it.currentSrc.split(":")[0], it.naturalWidth, it.naturalHeight]; })));
    assert.deepEqual(shown, [["data", 900, 700], ["blob", 200, 100], ["blob", 900, 450], ["data", 700, 500]], "A gray box stands in for the big one, and for a second copy");
    assert.match(await app.locator(".wide").evaluate(it => getComputedStyle(it).backgroundImage), large ? /^url\("data:image\/png/ : /^url\("data:image\/svg/);
    await app.getByRole("status").getByText("Some pictures are too large to show here.").waitFor();
    await page.close();
  }
}));

test("a public folder that is a link isn't followed", () => smallApp(nextFiles({
  "elsewhere/leaf.svg": leaf, "app/page.jsx": `export default function Page() { return <img src="/leaf.svg" />; }`,
}), async (folder, open) => {
  symlinkSync("elsewhere", join(folder, "public"), "dir");
  const { reads, page } = await open({ file: "app/page.jsx", name: "default", next: true });
  assert.deepEqual(reads.filter(it => it.endsWith(".svg")), []);
  assert(!page.runtime.includes("/leaf.svg"));
}));
