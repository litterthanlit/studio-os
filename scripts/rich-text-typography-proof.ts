/**
 * Proof gate — Inline Rich Text & Advanced Typography.
 *
 * Verifies:
 * 1. Rich Text Span Engine (`lib/canvas/rich-text.ts`):
 *    - `applyMarkToRange`, `toggleBooleanMarkInRange`, `clearMarksInRange`,
 *      `getActiveMarksInRange`, `normalizeSpans`, and `reconcileTextEditWithSpans`.
 * 2. Defense-in-Depth Sanitization:
 *    - `isSafeSpanColor`, `sanitizeSpanHref`, `sanitizeTextSpans`, and
 *      `validateAndNormalizeDesignTree` (richText, textTransform, fontVariantNumeric,
 *      textDecoration: "line-through", textGradient linear/radial/conic + mobile clear sentinel).
 * 3. CSS, HTML & TSX Export Parity:
 *    - `designStyleToCSS`, `designNodeToHTML`, and `designNodeToTSX` for typography utilities,
 *      rich text spans, text gradients without outer-box background clobbering, nested-`<a>`
 *      prevention, and byte-identical plain-text TSX output.
 * 4. V6 Copy/Paste Style (`app/canvas-v1/hooks/useCanvasKeyboard.ts`):
 *    - `STYLE_COPY_KEYS` coverage and `extractCopyableDesignStyle` deep-clone + complementary
 *      `textGradient: undefined` clearing.
 * 5. UI Surface & Design System Hygiene:
 *    - `renderToStaticMarkup` on `ComposeDocumentViewV6`, mounted `InlineRichTextToolbar`
 *      interaction checks, and source/hygiene assertions across `InlineRichTextToolbar.tsx`,
 *      `ComposeDocumentViewV6.tsx`, and `DesignNodeInspector.tsx`.
 *
 * Run: npm run proof:rich-text-typography
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FakeElement,
  byAttr,
  document as fakeDocument,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

import type { ComponentMaster, DesignNode, GradientValue } from "../lib/canvas/design-node";
import { findDesignNodeById } from "../lib/canvas/design-node";
import { gradientToCss, isSafeGradientColor } from "../lib/canvas/gradient-utils";
import {
  applyMarkToRange,
  clearMarksInRange,
  getActiveMarksInRange,
  getEffectiveRichText,
  isSafeSpanColor,
  normalizeSpans,
  reconcileTextEditWithSpans,
  sanitizeSpanHref,
  sanitizeTextSpans,
  spansToPlainText,
  textGradientToCss,
  toggleBooleanMarkInRange,
  type TextSpan,
} from "../lib/canvas/rich-text";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { bakeInstance, resolveInstance } from "../lib/canvas/component-resolver";
import {
  canvasReducer,
  createInitialReducerState,
} from "../lib/canvas/canvas-reducer";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { extractCopyableDesignStyle } from "../app/canvas-v1/hooks/useCanvasKeyboard";
import { STUDIO_INSPECTOR_ATTRIBUTE } from "../app/canvas-v1/hooks/canvas-keyboard-scope";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

async function main() {
  const results: string[] = [];

  // ── 1. Rich Text Span Engine (`lib/canvas/rich-text.ts`) ─────────────────
  // normalizeSpans: merges adjacent identical marks, drops empty spans, strips falsy marks without mutating input
  const rawSpans: TextSpan[] = [
    { text: "", bold: true },
    { text: "Hello ", bold: true, italic: false },
    { text: "world", bold: true },
    { text: "", color: "#4B57DB" },
    { text: "!", color: "  #4B57DB  " },
    { text: "?", color: "#4B57DB" },
  ];
  const rawSpansSnapshot = JSON.stringify(rawSpans);
  const normalized = normalizeSpans(rawSpans);
  assert.equal(JSON.stringify(rawSpans), rawSpansSnapshot, "normalizeSpans does not mutate input array");
  assert.deepEqual(
    normalized,
    [
      { text: "Hello world", bold: true },
      { text: "!?", color: "#4B57DB" },
    ],
    "normalizeSpans drops empty spans, strips falsy marks, trims values, and merges adjacent identical spans"
  );

  // applyMarkToRange: splits cleanly at boundaries and clears marks patched to undefined/false
  const baseSpans: TextSpan[] = [{ text: "Build faster with Studio" }];
  const afterBold = applyMarkToRange(baseSpans, 6, 12, { bold: true, color: "#4B57DB" });
  assert.deepEqual(
    afterBold,
    [
      { text: "Build " },
      { text: "faster", bold: true, color: "#4B57DB" },
      { text: " with Studio" },
    ],
    "applyMarkToRange splits spans cleanly at [start, end)"
  );
  const afterRemoveColor = applyMarkToRange(afterBold, 6, 12, { color: undefined });
  assert.deepEqual(
    afterRemoveColor,
    [{ text: "Build " }, { text: "faster", bold: true }, { text: " with Studio" }],
    "applyMarkToRange removes marks patched to undefined"
  );

  // toggleBooleanMarkInRange: partially-marked toggles ON; all-marked toggles OFF
  const partialToggledOn = toggleBooleanMarkInRange(afterRemoveColor, 0, 12, "bold");
  assert.deepEqual(
    partialToggledOn,
    [{ text: "Build faster", bold: true }, { text: " with Studio" }],
    "toggleBooleanMarkInRange turns mark ON when range is partially marked"
  );
  const allToggledOff = toggleBooleanMarkInRange(partialToggledOn, 0, 12, "bold");
  assert.deepEqual(
    allToggledOff,
    [{ text: "Build faster with Studio" }],
    "toggleBooleanMarkInRange turns mark OFF when every character in range is already marked and re-merges"
  );

  // clearMarksInRange + getActiveMarksInRange
  const multiMarked: TextSpan[] = [
    { text: "Ship ", bold: true },
    { text: "fast", bold: true, italic: true, color: "#4B57DB", href: "https://studio.os" },
    { text: " now", italic: true, code: true },
  ];
  const fullMiddleActive = getActiveMarksInRange(multiMarked, 5, 9);
  assert.deepEqual(
    fullMiddleActive,
    {
      bold: true,
      italic: true,
      underline: false,
      strikethrough: false,
      code: false,
      color: "#4B57DB",
      href: "https://studio.os",
      hasAnyMark: true,
    },
    "getActiveMarksInRange reports exact active marks on uniformly formatted range"
  );
  const mixedRangeActive = getActiveMarksInRange(multiMarked, 0, 9);
  assert.equal(mixedRangeActive.bold, true, "shared bold across mixed range is true");
  assert.equal(mixedRangeActive.italic, false, "partial italic across mixed range is false");
  assert.equal(mixedRangeActive.color, null, "non-uniform color across mixed range is null");
  assert.equal(mixedRangeActive.href, null, "non-uniform href across mixed range is null");
  assert.equal(mixedRangeActive.hasAnyMark, true, "mixed range reports hasAnyMark: true");

  const caretActive = getActiveMarksInRange(multiMarked, 7, 7);
  assert.equal(caretActive.color, "#4B57DB", "collapsed caret probes preceding character marks");
  assert.equal(caretActive.href, "https://studio.os", "collapsed caret preserves active href");

  const clearedMiddle = clearMarksInRange(multiMarked, 5, 9);
  assert.deepEqual(
    clearedMiddle,
    [
      { text: "Ship ", bold: true },
      { text: "fast" },
      { text: " now", italic: true, code: true },
    ],
    "clearMarksInRange clears marks only inside [start, end) while preserving neighbors"
  );

  // reconcileTextEditWithSpans: typing inside accent-colored word & deleting across boundary
  const richSentence: TextSpan[] = [
    { text: "Ship ", bold: true },
    { text: "faster", color: "#4B57DB" },
    { text: " with " },
    { text: "Studio", italic: true, href: "https://studio.os/canvas" },
  ];
  // Typing "rr" inside "faster" -> "fastrrer"
  const afterTypingInside = reconcileTextEditWithSpans(
    richSentence,
    "Ship fastrrer with Studio"
  );
  assert.deepEqual(
    afterTypingInside,
    [
      { text: "Ship ", bold: true },
      { text: "fastrrer", color: "#4B57DB" },
      { text: " with " },
      { text: "Studio", italic: true, href: "https://studio.os/canvas" },
    ],
    "reconcileTextEditWithSpans keeps accent color on typed characters and preserves surrounding bold/italic/link spans"
  );
  // Deleting "er wi" across the boundary between "faster" (accent) and " with " (plain)
  const afterBoundaryDelete = reconcileTextEditWithSpans(
    richSentence,
    "Ship fastth Studio"
  );
  assert.deepEqual(
    afterBoundaryDelete,
    [
      { text: "Ship ", bold: true },
      { text: "fast", color: "#4B57DB" },
      { text: "th " },
      { text: "Studio", italic: true, href: "https://studio.os/canvas" },
    ],
    "reconcileTextEditWithSpans keeps remaining spans intact when deleting across a mark boundary"
  );
  // Multi-line "\n" insertions preserve surrounding marks cleanly
  const afterFirstNewline = reconcileTextEditWithSpans(
    richSentence,
    "Ship \nfaster with Studio"
  );
  const afterSecondNewline = reconcileTextEditWithSpans(
    afterFirstNewline,
    "Ship \nfaster\n with Studio"
  );
  assert.deepEqual(
    afterSecondNewline,
    [
      { text: "Ship \n", bold: true },
      { text: "faster\n", color: "#4B57DB" },
      { text: " with " },
      { text: "Studio", italic: true, href: "https://studio.os/canvas" },
    ],
    "reconcileTextEditWithSpans preserves '\\n' line breaks cleanly alongside inline marks"
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(richSentence, ""),
    [],
    "reconcileTextEditWithSpans returns empty array when all text is deleted"
  );
  results.push(
    "1. Rich text span engine (apply, toggle, clear, activeMarks, normalize, reconcile typing, boundary delete & multi-line '\\n')"
  );

  // ── 2. Defense-in-Depth Sanitization & Tree Validator ────────────────────
  // isSafeSpanColor
  for (const good of ["#4B57DB", "#fff", "#4B57DB80", "rgb(17, 24, 39)", "rgba(75, 87, 219, 0.8)", "oklch(0.62 0.21 264)", "crimson"]) {
    assert.equal(isSafeSpanColor(good), true, `isSafeSpanColor accepts safe color "${good}"`);
  }
  for (const bad of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "url(https://evil.test/track.png)",
    "expression(alert(1))",
    "<script>alert(1)</script>",
    "rgb(1, 2, 3))",
    "rgba(1, 2, 3",
    "red; background: url(x)",
    "red\ncolor:blue",
  ]) {
    assert.equal(isSafeSpanColor(bad), false, `isSafeSpanColor rejects unsafe color "${bad}"`);
  }

  // sanitizeSpanHref
  assert.equal(sanitizeSpanHref("https://studio.os/docs"), "https://studio.os/docs");
  assert.equal(sanitizeSpanHref("http://example.com/a?b=1"), "http://example.com/a?b=1");
  assert.equal(sanitizeSpanHref("mailto:team@studio.os"), "mailto:team@studio.os");
  assert.equal(sanitizeSpanHref("tel:+15551234"), "tel:+15551234");
  assert.equal(sanitizeSpanHref("/pricing"), "/pricing");
  assert.equal(sanitizeSpanHref("#features"), "#features");
  for (const badHref of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "//evil.test/phish",
    "/\\evil.test/phish",
    "https://studio.os/<script>",
    "https://",
    "https://studio.os/\u0000evil",
  ]) {
    assert.equal(sanitizeSpanHref(badHref), undefined, `sanitizeSpanHref rejects unsafe href "${badHref}"`);
  }

  // sanitizeTextSpans: strips malicious marks, caps span count (128) & total length (16,000), collapses plain-only -> undefined
  const hostileSpans = sanitizeTextSpans([
    { text: "Safe ", bold: true, color: "url(https://evil.test/x)", href: "javascript:alert(1)" },
    { text: "Link", color: "rgb(1, 2, 3))", href: "data:text/html,<script>alert(1)</script>" },
    { text: " Ok", color: "#4B57DB", href: "https://studio.os" },
  ]);
  assert.deepEqual(
    hostileSpans,
    [
      { text: "Safe ", bold: true },
      { text: "Link" },
      { text: " Ok", color: "#4B57DB", href: "https://studio.os" },
    ],
    "sanitizeTextSpans strips hostile colors/hrefs while keeping safe marks"
  );

  // Plain-only spans (including spans whose only marks were unsafe) collapse to undefined
  assert.equal(
    sanitizeTextSpans([{ text: "Just plain text" }, { text: " here" }]),
    undefined,
    "sanitizeTextSpans collapses plain-only spans to undefined"
  );
  assert.equal(
    sanitizeTextSpans([{ text: "Only hostile marks", color: "<script>", href: "javascript:alert(1)" }]),
    undefined,
    "sanitizeTextSpans collapses spans to undefined when all marks are stripped"
  );

  // Cap span count at 128
  const manySpans = Array.from({ length: 160 }, (_, i) => ({
    text: `w${i}`,
    bold: i % 2 === 0,
    italic: i % 2 === 1,
  }));
  const cappedByCount = sanitizeTextSpans(manySpans);
  assert.ok(cappedByCount, "capped span list is returned");
  assert.equal(cappedByCount.length, 128, "sanitizeTextSpans caps span count at 128");

  // Cap total length at 16,000 chars
  const cappedByChars = sanitizeTextSpans([
    { text: "a".repeat(12_000), bold: true },
    { text: "b".repeat(8_000), italic: true },
  ]);
  assert.ok(cappedByChars, "long span list is returned");
  assert.equal(
    spansToPlainText(cappedByChars).length,
    16_000,
    "sanitizeTextSpans caps total character length at 16,000"
  );

  // validateAndNormalizeDesignTree: preserves valid richText/typography/textGradient (linear, radial, conic + mobile clear sentinel) and strips invalid values
  const linearTextGrad: GradientValue = {
    type: "linear",
    angle: 450,
    interpolation: "oklch",
    stops: [
      { color: "#4B57DB", position: 0 },
      { color: "#0EA5E9", position: 100 },
    ],
  };
  const radialTextGrad: GradientValue = {
    type: "radial",
    position: { x: 140, y: -15 },
    stops: [
      { color: "#F43F5E", position: 0 },
      { color: "#7C3AED", position: 100 },
    ],
  };
  const conicTextGrad: GradientValue = {
    type: "conic",
    angle: 405,
    position: { x: 40, y: 60 },
    interpolation: "oklch",
    stops: [
      { color: "#4B57DB", position: 0 },
      { color: "#0EA5E9", position: 50 },
      { color: "#4B57DB", position: 100 },
    ],
  };

  const treeToValidate = {
    id: "root",
    type: "frame",
    name: "Page",
    style: { width: "fill" },
    children: [
      {
        id: "hero-section",
        type: "frame",
        name: "Hero",
        style: { width: "fill", direction: "column" },
        children: [
          {
            id: "valid-linear",
            type: "text",
            name: "Valid Linear",
            content: {
              text: "Ship faster",
              richText: [
                { text: "Ship ", bold: true },
                { text: "faster", color: "#4B57DB", href: "https://studio.os" },
              ],
            },
            style: {
              textTransform: "uppercase",
              fontVariantNumeric: "tabular-nums",
              textDecoration: "line-through",
              textGradient: linearTextGrad,
            },
            responsiveOverrides: {
              mobile: {
                textGradient: { type: "linear", stops: [] },
              },
            },
          },
          {
            id: "valid-radial",
            type: "text",
            name: "Valid Radial",
            content: { text: "Radial title" },
            style: { textGradient: radialTextGrad },
          },
          {
            id: "valid-conic",
            type: "text",
            name: "Valid Conic",
            content: { text: "Conic title" },
            style: { textGradient: conicTextGrad },
          },
          {
            id: "invalid-fields",
            type: "text",
            name: "Invalid Fields",
            content: {
              text: "Fallback text",
              richText: [{ text: "Fallback text", href: "javascript:alert(1)", color: "url(evil)" }],
            },
            style: {
              textTransform: "blink",
              fontVariantNumeric: "slashed-zero",
              textDecoration: "wavy",
              textGradient: { type: "linear", stops: [{ color: "#000000", position: 0 }] },
            },
          },
          {
            id: "hostile-gradient",
            type: "text",
            name: "Hostile Gradient",
            content: { text: "Safe headline" },
            style: {
              textGradient: {
                type: "linear",
                angle: 90,
                interpolation: "oklch",
                extraUntrusted: "background-image: url(https://evil.com/leak)",
                rawCss: "</style><script>alert(1)</script>",
                stops: [
                  { color: "red); background-image: url(https://evil.com/x", position: 0 },
                  { color: "</style><script>alert(1)</script>", position: 100 },
                ],
              },
            },
          },
          {
            id: "plain-only-backfill",
            type: "text",
            name: "Plain Backfill",
            content: {
              richText: [{ text: "Plain " }, { text: "backfilled copy" }],
            },
            style: {},
          },
        ],
      },
    ],
  } as unknown as DesignNode;

  // Direct gradientToCss / textGradientToCss defense-in-depth with hostile stop colors
  const hostileGradient: GradientValue = {
    type: "linear",
    angle: 90,
    stops: [
      { color: "red); background-image: url(https://evil.com/x", position: 0 },
      { color: "</style><script>alert(1)</script>", position: 100 },
    ],
  };
  assert.equal(isSafeGradientColor("red); background-image: url(https://evil.com/x"), false, "isSafeGradientColor rejects CSS injection payload");
  assert.equal(isSafeGradientColor("transparent"), true, "isSafeGradientColor allows transparent");
  const hostileBgCss = gradientToCss(hostileGradient);
  assert.equal(hostileBgCss, "linear-gradient(90deg, #000000 0%, #000000 100%)", "gradientToCss sanitizes malicious stop colors to #000000");
  assert.ok(!hostileBgCss.includes("url(") && !hostileBgCss.includes("</style>"), "gradientToCss emits zero url( or </style>");
  const hostileTextGradCss = textGradientToCss(hostileGradient);
  assert.ok(hostileTextGradCss, "textGradientToCss returns sanitized CSS object");
  assert.equal(hostileTextGradCss.backgroundImage, "linear-gradient(90deg, #000000 0%, #000000 100%)", "textGradientToCss sanitizes malicious stop colors");
  assert.ok(
    !hostileTextGradCss.backgroundImage.includes("url(") && !hostileTextGradCss.backgroundImage.includes("</style>"),
    "textGradientToCss emits zero url( or </style>"
  );

  const validatedRes = validateAndNormalizeDesignTree(treeToValidate);
  assert.equal(validatedRes.ok, true, "validateAndNormalizeDesignTree accepts tree with valid & invalid typography fields");
  const validatedSection = validatedRes.tree.children?.[0];
  assert.ok(validatedSection, "validator preserves section frame");
  const [validLinearNode, validRadialNode, validConicNode, invalidNode, hostileGradNode, plainBackfillNode] =
    validatedSection.children ?? [];

  assert.deepEqual(
    validLinearNode.content?.richText,
    [
      { text: "Ship ", bold: true },
      { text: "faster", color: "#4B57DB", href: "https://studio.os" },
    ],
    "validator preserves valid content.richText"
  );
  assert.equal(validLinearNode.style.textTransform, "uppercase", "validator preserves style.textTransform");
  assert.equal(validLinearNode.style.fontVariantNumeric, "tabular-nums", "validator preserves style.fontVariantNumeric");
  assert.equal(validLinearNode.style.textDecoration, "line-through", "validator preserves style.textDecoration: line-through");
  assert.equal(validLinearNode.style.textGradient?.angle, 90, "validator wraps linear textGradient angle 450 -> 90");
  assert.deepEqual(
    validLinearNode.responsiveOverrides?.mobile?.textGradient,
    { type: "linear", stops: [] },
    "validator preserves mobile textGradient clear sentinel { type, stops: [] }"
  );

  assert.equal(validRadialNode.style.textGradient?.type, "radial", "validator preserves radial textGradient");
  assert.deepEqual(
    validRadialNode.style.textGradient?.position,
    { x: 100, y: 0 },
    "validator clamps radial textGradient position to 0..100"
  );
  assert.equal(validConicNode.style.textGradient?.type, "conic", "validator preserves conic textGradient");
  assert.equal(validConicNode.style.textGradient?.angle, 45, "validator wraps conic textGradient angle 405 -> 45");

  assert.equal(invalidNode.content?.richText, undefined, "validator strips richText when all marks are hostile/plain-only");
  assert.equal(invalidNode.style.textTransform, undefined, "validator strips invalid textTransform");
  assert.equal(invalidNode.style.fontVariantNumeric, undefined, "validator strips invalid fontVariantNumeric");
  assert.equal(invalidNode.style.textDecoration, undefined, "validator strips invalid textDecoration");
  assert.equal(invalidNode.style.textGradient, undefined, "validator strips desktop textGradient with < 2 stops");

  // Hostile textGradient stops + untrusted extra keys stripped cleanly
  const sanitizedHostileGrad = hostileGradNode.style.textGradient as Record<string, unknown> | undefined;
  assert.ok(sanitizedHostileGrad, "validator keeps structurally valid gradient after sanitizing hostile stops");
  const serializedHostileGrad = JSON.stringify(sanitizedHostileGrad);
  assert.ok(!serializedHostileGrad.includes("url("), "validated textGradient contains zero url(");
  assert.ok(!serializedHostileGrad.includes("</style>"), "validated textGradient contains zero </style>");
  assert.deepEqual(
    Object.keys(sanitizedHostileGrad).sort(),
    ["angle", "interpolation", "stops", "type"],
    "validator strips extra untrusted keys from textGradient and keeps only allowlisted keys"
  );
  assert.deepEqual(
    sanitizedHostileGrad.stops,
    [
      { color: "#000000", position: 0 },
      { color: "#000000", position: 100 },
    ],
    "validator falls back malicious gradient stop colors to #000000"
  );

  // Plain-only richText without content.text backfills content.text cleanly
  assert.equal(
    plainBackfillNode.content?.text,
    "Plain backfilled copy",
    "validator backfills content.text when plain-only richText is provided without content.text"
  );
  assert.equal(
    plainBackfillNode.content?.richText,
    undefined,
    "validator deletes plain-only richText after backfilling content.text"
  );

  results.push(
    "2. Defense-in-depth sanitization (isSafeSpanColor, isSafeGradientColor, gradientToCss/textGradientToCss injection guard, allowlisted validator & plain-only backfill)"
  );

  // ── 3. CSS, HTML & TSX Export Parity ─────────────────────────────────────
  const styledCss = designStyleToCSS({
    background: "#111827",
    gradient: {
      type: "linear",
      angle: 180,
      stops: [
        { color: "#0F172A", position: 0 },
        { color: "#1E293B", position: 100 },
      ],
    },
    textTransform: "uppercase",
    fontVariantNumeric: "tabular-nums",
    textDecoration: "line-through",
    textGradient: {
      type: "linear",
      angle: 90,
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 100 },
      ],
    },
  });
  assert.equal(styledCss.textTransform, "uppercase", "designStyleToCSS emits textTransform: uppercase");
  assert.equal(styledCss.fontVariantNumeric, "tabular-nums", "designStyleToCSS emits fontVariantNumeric: tabular-nums");
  assert.equal(styledCss.textDecoration, "line-through", "designStyleToCSS emits textDecoration: line-through");
  assert.equal(
    styledCss.backgroundColor,
    "#111827",
    "designStyleToCSS preserves outer box backgroundColor when textGradient is set"
  );
  assert.equal(
    styledCss.background,
    "linear-gradient(180deg, #0F172A 0%, #1E293B 100%)",
    "designStyleToCSS does not clobber outer box background gradient when textGradient is set"
  );
  assert.equal(
    (styledCss as Record<string, unknown>).backgroundClip,
    undefined,
    "designStyleToCSS does not apply backgroundClip: text on outer box"
  );

  const exportTree: DesignNode = {
    id: "export-root",
    type: "frame",
    name: "ExportPage",
    style: { width: "fill", direction: "column" },
    children: [
      {
        id: "rich-grad-node",
        type: "text",
        name: "RichGradHeadline",
        content: {
          text: "Build api faster with docs",
          richText: [
            { text: "Build ", bold: true },
            { text: "api", code: true },
            { text: " " },
            { text: "faster", color: "#E11D48" },
            { text: " with " },
            { text: "docs", href: "https://studio.os/docs", underline: true },
          ],
        },
        style: {
          background: "#111827",
          textTransform: "uppercase",
          fontVariantNumeric: "tabular-nums",
          textDecoration: "line-through",
          textGradient: {
            type: "linear",
            angle: 90,
            stops: [
              { color: "#4B57DB", position: 0 },
              { color: "#0EA5E9", position: 100 },
            ],
          },
        },
      },
      {
        id: "linked-rich-node",
        type: "text",
        name: "LinkedRichText",
        content: {
          text: "Outer link and inner link",
          href: "https://studio.os/outer",
          richText: [
            { text: "Outer link and " },
            { text: "inner link", href: "https://studio.os/inner", bold: true },
          ],
        },
        style: { foreground: "#111111" },
      },
    ],
  };

  // designNodeToHTML parity checks
  const html = designNodeToHTML(exportTree);
  assert.ok(html.includes("text-transform: uppercase"), "HTML export emits text-transform: uppercase");
  assert.ok(html.includes("font-variant-numeric: tabular-nums"), "HTML export emits font-variant-numeric: tabular-nums");
  assert.ok(html.includes("text-decoration: line-through"), "HTML export emits text-decoration: line-through");
  assert.ok(html.includes("background-color: #111827"), "HTML export preserves outer box background-color alongside textGradient");
  assert.ok(
    html.includes("background-clip: text") && html.includes("-webkit-background-clip: text"),
    "HTML export wraps inner text with background-clip: text for textGradient"
  );
  assert.ok(
    html.includes('<a href="https://studio.os/docs" rel="noopener noreferrer"'),
    "HTML export emits semantic <a> for richText link span"
  );
  assert.ok(html.includes("<code "), "HTML export emits semantic <code> for inline code span");
  assert.ok(
    html.includes("-webkit-text-fill-color: #E11D48"),
    "HTML export emits explicit -webkit-text-fill-color for colored richText span"
  );

  // Prevent nested <a> when node itself has content.href
  const outerLinkIdx = html.indexOf('href="https://studio.os/outer"');
  assert.ok(outerLinkIdx !== -1, "HTML export renders outer node <a> for content.href");
  const outerAnchorEnd = html.indexOf("</a>", outerLinkIdx);
  const outerAnchorInner = html.slice(outerLinkIdx, outerAnchorEnd);
  assert.ok(
    !outerAnchorInner.includes("<a ") && !outerAnchorInner.includes("https://studio.os/inner"),
    "HTML export prevents nested <a> tags when text node itself has content.href"
  );

  // designNodeToTSX parity checks
  const tsx = designNodeToTSX(exportTree);
  assert.ok(tsx.includes("uppercase"), "TSX export emits Tailwind uppercase");
  assert.ok(tsx.includes("tabular-nums"), "TSX export emits Tailwind tabular-nums");
  assert.ok(tsx.includes("line-through"), "TSX export emits Tailwind line-through");
  assert.ok(tsx.includes("bg-[#111827]"), "TSX export preserves outer box background class alongside textGradient");
  assert.ok(
    tsx.includes("bg-clip-text text-transparent") && tsx.includes("linear-gradient(90deg, #4B57DB 0%, #0EA5E9 100%)"),
    "TSX export wraps inner text in bg-clip-text text-transparent <span> for textGradient"
  );
  assert.ok(
    tsx.includes('<a href="https://studio.os/docs" rel="noopener noreferrer"'),
    "TSX export emits clean JSX <a> for richText link span"
  );
  assert.ok(tsx.includes("<code className="), "TSX export emits clean JSX <code> for inline code span");
  assert.ok(
    tsx.includes('WebkitTextFillColor: "#E11D48"'),
    "TSX export emits explicit WebkitTextFillColor for colored richText span"
  );
  assert.ok(
    !tsx.includes("https://studio.os/inner"),
    "TSX export suppresses inner <a> href when text node itself has content.href"
  );

  // Byte-identical TSX on plain text nodes (no spurious <span> wrapper)
  const plainNodeTreeA: DesignNode = {
    id: "plain-root",
    type: "frame",
    name: "PlainPage",
    style: { width: "fill" },
    children: [
      {
        id: "plain-text",
        type: "text",
        name: "PlainCopy",
        content: { text: "Clean typography without rich spans." },
        style: { fontSize: 16, foreground: "#111111" },
      },
    ],
  };
  const plainNodeTreeB: DesignNode = {
    ...plainNodeTreeA,
    children: [
      {
        ...plainNodeTreeA.children![0]!,
        content: {
          text: "Clean typography without rich spans.",
          richText: [{ text: "Clean typography without rich spans." }],
        },
      },
    ],
  };
  const plainTsxA = designNodeToTSX(plainNodeTreeA);
  const plainTsxB = designNodeToTSX(plainNodeTreeB);
  assert.equal(
    plainTsxA,
    plainTsxB,
    "designNodeToTSX stays byte-identical on plain text nodes with or without plain-only richText"
  );
  assert.ok(
    plainTsxA.includes('{"Clean typography without rich spans."}') && !plainTsxA.includes("<span"),
    "plain text TSX emits direct text expression with zero extra <span> wrapper"
  );
  assert.ok(
    !plainTsxA.includes("whitespace-pre-wrap"),
    "single-line plain text TSX omits whitespace-pre-wrap to preserve clean plain-text output"
  );

  // Multi-line "\n" in richText emits whitespace-pre-wrap in TSX export
  const multiLineRichTree: DesignNode = {
    id: "multiline-root",
    type: "frame",
    name: "MultiLinePage",
    style: { width: "fill" },
    children: [
      {
        id: "multiline-rich",
        type: "text",
        name: "MultiLineHeadline",
        content: {
          text: "Line one\nLine two",
          richText: [
            { text: "Line one\n", bold: true },
            { text: "Line two", color: "#4B57DB" },
          ],
        },
        style: { fontSize: 24, foreground: "#111111" },
      },
    ],
  };
  const multiLineTsx = designNodeToTSX(multiLineRichTree);
  assert.ok(
    multiLineTsx.includes("whitespace-pre-wrap"),
    "designNodeToTSX emits whitespace-pre-wrap when richText contains '\\n'"
  );
  assert.ok(
    multiLineTsx.includes('{"Line one\\n"}'),
    "designNodeToTSX preserves literal '\\n' inside richText JSX span"
  );
  results.push(
    "3. CSS, HTML & TSX export parity (typography utilities, richText spans, multi-line whitespace-pre-wrap, textGradient isolation, no nested <a>, plain-text byte parity)"
  );

  // ── 4. V6 Copy/Paste Style (`useCanvasKeyboard.ts`) ──────────────────────
  const keyboardSrc = read("app/canvas-v1/hooks/useCanvasKeyboard.ts");
  const copyKeysMatch = keyboardSrc.match(/const STYLE_COPY_KEYS[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(copyKeysMatch, "STYLE_COPY_KEYS array found in useCanvasKeyboard.ts");
  for (const key of ["textTransform", "fontVariantNumeric", "textGradient"]) {
    assert.ok(
      copyKeysMatch[1].includes(`"${key}"`),
      `STYLE_COPY_KEYS includes "${key}"`
    );
  }

  const sourceGradient: GradientValue = {
    type: "conic",
    angle: 30,
    position: { x: 25, y: 75 },
    interpolation: "oklch",
    stops: [
      { color: "#4B57DB", position: 0 },
      { color: "#0EA5E9", position: 100 },
    ],
  };
  const copiedGradStyle = extractCopyableDesignStyle({
    textTransform: "uppercase",
    fontVariantNumeric: "tabular-nums",
    textDecoration: "line-through",
    textGradient: sourceGradient,
  });
  assert.ok(copiedGradStyle, "extractCopyableDesignStyle returns non-null for styled node");
  assert.equal(copiedGradStyle.textTransform, "uppercase");
  assert.equal(copiedGradStyle.fontVariantNumeric, "tabular-nums");
  assert.equal(copiedGradStyle.textDecoration, "line-through");
  assert.ok(copiedGradStyle.textGradient, "copied style preserves textGradient");
  assert.notEqual(
    copiedGradStyle.textGradient,
    sourceGradient,
    "copied textGradient is a fresh object"
  );
  assert.notEqual(
    copiedGradStyle.textGradient.stops,
    sourceGradient.stops,
    "copied textGradient.stops is a fresh array"
  );
  assert.notEqual(
    copiedGradStyle.textGradient.stops[0],
    sourceGradient.stops[0],
    "copied textGradient.stops[0] is deep-cloned"
  );
  // Mutating source stops/position must not affect copied clipboard
  sourceGradient.stops[0].color = "#000000";
  sourceGradient.position!.x = 99;
  assert.equal(
    copiedGradStyle.textGradient.stops[0].color,
    "#4B57DB",
    "mutating source gradient stop does not mutate copied style"
  );
  assert.equal(
    copiedGradStyle.textGradient.position?.x,
    25,
    "mutating source gradient position does not mutate copied style"
  );

  const copiedSolidForeground = extractCopyableDesignStyle({ foreground: "#1A1A1A" });
  assert.ok(copiedSolidForeground, "extractCopyableDesignStyle returns object for solid foreground");
  assert.equal(copiedSolidForeground.foreground, "#1A1A1A");
  assert.equal(
    "textGradient" in copiedSolidForeground && copiedSolidForeground.textGradient === undefined,
    true,
    "copying solid foreground sets complementary textGradient: undefined so paste clears gradient text"
  );
  results.push(
    "4. V6 Copy/Paste style (STYLE_COPY_KEYS coverage, deep-cloned textGradient.stops, complementary textGradient clearing)"
  );

  // ── 5. UI Surface & Design System Hygiene ────────────────────────────────
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { ComposeDocumentViewV6 } = await import("../app/canvas-v1/components/ComposeDocumentViewV6");
  const { InlineRichTextToolbar } = await import("../app/canvas-v1/components/InlineRichTextToolbar");

  // 5a. renderToStaticMarkup on ComposeDocumentViewV6 with richText + textGradient + nested-link guard
  const canvasMarkup = renderToStaticMarkup(
    React.createElement(ComposeDocumentViewV6, {
      tree: exportTree,
      interactive: false,
    })
  );
  assert.ok(canvasMarkup.includes("text-transform:uppercase"), "ComposeDocumentViewV6 renders text-transform:uppercase");
  assert.ok(canvasMarkup.includes("font-variant-numeric:tabular-nums"), "ComposeDocumentViewV6 renders tabular-nums");
  assert.ok(canvasMarkup.includes("text-decoration:line-through"), "ComposeDocumentViewV6 renders line-through");
  assert.ok(
    canvasMarkup.includes("background-clip:text") && canvasMarkup.includes("background-color:#111827"),
    "ComposeDocumentViewV6 renders inner gradient text clip while preserving outer box background-color"
  );
  assert.ok(
    canvasMarkup.includes("<code ") && canvasMarkup.includes('href="https://studio.os/docs"'),
    "ComposeDocumentViewV6 renders semantic <code> and <a> for richText spans"
  );
  assert.ok(
    canvasMarkup.includes("-webkit-text-fill-color:#E11D48"),
    "ComposeDocumentViewV6 emits explicit -webkit-text-fill-color on colored span"
  );
  assert.ok(
    !canvasMarkup.includes('href="https://studio.os/inner"'),
    "ComposeDocumentViewV6 suppresses inner span <a> href when text node has content.href"
  );

  // 5b. Mounted InlineRichTextToolbar surface & focus-preservation checks
  const fakeProto = FakeElement.prototype as unknown as {
    getBoundingClientRect?: () => {
      top: number;
      left: number;
      width: number;
      height: number;
      right: number;
      bottom: number;
    };
    select?: () => void;
  };
  fakeProto.getBoundingClientRect = () => ({
    top: 156,
    left: 260,
    width: 280,
    height: 36,
    right: 540,
    bottom: 192,
  });
  fakeProto.select = () => {};
  Object.assign(globalThis as unknown as Record<string, unknown>, {
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  });
  Object.assign(window as unknown as Record<string, unknown>, {
    innerWidth: 1280,
    innerHeight: 800,
  });
  const toolbarHost = fakeDocument.createElement("div");
  fakeDocument.body.appendChild(toolbarHost);
  const toolbarRoot = createRoot(toolbarHost as unknown as Element);

  const toggledMarks: string[] = [];
  const appliedColors: Array<string | undefined> = [];
  const appliedHrefs: Array<string | undefined> = [];
  let clearCount = 0;

  await act(async () => {
    toolbarRoot.render(
      React.createElement(InlineRichTextToolbar, {
        open: true,
        anchorRect: { top: 200, left: 320, width: 160, height: 24 },
        activeMarks: {
          bold: true,
          italic: false,
          underline: false,
          strikethrough: false,
          code: false,
          color: "#4B57DB",
          href: null,
          hasAnyMark: true,
        },
        onToggleMark: (k) => toggledMarks.push(k),
        onSetColor: (c) => appliedColors.push(c),
        onSetHref: (h) => appliedHrefs.push(h),
        onClearFormatting: () => {
          clearCount++;
        },
      })
    );
  });

  const toolbarEl = first(fakeDocument.body, byAttr("data-inline-rich-text-toolbar", "true"));
  assert.ok(toolbarEl, "mounted InlineRichTextToolbar renders portal toolbar root");
  assert.equal(
    toolbarEl.getAttribute(STUDIO_INSPECTOR_ATTRIBUTE),
    "",
    "InlineRichTextToolbar applies STUDIO_INSPECTOR_ROOT_PROPS"
  );

  for (const label of [
    "Bold",
    "Italic",
    "Underline",
    "Strikethrough",
    "Inline code",
    "Text highlight color",
    "Inline link",
    "Clear inline formatting",
  ]) {
    const btn = first(toolbarEl, byAttr("aria-label", label));
    assert.ok(btn, `InlineRichTextToolbar renders "${label}" control`);
    let defaultPrevented = false;
    let propagationStopped = false;
    (reactProps(btn).onMouseDown as (e: unknown) => void)({
      ...noopEvent,
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
    });
    assert.equal(
      defaultPrevented && propagationStopped,
      true,
      `"${label}" button prevents default + stops propagation onMouseDown to keep contentEditable selection`
    );
  }

  const italicBtn = first(toolbarEl, byAttr("aria-label", "Italic"))!;
  await act(async () => {
    (reactProps(italicBtn).onClick as () => void)();
  });
  assert.deepEqual(toggledMarks, ["italic"], "clicking Italic invokes onToggleMark('italic')");

  const colorBtn = first(toolbarEl, byAttr("aria-label", "Text highlight color"))!;
  await act(async () => {
    (reactProps(colorBtn).onClick as () => void)();
  });
  const crimsonSwatch = first(toolbarEl, byAttr("aria-label", "Set text color Crimson"));
  assert.ok(crimsonSwatch, "clicking Text highlight color opens swatch sub-popover");
  await act(async () => {
    (reactProps(crimsonSwatch).onClick as () => void)();
  });
  assert.deepEqual(appliedColors, ["#E11D48"], "clicking swatch invokes onSetColor('#E11D48')");

  const linkBtn = first(toolbarEl, byAttr("aria-label", "Inline link"))!;
  await act(async () => {
    (reactProps(linkBtn).onClick as () => void)();
  });
  const linkInput = first(toolbarEl, byAttr("aria-label", "Inline link URL"));
  assert.ok(linkInput, "clicking Inline link opens URL input sub-popover");
  await act(async () => {
    (reactProps(linkInput).onChange as (e: unknown) => void)({ target: { value: "javascript:alert(1)" } });
  });
  await act(async () => {
    (reactProps(linkInput).onKeyDown as (e: unknown) => void)({ ...noopEvent, key: "Enter" });
  });
  assert.deepEqual(appliedHrefs, [], "hostile javascript: URL is rejected on Enter");

  await act(async () => {
    (reactProps(linkInput).onChange as (e: unknown) => void)({ target: { value: "https://studio.os/guide" } });
  });
  await act(async () => {
    (reactProps(linkInput).onKeyDown as (e: unknown) => void)({ ...noopEvent, key: "Enter" });
  });
  assert.deepEqual(appliedHrefs, ["https://studio.os/guide"], "safe https:// URL is applied on Enter");

  const clearBtn = first(toolbarEl, byAttr("aria-label", "Clear inline formatting"))!;
  await act(async () => {
    (reactProps(clearBtn).onClick as () => void)();
  });
  assert.equal(clearCount, 1, "Clear inline formatting invokes onClearFormatting");

  // Top-of-viewport flip (anchorRect.top < 52 -> positions below at bottom + 8) + disableLinks
  await act(async () => {
    toolbarRoot.render(
      React.createElement(InlineRichTextToolbar, {
        open: true,
        anchorRect: { top: 20, left: 320, width: 160, height: 24, bottom: 44 },
        activeMarks: {
          bold: false,
          italic: false,
          underline: false,
          strikethrough: false,
          code: false,
          color: null,
          href: null,
          hasAnyMark: false,
        },
        disableLinks: true,
        onToggleMark: () => {},
        onSetColor: () => {},
        onSetHref: () => {},
        onClearFormatting: () => {},
      })
    );
  });
  const flippedToolbarEl = first(fakeDocument.body, byAttr("data-inline-rich-text-toolbar", "true"))!;
  const flippedStyle = (reactProps(flippedToolbarEl).style ?? {}) as { top?: number };
  assert.equal(
    flippedStyle.top,
    52,
    "InlineRichTextToolbar flips below selection (anchorRect.bottom + 8) when anchorRect.top < 52"
  );
  const disabledLinkBtn = first(flippedToolbarEl, byAttr("aria-label", "Inline link"))!;
  assert.equal(
    Boolean(reactProps(disabledLinkBtn).disabled),
    true,
    "InlineRichTextToolbar disables Inline link button when disableLinks is true"
  );
  assert.equal(
    disabledLinkBtn.getAttribute("title"),
    "Node already has a link",
    "Disabled Inline link button sets title='Node already has a link'"
  );

  await act(async () => {
    toolbarRoot.unmount();
  });

  // 5c. Source & design-system hygiene checks
  const toolbarSrc = read("app/canvas-v1/components/InlineRichTextToolbar.tsx");
  const composeV6Src = read("app/canvas-v1/components/ComposeDocumentViewV6.tsx");
  const inspectorSrc = read("app/canvas-v1/components/inspector/DesignNodeInspector.tsx");

  for (const token of [
    "Bold",
    "Italic",
    "Underline",
    "Strikethrough",
    "Inline code",
    "Text highlight color",
    "Inline link",
    "Node already has a link",
    "STUDIO_INSPECTOR_ROOT_PROPS",
    "onMouseDown",
    "preventDefault",
  ]) {
    assert.ok(toolbarSrc.includes(token), `InlineRichTextToolbar.tsx includes "${token}"`);
  }
  assert.ok(!/\brounded-(?:lg|xl)\b/.test(toolbarSrc), "InlineRichTextToolbar.tsx has zero rounded-lg / rounded-xl");
  assert.ok(!/backdrop-blur/.test(toolbarSrc), "InlineRichTextToolbar.tsx has zero backdrop-blur");

  for (const token of [
    "renderRichTextSpans",
    "textGradientToCss",
    "reconcileTextEditWithSpans",
    "readEditablePlainText",
    "data-caret-pad",
    "isRevert",
  ]) {
    assert.ok(composeV6Src.includes(token), `ComposeDocumentViewV6.tsx includes "${token}"`);
  }

  for (const token of ["Text transform", "Numeric figures", "Text fill type", "Strike"]) {
    assert.ok(inspectorSrc.includes(token), `DesignNodeInspector.tsx includes "${token}"`);
  }

  results.push(
    "5. UI surface & design-system hygiene (ComposeDocumentViewV6 markup, mounted InlineRichTextToolbar, DesignNodeInspector controls, zero rounded-lg/xl/backdrop-blur)"
  );

  // ── 6. PR #115 Review Findings Regression Gates ─────────────────────────────

  // 6a. [P2] patch_node plain-text update clears stale richText & never gets shadowed
  const richArtboardTree: DesignNode = {
    id: "rt-root",
    type: "frame",
    name: "Root",
    style: { width: "fill", display: "flex", flexDirection: "column" },
    children: [
      {
        id: "rt-section",
        type: "frame",
        name: "Hero",
        style: { width: "fill", display: "flex", flexDirection: "column" },
        children: [
          {
            id: "rt-heading",
            type: "text",
            name: "Heading",
            content: {
              text: "Formatted copy",
              richText: [{ text: "Formatted ", bold: true }, { text: "copy" }],
            },
            style: { foreground: "#111111" },
          },
        ],
      },
    ],
  };
  const baseCanvas = {
    ...createEmptyCanvas(),
    items: [
      {
        kind: "artboard",
        id: "ab-rt",
        siteId: "site-rt",
        breakpoint: "desktop",
        name: "Page",
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        pageTree: richArtboardTree,
      } satisfies ArtboardItem,
    ],
  };

  const patchedResult = applyCanvasAgentOperations(baseCanvas, [
    {
      type: "patch_node",
      itemId: "ab-rt",
      nodeId: "rt-heading",
      content: { text: "Updated copy" },
    },
  ]);
  assert.equal(patchedResult.errors.length, 0, "patch_node plain-text update succeeds with zero errors");
  const patchedArtboard = patchedResult.state.items[0] as ArtboardItem;
  const patchedHeading = findDesignNodeById(patchedArtboard.pageTree as DesignNode, "rt-heading")!;
  assert.equal(patchedHeading.content?.text, "Updated copy", "patch_node updates content.text");
  assert.equal(patchedHeading.content?.richText, undefined, "patch_node clears stale richText when text changes");

  const patchedHtml = designNodeToHTML(patchedArtboard.pageTree as DesignNode);
  const patchedTsx = designNodeToTSX(patchedArtboard.pageTree as DesignNode);
  assert.ok(
    patchedHtml.includes("Updated copy") && !patchedHtml.includes("Formatted copy"),
    "HTML export after patch_node renders Updated copy and not Formatted copy",
  );
  assert.ok(
    patchedTsx.includes("Updated copy") && !patchedTsx.includes("Formatted copy"),
    "TSX export after patch_node renders Updated copy and not Formatted copy",
  );

  // Defense-in-depth: mismatched content.text vs stale content.richText never shadows plain text
  const staleMismatchedNode: DesignNode = {
    id: "stale-node",
    type: "text",
    name: "Stale",
    content: {
      text: "New Copy",
      richText: [{ text: "Old Copy", bold: true }],
    },
    style: {},
  };
  assert.equal(
    getEffectiveRichText(staleMismatchedNode.content),
    undefined,
    "getEffectiveRichText ignores stale richText when spansToPlainText !== content.text",
  );
  const staleHtml = designNodeToHTML(staleMismatchedNode);
  const staleTsx = designNodeToTSX(staleMismatchedNode);
  assert.ok(staleHtml.includes("New Copy") && !staleHtml.includes("Old Copy"), "HTML export ignores stale richText");
  assert.ok(staleTsx.includes("New Copy") && !staleTsx.includes("Old Copy"), "TSX export ignores stale richText");

  const desktopAndMobileCanvas = {
    ...baseCanvas,
    items: [
      baseCanvas.items[0]!,
      {
        ...(baseCanvas.items[0] as ArtboardItem),
        id: "ab-rt-mobile",
        breakpoint: "mobile" as const,
      },
    ],
  };
  const siteTextUpdated = canvasReducer(createInitialReducerState(desktopAndMobileCanvas), {
    type: "UPDATE_NODE",
    itemId: "ab-rt",
    nodeId: "rt-heading",
    changes: { content: { text: "Site synced copy" } },
    siteContentPatch: { text: "Site synced copy", richText: undefined },
  });
  const siteUpdatedMobileHeading = findDesignNodeById(
    (siteTextUpdated.items[1] as ArtboardItem).pageTree as DesignNode,
    "rt-heading",
  )!;
  assert.equal(siteUpdatedMobileHeading.content?.text, "Site synced copy");
  assert.equal(
    siteUpdatedMobileHeading.content?.richText,
    undefined,
    "UPDATE_NODE siteContentPatch clears stale richText on paired artboard",
  );

  // 6b. [P2] Clearing formatting on a component instance survives JSON serialization/reload
  const richMaster: ComponentMaster = {
    id: "comp-rich",
    name: "RichCard",
    category: "Card",
    source: "user",
    version: 1,
    createdAt: "2026-11-30T00:00:00Z",
    updatedAt: "2026-11-30T00:00:00Z",
    tree: {
      id: "m-root",
      type: "frame",
      name: "Card",
      style: {},
      children: [
        {
          id: "m-text",
          type: "text",
          name: "Title",
          content: {
            text: "Hello World",
            richText: [{ text: "Hello ", bold: true }, { text: "World" }],
          },
          style: {},
        },
      ],
    },
  };
  const instanceRoot: DesignNode = {
    id: "inst-1",
    type: "frame",
    name: "Card Instance",
    style: {},
    componentRef: {
      masterId: "comp-rich",
      masterVersion: 1,
      overrides: {},
    },
  };
  const instanceCanvas = createInitialReducerState({
    ...createEmptyCanvas(),
    components: [richMaster],
    items: [
      {
        kind: "artboard",
        id: "ab-inst",
        siteId: "site-inst",
        breakpoint: "desktop",
        name: "Page",
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        pageTree: {
          id: "page-root",
          type: "frame",
          name: "Page",
          style: {},
          children: [instanceRoot],
        },
      } satisfies ArtboardItem,
    ],
  });

  const clearedInstState = canvasReducer(instanceCanvas, {
    type: "UPDATE_INSTANCE_OVERRIDE",
    itemId: "ab-inst",
    instanceId: "inst-1",
    masterNodeId: "m-text",
    override: { content: { text: "Hello World", richText: [] } },
  });
  const persistedInst = JSON.parse(
    JSON.stringify(
      findDesignNodeById(
        (clearedInstState.items[0] as ArtboardItem).pageTree as DesignNode,
        "inst-1",
      )!,
    ),
  ) as DesignNode;
  const resolvedAfterReload = resolveInstance(persistedInst, richMaster);
  const resolvedTitle = findDesignNodeById(resolvedAfterReload, "inst-1::m-text")!;
  assert.equal(resolvedTitle.content?.text, "Hello World", "reloaded instance keeps plain text");
  assert.equal(
    resolvedTitle.content?.richText,
    undefined,
    "clearing formatting on component instance survives JSON reload without master formatting returning",
  );
  const bakedAfterReload = bakeInstance(persistedInst, richMaster);
  const bakedTitle = bakedAfterReload.children![0]!;
  assert.equal(bakedTitle.content?.richText, undefined, "bakeInstance also omits cleared richText");

  const artboardSrc = read("app/canvas-v1/components/CanvasArtboard.tsx");
  const frameSrc = read("app/canvas-v1/components/CanvasFrame.tsx");
  assert.ok(
    artboardSrc.includes("richText: richText && richText.length > 0 ? richText : []"),
    "CanvasArtboard writes [] tombstone when clearing instance richText",
  );
  assert.ok(
    frameSrc.includes("richText: richText && richText.length > 0 ? richText : []"),
    "CanvasFrame writes [] tombstone when clearing instance richText",
  );

  // 6c. [P2] Undo does not restore formatting canceled with Escape
  const plainCanvas = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [
      {
        kind: "artboard",
        id: "ab-hist",
        siteId: "site-hist",
        breakpoint: "desktop",
        name: "Page",
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        pageTree: {
          id: "h-root",
          type: "frame",
          name: "Root",
          style: {},
          children: [
            {
              id: "h-text",
              type: "text",
              name: "Title",
              content: { text: "Hello" },
              style: {},
            },
          ],
        },
      } satisfies ArtboardItem,
    ],
  });
  let histState = canvasReducer(plainCanvas, { type: "PUSH_HISTORY", description: "Prior edit" });
  histState = canvasReducer(histState, {
    type: "UPDATE_NODE",
    itemId: "ab-hist",
    nodeId: "h-text",
    changes: { content: { text: "Hello" }, name: "TitleBeforeSession" },
  });
  const priorHistoryCount = histState.history.entries.length;
  const sessionKey = Symbol("inline-text-edit");

  // Start edit + apply Bold + apply Italic (coalesced into 1 session entry)
  histState = canvasReducer(histState, {
    type: "PUSH_HISTORY",
    description: "Edit text",
    coalesceKey: sessionKey,
  });
  histState = canvasReducer(histState, {
    type: "PUSH_HISTORY",
    description: "Edit text",
    coalesceKey: sessionKey,
  });
  histState = canvasReducer(histState, {
    type: "UPDATE_NODE",
    itemId: "ab-hist",
    nodeId: "h-text",
    changes: { content: { text: "Hello", richText: [{ text: "Hello", bold: true }] } },
  });
  histState = canvasReducer(histState, {
    type: "PUSH_HISTORY",
    description: "Edit text",
    coalesceKey: sessionKey,
  });
  histState = canvasReducer(histState, {
    type: "UPDATE_NODE",
    itemId: "ab-hist",
    nodeId: "h-text",
    changes: { content: { text: "Hello", richText: [{ text: "Hello", bold: true, italic: true }] } },
  });
  assert.equal(
    histState.history.entries.length,
    priorHistoryCount + 1,
    "edit session pushes at most one coalesced history entry",
  );

  // Press Escape → REVERT_HISTORY_SESSION drops session and restores pre-session state
  histState = canvasReducer(histState, {
    type: "REVERT_HISTORY_SESSION",
    coalesceKey: sessionKey,
  });
  const revertedNode = findDesignNodeById(
    (histState.items[0] as ArtboardItem).pageTree as DesignNode,
    "h-text",
  )!;
  assert.equal(revertedNode.content?.richText, undefined, "Escape drops Bold+Italic formatting");
  assert.equal(histState.history.entries.length, priorHistoryCount, "Escape pops session entry from history");
  assert.equal(histState.history.cursor, priorHistoryCount - 1, "Escape restores history cursor");

  // Now Undo → undoes prior edit, NEVER restores canceled Bold or Italic
  histState = canvasReducer(histState, { type: "UNDO" });
  const afterUndoNode = findDesignNodeById(
    (histState.items[0] as ArtboardItem).pageTree as DesignNode,
    "h-text",
  )!;
  assert.equal(afterUndoNode.name, "Title", "Undo steps back to prior edit");
  assert.equal(afterUndoNode.content?.richText, undefined, "Undo never restores Escape-canceled formatting");
  assert.ok(!composeV6Src.includes('"Format text"'), "ComposeDocumentViewV6 never pushes extra Format text history entries");
  assert.ok(composeV6Src.includes("onRevertHistorySession"), "ComposeDocumentViewV6 wires onRevertHistorySession for Escape");

  // 6d. [P2] Deleting repeated characters preserves formatting of the remaining character
  const repeatedSpans: TextSpan[] = [{ text: "A", bold: true }, { text: "A" }];
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "A", { replaceStart: 0, replaceEnd: 1, caretAfter: 0 }),
    [{ text: "A" }],
    "deleting first bold 'A' (targetRange) leaves remaining 'A' plain",
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "A", { caretAfter: 0 }),
    [{ text: "A" }],
    "deleting first bold 'A' (caretAfter=0) leaves remaining 'A' plain",
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "A", { replaceStart: 1, replaceEnd: 2, caretAfter: 1 }),
    [{ text: "A", bold: true }],
    "deleting second plain 'A' (targetRange) leaves remaining 'A' bold",
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "A", { caretAfter: 1 }),
    [{ text: "A", bold: true }],
    "deleting second plain 'A' (caretAfter=1) leaves remaining 'A' bold",
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "AAA", { caretAfter: 1 }),
    [{ text: "AA", bold: true }, { text: "A" }],
    "inserting 'A' at start of bold 'A' + plain 'A' inherits bold",
  );
  assert.deepEqual(
    reconcileTextEditWithSpans(repeatedSpans, "AAA", { caretAfter: 3 }),
    [{ text: "A", bold: true }, { text: "AA" }],
    "inserting 'A' at end of bold 'A' + plain 'A' stays plain",
  );
  assert.ok(
    composeV6Src.includes("beforeinput") && composeV6Src.includes("caretAfter"),
    "ComposeDocumentViewV6 captures beforeinput range and caretAfter for span reconciliation",
  );

  results.push(
    "6. PR #115 Review Regression Gates (patch_node/stale richText, instance clear tombstone, Escape undo isolation, repeated-char edit reconciliation)"
  );

  for (const line of results) console.log(`PASS  ${line}`);
  console.log(`rich-text-typography proof: ${results.length}/${results.length} checks passed`);
}

void main();
