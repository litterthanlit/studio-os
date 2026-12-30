import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import common from "./next-common.json";

export const nextFixtures = ["fresh-next", "next-common", "next-workspace"] as const;
export type NextFixture = typeof nextFixtures[number];

export function fixture(name: NextFixture | "vite" | "large") {
  const next = name !== "vite" && name !== "large";
  const workspace = name === "next-workspace";
  const dir = workspace ? "scripts/editor/next-workspace" : next ? "scripts/editor/fresh-next" : "scripts/cloud/runner/vite";
  const file = workspace ? "src/ui/HarvestCard.jsx" : next ? "app/page.tsx" : "src/Checkout.jsx";
  const root = workspace ? "apps/shop" : "";
  const files: Record<string, Buffer> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const key = relative(dir, path).replaceAll("\\", "/").replace(/\.fixture$/, "");
    if (entry.isFile() && !/(^|\/)(node_modules|\.)/.test(key)) files[key] = readFileSync(path);
  }
  if (next && !workspace) assert(files["eslint.config.mjs"], "Use the generated Next.js lint config");
  if (name === "next-common") {
    // The exact npm --save-exact additions to the starter lock. Keep one
    // copy of the other 442 entries and actually render both dependencies.
    const pkg = JSON.parse(files["package.json"].toString());
    const lock = JSON.parse(files["package-lock.json"].toString());
    for (const [id, entry] of Object.entries(common)) {
      pkg.dependencies[id] = lock.packages[""].dependencies[id] = entry.version;
      lock.packages["node_modules/" + id] = entry;
    }
    files["package.json"] = Buffer.from(JSON.stringify(pkg, null, 2));
    files["package-lock.json"] = Buffer.from(JSON.stringify(lock, null, 2));
    files[file] = Buffer.from('import { BookOpen } from "lucide-react";\nimport clsx from "clsx";\n' +
      files[file].toString().replace("Documentation", '<BookOpen className={clsx("book", "size-4")} /> Documentation'));
  }
  // Distinct editable source parts plus a repeated list, both in the live frame.
  const lines = Array.from({ length: 800 }, (_, n) => `<span>Line ${n + 1}</span>`).join("\n");
  if (name === "large") files[file] = Buffer.from(`import React from "react";
export default function Report() {
  return <main style={{ padding: 24 }}>
    <h1 style={{ fontSize: 32 }}>Quarterly results</h1>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(6,1fr)" }}>
      ${lines}
      {Array.from({length: 1500}, (_, i) => <div key={i}><b>{i}</b><span> units</span></div>)}
    </div>
  </main>;
}`);
  if (workspace) {
    const path = root + "/" + file;
    files[path] = Buffer.from(files[path].toString()
      .replace("<h2 ", "<h1 ").replace("</h2>", "</h1>")
      .replace("</article>", `<div>${lines}</div></article>`));
  }
  return { next, files, file, root, size: workspace ? 24 : next ? 30 : name === "large" ? 32 : 52 };
}
