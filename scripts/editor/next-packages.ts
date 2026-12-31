import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openParts } from "../../lib/editor/source/open";
import { issues } from "../../lib/editor/source/issues";

// Model a dual-purpose package like Clerk or Sentry. Exercise the actual
// bundler so both dead re-exports and surviving imports are tested.
export async function packageBoundaries() {
  // Vite sets NODE_ENV during build. Do not let it change the next npm ci.
  const env = process.env;
  const folder = mkdtempSync(join(process.cwd(), "build/next-package-"));
  const pkg = join(folder, "node_modules/mixed");
  const file = "Card.tsx";
  try {
    process.env = { ...env };
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "mixed", type: "module", sideEffects: false,
      browser: { "node:fs": false, "server-only": false, "next/headers": false } }));
    writeFileSync(join(pkg, "index.js"), [
      'export const label = "Browser label";',
      'export { session } from "./server.js";',
      'export { load } from "./dynamic.js";',
      'export { native } from "./native.js";',
      'export { secret } from "./private.js";',
    ].join("\n"));
    writeFileSync(join(pkg, "native.js"), 'import crypto from "crypto"; export const native = () => crypto.randomUUID();');
    writeFileSync(join(pkg, "private.js"), 'import "server-only"; export const secret = () => "private";');
    writeFileSync(join(pkg, "dynamic.js"), 'export const load = () => import("node:fs");');
    writeFileSync(join(pkg, "server.js"), [
      'import { cookies } from "next/headers";',
      'export const session = () => cookies();',
    ].join("\n"));
    const build = (key: string) => {
      writeFileSync(join(folder, file), `"use client";
import { ${key} } from "mixed";
export function Card(){ return <button>{${key === "label" ? key : key + "()"}}</button> }`);
      return openParts({ folder, file, next: true }, "");
    };
    const { page } = await build("label");
    assert.match(page.main, /Browser label/);
    assert.doesNotMatch(page.main, /studio-server:|next\/headers|node:fs/);
    for (const key of ["session", "load", "secret", "native"]) await assert.rejects(build(key), { message: issues.server });

    // Parsing imported .js as JSX must still run the app's server-only checks.
    writeFileSync(join(folder, "Child.js"), '"use server"; export async function Child() { return <span>Private</span> }');
    writeFileSync(join(folder, file), 'import { Child } from "./Child.js";\nexport function Card() { return <Child/> }');
    await assert.rejects(openParts({ folder, file, next: true }, ""), { message: issues.server });

    // Next compiles JSX even when the app's tsconfig keeps it for another tool.
    writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "preserve", allowJs: true }, include: ["**/*.js", "**/*.tsx"] }));
    writeFileSync(join(folder, "Child.js"), 'export function Child() { return <mark>Kept in JavaScript</mark> }');
    const kept = await openParts({ folder, file, next: true }, "");
    assert.match(kept.page.main, /Kept in JavaScript/);
    assert.doesNotMatch(kept.page.main, /<mark>/);
  } finally {
    process.env = env;
    rmSync(folder, { recursive: true, force: true });
  }
  console.log("PASS unused package server branches removed, live server imports refused");
}
