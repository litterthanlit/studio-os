/**
 * Proof gate — Track B: Native Motion & Transitions on DesignNode.
 *
 * Covers:
 *  1. sanitizeMotionValue & sanitizeTransitionValue clamping, defaults, and strict rejection of
 *     invalid presets & CSS injection strings (url(...), expression(...), ;, <script>)
 *  2. motionToCss, transitionToCss, and collectTreeMotionCss (deterministic @keyframes, spring
 *     cubic-bezier easing, :hover rules, mobile motion rules, and prefers-reduced-motion)
 *  3. validateAndNormalizeDesignTree + sanitizeTreeStyles preserving valid motion/transition
 *     and stripping invalid ones (desktop + mobile overrides) + deep-copy cloning
 *  4. applyCanvasAgentOperations patch_node setting motion/transition (desktop & mobile) and
 *     clearing via null / unsetStyleKeys
 *  5. designNodeToHTML & designNodeToTSX: zero diff / no extra <style> when tree has no motion;
 *     emits @keyframes, animation, transition, :hover rules, and prefers-reduced-motion when
 *     motion is present (plus strict tsc --noEmit check on exported TSX)
 *  6. buildAgentDesignBrief schemaGuide documents style.motion and style.transition
 *
 * Run: npm run proof:native-motion
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { resolveEffectiveStyle } from "../lib/canvas/breakpoint-override";
import { applyNodeStylePatch } from "../lib/canvas/canvas-reducer";
import {
  MOTION_EASINGS,
  MOTION_PRESETS,
  TRANSITION_PROPERTIES,
  collectTreeMotionCss,
  isLoopMotionPreset,
  motionEasingToCss,
  motionToCss,
  sanitizeMotionValue,
  sanitizeTransitionValue,
  transitionToCss,
  treeHasMotion,
} from "../lib/canvas/design-motion";
import {
  ALLOWED_STYLE_FIELDS,
  cloneDesignNodeWithIdMap,
  findDesignNodeById,
  type DesignNode,
} from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import {
  sanitizeTreeStyles,
  sanitizeUserStyle,
  validateAndNormalizeDesignTree,
} from "../lib/canvas/design-tree-validator";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function testSanitizationAndInjectionRejection() {
  // Constants & metadata sanity
  assert.equal(MOTION_PRESETS.length, 10, "expected 10 curated motion presets");
  assert.equal(MOTION_EASINGS.length, 6, "expected 6 motion easings");
  assert.equal(TRANSITION_PROPERTIES.length, 5, "expected 5 transition properties");
  assert.equal(isLoopMotionPreset("float"), true);
  assert.equal(isLoopMotionPreset("pulse"), true);
  assert.equal(isLoopMotionPreset("spin"), true);
  assert.equal(isLoopMotionPreset("fadeUp"), false);
  assert.equal(ALLOWED_STYLE_FIELDS.has("motion"), true);
  assert.equal(ALLOWED_STYLE_FIELDS.has("transition"), true);

  // Motion clamping & valid fields
  const clampedLow = sanitizeMotionValue({
    preset: "fadeUp",
    trigger: "mount",
    durationMs: 5,
    delayMs: -250,
    easing: "spring",
    distancePx: -12,
    iterations: 0,
  });
  assert.deepEqual(clampedLow, {
    preset: "fadeUp",
    trigger: "mount",
    durationMs: 50,
    delayMs: 0,
    easing: "spring",
    distancePx: 0,
    iterations: 1,
  });

  const clampedHigh = sanitizeMotionValue({
    preset: "float",
    trigger: "loop",
    durationMs: 999999,
    delayMs: 50000,
    easing: "ease-in-out",
    distancePx: 999,
    iterations: 450,
  });
  assert.deepEqual(clampedHigh, {
    preset: "float",
    trigger: "loop",
    durationMs: 10000,
    delayMs: 10000,
    easing: "ease-in-out",
    distancePx: 240,
    iterations: 100,
  });

  const infiniteIter = sanitizeMotionValue({
    preset: "spin",
    iterations: "infinite",
  });
  assert.deepEqual(infiniteIter, { preset: "spin", iterations: "infinite" });

  // Strict rejection of invalid presets & CSS injection strings
  const hostilePresets = [
    "fadeIn; background: url(javascript:alert(1))",
    "url(https://evil.example/x.css)",
    "expression(alert(1))",
    "fadeUp } </style><script>alert(1)</script>",
    "bounce-unknown",
    "",
    123,
    null,
  ];
  for (const preset of hostilePresets) {
    assert.equal(
      sanitizeMotionValue({ preset }),
      undefined,
      `hostile preset ${JSON.stringify(preset)} must be rejected`,
    );
  }
  assert.equal(sanitizeMotionValue(null), undefined);
  assert.equal(sanitizeMotionValue("fadeIn"), undefined);
  assert.equal(sanitizeMotionValue(["fadeIn"]), undefined);

  // Hostile optional fields on an otherwise valid preset are dropped cleanly
  const strippedMotion = sanitizeMotionValue({
    preset: "fadeIn",
    trigger: "mount; </style><script>alert(1)</script>",
    easing: "cubic-bezier(0,0,1,1); url(javascript:alert(1))",
    durationMs: Number.NaN,
    delayMs: Number.POSITIVE_INFINITY,
    distancePx: "24px; expression(1)",
    iterations: "infinite; alert(1)",
  });
  assert.deepEqual(strippedMotion, { preset: "fadeIn" });

  // Transition clamping & valid fields
  const clampedTransitionLow = sanitizeTransitionValue({
    property: "transform",
    durationMs: -100,
    easing: "spring",
    hoverScale: 0.1,
    hoverTranslateY: -200,
    hoverOpacity: -0.5,
  });
  assert.deepEqual(clampedTransitionLow, {
    property: "transform",
    durationMs: 0,
    easing: "spring",
    hoverScale: 0.5,
    hoverTranslateY: -48,
    hoverOpacity: 0,
  });

  const clampedTransitionHigh = sanitizeTransitionValue({
    property: "all",
    durationMs: 90000,
    easing: "ease-out",
    hoverScale: 3.5,
    hoverTranslateY: 200,
    hoverOpacity: 5,
  });
  assert.deepEqual(clampedTransitionHigh, {
    property: "all",
    durationMs: 5000,
    easing: "ease-out",
    hoverScale: 1.5,
    hoverTranslateY: 48,
    hoverOpacity: 1,
  });

  // Empty / invalid transition objects are dropped
  assert.equal(sanitizeTransitionValue({}), undefined);
  assert.equal(sanitizeTransitionValue(null), undefined);
  assert.equal(sanitizeTransitionValue("all 200ms"), undefined);
  assert.equal(
    sanitizeTransitionValue({
      property: "all; background: url(https://evil.example/x)",
      easing: "expression(alert(1))",
      durationMs: "200ms; </style><script>alert(1)</script>",
      hoverScale: "1.1; alert(1)",
    }),
    undefined,
  );
}

function testCssGenerationAndCollection() {
  // Spring easing resolves to cubic-bezier(0.22, 1, 0.36, 1)
  assert.equal(motionEasingToCss("spring"), "cubic-bezier(0.22, 1, 0.36, 1)");
  assert.equal(motionEasingToCss(undefined), "ease-out");

  // Deterministic motionToCss
  const m1 = motionToCss(
    { preset: "fadeUp", durationMs: 480, delayMs: 80, easing: "spring", distancePx: 20 },
    "scope:hero",
  );
  const m2 = motionToCss(
    { preset: "fadeUp", durationMs: 480, delayMs: 80, easing: "spring", distancePx: 20 },
    "scope:hero",
  );
  assert.deepEqual(m1, m2, "motionToCss must be deterministic");
  assert.match(m1.keyframeName, /^sos-m-fadeup-[a-z0-9]+$/);
  assert.ok(m1.keyframesCss.includes(`@keyframes ${m1.keyframeName}`));
  assert.ok(m1.keyframesCss.includes("translate: 0px 20px"));
  assert.ok(m1.animationCss.includes("480ms"));
  assert.ok(m1.animationCss.includes("cubic-bezier(0.22, 1, 0.36, 1)"));
  assert.ok(m1.animationCss.includes("80ms"));
  assert.equal(m1.trigger, "mount");

  // Loop preset defaults to loop trigger & infinite iterations
  const loopM = motionToCss({ preset: "float" }, "scope:badge");
  assert.equal(loopM.trigger, "loop");
  assert.ok(loopM.animationCss.includes("infinite"));
  for (const trigger of ["mount", "hover"] as const) {
    assert.match(motionToCss({ preset: "float", trigger }, "scope:badge").animationCss, / 1 backwards$/);
  }

  // transitionToCss
  const t = transitionToCss({
    property: "colors",
    durationMs: 240,
    easing: "spring",
    hoverScale: 1.04,
    hoverTranslateY: -4,
    hoverOpacity: 0.92,
  });
  assert.ok(t.transitionCss.includes("background-color 240ms cubic-bezier(0.22, 1, 0.36, 1)"));
  assert.ok(t.transitionCss.includes("border-color 240ms"));
  assert.ok(t.transitionCss.includes("color 240ms"));
  assert.deepEqual(t.hoverDecls, [
    "translate: 0 -4px",
    "scale: 1.04",
    "opacity: 0.92",
  ]);

  // collectTreeMotionCss across desktop, hover-triggered motion, hover transition, and mobile overrides
  const tree: DesignNode = {
    id: "root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", gap: 24 },
    children: [
      {
        id: "hero-title",
        type: "text",
        name: "Title",
        content: { text: "Motion Native" },
        style: {
          fontSize: 48,
          motion: { preset: "fadeUp", durationMs: 500, easing: "spring", distancePx: 24 },
        },
        responsiveOverrides: {
          mobile: {
            motion: { preset: "fadeIn", durationMs: 320 },
          },
        },
      },
      {
        id: "cta-btn",
        type: "button",
        name: "CTA",
        content: { label: "Get Started" },
        style: {
          background: "#4B57DB",
          foreground: "#FFFFFF",
          motion: { preset: "pulse", trigger: "hover", durationMs: 600 },
          transition: {
            property: "all",
            durationMs: 180,
            easing: "spring",
            hoverScale: 1.03,
            hoverTranslateY: -2,
            hoverOpacity: 0.95,
          },
        },
      },
      {
        id: "static-copy",
        type: "text",
        name: "Copy",
        content: { text: "No motion on this node" },
        style: { fontSize: 16 },
      },
    ],
  };

  assert.equal(treeHasMotion(tree), true);
  const collected = collectTreeMotionCss(tree);
  assert.ok(collected.css.includes("@keyframes sos-m-fadeup-"));
  assert.ok(collected.css.includes("@keyframes sos-m-fadein-"));
  assert.ok(collected.css.includes("@keyframes sos-m-pulse-"));
  assert.match(collected.css, /\[data-motion-id="hero-title"\] \{ [^}]*animation:/);
  assert.ok(collected.css.includes('[data-motion-id="cta-btn"]:hover {'));
  assert.ok(collected.css.includes("translate: 0 -2px; scale: 1.03"));
  assert.ok(collected.css.includes("opacity: 0.95"));
  assert.ok(collected.css.includes("@media (max-width: 767px)"));
  assert.ok(collected.css.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(collected.css.includes("animation: none !important;"));
  assert.ok(collected.css.includes("transition: none !important;"));
  assert.ok(!collected.css.includes("static-copy"));
  assert.match(collected.css, /\[data-motion-id="cta-btn"\] \{ [^}]*transition:/);
  assert.doesNotMatch(collected.css, /\[data-motion-id="cta-btn"\] \{ [^}]*animation:/);

  const responsive: DesignNode = {
    id: "responsive",
    type: "button",
    name: "Responsive",
    style: {
      opacity: 0.8,
      blur: 4,
      transform: { rotate: 25 },
      motion: { preset: "blurIn", trigger: "hover" },
      transition: { hoverTranslateY: -6, hoverScale: 1.2, hoverOpacity: 0.4 },
    },
    responsiveOverrides: {
      mobile: {
        opacity: 0.6,
        blur: 8,
        motion: { preset: "float", trigger: "mount" },
        transition: { hoverOpacity: 0.3 },
      },
    },
  };
  const exported = collectTreeMotionCss(responsive).css;
  assert.match(exported, /filter: var\(--sos-motion-base-blur, blur\(0px\)\) blur\(10px\)/);
  assert.match(exported, /--sos-motion-base-opacity: 0\.8;[^}]*--sos-motion-base-blur: blur\(4px\)/);
  const responsiveExport = exported.slice(exported.indexOf("@media (max-width"));
  assert.match(responsiveExport, /--sos-motion-base-opacity: 0\.6; --sos-motion-base-blur: blur\(8px\)/);
  assert.match(responsiveExport, /:hover \{ animation: sos-m-float-[^;]*; translate: none; scale: none; opacity: 0\.3;/);

  const liveMobile = collectTreeMotionCss(responsive, { breakpoint: "mobile" }).css;
  assert.ok(liveMobile.includes("sos-m-float"));
  assert.ok(!liveMobile.includes("sos-m-blurin"));
  assert.ok(!liveMobile.includes("max-width"));

  const cleared = {
    ...responsive,
    responsiveOverrides: { mobile: { motion: null, transition: null } },
  };
  const mobileClearCss = collectTreeMotionCss(cleared).css.split("@media (max-width: 767px)")[1];
  assert.match(mobileClearCss, /transition: none/);
  assert.match(mobileClearCss, /:hover \{ animation: none; translate: none; scale: none; opacity: var\(--sos-motion-base-opacity, 1\)/);
  assert.equal(collectTreeMotionCss(cleared, { breakpoint: "mobile" }).css, "");

  const desktop = collectTreeMotionCss(tree, { breakpoint: "desktop" });
  const replayed = collectTreeMotionCss(tree, {
    breakpoint: "desktop",
    replayKeyForNode: (id) => id === "hero-title" ? "1" : "",
  });
  const heroAnimation = /\[data-motion-id="hero-title"\] \{ [^}]*animation: (sos-m-[\w-]+)/;
  const ctaAnimation = /\[data-motion-id="cta-btn"\]:hover \{ [^}]*animation: (sos-m-[\w-]+)/;
  assert.notEqual(replayed.css.match(heroAnimation)?.[1], desktop.css.match(heroAnimation)?.[1]);
  assert.equal(replayed.css.match(ctaAnimation)?.[1], desktop.css.match(ctaAnimation)?.[1]);
}

function testValidatorAndClonePreservation() {
  const rawTree = {
    id: "page-root",
    type: "frame",
    name: "Landing",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      background: "#FAFAF8",
    },
    children: [
      {
        id: "hero-sec",
        type: "frame",
        name: "Hero",
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 16,
          motion: {
            preset: "fadeUp",
            durationMs: 450,
            easing: "spring",
            distancePx: 300, // should clamp to 240
          },
          transition: {
            property: "transform",
            durationMs: 200,
            hoverTranslateY: -6,
            hoverScale: 2.5, // should clamp to 1.5
          },
        },
        responsiveOverrides: {
          mobile: {
            motion: { preset: "fadeIn", durationMs: 300 },
            transition: { property: "opacity", hoverOpacity: 0.85 },
          },
        },
        children: [
          {
            id: "bad-motion-node",
            type: "text",
            name: "Hostile",
            content: { text: "Safe text" },
            style: {
              fontSize: 20,
              motion: { preset: "url(javascript:alert(1));" },
              transition: { property: "expression(alert(1))" },
            },
            responsiveOverrides: {
              mobile: {
                motion: { preset: "</style><script>alert(1)</script>" },
                transition: {},
              },
            },
          },
        ],
      },
    ],
  };

  const validated = validateAndNormalizeDesignTree(rawTree);
  assert.equal(validated.ok, true, "valid tree with motion should pass validation");
  if (!validated.ok) return;

  const sanitized = sanitizeTreeStyles(validated.tree);
  const hero = findDesignNodeById(sanitized, "hero-sec");
  assert.ok(hero);
  assert.deepEqual(hero.style.motion, {
    preset: "fadeUp",
    durationMs: 450,
    easing: "spring",
    distancePx: 240,
  });
  assert.deepEqual(hero.style.transition, {
    property: "transform",
    durationMs: 200,
    hoverTranslateY: -6,
    hoverScale: 1.5,
  });
  assert.deepEqual(hero.responsiveOverrides?.mobile?.motion, {
    preset: "fadeIn",
    durationMs: 300,
  });
  assert.deepEqual(hero.responsiveOverrides?.mobile?.transition, {
    property: "opacity",
    hoverOpacity: 0.85,
  });

  const badNode = findDesignNodeById(sanitized, "bad-motion-node");
  assert.ok(badNode);
  assert.equal(badNode.style.motion, undefined, "invalid motion must be stripped");
  assert.equal(badNode.style.transition, undefined, "invalid transition must be stripped");
  assert.equal(badNode.responsiveOverrides?.mobile?.motion, undefined, "invalid mobile motion must be stripped");
  assert.equal(badNode.responsiveOverrides?.mobile?.transition, undefined, "empty mobile transition must be stripped");

  // Direct sanitizeUserStyle check
  const cleanedUser = sanitizeUserStyle({
    motion: { preset: "scaleIn", durationMs: 20 } as unknown as DesignNode["style"]["motion"],
    transition: { property: "bad" } as unknown as DesignNode["style"]["transition"],
  });
  assert.deepEqual(cleanedUser.motion, { preset: "scaleIn", durationMs: 50 });
  assert.equal(cleanedUser.transition, undefined);

  // cloneDesignNodeWithIdMap deep-copies motion & transition on base + responsiveOverrides
  const { tree: cloned, idMap } = cloneDesignNodeWithIdMap(sanitized, (id) => `clone-${id}`);
  const clonedHeroId = idMap["hero-sec"];
  assert.ok(clonedHeroId);
  const clonedHero = findDesignNodeById(cloned, clonedHeroId);
  assert.ok(clonedHero);
  assert.deepEqual(clonedHero.style.motion, hero.style.motion);
  assert.notEqual(clonedHero.style.motion, hero.style.motion, "cloned motion must be a distinct object");
  assert.deepEqual(clonedHero.style.transition, hero.style.transition);
  assert.notEqual(clonedHero.style.transition, hero.style.transition, "cloned transition must be a distinct object");
  assert.notEqual(
    clonedHero.responsiveOverrides?.mobile?.motion,
    hero.responsiveOverrides?.mobile?.motion,
    "cloned mobile motion must be a distinct object",
  );

  const cleared = applyNodeStylePatch(hero, { motion: undefined, transition: undefined }, "mobile");
  const roundTrip = validateAndNormalizeDesignTree({
    ...sanitized,
    children: [JSON.parse(JSON.stringify(cleared))],
  });
  assert.ok(roundTrip.ok);
  const clearedHero = findDesignNodeById(sanitizeTreeStyles(roundTrip.tree), hero.id);
  assert.ok(clearedHero);
  assert.deepEqual(clearedHero.responsiveOverrides?.mobile, { motion: null, transition: null });
  assert.equal(resolveEffectiveStyle(clearedHero, "mobile").motion, null);
  assert.equal(resolveEffectiveStyle(clearedHero, "mobile").transition, null);
  assert.deepEqual(clearedHero.style.motion, hero.style.motion);
  assert.deepEqual(clearedHero.style.transition, hero.style.transition);
}

function testAgentPatchNodeOperations() {
  const initialTree: DesignNode = {
    id: "agent-root",
    type: "frame",
    name: "Landing",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      {
        id: "agent-hero",
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", gap: 16 },
        children: [
          {
            id: "agent-cta",
            type: "button",
            name: "CTA",
            content: { label: "Start" },
            style: { background: "#4B57DB", foreground: "#FFFFFF" },
          },
        ],
      },
    ],
  };

  // 1. Add artboard
  const added = applyCanvasAgentOperations(null, [
    {
      type: "add_artboard",
      name: "Desktop",
      breakpoint: "desktop",
      tree: initialTree,
    },
  ]);
  assert.equal(added.errors.length, 0, `add_artboard errors: ${added.errors.join(", ")}`);
  const artboard = added.state.items.find((i) => i.kind === "artboard");
  assert.ok(artboard);

  // 2. Patch desktop motion + transition and mobile motion + transition
  const patched = applyCanvasAgentOperations(added.state, [
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "desktop",
      style: {
        motion: { preset: "fadeUp", durationMs: 420, easing: "spring", distancePx: 16 },
        transition: { property: "all", durationMs: 200, hoverScale: 1.05, hoverTranslateY: -3 },
      },
    },
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "mobile",
      style: {
        motion: { preset: "fadeIn", durationMs: 280 },
        transition: { property: "opacity", durationMs: 150, hoverOpacity: 0.85 },
      },
    },
  ]);
  assert.equal(patched.errors.length, 0, `patch_node set errors: ${patched.errors.join(", ")}`);
  const patchedBoard = patched.state.items.find((i) => i.id === artboard.id);
  assert.ok(patchedBoard);
  const patchedTree = getNodeTree(patchedBoard);
  assert.ok(patchedTree);
  const ctaAfterSet = findDesignNodeById(patchedTree, "agent-cta");
  assert.ok(ctaAfterSet);
  assert.deepEqual(ctaAfterSet.style.motion, {
    preset: "fadeUp",
    durationMs: 420,
    easing: "spring",
    distancePx: 16,
  });
  assert.deepEqual(ctaAfterSet.style.transition, {
    property: "all",
    durationMs: 200,
    hoverScale: 1.05,
    hoverTranslateY: -3,
  });
  assert.deepEqual(ctaAfterSet.responsiveOverrides?.mobile?.motion, {
    preset: "fadeIn",
    durationMs: 280,
  });
  assert.deepEqual(ctaAfterSet.responsiveOverrides?.mobile?.transition, {
    property: "opacity",
    durationMs: 150,
    hoverOpacity: 0.85,
  });

  // A mobile clear suppresses desktop values while unsetStyleKeys restores inheritance.
  const mobileCleared = applyCanvasAgentOperations(patched.state, [
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "mobile",
      style: { motion: null, transition: null },
    },
  ]);
  assert.deepEqual(mobileCleared.errors, []);
  const mobileClearedBoard = mobileCleared.state.items.find((i) => i.id === artboard.id);
  assert.ok(mobileClearedBoard);
  const mobileClearedTree = getNodeTree(mobileClearedBoard);
  assert.ok(mobileClearedTree);
  const ctaAfterMobileClear = findDesignNodeById(mobileClearedTree, "agent-cta");
  assert.ok(ctaAfterMobileClear);
  assert.deepEqual(ctaAfterMobileClear.responsiveOverrides?.mobile, { motion: null, transition: null });
  assert.deepEqual(ctaAfterMobileClear.style, ctaAfterSet.style);

  const mobileReset = applyCanvasAgentOperations(mobileCleared.state, [
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "mobile",
      unsetStyleKeys: ["motion", "transition"],
    },
  ]);
  assert.deepEqual(mobileReset.errors, []);
  const mobileResetBoard = mobileReset.state.items.find((i) => i.id === artboard.id);
  assert.ok(mobileResetBoard);
  const mobileResetTree = getNodeTree(mobileResetBoard);
  assert.ok(mobileResetTree);
  const ctaAfterMobileReset = findDesignNodeById(mobileResetTree, "agent-cta");
  assert.ok(ctaAfterMobileReset);
  assert.equal(ctaAfterMobileReset.responsiveOverrides?.mobile, undefined);
  assert.deepEqual(resolveEffectiveStyle(ctaAfterMobileReset, "mobile"), ctaAfterSet.style);

  // Clearing a mobile-only value drops the override rather than storing a sentinel.
  const cleared = applyCanvasAgentOperations(patched.state, [
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "desktop",
      style: { motion: null },
      unsetStyleKeys: ["transition"],
    },
    {
      type: "patch_node",
      itemId: artboard.id,
      nodeId: "agent-cta",
      breakpoint: "mobile",
      style: { motion: null },
      unsetStyleKeys: ["transition"],
    },
  ]);
  assert.equal(cleared.errors.length, 0, `patch_node clear errors: ${cleared.errors.join(", ")}`);
  const clearedBoard = cleared.state.items.find((i) => i.id === artboard.id);
  assert.ok(clearedBoard);
  const clearedTree = getNodeTree(clearedBoard);
  assert.ok(clearedTree);
  const ctaAfterClear = findDesignNodeById(clearedTree, "agent-cta");
  assert.ok(ctaAfterClear);
  assert.equal(ctaAfterClear.style.motion, undefined, "desktop motion cleared via null");
  assert.equal(ctaAfterClear.style.transition, undefined, "desktop transition cleared via unsetStyleKeys");
  assert.equal(ctaAfterClear.responsiveOverrides?.mobile?.motion, undefined, "mobile motion cleared via null");
  assert.equal(ctaAfterClear.responsiveOverrides?.mobile?.transition, undefined, "mobile transition cleared via unsetStyleKeys");
}

function compileTsxStrict(tsx: string) {
  const dir = mkdtempSync(join(tmpdir(), "studio-motion-tsx-proof-"));
  try {
    writeFileSync(
      join(dir, "MotionExport.tsx"),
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
          include: ["MotionExport.tsx"],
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

function testHtmlAndTsxExports() {
  // A. Static tree WITHOUT motion: zero <style>, zero motion classes/attrs
  const staticTree: DesignNode = {
    id: "static-root",
    type: "frame",
    name: "Static",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 16,
      width: 1200,
      background: "#FAFAF8",
    },
    children: [
      {
        id: "static-heading",
        type: "text",
        name: "Heading",
        content: { text: "Plain Static Page" },
        style: { fontSize: 32, fontWeight: 600, foreground: "#1A1A1A" },
      },
    ],
  };

  assert.equal(treeHasMotion(staticTree), false);
  const staticHtml = designNodeToHTML(staticTree, { outputMode: "fragment" });
  assert.equal(staticHtml.includes("<style>"), false, "static HTML must not emit <style>");
  assert.equal(staticHtml.includes("data-motion-id"), false, "static HTML must not emit data-motion-id");
  assert.equal(staticHtml.includes("@keyframes"), false);
  assert.equal(staticHtml.includes("prefers-reduced-motion"), false);

  const staticTsx = designNodeToTSX(staticTree, { componentName: "StaticPage" });
  assert.equal(staticTsx.includes("<style>"), false, "static TSX must not emit <style>");
  assert.equal(staticTsx.includes("sos-motion"), false, "static TSX must not emit sos-motion");
  assert.equal(staticTsx.includes("sos-node-"), false, "static TSX must not emit sos-node-");
  assert.equal(staticTsx.includes("<>"), false, "static TSX must not wrap in fragment");

  // B. Tree WITH motion + transition + responsive overrides (both layout & mobile motion)
  const motionTree: DesignNode = {
    id: "motion-root",
    type: "frame",
    name: "MotionPage",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 24,
      width: 1200,
      background: "#FAFAF8",
      padding: { top: 48, right: 48, bottom: 48, left: 48 },
    },
    responsiveOverrides: {
      mobile: {
        width: 375,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
      },
    },
    children: [
      {
        id: "hero-heading",
        type: "text",
        name: "Heading",
        content: { text: "Native Motion" },
        style: {
          fontSize: 48,
          fontWeight: 600,
          foreground: "#1A1A1A",
          motion: { preset: "fadeUp", durationMs: 520, delayMs: 60, easing: "spring", distancePx: 20 },
        },
        responsiveOverrides: {
          mobile: {
            fontSize: 32,
            motion: { preset: "fadeIn", durationMs: 300 },
          },
        },
      },
      {
        id: "hero-cta",
        type: "button",
        name: "CTA",
        content: { label: "Explore" },
        style: {
          background: "#4B57DB",
          foreground: "#FFFFFF",
          borderRadius: 4,
          padding: { top: 12, right: 20, bottom: 12, left: 20 },
          transition: {
            property: "all",
            durationMs: 200,
            easing: "spring",
            hoverScale: 1.04,
            hoverTranslateY: -3,
            hoverOpacity: 0.94,
          },
        },
      },
      {
        id: "unchanged-note",
        type: "text",
        name: "Footnote",
        content: { text: "No motion here" },
        style: { fontSize: 13, foreground: "#6B6B6B" },
      },
    ],
  };

  assert.equal(treeHasMotion(motionTree), true);

  // HTML fragment export
  const motionHtml = designNodeToHTML(motionTree, { outputMode: "fragment" });
  assert.equal(motionHtml.match(/<style>/g)?.length ?? 0, 1, "HTML emits a single combined <style> block");
  assert.ok(motionHtml.includes("@keyframes sos-m-fadeup-"), "HTML emits fadeUp @keyframes");
  assert.ok(motionHtml.includes("@keyframes sos-m-fadein-"), "HTML emits mobile fadeIn @keyframes");
  assert.ok(motionHtml.includes("animation: sos-m-fadeup-"), "HTML emits animation rule");
  assert.ok(motionHtml.includes("cubic-bezier(0.22, 1, 0.36, 1)"), "HTML emits spring easing");
  assert.ok(motionHtml.includes("transition: all 200ms cubic-bezier(0.22, 1, 0.36, 1)"), "HTML emits transition rule");
  assert.ok(/\[data-motion-id="[a-z0-9]+-hero-cta"\]:hover/.test(motionHtml), "HTML emits :hover rule");
  assert.ok(motionHtml.includes("translate: 0 -3px; scale: 1.04"), "HTML emits hover transform");
  assert.ok(motionHtml.includes("opacity: 0.94"), "HTML emits hover opacity");
  assert.ok(motionHtml.includes("@media (prefers-reduced-motion: reduce)"), "HTML emits prefers-reduced-motion");
  assert.ok(/data-motion-id="[a-z0-9]+-hero-heading"/.test(motionHtml), "HTML tags motion node with data-motion-id");
  assert.ok(/data-motion-id="[a-z0-9]+-hero-cta"/.test(motionHtml), "HTML tags transition node with data-motion-id");
  assert.equal(/data-motion-id="[^"]*-motion-root"/.test(motionHtml), false, "non-motion root must not get data-motion-id");
  assert.equal(/data-motion-id="[^"]*-unchanged-note"/.test(motionHtml), false, "non-motion child must not get data-motion-id");
  // Determinism
  assert.equal(designNodeToHTML(motionTree, { outputMode: "fragment" }), motionHtml, "HTML motion export is deterministic");

  // HTML document export
  const motionDoc = designNodeToHTML(motionTree, { outputMode: "document" });
  assert.ok(motionDoc.includes("<!DOCTYPE html>"));
  assert.ok(motionDoc.includes("@keyframes sos-m-fadeup-"));
  assert.ok(motionDoc.includes("@media (prefers-reduced-motion: reduce)"));

  // TSX export
  const motionTsx = designNodeToTSX(motionTree, { componentName: "MotionLanding" });
  assert.ok(motionTsx.includes("export function MotionLanding()"));
  assert.ok(motionTsx.includes("<style>{`"), "TSX emits compact <style>{`...`}</style> block");
  assert.ok(motionTsx.includes("@keyframes sos-m-fadeup-"), "TSX emits fadeUp @keyframes");
  assert.ok(motionTsx.includes("animation: sos-m-fadeup-"), "TSX emits animation rule");
  assert.ok(motionTsx.includes("transition: all 200ms cubic-bezier(0.22, 1, 0.36, 1)"), "TSX emits transition rule");
  assert.ok(/\.sos-node-[a-z0-9]+-hero-cta:hover/.test(motionTsx), "TSX emits scoped :hover rule");
  assert.ok(motionTsx.includes("translate: 0 -3px; scale: 1.04"), "TSX emits hover lift & scale");
  assert.ok(motionTsx.includes("@media (prefers-reduced-motion: reduce)"), "TSX emits prefers-reduced-motion");
  assert.ok(/sos-motion sos-node-[a-z0-9]+-hero-heading/.test(motionTsx), "TSX attaches scoped classes to motion node");
  assert.ok(/sos-motion sos-node-[a-z0-9]+-hero-cta transition-all/.test(motionTsx), "TSX attaches scoped + Tailwind transition class");
  assert.equal(/sos-node-[a-z0-9]+-unchanged-note/.test(motionTsx), false, "non-motion child must not get sos-node class");
  assert.equal(/sos-node-[a-z0-9]+-motion-root/.test(motionTsx), false, "non-motion root must not get sos-node class");
  assert.equal(designNodeToTSX(motionTree, { componentName: "MotionLanding" }), motionTsx, "TSX motion export is deterministic");

  const otherMotion = structuredClone(motionTree);
  otherMotion.children![0].style.motion!.durationMs = 900;
  const secondHtml = designNodeToHTML(otherMotion);
  const secondTsx = designNodeToTSX(otherMotion, { componentName: "MotionLanding" });
  assert.notEqual(
    secondHtml.match(/data-motion-id="([a-z0-9]+)-hero-heading"/)?.[1],
    motionHtml.match(/data-motion-id="([a-z0-9]+)-hero-heading"/)?.[1],
    "independent HTML exports with the same node IDs need distinct motion selectors",
  );
  assert.notEqual(
    secondTsx.match(/sos-node-([a-z0-9]+)-hero-heading/)?.[1],
    motionTsx.match(/sos-node-([a-z0-9]+)-hero-heading/)?.[1],
    "independent TSX exports with the same node IDs and component name need distinct motion selectors",
  );

  const disabledToggle: DesignNode = {
    id: "disabled-toggle",
    type: "input",
    name: "Disabled toggle",
    content: { inputType: "toggle", inputState: "disabled" },
    style: { opacity: 0.8, motion: { preset: "fadeIn" }, transition: { hoverOpacity: 0.4 } },
  };
  const toggleHtml = designNodeToHTML(disabledToggle);
  assert.match(toggleHtml, /--sos-motion-base-opacity: 0\.5;/);
  assert.doesNotMatch(toggleHtml.split("</style>")[1], /opacity:/);
  const toggleTsx = designNodeToTSX(disabledToggle);
  assert.match(toggleTsx, /--sos-motion-base-opacity: 0\.5;/);
  assert.doesNotMatch(toggleTsx.split("</style>")[1], /\bopacity-(?:50|80)\b/);

  // TSX with motion compiles cleanly under strict TypeScript
  compileTsxStrict(motionTsx);

  // C. Hostile node ID in motion tree cannot break HTML <style> or TSX template literal
  const hostileIdTree: DesignNode = {
    id: 'bad"}</style><script>alert(1)</script>`${x}',
    type: "button",
    name: "HostileBtn",
    content: { label: "Safe" },
    style: {
      motion: { preset: "fadeIn", durationMs: 300 },
    },
  };
  const hostileHtml = designNodeToHTML(hostileIdTree, { outputMode: "fragment" });
  assert.equal(hostileHtml.match(/<\/style>/g)?.length ?? 0, 1, "hostile id cannot close <style>");
  assert.equal(hostileHtml.includes("<script>"), false, "hostile id cannot inject <script>");
  const hostileTsx = designNodeToTSX(hostileIdTree, { componentName: "HostileSafe" });
  compileTsxStrict(hostileTsx);
}

function testAgentDesignBriefDocs() {
  const brief = buildAgentDesignBrief({
    designTokens: defaultDesignTokens(),
  });
  const visualsDoc = brief.schemaGuide.effectsAndVisuals.join("\n");
  assert.ok(visualsDoc.includes("style.motion"), "schemaGuide.effectsAndVisuals must document style.motion");
  assert.ok(visualsDoc.includes("style.transition"), "schemaGuide.effectsAndVisuals must document style.transition");
  assert.ok(visualsDoc.includes("fadeUp"), "schemaGuide should list motion presets");
  assert.ok(visualsDoc.includes("hoverScale"), "schemaGuide should list transition hover properties");
}

function main() {
  console.log("Track B — Native Motion on DesignNode proof\n");

  testSanitizationAndInjectionRejection();
  console.log("✓ 1. sanitizeMotionValue & sanitizeTransitionValue clamping + injection rejection");

  testCssGenerationAndCollection();
  console.log("✓ 2. motionToCss, transitionToCss, collectTreeMotionCss (@keyframes, spring, :hover, reduced-motion)");

  testValidatorAndClonePreservation();
  console.log("✓ 3. validateAndNormalizeDesignTree + sanitizeTreeStyles + cloneDesignNodeWithIdMap");

  testAgentPatchNodeOperations();
  console.log("✓ 4. applyCanvasAgentOperations patch_node set & clear (desktop + mobile)");

  testHtmlAndTsxExports();
  console.log("✓ 5. designNodeToHTML & designNodeToTSX (zero diff without motion, full CSS + strict tsc with motion)");

  testAgentDesignBriefDocs();
  console.log("✓ 6. buildAgentDesignBrief schemaGuide documents style.motion & style.transition");

  console.log("\n[proof:native-motion] ALL CHECKS PASSED.");
}

main();
