/**
 * Proof gate (plan 025): mobile overrides win over inline styles on every
 * styled element, and mobile artboards export as drawn at any page width.
 *
 * Run: npm run proof:responsive-export
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import type { DesignNode } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { buildRenderDocument, renderDocument } from "../lib/render/render";
import { sameFonts } from "./lib/same-fonts";

const COVER_DATA_URL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const CHANNEL_TOLERANCE = 48;

const pad = (all: number) => ({ top: all, right: all, bottom: all, left: all });

function strip(tree: DesignNode): DesignNode {
  const { responsiveOverrides: _removed, ...rest } = tree;
  void _removed;
  return {
    ...rest,
    ...(tree.children ? { children: tree.children.map(strip) } : {}),
  };
}

function html(tree: DesignNode): string {
  return designNodeToHTML(tree, { outputMode: "fragment" });
}

function buildTestDesign(): DesignNode {
  return {
    id: "page",
    type: "frame",
    name: "Page",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      padding: pad(64),
      gap: 48,
      background: "#FAFAF8",
    },
    responsiveOverrides: {
      mobile: {
        width: 375,
        padding: pad(16),
        gap: 20,
      },
    },
    children: [
      {
        id: "headline",
        type: "text",
        name: "Headline",
        style: { fontFamily: "Inter", fontSize: 56, fontWeight: 700, lineHeight: 1.1, foreground: "#111111" },
        responsiveOverrides: { mobile: { fontSize: 28, lineHeight: 1.2 } },
        content: { text: "Responsive mobile overrides" },
      },
      {
        id: "two-col",
        type: "frame",
        name: "Two columns",
        style: { display: "flex", flexDirection: "row", gap: 32, width: "fill" },
        responsiveOverrides: { mobile: { flexDirection: "column", gap: 16 } },
        children: [
          {
            id: "col-left",
            type: "frame",
            name: "Left column",
            style: { display: "flex", flexDirection: "column", width: 520, padding: pad(24), gap: 24, background: "#FFFFFF" },
            responsiveOverrides: { mobile: { width: "fill", padding: pad(12), gap: "8 20" } },
            children: [
              {
                id: "col-text",
                type: "text",
                name: "Body",
                style: { fontFamily: "Inter", fontSize: 20, lineHeight: 1.5, foreground: "#222222" },
                responsiveOverrides: { mobile: { fontSize: 15 } },
                content: { text: "Body copy scales down cleanly on mobile." },
              },
              {
                id: "col-divider",
                type: "divider",
                name: "Rule",
                style: { borderColor: "#CCCCCC", borderWidth: 1 },
                responsiveOverrides: { mobile: { borderColor: "#4B57DB", borderWidth: 3 } },
              },
              {
                id: "col-btn",
                type: "button",
                name: "Action",
                style: {
                  fontFamily: "Inter",
                  fontSize: 16,
                  background: "#111111",
                  foreground: "#FFFFFF",
                  borderColor: "#111111",
                  borderWidth: 1,
                  width: 220,
                  padding: pad(12),
                },
                responsiveOverrides: {
                  mobile: {
                    background: "#4B57DB",
                    foreground: "#FAFAF8",
                    borderColor: "#3D49C7",
                    borderWidth: 2,
                    width: "fill",
                  },
                },
                content: { label: "Primary action" },
              },
              {
                id: "col-link-btn",
                type: "button",
                name: "Linked action",
                style: { fontFamily: "Inter", fontSize: 18, background: "#EFEFEC", foreground: "#111111", padding: pad(10) },
                responsiveOverrides: { mobile: { fontSize: 14 } },
                content: { label: "Learn more", href: "https://example.com/more" },
              },
            ],
          },
          {
            id: "col-right",
            type: "frame",
            name: "Right column",
            style: { display: "flex", flexDirection: "column", width: 520, minHeight: 240, padding: pad(16), gap: 16, background: "#F5F5F0" },
            responsiveOverrides: { mobile: { width: "fill" } },
            children: [
              {
                id: "abs-move",
                type: "frame",
                name: "Abs move",
                style: { position: "absolute", x: 10, y: 10, width: 40, height: 24, background: "#D1E4FC" },
                responsiveOverrides: { mobile: { x: 24, y: 18 } },
                children: [],
              },
              {
                id: "abs-bg",
                type: "frame",
                name: "Abs bg",
                style: { position: "absolute", x: 70, y: 10, width: 40, height: 24, background: "#EDF1FE" },
                responsiveOverrides: { mobile: { background: "#4B57DB" } },
                children: [],
              },
              {
                id: "abs-to-rel",
                type: "frame",
                name: "Abs to relative",
                style: { position: "absolute", x: 130, y: 10, width: 80, height: 28, background: "#E5E5E0" },
                responsiveOverrides: { mobile: { position: "relative" } },
                children: [],
              },
              {
                id: "link-text",
                type: "text",
                name: "Link text",
                style: { fontFamily: "Inter", fontSize: 16, foreground: "#4B57DB", textDecoration: "none" },
                responsiveOverrides: { mobile: { textDecoration: "underline" } },
                content: { text: "Open documentation", href: "https://example.com/docs" },
              },
              {
                id: "thumb-img",
                type: "image",
                name: "Thumb",
                style: { width: 240, height: 120, borderRadius: 4 },
                responsiveOverrides: { mobile: { width: 140, height: 90, borderRadius: 12 } },
                content: { src: COVER_DATA_URL, alt: "Thumb" },
              },
            ],
          },
        ],
      },
      {
        id: "grid-box",
        type: "frame",
        name: "Grid",
        style: { display: "grid", gridTemplate: "1fr 1fr 1fr", gap: 16, width: "fill" },
        responsiveOverrides: { mobile: { gridTemplate: "1fr" } },
        children: [
          { id: "g1", type: "frame", name: "G1", style: { height: 48, background: "#E5E5E0" }, children: [] },
          { id: "g2", type: "frame", name: "G2", style: { height: 48, background: "#D1E4FC" }, children: [] },
          { id: "g3", type: "frame", name: "G3", style: { height: 48, background: "#EDF1FE" }, children: [] },
        ],
      },
      {
        id: "cover-card",
        type: "frame",
        name: "Cover",
        style: {
          display: "flex",
          flexDirection: "column",
          height: 220,
          padding: pad(32),
          coverImage: COVER_DATA_URL,
          coverPosition: "top",
          coverSize: "cover",
          foreground: "#FFFFFF",
        },
        responsiveOverrides: {
          mobile: {
            height: 140,
            padding: pad(16),
            coverPosition: "bottom",
            coverSize: "contain",
          },
        },
        children: [
          {
            id: "cover-text",
            type: "text",
            name: "Cover text",
            style: { fontFamily: "Inter", fontSize: 20, foreground: "#FFFFFF" },
            content: { text: "Over cover" },
          },
        ],
      },
      {
        id: "grad-card",
        type: "frame",
        name: "Gradient card",
        style: {
          height: 120,
          opacity: 0.9,
          maxWidth: 900,
          gradient: {
            type: "linear",
            angle: 135,
            stops: [
              { color: "#4B57DB", position: 0 },
              { color: "#D1E4FC", position: 100 },
            ],
          },
        },
        responsiveOverrides: { mobile: { height: 72, opacity: 0.6, maxWidth: 320 } },
        children: [],
      },
      {
        id: "bg-grad-card",
        type: "frame",
        name: "Bg + gradient",
        style: {
          height: 80,
          background: "#00ff00",
          gradient: {
            type: "linear",
            angle: 180,
            stops: [
              { color: "rgba(0,0,0,0)", position: 0 },
              { color: "rgba(0,0,0,0.4)", position: 100 },
            ],
          },
        },
        responsiveOverrides: { mobile: { background: "#ff0000" } },
        children: [],
      },
      {
        id: "inherit-parent",
        type: "frame",
        name: "Inherit parent",
        style: {
          display: "flex",
          flexDirection: "column",
          foreground: "#3D49C7",
          fontSize: 18,
          lineHeight: 1.6,
          textAlign: "right",
        },
        children: [
          {
            id: "inherit-child",
            type: "text",
            name: "Inherit child",
            style: { foreground: "#AA0000", fontSize: 32 },
            responsiveOverrides: { mobile: { foreground: undefined, fontSize: undefined } },
            content: { text: "Inherits parent style on mobile" },
          },
        ],
      },
      {
        id: "null-layout",
        type: "frame",
        name: "Null layout",
        style: { display: "flex", flexDirection: "row", height: 64, background: "#EFEFEC" },
        responsiveOverrides: {
          mobile: {
            display: null as unknown as "flex",
            flexDirection: null as unknown as "row",
          },
        },
        children: [
          { id: "nl-a", type: "text", name: "A", style: { fontFamily: "Inter", fontSize: 14 }, content: { text: "First" } },
          { id: "nl-b", type: "text", name: "B", style: { fontFamily: "Inter", fontSize: 14 }, content: { text: "Second" } },
        ],
      },
    ],
  };
}

function runPartA(design: DesignNode) {
  // 1. No overrides -> no <style> and no class="dn-
  const plainTree: DesignNode = {
    id: "plain",
    type: "frame",
    name: "Plain",
    style: { display: "flex", flexDirection: "column", width: 800 },
    children: [{ id: "p-t", type: "text", name: "T", style: { fontSize: 16 }, content: { text: "Hello" } }],
  };
  const plainHtml = html(plainTree);
  assert.equal(plainHtml.includes("<style>"), false, "case 1: no <style>");
  assert.equal(plainHtml.includes('class="dn-'), false, "case 1: no dn- class");

  // 2. Text node fontSize override -> inline keeps 40px, style block has font-size 20px + min-height 24px
  const textNode: DesignNode = {
    id: "t2",
    type: "text",
    name: "T2",
    style: { fontSize: 40, lineHeight: 1.2 },
    responsiveOverrides: { mobile: { fontSize: 20 } },
    content: { text: "Heading" },
  };
  const h2 = html(textNode);
  assert.ok(h2.includes("font-size: 40px"), "case 2: inline desktop font-size");
  const s2 = h2.slice(h2.indexOf("<style>"), h2.indexOf("</style>"));
  assert.ok(s2.includes("font-size: 20px !important"), "case 2: mobile font-size !important");
  assert.ok(s2.includes("min-height: 24px !important"), "case 2: inner text block min-height !important");

  // 3. Equal override -> no <style>
  const h3 = html({
    id: "t3",
    type: "text",
    name: "T3",
    style: { fontSize: 40 },
    responsiveOverrides: { mobile: { fontSize: 40 } },
    content: { text: "Same" },
  });
  assert.equal(h3.includes("<style>"), false, "case 3: identical override writes no <style>");

  // 4. Absolute frame with background override only -> rule has background-color, no position
  const h4 = html({
    id: "f4",
    type: "frame",
    name: "F4",
    style: { position: "absolute", x: 10, y: 20, background: "#FFFFFF" },
    responsiveOverrides: { mobile: { background: "#111111" } },
    children: [],
  });
  const s4 = h4.slice(h4.indexOf("<style>"), h4.indexOf("</style>"));
  assert.ok(s4.includes("background-color"), "case 4: rule contains background-color");
  assert.equal(s4.includes("position"), false, "case 4: rule does not contain position");

  // 5. gap: 48 -> mobile gap: "8 20"
  const h5 = html({
    id: "f5",
    type: "frame",
    name: "F5",
    style: { display: "flex", flexDirection: "column", gap: 48 },
    responsiveOverrides: { mobile: { gap: "8 20" } },
    children: [],
  });
  const s5 = h5.slice(h5.indexOf("<style>"), h5.indexOf("</style>"));
  const revertIdx = s5.indexOf("gap: revert !important");
  const rowGapIdx = s5.indexOf("row-gap: 8px !important");
  const colGapIdx = s5.indexOf("column-gap: 20px !important");
  assert.ok(revertIdx >= 0 && rowGapIdx > revertIdx && colGapIdx > revertIdx, "case 5: gap revert precedes row-gap and column-gap");

  // 6. position: absolute (x:10, y:10) -> mobile position: relative
  const h6 = html({
    id: "f6",
    type: "frame",
    name: "F6",
    style: { position: "absolute", x: 10, y: 10 },
    responsiveOverrides: { mobile: { position: "relative" } },
    children: [],
  });
  const s6 = h6.slice(h6.indexOf("<style>"), h6.indexOf("</style>"));
  assert.ok(s6.includes("left: revert !important"), "case 6: left revert");
  assert.ok(s6.includes("top: revert !important"), "case 6: top revert");
  assert.ok(s6.includes("position: relative !important"), "case 6: position relative");

  // 6a. background + gradient with mobile background override
  const h6a = html({
    id: "f6a",
    type: "frame",
    name: "F6a",
    style: {
      background: "#00ff00",
      gradient: {
        type: "linear",
        angle: 180,
        stops: [
          { color: "rgba(0,0,0,0)", position: 0 },
          { color: "rgba(0,0,0,0.5)", position: 100 },
        ],
      },
    },
    responsiveOverrides: { mobile: { background: "#ff0000" } },
    children: [],
  });
  const s6a = h6a.slice(h6a.indexOf("<style>"), h6a.indexOf("</style>"));
  const bgColorIdx = s6a.indexOf("background-color");
  const bgGradIdx = s6a.indexOf("background: linear-gradient");
  assert.ok(bgColorIdx >= 0 && bgGradIdx > bgColorIdx, "case 6a: background: linear-gradient follows background-color");

  // 6b. Unsafe value dropped, following rules survive
  const h6b = html({
    id: "f6b",
    type: "frame",
    name: "F6b",
    style: { display: "flex", flexDirection: "column" },
    children: [
      { id: "bad", type: "text", name: "Bad", style: { fontSize: 20 }, responsiveOverrides: { mobile: { fontFamily: "red /*" } }, content: { text: "A" } },
      { id: "good", type: "text", name: "Good", style: { fontSize: 20 }, responsiveOverrides: { mobile: { fontSize: 10 } }, content: { text: "B" } },
    ],
  });
  const s6b = h6b.slice(h6b.indexOf("<style>"), h6b.indexOf("</style>"));
  assert.equal(s6b.includes("/*"), false, "case 6b: unsafe comment opener dropped");
  assert.ok(s6b.includes("font-size: 10px !important"), "case 6b: following sibling rule survives");

  // 7. Divider borderColor + borderWidth override -> <hr class="dn-<token>-m
  const h7 = html({
    id: "d7",
    type: "divider",
    name: "D7",
    style: { borderColor: "#CCCCCC", borderWidth: 1 },
    responsiveOverrides: { mobile: { borderColor: "#000000", borderWidth: 2 } },
  });
  assert.ok(/<hr class="dn-[a-z0-9]+-m\d+"/.test(h7), "case 7: <hr receives a dn-<token>-m class");

  // 8. Cover image with mobile coverPosition override -> cover <img class="dn-<token>-m + object-position
  const h8 = html({
    id: "f8",
    type: "frame",
    name: "F8",
    style: { coverImage: COVER_DATA_URL, coverPosition: "top" },
    responsiveOverrides: { mobile: { coverPosition: "bottom" } },
    children: [],
  });
  assert.ok(/<img src="[^"]+" alt="" class="dn-[a-z0-9]+-m\d+"/.test(h8), "case 8: cover <img> receives a dn-<token>-m class");
  assert.ok(h8.slice(h8.indexOf("<style>"), h8.indexOf("</style>")).includes("object-position"), "case 8: rule contains object-position");

  // 9. Hostile shadow override cannot break out of <style>
  const h9 = html({
    id: "f9",
    type: "frame",
    name: "F9",
    style: { shadow: "none" },
    responsiveOverrides: { mobile: { shadow: "0 0 0 red } </style><script>alert(1)</script>" } },
    children: [],
  });
  assert.equal(h9.match(/<\/style>/g)?.length ?? 0, 1, "case 9: exactly one </style>");
  assert.equal(h9.includes("<script>"), false, "case 9: no <script>");

  // 10. One block starting with @media (max-width: 767px) { before first element
  const hDesign = html(design);
  assert.equal(hDesign.match(/<style>/g)?.length ?? 0, 1, "case 10: single <style> block");
  assert.ok(hDesign.startsWith("<style>\n  @media (max-width: 767px) {"), "case 10: starts with @media (max-width: 767px) {");
  assert.ok(hDesign.indexOf("</style>") < hDesign.indexOf("<section"), "case 10: style block precedes first element");

  // 11. Mobile artboard resolved tree writes no rules
  const hMobileArtboard = html(resolveBreakpointTree(design, "mobile"));
  assert.equal(hMobileArtboard.includes("<style>"), false, "case 11: resolved mobile tree emits no <style>");

  // 12. ExportTab resolves component instances before breakpoint overrides
  const exportTab = readFileSync("app/canvas-v1/components/inspector/ExportTab.tsx", "utf8");
  assert.match(
    exportTab,
    /resolveBreakpointTree\(\s*resolveTree\(rawTree,\s*components\)/,
    "case 12: ExportTab resolves component instances before resolveBreakpointTree",
  );

  // 12a. Two exports with different roots use disjoint class names, so both fragments can sit in one page.
  // The same tree always exports the same class names.
  const classNames = (out: string) => new Set([...out.matchAll(/class="(dn-[^"]+)"/g)].map((m) => m[1]));
  const otherDesign: DesignNode = { ...design, id: `${design.id}-copy` };
  const firstClasses = classNames(hDesign);
  const otherClasses = classNames(html(otherDesign));
  assert.ok(firstClasses.size > 0 && otherClasses.size > 0, "case 12a: both exports carry override classes");
  assert.equal([...firstClasses].filter((name) => otherClasses.has(name)).length, 0, "case 12a: two different roots share no class names");
  assert.equal(html(design), hDesign, "case 12a: the same tree exports the same html");
  // Generated trees nearly all use the root id "page-root": two different ones must not collide either.
  const pageRoot = (fontSize: number, text: string): DesignNode => ({
    id: "page-root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [{ id: "hero-title", type: "text", name: "Title", style: { fontSize: 48 }, responsiveOverrides: { mobile: { fontSize } }, content: { text } }],
  });
  const before = html(pageRoot(24, "Before the edit"));
  const after = html(pageRoot(28, "After the edit"));
  const beforeClasses = classNames(before);
  const afterClasses = classNames(after);
  assert.ok(beforeClasses.size > 0 && afterClasses.size > 0, "case 12a: both page-root exports carry override classes");
  assert.equal([...beforeClasses].filter((name) => afterClasses.has(name)).length, 0, "case 12a: two different trees with root page-root share no class names");
  assert.equal(html(pageRoot(24, "Before the edit")), before, "case 12a: an identical page-root tree exports identical html");

  console.log("[proof:responsive-export] Part A (15 unit & HTML cases) OK");
}

function chromiumAvailable(): boolean {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  try {
    const p = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(p)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = p;
      return true;
    }
  } catch {
    // no Playwright browser
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync);
}

async function pixels(dataUrl: string) {
  const { data, info } = await sharp(Buffer.from(dataUrl.split(",")[1]!, "base64")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function diffShare(a: string, b: string): Promise<{ share: number; sizeA: string; sizeB: string }> {
  const [pa, pb] = await Promise.all([pixels(a), pixels(b)]);
  const width = Math.min(pa.width, pb.width);
  const height = Math.min(pa.height, pb.height);
  let differing = 0;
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
      }
    }
  }
  const union = Math.max(pa.width, pb.width) * Math.max(pa.height, pb.height);
  return {
    share: (differing + union - width * height) / union,
    sizeA: `${pa.width}x${pa.height}`,
    sizeB: `${pb.width}x${pb.height}`,
  };
}

async function runPartB(design: DesignNode): Promise<boolean> {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP responsive export (no Chromium)");
    return false;
  }

  const fontFamilies = ["Inter", "Geist"];
  const transport = sameFonts();

  // 13. At 375 px, 390 px, and 430 px the export is the mobile design
  for (const mobileWidth of [375, 390, 430]) {
    const mobileExported = await renderDocument({
      html: buildRenderDocument(design),
      fontFamilies,
      viewport: { width: mobileWidth, height: 800 },
      transport,
    });
    const mobileCanvas = await renderDocument({
      html: buildRenderDocument(strip(resolveBreakpointTree(design, "mobile"))),
      fontFamilies,
      viewport: { width: mobileWidth, height: 800 },
      transport,
    });
    assert.deepEqual(
      Object.keys(mobileExported.nodes).sort(),
      Object.keys(mobileCanvas.nodes).sort(),
      `case 13: same node ids at ${mobileWidth}px`,
    );
    for (const id of Object.keys(mobileCanvas.nodes)) {
      assert.deepEqual(mobileExported.nodes[id], mobileCanvas.nodes[id], `case 13 (${mobileWidth}px): node ${id} matches mobile design`);
    }
    const mobileDiff = await diffShare(mobileExported.png, mobileCanvas.png);
    assert.equal(mobileDiff.share, 0, `case 13 (${mobileWidth}px): expected 0 differing pixels, got ${mobileDiff.share} (${mobileDiff.sizeA} vs ${mobileDiff.sizeB})`);
  }

  // 14. At 1440 px it is the desktop design
  const desktopExported = await renderDocument({
    html: buildRenderDocument(design),
    fontFamilies,
    viewport: { width: 1440, height: 800 },
    transport,
  });
  const desktopCanvas = await renderDocument({
    html: buildRenderDocument(strip(design)),
    fontFamilies,
    viewport: { width: 1440, height: 800 },
    transport,
  });
  assert.deepEqual(
    Object.keys(desktopExported.nodes).sort(),
    Object.keys(desktopCanvas.nodes).sort(),
    "case 14: same node ids at 1440px",
  );
  for (const id of Object.keys(desktopCanvas.nodes)) {
    assert.deepEqual(desktopExported.nodes[id], desktopCanvas.nodes[id], `case 14 (1440px): node ${id} matches desktop design`);
  }
  const desktopDiff = await diffShare(desktopExported.png, desktopCanvas.png);
  assert.equal(desktopDiff.share, 0, `case 14 (1440px): expected 0 differing pixels, got ${desktopDiff.share} (${desktopDiff.sizeA} vs ${desktopDiff.sizeB})`);

  console.log("[proof:responsive-export] Part B (375px/390px/430px mobile & 1440px desktop pixel-identical in Chromium) OK");
  return true;
}

async function main() {
  const design = buildTestDesign();
  runPartA(design);
  const ranBrowser = await runPartB(design);
  if (!ranBrowser) return;
  console.log("[proof:responsive-export] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
