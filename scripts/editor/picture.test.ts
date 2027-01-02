/** Studio's server pictures a page it built. The build, the sealed page and the browser are real. The owner's machine is simulated. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { buildSync } from "esbuild";
import sharp from "sharp";
import { pictures } from "../../lib/editor/picture";
import type { LaterCode } from "../../lib/editor/workshop";
import { laterApp } from "./later-app";

let asked = 0;
const outside = createServer((_, answer) => { asked++; answer.end(); }).listen(0, "127.0.0.1");
const { build, remove } = laterApp(buildSync({
  entryPoints: ["lib/editor/page/runtime.ts"], globalName: "StudioEditable", format: "iife", bundle: true, write: false, minify: true,
}).outputFiles[0].text);
after(() => { outside.close(); remove(); });

const fixture = (path: string) => readFileSync("scripts/cloud/runner/vite/" + path, "utf8");
const sea = "<svg xmlns='http://www.w3.org/2000/svg' width='1440' height='900'><rect width='1440' height='900' fill='rgb(0,0,200)'/></svg>";
const shop = (address: string) => Object.fromEntries(Object.entries({
  "package.json": fixture("package.json"), "package-lock.json": fixture("package-lock.json"), "index.html": fixture("index.html"),
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);
`,
  "src/App.jsx": `import { lazy, Suspense, useEffect, useState } from "react";
const Orders = lazy(() => import("./Orders"));
const red = <main style={{ height: 3000, background: "rgb(200, 0, 0)" }} />;
function Slow() {
  const [there, come] = useState(false);
  useEffect(() => { setTimeout(() => come(true), 400); }, []);
  return there && <main style={{ height: 3000, background: "rgb(0, 0, 200)" }} />;
}
function Start({ go }) {
  useEffect(() => { setTimeout(() => { history.replaceState(null, "", "/orders"); go(1); }, 100); }, []);
  return red;
}
const painted = URL.createObjectURL(new Blob(["${sea}"], { type: "image/svg+xml" }));
function Curious() {
  useEffect(() => {
    fetch("${address}").catch(() => {});
    new Image().src = "${address}";
    try { new WebSocket("${address.replace("http", "ws")}"); } catch {}
  }, []);
  return red;
}
export default function App() {
  const [, go] = useState(0);
  if (location.pathname === "/orders") return <Suspense fallback={<p>Loading</p>}><Orders /></Suspense>;
  if (location.pathname === "/slow") return <Slow />;
  if (location.pathname === "/painted") return <img src={painted} style={{ display: "block" }} />;
  if (location.pathname === "/public") return <img src="/sea.svg" style={{ display: "block" }} />;
  if (location.pathname === "/curious") return <Curious />;
  if (location.pathname === "/broken") throw new Error("No data");
  if (location.pathname === "/start") return <Start go={go} />;
  return red;
}
`,
  "public/sea.svg": sea,
  // More parts than one page is sent with, so this comes after it.
  "src/Orders.jsx": `export default function Orders() {
  return (
    <ul style={{ margin: 0, minHeight: 900, background: "rgb(0, 200, 0)" }}>
${Array.from({ length: 820 }, (_, i) => `      <li>Order ${i + 1}</li>`).join("\n")}
    </ul>
  );
}
`,
}).map(([path, text]) => [path, Buffer.from(text)]));

test("a page is pictured at each address once it has drawn, and it reaches nothing outside", async () => {
  await once(outside, "listening");
  const files = shop(`http://127.0.0.1:${(outside.address() as AddressInfo).port}/`);
  const { html, later = [] } = await build({ files, rootPath: "", repo: "test/shop", commit: "a".repeat(40), wanted: { file: "src/App.jsx", name: "default" }, large: true });
  const code = new Map((later as LaterCode[]).map(it => [it.name, it.script])), brought: string[] = [];
  const { taken, width, height } = await pictures({ html, later: async names => names.map(name => { brought.push(name); return code.get(name)!; }) },
    [undefined, "/orders", "/slow", "/broken", "/curious", "/start", "/painted", "/public"]);
  assert.deepEqual([width, height], [2048, 1280]);
  const colors = await Promise.all(taken.map(async shot => {
    if (!shot) return;
    const image = sharp(shot.jpeg), it = await image.metadata();
    assert.deepEqual([it.format, it.width, it.height], ["jpeg", width, height]);
    const [r, g, b] = await image.extract({ left: 1500, top: 900, width: 1, height: 1 }).raw().toBuffer();
    return [r, g, b].map(n => n > 100 ? 1 : 0).join("");
  }));
  assert.deepEqual(colors, ["100", "010", "001", undefined, "100", "010", "001", "001"]);
  assert.deepEqual(taken.map(it => it?.at), ["/", "/orders", "/slow", undefined, "/curious", "/orders", "/painted", "/public"]);
  assert(brought.length, "The orders came with the page");
  assert.equal(asked, 0, "The page reached something outside");
});
