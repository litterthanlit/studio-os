"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { STUDIO_INSPECTOR_ROOT_PROPS, STUDIO_INSPECTOR_SELECTOR } from "../hooks/canvas-keyboard-scope";
import { AnimatePresence, motion } from "framer-motion";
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

const POPOVER_WIDTH = 240;
const VIEWPORT_PADDING = 8;
const GRADIENT_WIDTH = 216;
const GRADIENT_HEIGHT = 160;
const SLIDER_HEIGHT = 14;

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

// ─── Gradient Drawing ────────────────────────────────────────────────────────

function drawSaturationBrightness(
  canvas: HTMLCanvasElement,
  hue: number
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;

  // Base hue color
  const hueColor = hsvToHex(hue, 1, 1);

  // White → hue (left to right)
  const gH = ctx.createLinearGradient(0, 0, width, 0);
  gH.addColorStop(0, "#FFFFFF");
  gH.addColorStop(1, hueColor);
  ctx.fillStyle = gH;
  ctx.fillRect(0, 0, width, height);

  // Transparent → black (top to bottom)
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

  // Checkerboard pattern
  const checkSize = 4;
  for (let y = 0; y < height; y += checkSize) {
    for (let x = 0; x < width; x += checkSize) {
      const isLight =
        (Math.floor(x / checkSize) + Math.floor(y / checkSize)) % 2 === 0;
      ctx.fillStyle = isLight ? "#FFFFFF" : "#CCCCCC";
      ctx.fillRect(x, y, checkSize, checkSize);
    }
  }

  // Gradient from transparent → current color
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

type ColorPickerPopoverProps = {
  open: boolean;
  value: string;
  anchorEl: HTMLElement | null;
  documentColors?: string[];
  onSelect: (color: string) => void;
  onClose: () => void;
};

// ─── Component ───────────────────────────────────────────────────────────────

export function ColorPickerPopover({
  open,
  value,
  anchorEl,
  documentColors = [],
  onSelect,
  onClose,
}: ColorPickerPopoverProps) {
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const gradientRef = React.useRef<HTMLCanvasElement>(null);
  const hueRef = React.useRef<HTMLCanvasElement>(null);
  const opacityRef = React.useRef<HTMLCanvasElement>(null);

  const [mounted, setMounted] = React.useState(false);
  const [position, setPosition] = React.useState<{
    top: number;
    left: number;
  } | null>(null);

  const [color, setColor] = React.useState(() => readPickerColor(value));
  const colorRef = React.useRef(color);
  const lastOutputRef = React.useRef(value);
  const { h: hue, s: sat, v: bri, opacity } = color;
  const [opacityDraft, setOpacityDraft] = React.useState<string | null>(null);
  const [hexDraft, setHexDraft] = React.useState<string | null>(null);
  const onSelectRef = React.useRef(onSelect);
  onSelectRef.current = onSelect;

  const updateColor = React.useCallback((next: PickerColor) => {
    colorRef.current = next;
    setColor(next);
  }, []);

  const currentHex = React.useMemo(() => hsvToHex(hue, sat, bri), [hue, sat, bri]);
  const selectColor = React.useCallback((patch: Partial<PickerColor>, explicit = false) => {
    const previous = colorRef.current;
    const next = { ...previous, ...patch };
    updateColor(next);
    const before = formatPaint(hsvToHex(previous.h, previous.s, previous.v), previous.opacity / 100);
    const after = formatPaint(hsvToHex(next.h, next.s, next.v), next.opacity / 100);
    if (after !== lastOutputRef.current && (explicit || before !== after)) {
      lastOutputRef.current = after;
      onSelectRef.current(after);
    }
  }, [updateColor]);

  // ── Mount ──────────────────────────────────────────────────────────────
  React.useEffect(() => {
    setMounted(true);
  }, []);

  // Opening only loads the controls. Swatches, fields and sliders emit intentional changes.
  const wasOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      updateColor(readPickerColor(value));
      lastOutputRef.current = value;
      setHexDraft(null);
      setOpacityDraft(null);
    }
    wasOpenRef.current = open;
  }, [open, updateColor, value]);

  // ── Draw gradient canvas ───────────────────────────────────────────────
  React.useEffect(() => {
    if (!gradientRef.current || !open) return;
    drawSaturationBrightness(gradientRef.current, hue);
  }, [hue, open]);

  // ── Draw hue strip ────────────────────────────────────────────────────
  React.useEffect(() => {
    if (!hueRef.current || !open) return;
    drawHueStrip(hueRef.current);
  }, [open]);

  // ── Draw opacity strip ─────────────────────────────────────────────────
  React.useEffect(() => {
    if (!opacityRef.current || !open) return;
    drawOpacityStrip(opacityRef.current, currentHex);
  }, [currentHex, open]);

  // ── Document colors ────────────────────────────────────────────────────
  const documentSwatches = React.useMemo(
    () => dedupeColors(documentColors).slice(0, 8),
    [documentColors]
  );

  // ── Positioning ────────────────────────────────────────────────────────
  const updatePosition = React.useCallback(() => {
    if (!open || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popoverWidth = popoverRef.current?.offsetWidth ?? POPOVER_WIDTH;
    const popoverHeight = popoverRef.current?.offsetHeight ?? 400;

    let left = anchorRect.left;
    left = Math.min(
      Math.max(VIEWPORT_PADDING, left),
      window.innerWidth - popoverWidth - VIEWPORT_PADDING
    );

    let top = anchorRect.bottom + 8;
    if (top + popoverHeight > window.innerHeight - VIEWPORT_PADDING) {
      top = anchorRect.top - popoverHeight - 8;
    }
    top = Math.min(
      Math.max(VIEWPORT_PADDING, top),
      window.innerHeight - popoverHeight - VIEWPORT_PADDING
    );

    setPosition({ top, left });
  }, [anchorEl, open]);

  React.useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition, documentSwatches.length]);

  React.useEffect(() => {
    if (!open) return;
    const handler = () => updatePosition();
    window.addEventListener("resize", handler);
    window.addEventListener("scroll", handler, true);
    return () => {
      window.removeEventListener("resize", handler);
      window.removeEventListener("scroll", handler, true);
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

  const dragTargetRef = React.useRef<"gradient" | "hue" | "opacity" | null>(null);
  const pickAt = React.useCallback((clientX: number, clientY: number) => {
    const target = dragTargetRef.current;
    if (!target) return;
    const canvas = target === "gradient" ? gradientRef.current : target === "hue" ? hueRef.current : opacityRef.current;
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
  }, [selectColor]);

  React.useEffect(() => {
    if (!open) return;
    const onMove = (event: MouseEvent) => pickAt(event.clientX, event.clientY);
    const onUp = () => {
      dragTargetRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      dragTargetRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [open, pickAt]);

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
  function applySwatchColor(color: string) {
    const normalized = normalizeHexColor(color);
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

  return createPortal(
    <AnimatePresence>
      {open && anchorEl ? (
        <motion.div
          ref={popoverRef}
          {...inspectorScopeProps}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          style={{
            position: "fixed",
            top: position?.top ?? VIEWPORT_PADDING,
            left: position?.left ?? VIEWPORT_PADDING,
            width: POPOVER_WIDTH,
            boxShadow: "var(--float-shadow, var(--shadow-lg))",
          }}
          className="z-[100] rounded-[6px] border border-[var(--border-control,var(--border))] bg-[var(--card-bg)] p-3 text-[var(--text-primary)]"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* ── 1. Saturation x Brightness Gradient ─────────────────── */}
          <div
            className="relative select-none"
            style={{
              width: GRADIENT_WIDTH,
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
                left: sat * GRADIENT_WIDTH,
                top: (1 - bri) * GRADIENT_HEIGHT,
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

          {/* ── 5. Document Colors ──────────────────────────────────── */}
          {documentSwatches.length > 0 && (
            <>
              <div className="my-2 h-px bg-[var(--inspector-border,var(--border-subtle))]" />
              <div>
                <span className="mb-1.5 block font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                  Document Colors
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {documentSwatches.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="h-5 w-5 cursor-pointer rounded-full border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-2 hover:ring-[var(--accent)]/40"
                      style={{ backgroundColor: color }}
                      onClick={() => applySwatchColor(color)}
                      aria-label={`Select ${color}`}
                    />
                  ))}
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
              {DEFAULT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="h-5 w-5 cursor-pointer rounded-[2px] border border-[var(--inspector-control-border,var(--border))] transition-shadow hover:ring-2 hover:ring-[var(--accent)]/40"
                  style={{ backgroundColor: color }}
                  onClick={() => applySwatchColor(color)}
                  aria-label={`Select ${color}`}
                />
              ))}
            </div>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    portalTarget
  );
}
