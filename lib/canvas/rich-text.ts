// lib/canvas/rich-text.ts
// Pure isomorphic rich-text span engine and typography helpers.
// Zero React, DOM, or Node dependencies — shared by canvas, validator, HTML/TSX export, and agents.

import type { GradientValue } from "./design-node";
import { gradientToCss, isSafeGradientColor } from "./gradient-utils";

export type TextSpan = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  color?: string;
  href?: string;
};

export type TextSpanMarkKey = "bold" | "italic" | "underline" | "strikethrough" | "code";
export type TextSpanMarks = Omit<TextSpan, "text">;

export type ActiveMarksSummary = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  code: boolean;
  color: string | null;
  href: string | null;
  hasAnyMark: boolean;
};

const MAX_TEXT_SPANS = 128;
const MAX_RICH_TEXT_CHARS = 16_000;
const MAX_HREF_LEN = 2048;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Strict CSS color allowlist for inline text spans.
 * Permits hex, rgb/rgba, hsl/hsla, oklch/oklab/lch/lab, and CSS named colors.
 * Rejects control chars, quotes, `;`, `{`, `}`, `<`, `>`, `url(`, `expression(`,
 * `javascript:`, `data:`, and unbalanced parentheses.
 */
export function isSafeSpanColor(raw: string): boolean {
  return isSafeGradientColor(raw);
}

/**
 * Strict URL allowlist for inline text span links.
 * Permits `https://`, `http://`, `mailto:`, `tel:`, relative `/` (excluding protocol-relative `//` or `/\`), and `#` fragments.
 * Rejects `javascript:`, `data:`, `vbscript:`, control chars, `<`, and `>`.
 */
export function sanitizeSpanHref(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (CONTROL_CHAR_RE.test(raw)) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_HREF_LEN) return undefined;
  if (trimmed.includes("<") || trimmed.includes(">")) return undefined;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:")
  ) {
    return undefined;
  }

  if (lower.startsWith("https://")) {
    return trimmed.length > "https://".length ? trimmed : undefined;
  }
  if (lower.startsWith("http://")) {
    return trimmed.length > "http://".length ? trimmed : undefined;
  }
  if (lower.startsWith("mailto:")) {
    return trimmed.length > "mailto:".length ? trimmed : undefined;
  }
  if (lower.startsWith("tel:")) {
    return trimmed.length > "tel:".length ? trimmed : undefined;
  }
  if (trimmed.startsWith("#")) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return undefined;
    return trimmed;
  }

  return undefined;
}

function cleanSpanMarks(span: TextSpan): TextSpan {
  const cleaned: TextSpan = { text: span.text };
  if (span.bold === true) cleaned.bold = true;
  if (span.italic === true) cleaned.italic = true;
  if (span.underline === true) cleaned.underline = true;
  if (span.strikethrough === true) cleaned.strikethrough = true;
  if (span.code === true) cleaned.code = true;
  if (typeof span.color === "string" && span.color.trim().length > 0) {
    cleaned.color = span.color.trim();
  }
  if (typeof span.href === "string" && span.href.trim().length > 0) {
    cleaned.href = span.href.trim();
  }
  return cleaned;
}

function sameSpanMarks(a: TextSpan, b: TextSpan): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.strikethrough) === Boolean(b.strikethrough) &&
    Boolean(a.code) === Boolean(b.code) &&
    (a.color ?? undefined) === (b.color ?? undefined) &&
    (a.href ?? undefined) === (b.href ?? undefined)
  );
}

function extractMarksOnly(span: TextSpan): TextSpanMarks {
  const marks: TextSpanMarks = {};
  if (span.bold === true) marks.bold = true;
  if (span.italic === true) marks.italic = true;
  if (span.underline === true) marks.underline = true;
  if (span.strikethrough === true) marks.strikethrough = true;
  if (span.code === true) marks.code = true;
  if (typeof span.color === "string" && span.color.trim().length > 0) {
    marks.color = span.color.trim();
  }
  if (typeof span.href === "string" && span.href.trim().length > 0) {
    marks.href = span.href.trim();
  }
  return marks;
}

/**
 * Drops empty spans, strips false/undefined/empty marks, and merges adjacent spans
 * carrying identical formatting marks. Never mutates the input array.
 */
export function normalizeSpans(spans: readonly TextSpan[]): TextSpan[] {
  const out: TextSpan[] = [];
  for (const rawSpan of spans) {
    if (!rawSpan || typeof rawSpan.text !== "string" || rawSpan.text.length === 0) {
      continue;
    }
    const clean = cleanSpanMarks(rawSpan);
    const prev = out[out.length - 1];
    if (prev && sameSpanMarks(prev, clean)) {
      prev.text += clean.text;
    } else {
      out.push(clean);
    }
  }
  return out;
}

/** Returns true if at least one span carries any truthy formatting mark. */
export function hasRichFormatting(spans: readonly TextSpan[] | undefined): boolean {
  if (!spans || spans.length === 0) return false;
  return spans.some(
    (s) =>
      Boolean(s.bold) ||
      Boolean(s.italic) ||
      Boolean(s.underline) ||
      Boolean(s.strikethrough) ||
      Boolean(s.code) ||
      (typeof s.color === "string" && s.color.trim().length > 0) ||
      (typeof s.href === "string" && s.href.trim().length > 0),
  );
}

/**
 * Returns `content.richText` only when it carries active formatting marks AND matches
 * `content.text` (when `content.text` is defined). Prevents stale `richText` spans from
 * shadowing a newer plain-text `content.text` edit across canvas and exporters.
 */
export function getEffectiveRichText(
  content?: { text?: string; richText?: readonly TextSpan[] } | null,
): TextSpan[] | undefined {
  if (!content?.richText || !hasRichFormatting(content.richText)) return undefined;
  if (typeof content.text === "string" && spansToPlainText(content.richText) !== content.text) {
    return undefined;
  }
  return content.richText as TextSpan[];
}

/**
 * Validates and sanitizes an unknown richText payload.
 * Caps at 128 spans and 16,000 total characters, drops invalid spans/marks, merges adjacent
 * identical spans, and returns `undefined` if empty or plain-only (no formatting marks).
 */
export function sanitizeTextSpans(raw: unknown): TextSpan[] | undefined {
  if (!Array.isArray(raw)) return undefined;

  const result: TextSpan[] = [];
  let totalChars = 0;

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.text !== "string" || candidate.text.length === 0) continue;

    const remaining = MAX_RICH_TEXT_CHARS - totalChars;
    if (remaining <= 0) break;

    const text =
      candidate.text.length > remaining ? candidate.text.slice(0, remaining) : candidate.text;

    const span: TextSpan = { text };
    if (candidate.bold === true) span.bold = true;
    if (candidate.italic === true) span.italic = true;
    if (candidate.underline === true) span.underline = true;
    if (candidate.strikethrough === true) span.strikethrough = true;
    if (candidate.code === true) span.code = true;
    if (typeof candidate.color === "string" && isSafeSpanColor(candidate.color)) {
      span.color = candidate.color.trim();
    }
    const safeHref = sanitizeSpanHref(candidate.href);
    if (safeHref) {
      span.href = safeHref;
    }

    const prev = result[result.length - 1];
    if (prev && sameSpanMarks(prev, span)) {
      prev.text += span.text;
      totalChars += span.text.length;
    } else {
      if (result.length >= MAX_TEXT_SPANS) break;
      result.push(span);
      totalChars += span.text.length;
    }
  }

  if (result.length === 0 || !hasRichFormatting(result)) {
    return undefined;
  }

  return result;
}

export function plainTextToSpans(text: string): TextSpan[] {
  return text.length > 0 ? [{ text }] : [];
}

export function spansToPlainText(spans: readonly TextSpan[]): string {
  let out = "";
  for (const span of spans) {
    if (typeof span.text === "string") out += span.text;
  }
  return out;
}

function clampRange(totalLen: number, start: number, end: number): [number, number] {
  const a = Number.isFinite(start) ? Math.floor(start) : 0;
  const b = Number.isFinite(end) ? Math.floor(end) : 0;
  const lo = Math.max(0, Math.min(totalLen, Math.min(a, b)));
  const hi = Math.max(0, Math.min(totalLen, Math.max(a, b)));
  return [lo, hi];
}

function mergeSpanPatch(base: TextSpan, patch: Partial<TextSpanMarks>, text: string): TextSpan {
  const next: TextSpan = { ...base, text };
  const patchRecord = patch as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;

  for (const key of Object.keys(patchRecord)) {
    const val = patchRecord[key];
    if (val === undefined || val === false || val === "") {
      delete nextRecord[key];
      continue;
    }
    if (key === "color") {
      if (typeof val === "string" && isSafeSpanColor(val)) {
        next.color = val.trim();
      } else {
        delete next.color;
      }
    } else if (key === "href") {
      const safe = sanitizeSpanHref(val);
      if (safe) {
        next.href = safe;
      } else {
        delete next.href;
      }
    } else if (
      key === "bold" ||
      key === "italic" ||
      key === "underline" ||
      key === "strikethrough" ||
      key === "code"
    ) {
      if (val === true) {
        next[key] = true;
      } else {
        delete next[key];
      }
    }
  }

  return next;
}

/**
 * Applies a partial mark patch across character offsets `[start, end)`.
 * Splits spans cleanly at range boundaries, removes marks patched to `undefined`/`false`,
 * and normalizes adjacent spans.
 */
export function applyMarkToRange(
  spans: readonly TextSpan[],
  start: number,
  end: number,
  patch: Partial<TextSpanMarks>,
): TextSpan[] {
  const totalLen = spansToPlainText(spans).length;
  const [s, e] = clampRange(totalLen, start, end);
  if (s >= e) return normalizeSpans(spans);

  const out: TextSpan[] = [];
  let offset = 0;

  for (const span of spans) {
    const len = span.text.length;
    if (len === 0) continue;
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;

    if (spanEnd <= s || spanStart >= e) {
      out.push({ ...span });
      continue;
    }

    if (s > spanStart) {
      out.push({ ...span, text: span.text.slice(0, s - spanStart) });
    }

    const overlapStart = Math.max(spanStart, s) - spanStart;
    const overlapEnd = Math.min(spanEnd, e) - spanStart;
    if (overlapEnd > overlapStart) {
      out.push(mergeSpanPatch(span, patch, span.text.slice(overlapStart, overlapEnd)));
    }

    if (e < spanEnd) {
      out.push({ ...span, text: span.text.slice(e - spanStart) });
    }
  }

  return normalizeSpans(out);
}

/**
 * Toggles a boolean mark across `[start, end)`: turns it off if EVERY character in the range
 * already carries the mark, otherwise turns it on.
 */
export function toggleBooleanMarkInRange(
  spans: readonly TextSpan[],
  start: number,
  end: number,
  key: TextSpanMarkKey,
): TextSpan[] {
  const totalLen = spansToPlainText(spans).length;
  const [s, e] = clampRange(totalLen, start, end);
  if (s >= e) return normalizeSpans(spans);

  let allActive = true;
  let offset = 0;
  for (const span of spans) {
    const len = span.text.length;
    if (len === 0) continue;
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;

    if (spanEnd > s && spanStart < e) {
      if (span[key] !== true) {
        allActive = false;
        break;
      }
    }
  }

  return applyMarkToRange(spans, s, e, { [key]: !allActive });
}

/** Removes all inline formatting marks in `[start, end)`. */
export function clearMarksInRange(
  spans: readonly TextSpan[],
  start: number,
  end: number,
): TextSpan[] {
  return applyMarkToRange(spans, start, end, {
    bold: undefined,
    italic: undefined,
    underline: undefined,
    strikethrough: undefined,
    code: undefined,
    color: undefined,
    href: undefined,
  });
}

/**
 * Inspects all spans intersecting `[start, end)` and reports active mark state.
 * For a collapsed caret (`start === end`), inspects the character immediately preceding
 * the caret (or index 0 when at the start of non-empty text).
 */
export function getActiveMarksInRange(
  spans: readonly TextSpan[],
  start: number,
  end: number,
): ActiveMarksSummary {
  const empty: ActiveMarksSummary = {
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    code: false,
    color: null,
    href: null,
    hasAnyMark: false,
  };

  const totalLen = spansToPlainText(spans).length;
  if (totalLen === 0) return empty;

  let [s, e] = clampRange(totalLen, start, end);
  if (s === e) {
    const probe = s > 0 ? s - 1 : 0;
    s = probe;
    e = probe + 1;
  }

  const intersecting: TextSpan[] = [];
  let offset = 0;
  for (const span of spans) {
    const len = span.text.length;
    if (len === 0) continue;
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;

    if (spanEnd > s && spanStart < e) {
      intersecting.push(span);
    }
  }

  if (intersecting.length === 0) return empty;

  const bold = intersecting.every((sp) => sp.bold === true);
  const italic = intersecting.every((sp) => sp.italic === true);
  const underline = intersecting.every((sp) => sp.underline === true);
  const strikethrough = intersecting.every((sp) => sp.strikethrough === true);
  const code = intersecting.every((sp) => sp.code === true);

  const firstColor = intersecting[0]!.color?.trim() || null;
  const color =
    firstColor && intersecting.every((sp) => (sp.color?.trim() || null) === firstColor)
      ? firstColor
      : null;

  const firstHref = intersecting[0]!.href?.trim() || null;
  const href =
    firstHref && intersecting.every((sp) => (sp.href?.trim() || null) === firstHref)
      ? firstHref
      : null;

  const hasAnyMark = hasRichFormatting(intersecting);

  return {
    bold,
    italic,
    underline,
    strikethrough,
    code,
    color,
    href,
    hasAnyMark,
  };
}

function sliceSpans(spans: readonly TextSpan[], start: number, end: number): TextSpan[] {
  if (start >= end) return [];
  const out: TextSpan[] = [];
  let offset = 0;

  for (const span of spans) {
    const len = span.text.length;
    if (len === 0) continue;
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;

    if (spanEnd <= start || spanStart >= end) continue;
    const localStart = Math.max(spanStart, start) - spanStart;
    const localEnd = Math.min(spanEnd, end) - spanStart;
    if (localEnd > localStart) {
      out.push({ ...span, text: span.text.slice(localStart, localEnd) });
    }
  }

  return out;
}

function marksAtOffset(spans: readonly TextSpan[], index: number): TextSpanMarks {
  if (index < 0) return {};
  let offset = 0;
  for (const span of spans) {
    const len = span.text.length;
    if (len === 0) continue;
    if (index >= offset && index < offset + len) {
      return extractMarksOnly(span);
    }
    offset += len;
  }
  return {};
}

export type RichTextEditHint = {
  /** Caret offset in `newPlainText` immediately after the edit. */
  caretAfter?: number;
  /** Exact replaced range `[replaceStart, replaceEnd)` in `oldPlain` before the edit, when known. */
  replaceStart?: number;
  replaceEnd?: number;
};

/**
 * Reconciles a plain-text edit (e.g., contentEditable input or paste) against existing styled
 * spans by preserving maximal common prefix and suffix spans verbatim and inheriting marks
 * at the edit site for newly inserted text.
 */
export function reconcileTextEditWithSpans(
  oldSpans: readonly TextSpan[],
  newPlainText: string,
  hint?: RichTextEditHint,
): TextSpan[] {
  const oldPlain = spansToPlainText(oldSpans);
  if (newPlainText === oldPlain) return normalizeSpans(oldSpans);
  if (newPlainText.length === 0) return [];
  if (oldPlain.length === 0) return [{ text: newPlainText }];

  const minLen = Math.min(oldPlain.length, newPlainText.length);
  let p = 0;
  let oldEditEnd = oldPlain.length;
  let newEditEnd = newPlainText.length;
  let resolvedFromHint = false;

  if (
    typeof hint?.replaceStart === "number" &&
    typeof hint?.replaceEnd === "number" &&
    Number.isFinite(hint.replaceStart) &&
    Number.isFinite(hint.replaceEnd)
  ) {
    const rs = Math.floor(hint.replaceStart);
    const re = Math.floor(hint.replaceEnd);
    if (rs >= 0 && rs <= re && re <= oldPlain.length) {
      const suffixLen = oldPlain.length - re;
      const candidateNewEnd = newPlainText.length - suffixLen;
      if (
        candidateNewEnd >= rs &&
        oldPlain.slice(0, rs) === newPlainText.slice(0, rs) &&
        oldPlain.slice(re) === newPlainText.slice(candidateNewEnd)
      ) {
        p = rs;
        oldEditEnd = re;
        newEditEnd = candidateNewEnd;
        resolvedFromHint = true;
      }
    }
  }

  if (!resolvedFromHint) {
    let maxP = 0;
    while (maxP < minLen && oldPlain.charCodeAt(maxP) === newPlainText.charCodeAt(maxP)) {
      maxP++;
    }

    let maxS = 0;
    while (
      maxS < minLen &&
      oldPlain.charCodeAt(oldPlain.length - 1 - maxS) ===
        newPlainText.charCodeAt(newPlainText.length - 1 - maxS)
    ) {
      maxS++;
    }

    if (typeof hint?.caretAfter === "number" && Number.isFinite(hint.caretAfter)) {
      const preserved = Math.min(minLen, maxP + maxS);
      const minValidS = Math.max(0, preserved - maxP);
      const maxValidS = Math.min(maxS, preserved);
      const clampedCaret = Math.max(0, Math.min(newPlainText.length, Math.floor(hint.caretAfter)));
      const desiredS = newPlainText.length - clampedCaret;
      const s = Math.max(minValidS, Math.min(maxValidS, desiredS));
      p = preserved - s;
      oldEditEnd = oldPlain.length - s;
      newEditEnd = newPlainText.length - s;
    } else {
      p = maxP;
      const s = Math.min(maxS, minLen - p);
      oldEditEnd = oldPlain.length - s;
      newEditEnd = newPlainText.length - s;
    }
  }

  const inserted = newPlainText.slice(p, newEditEnd);

  const prefixSpans = sliceSpans(oldSpans, 0, p);
  const suffixSpans = sliceSpans(oldSpans, oldEditEnd, oldPlain.length);

  if (inserted.length === 0) {
    return normalizeSpans([...prefixSpans, ...suffixSpans]);
  }

  // Replacing existing characters inherits marks from the first replaced character at `p`.
  // Pure insertion inherits marks from `p - 1` when `p > 0` (end/boundary typing continues
  // the preceding run's marks), or `0` when inserting at the very start of the string.
  const inheritIdx = oldEditEnd > p ? p : p > 0 ? p - 1 : 0;
  const inheritedMarks = marksAtOffset(oldSpans, inheritIdx);
  const insertedSpan: TextSpan = { text: inserted, ...inheritedMarks };

  return normalizeSpans([...prefixSpans, insertedSpan, ...suffixSpans]);
}

// ── CSS & Export Helpers ───────────────────────────────────────────────────

/**
 * Produces CSS properties for gradient text fill applied to an inner text element
 * (never the outer frame/box) so box backgrounds never clip.
 */
export function textGradientToCss(
  gradient?: GradientValue | null,
): Record<string, string> | null {
  if (!gradient || !Array.isArray(gradient.stops) || gradient.stops.length < 2) {
    return null;
  }
  const css = gradientToCss(gradient);
  if (!css) return null;
  return {
    backgroundImage: css,
    backgroundClip: "text",
    WebkitBackgroundClip: "text",
    color: "transparent",
    WebkitTextFillColor: "transparent",
  };
}

/** Maps a single TextSpan's marks to inline CSS properties (React/HTML compatible). */
export function spanToInlineCss(span: TextSpan): Record<string, string | number> {
  const css: Record<string, string | number> = {};

  if (span.bold) css.fontWeight = 700;
  if (span.italic) css.fontStyle = "italic";

  if (span.underline && span.strikethrough) {
    css.textDecoration = "underline line-through";
  } else if (span.underline) {
    css.textDecoration = "underline";
  } else if (span.strikethrough) {
    css.textDecoration = "line-through";
  }

  if (span.code) {
    css.fontFamily = "var(--font-mono, ui-monospace, monospace)";
    css.fontSize = "0.9em";
    css.backgroundColor = "rgba(128,128,128,0.14)";
    css.padding = "1px 5px";
    css.borderRadius = "4px";
  }

  if (typeof span.color === "string" && isSafeSpanColor(span.color)) {
    const safeColor = span.color.trim();
    css.color = safeColor;
    css.WebkitTextFillColor = safeColor;
  }

  return css;
}

function serializeSpanInlineStyle(css: Record<string, string | number>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(css)) {
    if (value === undefined || value === null || value === "") continue;
    const kebab = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    parts.push(`${kebab}: ${String(value)}`);
  }
  return parts.join("; ");
}

/**
 * Renders sanitized inline spans to safe semantic HTML (`<a>`, `<code>`, `<span>`, or plain text).
 * All text, URLs, and styles are escaped via `escapeHtml` — zero raw HTML injection.
 */
export function richTextToHtml(
  spans: readonly TextSpan[],
  escapeHtml: (s: string) => string,
  options?: { disableLinks?: boolean },
): string {
  const disableLinks = Boolean(options?.disableLinks);
  const parts: string[] = [];

  for (const span of spans) {
    if (!span || typeof span.text !== "string" || span.text.length === 0) continue;
    const escapedText = escapeHtml(span.text);
    const safeHref = disableLinks ? undefined : sanitizeSpanHref(span.href);
    const styleStr = serializeSpanInlineStyle(spanToInlineCss(span));
    const styleAttr = styleStr ? ` style="${escapeHtml(styleStr)}"` : "";

    if (span.code) {
      const codeHtml = `<code${styleAttr}>${escapedText}</code>`;
      if (safeHref) {
        parts.push(
          `<a href="${escapeHtml(safeHref)}" rel="noopener noreferrer">${codeHtml}</a>`,
        );
      } else {
        parts.push(codeHtml);
      }
    } else if (safeHref) {
      parts.push(
        `<a href="${escapeHtml(safeHref)}" rel="noopener noreferrer"${styleAttr}>${escapedText}</a>`,
      );
    } else if (styleAttr) {
      parts.push(`<span${styleAttr}>${escapedText}</span>`);
    } else {
      parts.push(escapedText);
    }
  }

  return parts.join("");
}
