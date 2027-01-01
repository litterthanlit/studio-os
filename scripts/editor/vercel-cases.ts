/** The apps for the real Vercel run and its browser replay. Trusted, public files only. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { digest } from "../../lib/cloud/edits";
import type { WorkshopServices } from "../../lib/editor/cloud/session";
import type { Checkout, Example } from "./next-journey";

type BuildInput = Parameters<WorkshopServices["build"]>[0];
type Files = Record<string, Buffer>;
export type Case = {
  checkout: Checkout; example: Example; framework: "next" | "vite";
  /** The element to edit, found by its line in the component's source. */
  mark: string;
};
const matter = "3a35c6cdf7f02789d13c2e9b04e8e78b939c7a3e";

function folder(dir: string, only = "") {
  const files: Files = {};
  for (const entry of readdirSync(join(dir, only), { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const key = relative(dir, path).replaceAll("\\", "/").replace(/\.fixture$/, "");
    if (entry.isFile() && !/(^|\/)(node_modules\/|\.)/.test(key)) files[key] = readFileSync(path);
  }
  return files;
}

// Matter UI's public components, lockfile and tokens. Its own Vite config and
// scripts read files above the app, which the editor doesn't upload, so this
// uses the ordinary React and Tailwind setup that an installed copy has.
function matterApp() {
  const local = process.env.STUDIO_MATTER_CHECKOUT;
  const dir = local ?? mkdtempSync(join(tmpdir(), "matter-"));
  if (!local) {
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore", timeout: 60_000 });
    git("init");
    git("fetch", "--depth=1", "https://github.com/litterthanlit/litt.md.git", matter);
    git("checkout", "FETCH_HEAD");
  }
  assert.equal(execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim(), matter);
  const files = folder(dir, "gallery");
  const assets = join(dir, "skills/matter-ui/assets");
  assert(existsSync(assets));
  files["gallery/src/styles/tokens.css"] = readFileSync(join(assets, "tokens.css"));
  files["gallery/src/styles/matter.css"] = readFileSync(join(assets, "tailwind.css"));
  const pkg = JSON.parse(files["gallery/package.json"].toString());
  pkg.scripts = { dev: "vite", build: "vite build" };
  files["gallery/package.json"] = Buffer.from(JSON.stringify(pkg, null, 2));
  files["gallery/vite.config.ts"] = Buffer.from(`import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
export default {
  plugins: [react(), tailwindcss()],
  define: { __MATTER_UI_VERSION__: '"0.5"', __GALLERY_VERSION__: '"0.2.0"' },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
};
`);
  return files;
}

function newer(files: Files, path: string, before: string, after: string, text: string) {
  const source = files[path].toString();
  assert.equal(source.split(before).length, 2, "Expected one place to change in " + path);
  return { files: { ...files, [path]: Buffer.from(source.replace(before, after)) }, commit: "f".repeat(40), text };
}

const forbidden = /unrelated-sibling|apps\/other/;
/** Each app is prepared on its own, so one that cannot be fetched fails alone. */
export const cases: Record<string, () => Case> = {
  "next-starter"() {
    const next = folder("scripts/editor/fresh-next");
    const heading = '<h1 className="max-w-xs text-3xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">';
    return {
      framework: "next", mark: heading,
      checkout: { files: next, root: "", repo: "test/fresh-next", commit: "b".repeat(40), folders: [], forbidden,
        newer: newer(next, "app/page.tsx", "Looking for a starting point", "Looking for newer code", "Looking for newer code or more instructions?") },
      example: { name: "next-starter", file: "app/page.tsx", component: "default", selector: "h1", text: "To get started, edit the page.tsx file.",
        font: "Geist", size: 30, edit: 36, change: { before: heading, after: heading.slice(0, -1) + " style={{ fontSize: 36 }}>" } },
    };
  },
  "next-workspace"() {
    const shop = folder("scripts/editor/next-workspace");
    return {
      framework: "next", mark: "<h2 className={styles.title}>",
      checkout: { files: shop, root: "apps/shop", repo: "test/shop", commit: "a".repeat(40),
        folders: ["apps/shop", "packages/content", "packages/labels"], forbidden },
      example: { name: "next-workspace", file: "src/ui/HarvestCard.jsx", component: "HarvestCard", selector: "h2", text: "Spring harvest",
        font: "Inter", size: 24, edit: 32, change: { file: "src/ui/HarvestCard.module.css", before: "font-size: 24px", after: "font-size: 32px" } },
    };
  },
  "vite-checkout"() {
    const vite = folder("scripts/cloud/runner/vite");
    return {
      framework: "vite", mark: "<h1>Spring sencha</h1>",
      checkout: { files: vite, root: "", repo: "test/flora", commit: "c".repeat(40), folders: [], forbidden,
        newer: newer(vite, "src/Checkout.jsx", "One tin of loose leaf", "Two tins of loose leaf", "Two tins of loose leaf") },
      example: { name: "vite-checkout", file: "src/Checkout.jsx", component: "default", selector: "h1", text: "Spring sencha",
        size: 52, edit: 60, change: { before: "<h1>Spring", after: "<h1 style={{ fontSize: 60 }}>Spring" } },
    };
  },
  "matter-pagination"() {
    const gallery = matterApp();
    return {
      framework: "vite", mark: '<span className="font-label text-fg">',
      checkout: { files: gallery, root: "gallery", repo: "litterthanlit/litt.md", commit: matter, folders: ["gallery"], forbidden,
        newer: newer(gallery, "gallery/src/worlds/flat/pagination.tsx", "          Next\n", "          Next page\n", "Next page") },
      example: { name: "matter-pagination", file: "src/components/pagination.tsx", component: "Pagination",
        drawnIn: "src/worlds/flat/pagination.tsx", props: { label: "Pages of orders", page: 2, pageSize: 20, total: 312 },
        selector: 'p[aria-live="polite"] > span', text: "21 to 40", size: 13, edit: 20,
        change: { file: "src/worlds/flat/pagination.tsx", before: '"font-label text-fg"', after: '"font-label text-fg text-[20px]"' } },
    };
  },
};

/** Names a build by exactly what the sandbox was given. */
export const buildKey = ({ files, rootPath, repo, commit, wanted }: BuildInput) => digest([rootPath, repo, commit,
  { file: wanted.file, name: wanted.name, props: wanted.props ?? {} },
  Object.keys(files).sort().map(path => [path, digest(Buffer.from(files[path]).toString("base64"))])]);
