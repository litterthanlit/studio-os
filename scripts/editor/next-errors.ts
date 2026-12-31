import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { issues } from "../../lib/editor/source/issues";
import { testStore } from "../cloud/test-store";
import type { Checkout } from "./next-journey";
import { evidence } from "./browser";
import { testBuild } from "./test-build";

export async function refusals(browser: Browser, checkout: Checkout) {
  const { root, repo, commit, folders, forbidden } = checkout;
  const files = { ...checkout.files };
  const add = (file: string, text: string) => { files[root + "/" + file] = Buffer.from(text); };
  add("src/Orders.tsx", 'export default async function Orders() { return <p>Server data</p> }');
  add("src/Session.tsx", 'import { cookies } from "next/headers";\nexport function Session() { return <p>{cookies()}</p> }');
  add("src/internal.ts", 'import "server-only"; export const secret = "never sent";');
  add("src/Indirect.tsx", 'import { secret } from "@/internal";\nexport function Indirect() { return <p>{secret}</p> }');
  const { auth, project, projectId } = await testStore(commit, repo, root);
  const services: WorkshopServices = {
    role: "owner", origin: "https://studio.invalid", source: async () => files, head: async () => commit,
    store: { ...cloudStore(auth as never, project), start: async () => assert.fail("Reserved a VM for a server component") },
    build: async () => assert.fail("Started an unsupported component"),
  };
  const list = await hostedSession(services, { action: "catalog", projectId, words: "" }) as Catalog;
  for (const [file, problem] of [["src/Orders.tsx", issues.async], ["src/Session.tsx", issues.server]]) {
    const item = list.candidates.find(c => c.file === file)!;
    assert.equal(item.problem, problem);
    await assert.rejects(hostedSession(services, { action: "build", projectId, props: {},
      entry: { file, name: item.name }, pin: item.pin }), { status: 422, message: problem });
  }

  // An app with more pages than the list holds still opens the one that was asked for, with its parts.
  const many = { ...files };
  for (let i = 0; i < 70; i++) many[`${root}/src/app/p${i}/page.tsx`] = Buffer.from(`export default function P() { return <p>${i}</p> }`);
  for (const folder of ["admin", "reports"]) many[`${root}/src/${folder}/Total.tsx`] = Buffer.from("export function Total() { return <b>12</b> }");
  many[root + "/src/app/reports/yearly/[year]/page.tsx"] = Buffer.from('import { Total } from "@/reports/Total";\nexport default async function Report() { return <Total /> }');
  const large: WorkshopServices = { ...services, source: async () => many };
  const report = async (route?: string) => (await hostedSession(large, { action: "catalog", projectId, words: "", ...(route ? { route } : {}) }) as Catalog);
  assert(!(await report()).candidates.some(c => c.route?.startsWith("/reports")));
  const asked = await report("/reports/yearly/2026");
  const found = asked.candidates.find(c => c.route === "/reports/yearly/[year]")!;
  assert.deepEqual(asked.candidates.filter(c => found.parts?.includes(c.pin)).map(c => c.file), ["src/reports/Total.tsx"], "Only the one it imports");
  assert.equal(asked.more, true);

  // This dependency only becomes apparent when the alias is resolved in Vite.
  const build = (file: string) => testBuild({ files, rootPath: root, repo, commit, wanted: { file } }, folders, forbidden);
  await assert.rejects(build("src/Indirect.tsx"), { status: 422, message: issues.server });

  // A page file can only pass on a component from elsewhere. It opens as that page, unless what it passes on needs a server.
  add("src/screens/Visit.tsx", 'export function Visit() { return <h2 className="visit">Come over</h2> }');
  add("src/app/visit/page.tsx", 'export { Visit as default } from "@/screens/Visit";');
  add("src/screens/Late.tsx", "export default async function Late() { return <p>Late</p> }");
  add("src/app/late/page.tsx", 'export { default } from "@/screens/Late";');
  const passing = await hostedSession(services, { action: "catalog", projectId, words: "", route: "/visit" }) as Catalog;
  assert.equal(passing.candidates.find(c => c.route === "/visit")?.file, "src/app/visit/page.tsx");
  const visit = await build("src/app/visit/page.tsx");
  assert(Object.values(visit.doc.parts).some(p => p.file === "src/screens/Visit.tsx" && p.tag === "h2"));
  await assert.rejects(build("src/app/late/page.tsx"), { status: 422, message: issues.async });

  files["packages/content/face.woff2"] = readFileSync("prototypes/matter-editor/geist.woff2");
  files["packages/content/index.js"] = Buffer.from([
    'import localFont from "next/font/local";',
    'export const brand = localFont({src:"./face.woff2",weight:"100 900",variable:"--font-body"});',
  ].join("\n"));
  add("src/fonts.ts", [
    'import {Geist_Mono} from "next/font/google";',
    'const mono = Geist_Mono({subsets:["latin"],variable:"--code"});',
    'export default mono;',
  ].join("\n"));
  // The generated entry is outside this tsconfig. Layout imports must use
  // the real TSX file as their importer for both CSS and font aliases.
  delete files[root + "/src/app/layout.jsx"];
  add("tsconfig.json", JSON.stringify({
    compilerOptions: { paths: { "@/*": ["./src/*"] } }, include: ["src/**/*.ts", "src/**/*.tsx"],
  }));
  add("src/app/layout.tsx", [
    'import {brand as face} from "@shop/content";',
    'import mono from "@/fonts";',
    'import "@/app/globals.css";',
    'function cn(){ throw Error("The layout must never run") }',
    'export default function Layout({children}) {',
    '  return <html className={cn("catalog",face.variable,mono.variable)}><body>{children}</body></html>;',
    '}',
  ].join("\n"));
  files[root + "/src/asset.svg"] = files[root + "/public/leaf.svg"];
  add("src/fluid.svg", '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
  // A non-square PNG catches swapped dimensions and lost aspect ratios.
  files[root + "/src/tile.png"] = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWMQbc+HIAY4CwA8jAZDn/PkNQAAAABJRU5ErkJggg==",
    "base64",
  );
  add("src/layout.css", '#root { min-height: 100vh } button { background-image: url("/leaf.svg") }');
  add("src/States.tsx", [
    '"use client";',
    'import {useState} from "react";',
    'import {Lobster} from "next/font/google";',
    'const display = Lobster({weight:"400",subsets:["latin"],variable:"--display"});',
    'import {brand as face} from "@shop/content";',
    'import Image from "next/image";',
    'import leaf from "./asset.svg";',
    'import fluid from "./fluid.svg";',
    'import tile from "@/tile.png";',
    'import tileURL from "./tile.png?url";',
    'import "./layout.css";',
    'export function States(){',
    '  const [view,set] = useState("ready");',
    '  if (view === "error") throw Error("private error details");',
    '  if (view === "empty") return null;',
    '  if (view === "text") return "Preview child";',
    '  return <div><Image src={leaf} alt="Leaf"/>',
    '    <img alt="Native" src={tile.src} width={tile.width} height={tile.height}/>',
    '    <Image alt="Scaled" src={tile} width={30}/>',
    '    <img alt="URL" src={tileURL}/>',
    '    <Image alt="Fluid" src={fluid} width={12} height={16}/>',
    '    <button onClick={()=>set("text")}>Text</button>',
    '    <button className={face.className} onClick={()=>set("empty")}>Hide</button>',
    '    <button className={display.variable} style={{fontFamily:"var(--display)"}} onClick={()=>set("error")}>Fail</button></div>',
    '}',
  ].join("\n"));
  const { html } = await build("src/States.tsx");
  assert.match(html, /SIL Open Font License/i);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html",
      body: '<!doctype html>' + '<iframe sandbox="allow-scripts"></iframe>'.repeat(3) }));
    await page.goto("https://studio.invalid/");
    await page.evaluate(html => {
      for (const frame of document.querySelectorAll("iframe")) {
        frame.onload = () => {
          const channel = new MessageChannel();
          frame.contentWindow!.postMessage({ studio: "edit" }, "*", [channel.port2]);
        };
        frame.srcdoc = html;
      }
    }, html);
    const frames = page.frameLocator("iframe");
    const first = frames.first();
    await first.getByAltText("Leaf").waitFor();
    const images = await first.locator("img").evaluateAll(async elements => Promise.all(elements.map(async el => {
      const img = el as HTMLImageElement;
      await img.decode();
      return [img.alt, img.src.split(";")[0], img.naturalWidth, img.naturalHeight,
        img.getAttribute("width"), img.getAttribute("height")];
    })));
    assert.deepEqual(images.slice(0, 4), [
      ["Leaf", "data:image/svg+xml", 52, 52, "52", "52"],
      ["Native", "data:image/png", 3, 2, "3", "2"],
      ["Scaled", "data:image/png", 3, 2, "30", "20"],
      ["URL", "data:image/png", 3, 2, null, null],
    ]);
    assert.deepEqual(images[4]?.slice(4), ["12", "16"]);
    const note = first.getByRole("status");
    await note.waitFor({ state: "visible" });
    assert.match(await note.innerText(), /Google font is unavailable offline/);
    assert.equal(await first.getByText("Fail").evaluate(el => getComputedStyle(el).fontFamily), "system-ui");
    const button = first.getByText("Hide");
    assert.match(await button.evaluate(el => getComputedStyle(el).backgroundImage), /data:image\/svg/);
    assert.equal(await button.evaluate(() => getComputedStyle(document.body).paddingTop), "32px");
    assert.match(await button.evaluate(() => getComputedStyle(document.body).fontFamily), /studio-font/);
    assert.match(await button.evaluate(() => getComputedStyle(document.body).getPropertyValue("--code")), /Geist Mono/);
    assert(await button.evaluate(async el => {
      await document.fonts.ready;
      return [...document.fonts].some(f => f.status === "loaded" && f.family === getComputedStyle(el).fontFamily);
    }));
    if (evidence) {
      const preview = page.locator("iframe").first();
      await preview.evaluate(el => { el.style.width = "640px"; el.style.height = "220px"; });
      await preview.screenshot({ path: join(evidence, "font-fallback.png") });
    }
    const wrapper = frames.nth(1);
    await wrapper.getByText("Text").click();
    await wrapper.getByText("Preview child").waitFor();
    await button.click();
    await frames.last().getByText("Fail").click();
    for (const [frame, reason] of [[first, /drew nothing/i], [frames.last(), /stopped while rendering/i]] as const) {
      const alert = frame.getByRole("alert");
      await alert.waitFor({ state: "visible" });
      assert.match(await alert.innerText(), reason);
      assert.doesNotMatch(await alert.innerText(), /private error/);
      assert(await alert.evaluate(el => el.getBoundingClientRect().top < innerHeight));
    }
    // The empty frame has now crossed the same grace period as the wrapper.
    assert.equal(await wrapper.getByRole("alert").count(), 0);
    assert.equal(await wrapper.locator("#root").innerText(), "Preview child");
  } finally { await page.close(); }
  console.log("PASS direct and transitive server refusals, local fonts, Google fallback, static assets and visible render failures");
}
