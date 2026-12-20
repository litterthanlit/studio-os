/**
 * Proof gate 2.1 — the renderer matches the canvas.
 *
 * For six fixtures (editorial hero, app dashboard, mobile form, image article, image overrides at
 * desktop, image article at mobile), render the tree two ways
 * in the same headless Chromium:
 *   A. `renderDesignTree` (export HTML: what the checks, judge and visual loop see)
 *   B. the canvas renderer (`ComposeDocumentViewV6`, server-rendered, non-interactive)
 * and require per-node boxes within 2 px and at most 2% of pixels differing.
 * Also: boxes come back for every node, a second render is a cache hit, and two uncached
 * renders are pixel-identical (determinism).
 *
 * Skips cleanly without Chromium (set PUPPETEER_EXECUTABLE_PATH, or install Playwright's).
 *
 * Run: npm run proof:render-parity
 * Match GitHub Actions locally: npm run proof:render-parity -- --pinned-browser
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { DesignNode } from "../lib/canvas/design-node";
import { walkDesignTree } from "../lib/canvas/design-node";
import { collectDesignFontFamilies, designFontLinkTags } from "../lib/canvas/font-links";
import { ComposeDocumentViewV6 } from "../app/canvas-v1/components/ComposeDocumentViewV6";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import type { Breakpoint } from "../lib/canvas/compose";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { renderDesignTree, renderDocument, type DocumentRender } from "../lib/render/render";

const BOX_TOLERANCE_PX = 2;
const MAX_DIFF_PIXEL_SHARE = 0.02;
/** A pixel differs when any channel differs by more than this (anti-aliasing stays under it). */
const CHANNEL_TOLERANCE = 48;

const pad = (all: number) => ({ top: all, right: all, bottom: all, left: all });

const editorialHero: DesignNode = {
  id: "hero",
  type: "frame",
  name: "Hero",
  style: { display: "flex", flexDirection: "column", gap: 24, padding: pad(96), background: "#F4F1EA", width: 1440 },
  children: [
    { id: "kicker", type: "text", name: "Kicker", style: { fontFamily: "IBM Plex Mono", fontSize: 12, letterSpacing: 1, foreground: "#6B6B6B" }, content: { text: "INDEPENDENT ARCHITECTURE" } },
    { id: "headline", type: "text", name: "Headline", style: { fontFamily: "Instrument Serif", fontSize: 96, lineHeight: 1, foreground: "#1A1A1A", maxWidth: 880 }, content: { text: "Space made with intention." } },
    { id: "lede", type: "text", name: "Lede", style: { fontFamily: "Geist", fontSize: 18, lineHeight: 1.5, foreground: "#4A4A4A", maxWidth: 560 }, content: { text: "We design homes, studios and civic spaces for people who value quiet and craft." } },
    {
      id: "actions",
      type: "frame",
      name: "Actions",
      style: { display: "flex", flexDirection: "row", gap: 12, alignItems: "center" },
      children: [
        { id: "cta", type: "button", name: "CTA", style: { background: "#1A1A1A", foreground: "#FFFFFF", padding: { top: 14, right: 22, bottom: 14, left: 22 }, borderRadius: 4, fontFamily: "Geist", fontSize: 15 }, content: { text: "See the work", href: "#work" } },
        { id: "link", type: "text", name: "Link", style: { fontFamily: "Geist", fontSize: 15, foreground: "#1A1A1A", textDecoration: "underline" }, content: { text: "Studio notes", href: "#notes" } },
      ],
    },
    { id: "rule", type: "divider", name: "Rule", style: { borderColor: "#D9D4C7", borderWidth: 1 } },
  ],
};

const statCard = (id: string, label: string, value: string): DesignNode => ({
  id,
  type: "frame",
  name: label,
  style: { display: "flex", flexDirection: "column", gap: 6, padding: pad(20), background: "#FFFFFF", borderColor: "#E5E5E0", borderWidth: 1, borderRadius: 6 },
  children: [
    { id: `${id}-label`, type: "text", name: "Label", style: { fontFamily: "Inter", fontSize: 12, foreground: "#6B6B6B" }, content: { text: label } },
    { id: `${id}-value`, type: "text", name: "Value", style: { fontFamily: "Inter", fontSize: 28, fontWeight: 600, foreground: "#1A1A1A" }, content: { text: value } },
  ],
});

const appDashboard: DesignNode = {
  id: "dashboard",
  type: "frame",
  name: "Dashboard",
  style: { display: "flex", flexDirection: "column", gap: 24, padding: pad(32), background: "#FAFAF8", width: 1440 },
  children: [
    { id: "title", type: "text", name: "Title", style: { fontFamily: "Inter", fontSize: 24, fontWeight: 600, foreground: "#1A1A1A" }, content: { text: "Billing" } },
    {
      id: "stats",
      type: "frame",
      name: "Stats",
      style: { display: "grid", gridTemplate: "repeat(3, 1fr)", gap: 16 },
      children: [statCard("mrr", "Monthly revenue", "$48,210"), statCard("seats", "Active seats", "1,284"), statCard("churn", "Churn", "1.8%")],
    },
    {
      id: "table",
      type: "frame",
      name: "Invoices",
      style: { display: "flex", flexDirection: "column", background: "#FFFFFF", borderColor: "#E5E5E0", borderWidth: 1, borderRadius: 6 },
      children: ["Oct", "Sep", "Aug"].map((month) => ({
        id: `row-${month}`,
        type: "frame" as const,
        name: `Row ${month}`,
        style: { display: "flex" as const, flexDirection: "row" as const, justifyContent: "space-between" as const, padding: { top: 14, right: 20, bottom: 14, left: 20 } },
        children: [
          { id: `row-${month}-name`, type: "text" as const, name: "Invoice", style: { fontFamily: "Inter", fontSize: 14, foreground: "#1A1A1A" }, content: { text: `${month} 2026 invoice` } },
          { id: `row-${month}-amount`, type: "text" as const, name: "Amount", style: { fontFamily: "Inter", fontSize: 14, foreground: "#1A1A1A" }, content: { text: "$4,120.00" } },
        ],
      })),
    },
  ],
};

const mobileForm: DesignNode = {
  id: "signup",
  type: "frame",
  name: "Sign up",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: pad(24), background: "#FFFFFF", width: 375 },
  children: [
    { id: "form-title", type: "text", name: "Title", style: { fontFamily: "DM Sans", fontSize: 28, fontWeight: 700, foreground: "#111111" }, content: { text: "Create your account" } },
    ...["Name", "Email"].map((label) => ({
      id: `field-${label.toLowerCase()}`,
      type: "frame" as const,
      name: label,
      style: { display: "flex" as const, flexDirection: "column" as const, gap: 6 },
      children: [
        { id: `field-${label.toLowerCase()}-label`, type: "text" as const, name: "Label", style: { fontFamily: "DM Sans", fontSize: 13, foreground: "#555555" }, content: { text: label } },
        { id: `field-${label.toLowerCase()}-box`, type: "frame" as const, name: "Input", style: { height: 44, borderColor: "#D0D0D0", borderWidth: 1, borderRadius: 6, background: "#FAFAFA" } },
      ],
    })),
    { id: "submit", type: "button", name: "Submit", style: { background: "#4B57DB", foreground: "#FFFFFF", padding: { top: 14, right: 16, bottom: 14, left: 16 }, borderRadius: 6, fontFamily: "DM Sans", fontSize: 16 }, content: { text: "Continue" } },
  ],
};

/**
 * A 400x300 picture as a data: URI: the render lockdown and its content policy allow data:
 * images, so it loads offline. Distinct quadrants make a crop or stretch show up in the pixels.
 */
const ARTICLE_IMAGE = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">' +
    '<rect width="200" height="150" fill="#C8553D"/><rect x="200" width="200" height="150" fill="#2D6A4F"/>' +
    '<rect y="150" width="200" height="150" fill="#264653"/><rect x="200" y="150" width="200" height="150" fill="#E9C46A"/>' +
    "</svg>",
).toString("base64")}`;

const articleText = (id: string, text: string): DesignNode => ({
  id,
  type: "text",
  name: "Paragraph",
  style: { fontFamily: "Geist", fontSize: 16, lineHeight: 1.5, foreground: "#1A1A1A" },
  content: { text },
});

/** Every image is followed by text, so a baseline gap below any image moves what comes after it. */
const imageArticle: DesignNode = {
  id: "article",
  type: "frame",
  name: "Article",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: pad(48), background: "#FFFFFF", width: 960 },
  children: [
    { id: "article-title", type: "text", name: "Title", style: { fontFamily: "Geist", fontSize: 40, fontWeight: 600, foreground: "#1A1A1A" }, content: { text: "Field notes from the coast" } },
    { id: "image-fixed", type: "image", name: "Cover", style: { width: "fill", height: 240 }, content: { src: ARTICLE_IMAGE, alt: "Cover" } },
    articleText("after-fixed", "A fixed-height image, cropped to fill the column."),
    { id: "image-auto", type: "image", name: "Figure", style: { width: 320 }, content: { src: ARTICLE_IMAGE, alt: "Figure" } },
    articleText("after-auto", "An image with a width and no height keeps its aspect ratio."),
    {
      // A stretch-aligned column narrower than the article: a link box that stretches shows here.
      id: "gallery",
      type: "frame",
      name: "Gallery",
      style: { display: "flex", flexDirection: "column", gap: 8, width: 600 },
      children: [
        { id: "image-linked", type: "image", name: "Linked", style: { width: 200, height: 150 }, content: { src: ARTICLE_IMAGE, alt: "Linked", href: "#gallery" } },
        articleText("after-linked", "A linked image is a block too, and its link covers the image only."),
      ],
    },
  ],
};

/**
 * Mobile overrides on images, seen at desktop width: the desktop page keeps the default crop
 * (a mobile object-fit override must not drop it), and a linked image with only a mobile height
 * keeps its natural height.
 */
const imageOverridesDesktop: DesignNode = {
  id: "overrides-article",
  type: "frame",
  name: "Overrides article",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: pad(48), background: "#FFFFFF", width: 960 },
  children: [
    { id: "fit-image", type: "image", name: "Mobile contain", style: { width: 300, height: 300 }, responsiveOverrides: { mobile: { objectFit: "contain" } }, content: { src: ARTICLE_IMAGE, alt: "Mobile contain" } },
    articleText("after-fit-image", "Cropped on desktop."),
    { id: "fit-linked", type: "image", name: "Mobile contain, linked", style: { width: 300, height: 300 }, responsiveOverrides: { mobile: { objectFit: "contain" } }, content: { src: ARTICLE_IMAGE, alt: "Mobile contain, linked", href: "#more" } },
    articleText("after-fit-linked", "Cropped on desktop, linked."),
    { id: "tall-linked", type: "image", name: "Mobile height, linked", style: { width: 320 }, responsiveOverrides: { mobile: { height: 300 } }, content: { src: ARTICLE_IMAGE, alt: "Mobile height, linked", href: "#tall" } },
    articleText("after-tall-linked", "Natural height on desktop, linked."),
  ],
};

/** At mobile width, a linked image with a mobile height and no base height fills its link box. */
const imageMobile: DesignNode = {
  id: "mobile-article",
  type: "frame",
  name: "Mobile article",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: pad(24), background: "#FFFFFF", width: 375 },
  children: [
    { id: "mobile-tall-linked", type: "image", name: "Mobile height, linked", style: { width: 300 }, responsiveOverrides: { mobile: { height: 300 } }, content: { src: ARTICLE_IMAGE, alt: "Mobile height, linked", href: "#tall" } },
    articleText("after-mobile-tall-linked", "Fills a mobile height, linked."),
  ],
};

/** A mobile app shell whose growing body pushes the tab bar to the bottom and grows a row label. */
const mobileShell: DesignNode = {
  id: "mobile-shell",
  type: "frame",
  name: "Mobile shell",
  style: { display: "flex", flexDirection: "column", width: 375, height: 812, background: "#FFFFFF" },
  children: [
    {
      id: "shell-header",
      type: "frame",
      name: "Header",
      style: { display: "flex", flexDirection: "row", alignItems: "center", padding: pad(16), background: "#F5F5F4" },
      children: [
        { id: "shell-title", type: "text", name: "Title", style: { fontFamily: "Inter", fontSize: 18, fontWeight: 600, foreground: "#111111" }, content: { text: "Studio" } },
      ],
    },
    {
      id: "shell-body",
      type: "frame",
      name: "Body",
      style: { display: "flex", flexDirection: "column", flexGrow: 1, background: "#FAFAF8" },
      children: [
        {
          id: "shell-row",
          type: "frame",
          name: "Row",
          style: { display: "flex", flexDirection: "row", alignItems: "center", padding: { top: 16, right: 16, bottom: 16, left: 16 } },
          children: [
            { id: "shell-row-label", type: "text", name: "Label", style: { fontFamily: "Inter", fontSize: 14, flexGrow: 1, foreground: "#111111" }, content: { text: "Notifications" } },
            { id: "shell-row-value", type: "text", name: "Value", style: { fontFamily: "Inter", fontSize: 14, foreground: "#6B6B6B" }, content: { text: "On" } },
          ],
        },
      ],
    },
    {
      id: "shell-tabs",
      type: "frame",
      name: "Tab bar",
      style: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "center", height: 56, background: "#F5F5F4" },
      children: [
        { id: "shell-tab-home", type: "text", name: "Home", style: { fontFamily: "Inter", fontSize: 13, fontWeight: 500, foreground: "#111111" }, content: { text: "Home" } },
      ],
    },
  ],
};

/** IR v7 primitives (icon, input, constrained svg) and multi-layer/inset shadows (G-17). */
const irV7AppWidgets: DesignNode = {
  id: "v7-widgets",
  type: "frame",
  name: "IR v7 Widgets",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
    padding: pad(24),
    background: "#FAFAF8",
    width: 480,
  },
  children: [
    {
      id: "v7-header",
      type: "frame",
      name: "Header",
      style: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
      children: [
        {
          id: "v7-title-row",
          type: "frame",
          name: "Title Row",
          style: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8 },
          children: [
            { id: "v7-icon-trend", type: "icon", name: "Trend Icon", style: { width: 20, height: 20, foreground: "#4B57DB" }, content: { iconName: "trending-up", strokeWidth: 1.75, label: "Trend" } },
            { id: "v7-heading", type: "text", name: "Heading", style: { fontFamily: "Inter", fontSize: 18, fontWeight: 600, foreground: "#1A1A1A" }, content: { text: "Revenue overview" } },
          ],
        },
        { id: "v7-toggle", type: "input", name: "Live toggle", style: { accent: "#4B57DB" }, content: { inputType: "toggle", checked: true } },
      ],
    },
    { id: "v7-search", type: "input", name: "Search", style: { width: "fill", height: 40, fontFamily: "Inter", foreground: "#1A1A1A", background: "#FFFFFF" }, content: { inputType: "search", placeholder: "Filter metrics...", inputState: "focus" } },
    { id: "v7-select", type: "input", name: "Period", style: { width: "fill", height: 40, fontFamily: "Inter", foreground: "#1A1A1A", background: "#FFFFFF" }, content: { inputType: "select", value: "Last 30 days" } },
    {
      id: "v7-chart-card",
      type: "frame",
      name: "Chart Card",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 12,
        padding: pad(16),
        background: "#FFFFFF",
        borderRadius: 8,
        borderWidth: 1,
        borderColor: "#E5E5E0",
        shadow: "0 1px 2px rgba(0, 0, 0, 0.06), 0 6px 16px rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.8)",
      },
      children: [
        { id: "v7-chart-label", type: "text", name: "Chart Label", style: { fontFamily: "Inter", fontSize: 13, foreground: "#6B6B6B" }, content: { text: "Weekly active seats" } },
        {
          id: "v7-sparkline",
          type: "svg",
          name: "Sparkline",
          style: { width: 400, height: 64, foreground: "#4B57DB" },
          content: {
            svgViewBox: "0 0 400 64",
            svgElements: [
              { tag: "line", attrs: { x1: 0, y1: 60, x2: 400, y2: 60, stroke: "#E5E5E0", "stroke-width": 1 } },
              { tag: "polyline", attrs: { points: "4,52 80,44 160,48 240,26 320,30 396,10", stroke: "#4B57DB", "stroke-width": 2.5, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" } },
              { tag: "circle", attrs: { cx: 396, cy: 10, r: 4, fill: "#4B57DB" } },
            ],
          },
        },
      ],
    },
  ],
};

const FIXTURES: { name: string; tree: DesignNode; width: number; breakpoint?: Breakpoint }[] = [
  { name: "editorial hero", tree: editorialHero, width: 1440 },
  { name: "app dashboard", tree: appDashboard, width: 1440 },
  { name: "mobile form", tree: mobileForm, width: 375 },
  { name: "image article", tree: imageArticle, width: 960 },
  { name: "image overrides, desktop", tree: imageOverridesDesktop, width: 960 },
  // The canvas shows a mobile artboard as the tree with its mobile overrides merged in.
  { name: "image article, mobile", tree: imageMobile, width: 375, breakpoint: "mobile" },
  { name: "mobile shell with a growing body", tree: mobileShell, width: 375 },
  { name: "IR v7 widgets (icon, input, svg, multi-layer shadows)", tree: irV7AppWidgets, width: 480 },
];

/** The canvas renderer's markup for a tree, in the same page shell the renderer uses. */
function canvasDocument(tree: DesignNode): string {
  const markup = renderToStaticMarkup(React.createElement(ComposeDocumentViewV6, { tree, interactive: false }));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
${designFontLinkTags(tree, ["Geist"])}
<style>html, body { margin: 0; padding: 0; background: #FAFAF8; } body { font-family: "Geist", system-ui, sans-serif; }
*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }</style>
</head><body>${markup}</body></html>`;
}

async function pixels(dataUrl: string) {
  const { data, info } = await sharp(Buffer.from(dataUrl.split(",")[1]!, "base64")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function diffShare(a: string, b: string) {
  const [pa, pb] = await Promise.all([pixels(a), pixels(b)]);
  const width = Math.min(pa.width, pb.width);
  const height = Math.min(pa.height, pb.height);
  let differing = 0;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ia = (y * pa.width + x) * 4;
      const ib = (y * pb.width + x) * 4;
      if (
        Math.abs(pa.data[ia]! - pb.data[ib]!) > CHANNEL_TOLERANCE ||
        Math.abs(pa.data[ia + 1]! - pb.data[ib + 1]!) > CHANNEL_TOLERANCE ||
        Math.abs(pa.data[ia + 2]! - pb.data[ib + 2]!) > CHANNEL_TOLERANCE
      ) {
        differing++;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  // Area outside the overlap counts as differing: a size mismatch is a parity failure.
  const union = Math.max(pa.width, pb.width) * Math.max(pa.height, pb.height);
  return {
    share: (differing + union - width * height) / union,
    sizeA: `${pa.width}x${pa.height}`, sizeB: `${pb.width}x${pb.height}`,
    differing, bounds: differing ? { left, top, right, bottom } : null,
  };
}

function dumpParityFailurePngs(label: string, expectedDataUrl: string, actualDataUrl: string): void {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const stamp = `${Date.now()}-${process.pid}`;
  const dir = os.tmpdir();
  const expectedPath = path.join(dir, `render-parity-${slug}-${stamp}-expected.png`);
  const actualPath = path.join(dir, `render-parity-${slug}-${stamp}-actual.png`);
  writeFileSync(expectedPath, Buffer.from(expectedDataUrl.split(",")[1]!, "base64"));
  writeFileSync(actualPath, Buffer.from(actualDataUrl.split(",")[1]!, "base64"));
  console.error(`[render-parity] Pixel diff failure (${label}): expected=${expectedPath} actual=${actualPath}`);
}

function boxMismatches(tree: DesignNode, a: DocumentRender, b: DocumentRender): string[] {
  const rootA = a.nodes[tree.id]!.box;
  const rootB = b.nodes[tree.id]!.box;
  const mismatches: string[] = [];
  walkDesignTree(tree, (node) => {
    const boxA = a.nodes[node.id]?.box;
    const boxB = b.nodes[node.id]?.box;
    if (!boxA || !boxB) {
      mismatches.push(`${node.id}: missing in ${boxA ? "canvas" : "renderer"}`);
      return;
    }
    const deltas = [boxA.x - rootA.x - (boxB.x - rootB.x), boxA.y - rootA.y - (boxB.y - rootB.y), boxA.width - boxB.width, boxA.height - boxB.height];
    if (deltas.some((delta) => Math.abs(delta) > BOX_TOLERANCE_PX)) {
      mismatches.push(`${node.id}: renderer ${JSON.stringify(boxA)} vs canvas ${JSON.stringify(boxB)}`);
    }
  });
  return mismatches;
}

function chromiumAvailable(): boolean {
  // Pixel comparisons need a reproducible browser. Only this process uses the
  // lockfile's Chrome for Testing build. The other smoke proofs use system Chrome.
  const pinned = process.env.GITHUB_ACTIONS === "true" || process.argv.includes("--pinned-browser");
  if (!pinned && process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  const executable = chromium.executablePath();
  if (pinned) {
    if (!existsSync(executable)) {
      execFileSync(process.execPath, ["node_modules/playwright/cli.js", "install", "chromium", "--no-shell"], {
        stdio: "inherit",
      });
    }
    console.log("[render-parity]", execFileSync(executable, ["--version"], { encoding: "utf8" }).trim());
  }
  if (existsSync(executable)) {
    process.env.PUPPETEER_EXECUTABLE_PATH = executable;
    return true;
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync);
}

async function main() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP render parity (no Chromium)");
    return;
  }

  // The reported document size is the PNG's size, also when the page is shorter than the
  // viewport: the visual loop scales the judge's bbox fractions (of the PNG) by it.
  const shortTree: DesignNode = {
    id: "short",
    type: "frame",
    name: "Short",
    style: { display: "flex", flexDirection: "column", padding: pad(24), background: "#FFFFFF", width: 1440 },
    children: [{ id: "short-text", type: "text", name: "Text", style: { fontFamily: "Geist", fontSize: 16, foreground: "#1A1A1A" }, content: { text: "One line." } }],
  };
  const short = await renderDesignTree(shortTree, { width: 1440, height: 900 });
  const shortPng = await sharp(Buffer.from(short.png.split(",")[1]!, "base64")).metadata();
  assert.equal(short.document.height, shortPng.height, `short page: document height ${short.document.height} equals the PNG height ${shortPng.height}`);
  assert.equal(short.document.width, shortPng.width, `short page: document width ${short.document.width} equals the PNG width ${shortPng.width}`);
  console.log(`[proof] short page at 1440x900: document ${short.document.width}x${short.document.height} equals the PNG ${shortPng.width}x${shortPng.height}`);

  for (const fixture of FIXTURES) {
    const viewport = { width: fixture.width, height: 720 };
    const rendered = await renderDesignTree(fixture.tree, viewport);
    let nodeCount = 0;
    walkDesignTree(fixture.tree, (node) => {
      nodeCount++;
      assert.ok(rendered.nodes[node.id], `${fixture.name}: renderer returns a box for ${node.id}`);
    });

    const canvas = await renderDocument({
      html: canvasDocument(resolveBreakpointTree(fixture.tree, fixture.breakpoint ?? "desktop")),
      fontFamilies: collectDesignFontFamilies(fixture.tree),
      viewport,
      clipSelector: `[data-node-id="${fixture.tree.id}"]`,
    });
    const rendererClip = await renderDocument({
      html: (await import("../lib/render/render")).buildRenderDocument(fixture.tree),
      fontFamilies: collectDesignFontFamilies(fixture.tree),
      viewport,
      clipSelector: `[data-node-id="${fixture.tree.id}"]`,
    });

    const mismatches = boxMismatches(fixture.tree, rendered, canvas);
    assert.deepEqual(mismatches, [], `${fixture.name}: node boxes within ${BOX_TOLERANCE_PX}px of the canvas`);
    const diff = await diffShare(rendererClip.png, canvas.png);
    if (diff.share > MAX_DIFF_PIXEL_SHARE) {
      dumpParityFailurePngs(`${fixture.name}-canvas-parity`, canvas.png, rendererClip.png);
    }
    assert.ok(
      diff.share <= MAX_DIFF_PIXEL_SHARE,
      `${fixture.name}: ${(diff.share * 100).toFixed(2)}% of pixels differ from the canvas (renderer ${diff.sizeA}, canvas ${diff.sizeB}; max ${MAX_DIFF_PIXEL_SHARE * 100}%)`,
    );
    const unloaded = rendered.fonts.filter((font) => !font.loaded).map((font) => font.family);
    console.log(
      `[proof] ${fixture.name}: ${nodeCount} node boxes match the canvas; ${(diff.share * 100).toFixed(2)}% pixels differ; ${rendered.ms} ms${unloaded.length ? `; fonts not loaded: ${unloaded.join(", ")}` : ""}`,
    );
  }

  // A linked image's link is the image's box, as on the canvas: tag the <a> itself and measure it.
  {
    const viewport = { width: 960, height: 720 };
    const html = (await import("../lib/render/render")).buildRenderDocument(imageArticle);
    const linkOpen = '<a href="#gallery"';
    assert.equal(html.split(linkOpen).length, 2, "image article: one link to #gallery in the rendered page");
    const tagged = await renderDocument({
      html: html.replace(linkOpen, `<a data-node-id="link-hit-area" href="#gallery"`),
      fontFamilies: collectDesignFontFamilies(imageArticle),
      viewport,
    });
    const canvas = await renderDocument({ html: canvasDocument(imageArticle), fontFamilies: collectDesignFontFamilies(imageArticle), viewport });
    const link = tagged.nodes["link-hit-area"]?.box;
    const image = canvas.nodes["image-linked"]?.box;
    assert.ok(link && image, "image article: the link and the canvas image both have boxes");
    const deltas = [link.x - image.x, link.y - image.y, link.width - image.width, link.height - image.height];
    assert.ok(
      deltas.every((delta) => Math.abs(delta) <= BOX_TOLERANCE_PX),
      `image article: the link covers the image only (link ${JSON.stringify(link)} vs canvas image ${JSON.stringify(image)})`,
    );
    console.log(`[proof] image article: a linked image's link is the image's box (${link.width}x${link.height})`);
  }

  // The exported document (ZIP and publish) renders exactly like the renderer: no default body
  // margin, the same base font for text without a fontFamily.
  for (const fixture of FIXTURES) {
    const viewport = { width: fixture.width, height: 720 };
    const exported = await renderDocument({
      html: designNodeToHTML(fixture.tree, { outputMode: "document" }),
      fontFamilies: collectDesignFontFamilies(fixture.tree),
      viewport,
    });
    const reference = await renderDesignTree(fixture.tree, viewport);
    const diff = await diffShare(exported.png, reference.png);
    if (diff.share > 0) {
      console.error("[render-parity] Export mismatch", {
        fixture: fixture.name, ...diff, exportedFonts: exported.fonts, referenceFonts: reference.fonts,
      });
      dumpParityFailurePngs(`${fixture.name}-export-parity`, reference.png, exported.png);
    }
    assert.equal(diff.share, 0, `${fixture.name}: exported document matches the renderer (${(diff.share * 100).toFixed(2)}% differ, ${diff.sizeA} vs ${diff.sizeB})`);
  }
  console.log("[proof] exported documents (ZIP/publish) render pixel-identical to the renderer");

  const first = await renderDesignTree(appDashboard, { width: 1440, height: 720 });
  const again = await renderDesignTree(structuredClone(appDashboard), { width: 1440, height: 720 });
  assert.equal(again, first, "same tree + viewport is a cache hit");
  const uncached = await renderDocument({
    html: (await import("../lib/render/render")).buildRenderDocument(appDashboard),
    fontFamilies: collectDesignFontFamilies(appDashboard),
    viewport: { width: 1440, height: 720 },
  });
  const uncachedDiff = await diffShare(first.png, uncached.png);
  if (uncachedDiff.share > 0) {
    dumpParityFailurePngs("app-dashboard-determinism", first.png, uncached.png);
  }
  assert.equal(uncachedDiff.share, 0, "two renders of one tree are pixel-identical");
  console.log("[proof] cache hit on the same (tree, viewport); two uncached renders are pixel-identical");

  console.log("render-parity proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
