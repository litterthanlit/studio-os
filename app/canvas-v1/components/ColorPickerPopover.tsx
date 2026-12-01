"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { STUDIO_INSPECTOR_ROOT_PROPS, STUDIO_INSPECTOR_SELECTOR } from "../hooks/canvas-keyboard-scope";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeftRight, Plus, RotateCw, X } from "lucide-react";
import type { GradientStop, GradientValue } from "@/lib/canvas/design-node";
import {
  flipGradientStops,
  GRADIENT_PRESETS,
  gradientRampCss,
  gradientToCss,
  interpolateStopColorAt,
  rotateGradientAngle,
} from "@/lib/canvas/gradient-utils";
import {
  cloneShaderFillValue,
  SHADER_GALLERY_PRESETS,
  shaderToFallbackCss,
  type ShaderColorSlot,
  type ShaderFillValue,
} from "@/lib/canvas/shader-utils";
import { formatPaint, parsePaint } from "./inspector/layer-paint";

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_COLORS = [
  "#000000",
  "#333333",
  "#666666",
  "#D4D4D4",
  "#F5F5F0",
  "#FFFFFF",
  "#EF4444",
  "#F97316",
  "#EAB308",
  "#22C55E",
  "#4B57DB",
  "#8B5CF6",
];

const POPOVER_WIDTH = 248;
const VIEWPORT_PADDING = 8;
const GRADIENT_WIDTH = 224;
const GRADIENT_HEIGHT = 144;
const SLIDER_HEIGHT = 14;
const CHECKER_BG =
  "repeating-conic-gradient(var(--inspector-border, #d4d4d4) 0% 25%, transparent 0% 50%)";

const GRADIENT_TYPES: Array<{ value: GradientValue["type"]; label: string }> = [
  { value: "linear", label: "Linear" },
  { value: "radial", label: "Radial" },
  { value: "conic", label: "Conic" },
];

// ─── Color Math ──────────────────────────────────────────────────────────────

function hsvToHex(h: number, s: number, v: number): string {
  h = ((h % 360) + 360) % 360;
  const i = Math.floor(h / 60);
  const f = h / 60 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r: number, g: number, b: number;
  switch (i) {
    case 0:
      [r, g, b] = [v, t, p];
      break;
    case 1:
      [r, g, b] = [q, v, p];
      break;
    case 2:
      [r, g, b] = [p, v, t];
      break;
    case 3:
      [r, g, b] = [p, q, v];
      break;
    case 4:
      [r, g, b] = [t, p, v];
      break;
    default:
      [r, g, b] = [v, p, q];
  }
  const toHex = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function hexToHsv(hex: string): { h: number; s: number; v: number } | null {
  let clean = hex.replace("#", "").trim();
  if (clean.length === 3)
    clean = clean
      .split("")
      .map((c) => c + c)
      .join("");
  if (clean.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(clean)) return null;

  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function normalizeHexColor(value: string): string | null {
  const hex = value.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(hex)) return null;

  const expanded =
    hex.length === 3
      ? hex
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : hex;

  return `#${expanded.toUpperCase()}`;
}

type PickerColor = { h: number; s: number; v: number; opacity: number };

function readPickerColor(value: string): PickerColor {
  const paint = parsePaint(value);
  const hsv = paint ? hexToHsv(paint.hex) : null;
  const fallbackAlpha = value.trim().toLowerCase() === "transparent" ? 0 : 1;
  return {
    ...(hsv ?? { h: 0, s: 0, v: 1 }),
    opacity: Math.round((paint?.alpha ?? fallbackAlpha) * 100),
  };
}

function dedupeColors(colors: string[]): string[] {
  const uniqueColors = new Map<string, string>();
  for (const color of colors) {
    const normalized = normalizeHexColor(color);
    if (!normalized || uniqueColors.has(normalized)) continue;
    uniqueColors.set(normalized, normalized);
  }
  return [...uniqueColors.values()];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const i = Math.floor(h / 60);
  const f = h / 60 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r: number, g: number, b: number;
  switch (i) {
    case 0:
      [r, g, b] = [v, t, p];
      break;
    case 1:
      [r, g, b] = [q, v, p];
      break;
    case 2:
      [r, g, b] = [p, v, t];
      break;
    case 3:
      [r, g, b] = [p, q, v];
      break;
    case 4:
      [r, g, b] = [t, p, v];
      break;
    default:
      [r, g, b] = [v, p, q];
  }
  return [
    Math.round(r * 255),
    Math.round(g * 255),
    Math.round(b * 255),
  ];
}

function normalizeColorKey(raw: string): string {
  const parsed = parsePaint(raw);
  if (parsed) return formatPaint(parsed.hex, parsed.alpha);
  return raw.trim().toLowerCase();
}

// ─── Canvas Drawing ──────────────────────────────────────────────────────────

function drawSaturationBrightness(
  canvas: HTMLCanvasElement,
  hue: number
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;

  const hueColor = hsvToHex(hue, 1, 1);

  const gH = ctx.createLinearGradient(0, 0, width, 0);
  gH.addColorStop(0, "#FFFFFF");
  gH.addColorStop(1, hueColor);
  ctx.fillStyle = gH;
  ctx.fillRect(0, 0, width, height);

  const gV = ctx.createLinearGradient(0, 0, 0, height);
  gV.addColorStop(0, "rgba(0,0,0,0)");
  gV.addColorStop(1, "#000000");
  ctx.fillStyle = gV;
  ctx.fillRect(0, 0, width, height);
}

function drawHueStrip(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const g = ctx.createLinearGradient(0, 0, canvas.width, 0);
  for (let i = 0; i <= 12; i++) {
    g.addColorStop(i / 12, `hsl(${i * 30},100%,50%)`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function drawOpacityStrip(
  canvas: HTMLCanvasElement,
  hex: string
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;

  const checkSize = 4;
  for (let y = 0; y < height; y += checkSize) {
    for (let x = 0; x < width; x += checkSize) {
      const isLight =
        (Math.floor(x / checkSize) + Math.floor(y / checkSize)) % 2 === 0;
      ctx.fillStyle = isLight ? "#FFFFFF" : "#CCCCCC";
      ctx.fillRect(x, y, checkSize, checkSize);
    }
  }

  const parsed = hexToHsv(hex);
  const [r, g, b] = parsed
    ? hsvToRgb(parsed.h, parsed.s, parsed.v)
    : [0, 0, 0];

  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, `rgba(${r},${g},${b},0)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},1)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

// ─── Types ───────────────────────────────────────────────────────────────────

export type ColorPickerTokenOption = {
  id: string;
  name: string;
  cssVar: string;
  resolvedValue: string;
};

export type ColorPickerGradientSupport = {
  mode: "solid" | "gradient";
  gradient: GradientValue | null;
  onModeChange: (mode: "solid" | "gradient") => void;
  onGradientChange: (gradient: GradientValue) => void;
  solidDisabledReason?: string;
};

export type ColorPickerShaderSupport = {
  active: boolean;
  shader: ShaderFillValue | null;
  onSelectShaderMode: () => void;
  onShaderChange: (shader: ShaderFillValue) => void;
  disabledReason?: string;
};

export type ColorPickerPopoverProps = {
  open: boolean;
  value: string;
  anchorEl: HTMLElement | null;
  documentColors?: string[];
  gradientSupport?: ColorPickerGradientSupport;
  shaderSupport?: ColorPickerShaderSupport;
  colorTokens?: ColorPickerTokenOption[];
  boundTokenId?: string | null;
  onBindToken?: (tokenId: string | null) => void;
  onSelect: (color: string) => void;
  onClose: () => void;
};

const SHADER_QUICK_SWATCHES = [
  "#0F111A",
  "#1E3A8A",
  "#4B57DB",
  "#38BDF8",
  "#2DD4BF",
  "#F472B6",
];

// ─── Component ───────────────────────────────────────────────────────────────

export function ColorPickerPopover({
  open,
  value,
  anchorEl,
  documentColors = [],
  gradientSupport,
  shaderSupport,
  colorTokens,
  boundTokenId = null,
  onBindToken,
  onSelect,
  onClose,
}: ColorPickerPopoverProps) {
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const gradientRef = React.useRef<HTMLCanvasElement>(null);
  const hueRef = React.useRef<HTMLCanvasElement>(null);
  const opacityRef = React.useRef<HTMLCanvasElement>(null);
  const rampRef = React.useRef<HTMLDivElement>(null);

  const [mounted, setMounted] = React.useState(false);
  const [position, setPosition] = React.useState<{
    top: number;
    left: number;
  } | null>(null);
  const [activeShaderColorIdx, setActiveShaderColorIdx] = React.useState<number | null>(null);
  const [shaderHexDraft, setShaderHexDraft] = React.useState<string | null>(null);

  const isShaderMode = Boolean(shaderSupport?.active);
  const activeShader = isShaderMode ? (shaderSupport?.shader ?? null) : null;
  const isGradientMode = Boolean(
    !isShaderMode &&
      gradientSupport &&
      gradientSupport.mode === "gradient" &&
      gradientSupport.gradient &&
      gradientSupport.gradient.stops.length >= 2
  );
  const activeGradient = isGradientMode ? gradientSupport!.gradient! : null;
  const activeStops = React.useMemo(
    () => (activeGradient ? activeGradient.stops : []),
    [activeGradient]
  );

  const [selectedStopIndex, setSelectedStopIndex] = React.useState(0);
  const clampedStopIndex =
    activeStops.length > 0 ? Math.min(selectedStopIndex, activeStops.length - 1) : 0;
  const selectedStop = activeStops[clampedStopIndex] ?? null;
  const effectiveValue = isGradientMode ? (selectedStop?.color ?? "#000000") : value;

  const [color, setColor] = React.useState(() => readPickerColor(effectiveValue));
  const colorRef = React.useRef(color);
  const lastOutputRef = React.useRef(effectiveValue);
  const lastPropValueRef = React.useRef(effectiveValue);
  const { h: hue, s: sat, v: bri, opacity } = color;
  const [opacityDraft, setOpacityDraft] = React.useState<string | null>(null);
  const [hexDraft, setHexDraft] = React.useState<string | null>(null);

  const onSelectRef = React.useRef(onSelect);
  const gradientSupportRef = React.useRef(gradientSupport);
  const activeGradientRef = React.useRef(activeGradient);
  const isGradientModeRef = React.useRef(isGradientMode);
  const clampedStopIndexRef = React.useRef(clampedStopIndex);
  const boundTokenIdRef = React.useRef(boundTokenId);
  const onBindTokenRef = React.useRef(onBindToken);

  React.useLayoutEffect(() => {
    onSelectRef.current = onSelect;
    gradientSupportRef.current = gradientSupport;
    activeGradientRef.current = activeGradient;
    isGradientModeRef.current = isGradientMode;
    clampedStopIndexRef.current = clampedStopIndex;
    boundTokenIdRef.current = boundTokenId;
    onBindTokenRef.current = onBindToken;
  });

  const updateColor = React.useCallback((next: PickerColor) => {
    colorRef.current = next;
    setColor(next);
  }, []);

  const syncControlsToValue = React.useCallback(
    (nextValue: string) => {
      updateColor(readPickerColor(nextValue));
      lastOutputRef.current = nextValue;
      lastPropValueRef.current = nextValue;
      setHexDraft(null);
      setOpacityDraft(null);
    },
    [updateColor]
  );

  const currentHex = React.useMemo(() => hsvToHex(hue, sat, bri), [hue, sat, bri]);

  const emitGradient = React.useCallback((nextGradient: GradientValue) => {
    activeGradientRef.current = nextGradient;
    gradientSupportRef.current?.onGradientChange(nextGradient);
  }, []);

  const selectColor = React.useCallback(
    (patch: Partial<PickerColor>, explicit = false) => {
      const previous = colorRef.current;
      const next = { ...previous, ...patch };
      updateColor(next);
      const before = formatPaint(
        hsvToHex(previous.h, previous.s, previous.v),
        previous.opacity / 100
      );
      const after = formatPaint(
        hsvToHex(next.h, next.s, next.v),
        next.opacity / 100
      );
      if (
        !isGradientModeRef.current &&
        boundTokenIdRef.current &&
        onBindTokenRef.current &&
        (explicit || before !== after)
      ) {
        boundTokenIdRef.current = null;
        onBindTokenRef.current(null);
      }
      if (after !== lastOutputRef.current && (explicit || before !== after)) {
        lastOutputRef.current = after;
        if (
          isGradientModeRef.current &&
          activeGradientRef.current &&
          gradientSupportRef.current
        ) {
          const grad = activeGradientRef.current;
          const idx = Math.min(clampedStopIndexRef.current, grad.stops.length - 1);
          const nextStops = grad.stops.map((stop, i) =>
            i === idx ? { ...stop, color: after } : stop
          );
          emitGradient({ ...grad, stops: nextStops });
        } else {
          onSelectRef.current(after);
        }
      }
    },
    [emitGradient, updateColor]
  );

  // ── Mount ──────────────────────────────────────────────────────────────
  React.useEffect(() => {
    setMounted(true);
  }, []);

  // Opening only loads the controls. Swatches, fields and sliders emit intentional changes.
  // External prop updates (e.g. Undo/Redo while open) resync controls when the incoming value
  // differs from both the previously observed prop and our last emitted paint.
  const wasOpenRef = React.useRef(false);
  const lastSyncKeyRef = React.useRef<string>("");

  React.useEffect(() => {
    const modeTag = isShaderMode ? "shader" : isGradientMode ? "gradient" : "solid";
    const syncKey = `${modeTag}:${clampedStopIndex}`;
    if (open && !wasOpenRef.current) {
      setSelectedStopIndex(0);
      const initialVal = isGradientMode ? (activeStops[0]?.color ?? "#000000") : value;
      syncControlsToValue(initialVal);
      lastSyncKeyRef.current = `${modeTag}:0`;
    } else if (open) {
      if (selectedStopIndex !== clampedStopIndex) {
        setSelectedStopIndex(clampedStopIndex);
      }
      if (lastSyncKeyRef.current !== syncKey) {
        syncControlsToValue(effectiveValue);
        lastSyncKeyRef.current = syncKey;
      } else if (effectiveValue !== lastPropValueRef.current) {
        lastPropValueRef.current = effectiveValue;
        const incomingKey = normalizeColorKey(effectiveValue);
        const emittedKey = normalizeColorKey(lastOutputRef.current);
        if (incomingKey !== emittedKey) {
          syncControlsToValue(effectiveValue);
        }
      }
    }
    wasOpenRef.current = open;
  }, [
    activeStops,
    clampedStopIndex,
    effectiveValue,
    isGradientMode,
    isShaderMode,
    open,
    selectedStopIndex,
    syncControlsToValue,
    value,
  ]);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      setActiveShaderColorIdx(null);
      setShaderHexDraft(null);
    }
  }

  const colorTokenById = React.useMemo(() => {
    const map = new Map<string, ColorPickerTokenOption>();
    if (colorTokens) {
      for (const token of colorTokens) map.set(token.id, token);
    }
    return map;
  }, [colorTokens]);

  // ── Draw saturation/brightness canvas ──────────────────────────────────
  React.useEffect(() => {
    if (!gradientRef.current || !open || isShaderMode) return;
    drawSaturationBrightness(gradientRef.current, hue);
  }, [hue, isGradientMode, isShaderMode, open]);

  // ── Draw hue strip ────────────────────────────────────────────────────
  React.useEffect(() => {
    if (!hueRef.current || !open || isShaderMode) return;
    drawHueStrip(hueRef.current);
  }, [isGradientMode, isShaderMode, open]);

  // ── Draw opacity strip ─────────────────────────────────────────────────
  React.useEffect(() => {
    if (!opacityRef.current || !open || isShaderMode) return;
    drawOpacityStrip(opacityRef.current, currentHex);
  }, [currentHex, isGradientMode, isShaderMode, open]);

  // ── Document colors ────────────────────────────────────────────────────
  const documentSwatches = React.useMemo(
    () => dedupeColors(documentColors).slice(0, 8),
    [documentColors]
  );

  // ── Positioning ────────────────────────────────────────────────────────
  const updatePosition = React.useCallback(() => {
    if (!open || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const maxHeight = Math.max(160, window.innerHeight - VIEWPORT_PADDING * 2);
    const popoverWidth = popoverRef.current?.offsetWidth ?? POPOVER_WIDTH;
    const rawHeight =
      popoverRef.current?.offsetHeight ?? (isGradientMode ? 480 : isShaderMode ? 420 : 400);
    const popoverHeight = Math.min(rawHeight, maxHeight);

    let left = anchorRect.left;
    left = Math.max(
      VIEWPORT_PADDING,
      Math.min(left, window.innerWidth - popoverWidth - VIEWPORT_PADDING)
    );

    let top = anchorRect.bottom + 8;
    if (top + popoverHeight > window.innerHeight - VIEWPORT_PADDING) {
      top = anchorRect.top - popoverHeight - 8;
    }
    top = Math.max(
      VIEWPORT_PADDING,
      Math.min(top, window.innerHeight - popoverHeight - VIEWPORT_PADDING)
    );

    setPosition({ top, left });
  }, [anchorEl, isGradientMode, isShaderMode, open]);

  const colorTokenCount = colorTokens?.length ?? 0;

  React.useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [
    open,
    updatePosition,
    documentSwatches.length,
    colorTokenCount,
    isGradientMode,
    isShaderMode,
    activeGradient?.type,
    activeStops.length,
    activeShader?.preset,
    activeShaderColorIdx,
  ]);

  React.useEffect(() => {
    if (!open) return;
    const handleResize = () => updatePosition();
    const handleScroll = (event: Event) => {
      if (event.target === popoverRef.current) return;
      updatePosition();
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, updatePosition]);

  // ── Close on outside click ──────────────────────────────────────────────
  React.useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [anchorEl, onClose, open]);

  // ── Close on Escape ────────────────────────────────────────────────────
  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The canvas Escape handler on window skips defaultPrevented events, so closing the picker
      // does not also walk the canvas selection up (focus is on body after a gradient drag).
      event.preventDefault();
      onClose();
      anchorEl?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [anchorEl, onClose, open]);

  // ── Pointer dragging for HSV, Hue, Opacity, and Gradient Stop Ramp ─────
  const dragTargetRef = React.useRef<"gradient" | "hue" | "opacity" | null>(null);
  const draggingStopRef = React.useRef<number | null>(null);

  const pickAt = React.useCallback(
    (clientX: number, clientY: number) => {
      if (draggingStopRef.current !== null) {
        const ramp = rampRef.current;
        const grad = activeGradientRef.current;
        const idx = draggingStopRef.current;
        if (!ramp || !grad || idx < 0 || idx >= grad.stops.length) return;
        const rect = ramp.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = Math.round(
          Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
        );
        if (grad.stops[idx].position === pct) return;
        const nextStops = grad.stops.map((stop, i) =>
          i === idx ? { ...stop, position: pct } : stop
        );
        emitGradient({ ...grad, stops: nextStops });
        return;
      }

      const target = dragTargetRef.current;
      if (!target) return;
      const canvas =
        target === "gradient"
          ? gradientRef.current
          : target === "hue"
            ? hueRef.current
            : opacityRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min((clientX - rect.left) / rect.width, 1));
      if (target === "gradient") {
        const y = Math.max(0, Math.min((clientY - rect.top) / rect.height, 1));
        setHexDraft(null);
        selectColor({ s: x, v: 1 - y });
      } else if (target === "hue") {
        setHexDraft(null);
        selectColor({ h: Math.round(x * 360) });
      } else {
        setOpacityDraft(null);
        selectColor({ opacity: Math.round(x * 100) });
      }
    },
    [emitGradient, selectColor]
  );

  React.useEffect(() => {
    if (!open) return;
    const onMove = (event: MouseEvent) => pickAt(event.clientX, event.clientY);
    const onUp = () => {
      dragTargetRef.current = null;
      draggingStopRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      dragTargetRef.current = null;
      draggingStopRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [open, pickAt]);

  // ── Gradient Stop & Geometry Helpers ───────────────────────────────────
  function updateGradientField(patch: Partial<GradientValue>) {
    if (!activeGradient) return;
    emitGradient({ ...activeGradient, ...patch });
  }

  function handleSelectStop(index: number) {
    if (!activeGradient || index < 0 || index >= activeGradient.stops.length) return;
    setSelectedStopIndex(index);
    const stopColor = activeGradient.stops[index].color;
    syncControlsToValue(stopColor);
    lastSyncKeyRef.current = `gradient:${index}`;
  }

  function handleRampMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (!activeGradient || !rampRef.current) return;
    const rect = rampRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.round(
      Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100))
    );
    if (activeGradient.stops.length >= 8) {
      let nearestIdx = 0;
      let nearestDist = Infinity;
      activeGradient.stops.forEach((s, idx) => {
        const d = Math.abs(s.position - pct);
        if (d < nearestDist) {
          nearestDist = d;
          nearestIdx = idx;
        }
      });
      handleSelectStop(nearestIdx);
      draggingStopRef.current = nearestIdx;
      return;
    }

    const colorAtPct = interpolateStopColorAt(
      activeGradient.stops,
      pct,
      activeGradient.interpolation
    );
    const newStop: GradientStop = { color: colorAtPct, position: pct };
    const insertIdx = activeGradient.stops.findIndex((s) => s.position > pct);
    const nextIdx = insertIdx === -1 ? activeGradient.stops.length : insertIdx;
    const nextStops = [
      ...activeGradient.stops.slice(0, nextIdx),
      newStop,
      ...activeGradient.stops.slice(nextIdx),
    ];
    emitGradient({ ...activeGradient, stops: nextStops });
    setSelectedStopIndex(nextIdx);
    syncControlsToValue(colorAtPct);
    lastSyncKeyRef.current = `gradient:${nextIdx}`;
    draggingStopRef.current = nextIdx;
  }

  function handleAddStop() {
    if (!activeGradient || activeGradient.stops.length >= 8) return;
    const stops = activeGradient.stops;
    const current = stops[clampedStopIndex];
    const neighbor =
      clampedStopIndex < stops.length - 1
        ? stops[clampedStopIndex + 1]
        : stops[clampedStopIndex - 1];
    const midPos = Math.round(((current?.position ?? 0) + (neighbor?.position ?? 100)) / 2);
    const colorAtMid = interpolateStopColorAt(stops, midPos, activeGradient.interpolation);
    const insertIdx = stops.findIndex((s) => s.position > midPos);
    const nextIdx = insertIdx === -1 ? stops.length : insertIdx;
    const nextStops = [
      ...stops.slice(0, nextIdx),
      { color: colorAtMid, position: midPos },
      ...stops.slice(nextIdx),
    ];
    emitGradient({ ...activeGradient, stops: nextStops });
    setSelectedStopIndex(nextIdx);
    syncControlsToValue(colorAtMid);
    lastSyncKeyRef.current = `gradient:${nextIdx}`;
  }

  function handleRemoveStop(index: number) {
    if (!activeGradient || activeGradient.stops.length <= 2) return;
    const nextStops = activeGradient.stops.filter((_, i) => i !== index);
    const nextIdx = Math.max(0, Math.min(index, nextStops.length - 1));
    emitGradient({ ...activeGradient, stops: nextStops });
    setSelectedStopIndex(nextIdx);
    syncControlsToValue(nextStops[nextIdx].color);
    lastSyncKeyRef.current = `gradient:${nextIdx}`;
  }

  function handleFlipStops() {
    if (!activeGradient) return;
    const flipped = flipGradientStops(activeGradient);
    const mirroredIdx = Math.max(0, flipped.stops.length - 1 - clampedStopIndex);
    emitGradient(flipped);
    setSelectedStopIndex(mirroredIdx);
    syncControlsToValue(flipped.stops[mirroredIdx]?.color ?? "#000000");
    lastSyncKeyRef.current = `gradient:${mirroredIdx}`;
  }

  function handleRotate90() {
    if (!activeGradient || activeGradient.type === "radial") return;
    emitGradient(rotateGradientAngle(activeGradient, 90));
  }

  function applyGradientPreset(preset: GradientValue) {
    const cloned: GradientValue = {
      ...preset,
      position: preset.position ? { ...preset.position } : undefined,
      stops: preset.stops.map((s) => ({ ...s })),
    };
    emitGradient(cloned);
    setSelectedStopIndex(0);
    syncControlsToValue(cloned.stops[0]?.color ?? "#000000");
    lastSyncKeyRef.current = "gradient:0";
  }

  function updateStopPosition(index: number, rawPos: number) {
    if (!activeGradient || index < 0 || index >= activeGradient.stops.length) return;
    const pos = Math.round(Math.max(0, Math.min(100, Number.isFinite(rawPos) ? rawPos : 0)));
    const nextStops = activeGradient.stops.map((stop, i) =>
      i === index ? { ...stop, position: pos } : stop
    );
    emitGradient({ ...activeGradient, stops: nextStops });
  }

  function updateSelectedStopPosition(rawPos: number) {
    updateStopPosition(clampedStopIndex, rawPos);
  }

  // ── Hex input handler ──────────────────────────────────────────────────
  function onHexInputChange(raw: string) {
    const sanitized = raw
      .replace(/[^0-9a-fA-F]/g, "")
      .slice(0, 6)
      .toUpperCase();
    setHexDraft(sanitized);

    const normalized = normalizeHexColor(sanitized);
    if (!normalized) return;
    const hsv = hexToHsv(normalized);
    if (hsv) selectColor(hsv);
  }

  // ── Apply a swatch color ───────────────────────────────────────────────
  function applySwatchColor(nextColor: string) {
    const normalized = normalizeHexColor(nextColor);
    if (!normalized) return;
    const hsv = hexToHsv(normalized);
    if (hsv) {
      setHexDraft(null);
      selectColor(hsv, true);
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────
  if (!mounted || typeof document === "undefined") {
    return null;
  }

  const portalTarget =
    (anchorEl?.closest(".editor-shell") as HTMLElement | null) ?? document.body;
  // Portaled outside the inspector <aside>, so it carries the inspector marker itself when opened
  // from the inspector: canvas shortcuts then leave its swatches and buttons alone.
  const inspectorScopeProps = anchorEl?.closest(STUDIO_INSPECTOR_SELECTOR)
    ? STUDIO_INSPECTOR_ROOT_PROPS
    : undefined;

  const rampBackground = activeGradient
    ? gradientRampCss(activeStops, activeGradient.interpolation)
    : "";

  return createPortal(
    <AnimatePresence>
      {open && anchorEl ? (
        <motion.div
          ref={popoverRef}
          {...inspectorScopeProps}
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.96 }}
          transition={{ duration: 0.14, ease: "easeOut" }}
          style={{
            position: "fixed",
            top: position?.top ?? VIEWPORT_PADDING,
            left: position?.left ?? VIEWPORT_PADDING,
            width: POPOVER_WIDTH,
            maxHeight: `calc(100vh - ${VIEWPORT_PADDING * 2}px)`,
            boxShadow: "var(--float-shadow, var(--shadow-lg))",
          }}
          className="z-[100] overflow-y-auto overflow-x-hidden rounded-[6px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--card-bg)] p-3 text-[var(--text-primary)]"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* ── 0. Paint Mode Tabs (Solid | Gradient [| Shader]) ───────── */}
          {gradientSupport && (
            <div
              role="tablist"
              aria-label="Paint mode"
              className="mb-2.5 flex h-[26px] items-center gap-[2px] rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] p-[2px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!isShaderMode && gradientSupport.mode === "solid"}
                disabled={Boolean(gradientSupport.solidDisabledReason)}
                title={gradientSupport.solidDisabledReason}
                onClick={() => gradientSupport.onModeChange("solid")}
                className={`h-[20px] flex-1 cursor-pointer rounded-[2px] text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  !isShaderMode && gradientSupport.mode === "solid"
                    ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                Solid
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isShaderMode && gradientSupport.mode === "gradient"}
                onClick={() => gradientSupport.onModeChange("gradient")}
                className={`h-[20px] flex-1 cursor-pointer rounded-[2px] text-[11px] font-medium transition-colors ${
                  !isShaderMode && gradientSupport.mode === "gradient"
                    ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                Gradient
              </button>
              {shaderSupport && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isShaderMode}
                  disabled={Boolean(shaderSupport.disabledReason)}
                  title={shaderSupport.disabledReason}
                  onClick={() => shaderSupport.onSelectShaderMode()}
                  className={`h-[20px] flex-1 cursor-pointer rounded-[2px] text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    isShaderMode
                      ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Shader
                </button>
              )}
            </div>
          )}

          {/* ── 0a. Shader Picker View (Shader Mode only) ─────────────── */}
          {isShaderMode && activeShader && shaderSupport && (
            <div className="flex flex-col gap-2.5" data-shader-picker-view>
              {/* Curated Preset Gallery */}
              <div>
                <span className="mb-1.5 block font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                  Shader Presets
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {SHADER_GALLERY_PRESETS.map((entry) => {
                    const isSelected = activeShader.preset === entry.value.preset;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        aria-label={`Apply ${entry.name} shader`}
                        aria-pressed={isSelected}
                        onClick={() => {
                          const cloned = cloneShaderFillValue(entry.value);
                          if (cloned) shaderSupport.onShaderChange(cloned);
                          setActiveShaderColorIdx(null);
                          setShaderHexDraft(null);
                        }}
                        className={`relative h-11 w-full cursor-pointer overflow-hidden rounded-[4px] border text-left transition-all ${
                          isSelected
                            ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
                            : "border-[var(--inspector-control-border,var(--border))] hover:border-[var(--accent)]/60"
                        }`}
                        style={{ backgroundImage: shaderToFallbackCss(entry.value) }}
                      >
                        <span
                          aria-hidden
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-6"
                          style={{
                            background:
                              "linear-gradient(to top, rgba(8,9,14,0.82) 0%, rgba(8,9,14,0) 100%)",
                          }}
                        />
                        <span className="relative z-10 flex h-full items-end px-1.5 pb-1 text-[10px] font-medium leading-none text-[#F5F5F7]">
                          {entry.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="h-px bg-[var(--inspector-border,var(--border-subtle))]" />

              {/* Palette Strip */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                    Palette
                  </span>
                  <span className="font-mono text-[9px] text-[var(--text-muted)]">
                    {activeShader.colors.length} colors
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeShader.colors.map((swatch, idx) => {
                    const slot = idx as ShaderColorSlot;
                    const slotTokenId = activeShader.colorTokens?.[slot] ?? null;
                    const slotToken = slotTokenId ? (colorTokenById.get(slotTokenId) ?? null) : null;
                    const displayColor = slotToken?.resolvedValue ?? swatch;
                    const isSelected = activeShaderColorIdx === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        aria-label={`Shader palette color ${idx + 1}`}
                        aria-pressed={isSelected}
                        title={
                          slotToken
                            ? `${slotToken.name} (${displayColor})`
                            : `Color ${idx + 1}: ${displayColor}`
                        }
                        onClick={() => {
                          setActiveShaderColorIdx(isSelected ? null : idx);
                          setShaderHexDraft(null);
                        }}
                        className={`h-5 w-5 cursor-pointer rounded-full border transition-transform ${
                          isSelected
                            ? "scale-110 border-[var(--accent)] ring-2 ring-[var(--accent)]/40"
                            : "border-[var(--inspector-control-border,var(--border))] hover:scale-105"
                        }`}
                        style={{ backgroundColor: displayColor }}
                      />
                    );
                  })}
                </div>

                {activeShaderColorIdx !== null && activeShader.colors[activeShaderColorIdx] && (() => {
                  const selectedSlot = activeShaderColorIdx as ShaderColorSlot;
                  const selectedTokenId = activeShader.colorTokens?.[selectedSlot] ?? null;
                  const selectedDisplayColor =
                    (selectedTokenId ? colorTokenById.get(selectedTokenId)?.resolvedValue : undefined) ??
                    activeShader.colors[activeShaderColorIdx]!;
                  return (
                  <div className="mt-2 space-y-1.5 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] p-1.5">
                    <div className="flex items-center gap-1">
                      <span className="select-none font-mono text-[9.5px] text-[var(--text-muted)]">
                        C{activeShaderColorIdx + 1} #
                      </span>
                      <input
                        type="text"
                        aria-label={`Shader color ${activeShaderColorIdx + 1} hex`}
                        maxLength={6}
                        spellCheck={false}
                        value={
                          shaderHexDraft ??
                          (normalizeHexColor(selectedDisplayColor)?.slice(1) ??
                            selectedDisplayColor.replace(/^#/, ""))
                        }
                        onChange={(e) => {
                          const sanitized = e.target.value
                            .replace(/[^0-9a-fA-F]/g, "")
                            .slice(0, 6)
                            .toUpperCase();
                          setShaderHexDraft(sanitized);
                          const norm = normalizeHexColor(sanitized);
                          if (!norm) return;
                          const nextColors = activeShader.colors.map((c, i) =>
                            i === activeShaderColorIdx ? norm : c
                          );
                          const nextTokens = activeShader.colorTokens
                            ? { ...activeShader.colorTokens }
                            : undefined;
                          if (nextTokens) {
                            delete nextTokens[activeShaderColorIdx as ShaderColorSlot];
                          }
                          shaderSupport.onShaderChange({
                            ...activeShader,
                            colors: nextColors,
                            ...(nextTokens && Object.keys(nextTokens).length > 0
                              ? { colorTokens: nextTokens }
                              : { colorTokens: undefined }),
                          });
                        }}
                        onBlur={() => setShaderHexDraft(null)}
                        className="w-full min-w-0 bg-transparent font-mono text-[11px] uppercase tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {SHADER_QUICK_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          aria-label={`Set shader color ${activeShaderColorIdx + 1} to ${hex}`}
                          onClick={() => {
                            const nextColors = activeShader.colors.map((c, i) =>
                              i === activeShaderColorIdx ? hex : c
                            );
                            const nextTokens = activeShader.colorTokens
                              ? { ...activeShader.colorTokens }
                              : undefined;
                            if (nextTokens) {
                              delete nextTokens[activeShaderColorIdx as ShaderColorSlot];
                            }
                            setShaderHexDraft(null);
                            shaderSupport.onShaderChange({
                              ...activeShader,
                              colors: nextColors,
                              ...(nextTokens && Object.keys(nextTokens).length > 0
                                ? { colorTokens: nextTokens }
                                : { colorTokens: undefined }),
                            });
                          }}
                          className="h-4 w-full cursor-pointer rounded-[2px] border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-1 hover:ring-[var(--accent)]"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                  );
                })()}
              </div>

              <div className="h-px bg-[var(--inspector-border,var(--border-subtle))]" />

              {/* Quick Uniform Sliders */}
              <div className="space-y-1.5">
                <label className="grid grid-cols-[40px_minmax(0,1fr)_38px] items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-secondary)]">Speed</span>
                  <input
                    type="range"
                    aria-label="Popover shader speed"
                    min={0}
                    max={2.5}
                    step={0.05}
                    value={activeShader.speed}
                    onChange={(e) =>
                      shaderSupport.onShaderChange({
                        ...activeShader,
                        speed: Number(e.target.value),
                      })
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="text-right font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {activeShader.speed === 0 ? "0×" : `${activeShader.speed.toFixed(2)}×`}
                  </span>
                </label>

                <label className="grid grid-cols-[40px_minmax(0,1fr)_38px] items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-secondary)]">Scale</span>
                  <input
                    type="range"
                    aria-label="Popover shader scale"
                    min={0.25}
                    max={3.5}
                    step={0.05}
                    value={activeShader.scale}
                    onChange={(e) =>
                      shaderSupport.onShaderChange({
                        ...activeShader,
                        scale: Number(e.target.value),
                      })
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="text-right font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {activeShader.scale.toFixed(2)}×
                  </span>
                </label>

                <label className="grid grid-cols-[40px_minmax(0,1fr)_38px] items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-secondary)]">Warp</span>
                  <input
                    type="range"
                    aria-label="Popover shader warp"
                    min={0}
                    max={2.0}
                    step={0.05}
                    value={activeShader.distortion}
                    onChange={(e) =>
                      shaderSupport.onShaderChange({
                        ...activeShader,
                        distortion: Number(e.target.value),
                      })
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="text-right font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {activeShader.distortion.toFixed(2)}
                  </span>
                </label>

                <label className="grid grid-cols-[40px_minmax(0,1fr)_38px] items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-secondary)]">Grain</span>
                  <input
                    type="range"
                    aria-label="Popover shader grain"
                    min={0}
                    max={0.6}
                    step={0.01}
                    value={activeShader.grain ?? 0.06}
                    onChange={(e) =>
                      shaderSupport.onShaderChange({
                        ...activeShader,
                        grain: Number(e.target.value),
                      })
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="text-right font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {Math.round((activeShader.grain ?? 0.06) * 100)}%
                  </span>
                </label>
              </div>
            </div>
          )}

          {!isShaderMode && (
          <>
          {/* ── 0b. Gradient Controls (Type, Space, Ramp, Geometry, Stops) ─ */}
          {isGradientMode && activeGradient && (
            <div className="mb-2.5 flex flex-col gap-2">
              {/* Type + Color Space + Quick Actions */}
              <div className="flex items-center gap-1">
                <div className="flex h-[24px] flex-1 items-center gap-[2px] rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] p-[2px]">
                  {GRADIENT_TYPES.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      onClick={() => {
                        const patch: Partial<GradientValue> = { type: t.value };
                        if (t.value === "linear" && activeGradient.angle == null) {
                          patch.angle = 180;
                        } else if (t.value === "conic") {
                          if (activeGradient.angle == null) patch.angle = 0;
                          if (!activeGradient.position) patch.position = { x: 50, y: 50 };
                        } else if (t.value === "radial" && !activeGradient.position) {
                          patch.position = { x: 50, y: 50 };
                        }
                        updateGradientField(patch);
                      }}
                      className={`h-[18px] flex-1 cursor-pointer rounded-[2px] px-1 text-[10px] font-medium transition-colors ${
                        activeGradient.type === t.value
                          ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    updateGradientField({
                      interpolation:
                        activeGradient.interpolation === "oklch" ? "srgb" : "oklch",
                    })
                  }
                  aria-label="Toggle color interpolation space"
                  title={`Color space: ${activeGradient.interpolation === "oklch" ? "OKLCh" : "sRGB"} (click to toggle)`}
                  className={`flex h-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border px-1.5 font-mono text-[9px] font-medium tracking-tight transition-colors ${
                    activeGradient.interpolation === "oklch"
                      ? "border-[var(--accent)] bg-[var(--seg-active-bg)] text-[var(--text-primary)]"
                      : "border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {activeGradient.interpolation === "oklch" ? "OKLCh" : "sRGB"}
                </button>

                <button
                  type="button"
                  onClick={handleFlipStops}
                  aria-label="Flip gradient stops"
                  title="Flip stops"
                  className="flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                </button>

                <button
                  type="button"
                  onClick={handleRotate90}
                  disabled={activeGradient.type === "radial"}
                  aria-label="Rotate gradient 90 degrees"
                  title={
                    activeGradient.type === "radial"
                      ? "Rotation applies to linear and conic gradients"
                      : "Rotate +90°"
                  }
                  className="flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <RotateCw className="h-3 w-3" />
                </button>
              </div>

              {/* Interactive Draggable Gradient Stop Ramp */}
              <div className="px-[6px] py-[2px] select-none">
                <div
                  ref={rampRef}
                  data-gradient-ramp
                  onMouseDown={handleRampMouseDown}
                  title="Click track to add stop; drag handles to reposition"
                  className="relative h-5 w-full cursor-copy rounded-[4px] border border-[var(--inspector-control-border,var(--border))]"
                  style={{
                    backgroundImage: CHECKER_BG,
                    backgroundSize: "8px 8px",
                  }}
                >
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-[3px]"
                    style={{ backgroundImage: rampBackground }}
                  />
                  {activeStops.map((stop, idx) => {
                    const isSelected = idx === clampedStopIndex;
                    return (
                      <button
                        key={idx}
                        type="button"
                        aria-label={`Gradient stop ${idx + 1}`}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectStop(idx)}
                        onMouseDown={(event) => {
                          event.stopPropagation();
                          handleSelectStop(idx);
                          draggingStopRef.current = idx;
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                            event.preventDefault();
                            const step = event.shiftKey ? 10 : 1;
                            const delta = event.key === "ArrowLeft" ? -step : step;
                            if (idx !== clampedStopIndex) {
                              handleSelectStop(idx);
                            }
                            updateStopPosition(idx, stop.position + delta);
                          } else if (
                            (event.key === "Backspace" || event.key === "Delete") &&
                            activeStops.length > 2
                          ) {
                            event.preventDefault();
                            handleRemoveStop(idx);
                          }
                        }}
                        style={{
                          left: `${Math.max(0, Math.min(100, stop.position))}%`,
                          zIndex: isSelected ? 20 : 10 + idx,
                          boxShadow: isSelected
                            ? "0 0 0 2px var(--accent, #4B57DB), 0 1px 4px rgba(0,0,0,0.45)"
                            : "0 0 0 1px rgba(0,0,0,0.45), 0 1px 2px rgba(0,0,0,0.25)",
                        }}
                        className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-grab overflow-hidden rounded-full border-2 border-white active:cursor-grabbing ${
                          isSelected ? "scale-110" : "hover:scale-105"
                        }`}
                      >
                        <span
                          aria-hidden
                          className="absolute inset-0"
                          style={{ backgroundImage: CHECKER_BG, backgroundSize: "4px 4px" }}
                        />
                        <span
                          aria-hidden
                          className="absolute inset-0"
                          style={{ backgroundColor: stop.color }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Geometry Row (Angle / X / Y) */}
              <div className="flex items-center gap-1.5">
                {(activeGradient.type === "linear" || activeGradient.type === "conic") && (
                  <label className="flex h-[24px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-1.5 transition-colors focus-within:border-[var(--accent)]">
                    <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                      {activeGradient.type === "conic" ? "A" : "Angle"}
                    </span>
                    <input
                      type="number"
                      aria-label="Gradient angle"
                      value={activeGradient.angle ?? (activeGradient.type === "conic" ? 0 : 180)}
                      onChange={(event) => {
                        const raw = Number(event.target.value);
                        if (!Number.isFinite(raw)) return;
                        updateGradientField({ angle: ((raw % 360) + 360) % 360 });
                      }}
                      className="w-full min-w-0 bg-transparent text-right font-mono text-[11px] tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                      °
                    </span>
                  </label>
                )}

                {(activeGradient.type === "radial" || activeGradient.type === "conic") && (
                  <>
                    <label className="flex h-[24px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-1.5 transition-colors focus-within:border-[var(--accent)]">
                      <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                        X
                      </span>
                      <input
                        type="number"
                        aria-label="Gradient center X"
                        min={0}
                        max={100}
                        value={activeGradient.position?.x ?? 50}
                        onChange={(event) => {
                          const x = Math.max(0, Math.min(100, Number(event.target.value) || 0));
                          updateGradientField({
                            position: { x, y: activeGradient.position?.y ?? 50 },
                          });
                        }}
                        className="w-full min-w-0 bg-transparent text-right font-mono text-[11px] tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                        %
                      </span>
                    </label>
                    <label className="flex h-[24px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-1.5 transition-colors focus-within:border-[var(--accent)]">
                      <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                        Y
                      </span>
                      <input
                        type="number"
                        aria-label="Gradient center Y"
                        min={0}
                        max={100}
                        value={activeGradient.position?.y ?? 50}
                        onChange={(event) => {
                          const y = Math.max(0, Math.min(100, Number(event.target.value) || 0));
                          updateGradientField({
                            position: { x: activeGradient.position?.x ?? 50, y },
                          });
                        }}
                        className="w-full min-w-0 bg-transparent text-right font-mono text-[11px] tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                        %
                      </span>
                    </label>
                  </>
                )}
              </div>

              {/* Selected Stop Bar (Stop Chips + Position % + Add/Remove) */}
              <div className="flex items-center gap-1">
                <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5">
                  {activeStops.map((stop, idx) => {
                    const isSelected = idx === clampedStopIndex;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSelectStop(idx)}
                        aria-label={`Select stop ${idx + 1}`}
                        title={`Stop ${idx + 1} (${stop.position}%)`}
                        className={`relative h-4 w-4 shrink-0 cursor-pointer overflow-hidden rounded-[3px] border transition-transform ${
                          isSelected
                            ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
                            : "border-[var(--inspector-control-border,var(--border))] opacity-80 hover:opacity-100"
                        }`}
                      >
                        <span
                          aria-hidden
                          className="absolute inset-0"
                          style={{ backgroundImage: CHECKER_BG, backgroundSize: "4px 4px" }}
                        />
                        <span
                          aria-hidden
                          className="absolute inset-0"
                          style={{ backgroundColor: stop.color }}
                        />
                      </button>
                    );
                  })}
                </div>

                <label className="flex h-[24px] w-[56px] shrink-0 items-center gap-0.5 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-1.5 transition-colors focus-within:border-[var(--accent)]">
                  <input
                    type="number"
                    aria-label="Selected stop position"
                    min={0}
                    max={100}
                    value={selectedStop?.position ?? 0}
                    onChange={(event) =>
                      updateSelectedStopPosition(Number(event.target.value))
                    }
                    className="w-full min-w-0 bg-transparent text-right font-mono text-[11px] tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">
                    %
                  </span>
                </label>

                <button
                  type="button"
                  onClick={handleAddStop}
                  disabled={activeStops.length >= 8}
                  aria-label="Add gradient stop"
                  title={activeStops.length >= 8 ? "Maximum 8 stops" : "Add stop"}
                  className="flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                </button>

                <button
                  type="button"
                  onClick={() => handleRemoveStop(clampedStopIndex)}
                  disabled={activeStops.length <= 2}
                  aria-label="Remove selected gradient stop"
                  title={activeStops.length <= 2 ? "Minimum 2 stops required" : "Remove stop"}
                  className="flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--text-muted)] transition-colors hover:text-[var(--destructive)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>

              <div className="h-px bg-[var(--inspector-border,var(--border-subtle))]" />
            </div>
          )}

          {/* ── 1. Saturation x Brightness Gradient ─────────────────── */}
          <div
            className="relative w-full select-none"
            style={{
              height: GRADIENT_HEIGHT,
            }}
          >
            <canvas
              ref={gradientRef}
              width={GRADIENT_WIDTH}
              height={GRADIENT_HEIGHT}
              className="h-full w-full cursor-crosshair rounded-[4px] ring-1 ring-inset ring-black/10"
              onMouseDown={(e) => {
                dragTargetRef.current = "gradient";
                pickAt(e.clientX, e.clientY);
              }}
            />
            {/* Indicator dot */}
            <div
              className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
              style={{
                left: `${sat * 100}%`,
                top: `${(1 - bri) * 100}%`,
                boxShadow:
                  "0 0 0 1px rgba(0,0,0,0.6), 0 2px 6px rgba(0,0,0,0.4)",
              }}
            />
          </div>

          {/* ── 2. Hue Slider ───────────────────────────────────────── */}
          <div className="relative mt-2.5 select-none" style={{ height: SLIDER_HEIGHT }}>
            <canvas
              ref={hueRef}
              width={GRADIENT_WIDTH}
              height={SLIDER_HEIGHT}
              className="h-full w-full cursor-pointer rounded-full ring-1 ring-inset ring-black/10"
              onMouseDown={(e) => {
                dragTargetRef.current = "hue";
                pickAt(e.clientX, e.clientY);
              }}
            />
            {/* Hue thumb */}
            <div
              className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
              style={{
                left: `${(hue / 360) * 100}%`,
                boxShadow:
                  "0 0 0 1px rgba(0,0,0,0.4), 0 1px 4px rgba(0,0,0,0.3)",
              }}
            />
          </div>

          {/* ── 3. Opacity Slider ───────────────────────────────────── */}
          <div className="relative mt-2 select-none" style={{ height: SLIDER_HEIGHT }}>
            <canvas
              ref={opacityRef}
              width={GRADIENT_WIDTH}
              height={SLIDER_HEIGHT}
              className="h-full w-full cursor-pointer rounded-full ring-1 ring-inset ring-black/10"
              onMouseDown={(e) => {
                dragTargetRef.current = "opacity";
                pickAt(e.clientX, e.clientY);
              }}
            />
            {/* Opacity thumb */}
            <div
              className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
              style={{
                left: `${opacity}%`,
                boxShadow:
                  "0 0 0 1px rgba(0,0,0,0.4), 0 1px 4px rgba(0,0,0,0.3)",
              }}
            />
          </div>

          {/* ── 4. Hex Input + Opacity Display ──────────────────────── */}
          <div className="mt-2.5 flex items-center gap-1.5">
            <div className="flex h-[26px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-2 transition-colors focus-within:border-[var(--accent)]">
              <span className="select-none font-mono text-[10px] text-[var(--text-muted)]">HEX</span>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">#</span>
              <input
                type="text"
                data-focus-within-input
                value={hexDraft ?? currentHex.slice(1)}
                aria-label="Hex color"
                onChange={(e) => onHexInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (hexDraft !== null) {
                      if (normalizeHexColor(hexDraft)) applySwatchColor(hexDraft);
                      setHexDraft(null);
                    }
                  }
                }}
                onBlur={() => setHexDraft(null)}
                maxLength={6}
                spellCheck={false}
                className="w-full bg-transparent text-[11px] font-mono tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none placeholder:text-[var(--text-placeholder)]"
              />
            </div>
            <div className="flex h-[26px] w-[62px] items-center gap-0.5 rounded-[4px] border border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] px-2 transition-colors focus-within:border-[var(--accent)]">
              <input
                type="text"
                inputMode="numeric"
                data-focus-within-input
                aria-label="Opacity percentage"
                value={opacityDraft ?? String(opacity)}
                onChange={(event) => {
                  const digits = event.target.value.replace(/[^0-9]/g, "").slice(0, 3);
                  setOpacityDraft(digits);
                  if (digits !== "") selectColor({ opacity: Math.min(100, Number(digits)) }, true);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setOpacityDraft(null);
                  }
                }}
                onBlur={() => setOpacityDraft(null)}
                className="w-full bg-transparent text-right text-[11px] font-mono tabular-nums text-[var(--inspector-control-text,var(--text-primary))] outline-none"
              />
              <span className="select-none font-mono text-[11px] text-[var(--text-muted)]">%</span>
            </div>
          </div>

          {/* ── 5a. Gradient Presets (Gradient Mode only) ────────────── */}
          {isGradientMode && (
            <>
              <div className="my-2 h-px bg-[var(--inspector-border,var(--border-subtle))]" />
              <div>
                <span className="mb-1.5 block font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                  Gradient Presets
                </span>
                <div className="grid grid-cols-6 gap-1.5">
                  {GRADIENT_PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      title={preset.name}
                      aria-label={`Apply ${preset.name} gradient`}
                      onClick={() => applyGradientPreset(preset.gradient)}
                      className="h-5 w-full cursor-pointer rounded-[4px] border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-2 hover:ring-[var(--accent)]/40"
                      style={{ backgroundImage: gradientToCss(preset.gradient) }}
                    />
                  ))}
                </div>
              </div>
            </>
          )}

          {/* ── 5b. Document Colors ──────────────────────────────────── */}
          {documentSwatches.length > 0 && (
            <>
              <div className="my-2 h-px bg-[var(--inspector-border,var(--border-subtle))]" />
              <div>
                <span className="mb-1.5 block font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                  Document Colors
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {documentSwatches.map((swatchColor) => (
                    <button
                      key={swatchColor}
                      type="button"
                      className="h-5 w-5 cursor-pointer rounded-full border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-2 hover:ring-[var(--accent)]/40"
                      style={{ backgroundColor: swatchColor }}
                      onClick={() => applySwatchColor(swatchColor)}
                      aria-label={`Select ${swatchColor}`}
                    />
                  ))}
                </div>
              </div>
            </>
          )}

          {/* ── 5c. Design Tokens (Solid Mode only) ─────────────────── */}
          {!isGradientMode && colorTokens && colorTokens.length > 0 && onBindToken && (
            <>
              <div className="my-2 h-px bg-[var(--inspector-border,var(--border-subtle))]" />
              <div data-color-picker-tokens>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                    Tokens
                  </span>
                  {boundTokenId && (
                    <button
                      type="button"
                      onClick={() => onBindToken(null)}
                      className="cursor-pointer font-mono text-[9px] uppercase tracking-[0.12em] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
                    >
                      Detach
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {colorTokens.map((token) => {
                    const isActive = token.id === boundTokenId;
                    return (
                      <button
                        key={token.id}
                        type="button"
                        data-color-token={token.id}
                        aria-pressed={isActive}
                        title={`${token.name} (${token.cssVar}: ${token.resolvedValue})`}
                        onClick={() => {
                          if (isActive) {
                            onBindToken(null);
                          } else {
                            onBindToken(token.id);
                            syncControlsToValue(token.resolvedValue);
                          }
                        }}
                        className={`flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-[4px] border px-1.5 text-[11px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] ${
                          isActive
                            ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                            : "border-[var(--inspector-control-border,var(--border))] bg-[var(--inspector-control-bg,var(--bg-input))] text-[var(--inspector-control-text,var(--text-primary))] hover:border-[var(--accent)]/60"
                        }`}
                      >
                        <span
                          aria-hidden
                          className="h-[10px] w-[10px] shrink-0 rounded-[2px] border border-[var(--inspector-control-border,var(--border))]"
                          style={{ backgroundColor: token.resolvedValue }}
                        />
                        <span className="truncate">{token.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* ── 6. Default Colors ──────────────────────────────────── */}
          <div className="my-2 h-px bg-[var(--inspector-border,var(--border-subtle))]" />
          <div>
            <span className="mb-1.5 block font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
              Defaults
            </span>
            <div className="grid grid-cols-6 gap-1.5">
              {DEFAULT_COLORS.map((swatchColor) => (
                <button
                  key={swatchColor}
                  type="button"
                  className="h-5 w-5 cursor-pointer rounded-[2px] border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-2 hover:ring-[var(--accent)]/40"
                  style={{ backgroundColor: swatchColor }}
                  onClick={() => applySwatchColor(swatchColor)}
                  aria-label={`Select ${swatchColor}`}
                />
              ))}
            </div>
          </div>
          </>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    portalTarget
  );
}
