/**
 * Proof gate: a frame's cover image removed or replaced on mobile (`responsiveOverrides.mobile.coverImage`)
 * exports as the canvas draws it. The cover is an <img>, not CSS, so the exports carry the mobile
 * cover through markup: a mobile `display: none` rule (HTML) or `[@media(max-width:767px)]:hidden` (TSX) when it
 * is removed, and a `<picture>` with a mobile `<source>` when it is replaced.
 *
 * Run: npm run proof:mobile-cover-export
 */
import assert from "node:assert/strict";
import { compile } from "tailwindcss";
import ts from "typescript";
import type { DesignNode, DesignNodeStyle } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";

const DESKTOP_SRC = "https://images.example.com/hero-desktop.jpg";
const MOBILE_SRC = "https://images.example.com/hero-mobile.jpg";
const MEDIA = "(max-width: 767px)";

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

/** The TSX export writes cover URLs as JS string expressions, so any character survives. */
const tsxAttr = (name: string, value: string) => `${name}={${JSON.stringify(value)}}`;

/** Syntax errors in an exported component (no type check: the TSX parses as written). */
function tsxDiagnostics(code: string): string[] {
  const result = ts.transpileModule(code, {
    fileName: "Export.tsx",
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  });
  return (result.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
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
  const tsxImg = tagWith(code, tsxAttr("src", DESKTOP_SRC));
  assert.ok(classOf(tsxImg).split(" ").includes("[@media(max-width:767px)]:hidden"), `${label}: TSX cover img hides at mobile\n${code}`);
  const tsxScrim = tagWith(code, SCRIM_MARK);
  assert.ok(classOf(tsxScrim).split(" ").includes("[@media(max-width:767px)]:hidden"), `${label}: TSX scrim hides at mobile\n${code}`);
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
  const scrim = tagWith(out, SCRIM_MARK);
  assert.ok(!hiddenOnMobile(out, scrim) && !/display: none/.test(scrim), `${label}: HTML scrim shows at both breakpoints\n${out}`);

  const code = tsx(tree);
  assert.ok(
    code.includes(`<source media="${MEDIA}" ${tsxAttr("srcSet", MOBILE_SRC)}`),
    `${label}: TSX mobile src sits in a <source>\n${code}`,
  );
  assert.ok(code.includes(`<img ${tsxAttr("src", DESKTOP_SRC)}`), `${label}: TSX desktop src stays on the <img>`);
  assert.ok(!classOf(tagWith(code, `<img ${tsxAttr("src", DESKTOP_SRC)}`)).includes("hidden"), `${label}: TSX img is not hidden`);
  assert.ok(!classOf(tagWith(code, SCRIM_MARK)).includes("hidden"), `${label}: TSX scrim shows at both breakpoints\n${code}`);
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
  const scrim = tagWith(out, SCRIM_MARK);
  assert.ok(/display: none/.test(scrim), `${label}: HTML scrim is hidden inline on desktop\n${out}`);
  assert.ok(new RegExp(`\\.${classOf(scrim)} \\{[^}]*display: revert !important`).test(mobileBlock(out)), `${label}: HTML scrim shows at mobile\n${out}`);

  const code = tsx(tree);
  const tsxImg = classOf(tagWith(code, tsxAttr("src", MOBILE_SRC))).split(" ");
  assert.ok(tsxImg.includes("hidden") && tsxImg.includes("[@media(max-width:767px)]:block"), `${label}: TSX cover is hidden on desktop and shown at mobile\n${code}`);
  const tsxScrim = classOf(tagWith(code, SCRIM_MARK)).split(" ");
  assert.ok(tsxScrim.includes("hidden") && tsxScrim.includes("[@media(max-width:767px)]:block"), `${label}: TSX scrim is hidden on desktop and shown at mobile\n${code}`);
  // Never wrap children in `<div className="relative z-[1]">` (which breaks flex/grid layout);
  // direct children carry `relative z-[1]` themselves while staying direct children of `<section>`.
  assert.ok(!code.includes('<div className="relative z-[1]"'), `${label}: TSX has no cover wrapper\n${code}`);
  const lines = code.split("\n");
  const frameIndent = lines.find((line) => line.includes("<section"))!.search(/\S/);
  const childLine = lines.find((line) => line.includes("Built for the long run"))!;
  const childTag = lines[lines.indexOf(childLine) - 1]!;
  assert.ok(childTag.trimStart().startsWith("<p") && childTag.search(/\S/) === frameIndent + 2, `${label}: TSX child is a direct child of the frame\n${code}`);
  assert.ok(childTag.includes("relative") && childTag.includes("z-[1]"), `${label}: TSX direct child carries relative z-[1]\n${code}`);
}


// ── Scrim only: the mobile foreground or scrimEnabled turns the scrim off ─────────────────────────

for (const [label, override] of [
  ["scrim off (dark mobile foreground)", { foreground: "#111111" }],
  ["scrim off (mobile scrimEnabled: false)", { scrimEnabled: false }],
] as const) {
  const tree = heroFrame({ coverImage: DESKTOP_SRC }, override);
  checkCanvasTruth(tree, DESKTOP_SRC, label);

  const out = html(tree);
  assert.ok(!hiddenOnMobile(out, tagWith(out, `src="${DESKTOP_SRC}"`)), `${label}: HTML cover still shows at mobile`);
  assert.ok(hiddenOnMobile(out, tagWith(out, SCRIM_MARK)), `${label}: HTML scrim hides at mobile\n${out}`);

  const code = tsx(tree);
  assert.ok(!classOf(tagWith(code, tsxAttr("src", DESKTOP_SRC))).includes("hidden"), `${label}: TSX cover still shows at mobile`);
  assert.ok(classOf(tagWith(code, SCRIM_MARK)).split(" ").includes("[@media(max-width:767px)]:hidden"), `${label}: TSX scrim hides at mobile\n${code}`);
}

// ── Mobile cover size and position ──────────────────────────────────────────────────────────────

{
  const label = "mobile fit and position";
  const tree = heroFrame(
    { coverImage: DESKTOP_SRC, coverSize: "cover", coverPosition: "top" },
    { coverSize: "contain", coverPosition: "calc(50% + 12px) center" },
  );
  const out = html(tree);
  const imgClass = classOf(tagWith(out, `src="${DESKTOP_SRC}"`));
  assert.ok(
    new RegExp(`\\.${imgClass} \\{[^}]*object-fit: contain !important[^}]*object-position: calc\\(50% \\+ 12px\\) center !important`).test(mobileBlock(out)),
    `${label}: HTML cover takes the mobile fit and position\n${out}`,
  );

  const code = tsx(tree);
  const img = tagWith(code, tsxAttr("src", DESKTOP_SRC));
  const classes = classOf(img).split(" ");
  for (const name of ["object-cover", "[@media(max-width:767px)]:object-contain", "[object-position:var(--cover-desktop-position)]", "[@media(max-width:767px)]:[object-position:var(--cover-mobile-position)]"]) {
    assert.ok(classes.includes(name), `${label}: TSX cover has ${name}\n${code}`);
  }
  assert.ok(img.includes('"--cover-desktop-position":"top"') && img.includes('"--cover-mobile-position":"calc(50% + 12px) center"'));
  assert.deepEqual(tsxDiagnostics(code), []);
  // Inline style beats a class, so the overridden values must not stay inline.
  assert.ok(!/objectFit|objectPosition/.test(img), `${label}: TSX fit and position are not inline\n${img}`);
}

// ── Escaping: a quote and a space in the cover URLs ─────────────────────────────────────────────

{
  const label = "escaping";
  const desktopSrc = 'https://images.example.com/a"b.jpg';
  const mobileSrc = 'https://images.example.com/hero "m".jpg';
  const tree = heroFrame({ coverImage: desktopSrc }, { coverImage: mobileSrc });

  const out = html(tree);
  assert.ok(out.includes('<img src="https://images.example.com/a&quot;b.jpg"'), `${label}: HTML img src is escaped\n${out}`);
  assert.ok(
    out.includes('srcset="https://images.example.com/hero%20&quot;m&quot;.jpg"'),
    `${label}: HTML srcset is escaped, and its space encoded\n${out}`,
  );

  const code = tsx(tree);
  assert.deepEqual(tsxDiagnostics(code), [], `${label}: TSX parses\n${code}`);
  assert.ok(code.includes(tsxAttr("src", desktopSrc)), `${label}: TSX img src carries the quote\n${code}`);
  assert.ok(code.includes(tsxAttr("srcSet", "https://images.example.com/hero%20\"m\".jpg")), `${label}: TSX srcSet carries the quote\n${code}`);
}

// ── Unsafe or blank cover URLs are no cover in TSX, as in HTML ──────────────────────────────────

for (const coverImage of ["javascript:alert(1)", "   "]) {
  const label = `unsafe cover ${JSON.stringify(coverImage)}`;
  const tree = heroFrame({ coverImage });
  for (const output of [html(tree), tsx(tree)]) {
    assert.ok(!output.includes("<img") && !output.includes(SCRIM_MARK), `${label}: no cover and no scrim\n${output}`);
  }
}

// ── No cover override: output does not change ────────────────────────────────────────────────────

{
  const label = "unchanged";
  const plain = heroFrame({ coverImage: DESKTOP_SRC });
  const sameCover = heroFrame({ coverImage: DESKTOP_SRC }, { coverImage: DESKTOP_SRC });
  checkCanvasTruth(sameCover, DESKTOP_SRC, label);
  assert.equal(html(sameCover), html(plain), `${label}: HTML is the same as without overrides`);
  // Any mobile override puts `max-[767px]:relative` on the frame's own tag (a TSX export quirk
  // unrelated to the cover), so the TSX comparison skips that one line.
  const withoutRootTag = (code: string) => code.split("\n").filter((line) => !line.includes("<section")).join("\n");
  assert.equal(withoutRootTag(tsx(sameCover)), withoutRootTag(tsx(plain)), `${label}: TSX cover markup is the same as without overrides`);
  assert.ok(html(plain).includes("overflow: hidden"), `${label}: HTML cover frame clips overflow`);
  assert.ok(tsx(plain).includes("overflow-hidden"), `${label}: TSX cover frame clips overflow`);
  for (const output of [html(plain), tsx(plain)]) {
    assert.ok(!output.includes("<picture") && !output.includes("<source"), `${label}: no <picture>`);
    const withoutOverflowHidden = output.replace(/overflow:\s*hidden/g, "");
    assert.ok(
      !withoutOverflowHidden.includes("display: none") &&
        !/(?:^|[\s":])hidden(?=[\s"]|$)/.test(withoutOverflowHidden),
      `${label}: nothing hidden`,
    );
  }
  assert.equal(mobileBlock(html(plain)), "", `${label}: no mobile rules`);
}

async function checkCoverMedia() {
  const compiler = await compile("@tailwind utilities;");
  const code = tsx(heroFrame({}, { coverImage: MOBILE_SRC, coverPosition: "calc(50% + 12px) center" }));
  const classes = classOf(tagWith(code, tsxAttr("src", MOBILE_SRC))).split(" ");
  const css = compiler.build(classes);
  assert.match(css, /@media \(max-width:\s*767px\)\s*\{\s*display: block/);
  assert.match(css, /@media \(max-width:\s*767px\)\s*\{\s*object-position: var\(--cover-mobile-position\)/);
}

checkCoverMedia().then(() => {
  console.log("mobile-cover-export proof passed");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
