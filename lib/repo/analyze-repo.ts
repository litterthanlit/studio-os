// lib/repo/analyze-repo.ts
// Pure deterministic static analyzer for connected GitHub repositories and uploaded folders.
// ZERO LLM calls, ZERO React/DOM/Node imports — safe for Convex, server routes, and client components.

import {
  createDefaultVariableStore,
  isSafeCssVarName,
  isSafeVariableColor,
  MAX_DESIGN_VARIABLES,
  normalizeCssVarName,
  sanitizeDesignVariableStore,
  slugifyVariableId,
  type DesignVariable,
} from "../canvas/design-variables";
import type { DesignSystemTokens } from "../canvas/generate-system";
import type { LegacyTasteProfile } from "../design-memory/types";
import type { TasteProfile } from "../../types/taste-profile";
import {
  isBlockedSecretPath,
  REPO_ANALYZER_VERSION,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_FILES,
  REPO_MAX_TOTAL_BYTES,
  sanitizeRelativeRepoPath,
} from "./repo-file-filter";
import {
  normalizeRepoKey,
  normalizeRootPath,
  type LinkedRepoInfo,
  type RepoAnalysisResult,
  type RepoComponentSummary,
  type RepoFileInput,
  type RepoFontSummary,
  type RepoFramework,
  type RepoRouteSummary,
  type RepoSource,
  type TailwindVersion,
} from "./repo-types";

export type AnalyzeRepoInput = {
  source: RepoSource;
  fullName: string;
  githubRepoId?: number;
  installationId?: number;
  defaultBranch?: string;
  rootPath?: string;
  ref?: string;
  files: RepoFileInput[];
  allPaths?: string[];
};

// ─── Secret & Safety Guards ──────────────────────────────────────────────────

const SECRET_VALUE_REGEX =
  /(?:sk-[a-zA-Z0-9_-]{6,}|sk_[a-zA-Z0-9_-]{4,}|ghp_[a-zA-Z0-9_]{6,}|gho_[a-zA-Z0-9_]{6,}|ghs_[a-zA-Z0-9_]{6,}|ghu_[a-zA-Z0-9_]{6,}|github_pat_[a-zA-Z0-9_]{6,}|Bearer\s+[A-Za-z0-9._-]{6,}|-----BEGIN(?:\s+[A-Z0-9]+)*\s+PRIVATE\s+KEY-----|-----BEGIN)/;

function hasSecretValue(value: string): boolean {
  if (typeof value !== "string") return false;
  return SECRET_VALUE_REGEX.test(value);
}

function stripSecretsFromText(value: string): string {
  return value.replace(
    /(?:sk-[a-zA-Z0-9_-]{6,}|sk_[a-zA-Z0-9_-]{4,}|ghp_[a-zA-Z0-9_]{6,}|gho_[a-zA-Z0-9_]{6,}|ghs_[a-zA-Z0-9_]{6,}|ghu_[a-zA-Z0-9_]{6,}|github_pat_[a-zA-Z0-9_]{6,}|Bearer\s+[A-Za-z0-9._-]{6,}|-----BEGIN[\s\S]*?-----)/g,
    "[redacted]",
  );
}

// ─── Color Parsing & Conversion ──────────────────────────────────────────────

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHex2(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0");
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = Math.max(0, Math.min(100, sPct)) / 100;
  const l = Math.max(0, Math.min(100, lPct)) / 100;

  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }

  const hue2rgb = (p: number, q: number, tInput: number): number => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, h) * 255),
    clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function parseAlpha(rawAlpha: string | undefined): number | null {
  if (!rawAlpha) return null;
  const trimmed = rawAlpha.trim();
  if (trimmed.endsWith("%")) {
    const n = parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n / 100)) : null;
  }
  const n = parseFloat(trimmed);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : null;
}

function oklchToHex(lRaw: number, cRaw: number, hDeg: number, lIsPct: boolean): string {
  const L = lIsPct ? lRaw / 100 : lRaw;
  const hRad = (hDeg * Math.PI) / 180;
  const a = cRaw * Math.cos(hRad);
  const b = cRaw * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  const toSrgb = (c: number): number => {
    const clamped = Math.max(0, Math.min(1, c));
    return clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  };

  return rgbToHex(toSrgb(rLin) * 255, toSrgb(gLin) * 255, toSrgb(bLin) * 255);
}

/**
 * Normalizes a raw CSS color value (hex, shadcn space-separated HSL triple, `hsl()`, `rgb()`,
 * or `oklch()`) into a safe CSS color string. Returns `null` if unsafe or containing secrets.
 */
function normalizeCssColorValue(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || hasSecretValue(trimmed) || !isSafeVariableColor(trimmed)) {
    return null;
  }

  // Hex (#rgb, #rrggbb, #rrggbbaa)
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) {
    if (trimmed.length === 4) {
      const r = trimmed[1]!;
      const g = trimmed[2]!;
      const b = trimmed[3]!;
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
    return trimmed.toLowerCase();
  }

  // Shadcn space-separated HSL triple: `222.2 84% 4.9%` or `240 5.9% 10% / 0.5`
  const bareHsl = trimmed.match(
    /^(-?\d+(?:\.\d+)?)(?:deg)?\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%(?:\s*\/\s*(\d+(?:\.\d+)?%?))?$/i,
  );
  if (bareHsl) {
    const h = parseFloat(bareHsl[1]!);
    const s = parseFloat(bareHsl[2]!);
    const l = parseFloat(bareHsl[3]!);
    const alpha = parseAlpha(bareHsl[4]);
    const [r, g, b] = hslToRgb(h, s, l);
    if (alpha !== null && alpha < 1) {
      return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
    }
    return rgbToHex(r, g, b);
  }

  // hsl(...) / hsla(...)
  const hslFn = trimmed.match(
    /^hsla?\(\s*(-?\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%[\s,]+(\d+(?:\.\d+)?)%(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$/i,
  );
  if (hslFn) {
    const h = parseFloat(hslFn[1]!);
    const s = parseFloat(hslFn[2]!);
    const l = parseFloat(hslFn[3]!);
    const alpha = parseAlpha(hslFn[4]);
    const [r, g, b] = hslToRgb(h, s, l);
    if (alpha !== null && alpha < 1) {
      return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
    }
    return rgbToHex(r, g, b);
  }

  // rgb(...) / rgba(...)
  const rgbFn = trimmed.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$/i,
  );
  if (rgbFn) {
    const r = parseFloat(rgbFn[1]!);
    const g = parseFloat(rgbFn[2]!);
    const b = parseFloat(rgbFn[3]!);
    const alpha = parseAlpha(rgbFn[4]);
    if (alpha !== null && alpha < 1) {
      return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${Math.round(alpha * 1000) / 1000})`;
    }
    return rgbToHex(r, g, b);
  }

  // oklch(...)
  const oklchFn = trimmed.match(
    /^oklch\(\s*(\d+(?:\.\d+)?)(%?)\s+(\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:deg)?(?:\s*\/\s*(\d+(?:\.\d+)?%?))?\s*\)$/i,
  );
  if (oklchFn) {
    const L = parseFloat(oklchFn[1]!);
    const isPct = oklchFn[2] === "%";
    const C = parseFloat(oklchFn[3]!);
    const H = parseFloat(oklchFn[4]!);
    const alpha = parseAlpha(oklchFn[5]);
    const hex = oklchToHex(L, C, H, isPct);
    if (alpha !== null && alpha < 1) {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
    }
    return hex;
  }

  // Allow safe var(--...) or color-mix / oklab / named values for later resolution or retention
  if (
    /^(?:var\(|oklab\(|lab\(|lch\(|color-mix\(|transparent$|currentColor$|inherit$)/i.test(trimmed) ||
    /^[a-z]{3,20}$/i.test(trimmed)
  ) {
    return trimmed;
  }

  return null;
}

/**
 * Ensures a color is a `#rrggbb` hex string (converting `rgba()`/`rgb()` when possible)
 * so `DesignSystemTokens.colors` stays compatible with luminance helpers.
 */
function colorToHexOrFallback(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const norm = normalizeCssColorValue(value);
  if (!norm) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(norm)) return norm.toUpperCase();
  if (/^#[0-9a-f]{8}$/i.test(norm)) return norm.slice(0, 7).toUpperCase();
  const rgba = norm.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgba) {
    return rgbToHex(parseInt(rgba[1]!, 10), parseInt(rgba[2]!, 10), parseInt(rgba[3]!, 10)).toUpperCase();
  }
  return fallback;
}

function isLikelyHexColor(val: string | undefined): boolean {
  return typeof val === "string" && /^#[0-9a-f]{6}$/i.test(val.trim());
}

function isDarkHex(hex: string): boolean {
  if (!isLikelyHexColor(hex)) return false;
  const c = hex.slice(1);
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 128;
}

function looksLikeColorValue(val: string): boolean {
  const t = val.trim();
  return (
    t.startsWith("#") ||
    /^(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\(/i.test(t) ||
    t === "transparent"
  );
}

// ─── JSON / Config Helpers ───────────────────────────────────────────────────

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function safeParseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore invalid json
  }
  return null;
}

// ─── File Lookup Helpers ─────────────────────────────────────────────────────

function scopedLookupOrder(normRoot: string, relTarget: string): string[] {
  if (!normRoot) return [relTarget];
  return [`${normRoot}/${relTarget}`, relTarget];
}

function findFileContent(
  fileMap: Map<string, string>,
  normRoot: string,
  relTargets: string[],
): string | undefined {
  for (const target of relTargets) {
    for (const candidate of scopedLookupOrder(normRoot, target)) {
      const content = fileMap.get(candidate);
      if (content !== undefined) return content;
    }
  }
  return undefined;
}

function toScopedRel(cleanPath: string, normRoot: string): string {
  if (normRoot && cleanPath.startsWith(`${normRoot}/`)) {
    return cleanPath.slice(normRoot.length + 1);
  }
  return cleanPath;
}

// ─── CSS & Tailwind Parsing ──────────────────────────────────────────────────

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

type CssVarBlock = {
  target: "light" | "dark" | "theme";
  declarations: Array<{ name: string; value: string }>;
};

function classifySelector(selector: string, inDarkMedia: boolean): "light" | "dark" | "theme" | null {
  const s = selector.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith("@theme")) return "theme";
  // Do not let scoped material/accent/contrast variant selectors overwrite the base light/dark palette.
  if (/\[data-(?:material|variant|world|accent|contrast)\b/.test(s)) return null;

  if (
    s.includes(".dark") ||
    s.includes('[data-theme="dark"]') ||
    s.includes("[data-theme='dark']") ||
    s.includes('[data-mode="dark"]') ||
    s.includes("[data-mode='dark']")
  ) {
    return "dark";
  }

  if (
    s.includes(":root") ||
    s === "html" ||
    /^html[\s,.:[]/.test(s) ||
    s.includes(":host") ||
    s.includes('[data-theme="light"]') ||
    s.includes("[data-theme='light']")
  ) {
    return inDarkMedia ? "dark" : "light";
  }

  return null;
}

function parseDeclarations(body: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  // Split statements by `;` outside parentheses
  let current = "";
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    if (ch === ";" && depth === 0) {
      current = current.trim();
      if (current.startsWith("--")) {
        const colonIdx = current.indexOf(":");
        if (colonIdx !== -1) {
          const name = current.slice(0, colonIdx).trim();
          const value = current.slice(colonIdx + 1).trim();
          if (name && value) out.push({ name, value });
        }
      }
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail.startsWith("--")) {
    const colonIdx = tail.indexOf(":");
    if (colonIdx !== -1) {
      const name = tail.slice(0, colonIdx).trim();
      const value = tail.slice(colonIdx + 1).trim();
      if (name && value) out.push({ name, value });
    }
  }
  return out;
}

function parseCssVarBlocks(rawCss: string): {
  blocks: CssVarBlock[];
  hasTailwindV4Directive: boolean;
  hasCustomDarkVariant: boolean;
} {
  const css = stripCssComments(rawCss);
  const hasTailwindV4Directive =
    /@import\s+["']tailwindcss(?:\/[^"']*)?["']/.test(css) || /@theme\b/.test(css);
  const hasCustomDarkVariant = /@custom-variant\s+dark\b/.test(css);

  const blocks: CssVarBlock[] = [];

  function walk(slice: string, inDarkMedia: boolean): void {
    let i = 0;
    while (i < slice.length) {
      const openIdx = slice.indexOf("{", i);
      if (openIdx === -1) break;

      // Capture header after last `;` or start
      const rawHeader = slice.slice(i, openIdx);
      const semiIdx = rawHeader.lastIndexOf(";");
      const header = (semiIdx !== -1 ? rawHeader.slice(semiIdx + 1) : rawHeader).trim();

      let depth = 1;
      let j = openIdx + 1;
      while (j < slice.length && depth > 0) {
        if (slice[j] === "{") depth += 1;
        else if (slice[j] === "}") depth -= 1;
        j += 1;
      }
      const body = slice.slice(openIdx + 1, depth === 0 ? j - 1 : j);
      i = j;

      const lowerHeader = header.toLowerCase();
      if (lowerHeader.startsWith("@media") || lowerHeader.startsWith("@layer") || lowerHeader.startsWith("@supports")) {
        const nextDark = inDarkMedia || /prefers-color-scheme\s*:\s*dark/i.test(lowerHeader);
        walk(body, nextDark);
        continue;
      }

      const target = classifySelector(header, inDarkMedia);
      if (target) {
        const declarations = parseDeclarations(body);
        if (declarations.length > 0) {
          blocks.push({ target, declarations });
        }
      }
    }
  }

  walk(css, false);
  return { blocks, hasTailwindV4Directive, hasCustomDarkVariant };
}

function resolveCssVarReferences(vars: Record<string, string>, fallbackVars?: Record<string, string>): void {
  const keys = Object.keys(vars);
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const key of keys) {
      const val = vars[key]!;
      const varMatch = val.match(/^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]+))?\)$/i);
      if (!varMatch) continue;
      const refName = varMatch[1]!.toLowerCase();
      if (refName === key) continue;
      const resolved = vars[refName] ?? fallbackVars?.[refName] ?? varMatch[2]?.trim();
      if (resolved && !resolved.startsWith("var(") && isSafeVariableColor(resolved) && !hasSecretValue(resolved)) {
        vars[key] = resolved;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

// ─── Tailwind v3 Config Extraction ───────────────────────────────────────────

function extractBracedObject(source: string, keyRegex: RegExp): string | null {
  const match = keyRegex.exec(source);
  if (!match) return null;
  const openIdx = source.indexOf("{", match.index + match[0].length - 1);
  if (openIdx === -1) return null;
  let depth = 1;
  let i = openIdx + 1;
  let quote: string | null = null;
  let escaped = false;
  while (i < source.length && depth > 0) {
    const ch = source[i]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
    } else {
      if (ch === "'" || ch === '"' || ch === "`") quote = ch;
      else if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    i += 1;
  }
  return depth === 0 ? source.slice(openIdx + 1, i - 1) : null;
}

type TailwindConfigParsed = {
  hasDarkMode: boolean;
  colors: Record<string, string>;
  fontFamilies: Array<{ role: string; family: string }>;
  radii: Record<string, string>;
};

function parseTailwindV3Config(rawConfig: string): TailwindConfigParsed {
  const cleaned = stripJsonCommentsAndTrailingCommas(rawConfig);
  const hasDarkMode = /darkMode\s*:\s*(?:\[\s*)?["'](?:class|selector)["']/.test(cleaned);

  const colors: Record<string, string> = {};
  const colorsBlock = extractBracedObject(cleaned, /\bcolors\s*:\s*\{/);
  if (colorsBlock) {
    // Nested objects like brand: { DEFAULT: "#...", 500: "#..." }
    const nestedRegex = /(["']?)([a-zA-Z0-9_-]+)\1\s*:\s*\{([^{}]*)\}/g;
    let nestedMatch: RegExpExecArray | null;
    while ((nestedMatch = nestedRegex.exec(colorsBlock)) !== null) {
      const parentKey = nestedMatch[2]!.toLowerCase();
      const inner = nestedMatch[3]!;
      const kvRegex = /(["']?)([a-zA-Z0-9_-]+)\1\s*:\s*(["'])([^"'\n]+)\3/g;
      let kv: RegExpExecArray | null;
      while ((kv = kvRegex.exec(inner)) !== null) {
        const subKey = kv[2]!.toLowerCase();
        const rawVal = kv[4]!.trim();
        if (rawVal.includes("var(") && !rawVal.startsWith("var(--")) continue;
        const normalized = normalizeCssColorValue(rawVal);
        if (!normalized) continue;
        const tokenKey = subKey === "default" ? parentKey : `${parentKey}-${subKey}`;
        const varName = normalizeCssVarName(tokenKey, "color");
        if (isSafeCssVarName(varName)) {
          colors[varName] = normalized;
        }
      }
    }

    // Top-level flat color entries (skip nested object keys)
    const flatBody = colorsBlock.replace(/(["']?)[a-zA-Z0-9_-]+\1\s*:\s*\{[^{}]*\}/g, "");
    const flatRegex = /(["']?)([a-zA-Z0-9_-]+)\1\s*:\s*(["'])([^"'\n]+)\3/g;
    let flatMatch: RegExpExecArray | null;
    while ((flatMatch = flatRegex.exec(flatBody)) !== null) {
      const key = flatMatch[2]!.toLowerCase();
      const rawVal = flatMatch[4]!.trim();
      const normalized = normalizeCssColorValue(rawVal);
      if (!normalized) continue;
      const varName = normalizeCssVarName(key, "color");
      if (isSafeCssVarName(varName)) {
        colors[varName] = normalized;
      }
    }
  }

  const fontFamilies: Array<{ role: string; family: string }> = [];
  const fontBlock = extractBracedObject(cleaned, /\bfontFamily\s*:\s*\{/);
  if (fontBlock) {
    const arrRegex = /(["']?)([a-zA-Z0-9_-]+)\1\s*:\s*\[([^\]]+)\]/g;
    let arrMatch: RegExpExecArray | null;
    while ((arrMatch = arrRegex.exec(fontBlock)) !== null) {
      const role = arrMatch[2]!.toLowerCase();
      const items = arrMatch[3]!.split(",");
      for (const item of items) {
        const cleanedItem = item.trim().replace(/^["']|["']$/g, "").trim();
        if (cleanedItem && !isGenericFontFamily(cleanedItem) && !cleanedItem.startsWith("var(") && !hasSecretValue(cleanedItem)) {
          fontFamilies.push({ role, family: cleanedItem });
          break;
        }
      }
    }
  }

  const radii: Record<string, string> = {};
  const radiusBlock = extractBracedObject(cleaned, /\bborderRadius\s*:\s*\{/);
  if (radiusBlock) {
    const radRegex = /(["']?)([a-zA-Z0-9_-]+)\1\s*:\s*(["'])([^"'\n]+)\3/g;
    let radMatch: RegExpExecArray | null;
    while ((radMatch = radRegex.exec(radiusBlock)) !== null) {
      const key = radMatch[2]!.toLowerCase();
      const val = radMatch[4]!.trim();
      if (!hasSecretValue(val) && isSafeVariableColor(val)) {
        radii[key] = val;
      }
    }
  }

  return { hasDarkMode, colors, fontFamilies, radii };
}

// ─── Font Extraction ─────────────────────────────────────────────────────────

const GENERIC_FONT_FAMILIES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
  "segoe ui",
  "inherit",
  "initial",
  "unset",
]);

function isGenericFontFamily(name: string): boolean {
  return GENERIC_FONT_FAMILIES.has(name.trim().toLowerCase());
}

function addFont(
  fontMap: Map<string, RepoFontSummary>,
  rawFamily: string,
  source: string,
  weights: string[] = [],
): void {
  const family = rawFamily.replace(/^["']|["']$/g, "").trim();
  if (!family || family.length > 80 || hasSecretValue(family) || isGenericFontFamily(family)) {
    return;
  }
  if (/^(?:var\(|--)/i.test(family) || /[<>{};]/.test(family)) return;

  const key = family.toLowerCase();
  const existing = fontMap.get(key);
  const cleanWeights = weights
    .map((w) => w.trim())
    .filter((w) => /^\d{3}$/.test(w));

  if (!existing) {
    fontMap.set(key, {
      family,
      source,
      weights: Array.from(new Set(cleanWeights)),
    });
  } else {
    const merged = new Set([...existing.weights, ...cleanWeights]);
    existing.weights = Array.from(merged);
  }
}

function extractFontsFromText(
  content: string,
  filePath: string,
  fontMap: Map<string, RepoFontSummary>,
): void {
  // 1. next/font/google imports & calls
  const nextGoogleImportRegex = /import\s*\{([^}]+)\}\s*from\s*["']next\/font\/google["']/g;
  let importMatch: RegExpExecArray | null;
  while ((importMatch = nextGoogleImportRegex.exec(content)) !== null) {
    const specifiers = importMatch[1]!.split(",");
    for (const spec of specifiers) {
      const trimmed = spec.trim();
      if (!trimmed) continue;
      const aliasParts = trimmed.split(/\s+as\s+/);
      const importedName = aliasParts[0]!.trim();
      const localName = (aliasParts[1] ?? importedName).trim();
      if (!/^[A-Za-z0-9_]+$/.test(importedName)) continue;
      const familyName = importedName.replace(/_/g, " ");
      const callRegex = new RegExp(`\\b${localName}\\s*\\(\\s*\\{([\\s\\S]*?)\\}\\s*\\)`, "m");
      const callMatch = callRegex.exec(content);
      const weights: string[] = [];
      if (callMatch) {
        const wArray = callMatch[1]!.match(/weight\s*:\s*\[([^\]]+)\]/);
        if (wArray) {
          for (const w of wArray[1]!.split(",")) {
            weights.push(w.replace(/["'\s]/g, ""));
          }
        } else {
          const wSingle = callMatch[1]!.match(/weight\s*:\s*["']([^"']+)["']/);
          if (wSingle) weights.push(wSingle[1]!);
        }
      }
      addFont(fontMap, familyName, "next/font/google", weights);
    }
  }

  // 2. next/font/local
  if (/from\s*["']next\/font\/local["']/.test(content)) {
    const localCallRegex = /(?:const|let|var)\s+([a-zA-Z0-9_]+)\s*=\s*localFont\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
    let localMatch: RegExpExecArray | null;
    while ((localMatch = localCallRegex.exec(content)) !== null) {
      const varMatch = localMatch[2]!.match(/variable\s*:\s*["']--(?:font-)?([^"']+)["']/);
      const rawName = varMatch ? varMatch[1]!.replace(/[-_]+/g, " ") : localMatch[1]!;
      const formatted = rawName.replace(/\b\w/g, (c) => c.toUpperCase());
      addFont(fontMap, formatted, "next/font/local");
    }
  }

  // 3. Google Fonts URLs in <link> or CSS @import url(...)
  const gfUrlRegex = /https?:\/\/fonts\.googleapis\.com\/css2?\?([^"'\s)>\]]+)/gi;
  let gfMatch: RegExpExecArray | null;
  while ((gfMatch = gfUrlRegex.exec(content)) !== null) {
    const query = gfMatch[1]!.replace(/&amp;/g, "&");
    const params = query.split("&");
    for (const p of params) {
      if (!p.startsWith("family=")) continue;
      const spec = decodeURIComponent(p.slice("family=".length).replace(/\+/g, " "));
      const [rawFamily, axisSpec] = spec.split(":");
      if (!rawFamily) continue;
      const weights: string[] = [];
      if (axisSpec) {
        const wMatches = axisSpec.match(/\b[1-9]00\b/g);
        if (wMatches) weights.push(...wMatches);
      }
      addFont(fontMap, rawFamily, "google-fonts", weights);
    }
  }

  // 4. @font-face in CSS
  if (filePath.endsWith(".css")) {
    const fontFaceRegex = /@font-face\s*\{([^}]+)\}/gi;
    let ffMatch: RegExpExecArray | null;
    while ((ffMatch = fontFaceRegex.exec(content)) !== null) {
      const block = ffMatch[1]!;
      const fam = block.match(/font-family\s*:\s*["']?([^;"'\n]+)["']?/i);
      if (!fam) continue;
      const wt = block.match(/font-weight\s*:\s*([0-9\s]+)/i);
      const weights = wt ? wt[1]!.trim().split(/\s+/) : [];
      addFont(fontMap, fam[1]!, "font-face", weights);
    }
  }
}

function extractFontsFromCssFontVar(value: string, fontMap: Map<string, RepoFontSummary>): void {
  if (hasSecretValue(value)) return;
  const parts = value.split(",");
  for (const part of parts) {
    const clean = part.trim().replace(/^["']|["']$/g, "").trim();
    if (!clean || clean.startsWith("var(") || isGenericFontFamily(clean)) continue;
    addFont(fontMap, clean, "css-var");
    break;
  }
}

// ─── Route Extraction ────────────────────────────────────────────────────────

function extractRoutesFromPaths(
  paths: string[],
  normRoot: string,
  framework: RepoFramework = "unknown",
): RepoRouteSummary[] {
  const byRoute = new Map<string, RepoRouteSummary>();
  let fallbackIndexHtml: string | null = null;

  for (const raw of paths) {
    const clean = sanitizeRelativeRepoPath(raw);
    if (!clean || isBlockedSecretPath(clean)) continue;
    if (normRoot && !clean.startsWith(`${normRoot}/`)) continue;
    const rel = toScopedRel(clean, normRoot);

    if ((rel === "index.html" || rel === "public/index.html") && (!fallbackIndexHtml || rel === "index.html")) {
      fallbackIndexHtml = clean;
    }

    // Next.js App Router: app/**/page.{tsx,jsx,mdx}
    const appPageMatch = rel.match(/^(?:src\/)?app\/(?:(.*)\/)?page\.(?:tsx|jsx|mdx)$/);
    if (appPageMatch) {
      const rawSegs = (appPageMatch[1] ?? "").split("/").filter(Boolean);
      // Parallel-route slots (@modal) and intercepting routes ((.)photo) are not standalone pages.
      if (rawSegs.some((seg) => seg.startsWith("@") || /^\(\.{1,3}\)/.test(seg))) {
        continue;
      }
      const visibleSegs = rawSegs.filter((seg) => !(seg.startsWith("(") && seg.endsWith(")")));
      const routePath = "/" + visibleSegs.join("/");
      if (!byRoute.has(routePath)) {
        byRoute.set(routePath, { path: routePath, filePath: clean, kind: "page" });
      }
      continue;
    }

    // Pages Router / Vite / Astro / custom gallery pages:
    //   pages/**/*.{tsx,jsx,mdx,astro}, routes/**/*.{tsx,jsx,mdx} (keep numbered segments verbatim)
    //   src/<feature>/pages/**/*.{tsx,jsx,mdx} (custom gallery convention: strip ordering prefixes like 00-flat -> /flat)
    const pagesMatch = rel.match(
      /^(?:src\/)?(?:(?:([a-z0-9_-]+)\/)?pages|routes)\/(.+)\.(?:tsx|jsx|mdx|astro)$/i,
    );
    if (pagesMatch) {
      if (/\.(?:test|spec|stories)\.(?:tsx|jsx|mdx|astro)$/i.test(rel)) continue;
      const featurePrefix = pagesMatch[1];
      const inner = pagesMatch[2]!;
      const segs = inner.split("/").filter(Boolean);
      const last = segs[segs.length - 1] ?? "";
      if (segs[0] === "api" || last.startsWith("_")) continue;
      if (last === "index") segs.pop();
      const isCustomGalleryConvention =
        Boolean(featurePrefix) &&
        !/\.astro$/i.test(rel) &&
        framework !== "nextjs-app" &&
        framework !== "nextjs-pages" &&
        framework !== "astro";
      const routeSegs = isCustomGalleryConvention
        ? segs.map((seg) => seg.replace(/^\d+-/, "") || seg)
        : segs;
      const routePath = "/" + routeSegs.join("/");
      if (!byRoute.has(routePath)) {
        byRoute.set(routePath, { path: routePath, filePath: clean, kind: "page" });
      }
    }
  }

  // Standard Vite / SPA apps with an index.html entry point still serve "/".
  if (!byRoute.has("/") && fallbackIndexHtml) {
    byRoute.set("/", { path: "/", filePath: fallbackIndexHtml, kind: "page" });
  }

  return Array.from(byRoute.values())
    .sort((a, b) => {
      if (a.path === "/") return -1;
      if (b.path === "/") return 1;
      return a.path.localeCompare(b.path);
    })
    .slice(0, 100);
}

// ─── Component Extraction ────────────────────────────────────────────────────

type TsPathAlias = {
  prefix: string;
  targets: string[];
};

function parseTsConfigAliases(tsconfigRaw: string | undefined): TsPathAlias[] {
  const parsed = safeParseJsonObject(tsconfigRaw);
  const compilerOptions = parsed?.compilerOptions as Record<string, unknown> | undefined;
  const paths = compilerOptions?.paths as Record<string, unknown> | undefined;
  if (!paths || typeof paths !== "object") return [];

  const aliases: TsPathAlias[] = [];
  for (const [pattern, targetList] of Object.entries(paths)) {
    if (!Array.isArray(targetList)) continue;
    const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
    const targets = targetList
      .filter((t): t is string => typeof t === "string")
      .map((t) => {
        let norm = t.replace(/^\.\//, "");
        if (norm.endsWith("*")) norm = norm.slice(0, -1);
        return norm;
      });
    if (targets.length > 0) {
      aliases.push({ prefix, targets });
    }
  }
  return aliases;
}

function resolveComponentImportPath(
  cleanFilePath: string,
  normRoot: string,
  aliases: TsPathAlias[],
): string {
  const rel = toScopedRel(cleanFilePath, normRoot);
  const withoutExt = rel.replace(/\.(?:tsx|jsx)$/i, "").replace(/\/index$/i, "");

  for (const alias of aliases) {
    for (const target of alias.targets) {
      if (target === "" || withoutExt.startsWith(target)) {
        const rest = target === "" ? withoutExt : withoutExt.slice(target.length);
        const cleanRest = rest.replace(/^\/+/, "");
        return `${alias.prefix}${cleanRest}`;
      }
    }
  }

  if (withoutExt.startsWith("src/")) {
    return `@/${withoutExt.slice(4)}`;
  }
  return `@/${withoutExt}`;
}

function extractPropsFromContent(content: string, componentName: string): string[] {
  const props = new Set<string>();

  // Match `interface ButtonProps { ... }` or `type Props = { ... }`
  const typeBlockRegex = new RegExp(
    `(?:interface|type)\\s+(?:${componentName}Props|Props)\\b[^{=]*=?\\s*(?:[^{]*&\\s*)?\\{([\\s\\S]*?)\\}`,
    "m",
  );
  const typeMatch = typeBlockRegex.exec(content);
  if (typeMatch) {
    const body = typeMatch[1]!;
    const propLineRegex = /(?:^|\n|;)\s*(?:readonly\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\??\s*:/g;
    let m: RegExpExecArray | null;
    while ((m = propLineRegex.exec(body)) !== null) {
      const propName = m[1]!;
      if (!hasSecretValue(propName) && propName !== "children") {
        props.add(propName);
      }
      if (props.size >= 12) break;
    }
  }

  // Fallback: destructured params in `function Button({ variant, size, ... })`
  if (props.size === 0) {
    const fnParamRegex = new RegExp(
      `(?:function\\s+${componentName}|(?:const|let)\\s+${componentName}\\s*(?::[^=]+)?=\\s*(?:React\\.)?(?:forwardRef|memo)?\\s*\\([^)]*)\\(\\s*\\{([^}]{1,400})\\}`,
      "m",
    );
    const paramMatch = fnParamRegex.exec(content);
    if (paramMatch) {
      const inner = paramMatch[1]!;
      for (const rawItem of inner.split(",")) {
        const cleaned = rawItem.trim();
        if (!cleaned || cleaned.startsWith("...")) continue;
        const nameMatch = cleaned.match(/^([a-zA-Z_$][a-zA-Z0-9_$]*)/);
        if (nameMatch) {
          const propName = nameMatch[1]!;
          if (propName !== "children" && !hasSecretValue(propName)) {
            props.add(propName);
          }
          if (props.size >= 12) break;
        }
      }
    }
  }

  return Array.from(props);
}

const COMPONENT_FILE_REGEX = /^(?:src\/)?(?:components|worlds|ui|primitives)\/.+\.(?:tsx|jsx)$/i;
const MAX_INDEXED_COMPONENTS = 400;

function inferComponentNameFromPath(relPath: string): string | null {
  const withoutExt = relPath.replace(/\.(?:tsx|jsx)$/i, "");
  const segments = withoutExt.split("/").filter(Boolean);
  let base = segments[segments.length - 1] ?? "";
  if (base.toLowerCase() === "index" && segments.length >= 2) {
    base = segments[segments.length - 2] ?? "";
  }
  const parts = base
    .replace(/^\d+-/, "")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  if (parts.length === 0) return null;
  const pascal = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
  return /^[A-Z][A-Za-z0-9]*$/.test(pascal) ? pascal : null;
}

function extractComponentsFromFiles(
  files: Array<{ cleanPath: string; content: string }>,
  normRoot: string,
  aliases: TsPathAlias[],
  allPaths: string[] = [],
): RepoComponentSummary[] {
  const results: RepoComponentSummary[] = [];
  const seenKey = new Set<string>();
  const parsedFilePaths = new Set<string>();

  for (const file of files) {
    const rel = toScopedRel(file.cleanPath, normRoot);
    if (!COMPONENT_FILE_REGEX.test(rel)) continue;
    if (/\.(?:test|spec|stories)\.(?:tsx|jsx)$/i.test(rel)) continue;
    parsedFilePaths.add(file.cleanPath);

    const importPath = resolveComponentImportPath(file.cleanPath, normRoot, aliases);
    const names = new Set<string>();

    // `export [default] [async] function Name`
    const fnRegex = /export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Z][A-Za-z0-9]*)\b/g;
    let m: RegExpExecArray | null;
    while ((m = fnRegex.exec(file.content)) !== null) {
      names.add(m[1]!);
    }

    // `export const|let Name`
    const constRegex = /export\s+(?:const|let)\s+([A-Z][A-Za-z0-9]*)\b/g;
    while ((m = constRegex.exec(file.content)) !== null) {
      names.add(m[1]!);
    }

    // `export { Foo, Bar as Baz }` (skip `export type { ... }`)
    const exportListRegex = /export\s+(?!type\b)\{([^}]+)\}/g;
    while ((m = exportListRegex.exec(file.content)) !== null) {
      for (const part of m[1]!.split(",")) {
        const trimmed = part.trim();
        if (!trimmed || trimmed.startsWith("type ")) continue;
        const asParts = trimmed.split(/\s+as\s+/);
        const exported = (asParts[1] ?? asParts[0] ?? "").trim();
        if (/^[A-Z][A-Za-z0-9]*$/.test(exported)) {
          names.add(exported);
        }
      }
    }

    for (const name of names) {
      const dedupeKey = `${importPath}::${name}`;
      if (seenKey.has(dedupeKey)) continue;
      seenKey.add(dedupeKey);
      const props = extractPropsFromContent(file.content, name);
      results.push({
        name,
        importPath,
        filePath: file.cleanPath,
        ...(props.length > 0 ? { props } : {}),
      });
      if (results.length >= MAX_INDEXED_COMPONENTS) return results;
    }
  }

  // Index remaining component/world files from the full git tree (even beyond the 40-file
  // blob fetch cap) so large libraries like 150+ components + worlds are searchable via MCP.
  const sortedPaths = [...allPaths].sort();
  for (const raw of sortedPaths) {
    if (results.length >= MAX_INDEXED_COMPONENTS) break;
    const clean = sanitizeRelativeRepoPath(raw);
    if (!clean || isBlockedSecretPath(clean) || parsedFilePaths.has(clean)) continue;
    if (normRoot && !clean.startsWith(`${normRoot}/`)) continue;
    const rel = toScopedRel(clean, normRoot);
    if (!COMPONENT_FILE_REGEX.test(rel)) continue;
    if (/\.(?:test|spec|stories)\.(?:tsx|jsx)$/i.test(rel)) continue;

    const name = inferComponentNameFromPath(rel);
    if (!name) continue;
    const importPath = resolveComponentImportPath(clean, normRoot, aliases);
    const dedupeKey = `${importPath}::${name}`;
    if (seenKey.has(dedupeKey)) continue;
    seenKey.add(dedupeKey);
    results.push({
      name,
      importPath,
      filePath: clean,
    });
  }

  return results;
}

// ─── Token & Taste Synthesis ─────────────────────────────────────────────────

function pickFirstColor(
  vars: Record<string, string>,
  candidates: string[],
  fallback: string,
): string {
  for (const key of candidates) {
    const val = vars[key];
    if (!val) continue;
    const hex = colorToHexOrFallback(val, "");
    if (hex) return hex;
  }
  return fallback;
}

function parseRadiusToPxString(raw: string | undefined, fallback: string): string {
  if (!raw || hasSecretValue(raw)) return fallback;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(px|rem)?$/i);
  if (!match) return fallback;
  const num = parseFloat(match[1]!);
  if (!Number.isFinite(num)) return fallback;
  const px = match[2]?.toLowerCase() === "rem" ? num * 16 : num;
  return `${Math.max(0, Math.min(64, Math.round(px)))}px`;
}

export const MAX_EXTRACTED_CSS_VARS_BYTES = 200 * 1024;
const MAX_DTCG_TOKENS_BYTES = 128 * 1024;
const CORE_SEMANTIC_CSS_VAR_REGEX =
  /^--(?:color-)?(?:background|bg|foreground|fg|surface|card|popover|primary|secondary|accent|brand|muted|border|line|ring|focus|text|radius|font|canvas|paper|well|destructive|success|warning|error|info|input|select)(?:-|$)/i;

const utf8Encoder = new TextEncoder();

function utf8ByteLength(str: string): number {
  return utf8Encoder.encode(str).byteLength;
}

function cssVarPriorityRank(
  varName: string,
  lightVal: string | undefined,
  darkVal: string | undefined,
  priorityKeys?: ReadonlySet<string>,
): number {
  let rank = 0;
  if (!CORE_SEMANTIC_CSS_VAR_REGEX.test(varName)) rank += 4;
  if (priorityKeys && !priorityKeys.has(varName)) rank += 2;
  const sample = lightVal ?? darkVal ?? "";
  if (!looksLikeColorValue(sample)) rank += 1;
  return rank;
}

/**
 * Caps `{ light, dark }` extracted CSS vars to stay safely below Convex's 256 KiB
 * snapshot payload limit. When truncation is needed, preserves core semantic tokens,
 * app-local vars, and color vars with deterministic priority and keeps light/dark
 * mode pairs aligned.
 */
export function capExtractedCssVars(
  extracted: { light?: Record<string, string>; dark?: Record<string, string> } | null | undefined,
  options: { maxBytes?: number; priorityKeys?: ReadonlySet<string> } = {},
): { light: Record<string, string>; dark: Record<string, string> } {
  const maxBytes = options.maxBytes ?? MAX_EXTRACTED_CSS_VARS_BYTES;
  const lightIn = extracted?.light && typeof extracted.light === "object" ? extracted.light : {};
  const darkIn = extracted?.dark && typeof extracted.dark === "object" ? extracted.dark : {};

  const fullJson = JSON.stringify({ light: lightIn, dark: darkIn });
  if (fullJson.length <= maxBytes && utf8ByteLength(fullJson) <= maxBytes) {
    return { light: lightIn, dark: darkIn };
  }

  const allKeys = Array.from(new Set([...Object.keys(lightIn), ...Object.keys(darkIn)]));
  allKeys.sort((a, b) => {
    const rankDiff =
      cssVarPriorityRank(a, lightIn[a], darkIn[a], options.priorityKeys) -
      cssVarPriorityRank(b, lightIn[b], darkIn[b], options.priorityKeys);
    if (rankDiff !== 0) return rankDiff;
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const lightOut: Record<string, string> = {};
  const darkOut: Record<string, string> = {};
  let usedBytes = utf8ByteLength('{"light":{},"dark":{}}');
  let lightCount = 0;
  let darkCount = 0;

  for (const key of allKeys) {
    const lVal = lightIn[key];
    const dVal = darkIn[key];
    const includeLight = typeof lVal === "string";
    const includeDark = typeof dVal === "string";
    if (!includeLight && !includeDark) continue;

    const keyBytes = utf8ByteLength(JSON.stringify(key));
    const lightBytes = includeLight
      ? (lightCount > 0 ? 1 : 0) + keyBytes + 1 + utf8ByteLength(JSON.stringify(lVal))
      : 0;
    const darkBytes = includeDark
      ? (darkCount > 0 ? 1 : 0) + keyBytes + 1 + utf8ByteLength(JSON.stringify(dVal))
      : 0;

    if (usedBytes + lightBytes + darkBytes <= maxBytes) {
      if (includeLight) {
        lightOut[key] = lVal;
        lightCount += 1;
      }
      if (includeDark) {
        darkOut[key] = dVal;
        darkCount += 1;
      }
      usedBytes += lightBytes + darkBytes;
    } else if (includeLight && includeDark && usedBytes + lightBytes <= maxBytes) {
      lightOut[key] = lVal;
      lightCount += 1;
      usedBytes += lightBytes;
    }
  }

  return { light: lightOut, dark: darkOut };
}

function buildDtcgTokens(
  designTokens: DesignSystemTokens,
  lightVars: Record<string, string>,
  priorityKeys?: ReadonlySet<string>,
): Record<string, unknown> {
  const colorGroup: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(designTokens.colors)) {
    colorGroup[k] = { $type: "color", $value: v };
  }

  const spacingGroup: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(designTokens.spacing.scale)) {
    spacingGroup[k] = { $type: "dimension", $value: v };
  }

  const radiusGroup: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(designTokens.radii)) {
    radiusGroup[k] = { $type: "dimension", $value: v };
  }

  const baseDtcg = {
    color: colorGroup,
    typography: {
      fontFamily: { $type: "fontFamily", $value: designTokens.typography.fontFamily },
      scale: Object.fromEntries(
        Object.entries(designTokens.typography.scale).map(([k, v]) => [
          k,
          { $type: "dimension", $value: v },
        ]),
      ),
    },
    spacing: spacingGroup,
    radius: radiusGroup,
  };

  let usedBytes = utf8ByteLength(JSON.stringify(baseDtcg));
  const candidateEntries = Object.entries(lightVars).filter(([, val]) => looksLikeColorValue(val));
  candidateEntries.sort(([a, va], [b, vb]) => {
    const rankDiff = cssVarPriorityRank(a, va, undefined, priorityKeys) - cssVarPriorityRank(b, vb, undefined, priorityKeys);
    if (rankDiff !== 0) return rankDiff;
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  for (const [varName, val] of candidateEntries) {
    const key = varName.replace(/^--(?:color-)?/, "");
    if (!key || key in colorGroup) continue;
    const entry = { $type: "color", $value: val };
    const entryBytes = 1 + utf8ByteLength(JSON.stringify(key)) + 1 + utf8ByteLength(JSON.stringify(entry));
    if (usedBytes + entryBytes > MAX_DTCG_TOKENS_BYTES) break;
    colorGroup[key] = entry;
    usedBytes += entryBytes;
  }

  return baseDtcg;
}

function formatRepoTitle(fullName: string, pkgName: unknown, normRoot: string): string {
  const rawCandidate =
    typeof pkgName === "string" && pkgName.trim()
      ? pkgName.trim().replace(/^@[^/]+\//, "")
      : normRoot
        ? normRoot.split("/").pop() ?? fullName
        : fullName.split("/").pop() ?? fullName;

  const safe = stripSecretsFromText(rawCandidate).trim();
  if (!safe) return "Untitled Project";
  return safe
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function detectFramework(
  deps: Record<string, string>,
  candidatePaths: string[],
  normRoot: string,
): RepoFramework {
  const relPaths = candidatePaths.map((p) => toScopedRel(p, normRoot));
  const hasAppDir = relPaths.some((p) => /^(?:src\/)?app\/(?:.*\/)?(?:page|layout)\.(?:tsx|jsx|mdx)$/.test(p));
  const hasPagesDir = relPaths.some((p) => /^(?:src\/)?pages\/.+\.(?:tsx|jsx)$/.test(p));

  if ("next" in deps || relPaths.some((p) => /^next\.config\./.test(p))) {
    if (hasAppDir) return "nextjs-app";
    if (hasPagesDir) return "nextjs-pages";
    return "nextjs-app";
  }
  if ("astro" in deps || relPaths.some((p) => /^astro\.config\.|\.astro$/i.test(p))) {
    return "astro";
  }
  if ("vite" in deps || relPaths.some((p) => /^vite\.config\./.test(p))) {
    if ("react" in deps || "react-dom" in deps || relPaths.some((p) => /\.(?:tsx|jsx)$/.test(p))) {
      return "vite-react";
    }
  }
  if ("react" in deps || "react-dom" in deps) {
    return "react";
  }
  return "unknown";
}

function detectTailwindVersion(
  deps: Record<string, string>,
  hasTailwindV4Css: boolean,
  hasTailwindConfigFile: boolean,
): TailwindVersion {
  const twSpec = deps.tailwindcss ?? "";
  if (
    /^(?:\^|~|>=)?\s*4(?:\.|$)/.test(twSpec) ||
    Object.keys(deps).some((k) => k.startsWith("@tailwindcss/")) ||
    hasTailwindV4Css
  ) {
    return "v4";
  }
  if (twSpec.length > 0 || hasTailwindConfigFile) {
    return "v3";
  }
  return "none";
}

function detectUiLibraries(deps: Record<string, string>, hasComponentsJson: boolean): string[] {
  const libs: string[] = [];
  const hasRadix = Object.keys(deps).some((k) => k.startsWith("@radix-ui/"));
  if (hasComponentsJson || (hasRadix && ("class-variance-authority" in deps || "tailwind-merge" in deps))) {
    libs.push("shadcn/ui");
  }
  if (hasRadix) libs.push("Radix UI");
  if ("lucide-react" in deps) libs.push("lucide-react");
  if ("framer-motion" in deps || "motion" in deps) {
    libs.push("framer-motion" in deps ? "framer-motion" : "motion");
  }
  if ("class-variance-authority" in deps) libs.push("class-variance-authority");
  if ("@headlessui/react" in deps) libs.push("@headlessui/react");
  if ("@base-ui-components/react" in deps || "@base-ui/react" in deps) libs.push("Base UI");
  if ("@mui/material" in deps) libs.push("@mui/material");
  if ("@chakra-ui/react" in deps) libs.push("@chakra-ui/react");
  return libs;
}

// ─── Main Analyzer ───────────────────────────────────────────────────────────

/**
 * Deterministically analyzes allowlisted repository files into DesignSystemTokens,
 * Light/Dark DesignVariableStore, DTCG tokens, TasteProfile, routes, and component imports.
 */
export function analyzeRepoFiles(input: AnalyzeRepoInput): RepoAnalysisResult {
  const normRoot = normalizeRootPath(input.rootPath);
  const safeFiles: Array<{ cleanPath: string; content: string }> = [];
  const fileMap = new Map<string, string>();
  let totalBytes = 0;

  for (const rawFile of input.files ?? []) {
    if (safeFiles.length >= REPO_MAX_FILES) break;
    if (!rawFile || typeof rawFile.path !== "string" || typeof rawFile.content !== "string") continue;
    const cleanPath = sanitizeRelativeRepoPath(rawFile.path);
    if (!cleanPath || isBlockedSecretPath(cleanPath)) continue;
    if (fileMap.has(cleanPath)) continue;

    const content =
      rawFile.content.length > REPO_MAX_FILE_BYTES
        ? rawFile.content.slice(0, REPO_MAX_FILE_BYTES)
        : rawFile.content;
    if (totalBytes + content.length > REPO_MAX_TOTAL_BYTES) continue;

    totalBytes += content.length;
    fileMap.set(cleanPath, content);
    safeFiles.push({ cleanPath, content });
  }

  // Package & config metadata
  const pkgJson = safeParseJsonObject(findFileContent(fileMap, normRoot, ["package.json"]));
  const deps: Record<string, string> = {};
  for (const groupKey of ["dependencies", "devDependencies", "peerDependencies"] as const) {
    const group = pkgJson?.[groupKey];
    if (group && typeof group === "object" && !Array.isArray(group)) {
      for (const [k, v] of Object.entries(group as Record<string, unknown>)) {
        if (typeof v === "string") deps[k] = v;
      }
    }
  }

  const componentsJsonRaw = findFileContent(fileMap, normRoot, ["components.json"]);
  const componentsJson = safeParseJsonObject(componentsJsonRaw);
  const tsconfigRaw = findFileContent(fileMap, normRoot, ["tsconfig.json"]);
  const aliases = parseTsConfigAliases(tsconfigRaw);

  // Path corpus for framework & route detection
  const sanitizedAllPaths: string[] = [];
  const rawCorpus = input.allPaths && input.allPaths.length > 0
    ? input.allPaths
    : safeFiles.map((f) => f.cleanPath);
  for (const p of rawCorpus) {
    const clean = sanitizeRelativeRepoPath(p);
    if (clean && !isBlockedSecretPath(clean)) sanitizedAllPaths.push(clean);
  }

  const framework = detectFramework(deps, sanitizedAllPaths, normRoot);
  const uiLibraries = detectUiLibraries(deps, Boolean(componentsJson));

  // Extract CSS variables, Tailwind config, and fonts.
  // External token stylesheets (e.g. shared `tokens.css` outside `normRoot` or a sibling app)
  // are applied strictly as defaults so app-local declarations always take precedence.
  const siblingAppRoots: string[] = (() => {
    const dirs = new Map<string, { pkg: boolean; marker: boolean }>();
    for (const p of sanitizedAllPaths) {
      const slash = p.lastIndexOf("/");
      if (slash === -1) continue;
      const dir = p.slice(0, slash);
      if (normRoot && (dir === normRoot || dir.startsWith(`${normRoot}/`))) continue;
      const file = p.slice(slash + 1);
      const entry = dirs.get(dir) ?? { pkg: false, marker: false };
      if (file === "package.json") entry.pkg = true;
      if (/^(?:next\.config\.[^/]+|vite\.config\.[^/]+|astro\.config\.[^/]+|index\.html)$/.test(file)) {
        entry.marker = true;
      }
      dirs.set(dir, entry);
    }
    const siblings: string[] = [];
    for (const [dir, flags] of dirs.entries()) {
      if (flags.pkg && flags.marker) siblings.push(dir);
    }
    return siblings;
  })();

  const isAppLocalPath = (cleanPath: string): boolean => {
    if (normRoot) return cleanPath.startsWith(`${normRoot}/`);
    return !siblingAppRoots.some((sib) => cleanPath.startsWith(`${sib}/`));
  };

  const localFiles = safeFiles.filter((file) => isAppLocalPath(file.cleanPath));
  const externalFiles = safeFiles.filter((file) => !isAppLocalPath(file.cleanPath));

  const localLightVars: Record<string, string> = {};
  const localDarkVars: Record<string, string> = {};
  const externalLightVars: Record<string, string> = {};
  const externalDarkVars: Record<string, string> = {};
  const localRadii: Record<string, string> = {};
  const externalRadii: Record<string, string> = {};
  const fontMap = new Map<string, RepoFontSummary>();
  let hasTailwindV4Css = false;
  let hasDarkMode = false;
  let hasTailwindConfigFile = sanitizedAllPaths.some((p) =>
    isAppLocalPath(p) && /(?:^|\/)tailwind\.config\.(?:js|ts|mjs|cjs)$/.test(p),
  );

  const ingestFiles = (
    group: Array<{ cleanPath: string; content: string }>,
    targetLight: Record<string, string>,
    targetDark: Record<string, string>,
    targetRadii: Record<string, string>,
    isLocal: boolean,
  ): void => {
    for (const file of group) {
      extractFontsFromText(file.content, file.cleanPath, fontMap);

      const rel = toScopedRel(file.cleanPath, normRoot);
      if (/^tailwind\.config\.(?:js|ts|mjs|cjs)$/.test(rel)) {
        if (isLocal) hasTailwindConfigFile = true;
        const tw = parseTailwindV3Config(file.content);
        if (tw.hasDarkMode) hasDarkMode = true;
        for (const [varName, val] of Object.entries(tw.colors)) {
          if (!(varName in targetLight)) targetLight[varName] = val;
        }
        for (const ff of tw.fontFamilies) {
          addFont(fontMap, ff.family, "tailwind-config");
        }
        for (const [rk, rv] of Object.entries(tw.radii)) {
          if (!(rk in targetRadii)) targetRadii[rk] = rv;
        }
        continue;
      }

      if (file.cleanPath.endsWith(".css")) {
        const parsed = parseCssVarBlocks(file.content);
        if (parsed.hasTailwindV4Directive && (isLocal || !deps.tailwindcss)) {
          hasTailwindV4Css = true;
        }
        if (parsed.hasCustomDarkVariant) hasDarkMode = true;

        for (const block of parsed.blocks) {
          if (block.target === "dark") hasDarkMode = true;
          for (const decl of block.declarations) {
            const lowerVar = decl.name.toLowerCase();
            if (!isSafeCssVarName(lowerVar)) continue;
            if (hasSecretValue(decl.value)) continue;

            if (lowerVar.startsWith("--font-")) {
              extractFontsFromCssFontVar(decl.value, fontMap);
              continue;
            }
            if (lowerVar === "--radius" || lowerVar.startsWith("--radius-")) {
              const radKey = lowerVar === "--radius" ? "md" : lowerVar.slice("--radius-".length);
              if (!hasSecretValue(decl.value) && isSafeVariableColor(decl.value)) {
                targetRadii[radKey] = decl.value;
              }
            }

            const normalizedVal = normalizeCssColorValue(decl.value);
            if (!normalizedVal) continue;

            if (block.target === "dark") {
              targetDark[lowerVar] = normalizedVal;
            } else {
              targetLight[lowerVar] = normalizedVal;
            }
          }
        }
      }
    }
  };

  // Ingest app-local files first so app-local fonts lead `fontMap`, while merging CSS vars
  // and radii with external tokens as defaults overridden by app-local declarations.
  ingestFiles(localFiles, localLightVars, localDarkVars, localRadii, true);
  ingestFiles(externalFiles, externalLightVars, externalDarkVars, externalRadii, false);

  const lightVars: Record<string, string> = { ...externalLightVars, ...localLightVars };
  const darkVars: Record<string, string> = { ...externalDarkVars, ...localDarkVars };
  const extractedRadii: Record<string, string> = { ...externalRadii, ...localRadii };

  resolveCssVarReferences(externalLightVars);
  resolveCssVarReferences(externalDarkVars, externalLightVars);
  resolveCssVarReferences(lightVars);
  resolveCssVarReferences(darkVars, lightVars);
  resolveCssVarReferences(localLightVars, lightVars);
  resolveCssVarReferences(localDarkVars, { ...lightVars, ...darkVars });

  // Prune unresolved `var(--...)` from extractedCssVars if still unresolved, and drop unsafe entries
  const cleanCssVarMap = (rawMap: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (!isSafeCssVarName(k)) continue;
      if (hasSecretValue(v) || !isSafeVariableColor(v)) continue;
      out[k] = v;
    }
    return out;
  };

  const finalLocalLightVars = cleanCssVarMap(localLightVars);
  const finalLocalDarkVars = cleanCssVarMap(localDarkVars);
  const finalLightVars = cleanCssVarMap(lightVars);
  const finalDarkVars = cleanCssVarMap(darkVars);
  if (Object.keys(finalDarkVars).length > 0) hasDarkMode = true;

  const tailwindVersion = detectTailwindVersion(deps, hasTailwindV4Css, hasTailwindConfigFile);
  const fonts = Array.from(fontMap.values());
  const routes = extractRoutesFromPaths(sanitizedAllPaths, normRoot, framework);
  const components = extractComponentsFromFiles(safeFiles, normRoot, aliases, sanitizedAllPaths);

  const pickLightColor = (candidates: string[], fallback: string): string => {
    const localMatch = pickFirstColor(finalLocalLightVars, candidates, "");
    return localMatch || pickFirstColor(finalLightVars, candidates, fallback);
  };
  const pickDarkColor = (candidates: string[], fallback: string): string => {
    const localMatch = pickFirstColor(finalLocalDarkVars, candidates, "");
    return localMatch || pickFirstColor(finalDarkVars, candidates, fallback);
  };

  // Synthesize DesignSystemTokens (app-local tokens take precedence over external defaults)
  const background = pickLightColor(
    ["--color-background", "--background", "--bg", "--color-bg", "--canvas", "--flat-canvas", "--well"],
    "#FAFAF8",
  );
  const surface = pickLightColor(
    [
      "--color-surface",
      "--surface",
      "--surface-1",
      "--flat-paper",
      "--flat-surface-1",
      "--paper",
      "--surface-2",
      "--color-card",
      "--card",
      "--popover",
      "--color-muted",
    ],
    "#FFFFFF",
  );
  const text = pickLightColor(
    ["--color-foreground", "--foreground", "--fg", "--flat-fg", "--color-text", "--text"],
    isDarkHex(background) ? "#F4F4F6" : "#111111",
  );
  const textMuted = pickLightColor(
    [
      "--color-muted-foreground",
      "--muted-foreground",
      "--fg-muted",
      "--fg-subtle",
      "--flat-fg-muted",
      "--color-text-muted",
      "--text-muted",
    ],
    isDarkHex(background) ? "#9A9AA6" : "#6B6B6B",
  );
  const primary = pickLightColor(
    ["--color-primary", "--primary", "--color-brand", "--brand", "--fg", "--flat-fg"],
    "#111111",
  );
  const secondary = pickLightColor(
    ["--color-secondary", "--secondary", "--color-muted", "--muted", "--surface-2", "--surface-3", "--well"],
    "#2A2A2A",
  );
  const accent = pickLightColor(
    [
      "--color-accent",
      "--accent",
      "--accent-text",
      "--color-brand",
      "--color-ring",
      "--ring",
      "--select",
      "--focus",
      "--color-primary",
      "--primary",
    ],
    "#4B57DB",
  );
  const border = pickLightColor(
    ["--color-border", "--border", "--line", "--line-strong", "--flat-line", "--color-input", "--input"],
    isDarkHex(background) ? "#2E2E38" : "#E5E5E0",
  );

  const primaryFont = fonts.find((f) => !/mono/i.test(f.family))?.family ?? fonts[0]?.family ?? "Geist Sans";
  const baseRadiusMd = parseRadiusToPxString(extractedRadii.md ?? finalLocalLightVars["--radius"] ?? finalLightVars["--radius"], "6px");
  const baseMdNum = parseInt(baseRadiusMd, 10) || 6;
  const radiusSm = parseRadiusToPxString(extractedRadii.sm ?? finalLocalLightVars["--radius-sm"] ?? finalLightVars["--radius-sm"], `${Math.max(2, Math.round(baseMdNum * 0.65))}px`);
  const radiusLg = parseRadiusToPxString(extractedRadii.lg ?? finalLocalLightVars["--radius-lg"] ?? finalLightVars["--radius-lg"], `${Math.min(24, Math.round(baseMdNum * 1.5))}px`);
  const radiusXl = parseRadiusToPxString(extractedRadii.xl ?? finalLocalLightVars["--radius-xl"] ?? finalLightVars["--radius-xl"], `${Math.min(32, Math.round(baseMdNum * 2))}px`);

  const designTokens: DesignSystemTokens = {
    colors: {
      primary,
      secondary,
      accent,
      background,
      surface,
      text,
      textMuted,
      border,
    },
    typography: {
      fontFamily: primaryFont,
      scale: {
        xs: "0.75rem",
        sm: "0.875rem",
        base: "1rem",
        lg: "1.125rem",
        xl: "1.25rem",
        "2xl": "1.5rem",
        "3xl": "1.875rem",
        "4xl": "2.25rem",
      },
      weights: { normal: 400, medium: 500, semibold: 600, bold: 700 },
      lineHeight: { tight: "1.1", normal: "1.45", relaxed: "1.7" },
    },
    spacing: {
      unit: 8,
      scale: {
        "0": "0",
        "1": "8px",
        "2": "16px",
        "3": "24px",
        "4": "32px",
        "6": "48px",
        "8": "64px",
      },
    },
    radii: {
      sm: radiusSm,
      md: baseRadiusMd,
      lg: radiusLg,
      xl: radiusXl,
      full: "9999px",
    },
    shadows: {
      sm: "0 1px 2px rgba(0,0,0,0.06)",
      md: "0 4px 6px -1px rgba(0,0,0,0.1)",
      lg: "0 10px 15px -3px rgba(0,0,0,0.1)",
    },
    animation: {
      spring: {
        smooth: { stiffness: 220, damping: 26 },
        snappy: { stiffness: 320, damping: 22 },
        gentle: { stiffness: 160, damping: 28 },
        bouncy: { stiffness: 400, damping: 16 },
      },
    },
  };

  // Synthesize TasteProfile (satisfying both LegacyTasteProfile & TasteProfile)
  const suggestedName = formatRepoTitle(input.fullName, pkgJson?.name, normRoot);
  const frameworkLabel: Record<RepoFramework, string> = {
    "nextjs-app": "Next.js App Router",
    "nextjs-pages": "Next.js Pages Router",
    "vite-react": "Vite + React",
    astro: "Astro",
    react: "React",
    unknown: "Web App",
  };
  const twLabel = tailwindVersion === "none" ? "" : ` with Tailwind ${tailwindVersion}`;
  const uiLabel = uiLibraries.length > 0 ? ` (${uiLibraries.slice(0, 3).join(", ")})` : "";
  const suggestedBrief = stripSecretsFromText(
    `${frameworkLabel[framework]}${twLabel}${uiLabel}. ${fonts.length > 0 ? `Typography: ${fonts.map((f) => f.family).slice(0, 2).join(", ")}. ` : ""}${routes.length} routes and ${components.length} components indexed.`,
  );

  const ctaShape: TasteProfile["ctaTone"]["shape"] =
    baseMdNum <= 2 ? "sharp" : baseMdNum <= 8 ? "subtle-radius" : baseMdNum <= 16 ? "rounded" : "pill";

  const tasteProfile: TasteProfile & LegacyTasteProfile = {
    summary: suggestedBrief,
    adjectives: [
      isDarkHex(background) ? "dark-canvas" : "light-editorial",
      uiLibraries.includes("shadcn/ui") ? "component-driven" : "structured",
      tailwindVersion !== "none" ? "utility-styled" : "custom-css",
    ],
    archetypeMatch: uiLibraries.includes("shadcn/ui") ? "Modern Product SaaS" : "Design-Engineered Web App",
    archetypeConfidence: 0.85,
    layoutBias: {
      density: "balanced",
      rhythm: "uniform",
      heroStyle: "contained",
      sectionFlow: "stacked",
      gridBehavior: "strict",
      whitespaceIntent: "structural",
    },
    typographyTraits: {
      scale: "moderate",
      headingTone: /serif/i.test(primaryFont) ? "editorial" : /mono/i.test(primaryFont) ? "technical" : "geometric",
      bodyTone: /mono/i.test(primaryFont) ? "technical" : "neutral",
      contrast: "medium",
      casePreference: "mixed",
      recommendedPairings: fonts.map((f) => f.family).slice(0, 4),
    },
    colorBehavior: {
      mode: hasDarkMode ? "mixed" : isDarkHex(background) ? "dark" : "light",
      palette: accent === primary ? "restrained" : "neutral-plus-accent",
      accentStrategy: "single-pop",
      saturation: "moderate",
      temperature: "neutral",
      suggestedColors: {
        background,
        surface,
        text,
        accent,
        secondary,
      },
    },
    imageTreatment: {
      style: "product",
      sizing: "contained",
      treatment: "raw",
      cornerRadius: baseMdNum <= 2 ? "none" : baseMdNum <= 8 ? "subtle" : "rounded",
      borders: true,
      shadow: "subtle",
      aspectPreference: "landscape",
    },
    ctaTone: {
      style: "technical",
      shape: ctaShape,
      hierarchy: "primary-dominant",
    },
    avoid: [],
    confidence: 0.85,
    referenceCount: 1,
    dominantReferenceType: "ui-screenshot",
    warnings: [],
  };

  // Build Light + Dark DesignVariableStore
  const seededStore = createDefaultVariableStore(designTokens, tasteProfile);
  const darkOverrides: Record<string, string> = {
    "color-background": pickDarkColor(
      ["--color-background", "--background", "--bg", "--color-bg", "--canvas", "--flat-canvas", "--well"],
      "#111114",
    ),
    "color-surface": pickDarkColor(
      ["--color-surface", "--surface", "--surface-1", "--color-card", "--card", "--popover", "--color-muted"],
      "#1B1B20",
    ),
    "color-text": pickDarkColor(
      ["--color-foreground", "--foreground", "--fg", "--color-text", "--text"],
      "#F4F4F6",
    ),
    "color-text-muted": pickDarkColor(
      ["--color-muted-foreground", "--muted-foreground", "--fg-muted", "--color-text-muted", "--text-muted"],
      "#9A9AA6",
    ),
    "color-accent": pickDarkColor(
      ["--color-accent", "--accent", "--color-brand", "--color-ring", "--ring"],
      accent,
    ),
    "color-primary": pickDarkColor(
      ["--color-primary", "--primary", "--color-brand", "--brand"],
      "#FFFFFF",
    ),
    "color-secondary": pickDarkColor(
      ["--color-secondary", "--secondary", "--color-muted", "--muted"],
      "#26262E",
    ),
    "color-border": pickDarkColor(
      ["--color-border", "--border", "--line", "--color-input", "--input"],
      "#2E2E38",
    ),
  };

  const variables: DesignVariable[] = seededStore.variables.map((v) => {
    if (v.scope === "color" && darkOverrides[v.id]) {
      return {
        ...v,
        values: {
          ...v.values,
          dark: darkOverrides[v.id]!,
        },
      };
    }
    return v;
  });

  const seenIds = new Set(variables.map((v) => v.id));
  const seenCssVars = new Set(variables.map((v) => v.cssVar));

  // Append extra extracted color tokens up to MAX_DESIGN_VARIABLES (app-local tokens first)
  const allColorVarNames = Array.from(
    new Set([
      ...Object.keys(finalLocalLightVars),
      ...Object.keys(finalLocalDarkVars),
      ...Object.keys(finalLightVars),
      ...Object.keys(finalDarkVars),
    ]),
  );
  for (const rawVarName of allColorVarNames) {
    if (variables.length >= MAX_DESIGN_VARIABLES) break;
    const rawLight = finalLightVars[rawVarName];
    const rawDark = finalDarkVars[rawVarName];
    const candidateSample = rawLight ?? rawDark;
    if (!candidateSample || !looksLikeColorValue(candidateSample)) continue;

    const cssVar = normalizeCssVarName(rawVarName, "color");
    const id = slugifyVariableId(rawVarName, "color");
    if (seenIds.has(id) || seenCssVars.has(cssVar)) continue;

    const lightColor =
      rawLight && looksLikeColorValue(rawLight) && isSafeVariableColor(rawLight) && !hasSecretValue(rawLight)
        ? rawLight
        : undefined;
    const darkColor =
      rawDark && looksLikeColorValue(rawDark) && isSafeVariableColor(rawDark) && !hasSecretValue(rawDark)
        ? rawDark
        : undefined;
    if (!lightColor && !darkColor) continue;

    const label = rawVarName
      .replace(/^--(?:color-)?/, "")
      .split("-")
      .filter(Boolean)
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(" ") || "Color";

    seenIds.add(id);
    seenCssVars.add(cssVar);
    variables.push({
      id,
      name: label.slice(0, 64),
      cssVar,
      type: "color",
      scope: "color",
      values: {
        light: lightColor ?? darkColor!,
        dark: darkColor ?? lightColor!,
      },
    });
  }

  const variableStore =
    sanitizeDesignVariableStore({
      modes: seededStore.modes,
      activeModeId: "light",
      variables,
    }) ?? seededStore;

  const localCssVarKeys = new Set([
    ...Object.keys(finalLocalLightVars),
    ...Object.keys(finalLocalDarkVars),
  ]);
  const cappedExtractedCssVars = capExtractedCssVars(
    { light: finalLightVars, dark: finalDarkVars },
    { priorityKeys: localCssVarKeys },
  );
  const dtcg = buildDtcgTokens(designTokens, cappedExtractedCssVars.light, localCssVarKeys);
  const cssVarCount = new Set([
    ...Object.keys(finalLightVars),
    ...Object.keys(finalDarkVars),
  ]).size;

  const linkedRepo: LinkedRepoInfo = {
    source: input.source,
    fullName: input.fullName,
    ...(input.githubRepoId !== undefined ? { githubRepoId: input.githubRepoId } : {}),
    ...(input.installationId !== undefined ? { installationId: input.installationId } : {}),
    ...(input.defaultBranch ? { defaultBranch: input.defaultBranch } : {}),
    ...(normRoot
      ? { rootPath: normRoot }
      : input.rootPath === ""
        ? { rootPath: "" }
        : {}),
    ...(normalizeRepoKey(input.fullName) ? { repoKey: normalizeRepoKey(input.fullName)! } : {}),
    ...(input.ref || input.defaultBranch ? { lastSyncedRef: input.ref ?? input.defaultBranch } : {}),
    lastAnalyzedAt: Date.now(),
    analyzerVersion: REPO_ANALYZER_VERSION,
  };

  return {
    analyzerVersion: REPO_ANALYZER_VERSION,
    suggestedName,
    suggestedBrief,
    linkedRepo,
    framework,
    tailwindVersion,
    uiLibraries,
    fonts,
    routes,
    components,
    extractedCssVars: cappedExtractedCssVars,
    designTokens,
    variableStore,
    dtcg,
    tasteProfile: tasteProfile as LegacyTasteProfile & Record<string, unknown>,
    stats: {
      scannedFileCount: safeFiles.length,
      cssVarCount,
      routeCount: routes.length,
      componentCount: components.length,
      hasDarkMode,
    },
  };
}
