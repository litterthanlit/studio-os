// lib/canvas/design-motion.ts
// Pure, isomorphic motion & transition sanitization and CSS generation for DesignNode trees.
// No runtime DOM, React, or Node dependencies.

import type { CSSProperties } from "react";
import type {
  Breakpoint,
  DesignNode,
  DesignNodeStyle,
  MotionEasing,
  MotionPreset,
  MotionTrigger,
  MotionValue,
  TransitionProperty,
  TransitionValue,
} from "./design-node";
import { resolveEffectiveStyle } from "./breakpoint-override";
import { blurEffectsToCss, normalizeLegacyEffects } from "./design-effects";
import { inputShellStyle, inputTypeOf, toggleTrackStyle } from "./node-content-style";

export type MotionPresetMeta = {
  id: MotionPreset;
  label: string;
  category: "entrance" | "loop";
  defaultDurationMs: number;
  defaultDistancePx?: number;
};

export type MotionEasingMeta = {
  id: MotionEasing;
  label: string;
  css: string;
};

export type TransitionPropertyMeta = {
  id: TransitionProperty;
  label: string;
  css: string;
};

export type MotionCssResult = {
  keyframeName: string;
  keyframesCss: string;
  animationCss: string;
  trigger: MotionTrigger;
};

export type TransitionCssResult = {
  transitionCss: string;
  hoverDecls: string[];
};

export type CollectTreeMotionCssOptions = {
  scopePrefix?: string;
  selectorForNode?: (nodeId: string) => string;
  breakpoint?: Breakpoint;
  replayKeyForNode?: (nodeId: string) => string;
};

export type CollectTreeMotionCssResult = {
  css: string;
};

export const MOTION_PRESETS: readonly MotionPresetMeta[] = [
  { id: "fadeIn", label: "Fade in", category: "entrance", defaultDurationMs: 420 },
  { id: "fadeUp", label: "Fade up", category: "entrance", defaultDurationMs: 480, defaultDistancePx: 18 },
  { id: "fadeDown", label: "Fade down", category: "entrance", defaultDurationMs: 480, defaultDistancePx: 18 },
  { id: "slideLeft", label: "Slide left", category: "entrance", defaultDurationMs: 480, defaultDistancePx: 24 },
  { id: "slideRight", label: "Slide right", category: "entrance", defaultDurationMs: 480, defaultDistancePx: 24 },
  { id: "scaleIn", label: "Scale in", category: "entrance", defaultDurationMs: 420 },
  { id: "blurIn", label: "Blur in", category: "entrance", defaultDurationMs: 520 },
  { id: "float", label: "Float", category: "loop", defaultDurationMs: 3200, defaultDistancePx: 8 },
  { id: "pulse", label: "Pulse", category: "loop", defaultDurationMs: 2200 },
  { id: "spin", label: "Spin", category: "loop", defaultDurationMs: 6000 },
] as const;

export const MOTION_EASINGS: readonly MotionEasingMeta[] = [
  { id: "ease-out", label: "Ease out", css: "ease-out" },
  { id: "spring", label: "Spring", css: "cubic-bezier(0.22, 1, 0.36, 1)" },
  { id: "ease-in-out", label: "Ease in-out", css: "ease-in-out" },
  { id: "ease-in", label: "Ease in", css: "ease-in" },
  { id: "ease", label: "Ease", css: "ease" },
  { id: "linear", label: "Linear", css: "linear" },
] as const;

export const TRANSITION_PROPERTIES: readonly TransitionPropertyMeta[] = [
  { id: "all", label: "All", css: "all" },
  { id: "transform", label: "Transform", css: "transform" },
  { id: "opacity", label: "Opacity", css: "opacity" },
  { id: "colors", label: "Colors", css: "background-color, border-color, color" },
  { id: "shadow", label: "Shadow", css: "box-shadow" },
] as const;

const MOTION_PRESET_MAP = new Map<MotionPreset, MotionPresetMeta>(
  MOTION_PRESETS.map((preset) => [preset.id, preset]),
);

const MOTION_EASING_MAP = new Map<MotionEasing, string>(
  MOTION_EASINGS.map((easing) => [easing.id, easing.css]),
);

const TRANSITION_PROPERTY_LIST_MAP: Record<TransitionProperty, readonly string[]> = {
  all: ["all"],
  transform: ["transform", "translate", "rotate", "scale"],
  opacity: ["opacity"],
  colors: ["background-color", "border-color", "color"],
  shadow: ["box-shadow"],
};

const MOTION_TRIGGER_SET = new Set<MotionTrigger>(["mount", "hover", "loop"]);
const TRANSITION_PROPERTY_SET = new Set<TransitionProperty>(
  TRANSITION_PROPERTIES.map((prop) => prop.id),
);

const MOBILE_MEDIA_MAX_WIDTH_PX = 767;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fnv1aBase36(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, "0");
}

export function escapeCssAttributeValue(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/gu, (char) => `\\${char.codePointAt(0)!.toString(16)} `);
}

function sanitizeCssSelector(selector: string): string {
  return selector.replace(/[<{}]|;|\/\*|\*\/|[\r\n]/g, "").trim();
}

export function isLoopMotionPreset(preset: MotionPreset): boolean {
  return MOTION_PRESET_MAP.get(preset)?.category === "loop";
}

export function sanitizeMotionValue(raw: unknown): MotionValue | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.preset !== "string" || !MOTION_PRESET_MAP.has(obj.preset as MotionPreset)) {
    return undefined;
  }

  const out: MotionValue = {
    preset: obj.preset as MotionPreset,
  };

  if (typeof obj.trigger === "string" && MOTION_TRIGGER_SET.has(obj.trigger as MotionTrigger)) {
    out.trigger = obj.trigger as MotionTrigger;
  }

  if (typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)) {
    out.durationMs = Math.round(clamp(obj.durationMs, 50, 10000));
  }

  if (typeof obj.delayMs === "number" && Number.isFinite(obj.delayMs)) {
    out.delayMs = Math.round(clamp(obj.delayMs, 0, 10000));
  }

  if (typeof obj.easing === "string" && MOTION_EASING_MAP.has(obj.easing as MotionEasing)) {
    out.easing = obj.easing as MotionEasing;
  }

  if (typeof obj.distancePx === "number" && Number.isFinite(obj.distancePx)) {
    out.distancePx = Math.round(clamp(obj.distancePx, 0, 240));
  }

  if (obj.iterations === "infinite") {
    out.iterations = "infinite";
  } else if (typeof obj.iterations === "number" && Number.isFinite(obj.iterations)) {
    out.iterations = Math.round(clamp(obj.iterations, 1, 100));
  }

  return out;
}

export function sanitizeTransitionValue(raw: unknown): TransitionValue | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const out: TransitionValue = {};

  if (
    typeof obj.property === "string" &&
    TRANSITION_PROPERTY_SET.has(obj.property as TransitionProperty)
  ) {
    out.property = obj.property as TransitionProperty;
  }

  if (typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)) {
    out.durationMs = Math.round(clamp(obj.durationMs, 0, 5000));
  }

  if (typeof obj.easing === "string" && MOTION_EASING_MAP.has(obj.easing as MotionEasing)) {
    out.easing = obj.easing as MotionEasing;
  }

  if (typeof obj.hoverScale === "number" && Number.isFinite(obj.hoverScale)) {
    out.hoverScale = roundTo(clamp(obj.hoverScale, 0.5, 1.5), 3);
  }

  if (typeof obj.hoverTranslateY === "number" && Number.isFinite(obj.hoverTranslateY)) {
    out.hoverTranslateY = roundTo(clamp(obj.hoverTranslateY, -48, 48), 2);
  }

  if (typeof obj.hoverOpacity === "number" && Number.isFinite(obj.hoverOpacity)) {
    out.hoverOpacity = roundTo(clamp(obj.hoverOpacity, 0, 1), 3);
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function motionEasingToCss(easing?: MotionEasing): string {
  if (!easing) return "ease-out";
  return MOTION_EASING_MAP.get(easing) ?? "ease-out";
}

// Individual transform properties compose with the node's authored transform.
const BASE_OPACITY = "var(--sos-motion-base-opacity, 1)";
const BASE_BLUR = "var(--sos-motion-base-blur, blur(0px))";

function buildKeyframesBody(preset: MotionPreset, distancePx: number): string {
  function move(x: number, y: number): string {
    return `0% { opacity: 0; translate: ${x}px ${y}px; } 100% { opacity: ${BASE_OPACITY}; translate: none; }`;
  }
  switch (preset) {
    case "fadeIn":
      return `0% { opacity: 0; } 100% { opacity: ${BASE_OPACITY}; }`;
    case "fadeUp":
      return move(0, distancePx);
    case "fadeDown":
      return move(0, -distancePx);
    case "slideLeft":
      return move(distancePx, 0);
    case "slideRight":
      return move(-distancePx, 0);
    case "scaleIn":
      return `0% { opacity: 0; scale: 0.92; } 100% { opacity: ${BASE_OPACITY}; scale: none; }`;
    case "blurIn":
      return `0% { opacity: 0; filter: ${BASE_BLUR} blur(10px); scale: 0.98; } 100% { opacity: ${BASE_OPACITY}; filter: ${BASE_BLUR} blur(0px); scale: none; }`;
    case "float":
      return `0%, 100% { translate: none; } 50% { translate: 0 -${distancePx}px; }`;
    case "pulse":
      return `0%, 100% { opacity: ${BASE_OPACITY}; scale: none; } 50% { opacity: calc(${BASE_OPACITY} * 0.72); scale: 0.97; }`;
    case "spin":
      return "0% { rotate: 0deg; } 100% { rotate: 360deg; }";
  }
}

export function motionToCss(motion: MotionValue, scopeKey: string): MotionCssResult {
  const safe = sanitizeMotionValue(motion) ?? { preset: "fadeIn" as const };
  const meta = MOTION_PRESET_MAP.get(safe.preset)!;
  const loopPreset = meta.category === "loop";
  const trigger: MotionTrigger = safe.trigger ?? (loopPreset ? "loop" : "mount");
  const durationMs = safe.durationMs ?? meta.defaultDurationMs;
  const delayMs = safe.delayMs ?? 0;
  const defaultEasing: MotionEasing =
    safe.preset === "spin" ? "linear" : loopPreset ? "ease-in-out" : "ease-out";
  const easingCss = motionEasingToCss(safe.easing ?? defaultEasing);
  const distancePx = safe.distancePx ?? meta.defaultDistancePx ?? 18;
  const iterations = safe.iterations ?? (trigger === "loop" ? "infinite" : 1);

  const slug = safe.preset.toLowerCase();
  const hash = fnv1aBase36(`${scopeKey}|${safe.preset}|${distancePx}`);
  const keyframeName = `sos-m-${slug}-${hash}`;
  const keyframesCss = `@keyframes ${keyframeName} { ${buildKeyframesBody(safe.preset, distancePx)} }`;
  // Use `backwards` (not `both`/`forwards`) so `0%` applies during `delayMs` while releasing
  // the CSS Animation cascade layer at completion — otherwise `forwards` locks `transform`/
  // `opacity` and silently blocks author `:hover` transitions.
  const animationCss = `${keyframeName} ${durationMs}ms ${easingCss} ${delayMs}ms ${iterations} backwards`;

  return {
    keyframeName,
    keyframesCss,
    animationCss,
    trigger,
  };
}

export function transitionToCss(transition: TransitionValue): TransitionCssResult {
  const safe = sanitizeTransitionValue(transition);
  if (!safe) {
    return { transitionCss: "", hoverDecls: [] };
  }

  const property: TransitionProperty = safe.property ?? "all";
  const durationMs = safe.durationMs ?? 200;
  const easingCss = motionEasingToCss(safe.easing ?? "ease-out");
  const props = TRANSITION_PROPERTY_LIST_MAP[property];
  const transitionCss = props.map((prop) => `${prop} ${durationMs}ms ${easingCss}`).join(", ");

  const hoverDecls: string[] = [];
  if (typeof safe.hoverTranslateY === "number" && safe.hoverTranslateY !== 0) {
    hoverDecls.push(`translate: 0 ${safe.hoverTranslateY}px`);
  }
  if (typeof safe.hoverScale === "number" && safe.hoverScale !== 1) {
    hoverDecls.push(`scale: ${safe.hoverScale}`);
  }
  if (typeof safe.hoverOpacity === "number") {
    hoverDecls.push(`opacity: ${safe.hoverOpacity}`);
  }

  return { transitionCss, hoverDecls };
}

function motionStyles(node: DesignNode, breakpoint?: Breakpoint): DesignNodeStyle[] {
  if (breakpoint) return [resolveEffectiveStyle(node, breakpoint)];
  const mobile = resolveEffectiveStyle(node, "mobile");
  return mobile === node.style ? [node.style] : [node.style, mobile];
}

export function nodeHasMotion(node: DesignNode, breakpoint?: Breakpoint): boolean {
  return motionStyles(node, breakpoint).some(
    (style) => sanitizeMotionValue(style.motion) || sanitizeTransitionValue(style.transition),
  );
}

export function treeHasMotion(root: DesignNode, breakpoint?: Breakpoint): boolean {
  return nodeHasMotion(root, breakpoint) || Boolean(root.children?.some((child) => treeHasMotion(child, breakpoint)));
}

function controlledProperties(node: DesignNode, breakpoint?: Breakpoint) {
  let opacity = false;
  let filter = false;
  for (const style of motionStyles(node, breakpoint)) {
    const preset = sanitizeMotionValue(style.motion)?.preset;
    opacity ||= Boolean(preset && preset !== "float" && preset !== "spin") ||
      sanitizeTransitionValue(style.transition)?.hoverOpacity !== undefined;
    filter ||= preset === "blurIn";
  }
  return { opacity, filter };
}

/** These properties move into the motion stylesheet when an animation or hover effect owns them. */
export function withoutMotionStyleProperties(
  css: CSSProperties,
  node: DesignNode,
  breakpoint?: Breakpoint,
): CSSProperties {
  if (css.opacity === undefined && css.filter === undefined) return css;
  const { opacity, filter } = controlledProperties(node, breakpoint);
  if ((!opacity || css.opacity === undefined) && (!filter || css.filter === undefined)) return css;
  const next = { ...css };
  if (opacity) delete next.opacity;
  if (filter) delete next.filter;
  return next;
}

type Declarations = Record<string, string>;

const clearedDeclaration: Declarations = {
  animation: "none",
  transition: "none",
  translate: "none",
  scale: "none",
  opacity: BASE_OPACITY,
};

function changedDeclarations(
  desktop: Declarations,
  mobile: Declarations,
  mobileBase?: Declarations,
): Declarations {
  const diff: Declarations = {};
  for (const key of new Set([...Object.keys(desktop), ...Object.keys(mobile)])) {
    if (desktop[key] !== mobile[key]) {
      diff[key] = mobile[key] ?? mobileBase?.[key] ?? clearedDeclaration[key];
    }
  }
  return diff;
}

function authoredOpacity(node: DesignNode, style: DesignNodeStyle): string {
  let opacity: CSSProperties["opacity"] = style.opacity;
  if (node.type === "input") {
    const inputStyle = inputTypeOf(node) === "toggle" ? toggleTrackStyle : inputShellStyle;
    opacity = inputStyle({ opacity }, node).opacity;
  }
  return typeof opacity === "number" && Number.isFinite(opacity) ? String(clamp(opacity, 0, 1)) : "1";
}

function authoredBlur(style: DesignNodeStyle): string | undefined {
  const effects = normalizeLegacyEffects(style);
  const blur = effects?.length
    ? blurEffectsToCss(effects).filter
    : `blur(${style.blur}px)`;
  // Persisted input reaches the stylesheet as a CSS value, so accept only a numeric radius.
  return blur && /^blur\(\d+(?:\.\d+)?(?:e[+-]?\d+)?px\)$/i.test(blur) ? blur : undefined;
}

export function collectTreeMotionCss(
  root: DesignNode,
  options?: CollectTreeMotionCssOptions,
): CollectTreeMotionCssResult {
  const scopePrefix = options?.scopePrefix ?? "sos";
  const selectorForNode =
    options?.selectorForNode ?? ((nodeId: string) => `[data-motion-id="${escapeCssAttributeValue(nodeId)}"]`);

  const keyframes = new Map<string, string>();
  const rules: string[] = [];
  const mobileRules: string[] = [];
  const targetedSelectors = new Set<string>();

  function buildRules(
    node: DesignNode,
    style: DesignNodeStyle,
    controlled: ReturnType<typeof controlledProperties>,
    scopeKey: string,
  ): { base: Declarations; hover: Declarations } {
    const base: Declarations = {};
    const hover: Declarations = {};

    if (controlled.opacity) {
      base["--sos-motion-base-opacity"] = authoredOpacity(node, style);
      base.opacity = BASE_OPACITY;
    }

    if (controlled.filter) {
      const filter = authoredBlur(style);
      base["--sos-motion-base-blur"] = filter ?? "blur(0px)";
      base.filter = filter ?? "none";
    }

    const motion = sanitizeMotionValue(style.motion);
    if (motion) {
      const m = motionToCss(motion, scopeKey);
      keyframes.set(m.keyframeName, m.keyframesCss);
      (m.trigger === "hover" ? hover : base).animation = m.animationCss;
    }

    const transition = sanitizeTransitionValue(style.transition);
    if (transition) {
      const t = transitionToCss(transition);
      base.transition = t.transitionCss;
      for (const declaration of t.hoverDecls) {
        const [key, value] = declaration.split(": ");
        hover[key] = value;
      }
    }

    return { base, hover };
  }

  function addRule(target: string[], selector: string, declarations: Declarations): void {
    const values = Object.entries(declarations).map(([key, value]) => `${key}: ${value}`);
    if (values.length) target.push(`${selector} { ${values.join("; ")}; }`);
  }

  function visit(node: DesignNode): void {
    const breakpoint = options?.breakpoint;
    if (nodeHasMotion(node, breakpoint)) {
      const selector = sanitizeCssSelector(selectorForNode(node.id));
      if (selector) {
        targetedSelectors.add(selector);
        const scopeKey = `${scopePrefix}:${node.id}:${options?.replayKeyForNode?.(node.id) ?? ""}`;
        const controlled = controlledProperties(node, breakpoint);
        const active = buildRules(node, resolveEffectiveStyle(node, breakpoint ?? "desktop"), controlled, scopeKey);
        addRule(rules, selector, active.base);
        addRule(rules, `${selector}:hover`, active.hover);

        if (!breakpoint && node.responsiveOverrides?.mobile) {
          const mobile = buildRules(node, resolveEffectiveStyle(node, "mobile"), controlled, scopeKey);
          addRule(mobileRules, selector, changedDeclarations(active.base, mobile.base));
          addRule(mobileRules, `${selector}:hover`, changedDeclarations(active.hover, mobile.hover, mobile.base));
        }
      }
    }

    node.children?.forEach(visit);
  }

  visit(root);

  if (targetedSelectors.size === 0) {
    return { css: "" };
  }

  const blocks: string[] = [...keyframes.values(), ...rules];
  if (mobileRules.length > 0) {
    blocks.push(`@media (max-width: ${MOBILE_MEDIA_MAX_WIDTH_PX}px) {
  ${mobileRules.join("\n  ")}
}`);
  }

  const reducedSelectors = Array.from(targetedSelectors).flatMap((selector) => [selector, `${selector}:hover`]);
  blocks.push(
    `@media (prefers-reduced-motion: reduce) {
  ${reducedSelectors.join(", ")} {
    animation: none !important;
    transition: none !important;
    translate: none !important;
    scale: none !important;
  }
}`,
  );

  return { css: blocks.join("\n") };
}

/** Scope standalone exports by their CSS, including settings on trees that reuse node IDs. */
export function exportMotionScope(root: DesignNode): string | undefined {
  const { css } = collectTreeMotionCss(root);
  return css ? fnv1aBase36(css) : undefined;
}

/** Match the same DesignNode across stylesheet and markup without writing raw IDs into CSS. */
export function scopedMotionExportId(scope: string, nodeId: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(nodeId)) return `${scope}-${nodeId}`;
  const slug = nodeId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "node";
  return `${scope}-${slug}-${fnv1aBase36(nodeId)}`;
}
