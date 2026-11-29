// lib/canvas/design-motion.ts
// Pure, isomorphic motion & transition sanitization and CSS generation for DesignNode trees.
// Zero DOM, React, or Node imports.

import type {
  DesignNode,
  MotionEasing,
  MotionPreset,
  MotionTrigger,
  MotionValue,
  TransitionProperty,
  TransitionValue,
} from "./design-node";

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
};

export type CollectTreeMotionCssResult = {
  css: string;
  nodeAnimations: Record<string, string>;
  nodeTransitions: Record<string, string>;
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
  transform: ["transform"],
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

function escapeCssAttrValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[<>\r\n\f]/g, "");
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

function buildKeyframesBody(preset: MotionPreset, distancePx: number): string {
  switch (preset) {
    case "fadeIn":
      return "0% { opacity: 0; } 100% { opacity: 1; }";
    case "fadeUp":
      return `0% { opacity: 0; transform: translate3d(0, ${distancePx}px, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); }`;
    case "fadeDown":
      return `0% { opacity: 0; transform: translate3d(0, -${distancePx}px, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); }`;
    case "slideLeft":
      return `0% { opacity: 0; transform: translate3d(${distancePx}px, 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); }`;
    case "slideRight":
      return `0% { opacity: 0; transform: translate3d(-${distancePx}px, 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); }`;
    case "scaleIn":
      return "0% { opacity: 0; transform: scale(0.92); } 100% { opacity: 1; transform: scale(1); }";
    case "blurIn":
      return "0% { opacity: 0; filter: blur(10px); transform: scale(0.98); } 100% { opacity: 1; filter: blur(0); transform: scale(1); }";
    case "float":
      return `0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(0, -${distancePx}px, 0); }`;
    case "pulse":
      return "0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.72; transform: scale(0.97); }";
    case "spin":
      return "0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); }";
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
  const iterations = safe.iterations ?? (trigger === "loop" || loopPreset ? "infinite" : 1);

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
  const transforms: string[] = [];
  if (typeof safe.hoverTranslateY === "number" && safe.hoverTranslateY !== 0) {
    transforms.push(`translateY(${safe.hoverTranslateY}px)`);
  }
  if (typeof safe.hoverScale === "number" && safe.hoverScale !== 1) {
    transforms.push(`scale(${safe.hoverScale})`);
  }
  if (transforms.length > 0) {
    hoverDecls.push(`transform: ${transforms.join(" ")}`);
  }
  if (typeof safe.hoverOpacity === "number") {
    hoverDecls.push(`opacity: ${safe.hoverOpacity}`);
  }

  return { transitionCss, hoverDecls };
}

function styleHasMotion(style?: { motion?: unknown; transition?: unknown } | null): boolean {
  if (!style) return false;
  return Boolean(sanitizeMotionValue(style.motion) || sanitizeTransitionValue(style.transition));
}

export function treeHasMotion(root: DesignNode): boolean {
  if (
    styleHasMotion(root.style) ||
    styleHasMotion(root.responsiveOverrides?.mobile) ||
    styleHasMotion(root.responsiveOverrides?.desktop)
  ) {
    return true;
  }
  if (root.children) {
    for (const child of root.children) {
      if (treeHasMotion(child)) return true;
    }
  }
  return false;
}

export function collectTreeMotionCss(
  root: DesignNode,
  options?: CollectTreeMotionCssOptions,
): CollectTreeMotionCssResult {
  const scopePrefix = options?.scopePrefix ?? "sos";
  const selectorForNode =
    options?.selectorForNode ?? ((nodeId: string) => `[data-motion-id="${escapeCssAttrValue(nodeId)}"]`);

  const keyframes = new Map<string, string>();
  const rules: string[] = [];
  const mobileRules: string[] = [];
  const targetedSelectors = new Set<string>();
  const nodeAnimations: Record<string, string> = {};
  const nodeTransitions: Record<string, string> = {};

  function visit(node: DesignNode): void {
    const motion = sanitizeMotionValue(node.style?.motion);
    const transition = sanitizeTransitionValue(node.style?.transition);
    const mobileMotion = sanitizeMotionValue(node.responsiveOverrides?.mobile?.motion);
    const mobileTransition = sanitizeTransitionValue(node.responsiveOverrides?.mobile?.transition);

    if (motion || transition || mobileMotion || mobileTransition) {
      const selector = sanitizeCssSelector(selectorForNode(node.id));
      if (selector) {
        targetedSelectors.add(selector);

        const baseDecls: string[] = [];
        const hoverDecls: string[] = [];

        if (motion) {
          const m = motionToCss(motion, `${scopePrefix}:${node.id}`);
          keyframes.set(m.keyframeName, m.keyframesCss);
          if (m.trigger === "hover") {
            hoverDecls.push(`animation: ${m.animationCss}`);
          } else {
            nodeAnimations[node.id] = m.animationCss;
            baseDecls.push(`animation: ${m.animationCss}`);
          }
        }

        if (transition) {
          const t = transitionToCss(transition);
          if (t.transitionCss) {
            nodeTransitions[node.id] = t.transitionCss;
            baseDecls.push(`transition: ${t.transitionCss}`);
          }
          if (t.hoverDecls.length > 0) {
            hoverDecls.push(...t.hoverDecls);
          }
        }

        if (baseDecls.length > 0) {
          rules.push(`${selector} { ${baseDecls.join("; ")}; }`);
        }
        if (hoverDecls.length > 0) {
          rules.push(`${selector}:hover { ${hoverDecls.join("; ")}; }`);
        }

        const mobileBaseDecls: string[] = [];
        const mobileHoverDecls: string[] = [];

        if (mobileMotion) {
          const mm = motionToCss(mobileMotion, `${scopePrefix}:m:${node.id}`);
          keyframes.set(mm.keyframeName, mm.keyframesCss);
          if (mm.trigger === "hover") {
            mobileHoverDecls.push(`animation: ${mm.animationCss}`);
          } else {
            mobileBaseDecls.push(`animation: ${mm.animationCss}`);
          }
        }

        if (mobileTransition) {
          const mt = transitionToCss(mobileTransition);
          if (mt.transitionCss) {
            mobileBaseDecls.push(`transition: ${mt.transitionCss}`);
          }
          if (mt.hoverDecls.length > 0) {
            mobileHoverDecls.push(...mt.hoverDecls);
          }
        }

        if (mobileBaseDecls.length > 0) {
          mobileRules.push(`${selector} { ${mobileBaseDecls.join("; ")}; }`);
        }
        if (mobileHoverDecls.length > 0) {
          mobileRules.push(`${selector}:hover { ${mobileHoverDecls.join("; ")}; }`);
        }
      }
    }

    if (node.children) {
      for (const child of node.children) {
        visit(child);
      }
    }
  }

  visit(root);

  if (keyframes.size === 0 && rules.length === 0 && mobileRules.length === 0) {
    return { css: "", nodeAnimations: {}, nodeTransitions: {} };
  }

  const blocks: string[] = [];
  if (keyframes.size > 0) {
    blocks.push(Array.from(keyframes.values()).join("\n"));
  }
  if (rules.length > 0) {
    blocks.push(rules.join("\n"));
  }
  if (mobileRules.length > 0) {
    blocks.push(
      `@media (max-width: ${MOBILE_MEDIA_MAX_WIDTH_PX}px) {\n  ${mobileRules.join("\n  ")}\n}`,
    );
  }

  const reducedSelectors = new Set<string>([".sos-motion", ".sos-motion:hover"]);
  for (const selector of targetedSelectors) {
    reducedSelectors.add(selector);
    reducedSelectors.add(`${selector}:hover`);
  }
  blocks.push(
    `@media (prefers-reduced-motion: reduce) {\n  ${Array.from(reducedSelectors).join(", ")} {\n    animation: none !important;\n    transition: none !important;\n  }\n}`,
  );

  return {
    css: blocks.join("\n"),
    nodeAnimations,
    nodeTransitions,
  };
}
