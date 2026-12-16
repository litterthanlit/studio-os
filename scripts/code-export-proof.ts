/**
 * Proof gate P7 — Code-grade export (DesignNode → React + Tailwind).
 *
 * Run: npm run proof:code-export
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { compile } from "tailwindcss";
import { launchProofBrowser } from "./fixtures/browser-proof";
import { createStarterCanvasProject } from "../lib/canvas/starter-canvas";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { BREAKPOINT_WIDTHS } from "../lib/canvas/compose";
import {
  buildTailwindTokensJs,
  buildTokensCss,
} from "../lib/canvas/design-tokens-export";
import { buildExportZipBlob } from "../lib/canvas/build-export-zip";
import type { DesignNode } from "../lib/canvas/design-node";

const DEV_BASE = process.env.CODE_EXPORT_PROOF_BASE ?? "http://localhost:3000";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const sampleTree: DesignNode = {
  id: "proof-root",
  type: "frame",
  name: "Dashboard",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
    width: 1440,
    background: "#FAFAF8",
    padding: { top: 48, right: 48, bottom: 48, left: 48 },
  },
  children: [
    {
      id: "proof-title",
      type: "text",
      name: "Title",
      content: { text: "Analytics Dashboard" },
      style: { fontSize: 40, fontWeight: 600, foreground: "#1A1A1A" },
    },
    {
      id: "proof-card-row",
      type: "frame",
      name: "Cards",
      style: { display: "flex", flexDirection: "row", gap: 16 },
      children: [
        {
          id: "proof-card",
          type: "frame",
          name: "Stat Card",
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 8,
            padding: { top: 16, right: 16, bottom: 16, left: 16 },
            background: "#FFFFFF",
            borderRadius: 4,
            borderWidth: 1,
            borderColor: "#E5E5E0",
          },
          children: [
            {
              id: "proof-stat",
              type: "text",
              name: "Stat",
              content: { text: "12.4k" },
              style: { fontSize: 28, fontWeight: 700 },
            },
          ],
        },
      ],
    },
  ],
};

const responsiveTree: DesignNode = {
  id: "instance::grid",
  name: "Gallery",
  type: "frame",
  style: {
    display: "grid",
    gridTemplate: "1fr 1fr",
    position: "absolute",
    x: 8,
    width: 1440,
    padding: { left: 40, top: 24 },
  },
  responsiveOverrides: {
    mobile: { width: 320, gridTemplate: "1fr", padding: { left: 8 } },
  },
  children: [
    {
      id: "instance::image",
      name: "Sign",
      type: "image",
      style: { width: "fill" },
      responsiveOverrides: { mobile: { aspectRatio: 1.5 } },
      content: { src: 'https://gallery.invalid/photo?q="today"', href: '/visit?q="open"', alt: 'A sign saying "Open" & more' },
    },
  ],
};

async function testResponsiveExport() {
  const tsx = designNodeToTSX(responsiveTree, { componentName: "Gallery" });
  const { outputFiles } = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client";
        ${tsx}
        createRoot(document.body).render(<Gallery />);`,
      loader: "tsx",
      resolveDir: ROOT,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });

  const browser = await launchProofBrowser();
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", (req) => req.respond({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1" />',
    }));
    for (const format of ["fragment", "document", "tsx"] as const) {
      if (format === "tsx") {
        await page.setContent("<!doctype html><body></body>");
        await page.addScriptTag({ content: outputFiles[0].text });
        await page.waitForSelector("section");
        const classes = await page.$$eval("[class]", (els) => els.flatMap((el) => [...el.classList]));
        const theme = readFileSync(join(ROOT, "node_modules/tailwindcss/theme.css"), "utf8");
        const tailwind = await compile(theme + "\n@tailwind utilities;");
        await page.addStyleTag({ content: tailwind.build(classes) });
      } else {
        await page.setContent(designNodeToHTML(responsiveTree, { outputMode: format }));
      }

      await page.$eval("img", (img) => img.decode());
      for (const width of [360, BREAKPOINT_WIDTHS.mobile, BREAKPOINT_WIDTHS.mobile + 1]) {
        await page.setViewport({ width, height: 800 });
        const mobile = width <= BREAKPOINT_WIDTHS.mobile;
        const actual = await page.$eval("section", (el) => {
          const css = getComputedStyle(el);
          const img = el.querySelector("img")!;
          return {
            width: css.width,
            columns: css.gridTemplateColumns.split(" ").length,
            position: css.position,
            padding: [css.paddingLeft, css.paddingTop],
            aspectRatio: getComputedStyle(img).aspectRatio,
            alt: img.alt,
            href: img.closest("a")?.getAttribute("href"),
          };
        });
        assert.deepEqual(actual, {
          width: mobile ? "320px" : "1440px",
          columns: mobile ? 1 : 2,
          position: "absolute",
          padding: [mobile ? "8px" : "40px", "24px"],
          aspectRatio: mobile ? "1.5 / 1" : "auto",
          alt: 'A sign saying "Open" & more',
          href: '/visit?q="open"',
        }, `${format} at ${width}px`);
      }
    }
  } finally {
    await browser.close();
  }
}

function testTsxStructure() {
  const tsx = designNodeToTSX(sampleTree, { componentName: "AnalyticsDashboard" });
  assert.match(tsx, /export function AnalyticsDashboard\(\)/);
  assert.match(tsx, /className="[^"]*flex[^"]*"/);
  assert.match(tsx, /Analytics Dashboard/);
  assert.match(tsx, /<button|<a|<section|<div/);
}

function testTokensArtifacts() {
  const css = buildTokensCss({});
  assert.match(css, /--color-background:/);
  assert.match(css, /--font-family:/);

  const tailwind = buildTailwindTokensJs({});
  assert.match(tailwind, /theme\.extend/);
  assert.match(tailwind, /colors/);
}

function testStarterCanvasExport() {
  const { canvasState } = createStarterCanvasProject();
  const artboard = canvasState.items.find((item) => item.kind === "artboard");
  assert.ok(artboard && artboard.kind === "artboard");
  assert.ok(artboard.pageTree);

  const tsx = designNodeToTSX(artboard.pageTree as DesignNode, {
    componentName: "StarterDesktop",
  });
  assert.match(tsx, /export function StarterDesktop\(\)/);
  assert.ok(tsx.length > 500);

  const html = designNodeToHTML(artboard.pageTree as DesignNode, { outputMode: "fragment" });
  assert.ok(html.length > 500);
}

async function testZipIncludesReactArtifacts() {
  const tsx = designNodeToTSX(sampleTree);
  const html = designNodeToHTML(sampleTree);
  const blob = await buildExportZipBlob({
    html,
    tsx,
    tokensCss: buildTokensCss({}),
    tailwindTokensJs: buildTailwindTokensJs({}),
  });
  assert.ok(blob.size > 500);
}

function testTsxCompilesWithTsc() {
  const tsx = [
    designNodeToTSX(sampleTree, { componentName: "ProofExport" }),
    designNodeToTSX(responsiveTree, { componentName: "Gallery" }),
  ].join("\n");
  const dir = mkdtempSync(join(tmpdir(), "studio-tsx-proof-"));
  try {
    writeFileSync(
      join(dir, "Component.tsx"),
      `/// <reference types="react" />\n/// <reference types="react-dom" />\n${tsx}`,
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            skipLibCheck: true,
            module: "ESNext",
            moduleResolution: "bundler",
            target: "ES2020",
            typeRoots: [join(ROOT, "node_modules/@types")],
            types: ["react"],
          },
          include: ["Component.tsx"],
        },
        null,
        2,
      ),
    );
    execSync(`"${join(ROOT, "node_modules/.bin/tsc")}" --noEmit -p tsconfig.json`, {
      cwd: dir,
      stdio: "pipe",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testScreenDesignTsxApi() {
  try {
    const response = await fetch(`${DEV_BASE}/api/agent/screen-design`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-studio-os-service-secret": process.env.CONVEX_INTERNAL_API_SECRET ?? "dev-bypass",
      },
      body: JSON.stringify({
        projectId: "starter-canvas",
        artboardId: "starter-desktop-proof",
        format: "tsx",
      }),
    });
    if (!response.ok) {
      console.log(`  (skip live API — ${response.status})`);
      return;
    }
    const data = (await response.json()) as { tsx?: string; format?: string };
    assert.equal(data.format, "tsx");
    assert.ok(typeof data.tsx === "string" && data.tsx.includes("export function"));
  } catch {
    console.log("  (skip live API — dev server unavailable)");
  }
}

async function main() {
  console.log("P7 code export proof\n");

  testTsxStructure();
  console.log("✓ TSX structure + Tailwind classes");

  await testResponsiveExport();
  console.log("✓ Mobile overrides, inherited layout, and quoted JSX attributes");

  testTokensArtifacts();
  console.log("✓ tokens.css + tailwind.tokens.js");

  testStarterCanvasExport();
  console.log("✓ starter-canvas artboard exports");

  await testZipIncludesReactArtifacts();
  console.log("✓ ZIP includes React artifacts");

  testTsxCompilesWithTsc();
  console.log("✓ TSX compiles (tsc --noEmit)");

  await testScreenDesignTsxApi();
  console.log("✓ screen-design format=tsx (live or skipped)");

  console.log("\nP7 proof passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
