/**
 * Proof gate 2.2 — deterministic design checks with auto-fixes.
 *
 * 1. Tree checks (contrast, tokens, spacing, headings, alt, consistency) on a seeded desktop
 *    screen produce exactly the expected issue ids.
 * 2. Render checks (overflow, touch, alignment) on a seeded mobile screen, rendered by
 *    lib/render, produce exactly the expected issue ids (skips without Chromium).
 * 3. Applying every fix removes every fixable issue and introduces none.
 * 4. Clean trees produce no issues; checks that cannot run say why.
 *
 * Run: npm run proof:verify-checks
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { DesignNode } from "../lib/canvas/design-node";
import type { DesignSystemTokens } from "../lib/canvas/generate-system";
import { tryRenderDesignTree } from "../lib/render/render";
import { contrastRatio, parseColor } from "../lib/verify/color";
import { applyFixes, runChecks } from "../lib/verify/scan";

const pad = (all: number) => ({ top: all, right: all, bottom: all, left: all });

const tokens = {
  colors: {
    primary: "#4B57DB",
    secondary: "#1A1A1A",
    accent: "#D1E4FC",
    background: "#FAFAF8",
    surface: "#FFFFFF",
    text: "#1A1A1A",
    textMuted: "#6B6B6B",
    border: "#E5E5E0",
  },
  spacing: { unit: 4, scale: {} },
} as unknown as DesignSystemTokens;

const button = (id: string, radius: number): DesignNode => ({
  id,
  type: "button",
  name: "Button",
  style: { background: "#4B57DB", foreground: "#FFFFFF", borderRadius: radius, fontSize: 15, padding: { top: 12, right: 20, bottom: 12, left: 20 } },
  content: { text: "Book a visit" },
});

/** Seeded with one of each tree-check failure. */
const desktopScreen: DesignNode = {
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", gap: 24, padding: pad(48), background: "#FAFAF8", width: 1440 },
  children: [
    { id: "title", type: "text", name: "Title", style: { fontSize: 64, foreground: "#1A1A1A" }, content: { text: "Quiet buildings" } },
    { id: "title-2", type: "text", name: "Second title", style: { fontSize: 64, foreground: "#1A1A1A" }, content: { text: "for loud cities" } },
    { id: "caption", type: "text", name: "Caption", style: { fontSize: 14, foreground: "#B0B0B0" }, content: { text: "Photographed in Zurich, 2026" } },
    {
      id: "card",
      type: "frame",
      name: "Card",
      style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 13, right: 24, bottom: 24, left: 24 }, background: "#3646C8" },
      children: [{ id: "card-text", type: "text", name: "Card text", style: { fontSize: 18, foreground: "#FFFFFF" }, content: { text: "Residences" } }],
    },
    { id: "photo", type: "image", name: "Studio exterior at dusk", style: { width: 640, height: 400 }, content: { src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" } },
    {
      id: "actions",
      type: "frame",
      name: "Actions",
      style: { display: "flex", flexDirection: "row", gap: 12 },
      children: [button("cta-1", 4), button("cta-2", 4), button("cta-3", 12)],
    },
  ],
};

const EXPECTED_TREE_ISSUES = [
  "alt:photo",
  "contrast:caption",
  "consistency:cta-3",
  "headings:title-2:second-top",
  "spacing:card",
  "tokens:caption:foreground",
  "tokens:card:background",
].sort();

/** Seeded with one of each render-check failure, at 375px. */
const mobileScreen: DesignNode = {
  id: "m-page",
  type: "frame",
  name: "Mobile page",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: pad(16), background: "#FFFFFF", width: 375 },
  children: [
    { id: "m-title", type: "text", name: "Title", style: { fontSize: 28, foreground: "#1A1A1A" }, content: { text: "Projects" } },
    { id: "m-wide", type: "frame", name: "Wide strip", style: { width: 520, height: 40, background: "#EEEEEE" } },
    {
      id: "m-row",
      type: "frame",
      name: "Row",
      style: { display: "flex", flexDirection: "row", gap: 8 },
      children: [
        { id: "m-thumb", type: "frame", name: "Thumb", style: { width: 280, height: 60, background: "#DDDDDD", flexShrink: 0 } },
        { id: "m-squeezed", type: "text", name: "Squeezed", style: { fontSize: 20, foreground: "#1A1A1A", width: 40 }, content: { text: "Residence on the slope" } },
      ],
    },
    { id: "m-nudged", type: "frame", name: "Nudged", style: { height: 24, background: "#F0F0F0", transform: { scale: { x: 0.99, y: 1 } } } },
    { id: "m-small", type: "button", name: "Small button", style: { background: "#1A1A1A", foreground: "#FFFFFF", fontSize: 12, padding: { top: 4, right: 8, bottom: 4, left: 8 } }, content: { text: "More" } },
  ],
};

const EXPECTED_RENDER_ISSUES = [
  "alignment:m-nudged",
  "overflow:m-squeezed:squeezed",
  "overflow:m-wide:edge",
  "touch:m-small",
].sort();

const ids = (issues: { id: string }[]) => issues.map((issue) => issue.id).sort();

function chromiumAvailable(): boolean {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  try {
    const path = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(path)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = path;
      return true;
    }
  } catch {
    // no Playwright browser
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium"].some(existsSync);
}

async function main() {
  // 1. Tree checks.
  const desktop = runChecks({ tree: desktopScreen, breakpoint: "desktop", tokens });
  assert.deepEqual(ids(desktop.issues), EXPECTED_TREE_ISSUES, "desktop: exact tree issue set");
  assert.deepEqual(desktop.skipped.map((s) => s.id).sort(), ["alignment", "overflow", "touch"], "render checks skip without a render");
  const contrast = desktop.issues.find((issue) => issue.id === "contrast:caption")!;
  assert.equal(contrast.measured?.required, 4.5);
  assert.ok(Number(contrast.measured?.ratio) < 4.5);
  console.log(`[proof] 1. desktop tree checks: ${desktop.issues.length} issues, exactly ${EXPECTED_TREE_ISSUES.join(", ")}`);

  // 3a. Fixes on the tree checks.
  const fixable = desktop.issues.filter((issue) => issue.fix);
  // Heading order needs a human. The caption's gray is too far from any token to snap, but the
  // contrast fix picks the textMuted token, which clears that token issue too.
  assert.deepEqual(
    ids(fixable),
    EXPECTED_TREE_ISSUES.filter((id) => id !== "headings:title-2:second-top" && id !== "tokens:caption:foreground"),
    "fixable tree issues",
  );
  const fixedTree = applyFixes(desktopScreen, desktop.issues);
  assert.notEqual(fixedTree, desktopScreen);
  assert.equal(desktopScreen.children![2]!.style.foreground, "#B0B0B0", "applyFixes does not mutate its input");
  const after = runChecks({ tree: fixedTree, breakpoint: "desktop", tokens });
  assert.deepEqual(ids(after.issues), ["headings:title-2:second-top"], "fixes clear every fixable issue and add none");
  const caption = fixedTree.children![2]!;
  assert.equal(caption.style.foreground, "#6B6B6B", "contrast fix chooses the nearest passing palette color (textMuted)");
  const ratio = contrastRatio(parseColor(caption.style.foreground)!, parseColor("#FAFAF8")!);
  assert.ok(ratio >= 4.5, `fixed caption contrast ${ratio.toFixed(2)}:1`);
  console.log(`[proof] 3. tree fixes: caption → ${caption.style.foreground} (${ratio.toFixed(2)}:1), card fill → ${fixedTree.children![3]!.style.background}, padding-top → ${fixedTree.children![3]!.style.padding?.top}px; only the unfixable heading issue remains`);

  // 4. Clean tree, and the token check without tokens.
  const clean = runChecks({ tree: fixedTree.children![3]!, breakpoint: "desktop", tokens });
  assert.deepEqual(ids(clean.issues), [], "a clean subtree has no issues");
  const noTokens = runChecks({ tree: desktopScreen, breakpoint: "desktop" });
  assert.deepEqual(noTokens.skipped.find((s) => s.id === "tokens"), { id: "tokens", reason: "no project token set" });
  console.log("[proof] 4. clean tree: no issues; without tokens the token check reports why it skipped");

  // 2. Render checks.
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP render checks (no Chromium)");
  } else {
    const render = await tryRenderDesignTree(mobileScreen, { width: 375, height: 812 });
    assert.ok(render, "mobile screen renders");
    const mobile = runChecks({ tree: mobileScreen, breakpoint: "mobile", render }, ["overflow", "touch", "alignment"]);
    assert.deepEqual(ids(mobile.issues), EXPECTED_RENDER_ISSUES, "mobile: exact render issue set");
    console.log(`[proof] 2. mobile render checks: exactly ${EXPECTED_RENDER_ISSUES.join(", ")}`);
    for (const issue of mobile.issues) console.log(`         ${issue.id}: ${issue.message}`);

    const fixedMobile = applyFixes(mobileScreen, mobile.issues);
    const fixedRender = await tryRenderDesignTree(fixedMobile, { width: 375, height: 812 });
    const afterMobile = runChecks({ tree: fixedMobile, breakpoint: "mobile", render: fixedRender }, ["overflow", "touch", "alignment"]);
    assert.deepEqual(
      ids(afterMobile.issues),
      EXPECTED_RENDER_ISSUES.filter((id) => id !== "touch:m-small"),
      "the touch fix clears its issue and adds none; layout issues have no auto-fix",
    );
    console.log("[proof] 3. render fixes: the small button grows to 44px; nothing new appears");
  }

  console.log("verify-checks proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
