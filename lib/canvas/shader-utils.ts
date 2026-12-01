// lib/canvas/shader-utils.ts
// Pure isomorphic WebGL shader fill types, GLSL ES 1.00 presets, color/token resolution,
// CSS fallback synthesis, and defensive sanitization.
// ZERO React, DOM, or Node dependencies.

import type { Breakpoint, DesignNode } from "./design-node";
import { resolveEffectiveStyle } from "./breakpoint-override";
import {
  findVariableById,
  isSafeCssVarName,
  resolveVariableValue,
  type DesignVariableStore,
} from "./design-variables";
import { isSafeGradientColor } from "./gradient-utils";

// ─── Types ───────────────────────────────────────────────────────────────────

export const SHADER_PRESET_IDS = [
  "mesh",
  "aurora",
  "warp",
  "grain",
  "dots",
  "custom",
] as const;

export type ShaderPresetId = (typeof SHADER_PRESET_IDS)[number];

export type ShaderColorSlot = 0 | 1 | 2 | 3;

export type ShaderFillValue = {
  preset: ShaderPresetId;
  /** 2 to 4 palette colors (validated via isSafeGradientColor). */
  colors: string[];
  /** Optional Live Design Variable IDs bound per color slot. */
  colorTokens?: Partial<Record<ShaderColorSlot, string>>;
  /** Animation speed multiplier (0..3, 0 = paused/static). */
  speed: number;
  /** Pattern spatial scale (0.2..5). */
  scale: number;
  /** Warp / distortion / wave amplitude (0..2.5). */
  distortion: number;
  /** Film grain / dither amount (0..1). */
  grain?: number;
  /** Rotation angle in degrees (-360..360). */
  angle?: number;
  /** Phase seed (0..1000) for reproducible frames. */
  seed?: number;
  /** Custom GLSL ES 1.00 fragment body/program (used when preset === "custom", max 8192 chars). */
  fragmentSource?: string;
};

// ─── Constants & Metadata ────────────────────────────────────────────────────

const SHADER_PRESET_SET = new Set<string>(SHADER_PRESET_IDS);
const SAFE_TOKEN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_CUSTOM_GLSL_LENGTH = 8192;
const DEFAULT_FALLBACK_RGB: [number, number, number] = [0.294, 0.341, 0.859]; // #4B57DB

export const SHADER_PRESET_META: readonly {
  id: ShaderPresetId;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    id: "mesh",
    label: "Mesh Gradient",
    shortLabel: "Mesh",
    description: "Organic drifting multi-point color mesh with soft domain warp.",
  },
  {
    id: "aurora",
    label: "Aurora Veil",
    shortLabel: "Aurora",
    description: "Luminous ribbon curtains with layered atmospheric shimmer.",
  },
  {
    id: "warp",
    label: "Liquid Silk",
    shortLabel: "Liquid",
    description: "Domain-warped fluid folds with sculpted specular highlights.",
  },
  {
    id: "grain",
    label: "Editorial Grain",
    shortLabel: "Grain",
    description: "Smooth atmospheric wash textured with tactile film dither.",
  },
  {
    id: "dots",
    label: "Signal Dots",
    shortLabel: "Dots",
    description: "Crisp anti-aliased halftone matrix rippled by an animated wave.",
  },
  {
    id: "custom",
    label: "Custom GLSL",
    shortLabel: "Custom GLSL",
    description: "Editable GLSL ES 1.00 fragment shader with live Studio uniforms.",
  },
] as const;

export const SHADER_VERTEX_SOURCE = `attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const GLSL_PRECISION_GUARD = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;

const SHARED_FRAGMENT_HEADER = `${GLSL_PRECISION_GUARD}
varying vec2 v_uv;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec3 u_colors[4];
uniform float u_colorCount;
uniform float u_scale;
uniform float u_distortion;
uniform float u_grain;
uniform float u_angle;
uniform float u_seed;
`;

const SHARED_GLSL_HELPERS = `
vec2 rotate2d(vec2 p, float deg) {
  float rad = deg * 0.01745329252;
  float c = cos(rad);
  float s = sin(rad);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm2(vec2 p) {
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  float v = 0.0;
  v += 0.62 * valueNoise(p);
  p = rot * p * 2.03 + vec2(17.1, 31.7);
  v += 0.38 * valueNoise(p);
  return v;
}

float fbm3(vec2 p) {
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  float v = 0.0;
  v += 0.54 * valueNoise(p);
  p = rot * p * 2.02 + vec2(17.1, 31.7);
  v += 0.30 * valueNoise(p);
  p = rot * p * 2.05 + vec2(43.2, 11.9);
  v += 0.16 * valueNoise(p);
  return v;
}

float filmGrain(vec2 fragCoord, float t) {
  vec2 jitter = vec2(fract(t * 0.37) * 197.0, fract(t * 0.61) * 263.0);
  float n1 = hash12(fragCoord + jitter);
  float n2 = hash12(fragCoord + jitter + vec2(59.3, 107.7));
  return n1 - n2;
}
`;

const MESH_FRAGMENT_SOURCE = `${SHARED_FRAGMENT_HEADER}${SHARED_GLSL_HELPERS}
void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  p.x *= aspect;
  p = rotate2d(p, u_angle);
  float scale = max(u_scale, 0.2);
  float t = mod(u_time * 0.45 + u_seed * 0.37, 6283.1853);

  vec2 q = p * (1.25 * scale);
  float n1 = fbm2(q + vec2(t * 0.22, -t * 0.18));
  float n2 = fbm2(q + vec2(-t * 0.16, t * 0.24) + vec2(5.2, 1.3));
  vec2 warped = p + (vec2(n1, n2) - 0.5) * (0.55 * u_distortion);

  vec2 a0 = vec2(-0.42 * aspect, -0.34) + 0.18 * vec2(sin(t * 0.61 + 0.4), cos(t * 0.53));
  vec2 a1 = vec2(0.38 * aspect, -0.26) + 0.20 * vec2(cos(t * 0.47 + 1.3), sin(t * 0.59 + 0.8));
  vec2 a2 = vec2(-0.30 * aspect, 0.36) + 0.20 * vec2(sin(t * 0.52 + 2.4), cos(t * 0.44 + 1.9));
  vec2 a3 = vec2(0.40 * aspect, 0.34) + 0.18 * vec2(cos(t * 0.58 + 3.5), sin(t * 0.49 + 2.7));

  float softness = 0.26 / max(scale * 0.75, 0.35);
  float w0 = 1.0 / (dot(warped - a0, warped - a0) + softness);
  float w1 = 1.0 / (dot(warped - a1, warped - a1) + softness);
  float w2 = 1.0 / (dot(warped - a2, warped - a2) + softness);
  float w3 = 1.0 / (dot(warped - a3, warped - a3) + softness);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  vec3 col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / (w0 + w1 + w2 + w3);
  float glow = smoothstep(0.2, 0.9, n1 * 0.6 + n2 * 0.4);
  col = mix(col, col * 1.08 + c2 * 0.06, glow * 0.35);
  col += filmGrain(gl_FragCoord.xy, t) * (u_grain * 0.28);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const AURORA_FRAGMENT_SOURCE = `${SHARED_FRAGMENT_HEADER}${SHARED_GLSL_HELPERS}
void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  p.x *= aspect;
  p = rotate2d(p, u_angle);
  float scale = max(u_scale, 0.2);
  float t = mod(u_time * 0.55 + u_seed * 0.41, 6283.1853);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  float x = p.x * scale * 1.65;
  float shimmer1 = fbm2(vec2(x * 1.1 + t * 0.22, p.y * 1.8 - t * 0.14));
  float shimmer2 = fbm2(vec2(x * 1.6 - t * 0.18, p.y * 2.2 + t * 0.12) + vec2(3.7, 8.1));

  float amp = 0.22 * (0.45 + u_distortion * 0.75);
  float y1 = sin(x * 1.35 + t * 0.65) * amp + (shimmer1 - 0.5) * 0.24 * u_distortion;
  float y2 = cos(x * 1.90 - t * 0.52 + 1.4) * amp * 0.9 + (shimmer2 - 0.5) * 0.26 * u_distortion + 0.08;
  float y3 = sin(x * 0.85 + t * 0.38 + 2.6) * amp * 1.15 - 0.12;

  float sharpnessBase = max(scale * 0.5 + 0.5, 0.4);
  float band1 = exp(-abs(p.y - y1) * (5.2 / sharpnessBase));
  float band2 = exp(-abs(p.y - y2) * (6.4 / sharpnessBase));
  float band3 = exp(-abs(p.y - y3) * (4.0 / sharpnessBase));

  float curtain1 = band1 * (0.65 + 0.55 * shimmer1);
  float curtain2 = band2 * (0.60 + 0.60 * shimmer2);
  float curtain3 = band3 * (0.55 + 0.45 * (sin(x * 3.1 + t * 0.9) * 0.5 + 0.5));

  vec3 col = mix(c0, c1, smoothstep(-0.6, 0.55, p.y) * 0.42);
  col = mix(col, c1, clamp(curtain3 * 0.75, 0.0, 1.0));
  col += c2 * curtain1 * 0.72;
  col += c3 * curtain2 * 0.62;
  col = col / (1.0 + col * 0.28);
  col += filmGrain(gl_FragCoord.xy, t) * (u_grain * 0.26);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const WARP_FRAGMENT_SOURCE = `${SHARED_FRAGMENT_HEADER}${SHARED_GLSL_HELPERS}
void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  p.x *= aspect;
  p = rotate2d(p, u_angle);
  float scale = max(u_scale, 0.2);
  float t = mod(u_time * 0.42 + u_seed * 0.29, 6283.1853);

  vec2 uv = p * (1.65 * scale);
  float warpAmt = 0.55 + u_distortion * 1.15;

  vec2 q = vec2(
    fbm3(uv + vec2(t * 0.18, -t * 0.14)),
    fbm3(uv + vec2(5.2, 1.3) + vec2(-t * 0.15, t * 0.20))
  );
  vec2 r = vec2(
    fbm3(uv + warpAmt * q + vec2(1.7, 9.2) + vec2(t * 0.16, t * 0.11)),
    fbm3(uv + warpAmt * q + vec2(8.3, 2.8) + vec2(-t * 0.12, t * 0.17))
  );
  float f = fbm3(uv + warpAmt * r);
  float fDx = fbm3(uv + vec2(0.03, 0.0) + warpAmt * r);
  float fDy = fbm3(uv + vec2(0.0, 0.03) + warpAmt * r);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  float ramp = clamp(f * 1.35 - 0.15, 0.0, 1.0);
  vec3 col = mix(c0, c1, smoothstep(0.0, 0.38, ramp));
  col = mix(col, c2, smoothstep(0.30, 0.72, ramp));
  col = mix(col, c3, smoothstep(0.66, 0.98, ramp));

  float ridge = clamp((fDx - f) * 10.0 + (fDy - f) * 8.0, 0.0, 1.0);
  col = mix(col, mix(c2, c3, 0.75) * 1.15, ridge * 0.34);
  col += filmGrain(gl_FragCoord.xy, t) * (u_grain * 0.25);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const GRAIN_FRAGMENT_SOURCE = `${SHARED_FRAGMENT_HEADER}${SHARED_GLSL_HELPERS}
void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  p.x *= aspect;
  vec2 rp = rotate2d(p, u_angle);
  float scale = max(u_scale, 0.2);
  float t = mod(u_time * 0.35 + u_seed * 0.31, 6283.1853);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  float drift = (fbm2(rp * (1.1 * scale) + vec2(t * 0.16, -t * 0.12)) - 0.5) * 0.45 * u_distortion;
  float linearT = clamp((rp.x / max(aspect, 1.0) + rp.y) * 0.55 * scale + 0.5 + drift, 0.0, 1.0);

  vec2 orbA = vec2(0.32 * aspect, -0.24) + 0.12 * vec2(sin(t * 0.45), cos(t * 0.38));
  vec2 orbB = vec2(-0.34 * aspect, 0.28) + 0.12 * vec2(cos(t * 0.41 + 1.2), sin(t * 0.48));
  float glowA = exp(-dot(p - orbA, p - orbA) * (2.6 * scale));
  float glowB = exp(-dot(p - orbB, p - orbB) * (2.2 * scale));

  vec3 col = mix(c0, c1, smoothstep(0.0, 0.55, linearT));
  col = mix(col, c2, smoothstep(0.45, 1.0, linearT));
  col = mix(col, c3, clamp(glowA * 0.72, 0.0, 1.0));
  col = mix(col, c1, clamp(glowB * 0.42, 0.0, 1.0));

  float grainStrength = max(u_grain, 0.04) * 0.46;
  float dither = filmGrain(gl_FragCoord.xy, t * 0.25);
  col += vec3(dither) * grainStrength;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const DOTS_FRAGMENT_SOURCE = `${SHARED_FRAGMENT_HEADER}${SHARED_GLSL_HELPERS}
void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  p.x *= aspect;
  vec2 rp = rotate2d(p, u_angle);
  float scale = max(u_scale, 0.2);
  float t = mod(u_time * 1.15 + u_seed * 0.53, 6283.1853);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  float density = 14.0 * scale;
  vec2 grid = rp * density;
  vec2 cell = floor(grid) + 0.5;
  vec2 local = fract(grid) - 0.5;
  vec2 cellPos = cell / density;

  float radialDist = length(cellPos);
  float waveRadial = sin(radialDist * 7.5 - t * 1.65);
  float waveDiag = sin((cellPos.x * 5.0 + cellPos.y * 4.2) + t * 1.15);
  float wave = mix(waveRadial, waveDiag, 0.42) * 0.5 + 0.5;
  float modulated = clamp(0.28 + wave * (0.35 + 0.55 * clamp(u_distortion, 0.0, 2.5)), 0.0, 1.0);

  float radius = mix(0.08, 0.42, modulated);
  float pxSize = density / max(min(res.x, res.y), 1.0);
  float aa = max(pxSize * 1.35, 0.018);
  float d = length(local);
  float dotMask = 1.0 - smoothstep(radius - aa, radius + aa, d);

  float bgGlow = exp(-dot(p, p) * 1.8) * 0.35;
  vec3 bg = mix(c0, c3, bgGlow);
  vec3 dotColor = mix(c1, c2, smoothstep(0.18, 0.92, modulated));
  vec3 col = mix(bg, dotColor, dotMask);

  col += filmGrain(gl_FragCoord.xy, t * 0.2) * (u_grain * 0.22);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export const DEFAULT_CUSTOM_GLSL = `${GLSL_PRECISION_GUARD}
varying vec2 v_uv;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec3 u_colors[4];
uniform float u_colorCount;
uniform float u_scale;
uniform float u_distortion;
uniform float u_grain;
uniform float u_angle;
uniform float u_seed;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  vec2 p = v_uv - 0.5;
  p.x *= res.x / res.y;

  float rad = u_angle * 0.01745329252;
  float ca = cos(rad);
  float sa = sin(rad);
  p = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);

  float t = mod(u_time * 0.65 + u_seed * 0.37, 6283.1853);
  vec2 q = p * (2.6 * max(u_scale, 0.2));

  float w1 = sin(q.x * 1.4 + t + cos(q.y * 1.7 - t * 0.7) * u_distortion);
  float w2 = cos(q.y * 1.5 - t * 0.8 + sin(q.x * 1.3 + t * 0.5) * u_distortion);
  float field = clamp(0.5 + 0.35 * w1 + 0.25 * w2, 0.0, 1.0);
  float halo = exp(-dot(p, p) * 2.1);

  vec3 c0 = u_colors[0];
  vec3 c1 = u_colors[1];
  vec3 c2 = mix(mix(c0, c1, 0.55), u_colors[2], step(2.5, u_colorCount));
  vec3 c3 = mix(mix(c1, c2, 0.60), u_colors[3], step(3.5, u_colorCount));

  vec3 col = mix(c0, c1, smoothstep(0.05, 0.55, field));
  col = mix(col, c2, smoothstep(0.45, 0.92, field));
  col = mix(col, c3, halo * 0.45 * smoothstep(0.25, 0.85, w1 * 0.5 + 0.5));

  float dither = hash12(gl_FragCoord.xy + vec2(fract(t) * 197.0, fract(t * 1.3) * 263.0)) - 0.5;
  col += vec3(dither) * (u_grain * 0.26);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export const SHADER_GALLERY_PRESETS: readonly {
  id: string;
  name: string;
  value: ShaderFillValue;
}[] = [
  {
    id: "studio-mesh",
    name: "Studio Mesh",
    value: {
      preset: "mesh",
      colors: ["#121324", "#4B57DB", "#38BDF8", "#818CF8"],
      speed: 0.55,
      scale: 1.0,
      distortion: 0.75,
      grain: 0.07,
      angle: 25,
      seed: 0,
    },
  },
  {
    id: "aurora-veil",
    name: "Aurora Veil",
    value: {
      preset: "aurora",
      colors: ["#070B14", "#1E3A8A", "#4B57DB", "#2DD4BF"],
      speed: 0.45,
      scale: 1.15,
      distortion: 0.65,
      grain: 0.05,
      angle: 15,
      seed: 12,
    },
  },
  {
    id: "liquid-silk",
    name: "Liquid Silk",
    value: {
      preset: "warp",
      colors: ["#0E0F18", "#312E81", "#6366F1", "#DBEAFE"],
      speed: 0.5,
      scale: 1.2,
      distortion: 0.95,
      grain: 0.04,
      angle: 0,
      seed: 24,
    },
  },
  {
    id: "editorial-grain",
    name: "Editorial Grain",
    value: {
      preset: "grain",
      colors: ["#16161C", "#4B57DB", "#C084FC", "#F472B6"],
      speed: 0.35,
      scale: 1.0,
      distortion: 0.5,
      grain: 0.18,
      angle: 135,
      seed: 7,
    },
  },
  {
    id: "signal-dots",
    name: "Signal Dots",
    value: {
      preset: "dots",
      colors: ["#0F1016", "#4B57DB", "#60A5FA", "#1F2937"],
      speed: 0.6,
      scale: 1.4,
      distortion: 0.55,
      grain: 0.02,
      angle: 0,
      seed: 0,
    },
  },
  {
    id: "custom-glsl",
    name: "Custom GLSL",
    value: {
      preset: "custom",
      colors: ["#0F111A", "#4B57DB", "#38BDF8", "#A78BFA"],
      speed: 0.5,
      scale: 1.0,
      distortion: 0.6,
      grain: 0.05,
      angle: 0,
      seed: 0,
      fragmentSource: DEFAULT_CUSTOM_GLSL,
    },
  },
] as const;

// ─── GLSL Fragment Source Resolution ─────────────────────────────────────────

const BUILTIN_FRAGMENT_BY_PRESET: Record<Exclude<ShaderPresetId, "custom">, string> = {
  mesh: MESH_FRAGMENT_SOURCE,
  aurora: AURORA_FRAGMENT_SOURCE,
  warp: WARP_FRAGMENT_SOURCE,
  grain: GRAIN_FRAGMENT_SOURCE,
  dots: DOTS_FRAGMENT_SOURCE,
};

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, "");
}

function insertPrecisionAfterDirectives(source: string): string {
  const lines = source.split(/\r?\n/);
  let insertIdx = 0;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (inBlockComment) {
      if (trimmed.includes("*/")) {
        inBlockComment = false;
      }
      continue;
    }
    if (trimmed === "" || trimmed.startsWith("//")) {
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) {
        inBlockComment = true;
      }
      continue;
    }
    if (/^#\s*(?:version|extension)\b/.test(trimmed)) {
      insertIdx = i + 1;
      continue;
    }
    break;
  }

  if (insertIdx === 0) {
    return `${GLSL_PRECISION_GUARD}\n${source}`;
  }

  return [
    ...lines.slice(0, insertIdx),
    GLSL_PRECISION_GUARD,
    ...lines.slice(insertIdx),
  ].join("\n");
}

/**
 * Returns the WebGL1/WebGL2-compatible GLSL ES 1.00 fragment shader source for a ShaderFillValue.
 */
export function getShaderFragmentSource(shader: ShaderFillValue): string {
  if (shader.preset !== "custom") {
    return BUILTIN_FRAGMENT_BY_PRESET[shader.preset] ?? MESH_FRAGMENT_SOURCE;
  }

  const raw = typeof shader.fragmentSource === "string" ? shader.fragmentSource.trim() : "";
  if (!raw) {
    return DEFAULT_CUSTOM_GLSL;
  }

  const uncommented = stripGlslComments(raw);
  if (/\bvoid\s+main\s*\(/.test(uncommented)) {
    if (/\bprecision\s+(?:lowp|mediump|highp)\s+float\s*;/.test(uncommented)) {
      return raw;
    }
    return insertPrecisionAfterDirectives(raw);
  }

  return `${SHARED_FRAGMENT_HEADER}
void main() {
${raw}
}
`;
}

// ─── Color Parsing (Pure Isomorphic) ─────────────────────────────────────────

const NAMED_CSS_RGB: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [1, 1, 1],
  transparent: [0, 0, 0],
  red: [1, 0, 0],
  green: [0, 128 / 255, 0],
  lime: [0, 1, 0],
  blue: [0, 0, 1],
  cyan: [0, 1, 1],
  aqua: [0, 1, 1],
  magenta: [1, 0, 1],
  fuchsia: [1, 0, 1],
  yellow: [1, 1, 0],
  orange: [1, 165 / 255, 0],
  purple: [128 / 255, 0, 128 / 255],
  indigo: [75 / 255, 0, 130 / 255],
  violet: [238 / 255, 130 / 255, 238 / 255],
  pink: [1, 192 / 255, 203 / 255],
  teal: [0, 128 / 255, 128 / 255],
  navy: [0, 0, 128 / 255],
  gray: [128 / 255, 128 / 255, 128 / 255],
  grey: [128 / 255, 128 / 255, 128 / 255],
  silver: [192 / 255, 192 / 255, 192 / 255],
  gold: [1, 215 / 255, 0],
  coral: [1, 127 / 255, 80 / 255],
  crimson: [220 / 255, 20 / 255, 60 / 255],
};

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function clampRange(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function linearChannelToSrgb(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function parseRgbComponent(token: string): number | null {
  const t = token.trim();
  if (t.endsWith("%")) {
    const num = parseFloat(t.slice(0, -1));
    return Number.isFinite(num) ? clamp01(num / 100) : null;
  }
  const num = parseFloat(t);
  return Number.isFinite(num) ? clamp01(num / 255) : null;
}

function parseAngleDegrees(token: string): number | null {
  const t = token.trim().toLowerCase();
  if (t.endsWith("deg")) {
    const v = parseFloat(t.slice(0, -3));
    return Number.isFinite(v) ? v : null;
  }
  if (t.endsWith("rad")) {
    const v = parseFloat(t.slice(0, -3));
    return Number.isFinite(v) ? (v * 180) / Math.PI : null;
  }
  if (t.endsWith("turn")) {
    const v = parseFloat(t.slice(0, -4));
    return Number.isFinite(v) ? v * 360 : null;
  }
  if (t.endsWith("grad")) {
    const v = parseFloat(t.slice(0, -4));
    return Number.isFinite(v) ? v * 0.9 : null;
  }
  const v = parseFloat(t);
  return Number.isFinite(v) ? v : null;
}

function parsePercentOrUnit(token: string, percentScale = 1): number | null {
  const t = token.trim();
  if (t.endsWith("%")) {
    const num = parseFloat(t.slice(0, -1));
    return Number.isFinite(num) ? (num / 100) * percentScale : null;
  }
  const num = parseFloat(t);
  return Number.isFinite(num) ? num : null;
}

function hslToRgb01(hDeg: number, s01: number, l01: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = clamp01(s01);
  const l = clamp01(l01);

  if (s === 0) return [l, l, l];

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [clamp01(hue2rgb(h + 1 / 3)), clamp01(hue2rgb(h)), clamp01(hue2rgb(h - 1 / 3))];
}

function oklabToSrgb01(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [linearChannelToSrgb(lr), linearChannelToSrgb(lg), linearChannelToSrgb(lb)];
}

/**
 * Pure CSS color parser returning normalized sRGB `[r, g, b]` in `0..1`.
 * Handles `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `hsl()`, `hsla()`,
 * `oklch()`, `oklab()`, and common named colors. Falls back to `#4B57DB` on unknown input.
 */
export function parseColorToRgb01(color: string): [number, number, number] {
  if (typeof color !== "string") {
    return [...DEFAULT_FALLBACK_RGB];
  }
  const raw = color.trim();
  if (!raw) {
    return [...DEFAULT_FALLBACK_RGB];
  }

  const named = NAMED_CSS_RGB[raw.toLowerCase()];
  if (named) {
    return [named[0], named[1], named[2]];
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw);
  if (hexMatch) {
    let digits = hexMatch[1]!;
    if (digits.length <= 4) {
      digits = digits
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    return [
      parseInt(digits.slice(0, 2), 16) / 255,
      parseInt(digits.slice(2, 4), 16) / 255,
      parseInt(digits.slice(4, 6), 16) / 255,
    ];
  }

  const funcMatch = /^([a-z]+)\(\s*([^)]+)\s*\)$/i.exec(raw);
  if (funcMatch) {
    const fn = funcMatch[1]!.toLowerCase();
    // Drop optional `/ alpha` suffix before splitting channels.
    const body = funcMatch[2]!.split("/")[0]!.trim();
    const parts = body.includes(",")
      ? body.split(",").map((s) => s.trim()).filter(Boolean)
      : body.split(/\s+/).filter(Boolean);

    if ((fn === "rgb" || fn === "rgba") && parts.length >= 3) {
      const r = parseRgbComponent(parts[0]!);
      const g = parseRgbComponent(parts[1]!);
      const b = parseRgbComponent(parts[2]!);
      if (r !== null && g !== null && b !== null) {
        return [r, g, b];
      }
    }

    if ((fn === "hsl" || fn === "hsla") && parts.length >= 3) {
      const h = parseAngleDegrees(parts[0]!);
      const s = parsePercentOrUnit(parts[1]!, 1);
      const l = parsePercentOrUnit(parts[2]!, 1);
      if (h !== null && s !== null && l !== null) {
        return hslToRgb01(h, s > 1 ? s / 100 : s, l > 1 ? l / 100 : l);
      }
    }

    if (fn === "oklch" && parts.length >= 3) {
      const L = parsePercentOrUnit(parts[0]!, 1);
      const C = parsePercentOrUnit(parts[1]!, 0.4);
      const H = parseAngleDegrees(parts[2]!);
      if (L !== null && C !== null && H !== null) {
        const hRad = (H * Math.PI) / 180;
        return oklabToSrgb01(clamp01(L), Math.max(0, C) * Math.cos(hRad), Math.max(0, C) * Math.sin(hRad));
      }
    }

    if (fn === "oklab" && parts.length >= 3) {
      const L = parsePercentOrUnit(parts[0]!, 1);
      const a = parsePercentOrUnit(parts[1]!, 0.4);
      const b = parsePercentOrUnit(parts[2]!, 0.4);
      if (L !== null && a !== null && b !== null) {
        return oklabToSrgb01(clamp01(L), a, b);
      }
    }
  }

  return [...DEFAULT_FALLBACK_RGB];
}

// ─── Token Resolution ────────────────────────────────────────────────────────

/**
 * Resolves the active palette colors for a shader, substituting any Live Design Variable
 * bound to `shader.colorTokens[slot]` when present in `variableStore`.
 */
export function resolveShaderColors(
  shader: ShaderFillValue,
  variableStore?: DesignVariableStore | null,
): string[] {
  const sourceColors = Array.isArray(shader.colors) ? shader.colors : [];
  const count = Math.min(4, sourceColors.length);
  const resolved: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const slot = i as ShaderColorSlot;
    const rawFallback =
      typeof sourceColors[i] === "string" && isSafeGradientColor(sourceColors[i]!)
        ? sourceColors[i]!.trim()
        : "#4B57DB";

    const tokenId = shader.colorTokens?.[slot];
    if (tokenId && variableStore) {
      const variable = findVariableById(variableStore, tokenId);
      if (variable && variable.type === "color") {
        const tokenValue = resolveVariableValue(variableStore, tokenId);
        if (typeof tokenValue === "string" && isSafeGradientColor(tokenValue)) {
          resolved.push(tokenValue.trim());
          continue;
        }
      }
    }

    resolved.push(rawFallback);
  }

  if (resolved.length === 0) {
    return ["#121324", "#4B57DB"];
  }
  if (resolved.length === 1) {
    return [resolved[0]!, resolved[0]!.toLowerCase() === "#4b57db" ? "#38BDF8" : "#4B57DB"];
  }
  return resolved;
}

/**
 * Resolves each shader color slot into `{ fallback, cssVar? }` so HTML/TSX exporters can
 * live-sample CSS custom properties (`getComputedStyle(el).getPropertyValue(cssVar)`) with exact fallbacks.
 */
export function resolveShaderCssVarColors(
  shader: ShaderFillValue,
  variableStore?: DesignVariableStore | null,
): Array<{ fallback: string; cssVar?: string }> {
  const sourceColors = Array.isArray(shader.colors) ? shader.colors : [];
  const count = Math.min(4, sourceColors.length);
  const out: Array<{ fallback: string; cssVar?: string }> = [];

  for (let i = 0; i < count; i += 1) {
    const slot = i as ShaderColorSlot;
    const rawFallback =
      typeof sourceColors[i] === "string" && isSafeGradientColor(sourceColors[i]!)
        ? sourceColors[i]!.trim()
        : "#4B57DB";

    const tokenId = shader.colorTokens?.[slot];
    if (tokenId && variableStore) {
      const variable = findVariableById(variableStore, tokenId);
      if (variable && variable.type === "color") {
        const tokenValue = resolveVariableValue(variableStore, tokenId);
        const fallback =
          typeof tokenValue === "string" && isSafeGradientColor(tokenValue)
            ? tokenValue.trim()
            : rawFallback;
        const safeCssVar = isSafeCssVarName(variable.cssVar) ? variable.cssVar : undefined;
        out.push(safeCssVar ? { fallback, cssVar: safeCssVar } : { fallback });
        continue;
      }
    }

    out.push({ fallback: rawFallback });
  }

  if (out.length === 0) {
    return [{ fallback: "#121324" }, { fallback: "#4B57DB" }];
  }
  if (out.length === 1) {
    return [
      out[0]!,
      { fallback: out[0]!.fallback.toLowerCase() === "#4b57db" ? "#38BDF8" : "#4B57DB" },
    ];
  }
  return out;
}

// ─── CSS Fallback, Formatting, Creation & Cloning ────────────────────────────

/**
 * Generates a crisp multi-layered CSS `radial-gradient` + `linear-gradient` approximation
 * for swatch previews, SSR, pre-WebGL paint, and non-WebGL fallbacks.
 */
export function shaderToFallbackCss(
  shader: ShaderFillValue,
  variableStore?: DesignVariableStore | null,
): string {
  const colors = resolveShaderColors(shader, variableStore);
  const c0 = colors[0] ?? "#121324";
  const c1 = colors[1] ?? "#4B57DB";
  const c2 = colors[2] ?? c1;
  const c3 = colors[3] ?? c2;
  const rawAngle = typeof shader.angle === "number" && Number.isFinite(shader.angle) ? shader.angle : 135;
  const angle = Math.round(((rawAngle % 360) + 360) % 360);

  switch (shader.preset) {
    case "aurora":
      return [
        `radial-gradient(ellipse 85% 48% at 24% 34%, ${c3} 0%, transparent 62%)`,
        `radial-gradient(ellipse 76% 42% at 78% 46%, ${c2} 0%, transparent 60%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 54%, ${c0} 100%)`,
      ].join(", ");
    case "warp":
      return [
        `radial-gradient(ellipse 90% 58% at 20% 76%, ${c2} 0%, transparent 60%)`,
        `radial-gradient(ellipse 72% 52% at 80% 22%, ${c3} 0%, transparent 56%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 48%, ${c2} 100%)`,
      ].join(", ");
    case "grain":
      return [
        `radial-gradient(circle at 76% 22%, ${c3} 0%, transparent 56%)`,
        `radial-gradient(circle at 24% 78%, ${c1} 0%, transparent 60%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 48%, ${c2} 100%)`,
      ].join(", ");
    case "dots":
      return [
        `radial-gradient(circle at 30% 36%, ${c1} 0%, ${c1} 14%, transparent 16%)`,
        `radial-gradient(circle at 68% 62%, ${c2} 0%, ${c2} 16%, transparent 18%)`,
        `radial-gradient(circle at 72% 28%, ${c1} 0%, transparent 44%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c3} 100%)`,
      ].join(", ");
    case "custom":
      return [
        `radial-gradient(circle at 28% 28%, ${c2} 0%, transparent 56%)`,
        `radial-gradient(circle at 76% 74%, ${c3} 0%, transparent 58%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 100%)`,
      ].join(", ");
    case "mesh":
    default:
      return [
        `radial-gradient(at 18% 22%, ${c1} 0%, transparent 58%)`,
        `radial-gradient(at 84% 28%, ${c2} 0%, transparent 56%)`,
        `radial-gradient(at 52% 86%, ${c3} 0%, transparent 60%)`,
        `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 100%)`,
      ].join(", ");
  }
}

/** Short human-readable summary label for inspector Fill rows. */
export function formatShaderSummary(shader: ShaderFillValue): string {
  const meta = SHADER_PRESET_META.find((item) => item.id === shader.preset);
  return meta ? meta.shortLabel : "Mesh";
}

/** Deep-clones a `ShaderFillValue`, preserving `null` (override clear tombstone) and `undefined`. */
export function cloneShaderFillValue(
  shader?: ShaderFillValue | null,
): ShaderFillValue | null | undefined {
  if (shader === null) return null;
  if (shader === undefined) return undefined;
  return {
    ...shader,
    colors: [...shader.colors],
    ...(shader.colorTokens ? { colorTokens: { ...shader.colorTokens } } : {}),
  };
}

/**
 * Creates a curated default shader fill (default `"mesh"`), cleanly incorporating
 * a valid `seedColor` as the ground (if dark) or hero accent (if mid/light).
 */
export function createDefaultShaderFromColor(
  seedColor?: string,
  preset: ShaderPresetId = "mesh",
): ShaderFillValue {
  const galleryEntry =
    SHADER_GALLERY_PRESETS.find((entry) => entry.value.preset === preset) ??
    SHADER_GALLERY_PRESETS[0]!;

  const base = cloneShaderFillValue(galleryEntry.value)!;

  const trimmed = typeof seedColor === "string" ? seedColor.trim() : "";
  const lower = trimmed.toLowerCase();
  if (
    trimmed &&
    lower !== "transparent" &&
    lower !== "none" &&
    isSafeGradientColor(trimmed)
  ) {
    const [r, g, b] = parseColorToRgb01(trimmed);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma < 0.2) {
      base.colors[0] = trimmed;
    } else {
      base.colors[1] = trimmed;
    }
  }

  return base;
}

// ─── Sanitization & Inspection ───────────────────────────────────────────────

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return clampRange(raw, min, max);
}

/**
 * Defensively validates and clamps an untrusted `ShaderFillValue`.
 * Preserves `null` only when `options.isOverride` is true (breakpoint clear tombstone).
 */
export function sanitizeShaderFillValue(
  raw: unknown,
  options?: { isOverride?: boolean },
): ShaderFillValue | null | undefined {
  if (raw === null) {
    return options?.isOverride ? null : undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }

  const src = raw as Record<string, unknown>;
  if (typeof src.preset !== "string" || !SHADER_PRESET_SET.has(src.preset)) {
    return undefined;
  }
  const preset = src.preset as ShaderPresetId;

  if (!Array.isArray(src.colors)) {
    return undefined;
  }

  const cleanColors: string[] = [];
  for (const entry of src.colors) {
    if (cleanColors.length >= 4) break;
    if (typeof entry === "string" && isSafeGradientColor(entry)) {
      cleanColors.push(entry.trim());
    }
  }

  if (cleanColors.length === 0) {
    return undefined;
  }
  if (cleanColors.length === 1) {
    cleanColors.push(
      cleanColors[0]!.toLowerCase() === "#4b57db" ? "#38BDF8" : "#4B57DB",
    );
  }

  let cleanColorTokens: Partial<Record<ShaderColorSlot, string>> | undefined;
  if (src.colorTokens && typeof src.colorTokens === "object" && !Array.isArray(src.colorTokens)) {
    const rawTokens = src.colorTokens as Record<string, unknown>;
    const tokenOut: Partial<Record<ShaderColorSlot, string>> = {};
    let tokenCount = 0;
    for (const slot of [0, 1, 2, 3] as const) {
      if (slot >= cleanColors.length) continue;
      const val = rawTokens[String(slot)];
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (SAFE_TOKEN_ID_RE.test(trimmed)) {
          tokenOut[slot] = trimmed;
          tokenCount += 1;
        }
      }
    }
    if (tokenCount > 0) {
      cleanColorTokens = tokenOut;
    }
  }

  const sanitized: ShaderFillValue = {
    preset,
    colors: cleanColors,
    ...(cleanColorTokens ? { colorTokens: cleanColorTokens } : {}),
    speed: clampFinite(src.speed, 0, 3, 0.55),
    scale: clampFinite(src.scale, 0.2, 5, 1),
    distortion: clampFinite(src.distortion, 0, 2.5, 0.7),
    grain: clampFinite(src.grain, 0, 1, 0.06),
    angle: clampFinite(src.angle, -360, 360, 0),
    seed: clampFinite(src.seed, 0, 1000, 0),
  };

  if (preset === "custom") {
    if (typeof src.fragmentSource === "string") {
      const stripped = src.fragmentSource.replace(/\u0000/g, "").slice(0, MAX_CUSTOM_GLSL_LENGTH);
      if (stripped.trim().length === 0 || /<\/script/i.test(stripped)) {
        sanitized.fragmentSource = DEFAULT_CUSTOM_GLSL;
      } else {
        sanitized.fragmentSource = stripped;
      }
    } else {
      sanitized.fragmentSource = DEFAULT_CUSTOM_GLSL;
    }
  }

  return sanitized;
}

/**
 * Returns true if `node` has an active shader fill at `breakpoint` (or on any breakpoint when omitted).
 */
export function nodeHasShader(node: DesignNode, breakpoint?: Breakpoint): boolean {
  if (breakpoint) {
    return Boolean(resolveEffectiveStyle(node, breakpoint).shader);
  }
  if (node.style?.shader) return true;
  if (node.responsiveOverrides) {
    for (const override of Object.values(node.responsiveOverrides)) {
      if (override?.shader) return true;
    }
  }
  return false;
}

/**
 * Walks a `DesignNode` tree and returns true if any node carries an active shader fill.
 */
export function treeHasShaders(tree: DesignNode, breakpoint?: Breakpoint): boolean {
  if (nodeHasShader(tree, breakpoint)) return true;
  if (tree.children) {
    for (const child of tree.children) {
      if (treeHasShaders(child, breakpoint)) return true;
    }
  }
  return false;
}

/**
 * Safely JSON-serializes shader config for embedding inside inline `<script>` tags in HTML export
 * without risking `</script>` breakout or JS line-separator syntax errors.
 */
export function serializeShaderConfigSafe(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
