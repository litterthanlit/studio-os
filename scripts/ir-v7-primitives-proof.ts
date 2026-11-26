/**
 * Proof gate — IR v7 primitives (icon, input, constrained svg) & multi-layer/inset shadows (G-17).
 *
 * Verifies:
 * 1. G-17 parseShadow: multi-layer comma shadows (preserving rgba() commas), inset → innerShadow,
 *    unitless 0 lengths, leading color syntax, all-or-nothing fallback on unsupported units/negative blur.
 * 2. Icon primitive: name normalization, aliases, fallback, validator normalization, HTML deterministic SVG,
 *    and TSX Lucide named imports.
 * 3. Input primitive: text/search/email/password/select/toggle validation, HTML/TSX rendering,
 *    password masking, and mobile touch-target check inclusion.
 * 4. Constrained SVG primitive: structured svgElements + svgMarkup normalization, strict XSS/SSRF rejection
 *    (script, foreignObject, use, image, onload, url(), javascript:, external links), pure-XSS node dropped,
 *    and defense-in-depth in sanitizeTreeStyles and designNodeToHTML.
 * 5. emptyBodyReason recognizes icon, input, and svg as body content.
 *
 * Run: npm run proof:ir-v7-primitives
 */
import assert from "node:assert/strict";
import type { DesignNode } from "../lib/canvas/design-node";
import { parseShadow, normalizeLegacyEffects, shadowEffectsToCss } from "../lib/canvas/design-effects";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { normalizeIconName, resolveIcon, resolveIconName } from "../lib/canvas/icon-registry";
import { parseSafeSvgMarkup, sanitizeSvgElements } from "../lib/canvas/safe-svg";
import { sanitizeTreeStyles, validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { emptyBodyReason } from "../lib/verify/empty-body";
import { touchCheck } from "../lib/verify/checks/touch";

function log(msg: string) {
  console.log(`[proof:ir-v7-primitives] ${msg}`);
}

// 1. G-17: Multi-layer & inset box-shadow parsing
{
  const insetOnly = parseShadow("inset 0 2px 4px rgba(0, 0, 0, 0.25)");
  assert.equal(insetOnly.length, 1);
  assert.equal(insetOnly[0]!.type, "innerShadow");
  assert.deepEqual(
    { x: insetOnly[0]!.x, y: insetOnly[0]!.y, blur: insetOnly[0]!.blur, spread: insetOnly[0]!.spread, color: insetOnly[0]!.color },
    { x: 0, y: 2, blur: 4, spread: 0, color: "rgba(0, 0, 0, 0.25)" },
  );

  const multi = parseShadow("0 1px 2px rgba(0, 0, 0, 0.08), 0 8px 24px -4px rgba(15, 23, 42, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.7)");
  assert.equal(multi.length, 3);
  assert.equal(multi[0]!.type, "dropShadow");
  assert.equal(multi[1]!.type, "dropShadow");
  assert.equal(multi[1]!.spread, -4);
  assert.equal(multi[2]!.type, "innerShadow");
  assert.equal(multi[2]!.color, "rgba(255, 255, 255, 0.7)");

  const cssOut = shadowEffectsToCss(multi);
  assert.equal(
    cssOut,
    "0px 1px 2px 0px rgba(0, 0, 0, 0.08), 0px 8px 24px -4px rgba(15, 23, 42, 0.14), inset 0px 1px 0px 0px rgba(255, 255, 255, 0.7)",
  );

  // Leading color + trailing inset (valid CSS box-shadow grammar)
  const reordered = parseShadow("#111111 0px 4px 8px 2px inset");
  assert.equal(reordered.length, 1);
  assert.equal(reordered[0]!.type, "innerShadow");
  assert.equal(reordered[0]!.color, "#111111");

  // Negative blur rejected
  assert.deepEqual(parseShadow("0px 2px -4px rgba(0,0,0,0.2)"), []);

  // All-or-nothing: mixed px + unsupported rem returns [] so designStyleToCSS preserves raw shadow
  const mixedUnsupported = "0 1px 2px rgba(0,0,0,0.1), 0 1rem 2rem rgba(0,0,0,0.2)";
  assert.deepEqual(parseShadow(mixedUnsupported), []);
  assert.equal(normalizeLegacyEffects({ shadow: mixedUnsupported }), undefined);
  assert.equal(designStyleToCSS({ shadow: mixedUnsupported }).boxShadow, mixedUnsupported);
  // Unparsed shadow + blur: blur becomes an effect, the raw shadow still survives
  const shadowWithBlur = designStyleToCSS({ shadow: mixedUnsupported, blur: 4 });
  assert.equal(shadowWithBlur.boxShadow, mixedUnsupported, "raw shadow kept when only blur parsed");
  assert.equal(shadowWithBlur.filter, "blur(4px)");
  // Explicit effects array without shadows wins over legacy shadow
  assert.equal(
    designStyleToCSS({ shadow: mixedUnsupported, effects: [{ id: "b", type: "layerBlur", enabled: true, radius: 2 }] }).boxShadow,
    undefined,
  );

  log("1. G-17 parseShadow: inset, multi-layer rgba(), reordered tokens, and all-or-nothing raw fallback pass");
}

// 2. Icon primitive
{
  assert.equal(normalizeIconName("ArrowRight"), "arrow-right");
  assert.equal(normalizeIconName("lucide:bar_chart_3"), "bar-chart-3");
  assert.equal(normalizeIconName("magnifying-glass"), "search");
  assert.equal(normalizeIconName("totally-unknown-icon-xyz"), "circle");
  assert.equal(resolveIconName("totally-unknown-icon-xyz"), null, "unknown names do not resolve (inspector reverts)");
  assert.equal(resolveIconName("magnifying-glass"), "search", "aliases resolve to the canonical name");

  const resolved = resolveIcon("trending-up");
  assert.equal(resolved.canonicalName, "trending-up");
  assert.equal(resolved.pascalName, "TrendingUp");
  assert.ok(resolved.elements.length > 0);
  log("2. icon registry: kebab/Pascal/alias normalization and Lucide geometry lookup pass");
}

// 3. Full IR v7 tree validation, HTML export, and TSX export
{
  const rawTree = {
    id: "v7-root",
    type: "frame",
    name: "App Panel",
    style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 }, width: 420, background: "#FFFFFF" },
    children: [
      {
        id: "sec-controls",
        type: "frame",
        name: "Controls",
        style: { display: "flex", flexDirection: "column", gap: 12 },
        children: [
          { id: "ic-trend", type: "icon", name: "Trend", style: { width: 20, height: 20, foreground: "#4B57DB" }, content: { iconName: "TrendingUp", strokeWidth: 2, label: "Revenue trend" } },
          { id: "in-search", type: "input", name: "Search", style: { width: "fill", height: 40 }, content: { inputType: "search", placeholder: "Search invoices...", inputState: "focus" } },
          { id: "in-pass", type: "input", name: "Password", style: { width: "fill", height: 40 }, content: { inputType: "password", value: "supersecret" } },
          { id: "in-select", type: "input", name: "Plan", style: { width: "fill", height: 40 }, content: { inputType: "select", value: "Pro Annual" } },
          { id: "in-toggle", type: "input", name: "Alerts", style: { accent: "#4B57DB" }, content: { inputType: "toggle", checked: true } },
          {
            id: "svg-spark",
            type: "svg",
            name: "Sparkline",
            style: { width: 160, height: 48, foreground: "#4B57DB" },
            content: {
              svgMarkup: `<svg viewBox="0 0 160 48" onload="alert(1)"><script>alert(1)</script><polyline points="0,40 40,28 80,32 120,14 160,8" stroke="#4B57DB" stroke-width="2" fill="none" onclick="evil()" /><foreignObject><div>xss</div></foreignObject></svg>`,
            },
          },
          {
            id: "svg-pure-xss",
            type: "svg",
            name: "Pure XSS",
            style: { width: 40, height: 40 },
            content: {
              svgMarkup: `<svg viewBox="0 0 24 24"><script>alert(1)</script><use href="https://evil.test/x.svg#a" /><image href="http://127.0.0.1/secret" /></svg>`,
            },
          },
        ],
      },
    ],
  };

  const validated = validateAndNormalizeDesignTree(rawTree);
  assert.equal(validated.ok, true, "IR v7 tree validates");

  const controls = validated.tree.children![0]!.children!;
  assert.equal(controls.length, 6, "pure-XSS svg node is dropped completely");
  assert.equal(controls[0]!.content?.iconName, "trending-up", "iconName normalized to kebab-case");

  const spark = controls.find((n) => n.id === "svg-spark")!;
  assert.equal(spark.content?.svgMarkup, undefined, "raw svgMarkup stripped after parsing");
  assert.equal(spark.content?.svgViewBox, "0 0 160 48");
  assert.equal(spark.content?.svgElements?.length, 1, "only safe polyline survives");
  assert.equal(spark.content?.svgElements?.[0]?.attrs.onclick, undefined, "event handler stripped");

  const html = designNodeToHTML(validated.tree, { outputMode: "fragment", nodeIdAttributes: true });
  assert.ok(html.includes('aria-label="Revenue trend"'), "icon renders aria-label");
  assert.ok(html.includes("Search invoices..."), "search input renders placeholder");
  assert.ok(!html.includes("supersecret"), "password value is masked in HTML");
  assert.ok(html.includes("•••••••••••"), "password renders bullets");
  assert.ok(html.includes('role="switch" aria-checked="true"'), "toggle renders switch role");
  assert.ok(html.includes('<polyline points="0,40 40,28 80,32 120,14 160,8"'), "safe svg polyline renders");
  assert.ok(!/<script|foreignObject|onload|onclick|127\.0\.0\.1|evil\.test/i.test(html), "zero hostile SVG markup in HTML");

  // Deterministic HTML check
  assert.equal(designNodeToHTML(validated.tree, { outputMode: "fragment" }), designNodeToHTML(validated.tree, { outputMode: "fragment" }));

  const tsx = designNodeToTSX(validated.tree, { componentName: "MetricsPanel" });
  assert.ok(tsx.includes('import { Search, TrendingUp } from "lucide-react";'), "TSX imports used Lucide icons sorted");
  assert.ok(tsx.includes("<TrendingUp size={20} strokeWidth={2}"), "TSX renders Lucide icon component");
  assert.ok(tsx.includes('type="search"') && tsx.includes("<select") && tsx.includes('role="switch"'), "TSX renders semantic input/select/switch elements");
  assert.ok(tsx.includes('<svg viewBox="0 0 160 48"'), "TSX renders clean SVG");
  assert.ok(!/<script|foreignObject|onload|onclick/i.test(tsx), "zero hostile SVG markup in TSX");

  log("3. validator, HTML export, and TSX export (with Lucide imports) pass for icon, input, and svg");
}

// 3b. Icon accessible names and input border longhands
{
  const unlabeled = designNodeToHTML(
    { id: "ic-plain", type: "icon", name: "Decorative Arrow", style: { width: 16, height: 16 }, content: { iconName: "arrow-right" } },
    { outputMode: "fragment" },
  );
  assert.ok(unlabeled.startsWith('<span aria-hidden="true"'), "unlabeled icon wrapper is aria-hidden");
  assert.ok(!unlabeled.includes("Decorative Arrow") && !unlabeled.includes('role="img"'), "icon does not fall back to node.name");

  const bordered = designNodeToHTML(
    { id: "in-b", type: "input", name: "Email", style: { borderWidth: 2, borderColor: "#111111" }, content: { inputType: "email", placeholder: "you@site.com" } },
    { outputMode: "fragment" },
  );
  assert.ok(/border-width: 2px/.test(bordered) && /border-color: #111111/.test(bordered), "input keeps user border width and color");
  assert.ok(!/border: 1px solid/.test(bordered), "no default border shorthand overrides user longhands");

  const errored = designNodeToHTML(
    { id: "in-e", type: "input", name: "Email", style: { borderWidth: 2, borderColor: "#111111" }, content: { inputType: "email", inputState: "error" } },
    { outputMode: "fragment" },
  );
  assert.ok(/border-width: 2px/.test(errored) && /border-color: #DC2626/.test(errored), "error state colors the border, keeps the width");

  // TSX: toggle track colors + default/custom size, and focus/error border + ring classes
  const toggleTsx = (content: DesignNode["content"], style: DesignNode["style"]) =>
    designNodeToTSX({ id: "t", type: "input", name: "Toggle", style, content: { inputType: "toggle", ...content } });
  const onDefault = toggleTsx({ checked: true }, {});
  assert.ok(onDefault.includes('background: "#4B57DB"'), "checked toggle defaults to the accent track");
  assert.ok(/role="switch"[^>]*className="[^"]*\bw-10\b[^"]*h-\[22px\]/.test(onDefault), "default 40x22 track");
  assert.ok(onDefault.includes("h-[18px] w-[18px]"), "default knob is 18px");
  const offCustom = toggleTsx({ checked: false }, { width: 52, height: 30, background: "#E4E4E7", accent: "#16A34A" });
  assert.ok(offCustom.includes('background: "#E4E4E7"') && !offCustom.includes("#16A34A"), "unchecked toggle uses node background");
  assert.ok(/w-\[52px\]/.test(offCustom) && /h-\[30px\]/.test(offCustom) && offCustom.includes("h-[26px] w-[26px]"), "custom track size and knob");
  assert.ok(toggleTsx({ checked: false }, {}).includes('background: "#D4D4D8"'), "unchecked toggle default track");

  const errTsx = designNodeToTSX({ id: "e", type: "input", name: "Email", style: { borderColor: "#111111" }, content: { inputType: "email", inputState: "error" } });
  assert.ok(errTsx.includes("border-[#DC2626] ring-2 ring-[rgba(220,38,38,0.16)]"), "error input gets red border + ring");
  assert.ok(!errTsx.includes("border-[#111111]"), "error border replaces the base border color");
  const focusTsx = designNodeToTSX({ id: "f", type: "input", name: "Search", style: {}, content: { inputType: "search", inputState: "focus" } });
  assert.ok(focusTsx.includes("border-[#4B57DB] ring-2 ring-[rgba(75,87,219,0.2)]"), "focus search wrapper gets accent border + ring");
  const selectTsx = designNodeToTSX({ id: "s", type: "input", name: "Plan", style: { accent: "#16A34A" }, content: { inputType: "select", inputState: "focus" } });
  assert.ok(/<select[^>]*border-\[#16A34A\] ring-2/.test(selectTsx), "focus select uses node accent");
  const errMobileTsx = designNodeToTSX({
    id: "em",
    type: "input",
    name: "Email",
    style: { borderColor: "#111111" },
    responsiveOverrides: { mobile: { borderColor: "#222222", fontSize: 13 } },
    content: { inputType: "email", inputState: "error" },
  });
  assert.ok(!/\[@media\(max-width:767px\)\]:border-\[#/.test(errMobileTsx), "error state drops the mobile border-color class");
  assert.ok(errMobileTsx.includes("[@media(max-width:767px)]:text-[13px]"), "other mobile overrides survive");
  const mobileToggle = toggleTsx({ checked: true }, { height: 22 });
  assert.ok(!mobileToggle.includes("[@media(max-width:767px)]:h-"), "no mobile knob class without a mobile height");
  const mobileKnobTsx = designNodeToTSX({
    id: "tm",
    type: "input",
    name: "Toggle",
    style: { height: 22 },
    responsiveOverrides: { mobile: { height: 30 } },
    content: { inputType: "toggle", checked: true },
  });
  assert.ok(
    /<span className="[^"]*h-\[18px\] w-\[18px\] \[@media\(max-width:767px\)\]:h-\[26px\] \[@media\(max-width:767px\)\]:w-\[26px\]/.test(mobileKnobTsx),
    "mobile height override resizes the knob at or below 767px",
  );
  log("3b. unlabeled icons are aria-hidden; input borders keep user longhands and state colors; TSX toggles and input states match canvas");
}

// 4. SVG sanitizer defense-in-depth (direct sanitizeSvgElements, parseSafeSvgMarkup, sanitizeTreeStyles, designNodeToHTML)
{
  const parsed = parseSafeSvgMarkup(
    `<svg viewBox="0 0 100 100"><path d="M0 0; javascript:alert(1)" fill="url(http://127.0.0.1/x)" /><rect x="10" y="10" width="20" height="20" fill="#4B57DB" /><path d="M0 0 L10 10" stroke="expression(alert(1))" /></svg>`,
  );
  assert.equal(parsed.elements.length, 2, "path with invalid d+url() dropped; rect and safe path survive");
  assert.equal(parsed.elements[0]!.tag, "rect");
  assert.equal(parsed.elements[1]!.attrs.stroke, undefined, "expression() stroke stripped");

  const directBad = sanitizeSvgElements([
    { tag: "script" as never, attrs: { src: "https://evil.test/x.js" } },
    { tag: "circle", attrs: { cx: 12, cy: 12, r: 8, fill: "url(#grad)", onload: "alert(1)" } },
  ]);
  assert.equal(directBad.length, 1);
  assert.equal(directBad[0]!.attrs.fill, undefined, "url() fill rejected");
  assert.equal(directBad[0]!.attrs.onload, undefined, "onload rejected");

  // Unvalidated hostile tree passed directly to sanitizeTreeStyles & designNodeToHTML
  const unvalidatedHostile: DesignNode = {
    id: "hostile-root",
    type: "frame",
    name: "Root",
    style: {},
    children: [
      {
        id: "hostile-svg",
        type: "svg",
        name: "Bad",
        style: { width: 40, height: 40 },
        content: {
          svgMarkup: `<svg viewBox="0 0 24 24"><script>window.pwn=1</script><foreignObject><img src="http://127.0.0.1/leak" /></foreignObject></svg>`,
        },
      },
    ],
  };
  const sanitized = sanitizeTreeStyles(unvalidatedHostile);
  assert.equal(sanitized.children![0]!.content?.svgMarkup, undefined);
  assert.deepEqual(sanitized.children![0]!.content?.svgElements, []);
  const directHtml = designNodeToHTML(unvalidatedHostile, { outputMode: "fragment" });
  assert.ok(!/<script|foreignObject|127\.0\.0\.1|pwn/i.test(directHtml), "designNodeToHTML sanitizes SVG even without prior validation");

  log("4. SVG defense-in-depth sanitizer blocks script, foreignObject, use, image, url(), expression(), and event handlers");
}

// 5. Verify integration: emptyBodyReason + mobile touchCheck on input
{
  const screenWithPrimitives: DesignNode = {
    id: "app-root",
    type: "frame",
    name: "Screen",
    style: { width: 375 },
    children: [
      { id: "hdr", type: "frame", name: "Header", style: {}, children: [{ id: "h-t", type: "text", name: "Title", style: {}, content: { text: "Home" } }] },
      {
        id: "body",
        type: "frame",
        name: "Body",
        style: {},
        children: [
          { id: "b-in", type: "input", name: "Search", style: { height: 28 }, content: { inputType: "search", placeholder: "Find" } },
          { id: "b-ic", type: "icon", name: "Icon", style: { width: 20, height: 20 }, content: { iconName: "sparkles" } },
          { id: "b-svg", type: "svg", name: "Chart", style: { width: 120, height: 40 }, content: { svgViewBox: "0 0 120 40", svgElements: [{ tag: "line", attrs: { x1: 0, y1: 20, x2: 120, y2: 10, stroke: "#000" } }] } },
        ],
      },
    ],
  };
  assert.equal(emptyBodyReason(screenWithPrimitives, "screen", "mobile"), null, "icon + input + svg satisfy screen body content");

  const touchIssues = touchCheck.run({
    tree: screenWithPrimitives,
    breakpoint: "mobile",
    render: {
      screenshot: "",
      width: 375,
      height: 812,
      fonts: { loaded: [], missing: [] },
      nodes: {
        "b-in": { box: { x: 16, y: 80, width: 343, height: 28 }, overflowX: false, overflowY: false, scrollWidth: 343, clientWidth: 343, scrollHeight: 28, clientHeight: 28 },
      },
    } as never,
  });
  assert.equal(touchIssues.length, 1, "mobile touchCheck flags undersized input");
  assert.equal(touchIssues[0]!.nodeId, "b-in");
  log("5. verify checks: emptyBodyReason counts IR v7 primitives and touchCheck enforces 44px on mobile inputs");
}

console.log("[proof:ir-v7-primitives] ok");
