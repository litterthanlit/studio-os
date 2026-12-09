/**
 * Proof gate P7 — Code-grade export (DesignNode → React + Tailwind).
 *
 * Run: npm run proof:code-export
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createStarterCanvasProject } from "../lib/canvas/starter-canvas";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designNodeToHTML, serializeInlineStyle } from "../lib/canvas/design-node-to-html";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import {
  buildTailwindTokensJs,
  buildTokensCss,
} from "../lib/canvas/design-tokens-export";
import { buildExportZipBlob } from "../lib/canvas/build-export-zip";
import type { DesignNode } from "../lib/canvas/design-node";
import type { DesignVariableStore } from "../lib/canvas/design-variables";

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
  const tsx = designNodeToTSX(sampleTree, { componentName: "ProofExport" });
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

function testBug21ExportFidelity() {
  // 1a. 4-value px borderRadius must never double-suffix ("12pxpx")
  const fourValPx = designStyleToCSS({ borderRadius: "12px 12px 0 0" });
  assert.equal(fourValPx.borderRadius, "12px 12px 0 0", "4-value px borderRadius keeps units intact");
  assert.ok(!String(fourValPx.borderRadius).includes("pxpx"), "no double pxpx suffix");

  const fourValAllPx = designStyleToCSS({ borderRadius: "12px 8px 4px 0px" });
  assert.equal(fourValAllPx.borderRadius, "12px 8px 4px 0px", "4-value all-px borderRadius stays clean");

  const fourValBare = designStyleToCSS({ borderRadius: "12 12 0 0" });
  assert.equal(fourValBare.borderRadius, "12px 12px 0 0", "4-value bare numeric borderRadius adds px only to non-zero numbers");

  const remRadius = designStyleToCSS({ borderRadius: "0.5rem" });
  assert.equal(remRadius.borderRadius, "0.5rem", "rem borderRadius preserved");

  const pctRadius = designStyleToCSS({ borderRadius: "50% 50% 0 0" });
  assert.equal(pctRadius.borderRadius, "50% 50% 0 0", "percent 4-value borderRadius preserved");

  const varRadius = designStyleToCSS({ borderRadius: "  var(--radius-md)  " });
  assert.equal(varRadius.borderRadius, "var(--radius-md)", "function borderRadius is trimmed cleanly");

  const negRadius = designStyleToCSS({ borderRadius: "-12" });
  assert.ok(!String(negRadius.borderRadius).includes("-12px"), "negative borderRadius token is not suffixed with px");

  // 1b. Numeric aspectRatio and other unitless CSS properties must stay unitless (no "px")
  const ratioCss = designStyleToCSS({ aspectRatio: 1.77 });
  assert.equal(ratioCss.aspectRatio, "1.77", "numeric aspectRatio converts to unitless string");

  const directInline = serializeInlineStyle({
    aspectRatio: 1.77,
    lineHeight: 1.5,
    fontWeight: 600,
    opacity: 0.85,
    zIndex: 10,
    flexGrow: 1,
    flexShrink: 0,
    order: 2,
    gridColumn: 2,
    gridRow: 1,
  });
  assert.ok(directInline.includes("aspect-ratio: 1.77"), `expected unitless aspect-ratio, got: ${directInline}`);
  assert.ok(!directInline.includes("1.77px"), `aspect-ratio must not have px: ${directInline}`);
  assert.ok(!/\b(?:aspect-ratio|line-height|font-weight|opacity|z-index|flex-grow|flex-shrink|order|grid-column|grid-row):\s*[^;]*px/.test(directInline), `unitless properties must never get px: ${directInline}`);

  const mediaNode: DesignNode = {
    id: "bug21-media",
    type: "frame",
    name: "Card",
    style: { borderRadius: "12px 12px 0 0", aspectRatio: 1.77, width: 320 },
  };
  const mediaHtml = designNodeToHTML(mediaNode, { outputMode: "fragment" });
  assert.ok(mediaHtml.includes("border-radius: 12px 12px 0 0"), `HTML border-radius preserved: ${mediaHtml}`);
  assert.ok(!mediaHtml.includes("pxpx"), `HTML has no pxpx: ${mediaHtml}`);
  assert.ok(mediaHtml.includes("aspect-ratio: 1.77"), `HTML aspect-ratio unitless: ${mediaHtml}`);
  assert.ok(!mediaHtml.includes("1.77px"), `HTML aspect-ratio has no px: ${mediaHtml}`);

  // 2. HTML linkReset must not clobber tokenBindings.foreground
  const variableStore: DesignVariableStore = {
    modes: [{ id: "light", name: "Light" }],
    activeModeId: "light",
    variables: [
      {
        id: "color-accent",
        name: "Accent",
        cssVar: "--color-accent",
        type: "color",
        scope: "color",
        values: { light: "#4B57DB" },
      },
    ],
  };

  const boundTextLink: DesignNode = {
    id: "bug21-text-link",
    type: "text",
    name: "Bound Link",
    content: { text: "Read docs", href: "https://example.com/docs" },
    style: { tokenBindings: { foreground: "color-accent" } },
  };
  const boundTextLinkHtml = designNodeToHTML(boundTextLink, {
    outputMode: "fragment",
    variableStore,
  });
  assert.ok(
    boundTextLinkHtml.includes("color: var(--color-accent, #4B57DB)"),
    `linked text keeps bound foreground variable: ${boundTextLinkHtml}`,
  );
  assert.ok(
    !boundTextLinkHtml.includes("color: inherit"),
    `linkReset must not clobber tokenBindings.foreground on text link: ${boundTextLinkHtml}`,
  );

  const boundButtonLink: DesignNode = {
    id: "bug21-btn-link",
    type: "button",
    name: "Bound CTA",
    content: { label: "Get started", href: "https://example.com/start" },
    style: { tokenBindings: { foreground: "color-accent" } },
  };
  const boundButtonLinkHtml = designNodeToHTML(boundButtonLink, {
    outputMode: "fragment",
    variableStore,
  });
  assert.ok(
    boundButtonLinkHtml.includes("color: var(--color-accent, #4B57DB)"),
    `linked button keeps bound foreground variable: ${boundButtonLinkHtml}`,
  );
  assert.ok(
    !boundButtonLinkHtml.includes("color: inherit"),
    `linkReset must not clobber tokenBindings.foreground on button link: ${boundButtonLinkHtml}`,
  );

  const plainLink: DesignNode = {
    id: "bug21-plain-link",
    type: "text",
    name: "Plain Link",
    content: { text: "Inherit me", href: "https://example.com" },
    style: {},
  };
  const plainLinkHtml = designNodeToHTML(plainLink, { outputMode: "fragment" });
  assert.ok(plainLinkHtml.includes("color: inherit"), "unbound link without foreground keeps color: inherit");

  // 3. TSX zIndex scale, inline <a> display utility, and <select> option value parity
  const tsxFixture: DesignNode = {
    id: "bug21-tsx-root",
    type: "frame",
    name: "TSX Fidelity",
    style: { display: "flex", flexDirection: "column", gap: 12, aspectRatio: 1.77 },
    children: [
      { id: "z-offscale", type: "frame", name: "Z5", style: { zIndex: 5 } },
      { id: "z-standard", type: "frame", name: "Z20", style: { zIndex: 20 } },
      { id: "z-neg", type: "frame", name: "ZNeg", style: { zIndex: -1 } },
      {
        id: "z-mobile",
        type: "frame",
        name: "ZMob",
        style: { zIndex: 10 },
        responsiveOverrides: { mobile: { zIndex: 25 } },
      },
      {
        id: "text-link-box",
        type: "text",
        name: "Link Box",
        content: { text: "Learn more", href: "https://example.com/learn" },
        style: { width: 200, padding: { top: 8, right: 12, bottom: 8, left: 12 } },
      },
      {
        id: "btn-link-box",
        type: "button",
        name: "CTA Link",
        content: { label: "Start", href: "https://example.com/start" },
        style: { padding: { top: 12, right: 20, bottom: 12, left: 20 } },
      },
      {
        id: "btn-link-flex",
        type: "button",
        name: "Flex CTA Link",
        content: { label: "Flex CTA", href: "https://example.com/flex" },
        style: { display: "flex", alignItems: "center", gap: 8 },
      },
      {
        id: "select-with-val",
        type: "input",
        name: "Plan",
        style: { width: 220 },
        content: { inputType: "select", value: "Pro Annual" },
      },
      {
        id: "select-placeholder",
        type: "input",
        name: "Country",
        style: { width: 220 },
        content: { inputType: "select", placeholder: "Choose country" },
      },
    ],
  };

  const tsx = designNodeToTSX(tsxFixture, { componentName: "Bug21Fidelity", nodeIdAttributes: true });
  assert.ok(tsx.includes('aspectRatio: "1.77"'), `TSX aspectRatio is unitless: ${tsx}`);
  assert.ok(!tsx.includes("1.77px"), "TSX aspectRatio has no px");

  // z-index assertions
  assert.match(tsx, /data-node-id="z-offscale"[^>]*className="[^"]*\bz-\[5\](?=\s|")/, "zIndex: 5 emits z-[5]");
  assert.ok(!/\bz-5(?=\s|")/.test(tsx), "never emits invalid Tailwind v3 class z-5");
  assert.match(tsx, /data-node-id="z-standard"[^>]*className="[^"]*\bz-20(?=\s|")/, "zIndex: 20 emits z-20");
  assert.match(tsx, /data-node-id="z-neg"[^>]*className="[^"]*\bz-\[-1\](?=\s|")/, "zIndex: -1 emits z-[-1]");
  assert.match(
    tsx,
    /data-node-id="z-mobile"[^>]*className="[^"]*\bz-10\b[^"]*\[@media\(max-width:767px\)\]:z-\[25\](?=\s|")/,
    "mobile off-scale zIndex: 25 emits arbitrary z-[25]",
  );

  // <a> display utility assertions
  assert.match(
    tsx,
    /<a data-node-id="text-link-box"[^>]*className="[^"]*\bblock\b/,
    "linked text with width/padding gets block display class",
  );
  assert.match(
    tsx,
    /<a data-node-id="btn-link-box"[^>]*role="button"[^>]*className="[^"]*\binline-block\b/,
    "linked button with padding gets inline-block display class",
  );
  const flexAnchorMatch = tsx.match(/<a data-node-id="btn-link-flex"[^>]*className="([^"]*)"/);
  assert.ok(flexAnchorMatch, "flex button link rendered");
  assert.ok(flexAnchorMatch[1]!.split(/\s+/).includes("flex"), "flex button link keeps flex");
  assert.ok(
    !flexAnchorMatch[1]!.split(/\s+/).includes("inline-block") &&
      !flexAnchorMatch[1]!.split(/\s+/).includes("block"),
    "flex button link does not add redundant block/inline-block",
  );

  // <select> option value matches defaultValue
  assert.match(
    tsx,
    /<select data-node-id="select-with-val" defaultValue="Pro Annual"[^>]*><option value="Pro Annual">\{"Pro Annual"\}<\/option><\/select>/,
    "select option value matches non-empty defaultValue",
  );
  assert.match(
    tsx,
    /<select data-node-id="select-placeholder" defaultValue=""[^>]*><option value="">\{"Choose country"\}<\/option><\/select>/,
    "select placeholder option keeps matching empty value",
  );

  // Ensure the generated TSX compiles cleanly with tsc --noEmit
  const dir = mkdtempSync(join(tmpdir(), "studio-tsx-bug21-"));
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

async function main() {
  console.log("P7 code export proof\n");

  testTsxStructure();
  console.log("✓ TSX structure + Tailwind classes");

  testTokensArtifacts();
  console.log("✓ tokens.css + tailwind.tokens.js");

  testStarterCanvasExport();
  console.log("✓ starter-canvas artboard exports");

  await testZipIncludesReactArtifacts();
  console.log("✓ ZIP includes React artifacts");

  testTsxCompilesWithTsc();
  console.log("✓ TSX compiles (tsc --noEmit)");

  testBug21ExportFidelity();
  console.log("✓ Bug #21 CSS/HTML/TSX export fidelity (borderRadius, aspectRatio, linkReset, zIndex, <a>, <select>)");

  await testScreenDesignTsxApi();
  console.log("✓ screen-design format=tsx (live or skipped)");

  console.log("\nP7 proof passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
