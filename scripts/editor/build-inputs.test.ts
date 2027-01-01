/** What a page is made of, as its real build reports it. A push to any of it means there is newer code. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { openParts } from "../../lib/editor/source/open";

const leaf = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M0 0h8v8z"/></svg>`;
const files = {
  "package.json": `{ "type": "module" }`,
  "src/App.jsx": `import { useState } from "react";
import { green } from "paint";
import { cup } from "@tea/cup/shape";
import { price } from "./prices";
import "./app.css";
export function App() {
  const [count] = useState(1);
  return <main><h1 style={{ color: green }}>{cup}</h1><p>{count * price}</p></main>;
}
`,
  "src/prices.js": "export const price = 5;",
  // A picture written out in full is longer than any path may be.
  "src/app.css": `@import "./theme.css";
main { background: url("data:image/png;base64,${"iVBORw0KGgo".repeat(1000)}") }
h1 { background: url(./leaf.svg) } p { background: url("data:image/svg+xml,${"%3Cpath/%3E".repeat(60)}"); filter: url(#soft) }
`,
  "src/theme.css": ":root { --ink: #111 }",
  "src/leaf.svg": leaf,
  "src/Unused.jsx": "export const Unused = () => <p>Nobody draws this</p>;",
  "node_modules/paint/package.json": `{ "name": "paint", "version": "1.0.0", "main": "index.js" }`,
  "node_modules/paint/index.js": `export { green } from "./lib/green.js";`,
  "node_modules/paint/lib/green.js": `export const green = "#0a7";`,
  "node_modules/@tea/cup/package.json": `{ "name": "@tea/cup", "version": "1.0.0" }`,
  "node_modules/@tea/cup/shape.js": `export { cup } from "clay";`,
  "node_modules/@tea/cup/node_modules/clay/package.json": `{ "name": "clay", "version": "1.0.0", "main": "index.js" }`,
  "node_modules/@tea/cup/node_modules/clay/index.js": `export const cup = "Cup";`,
  "node_modules/idle/package.json": `{ "name": "idle", "version": "1.0.0" }`,
};

test("a page is made of the files and packages its build read, and its styles can hold whole pictures", async context => {
  const folder = mkdtempSync(join(tmpdir(), "studio-inputs-"));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  for (const name of ["react", "react-dom", "vite"]) symlinkSync(resolve("node_modules", name), join(folder, "node_modules", name), "dir");
  const { reads, page } = await openParts({ folder, file: "src/App.jsx", name: "App" });
  assert.match(page.styles.join(), /data:image\/png;base64,iVBOR/);
  // The packages this test borrows are kept outside the folder.
  assert.deepEqual(reads.filter(path => !path.startsWith("..")), [
    "node_modules/@tea/cup", "node_modules/@tea/cup/node_modules/clay", "node_modules/paint",
    "src/App.jsx", "src/app.css", "src/leaf.svg", "src/prices.js", "src/theme.css",
  ]);
  assert(reads.some(path => path.startsWith("..") && path.endsWith("/node_modules/react")), reads.join("\n"));
});
