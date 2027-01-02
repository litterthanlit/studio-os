// Tailwind v3 & v4 detection, static theme extraction, utility classification,
// exact theme-or-arbitrary token resolution, and compiled-CSS verification.
// Never imports, requires, or evaluates user config files.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import postcss, { type AtRule, type Container, type Rule } from "postcss";
import type { Look, TailwindTheme } from "../document";

export type ParsedToken = {
  variantPrefix: string;
  important: boolean;
  body: string;
  modifier?: string;
  prefixed: boolean;
};

export type ClassifiedUtility = {
  kind: "base" | "screen" | "state";
  properties: string[];
  isFontSize?: boolean;
  isLineHeight?: boolean;
  bundledLineHeight?: string;
};

export type ExtractedTailwind = {
  tailwind: boolean;
  v4: boolean;
  step: number;
  radii: Record<string, number>;
  theme?: TailwindTheme;
};

/* ─── Built-in default tables (stay in code; never serialized into EditorDoc) ─── */

/** Tailwind v3 default finite spacing scale (rem values scale with rootFontSize). */
const V3_SPACING: readonly [key: string, value: { px?: number; rem?: number }][] = [
  ["0", { px: 0 }],
  ["px", { px: 1 }],
  ["0.5", { rem: 0.125 }],
  ["1", { rem: 0.25 }],
  ["1.5", { rem: 0.375 }],
  ["2", { rem: 0.5 }],
  ["2.5", { rem: 0.625 }],
  ["3", { rem: 0.75 }],
  ["3.5", { rem: 0.875 }],
  ["4", { rem: 1 }],
  ["5", { rem: 1.25 }],
  ["6", { rem: 1.5 }],
  ["7", { rem: 1.75 }],
  ["8", { rem: 2 }],
  ["9", { rem: 2.25 }],
  ["10", { rem: 2.5 }],
  ["11", { rem: 2.75 }],
  ["12", { rem: 3 }],
  ["14", { rem: 3.5 }],
  ["16", { rem: 4 }],
  ["20", { rem: 5 }],
  ["24", { rem: 6 }],
  ["28", { rem: 7 }],
  ["32", { rem: 8 }],
  ["36", { rem: 9 }],
  ["40", { rem: 10 }],
  ["44", { rem: 11 }],
  ["48", { rem: 12 }],
  ["52", { rem: 13 }],
  ["56", { rem: 14 }],
  ["60", { rem: 15 }],
  ["64", { rem: 16 }],
  ["72", { rem: 18 }],
  ["80", { rem: 20 }],
  ["96", { rem: 24 }],
];

/** Tailwind v3 borderRadius defaults (rem values scale with rootFontSize). */
const V3_RADII: readonly [key: string, rem: number][] = [
  ["sm", 0.125],
  ["DEFAULT", 0.25],
  ["md", 0.375],
  ["lg", 0.5],
  ["xl", 0.75],
  ["2xl", 1],
  ["3xl", 1.5],
];

/** Tailwind v4 borderRadius defaults (NOTE: shifted vs v3 — sm is 0.25rem, xs is 0.125rem, 4xl is 2rem). */
const V4_RADII: readonly [key: string, rem: number][] = [
  ["xs", 0.125],
  ["sm", 0.25],
  ["md", 0.375],
  ["lg", 0.5],
  ["xl", 0.75],
  ["2xl", 1],
  ["3xl", 1.5],
  ["4xl", 2],
];

/** Tailwind v3/v4 default fontSize scale with version-accurate default line-heights. */
const DEFAULT_FONT_SIZES: readonly { key: string; rem: number; v3LineHeight: string; v4LineHeight: string }[] = [
  { key: "xs", rem: 0.75, v3LineHeight: "1rem", v4LineHeight: "calc(1 / 0.75)" },
  { key: "sm", rem: 0.875, v3LineHeight: "1.25rem", v4LineHeight: "calc(1.25 / 0.875)" },
  { key: "base", rem: 1, v3LineHeight: "1.5rem", v4LineHeight: "calc(1.5 / 1)" },
  { key: "lg", rem: 1.125, v3LineHeight: "1.75rem", v4LineHeight: "calc(1.75 / 1.125)" },
  { key: "xl", rem: 1.25, v3LineHeight: "1.75rem", v4LineHeight: "calc(1.75 / 1.25)" },
  { key: "2xl", rem: 1.5, v3LineHeight: "2rem", v4LineHeight: "calc(2 / 1.5)" },
  { key: "3xl", rem: 1.875, v3LineHeight: "2.25rem", v4LineHeight: "calc(2.25 / 1.875)" },
  { key: "4xl", rem: 2.25, v3LineHeight: "2.5rem", v4LineHeight: "calc(2.5 / 2.25)" },
  { key: "5xl", rem: 3, v3LineHeight: "1", v4LineHeight: "1" },
  { key: "6xl", rem: 3.75, v3LineHeight: "1", v4LineHeight: "1" },
  { key: "7xl", rem: 4.5, v3LineHeight: "1", v4LineHeight: "1" },
  { key: "8xl", rem: 6, v3LineHeight: "1", v4LineHeight: "1" },
  { key: "9xl", rem: 8, v3LineHeight: "1", v4LineHeight: "1" },
];

const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"] as const;

/** Exact Tailwind v3.4 sRGB hex palette. */
const V3_PALETTE: Record<string, readonly string[]> = {
  slate: ["#f8fafc", "#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8", "#64748b", "#475569", "#334155", "#1e293b", "#0f172a", "#020617"],
  gray: ["#f9fafb", "#f3f4f6", "#e5e7eb", "#d1d5db", "#9ca3af", "#6b7280", "#4b5563", "#374151", "#1f2937", "#111827", "#030712"],
  zinc: ["#fafafa", "#f4f4f5", "#e4e4e7", "#d4d4d8", "#a1a1aa", "#71717a", "#52525b", "#3f3f46", "#27272a", "#18181b", "#09090b"],
  neutral: ["#fafafa", "#f5f5f5", "#e5e5e5", "#d4d4d4", "#a3a3a3", "#737373", "#525252", "#404040", "#262626", "#171717", "#0a0a0a"],
  stone: ["#fafaf9", "#f5f5f4", "#e7e5e4", "#d6d3d1", "#a8a29e", "#78716c", "#57534e", "#44403c", "#292524", "#1c1917", "#0c0a09"],
  red: ["#fef2f2", "#fee2e2", "#fecaca", "#fca5a5", "#f87171", "#ef4444", "#dc2626", "#b91c1c", "#991b1b", "#7f1d1d", "#450a0a"],
  orange: ["#fff7ed", "#ffedd5", "#fed7aa", "#fdba74", "#fb923c", "#f97316", "#ea580c", "#c2410c", "#9a3412", "#7c2d12", "#431407"],
  amber: ["#fffbeb", "#fef3c7", "#fde68a", "#fcd34d", "#fbbf24", "#f59e0b", "#d97706", "#b45309", "#92400e", "#78350f", "#451a03"],
  yellow: ["#fefce8", "#fef9c3", "#fef08a", "#fde047", "#facc15", "#eab308", "#ca8a04", "#a16207", "#854d0e", "#713f12", "#422006"],
  lime: ["#f7fee7", "#ecfccb", "#d9f99d", "#bef264", "#a3e635", "#84cc16", "#65a30d", "#4d7c0f", "#3f6212", "#365314", "#1a2e05"],
  green: ["#f0fdf4", "#dcfce7", "#bbf7d0", "#86efac", "#4ade80", "#22c55e", "#16a34a", "#15803d", "#166534", "#14532d", "#052e16"],
  emerald: ["#ecfdf5", "#d1fae5", "#a7f3d0", "#6ee7b7", "#34d399", "#10b981", "#059669", "#047857", "#065f46", "#064e3b", "#022c22"],
  teal: ["#f0fdfa", "#ccfbf1", "#99f6e4", "#5eead4", "#2dd4bf", "#14b8a6", "#0d9488", "#0f766e", "#115e59", "#134e4a", "#042f2e"],
  cyan: ["#ecfeff", "#cffafe", "#a5f3fc", "#67e8f9", "#22d3ee", "#06b6d4", "#0891b2", "#0e7490", "#155e75", "#164e63", "#083344"],
  sky: ["#f0f9ff", "#e0f2fe", "#bae6fd", "#7dd3fc", "#38bdf8", "#0ea5e9", "#0284c7", "#0369a1", "#075985", "#0c4a6e", "#082f49"],
  blue: ["#eff6ff", "#dbeafe", "#bfdbfe", "#93c5fd", "#60a5fa", "#3b82f6", "#2563eb", "#1d4ed8", "#1e40af", "#1e3a8a", "#172554"],
  indigo: ["#eef2ff", "#e0e7ff", "#c7d2fe", "#a5b4fc", "#818cf8", "#6366f1", "#4f46e5", "#4338ca", "#3730a3", "#312e81", "#1e1b4b"],
  violet: ["#f5f3ff", "#ede9fe", "#ddd6fe", "#c4b5fd", "#a78bfa", "#8b5cf6", "#7c3aed", "#6d28d9", "#5b21b6", "#4c1d95", "#2e1065"],
  purple: ["#faf5ff", "#f3e8ff", "#e9d5ff", "#d8b4fe", "#c084fc", "#a855f7", "#9333ea", "#7e22ce", "#6b21a8", "#581c87", "#3b0764"],
  fuchsia: ["#fdf4ff", "#fae8ff", "#f5d0fe", "#f0abfc", "#e879f9", "#d946ef", "#c026d3", "#a21caf", "#86198f", "#701a75", "#4a044e"],
  pink: ["#fdf2f8", "#fce7f3", "#fbcfe8", "#f9a8d4", "#f472b6", "#ec4899", "#db2777", "#be185d", "#9d174d", "#831843", "#500724"],
  rose: ["#fff1f2", "#ffe4e6", "#fecdd3", "#fda4af", "#fb7185", "#f43f5e", "#e11d48", "#be123c", "#9f1239", "#881337", "#4c0519"],
};

/** Exact Tailwind v4 OKLCH palette (from tailwindcss/theme.css). Never approximate sRGB hex to OKLCH! */
const V4_PALETTE: Record<string, readonly string[]> = {
  red: ["oklch(97.1% 0.013 17.38)", "oklch(93.6% 0.032 17.717)", "oklch(88.5% 0.062 18.334)", "oklch(80.8% 0.114 19.571)", "oklch(70.4% 0.191 22.216)", "oklch(63.7% 0.237 25.331)", "oklch(57.7% 0.245 27.325)", "oklch(50.5% 0.213 27.518)", "oklch(44.4% 0.177 26.899)", "oklch(39.6% 0.141 25.723)", "oklch(25.8% 0.092 26.042)"],
  orange: ["oklch(98% 0.016 73.684)", "oklch(95.4% 0.038 75.164)", "oklch(90.1% 0.076 70.697)", "oklch(83.7% 0.128 66.29)", "oklch(75% 0.183 55.934)", "oklch(70.5% 0.213 47.604)", "oklch(64.6% 0.222 41.116)", "oklch(55.3% 0.195 38.402)", "oklch(47% 0.157 37.304)", "oklch(40.8% 0.123 38.172)", "oklch(26.6% 0.079 36.259)"],
  amber: ["oklch(98.7% 0.022 95.277)", "oklch(96.2% 0.059 95.617)", "oklch(92.4% 0.12 95.746)", "oklch(87.9% 0.169 91.605)", "oklch(82.8% 0.189 84.429)", "oklch(76.9% 0.188 70.08)", "oklch(66.6% 0.179 58.318)", "oklch(55.5% 0.163 48.998)", "oklch(47.3% 0.137 46.201)", "oklch(41.4% 0.112 45.904)", "oklch(27.9% 0.077 45.635)"],
  yellow: ["oklch(98.7% 0.026 102.212)", "oklch(97.3% 0.071 103.193)", "oklch(94.5% 0.129 101.54)", "oklch(90.5% 0.182 98.111)", "oklch(85.2% 0.199 91.936)", "oklch(79.5% 0.184 86.047)", "oklch(68.1% 0.162 75.834)", "oklch(55.4% 0.135 66.442)", "oklch(47.6% 0.114 61.907)", "oklch(42.1% 0.095 57.708)", "oklch(28.6% 0.066 53.813)"],
  lime: ["oklch(98.6% 0.031 120.757)", "oklch(96.7% 0.067 122.328)", "oklch(93.8% 0.127 124.321)", "oklch(89.7% 0.196 126.665)", "oklch(84.1% 0.238 128.85)", "oklch(76.8% 0.233 130.85)", "oklch(64.8% 0.2 131.684)", "oklch(53.2% 0.157 131.589)", "oklch(45.3% 0.124 130.933)", "oklch(40.5% 0.101 131.063)", "oklch(27.4% 0.072 132.109)"],
  green: ["oklch(98.2% 0.018 155.826)", "oklch(96.2% 0.044 156.743)", "oklch(92.5% 0.084 155.995)", "oklch(87.1% 0.15 154.449)", "oklch(79.2% 0.209 151.711)", "oklch(72.3% 0.219 149.579)", "oklch(62.7% 0.194 149.214)", "oklch(52.7% 0.154 150.069)", "oklch(44.8% 0.119 151.328)", "oklch(39.3% 0.095 152.535)", "oklch(26.6% 0.065 152.934)"],
  emerald: ["oklch(97.9% 0.021 166.113)", "oklch(95% 0.052 163.051)", "oklch(90.5% 0.093 164.15)", "oklch(84.5% 0.143 164.978)", "oklch(76.5% 0.177 163.223)", "oklch(69.6% 0.17 162.48)", "oklch(59.6% 0.145 163.225)", "oklch(50.8% 0.118 165.612)", "oklch(43.2% 0.095 166.913)", "oklch(37.8% 0.077 168.94)", "oklch(26.2% 0.051 172.552)"],
  teal: ["oklch(98.4% 0.014 180.72)", "oklch(95.3% 0.051 180.801)", "oklch(91% 0.096 180.426)", "oklch(85.5% 0.138 181.071)", "oklch(77.7% 0.152 181.912)", "oklch(70.4% 0.14 182.503)", "oklch(60% 0.118 184.704)", "oklch(51.1% 0.096 186.391)", "oklch(43.7% 0.078 188.216)", "oklch(38.6% 0.063 188.416)", "oklch(27.7% 0.046 192.524)"],
  cyan: ["oklch(98.4% 0.019 200.873)", "oklch(95.6% 0.045 203.388)", "oklch(91.7% 0.08 205.041)", "oklch(86.5% 0.127 207.078)", "oklch(78.9% 0.154 211.53)", "oklch(71.5% 0.143 215.221)", "oklch(60.9% 0.126 221.723)", "oklch(52% 0.105 223.128)", "oklch(45% 0.085 224.283)", "oklch(39.8% 0.07 227.392)", "oklch(30.2% 0.056 229.695)"],
  sky: ["oklch(97.7% 0.013 236.62)", "oklch(95.1% 0.026 236.824)", "oklch(90.1% 0.058 230.902)", "oklch(82.8% 0.111 230.318)", "oklch(74.6% 0.16 232.661)", "oklch(68.5% 0.169 237.323)", "oklch(58.8% 0.158 241.966)", "oklch(50% 0.134 242.749)", "oklch(44.3% 0.11 240.79)", "oklch(39.1% 0.09 240.876)", "oklch(29.3% 0.066 243.157)"],
  blue: ["oklch(97% 0.014 254.604)", "oklch(93.2% 0.032 255.585)", "oklch(88.2% 0.059 254.128)", "oklch(80.9% 0.105 251.813)", "oklch(70.7% 0.165 254.624)", "oklch(62.3% 0.214 259.815)", "oklch(54.6% 0.245 262.881)", "oklch(48.8% 0.243 264.376)", "oklch(42.4% 0.199 265.638)", "oklch(37.9% 0.146 265.522)", "oklch(28.2% 0.091 267.935)"],
  indigo: ["oklch(96.2% 0.018 272.314)", "oklch(93% 0.034 272.788)", "oklch(87% 0.065 274.039)", "oklch(78.5% 0.115 274.713)", "oklch(67.3% 0.182 276.935)", "oklch(58.5% 0.233 277.117)", "oklch(51.1% 0.262 276.966)", "oklch(45.7% 0.24 277.023)", "oklch(39.8% 0.195 277.366)", "oklch(35.9% 0.144 278.697)", "oklch(25.7% 0.09 281.288)"],
  violet: ["oklch(96.9% 0.016 293.756)", "oklch(94.3% 0.029 294.588)", "oklch(89.4% 0.057 293.283)", "oklch(81.1% 0.111 293.571)", "oklch(70.2% 0.183 293.541)", "oklch(60.6% 0.25 292.717)", "oklch(54.1% 0.281 293.009)", "oklch(49.1% 0.27 292.581)", "oklch(43.2% 0.232 292.759)", "oklch(38% 0.189 293.745)", "oklch(28.3% 0.141 291.089)"],
  purple: ["oklch(97.7% 0.014 308.299)", "oklch(94.6% 0.033 307.174)", "oklch(90.2% 0.063 306.703)", "oklch(82.7% 0.119 306.383)", "oklch(71.4% 0.203 305.504)", "oklch(62.7% 0.265 303.9)", "oklch(55.8% 0.288 302.321)", "oklch(49.6% 0.265 301.924)", "oklch(43.8% 0.218 303.724)", "oklch(38.1% 0.176 304.987)", "oklch(29.1% 0.149 302.717)"],
  fuchsia: ["oklch(97.7% 0.017 320.058)", "oklch(95.2% 0.037 318.852)", "oklch(90.3% 0.076 319.62)", "oklch(83.3% 0.145 321.434)", "oklch(74% 0.238 322.16)", "oklch(66.7% 0.295 322.15)", "oklch(59.1% 0.293 322.896)", "oklch(51.8% 0.253 323.949)", "oklch(45.2% 0.211 324.591)", "oklch(40.1% 0.17 325.612)", "oklch(29.3% 0.136 325.661)"],
  pink: ["oklch(97.1% 0.014 343.198)", "oklch(94.8% 0.028 342.258)", "oklch(89.9% 0.061 343.231)", "oklch(82.3% 0.12 346.018)", "oklch(71.8% 0.202 349.761)", "oklch(65.6% 0.241 354.308)", "oklch(59.2% 0.249 0.584)", "oklch(52.5% 0.223 3.958)", "oklch(45.9% 0.187 3.815)", "oklch(40.8% 0.153 2.432)", "oklch(28.4% 0.109 3.907)"],
  rose: ["oklch(96.9% 0.015 12.422)", "oklch(94.1% 0.03 12.58)", "oklch(89.2% 0.058 10.001)", "oklch(81% 0.117 11.638)", "oklch(71.2% 0.194 13.428)", "oklch(64.5% 0.246 16.439)", "oklch(58.6% 0.253 17.585)", "oklch(51.4% 0.222 16.935)", "oklch(45.5% 0.188 13.697)", "oklch(41% 0.159 10.272)", "oklch(27.1% 0.105 12.094)"],
  slate: ["oklch(98.4% 0.003 247.858)", "oklch(96.8% 0.007 247.896)", "oklch(92.9% 0.013 255.508)", "oklch(86.9% 0.022 252.894)", "oklch(70.4% 0.04 256.788)", "oklch(55.4% 0.046 257.417)", "oklch(44.6% 0.043 257.281)", "oklch(37.2% 0.044 257.287)", "oklch(27.9% 0.041 260.031)", "oklch(20.8% 0.042 265.755)", "oklch(12.9% 0.042 264.695)"],
  gray: ["oklch(98.5% 0.002 247.839)", "oklch(96.7% 0.003 264.542)", "oklch(92.8% 0.006 264.531)", "oklch(87.2% 0.01 258.338)", "oklch(70.7% 0.022 261.325)", "oklch(55.1% 0.027 264.364)", "oklch(44.6% 0.03 256.802)", "oklch(37.3% 0.034 259.733)", "oklch(27.8% 0.033 256.848)", "oklch(21% 0.034 264.665)", "oklch(13% 0.028 261.692)"],
  zinc: ["oklch(98.5% 0 0)", "oklch(96.7% 0.001 286.375)", "oklch(92% 0.004 286.32)", "oklch(87.1% 0.006 286.286)", "oklch(70.5% 0.015 286.067)", "oklch(55.2% 0.016 285.938)", "oklch(44.2% 0.017 285.786)", "oklch(37% 0.013 285.805)", "oklch(27.4% 0.006 286.033)", "oklch(21% 0.006 285.885)", "oklch(14.1% 0.005 285.823)"],
  neutral: ["oklch(98.5% 0 0)", "oklch(97% 0 0)", "oklch(92.2% 0 0)", "oklch(87% 0 0)", "oklch(70.8% 0 0)", "oklch(55.6% 0 0)", "oklch(43.9% 0 0)", "oklch(37.1% 0 0)", "oklch(26.9% 0 0)", "oklch(20.5% 0 0)", "oklch(14.5% 0 0)"],
  stone: ["oklch(98.5% 0.001 106.423)", "oklch(97% 0.001 106.424)", "oklch(92.3% 0.003 48.717)", "oklch(86.9% 0.005 56.366)", "oklch(70.9% 0.01 56.259)", "oklch(55.3% 0.013 58.071)", "oklch(44.4% 0.011 73.639)", "oklch(37.4% 0.01 67.558)", "oklch(26.8% 0.007 34.298)", "oklch(21.6% 0.006 56.043)", "oklch(14.7% 0.004 49.25)"],
};

function expandPalette(palette: Record<string, readonly string[]>): Record<string, string> {
  const out: Record<string, string> = { transparent: "transparent", black: "#000000", white: "#ffffff" };
  for (const [hue, list] of Object.entries(palette)) {
    for (let i = 0; i < SHADES.length; i += 1) out[`${hue}-${SHADES[i]}`] = list[i];
  }
  return out;
}

const V3_DEFAULT_COLORS = expandPalette(V3_PALETTE);
const V4_DEFAULT_COLORS = expandPalette(V4_PALETTE);

const TOKEN_KEY = /^[\w.-]{1,128}$/;

/* ─── Formatting, length & color normalization helpers ─── */

const trim = (n: number) => String(Math.round(n * 1000) / 1000);
const any = (value: string) => `[${value.trim().replace(/_/g, "\\_").replace(/\s*,\s*/g, ",").replace(/\s+/g, "_")}]`;

/** Single-pass CSS identifier unescaper (handles `\32 xl` -> `2xl`, `\[`, `\\`, `\!`, `\/`). */
export function unescapeCssIdent(name: string): string {
  return name.replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|(.))/gi, (_, hex: string | undefined, ch: string | undefined) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ch ?? "";
  });
}

function parseLengthPx(value: string | undefined, rootFontSize = 16, allowRem = true): number | undefined {
  if (!value) return undefined;
  const s = value.trim();
  if (s === "0") return 0;
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem)$/.exec(s);
  if (!m) return undefined;
  if (m[2] === "rem" && !allowRem) return undefined;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return undefined;
  return m[2] === "rem" ? Math.round(n * rootFontSize * 1000) / 1000 : Math.round(n * 1000) / 1000;
}

type NormalizedColor =
  | { kind: "transparent"; value: "transparent" }
  | { kind: "hex"; value: string }
  | { kind: "oklch"; value: string }
  | { kind: "alpha"; value: string }
  | { kind: "other"; value: string };

const toHex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

function normalizeColor(raw: string): NormalizedColor | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const low = s.toLowerCase();
  if (low === "transparent") return { kind: "transparent", value: "transparent" };
  if (low === "black") return { kind: "hex", value: "#000000" };
  if (low === "white") return { kind: "hex", value: "#ffffff" };

  // Hex (#rgb, #rgba, #rrggbb, #rrggbbaa)
  const hex = /^#([0-9a-f]+)$/i.exec(low);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) return { kind: "hex", value: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` };
    if (h.length === 6) return { kind: "hex", value: `#${h}` };
    if (h.length === 4) {
      if (h[3] === "0") return { kind: "transparent", value: "transparent" };
      if (h[3] === "f") return { kind: "hex", value: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` };
      return { kind: "alpha", value: s };
    }
    if (h.length === 8) {
      if (h.slice(6) === "00") return { kind: "transparent", value: "transparent" };
      if (h.slice(6) === "ff") return { kind: "hex", value: `#${h.slice(0, 6)}` };
      return { kind: "alpha", value: s };
    }
    return undefined;
  }

  // rgb() / rgba()
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(low);
  if (rgb) {
    const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (![r, g, b].every(n => Number.isFinite(n) && n >= 0 && n <= 255)) return undefined;
    if (rgb[4] !== undefined) {
      const a = rgb[4].endsWith("%") ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
      if (!Number.isFinite(a)) return undefined;
      if (a <= 0) return { kind: "transparent", value: "transparent" };
      if (a < 1) return { kind: "alpha", value: s };
    }
    return { kind: "hex", value: `#${toHex2(r)}${toHex2(g)}${toHex2(b)}` };
  }

  // oklch(L C H) — normalize decimal vs % lightness so `0.637` matches `63.7%`
  const ok = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(low);
  if (ok) {
    if (ok[5] !== undefined) {
      const a = ok[5].endsWith("%") ? parseFloat(ok[5]) / 100 : parseFloat(ok[5]);
      if (!Number.isFinite(a)) return undefined;
      if (a <= 0) return { kind: "transparent", value: "transparent" };
      if (a < 1) return { kind: "alpha", value: s };
    }
    const rawL = parseFloat(ok[1]);
    const pctL = ok[2] === "%" ? rawL : rawL * 100;
    const c = parseFloat(ok[3]);
    const h = ok[4] === "none" ? "0" : trim(parseFloat(ok[4]));
    if (!Number.isFinite(pctL) || !Number.isFinite(c)) return undefined;
    return { kind: "oklch", value: `oklch(${trim(pctL)}% ${trim(c)} ${h})` };
  }

  // Other CSS color functions (hsl, oklab, lab, lch, hwb, color)
  if (/^(?:hsla?|oklab|lab|lch|hwb|color)\([^()]*\)$/i.test(low)) return { kind: "other", value: low };
  return undefined;
}

/* ─── Strict Tailwind detection in built CSS ─── */

export function detectTailwindInCss(builtCss: string): { tailwind: boolean; v4: boolean; v3: boolean } {
  const v4 = /\/\*\!\s*tailwindcss v[4-9]\b/.test(builtCss)
    || (/@layer theme\b/.test(builtCss) && /@layer utilities\b/.test(builtCss) && /--tw-/.test(builtCss));
  const v3 = !v4 && (
    /\/\*\!\s*tailwindcss v3\b/.test(builtCss)
    || (/--tw-border-spacing-x\s*:/.test(builtCss) && /--tw-ring-inset\s*:/.test(builtCss))
  );
  return { tailwind: v4 || v3, v4, v3 };
}

/* ─── Compiled-CSS class selector extraction (Rule 6) ─── */

function extractSelectorsFromCss(css: string, out: Set<string>) {
  let root: postcss.Root;
  try {
    root = postcss.parse(css);
  } catch {
    return;
  }
  root.walkRules((rule) => {
    for (let up = rule.parent as Container | undefined; up && up.type !== "root"; up = up.parent as Container | undefined) {
      if (up.type === "atrule" && /^(?:keyframes|font-face|property)$/i.test((up as AtRule).name)) return;
    }
    extractClassesFromSelector(rule.selector, out);
  });
}

function extractClassesFromSelector(selector: string, out: Set<string>) {
  let bracket = 0;
  let quote = "";
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "[") { bracket += 1; continue; }
    if (ch === "]") { bracket = Math.max(0, bracket - 1); continue; }
    if (bracket > 0) continue;
    if (ch !== ".") continue;

    // Read CSS identifier following `.`, preserving backslash escapes
    let j = i + 1;
    while (j < selector.length) {
      const c = selector[j];
      if (c === "\\") {
        j += 1;
        if (j < selector.length && /[0-9a-f]/i.test(selector[j])) {
          let hexLen = 0;
          while (j < selector.length && hexLen < 6 && /[0-9a-f]/i.test(selector[j])) { j += 1; hexLen += 1; }
          if (j < selector.length && /[ \t\r\n\f]/.test(selector[j])) j += 1;
        } else if (j < selector.length) {
          j += 1;
        }
        continue;
      }
      if (/[\w-]/.test(c) || c.charCodeAt(0) >= 0x80) {
        j += 1;
        continue;
      }
      break;
    }
    if (j > i + 1) {
      out.add(unescapeCssIdent(selector.slice(i + 1, j)));
      i = j - 1;
    }
  }
}

/** Parses built CSS (or a built HTML page containing `<style>` tags) and returns every unescaped compiled class name. */
export function compiledClassesOf(builtCss: string): Set<string> {
  const out = new Set<string>();
  if (/^\s*<!doctype\s+html/i.test(builtCss) || /<style\b[^>]*>/i.test(builtCss)) {
    for (const m of builtCss.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      extractSelectorsFromCss(m[1].replace(/<\\\/(style)/gi, "</$1"), out);
    }
    return out;
  }
  extractSelectorsFromCss(builtCss, out);
  return out;
}

export const compiledClassesOfHtml = (html: string): Set<string> => compiledClassesOf(html);

/* ─── Source CSS & Tailwind config reading (Rule 1) ─── */

const safeRead = (path: string): string | undefined => {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
};

function collectCssGraph(folder: string, entryCssFiles: string[] = []): { path: string; content: string }[] {
  const seen = new Set<string>();
  const out: { path: string; content: string }[] = [];
  const rootDir = folder ? resolve(folder) : "";
  const seeds = [...entryCssFiles];
  if (rootDir) {
    for (const rel of [
      "app/globals.css", "src/app/globals.css", "src/index.css", "src/app.css",
      "src/styles/globals.css", "styles/globals.css", "src/main.css", "src/App.css",
    ]) {
      const full = join(rootDir, rel);
      if (existsSync(full)) seeds.push(full);
    }
  }
  const visit = (filePath: string) => {
    if (seen.size >= 48) return;
    const abs = resolve(filePath);
    if (seen.has(abs) || abs.includes(`${sep}node_modules${sep}`)) return;
    const content = safeRead(abs);
    if (content === undefined) return;
    seen.add(abs);
    out.push({ path: abs, content });
    // Follow relative @import rules (e.g. `@import "../components/matter/matter.css";`)
    for (const m of content.matchAll(/@import\s+(?:url\(\s*)?["'](\.[^"']+)["']/g)) {
      const next = resolve(dirname(abs), m[1]);
      if (existsSync(next)) visit(next);
      else if (!next.endsWith(".css") && existsSync(next + ".css")) visit(next + ".css");
    }
  };
  for (const seed of seeds) if (seed) visit(seed);
  return out;
}

function readPackageDeps(folder: string): Record<string, string> {
  if (!folder) return {};
  const raw = safeRead(join(folder, "package.json"));
  if (!raw) return {};
  try {
    const pkg = JSON.parse(raw) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return {};
  }
}

function hasPostcssTailwindPlugin(folder: string): boolean {
  if (!folder) return false;
  for (const ext of ["mjs", "cjs", "js", "ts"]) {
    const text = safeRead(join(folder, `postcss.config.${ext}`));
    if (text && /tailwindcss|@tailwindcss\/postcss/.test(text)) return true;
  }
  return false;
}

function findTailwindConfig(folder: string, cssConfigPath?: string): string | undefined {
  if (cssConfigPath && existsSync(cssConfigPath)) return cssConfigPath;
  if (!folder) return undefined;
  for (const ext of ["ts", "mts", "js", "mjs", "cjs"]) {
    const path = join(folder, `tailwind.config.${ext}`);
    if (existsSync(path)) return path;
  }
  return undefined;
}

const isRootSelector = (selector: string) =>
  /^(?::root|:host)(?:\s*,\s*(?::root|:host))*$/.test(selector.trim());

const isVaryingScope = (node: Container | undefined): boolean => {
  for (let up = node; up && up.type !== "root"; up = up.parent as Container | undefined) {
    if (up.type === "atrule") {
      if (/^(?:media|container)$/i.test((up as AtRule).name)) return true;
    } else if (up.type === "rule") {
      const sel = (up as Rule).selector.trim();
      if (!isRootSelector(sel)) return true;
    }
  }
  return false;
};

/** Resolve `var(--x)` against constant `:root` custom properties (never theme-varying vars). */
function resolveStaticCssValue(
  raw: string,
  rootVars: Map<string, string>,
  varyingVars: Set<string>,
  depth = 0,
): string | undefined {
  if (depth > 6) return undefined;
  const s = raw.trim();
  const varRef = /^var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/.exec(s);
  if (!varRef) return s;
  const name = varRef[1];
  if (varyingVars.has(name)) return undefined;
  const target = rootVars.get(name);
  if (target !== undefined) return resolveStaticCssValue(target, rootVars, varyingVars, depth + 1);
  if (varRef[2] !== undefined) return resolveStaticCssValue(varRef[2], rootVars, varyingVars, depth + 1);
  return undefined;
}

/** Parse a static length or simple `calc(a + b)` / `calc(a - b)` / `calc(a * n)` / `calc(a / n)` (e.g. shadcn/ui `calc(var(--radius) - 4px)`). */
function parseStaticLengthPx(
  raw: string,
  rootVars: Map<string, string>,
  varyingVars: Set<string>,
  rootFontSize: number,
  allowRem: boolean,
  depth = 0,
): number | undefined {
  if (depth > 6) return undefined;
  const resolved = resolveStaticCssValue(raw, rootVars, varyingVars, depth);
  if (resolved === undefined) return undefined;
  const direct = parseLengthPx(resolved, rootFontSize, allowRem);
  if (direct !== undefined) return direct;

  const calc = /^calc\(\s*(.+)\s*\)$/i.exec(resolved);
  if (!calc) return undefined;
  const expr = calc[1].trim();

  // Split top-level ` + ` / ` - ` (outside nested parens)
  let parens = 0;
  let splitAt = -1;
  let op = "";
  for (let i = 1; i < expr.length - 1; i += 1) {
    const ch = expr[i];
    if (ch === "(") parens += 1;
    else if (ch === ")") parens = Math.max(0, parens - 1);
    else if (parens === 0 && (ch === "+" || ch === "-") && /\s/.test(expr[i - 1]) && /\s/.test(expr[i + 1])) {
      splitAt = i;
      op = ch;
    }
  }
  if (splitAt > 0) {
    const left = parseStaticLengthPx(expr.slice(0, splitAt), rootVars, varyingVars, rootFontSize, allowRem, depth + 1);
    const right = parseStaticLengthPx(expr.slice(splitAt + 1), rootVars, varyingVars, rootFontSize, allowRem, depth + 1);
    if (left === undefined || right === undefined) return undefined;
    const out = op === "+" ? left + right : left - right;
    return Number.isFinite(out) ? Math.round(out * 1000) / 1000 : undefined;
  }

  // Split top-level `*` / `/`
  parens = 0;
  for (let i = 1; i < expr.length - 1; i += 1) {
    const ch = expr[i];
    if (ch === "(") parens += 1;
    else if (ch === ")") parens = Math.max(0, parens - 1);
    else if (parens === 0 && (ch === "*" || ch === "/")) {
      const a = expr.slice(0, i).trim();
      const b = expr.slice(i + 1).trim();
      const aPx = parseStaticLengthPx(a, rootVars, varyingVars, rootFontSize, allowRem, depth + 1);
      const bNum = /^-?(?:\d+\.?\d*|\.\d+)$/.test(b) ? parseFloat(b) : undefined;
      if (aPx !== undefined && bNum !== undefined && (ch === "*" || bNum !== 0)) {
        const out = ch === "*" ? aPx * bNum : aPx / bNum;
        return Number.isFinite(out) ? Math.round(out * 1000) / 1000 : undefined;
      }
      if (ch === "*") {
        const aNum = /^-?(?:\d+\.?\d*|\.\d+)$/.test(a) ? parseFloat(a) : undefined;
        const bPx = parseStaticLengthPx(b, rootVars, varyingVars, rootFontSize, allowRem, depth + 1);
        if (aNum !== undefined && bPx !== undefined) {
          const out = aNum * bPx;
          return Number.isFinite(out) ? Math.round(out * 1000) / 1000 : undefined;
        }
      }
    }
  }
  return undefined;
}

/** Extract root html/:root font-size if static and != 16px. Marks `dynamic` for responsive/clamp/vw root sizes. */
function extractRootFontSize(builtCss: string): { px?: number; dynamic?: boolean } {
  let root: postcss.Root;
  try {
    root = postcss.parse(builtCss);
  } catch {
    return {};
  }
  let found: number | undefined;
  let dynamic = false;
  root.walkDecls("font-size", (d) => {
    const parent = d.parent;
    if (!parent || parent.type !== "rule") return;
    const sel = (parent as Rule).selector.trim();
    if (!/^(?:html|:root)(?:\s*,\s*(?:html|:root|body))*$/.test(sel)) return;
    for (let up = parent.parent as Container | undefined; up && up.type !== "root"; up = up.parent as Container | undefined) {
      if (up.type === "atrule" && /^(?:media|container)$/i.test((up as AtRule).name)) {
        dynamic = true;
        return;
      }
    }
    const v = d.value.trim();
    const pct = /^(\d+(?:\.\d+)?)%$/.exec(v);
    if (pct) { found = Math.round((parseFloat(pct[1]) / 100) * 16 * 1000) / 1000; return; }
    const px = parseLengthPx(v, 16);
    if (px !== undefined && px > 0) { found = px; return; }
    if (!/^(?:inherit|initial|unset)$/i.test(v)) dynamic = true;
  });
  return { px: !dynamic && found && Math.abs(found - 16) > 1e-6 ? found : undefined, dynamic };
}

function isInThemeLayer(node: Container | undefined): boolean {
  let inTheme = false;
  for (let up = node; up && up.type !== "root"; up = up.parent as Container | undefined) {
    if (up.type === "atrule") {
      const { name, params } = up as AtRule;
      if (/^(?:media|container)$/i.test(name)) return false;
      if (name === "layer" && /\btheme\b/.test(params)) inTheme = true;
    } else if (up.type === "rule") {
      if (!isRootSelector((up as Rule).selector)) return false;
    }
  }
  return inTheme;
}

/** Collect `:root, :host` custom properties, separating `@layer theme` vars from plain `:root` vars and detecting theme-varying vars. */
function collectCssVars(
  sourceSheets: string[],
  builtCss: string,
): {
  rootVars: Map<string, string>;
  plainRootVars: Map<string, string>;
  themeLayerVars: Map<string, string>;
  varyingVars: Set<string>;
} {
  const rootVars = new Map<string, string>();
  const plainRootVars = new Map<string, string>();
  const themeLayerVars = new Map<string, string>();
  const varyingVars = new Set<string>();

  const scan = (css: string, isBuilt: boolean) => {
    let root: postcss.Root;
    try {
      root = postcss.parse(css);
    } catch {
      return;
    }
    root.walkDecls((d) => {
      if (!d.prop.startsWith("--")) return;
      for (let up = d.parent as Container | undefined; up && up.type !== "root"; up = up.parent as Container | undefined) {
        if (up.type === "atrule" && (up as AtRule).name === "theme") return;
      }
      const val = d.value.trim();
      if (isVaryingScope(d.parent as Container | undefined)) {
        const prev = rootVars.get(d.prop);
        if (prev === undefined || prev !== val) varyingVars.add(d.prop);
        return;
      }
      if (isBuilt && isInThemeLayer(d.parent as Container | undefined)) {
        themeLayerVars.set(d.prop, val);
      } else {
        plainRootVars.set(d.prop, val);
      }
      if (!varyingVars.has(d.prop)) {
        rootVars.set(d.prop, val);
      }
    });
  };

  for (const css of sourceSheets) scan(css, false);
  scan(builtCss, true);
  return { rootVars, plainRootVars, themeLayerVars, varyingVars };
}

/* ─── Static AST extraction for Tailwind v3 tailwind.config.{js,cjs,mjs,ts} ─── */

function unwrapExpr(node: Node | null | undefined, constants: Map<string, Node>, depth = 0): Node | undefined {
  if (!node || depth > 8) return undefined;
  if (node.type === "ParenthesizedExpression" || node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression") {
    return unwrapExpr(node.expression, constants, depth + 1);
  }
  if (node.type === "Identifier") {
    const bound = constants.get(node.name);
    return bound ? unwrapExpr(bound, constants, depth + 1) : node;
  }
  return node;
}

function propKeyName(key: Node, computed: boolean): string | undefined {
  if (computed) {
    if (key.type === "StringLiteral") return key.value;
    if (key.type === "NumericLiteral") return String(key.value);
    return undefined;
  }
  if (key.type === "Identifier") return key.name;
  if (key.type === "StringLiteral") return key.value;
  if (key.type === "NumericLiteral") return String(key.value);
  return undefined;
}

function getObjProp(obj: Node | undefined, name: string, constants: Map<string, Node>): { found: boolean; node?: Node; dynamic?: boolean } {
  const target = unwrapExpr(obj, constants);
  if (!target || target.type !== "ObjectExpression") return { found: false };
  let dynamic = false;
  for (const prop of target.properties.toReversed()) {
    if (prop.type === "SpreadElement") { dynamic = true; continue; }
    if (prop.type !== "ObjectProperty") continue;
    const key = propKeyName(prop.key, prop.computed);
    if (key === name) return { found: true, node: unwrapExpr(prop.value, constants), dynamic };
  }
  return { found: false, dynamic };
}

function staticString(node: Node | undefined, constants: Map<string, Node>): string | undefined {
  const n = unwrapExpr(node, constants);
  if (!n) return undefined;
  if (n.type === "StringLiteral") return n.value;
  if (n.type === "TemplateLiteral" && n.expressions.length === 0) return n.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

function extractLengthMap(
  node: Node | undefined,
  constants: Map<string, Node>,
  rootFontSize: number,
  allowRem: boolean,
): { tokens: Record<string, number>; unset: string[]; dynamic: boolean } {
  const obj = unwrapExpr(node, constants);
  if (!obj || obj.type !== "ObjectExpression") return { tokens: {}, unset: [], dynamic: true };
  const tokens: Record<string, number> = {};
  const unset = new Set<string>();
  let dynamic = false;
  for (const prop of obj.properties) {
    if (prop.type !== "ObjectProperty") { dynamic = true; continue; }
    const key = propKeyName(prop.key, prop.computed);
    if (!key || !TOKEN_KEY.test(key)) { dynamic = true; continue; }
    const val = staticString(prop.value, constants);
    if (val === undefined) {
      const unwrapped = unwrapExpr(prop.value, constants);
      if (unwrapped?.type === "NumericLiteral" && unwrapped.value === 0) {
        tokens[key] = 0;
        unset.delete(key);
        continue;
      }
      dynamic = true;
      delete tokens[key];
      unset.add(key);
      continue;
    }
    const px = parseLengthPx(val, rootFontSize, allowRem);
    if (px !== undefined && px >= 0) {
      tokens[key] = px;
      unset.delete(key);
    } else {
      delete tokens[key];
      unset.add(key);
    }
  }
  return { tokens, unset: [...unset], dynamic };
}

function extractFontSizeMap(
  node: Node | undefined,
  constants: Map<string, Node>,
  rootFontSize: number,
  allowRem: boolean,
): { tokens: Record<string, { px: number; lineHeight?: string }>; unset: string[]; dynamic: boolean } {
  const obj = unwrapExpr(node, constants);
  if (!obj || obj.type !== "ObjectExpression") return { tokens: {}, unset: [], dynamic: true };
  const tokens: Record<string, { px: number; lineHeight?: string }> = {};
  const unset = new Set<string>();
  let dynamic = false;
  for (const prop of obj.properties) {
    if (prop.type !== "ObjectProperty") { dynamic = true; continue; }
    const key = propKeyName(prop.key, prop.computed);
    if (!key || !TOKEN_KEY.test(key)) { dynamic = true; continue; }
    const val = unwrapExpr(prop.value, constants);
    const asStr = staticString(val, constants);
    if (asStr !== undefined) {
      const px = parseLengthPx(asStr, rootFontSize, allowRem);
      if (px !== undefined && px >= 0) {
        tokens[key] = { px };
        unset.delete(key);
      } else {
        delete tokens[key];
        unset.add(key);
      }
      continue;
    }
    if (val?.type === "ArrayExpression" && val.elements.length >= 1) {
      const first = staticString(val.elements[0] ?? undefined, constants);
      const px = parseLengthPx(first, rootFontSize, allowRem);
      if (px === undefined || px < 0) {
        dynamic = true;
        delete tokens[key];
        unset.add(key);
        continue;
      }
      let lineHeight: string | undefined;
      const second = unwrapExpr(val.elements[1] ?? undefined, constants);
      const lhStr = staticString(second, constants);
      if (lhStr !== undefined) lineHeight = lhStr;
      else if (second?.type === "ObjectExpression") {
        const lhProp = getObjProp(second, "lineHeight", constants);
        lineHeight = staticString(lhProp.node, constants);
      }
      if (lineHeight && lineHeight.length > 64) lineHeight = undefined;
      tokens[key] = { px, ...(lineHeight ? { lineHeight } : {}) };
      unset.delete(key);
      continue;
    }
    dynamic = true;
    delete tokens[key];
    unset.add(key);
  }
  return { tokens, unset: [...unset], dynamic };
}

function extractColorMap(
  node: Node | undefined,
  constants: Map<string, Node>,
  prefixKey = "",
  depth = 0,
): { tokens: Record<string, string>; unset: string[]; dynamic: boolean } {
  if (depth > 4) return { tokens: {}, unset: [], dynamic: true };
  const obj = unwrapExpr(node, constants);
  if (!obj || obj.type !== "ObjectExpression") return { tokens: {}, unset: [], dynamic: true };
  const tokens: Record<string, string> = {};
  const unset = new Set<string>();
  let dynamic = false;
  for (const prop of obj.properties) {
    if (prop.type !== "ObjectProperty") { dynamic = true; continue; }
    const key = propKeyName(prop.key, prop.computed);
    if (!key) { dynamic = true; continue; }
    const fullKey = !prefixKey ? key : key === "DEFAULT" ? prefixKey : `${prefixKey}-${key}`;
    const str = staticString(prop.value, constants);
    if (str !== undefined) {
      const norm = normalizeColor(str);
      if (norm && (norm.kind === "hex" || norm.kind === "transparent" || norm.kind === "oklch") && TOKEN_KEY.test(fullKey)) {
        tokens[fullKey] = norm.value;
        unset.delete(fullKey);
      } else if (TOKEN_KEY.test(fullKey)) {
        delete tokens[fullKey];
        unset.add(fullKey);
      }
      continue;
    }
    const nested = unwrapExpr(prop.value, constants);
    if (nested?.type === "ObjectExpression") {
      const sub = extractColorMap(nested, constants, fullKey, depth + 1);
      for (const k of sub.unset) { delete tokens[k]; unset.add(k); }
      for (const [k, v] of Object.entries(sub.tokens)) { tokens[k] = v; unset.delete(k); }
      if (sub.dynamic) dynamic = true;
    } else {
      dynamic = true;
      if (!prefixKey && Object.hasOwn(V3_PALETTE, key)) {
        unset.add(key);
        for (const shade of SHADES) {
          delete tokens[`${key}-${shade}`];
          unset.add(`${key}-${shade}`);
        }
      } else if (TOKEN_KEY.test(fullKey)) {
        delete tokens[fullKey];
        unset.add(fullKey);
      }
    }
  }
  return { tokens, unset: [...unset], dynamic };
}

const CORE_PLUGINS = ["padding", "gap", "borderRadius", "fontSize", "textColor", "backgroundColor", "borderColor"] as const;

type V3ConfigResult = {
  radii: Record<string, number>;
  theme: TailwindTheme;
};

function parseV3Config(source: string, rootFontSize: number, allowRem: boolean): V3ConfigResult {
  const radii: Record<string, number> = {};
  const theme: TailwindTheme = {};
  let program: ReturnType<typeof parse>["program"];
  try {
    program = parse(source, { sourceType: "unambiguous", plugins: ["typescript"] }).program;
  } catch {
    theme.replaceSpacing = true;
    theme.replaceRadii = true;
    theme.replaceFontSizes = true;
    theme.replaceColors = true;
    return { radii, theme };
  }

  const constants = new Map<string, Node>();
  let exported: Node | undefined;
  for (const stmt of program.body) {
    if (stmt.type === "VariableDeclaration" && (stmt.kind === "const" || stmt.kind === "let" || stmt.kind === "var")) {
      for (const decl of stmt.declarations) {
        if (decl.id.type === "Identifier" && decl.init) constants.set(decl.id.name, decl.init);
      }
    } else if (stmt.type === "ExportDefaultDeclaration") {
      exported = stmt.declaration;
    } else if (stmt.type === "ExpressionStatement" && stmt.expression.type === "AssignmentExpression") {
      const { left, right, operator } = stmt.expression;
      if (operator === "=" && left.type === "MemberExpression" && !left.computed
        && left.object.type === "Identifier" && left.object.name === "module"
        && left.property.type === "Identifier" && left.property.name === "exports") {
        exported = right;
      }
    }
  }

  const config = unwrapExpr(exported, constants);
  if (!config || config.type !== "ObjectExpression") {
    theme.replaceSpacing = true;
    theme.replaceRadii = true;
    theme.replaceFontSizes = true;
    theme.replaceColors = true;
    return { radii, theme };
  }

  const prefixProp = getObjProp(config, "prefix", constants);
  if (prefixProp.found) {
    const val = staticString(prefixProp.node, constants);
    if (val === undefined || val.length > 32) theme.unsafe = true;
    else if (val.length > 0) theme.prefix = val;
  }

  const sepProp = getObjProp(config, "separator", constants);
  if (sepProp.found) {
    const val = staticString(sepProp.node, constants);
    if (val === undefined || val.length > 8) theme.unsafe = true;
    else if (val !== ":") theme.separator = val;
  }

  const impProp = getObjProp(config, "important", constants);
  if (impProp.found && impProp.node?.type === "BooleanLiteral" && impProp.node.value === true) {
    theme.important = true;
  }

  const coreProp = getObjProp(config, "corePlugins", constants);
  if (coreProp.found && coreProp.node) {
    const disabled = new Set<string>();
    if (coreProp.node.type === "BooleanLiteral" && coreProp.node.value === false) {
      for (const p of CORE_PLUGINS) disabled.add(p);
    } else if (coreProp.node.type === "ObjectExpression") {
      for (const p of CORE_PLUGINS) {
        const entry = getObjProp(coreProp.node, p, constants);
        if (entry.found && entry.node?.type === "BooleanLiteral" && entry.node.value === false) disabled.add(p);
      }
    } else if (coreProp.node.type === "ArrayExpression") {
      const enabled = new Set<string>();
      let allStatic = true;
      for (const el of coreProp.node.elements) {
        const s = staticString(el ?? undefined, constants);
        if (s !== undefined) enabled.add(s);
        else allStatic = false;
      }
      if (allStatic) {
        for (const p of CORE_PLUGINS) if (!enabled.has(p)) disabled.add(p);
      }
    }
    if (disabled.size) theme.disabled = [...disabled];
  }

  const themeObj = getObjProp(config, "theme", constants).node;
  const extendObj = getObjProp(themeObj, "extend", constants).node;

  const readLenSection = (section: string): { replace?: boolean; tokens: Record<string, number>; unset?: string[] } | undefined => {
    const rep = getObjProp(themeObj, section, constants);
    const ext = getObjProp(extendObj, section, constants);
    if (!rep.found && !ext.found) return undefined;
    const tokens: Record<string, number> = {};
    const unset = new Set<string>();
    let replace = false;
    if (rep.found) {
      replace = true;
      Object.assign(tokens, extractLengthMap(rep.node, constants, rootFontSize, allowRem).tokens);
    }
    if (ext.found) {
      const res = extractLengthMap(ext.node, constants, rootFontSize, allowRem);
      for (const k of res.unset) { delete tokens[k]; if (!replace) unset.add(k); }
      for (const [k, v] of Object.entries(res.tokens)) { tokens[k] = v; unset.delete(k); }
    }
    const unsetArr = [...unset];
    return replace || Object.keys(tokens).length || unsetArr.length
      ? { ...(replace ? { replace: true } : {}), tokens, ...(unsetArr.length ? { unset: unsetArr } : {}) }
      : undefined;
  };

  const spacing = readLenSection("spacing");
  if (spacing) {
    if (spacing.replace) theme.replaceSpacing = true;
    if (Object.keys(spacing.tokens).length) theme.spacing = spacing.tokens;
    if (spacing.unset?.length) theme.unsetSpacing = spacing.unset;
  }
  const padding = readLenSection("padding");
  if (padding) theme.padding = padding;
  const gap = readLenSection("gap");
  if (gap) theme.gap = gap;

  const borderRadius = readLenSection("borderRadius");
  if (borderRadius) {
    if (borderRadius.replace) theme.replaceRadii = true;
    Object.assign(radii, borderRadius.tokens);
    if (borderRadius.unset?.length) theme.unsetRadii = borderRadius.unset;
  }

  const fsRep = getObjProp(themeObj, "fontSize", constants);
  const fsExt = getObjProp(extendObj, "fontSize", constants);
  if (fsRep.found || fsExt.found) {
    const tokens: Record<string, { px: number; lineHeight?: string }> = {};
    const unset = new Set<string>();
    if (fsRep.found) {
      theme.replaceFontSizes = true;
      Object.assign(tokens, extractFontSizeMap(fsRep.node, constants, rootFontSize, allowRem).tokens);
    }
    if (fsExt.found) {
      const res = extractFontSizeMap(fsExt.node, constants, rootFontSize, allowRem);
      for (const k of res.unset) { delete tokens[k]; if (!theme.replaceFontSizes) unset.add(k); }
      for (const [k, v] of Object.entries(res.tokens)) { tokens[k] = v; unset.delete(k); }
    }
    if (Object.keys(tokens).length) theme.fontSizes = tokens;
    if (unset.size) theme.unsetFontSizes = [...unset];
  }

  const readColorSection = (section: string): { replace?: boolean; tokens: Record<string, string>; unset?: string[] } | undefined => {
    const rep = getObjProp(themeObj, section, constants);
    const ext = getObjProp(extendObj, section, constants);
    if (!rep.found && !ext.found) return undefined;
    const tokens: Record<string, string> = {};
    const unset = new Set<string>();
    let replace = false;
    if (rep.found) {
      replace = true;
      Object.assign(tokens, extractColorMap(rep.node, constants).tokens);
    }
    if (ext.found) {
      const res = extractColorMap(ext.node, constants);
      for (const k of res.unset) { delete tokens[k]; if (!replace) unset.add(k); }
      for (const [k, v] of Object.entries(res.tokens)) { tokens[k] = v; unset.delete(k); }
    }
    const unsetArr = [...unset];
    return replace || Object.keys(tokens).length || unsetArr.length
      ? { ...(replace ? { replace: true } : {}), tokens, ...(unsetArr.length ? { unset: unsetArr } : {}) }
      : undefined;
  };

  const colors = readColorSection("colors");
  if (colors) {
    if (colors.replace) theme.replaceColors = true;
    if (Object.keys(colors.tokens).length) theme.colors = colors.tokens;
    if (colors.unset?.length) theme.unsetColors = colors.unset;
  }
  const textColors = readColorSection("textColor");
  if (textColors) theme.textColors = textColors;
  const bgColors = readColorSection("backgroundColor");
  if (bgColors) theme.bgColors = bgColors;
  const borderColors = readColorSection("borderColor");
  if (borderColors) theme.borderColors = borderColors;

  return { radii, theme };
}

/* ─── Zod cap sanitization (matches lib/cloud/runner/editor.ts bounds) ─── */

function capNumMap(map: Record<string, number> | undefined, max: number): Record<string, number> | undefined {
  if (!map) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(map)) {
    if (count >= max) break;
    if (!TOKEN_KEY.test(k) || !Number.isFinite(v) || v < 0) continue;
    out[k] = v;
    count += 1;
  }
  return count ? out : undefined;
}

function capStrMap(map: Record<string, string> | undefined, max: number): Record<string, string> | undefined {
  if (!map) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(map)) {
    if (count >= max) break;
    if (!TOKEN_KEY.test(k) || !v || v.length > 128) continue;
    out[k] = v;
    count += 1;
  }
  return count ? out : undefined;
}

function capKeys(list: string[] | undefined, max: number): { keys?: string[]; overflow: boolean } {
  if (!list?.length) return { overflow: false };
  const valid = [...new Set(list)].filter(k => TOKEN_KEY.test(k));
  if (valid.length > max) return { overflow: true };
  return { keys: valid.length ? valid : undefined, overflow: false };
}

function sanitizeTheme(
  rawRadii: Record<string, number>,
  rawTheme: TailwindTheme,
): { radii: Record<string, number>; theme?: TailwindTheme } {
  const radii = capNumMap(rawRadii, 256) ?? {};
  const theme: TailwindTheme = {};

  if (rawTheme.prefix !== undefined) {
    if (rawTheme.prefix.length > 32) theme.unsafe = true;
    else if (rawTheme.prefix.length > 0) theme.prefix = rawTheme.prefix;
  }
  if (rawTheme.separator !== undefined) {
    if (rawTheme.separator.length > 8) theme.unsafe = true;
    else if (rawTheme.separator.length > 0) theme.separator = rawTheme.separator;
  }
  if (rawTheme.important) theme.important = true;
  if (rawTheme.rootFontSize !== undefined && Number.isFinite(rawTheme.rootFontSize) && rawTheme.rootFontSize > 0 && rawTheme.rootFontSize <= 256) {
    theme.rootFontSize = rawTheme.rootFontSize;
  }
  if (rawTheme.dynamicRootFontSize) theme.dynamicRootFontSize = true;
  if (rawTheme.unsafe) theme.unsafe = true;

  const spacing = capNumMap(rawTheme.spacing, 256);
  const unsetSpacing = capKeys(rawTheme.unsetSpacing, 256);
  if (rawTheme.replaceSpacing || unsetSpacing.overflow) theme.replaceSpacing = true;
  if (spacing) theme.spacing = spacing;
  if (!theme.replaceSpacing && unsetSpacing.keys) theme.unsetSpacing = unsetSpacing.keys;

  const capNumSection = (sec: TailwindTheme["padding"]): TailwindTheme["padding"] => {
    if (!sec) return undefined;
    const tokens = capNumMap(sec.tokens, 256) ?? {};
    const unset = capKeys(sec.unset, 256);
    const replace = Boolean(sec.replace || unset.overflow);
    if (!replace && !Object.keys(tokens).length && !unset.keys) return undefined;
    return { ...(replace ? { replace: true } : {}), tokens, ...(!replace && unset.keys ? { unset: unset.keys } : {}) };
  };
  const padding = capNumSection(rawTheme.padding);
  if (padding) theme.padding = padding;
  const gap = capNumSection(rawTheme.gap);
  if (gap) theme.gap = gap;

  const unsetRadii = capKeys(rawTheme.unsetRadii, 256);
  if (rawTheme.replaceRadii || unsetRadii.overflow) theme.replaceRadii = true;
  if (!theme.replaceRadii && unsetRadii.keys) theme.unsetRadii = unsetRadii.keys;

  if (rawTheme.fontSizes) {
    const out: NonNullable<TailwindTheme["fontSizes"]> = {};
    let count = 0;
    for (const [k, v] of Object.entries(rawTheme.fontSizes)) {
      if (count >= 128) break;
      if (!TOKEN_KEY.test(k) || !Number.isFinite(v.px) || v.px < 0) continue;
      const lh = v.lineHeight && v.lineHeight.length <= 64 ? v.lineHeight : undefined;
      out[k] = { px: v.px, ...(lh ? { lineHeight: lh } : {}) };
      count += 1;
    }
    if (count) theme.fontSizes = out;
  }
  const unsetFontSizes = capKeys(rawTheme.unsetFontSizes, 128);
  if (rawTheme.replaceFontSizes || unsetFontSizes.overflow) theme.replaceFontSizes = true;
  if (!theme.replaceFontSizes && unsetFontSizes.keys) theme.unsetFontSizes = unsetFontSizes.keys;

  const colors = capStrMap(rawTheme.colors, 512);
  const unsetColors = capKeys(rawTheme.unsetColors, 512);
  if (rawTheme.replaceColors || unsetColors.overflow) theme.replaceColors = true;
  if (colors) theme.colors = colors;
  if (!theme.replaceColors && unsetColors.keys) theme.unsetColors = unsetColors.keys;

  const capStrSection = (sec: TailwindTheme["textColors"]): TailwindTheme["textColors"] => {
    if (!sec) return undefined;
    const tokens = capStrMap(sec.tokens, 512) ?? {};
    const unset = capKeys(sec.unset, 512);
    const replace = Boolean(sec.replace || unset.overflow);
    if (!replace && !Object.keys(tokens).length && !unset.keys) return undefined;
    return { ...(replace ? { replace: true } : {}), tokens, ...(!replace && unset.keys ? { unset: unset.keys } : {}) };
  };
  const textColors = capStrSection(rawTheme.textColors);
  if (textColors) theme.textColors = textColors;
  const bgColors = capStrSection(rawTheme.bgColors);
  if (bgColors) theme.bgColors = bgColors;
  const borderColors = capStrSection(rawTheme.borderColors);
  if (borderColors) theme.borderColors = borderColors;

  if (rawTheme.disabled?.length) {
    const disabled = [...new Set(rawTheme.disabled)].filter(d => d.length > 0 && d.length <= 64).slice(0, 32);
    if (disabled.length) theme.disabled = disabled;
  }

  return { radii, theme: Object.keys(theme).length ? theme : undefined };
}

/* ─── Main extraction entry point ─── */

export function extractTailwindTheme(
  folder: string,
  builtCss: string,
  entryCssFiles: string[] = [],
): ExtractedTailwind {
  const built = detectTailwindInCss(builtCss);
  const cssFiles = collectCssGraph(folder, entryCssFiles);
  const deps = readPackageDeps(folder);

  let cssV4Import = false;
  let cssV3Directive = false;
  let v4Prefix: string | undefined;
  let v4Important = false;
  let cssConfigPath: string | undefined;

  for (const { path: filePath, content } of cssFiles) {
    for (const m of content.matchAll(/@import\s+["']tailwindcss(?:\/(?:index\.css|utilities(?:\.css)?|theme(?:\.css)?))?["']([^;]*);/g)) {
      cssV4Import = true;
      const modifiers = m[1] ?? "";
      const pm = /\bprefix\(\s*([\w-]+)\s*\)/.exec(modifiers);
      if (pm) v4Prefix = pm[1];
      if (/\bimportant\b/.test(modifiers)) v4Important = true;
    }
    if (/@tailwind\s+(?:base|components|utilities)\b/.test(content)) cssV3Directive = true;
    const cm = /@config\s+["']([^"']+)["']/.exec(content);
    if (cm && !cssConfigPath) {
      const candidate = resolve(dirname(filePath), cm[1]);
      if (existsSync(candidate)) cssConfigPath = candidate;
    }
  }

  const twPkg = deps.tailwindcss ?? "";
  const hasTwV4Pkg = Boolean(deps["@tailwindcss/postcss"] || deps["@tailwindcss/vite"] || deps["@tailwindcss/turbopack"])
    || /(?:^|[^\d])4\./.test(twPkg);
  const configFile = findTailwindConfig(folder, cssConfigPath);
  const hasPostcssTw = hasPostcssTailwindPlugin(folder);

  const isV4 = built.v4 || (cssV4Import && (/@layer utilities\b|--spacing|--tw-/.test(builtCss) || hasTwV4Pkg));
  const isV3 = !isV4 && (built.v3 || (cssV3Directive && (Boolean(configFile) || hasPostcssTw || /--tw-/.test(builtCss))));

  if (!isV4 && !isV3) {
    return { tailwind: false, v4: false, step: 0, radii: {} };
  }

  const rootInfo = extractRootFontSize(builtCss);
  const allowRem = !rootInfo.dynamic;
  const rootFontSize = rootInfo.px ?? 16;

  // ── Tailwind v3 ──
  if (isV3) {
    const step = allowRem ? Math.round(0.25 * rootFontSize * 1000) / 1000 : 0;
    const configText = configFile ? safeRead(configFile) : undefined;
    const parsed = configText ? parseV3Config(configText, rootFontSize, allowRem) : { radii: {}, theme: {} as TailwindTheme };
    if (rootInfo.px !== undefined) parsed.theme.rootFontSize = rootInfo.px;
    if (rootInfo.dynamic) parsed.theme.dynamicRootFontSize = true;
    const clean = sanitizeTheme(parsed.radii, parsed.theme);
    return { tailwind: true, v4: false, step, radii: clean.radii, ...(clean.theme ? { theme: clean.theme } : {}) };
  }

  // ── Tailwind v4 ──
  const { rootVars, plainRootVars, themeLayerVars, varyingVars } = collectCssVars(cssFiles.map(c => c.content), builtCss);

  // Fallback prefix detection ONLY from `@layer theme` vars, and NEVER when `@import "tailwindcss"` was parsed without `prefix(...)` or any unprefixed `@layer theme` var exists.
  const hasUnprefixedThemeVar = [...themeLayerVars.keys()].some(k =>
    /^--(?:spacing|color-|radius-|text-|font-|default-font-family)/.test(k));
  if (!v4Prefix && !cssV4Import && !hasUnprefixedThemeVar) {
    for (const key of themeLayerVars.keys()) {
      const m = /^--([a-z][\w-]*)-(?:spacing|default-font-family|font-sans|color-white|color-black)$/.exec(key);
      if (m) { v4Prefix = m[1]; break; }
    }
  }

  const radii: Record<string, number> = {};
  const theme: TailwindTheme = {};
  if (cssConfigPath) {
    const cfg = safeRead(cssConfigPath);
    if (cfg) {
      const legacy = parseV3Config(cfg, rootFontSize, allowRem);
      Object.assign(radii, legacy.radii);
      Object.assign(theme, legacy.theme);
    }
  }
  if (v4Prefix) theme.prefix = v4Prefix;
  if (v4Important) theme.important = true;
  if (rootInfo.px !== undefined) theme.rootFontSize = rootInfo.px;
  if (rootInfo.dynamic) theme.dynamicRootFontSize = true;

  let step = allowRem ? Math.round(0.25 * rootFontSize * 1000) / 1000 : 0;
  const customSpacing: Record<string, number> = { ...theme.spacing };
  const unsetSpacing = new Set<string>(theme.unsetSpacing ?? []);
  const unsetRadii = new Set<string>(theme.unsetRadii ?? []);
  const customFontSizes: Record<string, { px: number; lineHeight?: string }> = { ...theme.fontSizes };
  const unsetFontSizes = new Set<string>(theme.unsetFontSizes ?? []);
  const pendingLineHeights = new Map<string, string>();
  const customColors: Record<string, string> = { ...theme.colors };
  const unsetColors = new Set<string>(theme.unsetColors ?? []);

  const defaultRadiiMap = new Map<string, number>(V4_RADII.map(([k, r]) => [k, Math.round(r * rootFontSize * 1000) / 1000]));
  const defaultFontSizeMap = new Map<string, { px: number; lh: string }>(
    DEFAULT_FONT_SIZES.map(f => [f.key, { px: Math.round(f.rem * rootFontSize * 1000) / 1000, lh: f.v4LineHeight }]),
  );

  // Apply a single v4 theme declaration (from `@theme`, `@layer theme`, or a runtime override of an existing default var).
  const applyThemeDecl = (prop: string, rawVal: string, fromSourceTheme: boolean) => {
    const val = rawVal.trim();
    if (val === "initial") {
      if (prop === "--*") {
        theme.replaceSpacing = true;
        theme.replaceRadii = true;
        theme.replaceFontSizes = true;
        theme.replaceColors = true;
        step = 0;
        for (const k of Object.keys(radii)) delete radii[k];
        for (const k of Object.keys(customSpacing)) delete customSpacing[k];
        for (const k of Object.keys(customFontSizes)) delete customFontSizes[k];
        for (const k of Object.keys(customColors)) delete customColors[k];
        unsetSpacing.clear();
        unsetRadii.clear();
        unsetFontSizes.clear();
        unsetColors.clear();
      } else if (prop === "--spacing-*") {
        theme.replaceSpacing = true;
        for (const k of Object.keys(customSpacing)) delete customSpacing[k];
        unsetSpacing.clear();
      } else if (prop === "--spacing") {
        step = 0;
        theme.replaceSpacing = true;
      } else if (prop === "--radius-*") {
        theme.replaceRadii = true;
        for (const k of Object.keys(radii)) delete radii[k];
        unsetRadii.clear();
      } else if (prop === "--text-*") {
        theme.replaceFontSizes = true;
        for (const k of Object.keys(customFontSizes)) delete customFontSizes[k];
        unsetFontSizes.clear();
      } else if (prop === "--color-*") {
        theme.replaceColors = true;
        for (const k of Object.keys(customColors)) delete customColors[k];
        unsetColors.clear();
      } else if (prop.startsWith("--spacing-")) {
        const key = prop.slice("--spacing-".length);
        if (TOKEN_KEY.test(key)) { delete customSpacing[key]; unsetSpacing.add(key); }
      } else if (prop === "--radius") {
        delete radii.DEFAULT;
        unsetRadii.add("DEFAULT");
      } else if (prop.startsWith("--radius-")) {
        const key = prop.slice("--radius-".length);
        if (TOKEN_KEY.test(key)) { delete radii[key]; unsetRadii.add(key); }
      } else if (prop.startsWith("--text-") && !prop.slice("--text-".length).includes("--")) {
        const key = prop.slice("--text-".length);
        if (TOKEN_KEY.test(key)) { delete customFontSizes[key]; unsetFontSizes.add(key); }
      } else if (prop.startsWith("--color-")) {
        const key = prop.slice("--color-".length);
        if (TOKEN_KEY.test(key)) { delete customColors[key]; unsetColors.add(key); }
      }
      return;
    }

    if (prop === "--spacing") {
      const px = parseStaticLengthPx(val, rootVars, varyingVars, rootFontSize, allowRem);
      if (px !== undefined && px > 0) step = px;
      else step = 0;
      return;
    }
    if (prop.startsWith("--spacing-")) {
      const key = prop.slice("--spacing-".length);
      if (!TOKEN_KEY.test(key)) return;
      const px = parseStaticLengthPx(val, rootVars, varyingVars, rootFontSize, allowRem);
      if (px !== undefined && px >= 0) {
        customSpacing[key] = px;
        unsetSpacing.delete(key);
      } else {
        delete customSpacing[key];
        unsetSpacing.add(key);
      }
      return;
    }
    if (prop === "--radius") {
      const px = parseStaticLengthPx(val, rootVars, varyingVars, rootFontSize, allowRem);
      if (px !== undefined && px >= 0) {
        radii.DEFAULT = px;
        unsetRadii.delete("DEFAULT");
      } else {
        delete radii.DEFAULT;
        unsetRadii.add("DEFAULT");
      }
      return;
    }
    if (prop.startsWith("--radius-")) {
      const key = prop.slice("--radius-".length);
      if (!TOKEN_KEY.test(key)) return;
      const px = parseStaticLengthPx(val, rootVars, varyingVars, rootFontSize, allowRem);
      if (px !== undefined && px >= 0) {
        unsetRadii.delete(key);
        if (fromSourceTheme || !allowRem || defaultRadiiMap.get(key) !== px) radii[key] = px;
      } else {
        delete radii[key];
        unsetRadii.add(key);
      }
      return;
    }
    if (prop.startsWith("--text-")) {
      const rest = prop.slice("--text-".length);
      const lhMatch = /^([\w.-]+)--line-height$/.exec(rest);
      if (lhMatch) {
        const resolved = resolveStaticCssValue(val, rootVars, varyingVars);
        if (resolved !== undefined && resolved.length <= 64) pendingLineHeights.set(lhMatch[1], resolved);
        else pendingLineHeights.delete(lhMatch[1]);
        return;
      }
      if (rest.includes("--") || !TOKEN_KEY.test(rest)) return;
      const px = parseStaticLengthPx(val, rootVars, varyingVars, rootFontSize, allowRem);
      if (px !== undefined && px >= 0) {
        unsetFontSizes.delete(rest);
        const def = defaultFontSizeMap.get(rest);
        if (fromSourceTheme || !allowRem || !def || Math.abs(def.px - px) > 1e-6) {
          customFontSizes[rest] = { px, ...(customFontSizes[rest]?.lineHeight ? { lineHeight: customFontSizes[rest].lineHeight } : {}) };
        }
      } else {
        delete customFontSizes[rest];
        unsetFontSizes.add(rest);
      }
      return;
    }
    if (prop.startsWith("--color-")) {
      const key = prop.slice("--color-".length);
      if (!TOKEN_KEY.test(key)) return;
      const resolved = resolveStaticCssValue(val, rootVars, varyingVars);
      const norm = resolved !== undefined ? normalizeColor(resolved) : undefined;
      if (norm && (norm.kind === "hex" || norm.kind === "transparent" || norm.kind === "oklch")) {
        unsetColors.delete(key);
        const def = V4_DEFAULT_COLORS[key];
        const defNorm = def ? normalizeColor(def) : undefined;
        if (fromSourceTheme || !defNorm || defNorm.kind !== norm.kind || defNorm.value !== norm.value) {
          customColors[key] = norm.value;
        }
      } else {
        delete customColors[key];
        unsetColors.add(key);
      }
    }
  };

  // 1) Parse source CSS `@theme` blocks (`@theme default` first, then regular/inline/static `@theme`)
  const declaredInSourceTheme = new Set<string>();
  const inlinedInSourceTheme = new Set<string>();
  for (const pass of ["default", "normal"] as const) {
    for (const { content } of cssFiles) {
      if (!content.includes("@theme")) continue;
      let root: postcss.Root;
      try { root = postcss.parse(content); } catch { continue; }
      root.walkAtRules("theme", (atRule) => {
        const isDefault = /\bdefault\b/.test(atRule.params);
        if ((pass === "default") !== isDefault) return;
        const isInline = /\binline\b/.test(atRule.params);
        atRule.walkDecls((d) => {
          if (!d.prop.startsWith("--")) return;
          declaredInSourceTheme.add(d.prop);
          if (isInline) inlinedInSourceTheme.add(d.prop);
          applyThemeDecl(d.prop, d.value, true);
        });
      });
    }
  }

  const canonicalThemeVar = (prop: string): string | undefined => {
    const varPrefix = v4Prefix ? `--${v4Prefix}-` : "--";
    if (v4Prefix) {
      if (!prop.startsWith(varPrefix)) return undefined;
      const suffix = prop.slice(varPrefix.length);
      return /^(?:spacing|radius|text|color)(?:-|$)/.test(suffix) ? `--${suffix}` : undefined;
    }
    return /^--(?:spacing|radius|text|color)(?:-|$)/.test(prop) ? prop : undefined;
  };

  // 2) Apply `@layer theme` vars from builtCss when not already explicitly declared in source `@theme`
  for (const [prop, val] of themeLayerVars) {
    const canonical = canonicalThemeVar(prop);
    if (!canonical || declaredInSourceTheme.has(canonical)) continue;
    if (varyingVars.has(prop)) {
      applyThemeDecl(canonical, "initial", false);
      continue;
    }
    applyThemeDecl(canonical, val, false);
  }

  // 3) Plain `:root` overrides NEVER invent new utilities (e.g. shadcn/ui `:root { --radius: 0.625rem }` or `:root { --color-brand }`),
  //    but if plain `:root` or a dark/media rule overrides an existing built-in v4 runtime var (`--radius-lg`, `--spacing`, `--color-gray-500`)
  //    that wasn't inlined by `@theme inline`, reflect/shadow it!
  const isBuiltinRuntimeVar = (canonical: string): boolean => {
    if (canonical === "--spacing") return true;
    if (canonical.startsWith("--radius-")) return defaultRadiiMap.has(canonical.slice("--radius-".length));
    if (canonical.startsWith("--text-")) return defaultFontSizeMap.has(canonical.slice("--text-".length));
    if (canonical.startsWith("--color-")) return Object.hasOwn(V4_DEFAULT_COLORS, canonical.slice("--color-".length));
    return false;
  };
  for (const [prop, val] of plainRootVars) {
    const canonical = canonicalThemeVar(prop);
    if (!canonical || !isBuiltinRuntimeVar(canonical) || inlinedInSourceTheme.has(canonical)) continue;
    if (varyingVars.has(prop)) applyThemeDecl(canonical, "initial", false);
    else applyThemeDecl(canonical, val, false);
  }
  for (const prop of varyingVars) {
    const canonical = canonicalThemeVar(prop);
    if (canonical && isBuiltinRuntimeVar(canonical) && !inlinedInSourceTheme.has(canonical)) applyThemeDecl(canonical, "initial", false);
  }

  // Attach any custom `--text-<name>--line-height` declarations
  for (const [key, lh] of pendingLineHeights) {
    if (unsetFontSizes.has(key)) continue;
    if (Object.hasOwn(customFontSizes, key)) {
      customFontSizes[key].lineHeight = lh;
    } else if (allowRem) {
      const def = defaultFontSizeMap.get(key);
      if (def && def.lh !== lh && !theme.replaceFontSizes) {
        customFontSizes[key] = { px: def.px, lineHeight: lh };
      }
    }
  }

  if (Object.keys(customSpacing).length) theme.spacing = customSpacing;
  if (unsetSpacing.size) theme.unsetSpacing = [...unsetSpacing];
  if (unsetRadii.size) theme.unsetRadii = [...unsetRadii];
  if (Object.keys(customFontSizes).length) theme.fontSizes = customFontSizes;
  if (unsetFontSizes.size) theme.unsetFontSizes = [...unsetFontSizes];
  if (Object.keys(customColors).length) theme.colors = customColors;
  if (unsetColors.size) theme.unsetColors = [...unsetColors];

  const clean = sanitizeTheme(radii, theme);
  return { tailwind: true, v4: true, step, radii: clean.radii, ...(clean.theme ? { theme: clean.theme } : {}) };
}

/* ─── Token parsing, classification & formatting (Rules 2, 3, 4) ─── */

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && input.startsWith(sep, i)) {
      parts.push(input.slice(start, i));
      i += sep.length - 1;
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function splitTopLevelModifier(raw: string): { body: string; modifier?: string } {
  let depth = 0;
  let slash = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch === "/") slash = i;
  }
  if (slash <= 0 || slash === raw.length - 1) return { body: raw };
  return { body: raw.slice(0, slash), modifier: raw.slice(slash) };
}

export function stripPrefix(tokenName: string, look: Look): ParsedToken {
  const sep = look.theme?.separator || ":";
  const segments = splitTopLevel(tokenName, sep);
  let prefixed = true;

  // v4 prefix sits BEFORE all variants: `tw:sm:hover:p-4!`
  if (look.v4 && look.theme?.prefix) {
    const p = look.theme.prefix.endsWith(sep) ? look.theme.prefix.slice(0, -sep.length) : look.theme.prefix;
    if (segments.length > 1 && segments[0] === p) {
      segments.shift();
    } else {
      prefixed = false;
    }
  }

  let rawUtil = segments.pop() ?? "";
  const variantPrefix = segments.length ? segments.join(sep) + sep : "";

  let important = false;
  if (look.v4) {
    if (rawUtil.endsWith("!")) {
      important = true;
      rawUtil = rawUtil.slice(0, -1);
    } else if (rawUtil.startsWith("!")) {
      important = true;
      rawUtil = rawUtil.slice(1);
    }
  } else if (rawUtil.startsWith("!")) {
    important = true;
    rawUtil = rawUtil.slice(1);
  }

  // v3 prefix sits AFTER variants and `!`: `hover:!tw-p-4`
  if (!look.v4 && look.theme?.prefix) {
    const p = look.theme.prefix;
    if (rawUtil.startsWith(p)) {
      rawUtil = rawUtil.slice(p.length);
    } else if (rawUtil.startsWith("-" + p)) {
      rawUtil = "-" + rawUtil.slice(1 + p.length);
    } else {
      prefixed = false;
    }
  }

  const { body, modifier } = splitTopLevelModifier(rawUtil);
  return { variantPrefix, important, body, ...(modifier ? { modifier } : {}), prefixed };
}

const RESPONSIVE_VARIANT = /^(?:(?:min-|max-)?(?:sm|md|lg|xl|2xl|\[[^\]]+\])|@(?:(?:min-|max-)?(?:3xs|2xs|xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|\[[^\]]+\])))$/;

function variantKind(variantPrefix: string, sep: string): "base" | "screen" | "state" {
  if (!variantPrefix) return "base";
  const list = splitTopLevel(variantPrefix.slice(0, -sep.length), sep).filter(Boolean);
  if (!list.length) return "base";
  return list.every(v => RESPONSIVE_VARIANT.test(v)) ? "screen" : "state";
}

const ALL_PADDING = ["padding-top", "padding-right", "padding-bottom", "padding-left"];
const ALL_CORNERS = ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"];
const ALL_BORDER_COLOR = ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"];

const CORNER_SIDES: Record<string, string[]> = {
  t: ["border-top-left-radius", "border-top-right-radius"],
  r: ["border-top-right-radius", "border-bottom-right-radius"],
  b: ["border-bottom-right-radius", "border-bottom-left-radius"],
  l: ["border-top-left-radius", "border-bottom-left-radius"],
  s: ["border-top-left-radius", "border-bottom-left-radius"],
  e: ["border-top-right-radius", "border-bottom-right-radius"],
  tl: ["border-top-left-radius"],
  tr: ["border-top-right-radius"],
  br: ["border-bottom-right-radius"],
  bl: ["border-bottom-left-radius"],
  ss: ["border-top-left-radius"],
  se: ["border-top-right-radius"],
  ee: ["border-bottom-right-radius"],
  es: ["border-bottom-left-radius"],
};

const TEXT_NON_SIZE_NON_COLOR = new Set([
  "left", "center", "right", "justify", "start", "end",
  "wrap", "nowrap", "balance", "pretty", "ellipsis", "clip",
]);

const BG_NON_COLOR = new Set([
  "auto", "cover", "contain",
  "bottom", "center", "left", "left-bottom", "left-top", "right", "right-bottom", "right-top", "top",
  "repeat", "no-repeat", "repeat-x", "repeat-y", "repeat-round", "repeat-space",
  "fixed", "local", "scroll",
  "none", "radial", "conic",
]);

const BORDER_STYLES = new Set(["solid", "dashed", "dotted", "double", "hidden", "none", "collapse", "separate"]);
const RADIUS_KEYWORDS = new Set(["none", "full", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"]);

const ARBITRARY_LENGTH = /^(?:0$|-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vw|vh|svh|lvh|dvh|ch|ex|cap|ic|lh|rlh|pt|pc|in|cm|mm|cqw|cqh|cqi|cqb)$|(?:clamp|min|max|calc)\()/i;
const ARBITRARY_COLOR = /^(?:#[0-9a-f]{3,8}$|(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color-mix|color)\(|(?:transparent|currentcolor|white|black)$)/i;

function isSpacingArg(val: string, look: Look, extra?: Record<string, number>): boolean {
  if (!val) return false;
  if (/^(?:\d+(?:\.\d+)?|px|\[.+\]|\(--[\w-]+\))$/.test(val)) return true;
  if (look.theme?.spacing && Object.hasOwn(look.theme.spacing, val)) return true;
  if (extra && Object.hasOwn(extra, val)) return true;
  return false;
}

function defaultFontSizeEntry(key: string, look: Look): { px: number; lineHeight?: string } | undefined {
  const custom = look.theme?.fontSizes?.[key];
  if (custom) return custom;
  if (look.theme?.replaceFontSizes) return undefined;
  const def = DEFAULT_FONT_SIZES.find(f => f.key === key);
  if (!def) return undefined;
  const root = look.theme?.rootFontSize ?? 16;
  return { px: Math.round(def.rem * root * 1000) / 1000, lineHeight: look.v4 ? def.v4LineHeight : def.v3LineHeight };
}

export function classifyUtility(tokenName: string, look: Look): ClassifiedUtility | undefined {
  const parsed = stripPrefix(tokenName, look);
  if (!parsed.prefixed || !parsed.body) return undefined;
  const sep = look.theme?.separator || ":";
  const kind = variantKind(parsed.variantPrefix, sep);
  const { body, modifier } = parsed;

  // 1) Padding
  const pad = /^(px|py|pt|pr|pb|pl|ps|pe|p)-(.+)$/.exec(body);
  if (pad && isSpacingArg(pad[2], look, look.theme?.padding?.tokens)) {
    const props: Record<string, string[]> = {
      p: ALL_PADDING,
      px: ["padding-left", "padding-right"],
      py: ["padding-top", "padding-bottom"],
      pt: ["padding-top"],
      pr: ["padding-right"],
      pb: ["padding-bottom"],
      pl: ["padding-left"],
      ps: ["padding-left"],
      pe: ["padding-right"],
    };
    return { kind, properties: props[pad[1]] };
  }

  // 2) Gap
  const gap = /^(gap-x|gap-y|gap)-(.+)$/.exec(body);
  if (gap && isSpacingArg(gap[2], look, look.theme?.gap?.tokens)) {
    const props = gap[1] === "gap" ? ["row-gap", "column-gap"] : gap[1] === "gap-x" ? ["column-gap"] : ["row-gap"];
    return { kind, properties: props };
  }

  // 3) Corner radius
  if (body === "rounded") return { kind, properties: ALL_CORNERS };
  if (body.startsWith("rounded-")) {
    const rest = body.slice("rounded-".length);
    const dir = /^(tl|tr|br|bl|ss|se|es|ee|t|r|b|l|s|e)(?:-(.+))?$/.exec(rest);
    if (dir) {
      const suffix = dir[2];
      if (!suffix || RADIUS_KEYWORDS.has(suffix) || /^\[.+\]$/.test(suffix) || /^\(--[\w-]+\)$/.test(suffix) || Object.hasOwn(look.radii, suffix)) {
        return { kind, properties: CORNER_SIDES[dir[1]] };
      }
    }
    if (RADIUS_KEYWORDS.has(rest) || /^\[.+\]$/.test(rest) || /^\(--[\w-]+\)$/.test(rest) || Object.hasOwn(look.radii, rest)) {
      return { kind, properties: ALL_CORNERS };
    }
  }

  // 4) Line-height (`leading-*`)
  const leading = /^leading-(.+)$/.exec(body);
  if (leading && /^(?:none|tight|snug|normal|relaxed|loose|\d+(?:\.\d+)?|\[.+\]|\(--[\w-]+\))$/.test(leading[1])) {
    return { kind, properties: ["line-height"], isLineHeight: true };
  }

  // Compiled CSS is authoritative when present for ambiguous/custom `text-*`, `bg-*`, `border-*` utilities
  const compiledDecls = Object.hasOwn(look.classes, tokenName)
    ? (look.classes[tokenName][kind] ?? look.classes[tokenName].base ?? look.classes[tokenName].screen ?? look.classes[tokenName].state)
    : undefined;

  // 5) Text (`text-*`: font-size vs color vs excluded alignment/wrap/shadow)
  if (body.startsWith("text-")) {
    const rest = body.slice("text-".length);
    if (!rest || TEXT_NON_SIZE_NON_COLOR.has(rest) || rest === "shadow" || rest.startsWith("shadow-")) return undefined;

    if (compiledDecls) {
      const onlyFontSize = compiledDecls.includes("font-size") && compiledDecls.every(p => p === "font-size" || p === "line-height");
      if (onlyFontSize) {
        const fs = defaultFontSizeEntry(rest, look);
        const bundledLineHeight = modifier ?? fs?.lineHeight;
        return { kind, properties: compiledDecls, isFontSize: true, ...(bundledLineHeight ? { bundledLineHeight } : {}) };
      }
      return { kind, properties: compiledDecls };
    }

    // Arbitrary `text-[...]`
    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      if (inner.startsWith("length:")) {
        return { kind, properties: modifier ? ["font-size", "line-height"] : ["font-size"], isFontSize: true, ...(modifier ? { bundledLineHeight: modifier } : {}) };
      }
      if (inner.startsWith("color:")) {
        return { kind, properties: ["color"] };
      }
      if (ARBITRARY_LENGTH.test(inner)) {
        return { kind, properties: modifier ? ["font-size", "line-height"] : ["font-size"], isFontSize: true, ...(modifier ? { bundledLineHeight: modifier } : {}) };
      }
      if (ARBITRARY_COLOR.test(inner)) {
        return { kind, properties: ["color"] };
      }
      return undefined;
    }

    // Named font size (v3/v4 default or custom `theme.fontSizes`)
    const fs = defaultFontSizeEntry(rest, look);
    if (fs) {
      const bundledLineHeight = modifier ?? fs.lineHeight;
      return {
        kind,
        properties: bundledLineHeight ? ["font-size", "line-height"] : ["font-size"],
        isFontSize: true,
        ...(bundledLineHeight ? { bundledLineHeight } : {}),
      };
    }

    // Otherwise `text-<color>` (e.g. `text-red-500`, `text-black`, `text-text-primary`, `text-(--ink)`)
    if (rest.startsWith("opacity-")) return undefined;
    if (/^(?:[\w-]+|\(--[\w-]+\))$/.test(rest)) {
      return { kind, properties: ["color"] };
    }
    return undefined;
  }

  // 6) Background color (`bg-*`)
  if (body.startsWith("bg-")) {
    if (compiledDecls) return { kind, properties: compiledDecls };
    const rest = body.slice("bg-".length);
    if (!rest || BG_NON_COLOR.has(rest) || /^(?:clip|origin|blend|gradient|linear|radial|conic|opacity|size|position)-/.test(rest)) return undefined;
    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      if (/^(?:url|linear-gradient|radial-gradient|conic-gradient|repeating-|image:|length:|size:|position:)/i.test(inner)) return undefined;
      return { kind, properties: ["background-color"] };
    }
    if (/^(?:[\w-]+|\(--[\w-]+\))$/.test(rest)) return { kind, properties: ["background-color"] };
    return undefined;
  }

  // 7) Border color (`border-*`)
  if (body.startsWith("border-")) {
    if (compiledDecls) return { kind, properties: compiledDecls };
    const rest = body.slice("border-".length);
    if (!rest || BORDER_STYLES.has(rest) || rest === "spacing" || rest.startsWith("spacing-") || rest.startsWith("opacity-")) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(rest)) return undefined; // border-0, border-2, border-4, border-8 (width)

    // Directional border-* (`border-t`, `border-t-2`, `border-t-gray-200`, `border-x-red-500`)
    const dir = /^(x|y|s|e|t|r|b|l)(?:-(.+))?$/.exec(rest);
    if (dir) {
      const suffix = dir[2];
      if (!suffix || /^\d+(?:\.\d+)?$/.test(suffix) || BORDER_STYLES.has(suffix)) return undefined;
      if (suffix.startsWith("[") && suffix.endsWith("]")) {
        const inner = suffix.slice(1, -1).trim();
        if (inner.startsWith("length:") || ARBITRARY_LENGTH.test(inner)) return undefined;
      }
      const sideProps: Record<string, string[]> = {
        x: ["border-left-color", "border-right-color"],
        y: ["border-top-color", "border-bottom-color"],
        s: ["border-left-color"],
        l: ["border-left-color"],
        e: ["border-right-color"],
        r: ["border-right-color"],
        t: ["border-top-color"],
        b: ["border-bottom-color"],
      };
      return { kind, properties: sideProps[dir[1]] };
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      if (inner.startsWith("length:") || ARBITRARY_LENGTH.test(inner)) return undefined;
      return { kind, properties: ALL_BORDER_COLOR };
    }
    if (/^(?:[\w-]+|\(--[\w-]+\))$/.test(rest)) return { kind, properties: ALL_BORDER_COLOR };
  }

  return undefined;
}

/* ─── Core plugin enablement check ─── */

export function isCorePluginEnabled(property: string, look: Look): boolean {
  const disabled = look.theme?.disabled;
  if (!disabled?.length) return true;
  let plugin: string | undefined;
  if (property === "padding" || property.startsWith("padding-")) plugin = "padding";
  else if (property === "gap" || property === "row-gap" || property === "column-gap") plugin = "gap";
  else if (property === "border-radius" || /^border-.*-radius$/.test(property)) plugin = "borderRadius";
  else if (property === "font-size") plugin = "fontSize";
  else if (property === "color") plugin = "textColor";
  else if (property === "background-color") plugin = "backgroundColor";
  else if (property === "border-color" || /^border-.*-color$/.test(property)) plugin = "borderColor";
  return !plugin || !disabled.includes(plugin);
}

/* ─── Exact theme-or-arbitrary resolvers (Rule 3) ─── */

const SPACING_PREFIX: Record<string, string> = {
  padding: "p",
  "padding-inline": "px",
  "padding-block": "py",
  "padding-top": "pt",
  "padding-right": "pr",
  "padding-bottom": "pb",
  "padding-left": "pl",
  gap: "gap",
  "row-gap": "gap-y",
  "column-gap": "gap-x",
  width: "w",
  height: "h",
  "min-width": "min-w",
  "min-height": "min-h",
  "max-width": "max-w",
  "max-height": "max-h",
  top: "top",
  left: "left",
};

const ALLOWS_SIZE_KEYWORDS = new Set(["width", "height", "min-width", "min-height", "max-width", "max-height", "top", "left"]);

export function resolveSpacingToken(property: string, value: string, look: Look): string | undefined {
  const prefix = SPACING_PREFIX[property];
  if (!prefix) return undefined;
  if (ALLOWS_SIZE_KEYWORDS.has(property)) {
    if (value === "100%") return `${prefix}-full`;
    if (value === "auto") return `${prefix}-auto`;
    if (value === "none") return `${prefix}-none`;
  }

  const root = look.theme?.rootFontSize ?? 16;
  const allowRem = !look.theme?.dynamicRootFontSize;
  const px = parseLengthPx(value, root, allowRem);
  if (px === undefined || px < 0) return `${prefix}-${any(value)}`;

  const section = (property === "padding" || property.startsWith("padding-"))
    ? look.theme?.padding
    : (property === "gap" || property === "row-gap" || property === "column-gap")
      ? look.theme?.gap
      : undefined;

  const unset = new Set<string>([
    ...(!section?.replace ? (look.theme?.unsetSpacing ?? []) : []),
    ...(section?.unset ?? []),
  ]);

  // Build custom token lookup (property-specific overrides general spacing)
  const custom: Record<string, number> = {};
  if (!section?.replace && look.theme?.spacing) {
    for (const [k, v] of Object.entries(look.theme.spacing)) {
      if (!section?.unset?.includes(k)) custom[k] = v;
    }
  }
  if (section?.tokens) {
    for (const [k, v] of Object.entries(section.tokens)) {
      custom[k] = v;
      unset.delete(k);
    }
  }

  for (const [k, v] of Object.entries(custom)) {
    if (Math.abs(v - px) < 1e-6) return `${prefix}-${k}`;
  }

  const replaced = Boolean(section?.replace || look.theme?.replaceSpacing);
  if (!replaced) {
    if (look.v4) {
      if (px === 0 && !unset.has("0") && !Object.hasOwn(custom, "0")) return `${prefix}-0`;
      if (px === 1 && !unset.has("px") && !Object.hasOwn(custom, "px")) return `${prefix}-px`;
      const step = look.step;
      if (step > 0) {
        const twice = (px / step) * 2;
        if (Math.abs(twice - Math.round(twice)) < 1e-6) {
          const key = trim(Math.round(twice) / 2);
          if (!unset.has(key) && !Object.hasOwn(custom, key)) return `${prefix}-${key}`;
        }
      }
    } else {
      // Tailwind v3 finite 35-key spacing table (no `4.5`, no `13`, etc.!)
      for (const [key, spec] of V3_SPACING) {
        if (unset.has(key) || Object.hasOwn(custom, key)) continue;
        if (spec.rem !== undefined && !allowRem) continue;
        const tokenPx = spec.px !== undefined ? spec.px : Math.round(spec.rem! * root * 1000) / 1000;
        if (Math.abs(tokenPx - px) < 1e-6) return `${prefix}-${key}`;
      }
    }
  }

  return `${prefix}-[${trim(px)}px]`;
}

export function resolveRadiusToken(value: string, look: Look): string | undefined {
  const root = look.theme?.rootFontSize ?? 16;
  const allowRem = !look.theme?.dynamicRootFontSize;
  const px = parseLengthPx(value, root, allowRem);
  if (px === undefined) return `rounded-${any(value)}`;
  const unset = new Set<string>(look.theme?.unsetRadii ?? []);
  if (px === 0 && !unset.has("none")) return "rounded-none";
  if (px >= 9999 && !unset.has("full")) return "rounded-full";

  const defaults = look.v4 ? V4_RADII : V3_RADII;
  const effective: Record<string, number> = {};
  if (!look.theme?.replaceRadii && allowRem) {
    for (const [k, rem] of defaults) {
      if (!unset.has(k)) effective[k] = Math.round(rem * root * 1000) / 1000;
    }
  }
  for (const [k, v] of Object.entries(look.radii)) {
    if (!unset.has(k)) effective[k] = v;
  }

  // Prefer explicit/custom keys from `look.radii` first, then remaining defaults
  const orderedKeys = [
    ...Object.keys(look.radii).filter(k => !unset.has(k)),
    ...Object.keys(effective).filter(k => !Object.hasOwn(look.radii, k)),
  ];
  for (const key of orderedKeys) {
    if (key === "none" || key === "full") continue;
    if (Math.abs(effective[key] - px) < 1e-6) {
      return key === "DEFAULT" ? "rounded" : `rounded-${key}`;
    }
  }
  return `rounded-[${trim(px)}px]`;
}

export function resolveFontSizeToken(
  value: string,
  look: Look,
): { utility: string; defaultLineHeight?: string } | undefined {
  const s = value.trim();
  if (!s) return undefined;
  if (/^var\(/i.test(s)) return { utility: `text-[length:${any(s).slice(1, -1)}]` };

  const root = look.theme?.rootFontSize ?? 16;
  const allowRem = !look.theme?.dynamicRootFontSize;
  const px = parseLengthPx(s, root, allowRem);
  if (px === undefined) return { utility: `text-${any(s)}` };

  const unset = new Set<string>(look.theme?.unsetFontSizes ?? []);
  const custom = look.theme?.fontSizes ?? {};
  const effective = new Map<string, { px: number; lineHeight?: string }>();
  if (!look.theme?.replaceFontSizes && allowRem) {
    for (const f of DEFAULT_FONT_SIZES) {
      if (unset.has(f.key)) continue;
      effective.set(f.key, {
        px: Math.round(f.rem * root * 1000) / 1000,
        lineHeight: look.v4 ? f.v4LineHeight : f.v3LineHeight,
      });
    }
  }
  for (const [k, v] of Object.entries(custom)) {
    if (unset.has(k)) continue;
    const prev = effective.get(k);
    effective.set(k, { px: v.px, lineHeight: v.lineHeight ?? prev?.lineHeight });
  }

  const orderedKeys = [
    ...Object.keys(custom).filter(k => !unset.has(k)),
    ...[...effective.keys()].filter(k => !Object.hasOwn(custom, k)),
  ];
  for (const key of orderedKeys) {
    const entry = effective.get(key)!;
    if (Math.abs(entry.px - px) < 1e-6) {
      return { utility: `text-${key}`, ...(entry.lineHeight ? { defaultLineHeight: entry.lineHeight } : {}) };
    }
  }
  return { utility: `text-[${trim(px)}px]` };
}

export function resolveColorToken(
  property: "color" | "background-color" | "border-color",
  value: string,
  look: Look,
): string | undefined {
  const prefix = property === "color" ? "text" : property === "background-color" ? "bg" : "border";
  const s = value.trim();
  if (!s) return undefined;
  if (/^var\(/i.test(s)) return `${prefix}-[color:${any(s).slice(1, -1)}]`;

  const norm = normalizeColor(s);
  if (!norm || norm.kind === "alpha" || norm.kind === "other") {
    return `${prefix}-${any(s)}`;
  }

  const section = property === "color"
    ? look.theme?.textColors
    : property === "background-color"
      ? look.theme?.bgColors
      : look.theme?.borderColors;

  const baseDefaults = look.v4 ? V4_DEFAULT_COLORS : V3_DEFAULT_COLORS;
  const effective = new Map<string, NormalizedColor>();
  if (!section?.replace && !look.theme?.replaceColors) {
    for (const [k, v] of Object.entries(baseDefaults)) {
      const n = normalizeColor(v);
      if (n) effective.set(k, n);
    }
  }
  if (!section?.replace && look.theme?.unsetColors) {
    for (const k of look.theme.unsetColors) effective.delete(k);
  }
  const customKeys: string[] = [];
  if (!section?.replace && look.theme?.colors) {
    for (const [k, v] of Object.entries(look.theme.colors)) {
      const n = normalizeColor(v);
      if (n) { effective.set(k, n); customKeys.push(k); }
    }
  }
  if (section?.unset) {
    for (const k of section.unset) effective.delete(k);
  }
  if (section?.tokens) {
    for (const [k, v] of Object.entries(section.tokens)) {
      const n = normalizeColor(v);
      if (n) { effective.set(k, n); customKeys.push(k); }
    }
  }

  // Exact match only (kind AND canonical value must match — hex NEVER matches v4 OKLCH!).
  const customSet = new Set(customKeys.filter(k => effective.has(k)));
  const orderedKeys = [
    ...customSet,
    ...[...effective.keys()].filter(k => !customSet.has(k)),
  ];
  for (const key of orderedKeys) {
    const entry = effective.get(key)!;
    if (entry.kind === norm.kind && entry.value === norm.value) {
      return `${prefix}-${key}`;
    }
  }
  return `${prefix}-${any(s)}`;
}

const NAMED_LEADING: readonly [number, string][] = [
  [1, "/none"],
  [1.25, "/tight"],
  [1.375, "/snug"],
  [1.5, "/normal"],
  [1.625, "/relaxed"],
  [2, "/loose"],
];

export function leadingModifierFor(lineHeight: string, look: Look): string | undefined {
  const s = lineHeight.trim();
  if (!s) return undefined;
  if (s.startsWith("/")) return s;
  if (s === "inherit") return "/[inherit]";

  // Evaluate simple `calc(a / b)` (Tailwind v4 default line-heights)
  const calc = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/i.exec(s);
  if (calc) {
    const ratio = parseFloat(calc[1]) / parseFloat(calc[2]);
    if (!Number.isFinite(ratio)) return undefined;
    for (const [n, mod] of NAMED_LEADING) if (Math.abs(ratio - n) < 1e-6) return mod;
    const rounded = Math.round(ratio * 1000) / 1000;
    if (Math.abs(ratio - rounded) < 1e-6) return `/[${trim(rounded)}]`;
    return `/[calc(${calc[1]}_/_${calc[2]})]`;
  }

  // Pure unitless number (e.g. "1", "1.4", "1.5")
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    for (const [val, mod] of NAMED_LEADING) if (Math.abs(n - val) < 1e-6) return mod;
    return `/[${trim(n)}]`;
  }

  // Length (e.g. Tailwind v3 "1.75rem" -> "/7", "2.25rem" -> "/9")
  const root = look.theme?.rootFontSize ?? 16;
  const allowRem = !look.theme?.dynamicRootFontSize;
  const px = parseLengthPx(s, root, allowRem);
  if (px !== undefined && px >= 0) {
    const step = look.step;
    if (step > 0) {
      if (look.v4) {
        const twice = (px / step) * 2;
        if (Math.abs(twice - Math.round(twice)) < 1e-6) return `/${trim(Math.round(twice) / 2)}`;
      } else {
        // Tailwind v3 default leading lengths are steps 3..10 (0.75rem..2.5rem)
        const units = px / step;
        const int = Math.round(units);
        if (Math.abs(units - int) < 1e-6 && int >= 3 && int <= 10) return `/${int}`;
      }
    }
    return `/[${trim(px)}px]`;
  }

  return `/${any(s)}`;
}

export function formatUtility(
  utility: string,
  look: Look,
  opts?: { variantPrefix?: string; important?: boolean; modifier?: string },
): string {
  const sep = look.theme?.separator || ":";
  const variant = opts?.variantPrefix ?? "";
  const mod = opts?.modifier ? (opts.modifier.startsWith("/") ? opts.modifier : `/${opts.modifier}`) : "";
  const imp = Boolean(opts?.important);
  if (look.v4) {
    const p = look.theme?.prefix ? (look.theme.prefix.endsWith(sep) ? look.theme.prefix : look.theme.prefix + sep) : "";
    return `${p}${variant}${utility}${mod}${imp ? "!" : ""}`;
  }
  const p = look.theme?.prefix ?? "";
  return `${variant}${imp ? "!" : ""}${p}${utility}${mod}`;
}
