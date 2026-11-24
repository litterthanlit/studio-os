/**
 * Proof gate: a frame's cover image removed or replaced on mobile (`responsiveOverrides.mobile.coverImage`)
 * exports as the canvas draws it. The cover is an <img>, not CSS, so the exports carry the mobile
 * cover through markup: a mobile `display: none` rule (HTML) or `max-[375px]:hidden` (TSX) when it
 * is removed, and a `<picture>` with a mobile `<source>` when it is replaced.
 *
 * Run: npm run proof:mobile-cover-export
 */
import assert from "node:assert/strict";
import type { DesignNode, DesignNodeStyle } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";

const DESKTOP_SRC = "https://images.example.com/hero-desktop.jpg";
const MOBILE_SRC = "https://images.example.com/hero-mobile.jpg";
const MEDIA = "(max-width: 375px)";

function heroFrame(style: Partial<DesignNodeStyle>, mobile?: Partial<DesignNodeStyle>): DesignNode {
  return {
    id: "hero",
    type: "frame",
    name: "Hero",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      height: 640,
      gap: 24,
      // A light foreground turns the scrim on automatically wherever there is a cover.
      foreground: "#FFFFFF",
      ...style,
    },
    ...(mobile ? { responsiveOverrides: { mobile } } : {}),
    children: [
      {
        id: "headline",
        type: "text",
        name: "Headline",
        style: { fontSize: 56, foreground: "#FFFFFF" },
        content: { text: "Built for the long run" },
      },
    ],
  };
}

const html = (tree: DesignNode) => designNodeToHTML(tree, { outputMode: "fragment" });
const tsx = (tree: DesignNode) => designNodeToTSX(tree);

/** The body of the mobile media block of an HTML export ("" when there is none). */
function mobileBlock(output: string): string {
  const start = output.indexOf(`@media ${MEDIA}`);
  if (start < 0) return "";
  const end = output.indexOf("</style>", start);
  return output.slice(start, end < 0 ? undefined : end);
}

/** The opening tag of the first element in `output` (after any style block) whose tag contains `needle`. */
function tagWith(output: string, needle: string): string {
  const at = output.indexOf(needle, Math.max(0, output.indexOf("</style>")));
  assert.ok(at >= 0, `expected markup containing ${needle}`);
  return output.slice(output.lastIndexOf("<", at), output.indexOf(">", at) + 1);
}

function classOf(tag: string): string {
  const match = / class(?:Name)?="([^"]*)"/.exec(tag);
  return match?.[1] ?? "";
}

/** True when the mobile block hides the element whose tag is `tag` (through one of its classes). */
function hiddenOnMobile(output: string, tag: string): boolean {
  const block = mobileBlock(output);
  return classOf(tag)
    .split(/\s+/)
    .filter(Boolean)
    .some((name) => new RegExp(`\\.${name} \\{[^}]*display: none !important`).test(block));
}

const SCRIM_MARK = "rgba(0,0,0,0.45)";

function checkCanvasTruth(tree: DesignNode, expectedMobileCover: string | undefined, label: string) {
  const resolved = resolveBreakpointTree(tree, "mobile");
  if (expectedMobileCover) assert.equal(resolved.style.coverImage, expectedMobileCover, `${label}: canvas mobile cover`);
  else assert.ok(!resolved.style.coverImage, `${label}: canvas has no mobile cover`);
  // The cover never becomes CSS: designStyleToCSS writes no background image for it, which is why
  // the exports have to carry it in markup.
  for (const style of [tree.style, resolved.style]) {
    const css = designStyleToCSS(style) as Record<string, unknown>;
    assert.equal(css.backgroundImage, undefined, `${label}: cover is not a CSS background image`);
    assert.ok(!JSON.stringify(css).includes("images.example.com"), `${label}: no cover URL in CSS`);
  }
}

// ── Removed on mobile ("" is the persisted form; an own undefined key also clears it) ────────────

for (const [label, override] of [
  ["removed (\"\")", { coverImage: "" }],
  ["removed (undefined)", { coverImage: undefined }],
] as const) {
  const tree = heroFrame({ coverImage: DESKTOP_SRC }, override);
  checkCanvasTruth(tree, undefined, label);

  const out = html(tree);
  const img = tagWith(out, `src="${DESKTOP_SRC}"`);
  assert.ok(hiddenOnMobile(out, img), `${label}: HTML cover <img> gets display: none !important at mobile\n${out}`);
  const scrim = tagWith(out, SCRIM_MARK);
  assert.ok(hiddenOnMobile(out, scrim), `${label}: HTML scrim follows the cover and hides at mobile\n${out}`);
  assert.ok(!out.includes("<picture"), `${label}: nothing to swap, so no <picture>`);

  const code = tsx(tree);
  const tsxImg = tagWith(code, `src="${DESKTOP_SRC}"`);
  assert.ok(classOf(tsxImg).split(" ").includes("max-[375px]:hidden"), `${label}: TSX cover img hides at mobile\n${code}`);
  const tsxScrim = tagWith(code, SCRIM_MARK);
  assert.ok(classOf(tsxScrim).split(" ").includes("max-[375px]:hidden"), `${label}: TSX scrim hides at mobile\n${code}`);
}

// ── Replaced on mobile ───────────────────────────────────────────────────────────────────────────

{
  const label = "replaced";
  const tree = heroFrame({ coverImage: DESKTOP_SRC }, { coverImage: MOBILE_SRC });
  checkCanvasTruth(tree, MOBILE_SRC, label);

  const out = html(tree);
  assert.ok(
    out.includes(`<source media="${MEDIA}" srcset="${MOBILE_SRC}"`),
    `${label}: HTML mobile src sits in a <source> for the mobile media query\n${out}`,
  );
  const img = tagWith(out, `<img src="${DESKTOP_SRC}"`);
  assert.ok(!hiddenOnMobile(out, img), `${label}: the swapped cover still shows at mobile`);
  assert.ok(/<picture style="display: contents;?">/.test(out), `${label}: <picture> leaves the <img> positioned against the frame`);
  assert.ok(out.indexOf("<picture") < out.indexOf("<source") && out.indexOf("<source") < out.indexOf(`<img src="${DESKTOP_SRC}"`), `${label}: <source> precedes the <img>`);
  assert.equal(out.match(/<img /g)?.length, 1, `${label}: one <img>, so one image downloads`);

  const code = tsx(tree);
  assert.ok(
    code.includes(`<source media="${MEDIA}" srcSet="${MOBILE_SRC}"`),
    `${label}: TSX mobile src sits in a <source>\n${code}`,
  );
  assert.ok(code.includes(`<img src="${DESKTOP_SRC}"`), `${label}: TSX desktop src stays on the <img>`);
  assert.ok(!classOf(tagWith(code, `<img src="${DESKTOP_SRC}"`)).includes("hidden"), `${label}: TSX img is not hidden`);
}

// ── Added on mobile only ─────────────────────────────────────────────────────────────────────────

{
  const label = "mobile-only";
  const tree = heroFrame({}, { coverImage: MOBILE_SRC });
  checkCanvasTruth(tree, MOBILE_SRC, label);

  const out = html(tree);
  const img = tagWith(out, `src="${MOBILE_SRC}"`);
  assert.ok(/display: none/.test(img), `${label}: HTML cover is hidden inline on desktop\n${out}`);
  assert.ok(new RegExp(`\\.${classOf(img)} \\{[^}]*display: revert !important`).test(mobileBlock(out)), `${label}: HTML cover shows at mobile\n${out}`);

  const code = tsx(tree);
  const tsxImg = classOf(tagWith(code, `src="${MOBILE_SRC}"`)).split(" ");
  assert.ok(tsxImg.includes("hidden") && tsxImg.includes("max-[375px]:block"), `${label}: TSX cover is hidden on desktop and shown at mobile\n${code}`);
}

// ── No cover override: output does not change ────────────────────────────────────────────────────

{
  const label = "unchanged";
  const plain = heroFrame({ coverImage: DESKTOP_SRC });
  const sameCover = heroFrame({ coverImage: DESKTOP_SRC }, { coverImage: DESKTOP_SRC });
  checkCanvasTruth(sameCover, DESKTOP_SRC, label);
  assert.equal(html(sameCover), html(plain), `${label}: HTML is the same as without overrides`);
  // Any mobile override puts `max-[375px]:relative` on the frame's own tag (a TSX export quirk
  // unrelated to the cover), so the TSX comparison skips that one line.
  const withoutRootTag = (code: string) => code.split("\n").filter((line) => !line.includes("<section")).join("\n");
  assert.equal(withoutRootTag(tsx(sameCover)), withoutRootTag(tsx(plain)), `${label}: TSX cover markup is the same as without overrides`);
  for (const output of [html(plain), tsx(plain)]) {
    assert.ok(!output.includes("<picture") && !output.includes("<source"), `${label}: no <picture>`);
    assert.ok(!output.includes("display: none") && !output.includes("hidden"), `${label}: nothing hidden`);
  }
  assert.equal(mobileBlock(html(plain)), "", `${label}: no mobile rules`);
}

console.log("mobile-cover-export proof: removed, replaced, mobile-only and unchanged covers export as the canvas draws them");
