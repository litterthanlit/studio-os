"use client";

import * as React from "react";
import { Plus, RefreshCw, RotateCcw, X } from "lucide-react";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import {
  DEFAULT_CUSTOM_GLSL,
  getShaderFragmentSource,
  resolveShaderColors,
  type ShaderColorSlot,
  type ShaderFillValue,
  type ShaderPresetId,
} from "@/lib/canvas/shader-utils";
import {
  ColorPickerPopover,
  type ColorPickerTokenOption,
} from "../ColorPickerPopover";

export type ShaderEditorProps = {
  shader: ShaderFillValue;
  onChange: (next: ShaderFillValue) => void;
  onCommit?: (next: ShaderFillValue) => void;
  variableStore?: DesignVariableStore;
  colorTokens?: ColorPickerTokenOption[];
  documentColors?: string[];
  disabled?: boolean;
};

const CHECKER_BG =
  "repeating-conic-gradient(var(--inspector-border, #d4d4d4) 0% 25%, transparent 0% 50%)";

const PRESET_PILLS: readonly { id: ShaderPresetId; label: string }[] = [
  { id: "mesh", label: "Mesh" },
  { id: "aurora", label: "Aurora" },
  { id: "warp", label: "Liquid" },
  { id: "grain", label: "Grain" },
  { id: "dots", label: "Dots" },
  { id: "custom", label: "Custom" },
];

const EXTRA_PALETTE_CANDIDATES = [
  "#38BDF8",
  "#818CF8",
  "#2DD4BF",
  "#F472B6",
  "#4B57DB",
  "#A78BFA",
];

// Cached 1x1 offscreen WebGL1 context for lightweight custom GLSL syntax validation.
let cachedCheckGl: WebGLRenderingContext | null | undefined;

function getCheckWebGLContext(): WebGLRenderingContext | null {
  if (cachedCheckGl !== undefined) {
    if (cachedCheckGl === null) return null;
    if (typeof cachedCheckGl.isContextLost !== "function" || !cachedCheckGl.isContextLost()) {
      return cachedCheckGl;
    }
    cachedCheckGl = undefined;
  }
  if (typeof document === "undefined") {
    cachedCheckGl = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const gl =
      (canvas.getContext?.("webgl") as WebGLRenderingContext | null) ??
      (canvas.getContext?.("experimental-webgl") as WebGLRenderingContext | null) ??
      null;
    cachedCheckGl =
      gl &&
      typeof gl.createShader === "function" &&
      (typeof gl.isContextLost !== "function" || !gl.isContextLost())
        ? gl
        : null;
  } catch {
    cachedCheckGl = null;
  }
  return cachedCheckGl;
}

type GlslCheckResult = { ok: true } | { ok: false; error: string } | null;

function checkGlslCompile(source: string): GlslCheckResult {
  const gl = getCheckWebGLContext();
  if (!gl) return null;
  try {
    const fullSource = getShaderFragmentSource({
      preset: "custom",
      colors: ["#000000", "#FFFFFF"],
      speed: 0,
      scale: 1,
      distortion: 0,
      fragmentSource: source,
    });
    const frag = gl.createShader(gl.FRAGMENT_SHADER);
    if (!frag) return null;
    gl.shaderSource(frag, fullSource);
    gl.compileShader(frag);
    const compiled = Boolean(gl.getShaderParameter(frag, gl.COMPILE_STATUS));
    if (compiled) {
      gl.deleteShader(frag);
      return { ok: true };
    }
    const rawLog = (gl.getShaderInfoLog(frag) ?? "").replace(/\u0000/g, "").trim();
    gl.deleteShader(frag);
    const firstLine =
      rawLog
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? "GLSL compilation error";
    return { ok: false, error: firstLine };
  } catch {
    return null;
  }
}

function cleanColorTokens(
  tokens: Partial<Record<ShaderColorSlot, string>> | undefined,
): Partial<Record<ShaderColorSlot, string>> | undefined {
  if (!tokens) return undefined;
  const entries = Object.entries(tokens).filter(
    ([, val]) => typeof val === "string" && val.length > 0,
  );
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries) as Partial<Record<ShaderColorSlot, string>>;
}

function normalizeAngle(raw: number | undefined): number {
  const val = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  return ((Math.round(val) % 360) + 360) % 360;
}

function pickNextSeed(currentSeed: number): number {
  const next = Math.floor(Math.random() * 1000);
  return next === currentSeed ? (next + 137) % 1000 : next;
}

export function ShaderEditor({
  shader,
  onChange,
  onCommit,
  variableStore,
  colorTokens,
  documentColors = [],
  disabled = false,
}: ShaderEditorProps) {
  const [openSlot, setOpenSlot] = React.useState<number | null>(null);
  const [anchorEl, setAnchorEl] = React.useState<HTMLButtonElement | null>(null);

  const shaderRef = React.useRef(shader);
  React.useLayoutEffect(() => {
    shaderRef.current = shader;
  });

  const resolvedColors = React.useMemo(
    () => resolveShaderColors(shader, variableStore),
    [shader, variableStore],
  );

  const colors = React.useMemo(() => {
    const raw = Array.isArray(shader.colors) ? shader.colors.slice(0, 4) : [];
    return raw.length >= 2 ? raw : resolvedColors;
  }, [shader.colors, resolvedColors]);

  const tokenById = React.useMemo(() => {
    const map = new Map<string, ColorPickerTokenOption>();
    if (colorTokens) {
      for (const token of colorTokens) map.set(token.id, token);
    }
    return map;
  }, [colorTokens]);

  const speed = typeof shader.speed === "number" && Number.isFinite(shader.speed) ? shader.speed : 0.55;
  const scale = typeof shader.scale === "number" && Number.isFinite(shader.scale) ? shader.scale : 1.0;
  const distortion =
    typeof shader.distortion === "number" && Number.isFinite(shader.distortion)
      ? shader.distortion
      : 0.7;
  const grain = typeof shader.grain === "number" && Number.isFinite(shader.grain) ? shader.grain : 0.06;
  const angle = normalizeAngle(shader.angle);
  const customSource = shader.fragmentSource ?? DEFAULT_CUSTOM_GLSL;

  const glslCheck = React.useMemo<GlslCheckResult>(() => {
    if (shader.preset !== "custom") return null;
    return checkGlslCompile(customSource);
  }, [shader.preset, customSource]);

  const emitChange = (next: ShaderFillValue, commit = false) => {
    if (disabled) return;
    shaderRef.current = next;
    onChange(next);
    if (commit) onCommit?.(next);
  };

  const handlePresetChange = (preset: ShaderPresetId) => {
    if (disabled || shader.preset === preset) return;
    const next: ShaderFillValue = {
      ...shader,
      preset,
      ...(preset === "custom"
        ? { fragmentSource: shader.fragmentSource?.trim() ? shader.fragmentSource : DEFAULT_CUSTOM_GLSL }
        : {}),
    };
    emitChange(next, true);
  };

  const handleColorChange = (index: number, nextColor: string) => {
    const current = shaderRef.current;
    const baseColors =
      Array.isArray(current.colors) && current.colors.length >= 2
        ? [...current.colors]
        : [...resolvedColors];
    baseColors[index] = nextColor;

    const slot = index as ShaderColorSlot;
    let nextTokens = current.colorTokens;
    if (nextTokens && nextTokens[slot]) {
      const copy = { ...nextTokens };
      delete copy[slot];
      nextTokens = cleanColorTokens(copy);
    }

    const next: ShaderFillValue = {
      ...current,
      colors: baseColors,
      colorTokens: nextTokens,
    };
    if (!next.colorTokens) delete next.colorTokens;
    emitChange(next, false);
  };

  const handleBindColorToken = (index: number, tokenId: string | null) => {
    const current = shaderRef.current;
    const slot = index as ShaderColorSlot;
    const baseColors =
      Array.isArray(current.colors) && current.colors.length >= 2
        ? [...current.colors]
        : [...resolvedColors];

    const copy: Partial<Record<ShaderColorSlot, string>> = { ...(current.colorTokens ?? {}) };
    if (tokenId === null) {
      delete copy[slot];
    } else {
      copy[slot] = tokenId;
      const matched = tokenById.get(tokenId);
      if (matched?.resolvedValue) {
        baseColors[index] = matched.resolvedValue;
      }
    }

    const cleaned = cleanColorTokens(copy);
    const next: ShaderFillValue = {
      ...current,
      colors: baseColors,
      ...(cleaned ? { colorTokens: cleaned } : {}),
    };
    if (!cleaned) delete next.colorTokens;
    emitChange(next, tokenId !== null);
  };

  const handleAddColor = () => {
    if (disabled || colors.length >= 4) return;
    const lowerSet = new Set(colors.map((c) => c.trim().toLowerCase()));
    const nextHex =
      EXTRA_PALETTE_CANDIDATES.find((candidate) => !lowerSet.has(candidate.toLowerCase())) ??
      "#4B57DB";
    emitChange({ ...shader, colors: [...colors, nextHex] }, true);
  };

  const handleRemoveColor = (index: number) => {
    if (disabled || colors.length <= 2) return;
    const nextColors = colors.filter((_, i) => i !== index);
    let nextTokens: Partial<Record<ShaderColorSlot, string>> | undefined;
    if (shader.colorTokens) {
      const shifted: Partial<Record<ShaderColorSlot, string>> = {};
      for (const slot of [0, 1, 2, 3] as const) {
        const tok = shader.colorTokens[slot];
        if (!tok || slot === index) continue;
        const target = (slot > index ? slot - 1 : slot) as ShaderColorSlot;
        shifted[target] = tok;
      }
      nextTokens = cleanColorTokens(shifted);
    }

    if (openSlot === index) {
      setOpenSlot(null);
      setAnchorEl(null);
    } else if (openSlot !== null && openSlot > index) {
      setOpenSlot(openSlot - 1);
    }

    const next: ShaderFillValue = {
      ...shader,
      colors: nextColors,
      ...(nextTokens ? { colorTokens: nextTokens } : {}),
    };
    if (!nextTokens) delete next.colorTokens;
    emitChange(next, true);
  };

  const handleRandomizeSeed = () => {
    if (disabled) return;
    const currentSeed = Math.round(shader.seed ?? 0);
    emitChange({ ...shader, seed: pickNextSeed(currentSeed) }, true);
  };

  return (
    <div className="space-y-2.5 pt-2" data-shader-editor>
      {/* 1. Preset selector (2 rows x 3 cols) */}
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Shader preset">
        {PRESET_PILLS.map((pill) => {
          const isActive = shader.preset === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              disabled={disabled}
              aria-pressed={isActive}
              onClick={() => handlePresetChange(pill.id)}
              className={`h-[26px] cursor-pointer rounded-[4px] border px-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                isActive
                  ? "border-[var(--accent)]/40 bg-[var(--accent)]/15 text-[var(--accent)]"
                  : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      {/* 2. Palette colors (2-4 stops, with Live Design Variable token binding) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--text-muted)]">
            Palette
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {colors.length}/4
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {colors.map((rawColor, index) => {
            const slot = index as ShaderColorSlot;
            const boundTokenId = shader.colorTokens?.[slot] ?? null;
            const boundToken = boundTokenId ? (tokenById.get(boundTokenId) ?? null) : null;
            const displayColor =
              boundToken?.resolvedValue ?? resolvedColors[index] ?? rawColor;

            return (
              <div
                key={index}
                className={`group relative flex h-[26px] items-center gap-1 rounded-[4px] border px-1 transition-colors ${
                  boundToken
                    ? "border-[var(--accent)]/40 bg-[var(--accent)]/10"
                    : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)]"
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Pick shader color ${index + 1}`}
                  title={
                    boundToken
                      ? `${boundToken.name} (${displayColor})`
                      : `Color ${index + 1}: ${displayColor}`
                  }
                  onClick={(event) => {
                    const nextSlot = openSlot === index ? null : index;
                    setOpenSlot(nextSlot);
                    setAnchorEl(nextSlot === null ? null : event.currentTarget);
                  }}
                  className="relative flex h-[16px] w-[16px] shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[3px] border border-[var(--inspector-control-border)] disabled:cursor-not-allowed"
                >
                  <span
                    aria-hidden
                    className="absolute inset-0"
                    style={{ backgroundImage: CHECKER_BG, backgroundSize: "6px 6px" }}
                  />
                  <span
                    aria-hidden
                    className="absolute inset-0"
                    style={{ backgroundColor: displayColor }}
                  />
                </button>

                {boundToken && (
                  <span
                    className="max-w-[54px] truncate text-[10px] font-medium text-[var(--accent)]"
                    title={boundToken.cssVar}
                  >
                    {boundToken.name}
                  </span>
                )}

                {colors.length > 2 && !disabled && (
                  <button
                    type="button"
                    aria-label={`Remove shader color ${index + 1}`}
                    title="Remove color"
                    onClick={() => handleRemoveColor(index)}
                    className="flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}

                <ColorPickerPopover
                  open={openSlot === index}
                  value={displayColor}
                  anchorEl={openSlot === index ? anchorEl : null}
                  documentColors={documentColors}
                  colorTokens={colorTokens}
                  boundTokenId={boundToken?.id ?? null}
                  onBindToken={
                    colorTokens && colorTokens.length > 0
                      ? (id) => handleBindColorToken(index, id)
                      : undefined
                  }
                  onSelect={(nextColor) => handleColorChange(index, nextColor)}
                  onClose={() => {
                    setOpenSlot(null);
                    setAnchorEl(null);
                    onCommit?.(shaderRef.current);
                  }}
                />
              </div>
            );
          })}

          {colors.length < 4 && !disabled && (
            <button
              type="button"
              onClick={handleAddColor}
              aria-label="Add shader color"
              title="Add palette color"
              className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-dashed border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 3. Live Uniform Sliders */}
      <div className="space-y-1.5">
        {/* Speed */}
        <label className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
          <span className="text-[11px] text-[var(--text-secondary)]">Speed</span>
          <input
            type="range"
            aria-label="Shader speed"
            min={0}
            max={2.5}
            step={0.05}
            disabled={disabled}
            value={speed}
            onChange={(e) => emitChange({ ...shader, speed: Number(e.target.value) })}
            onPointerUp={() => onCommit?.(shaderRef.current)}
            onKeyUp={() => onCommit?.(shaderRef.current)}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="h-1 w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <span className="text-right font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {speed === 0 ? "Static" : `${speed.toFixed(2)}×`}
          </span>
        </label>

        {/* Scale */}
        <label className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
          <span className="text-[11px] text-[var(--text-secondary)]">Scale</span>
          <input
            type="range"
            aria-label="Shader scale"
            min={0.25}
            max={3.5}
            step={0.05}
            disabled={disabled}
            value={scale}
            onChange={(e) => emitChange({ ...shader, scale: Number(e.target.value) })}
            onPointerUp={() => onCommit?.(shaderRef.current)}
            onKeyUp={() => onCommit?.(shaderRef.current)}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="h-1 w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <span className="text-right font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {scale.toFixed(2)}×
          </span>
        </label>

        {/* Warp */}
        <label className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
          <span className="text-[11px] text-[var(--text-secondary)]">Warp</span>
          <input
            type="range"
            aria-label="Shader warp"
            min={0}
            max={2.0}
            step={0.05}
            disabled={disabled}
            value={distortion}
            onChange={(e) => emitChange({ ...shader, distortion: Number(e.target.value) })}
            onPointerUp={() => onCommit?.(shaderRef.current)}
            onKeyUp={() => onCommit?.(shaderRef.current)}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="h-1 w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <span className="text-right font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {distortion.toFixed(2)}
          </span>
        </label>

        {/* Grain */}
        <label className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
          <span className="text-[11px] text-[var(--text-secondary)]">Grain</span>
          <input
            type="range"
            aria-label="Shader grain"
            min={0}
            max={0.6}
            step={0.01}
            disabled={disabled}
            value={grain}
            onChange={(e) => emitChange({ ...shader, grain: Number(e.target.value) })}
            onPointerUp={() => onCommit?.(shaderRef.current)}
            onKeyUp={() => onCommit?.(shaderRef.current)}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="h-1 w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <span className="text-right font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {Math.round(grain * 100)}%
          </span>
        </label>

        {/* Angle + Seed re-roll */}
        <div className="grid grid-cols-[44px_minmax(0,1fr)_34px_24px] items-center gap-1.5">
          <span className="text-[11px] text-[var(--text-secondary)]">Angle</span>
          <input
            type="range"
            aria-label="Shader angle"
            min={0}
            max={360}
            step={5}
            disabled={disabled}
            value={angle}
            onChange={(e) => emitChange({ ...shader, angle: Number(e.target.value) })}
            onPointerUp={() => onCommit?.(shaderRef.current)}
            onKeyUp={() => onCommit?.(shaderRef.current)}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="h-1 w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <span className="text-right font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {angle}°
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={handleRandomizeSeed}
            aria-label="Randomize shader seed"
            title={`Randomize seed (current: ${Math.round(shader.seed ?? 0)})`}
            className="flex h-[22px] w-[24px] cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* 4. Custom GLSL Editor (only when preset === "custom") */}
      {shader.preset === "custom" && (
        <div className="space-y-1.5 border-t border-[var(--inspector-border)] pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--text-muted)]">
              GLSL Fragment
            </span>
            <div className="flex items-center gap-2">
              {glslCheck?.ok === true && (
                <span className="font-mono text-[10px] text-emerald-500">GLSL valid</span>
              )}
              <button
                type="button"
                disabled={disabled}
                aria-label="Reset custom GLSL"
                onClick={() => emitChange({ ...shader, fragmentSource: DEFAULT_CUSTOM_GLSL }, true)}
                className="flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                Reset
              </button>
            </div>
          </div>

          <textarea
            rows={7}
            spellCheck={false}
            disabled={disabled}
            aria-label="Custom GLSL fragment shader"
            value={customSource}
            onChange={(e) => emitChange({ ...shader, fragmentSource: e.target.value })}
            onBlur={() => onCommit?.(shaderRef.current)}
            className="w-full resize-y rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2 font-mono text-[11px] leading-[1.45] text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
          />

          {glslCheck?.ok === false && (
            <p className="break-words font-mono text-[10.5px] leading-snug text-red-400">
              {glslCheck.error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
