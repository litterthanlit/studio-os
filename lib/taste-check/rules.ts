import { fontMatches } from "@/lib/canvas/design-node-taste-validator";
import { colorDistance, parseColor, toHex, toOklab, type RGBA } from "@/lib/verify/color";
import {
  TasteCheckRefusal,
  type PageElement,
  type PageFacts,
  type TasteCheckResult,
  type TasteDimension,
  type TasteFix,
  type TasteIssue,
  type TasteTargets,
} from "./types";

export const PALETTE_MATCH_DELTA_E = 3; // same as TOKEN_MATCH_DELTA_E in lib/verify/checks/tokens.ts
export const FIX_CHROMA_WINDOW = 0.04; // OKLab chroma, Math.hypot(a, b) of toOklab()
export const HEADING_MIN_PX = 28; // as the tree validator
export const BODY_MIN_PX = 12;
export const BODY_MAX_PX = 18;
export const SHAPE_MIN_SIDE_PX = 24;
export const MATCH_SHARE = 0.9; // an area at or above this matches
export const NEAR_SHARE = 0.7; // at or above this, and below MATCH_SHARE, is near
/** Used only to order issues across areas. Never shown. */
export const ORDER_WEIGHTS = { palette: 30, typography: 30, spacing: 20, shape: 20 } as const;
export const MAX_ISSUES = 25;

const MAX_ELEMENTS_PER_ISSUE = 5;

type ParsedPaletteEntry = {
  hex: string;
  rgba: RGBA;
  chroma: number;
};

type RankedIssue = {
  issue: TasteIssue;
  orderWeight: number;
};

type ElementRef = { key: string; nodeId?: string; text?: string };

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function capitalize(text: string): string {
  return text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : text;
}

function stateForShare(share: number): "match" | "near" | "off" {
  if (share >= MATCH_SHARE) return "match";
  if (share >= NEAR_SHARE) return "near";
  return "off";
}

function pctPhrase(share: number, subject: string, ofSubject?: string): string {
  const pct = Math.round(share * 100);
  if (pct === 100) return `all ${subject}`;
  if (pct === 0) return `none of ${ofSubject ?? `the ${subject}`}`;
  return `${pct}% of ${subject}`;
}

function clippedArea(box: PageElement["box"], root: PageElement["box"]): number {
  const x0 = Math.max(box.x, root.x);
  const y0 = Math.max(box.y, root.y);
  const x1 = Math.min(box.x + box.width, root.x + root.width);
  const y1 = Math.min(box.y + box.height, root.y + root.height);
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

function toElementRef(el: Pick<PageElement, "key" | "nodeId" | "text">): ElementRef {
  const ref: ElementRef = { key: el.key };
  if (el.nodeId !== undefined) ref.nodeId = el.nodeId;
  if (el.text !== undefined) ref.text = el.text;
  return ref;
}

function pickFixColor(source: RGBA, palette: ParsedPaletteEntry[]): string {
  const [, sa, sb] = toOklab(source);
  const sourceChroma = Math.hypot(sa, sb);
  const withinChroma = palette.filter((p) => Math.abs(p.chroma - sourceChroma) <= FIX_CHROMA_WINDOW);
  const pool = withinChroma.length > 0 ? withinChroma : palette;
  let best = pool[0]!;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of pool) {
    const dist = colorDistance(source, candidate.rgba);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best.hex;
}

function buildElementFixes(
  listed: ElementRef[],
  mode: "html" | "artboard",
  cssDeclarations: Record<string, string>,
  patchStyle: Record<string, unknown> | null,
): TasteFix[] {
  if (mode === "html") {
    return listed.map((el) => ({
      kind: "css",
      selector: el.key,
      declarations: { ...cssDeclarations },
    }));
  }
  if (!patchStyle) return [];
  const seenNodeIds = new Set<string>();
  const fixes: TasteFix[] = [];
  for (const el of listed) {
    if (!el.nodeId || seenNodeIds.has(el.nodeId)) continue;
    seenNodeIds.add(el.nodeId);
    fixes.push({
      kind: "patch_node",
      nodeId: el.nodeId,
      style: { ...patchStyle },
    });
  }
  return fixes;
}

function judgePalette(
  facts: PageFacts,
  targets: TasteTargets,
  mode: "html" | "artboard",
  tree?: import("@/lib/canvas/design-node").DesignNode,
): {
  reading: TasteCheckResult["readings"][number];
  share?: number;
  issues: RankedIssue[];
} {
  const parsedPalette: ParsedPaletteEntry[] = [];
  for (const entry of targets.palette) {
    const rgba = parseColor(entry);
    if (!rgba) continue;
    const [, a, b] = toOklab(rgba);
    parsedPalette.push({
      hex: toHex(rgba).toLowerCase(),
      rgba,
      chroma: Math.hypot(a, b),
    });
  }

  if (parsedPalette.length === 0) {
    return {
      reading: {
        id: "palette",
        state: "skipped",
        reading: "Skipped because the taste profile has no palette.",
      },
      issues: [],
    };
  }

  const isOnPalette = (rgba: RGBA): boolean =>
    parsedPalette.some((p) => colorDistance(rgba, p.rgba) <= PALETTE_MATCH_DELTA_E);

  const MINOR_NEUTRAL_GRAYS = new Set([
    "#f5f5f5",
    "#fafafa",
    "#f4f4f5",
    "#eeeeee",
    "#e5e5e5",
  ]);
  const STATUS_NAME_RE = /^\s*status\s*:/i;
  const STATUS_KEY_RE = /(?:^|[\s>#.\[\]"'=_-])status\s*[:_-]\s*(?:success|warning|danger|error|info)\b/i;

  const statusNodeIds = new Set<string>();
  const nodeTypes = new Map<string, string>();
  if (tree) {
    const visitTree = (
      node: import("@/lib/canvas/design-node").DesignNode,
      inStatus: boolean,
    ) => {
      nodeTypes.set(node.id, node.type);
      const isStatus =
        inStatus || STATUS_NAME_RE.test(node.name ?? "") || STATUS_NAME_RE.test(node.id);
      if (isStatus) statusNodeIds.add(node.id);
      node.children?.forEach((child) => visitTree(child, isStatus));
    };
    visitTree(tree, false);
  }

  const statusKeyPrefixes: string[] = [];
  for (const el of facts.elements) {
    if (
      (el.nodeId && (statusNodeIds.has(el.nodeId) || STATUS_NAME_RE.test(el.nodeId))) ||
      STATUS_NAME_RE.test(el.text ?? "") ||
      STATUS_NAME_RE.test(el.key) ||
      STATUS_KEY_RE.test(el.key)
    ) {
      statusKeyPrefixes.push(el.key);
    }
  }

  const isStatusElement = (el: PageElement): boolean => {
    if (el.nodeId && (statusNodeIds.has(el.nodeId) || STATUS_NAME_RE.test(el.nodeId))) {
      return true;
    }
    if (STATUS_NAME_RE.test(el.text ?? "") || STATUS_NAME_RE.test(el.key) || STATUS_KEY_RE.test(el.key)) {
      return true;
    }
    return statusKeyPrefixes.some(
      (prefix) => el.key === prefix || el.key.startsWith(`${prefix}>`) || el.key.startsWith(`${prefix} `),
    );
  };

  const rootArea = Math.max(0, facts.root.width) * Math.max(0, facts.root.height);

  const isMinorNeutralFill = (el: PageElement, hex: string, area: number): boolean => {
    if (!MINOR_NEUTRAL_GRAYS.has(hex)) return false;
    const nodeType = el.nodeId ? nodeTypes.get(el.nodeId) : undefined;
    if (nodeType !== undefined) {
      if (nodeType !== "frame" && nodeType !== "button") return true;
      return el.box.width <= 4 || el.box.height <= 4 || (rootArea > 0 && area <= rootArea * 0.01);
    }
    const tag = (el as { tag?: string }).tag?.toLowerCase() ?? "";
    if (tag === "hr" || tag === "input" || tag === "select" || tag === "textarea") return true;
    return el.box.width <= 4 || el.box.height <= 4 || (rootArea > 0 && area <= rootArea * 0.01);
  };

  let fillWeightAll = 0;
  let fillWeightRight = 0;
  let textWeightAll = 0;
  let textWeightRight = 0;

  type ColorBucket = {
    role: "fill" | "text";
    hex: string;
    sample: RGBA;
    weight: number;
    elements: ElementRef[];
  };
  const fillBuckets = new Map<string, ColorBucket>();
  const textBuckets = new Map<string, ColorBucket>();

  const recordOff = (
    map: Map<string, ColorBucket>,
    role: "fill" | "text",
    hex: string,
    rgba: RGBA,
    weight: number,
    ref: ElementRef,
  ) => {
    let bucket = map.get(hex);
    if (!bucket) {
      bucket = { role, hex, sample: rgba, weight: 0, elements: [] };
      map.set(hex, bucket);
    }
    bucket.weight += weight;
    bucket.elements.push(ref);
  };

  if (facts.backdrop) {
    const rgba = parseColor(facts.backdrop);
    if (rgba && rgba.a >= 1) {
      const area = rootArea;
      if (area > 0) {
        fillWeightAll += area;
        if (isOnPalette(rgba)) {
          fillWeightRight += area;
        } else {
          recordOff(fillBuckets, "fill", toHex(rgba).toLowerCase(), rgba, area, { key: "body" });
        }
      }
    }
  }

  for (const el of facts.elements) {
    if (isStatusElement(el)) continue;

    if (el.fill && !el.fillUndecided) {
      const rgba = parseColor(el.fill);
      if (rgba && rgba.a >= 1) {
        const area = clippedArea(el.box, facts.root);
        if (area > 0) {
          const hex = toHex(rgba).toLowerCase();
          fillWeightAll += area;
          if (isOnPalette(rgba) || isMinorNeutralFill(el, hex, area)) {
            fillWeightRight += area;
          } else {
            recordOff(fillBuckets, "fill", hex, rgba, area, toElementRef(el));
          }
        }
      }
    }

    if (el.textLength > 0 && el.color) {
      const rgba = parseColor(el.color);
      if (rgba && rgba.a >= 1) {
        const hex = toHex(rgba).toLowerCase();
        textWeightAll += el.textLength;
        const allowedText = hex === "#ffffff" || hex === "#000000" || isOnPalette(rgba);
        if (allowedText) {
          textWeightRight += el.textLength;
        } else {
          recordOff(textBuckets, "text", hex, rgba, el.textLength, toElementRef(el));
        }
      }
    }
  }

  const hasFill = fillWeightAll > 0;
  const hasText = textWeightAll > 0;
  if (!hasFill && !hasText) {
    return {
      reading: {
        id: "palette",
        state: "skipped",
        reading: "Skipped because no opaque fills or readable text were measured.",
      },
      issues: [],
    };
  }

  const fillShare = hasFill ? fillWeightRight / fillWeightAll : null;
  const textShare = hasText ? textWeightRight / textWeightAll : null;
  const groupCount = (hasFill ? 1 : 0) + (hasText ? 1 : 0);
  const share = ((fillShare ?? 0) + (textShare ?? 0)) / groupCount;

  let readingText: string;
  if (hasFill && hasText) {
    const fillClause = pctPhrase(fillShare!, "filled area");
    const textClause = pctPhrase(textShare!, "text");
    readingText = `${capitalize(fillClause)} and ${textClause} use your palette.`;
  } else if (hasFill) {
    const fillClause = pctPhrase(fillShare!, "filled area");
    readingText = `${capitalize(fillClause)} uses your palette.`;
  } else {
    const textClause = pctPhrase(textShare!, "text");
    readingText = `${capitalize(textClause)} uses your palette.`;
  }

  const issues: RankedIssue[] = [];

  for (const bucket of fillBuckets.values()) {
    const fixHex = pickFixColor(bucket.sample, parsedPalette);
    const listed = bucket.elements.slice(0, MAX_ELEMENTS_PER_ISSUE);
    const gain = bucket.weight / fillWeightAll / groupCount;
    issues.push({
      orderWeight: gain * ORDER_WEIGHTS.palette,
      issue: {
        id: `palette-fill:${bucket.hex}`,
        dimension: "palette",
        message: `Fill colour ${bucket.hex} is outside your palette; replace with ${fixHex}.`,
        measured: bucket.hex,
        expected: fixHex,
        count: bucket.elements.length,
        elements: listed,
        fixes: buildElementFixes(listed, mode, { "background-color": fixHex }, { background: fixHex }),
      },
    });
  }

  for (const bucket of textBuckets.values()) {
    const fixHex = pickFixColor(bucket.sample, parsedPalette);
    const listed = bucket.elements.slice(0, MAX_ELEMENTS_PER_ISSUE);
    const gain = bucket.weight / textWeightAll / groupCount;
    issues.push({
      orderWeight: gain * ORDER_WEIGHTS.palette,
      issue: {
        id: `palette-text:${bucket.hex}`,
        dimension: "palette",
        message: `Text colour ${bucket.hex} is outside your palette; replace with ${fixHex}.`,
        measured: bucket.hex,
        expected: fixHex,
        count: bucket.elements.length,
        elements: listed,
        fixes: buildElementFixes(listed, mode, { color: fixHex }, { foreground: fixHex }),
      },
    });
  }

  return {
    reading: { id: "palette", state: stateForShare(share), reading: readingText },
    share,
    issues,
  };
}

function judgeTypography(
  facts: PageFacts,
  targets: TasteTargets,
  mode: "html" | "artboard",
): {
  reading: TasteCheckResult["readings"][number];
  share?: number;
  issues: RankedIssue[];
} {
  if (!targets.headingFont && !targets.bodyFont) {
    return {
      reading: {
        id: "typography",
        state: "skipped",
        reading: "Skipped because the taste profile has no expected fonts.",
      },
      issues: [],
    };
  }

  let headingCharsAll = 0;
  let headingCharsRight = 0;
  let bodyCharsAll = 0;
  let bodyCharsRight = 0;

  type FontBucket = {
    id: string;
    kind: "heading" | "body" | "not-loaded";
    family: string;
    expected: string;
    headingChars: number;
    bodyChars: number;
    elements: ElementRef[];
  };
  const buckets = new Map<string, FontBucket>();

  const record = (
    id: string,
    kind: FontBucket["kind"],
    family: string,
    expected: string,
    group: "heading" | "body",
    chars: number,
    ref: ElementRef,
  ) => {
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { id, kind, family, expected, headingChars: 0, bodyChars: 0, elements: [] };
      buckets.set(id, bucket);
    }
    if (group === "heading") bucket.headingChars += chars;
    else bucket.bodyChars += chars;
    bucket.elements.push(ref);
  };

  for (const el of facts.elements) {
    if (el.textLength <= 0) continue;
    const isHeading = el.inHeading || el.fontSize >= HEADING_MIN_PX;
    if (isHeading) {
      if (!targets.headingFont) continue;
      headingCharsAll += el.textLength;
      const matches = el.fontFamily.trim().length > 0 && fontMatches(el.fontFamily, targets.headingFont);
      if (matches && !el.fontFailed) {
        headingCharsRight += el.textLength;
      } else if (matches && el.fontFailed) {
        record(`font-not-loaded:${el.fontFamily}`, "not-loaded", el.fontFamily, targets.headingFont, "heading", el.textLength, toElementRef(el));
      } else {
        record(`font-heading:${el.fontFamily}`, "heading", el.fontFamily, targets.headingFont, "heading", el.textLength, toElementRef(el));
      }
      continue;
    }

    if (el.fontSize >= BODY_MIN_PX && el.fontSize <= BODY_MAX_PX) {
      if (!targets.bodyFont) continue;
      bodyCharsAll += el.textLength;
      const matches = el.fontFamily.trim().length > 0 && fontMatches(el.fontFamily, targets.bodyFont);
      if (matches && !el.fontFailed) {
        bodyCharsRight += el.textLength;
      } else if (matches && el.fontFailed) {
        record(`font-not-loaded:${el.fontFamily}`, "not-loaded", el.fontFamily, targets.bodyFont, "body", el.textLength, toElementRef(el));
      } else {
        record(`font-body:${el.fontFamily}`, "body", el.fontFamily, targets.bodyFont, "body", el.textLength, toElementRef(el));
      }
    }
  }

  const hasHeading = targets.headingFont !== null && headingCharsAll > 0;
  const hasBody = targets.bodyFont !== null && bodyCharsAll > 0;

  if (!hasHeading && !hasBody) {
    return {
      reading: {
        id: "typography",
        state: "skipped",
        reading: "Skipped because no heading or body text was measured.",
      },
      issues: [],
    };
  }

  const headingShare = hasHeading ? headingCharsRight / headingCharsAll : null;
  const bodyShare = hasBody ? bodyCharsRight / bodyCharsAll : null;
  const groupCount = (hasHeading ? 1 : 0) + (hasBody ? 1 : 0);
  const share = ((headingShare ?? 0) + (bodyShare ?? 0)) / groupCount;

  const clauses: string[] = [];
  if (hasHeading) {
    clauses.push(`${pctPhrase(headingShare!, "heading text")} is in ${targets.headingFont}`);
  }
  if (hasBody) {
    clauses.push(`${pctPhrase(bodyShare!, "body text")} is in ${targets.bodyFont}`);
  }
  const readingText = `${capitalize(clauses.join("; "))}.`;

  const issues: RankedIssue[] = [];
  for (const bucket of buckets.values()) {
    const listed = bucket.elements.slice(0, MAX_ELEMENTS_PER_ISSUE);
    const headingGain = hasHeading ? bucket.headingChars / headingCharsAll : 0;
    const bodyGain = hasBody ? bucket.bodyChars / bodyCharsAll : 0;
    const gain = (headingGain + bodyGain) / groupCount;

    if (bucket.kind === "not-loaded") {
      issues.push({
        orderWeight: gain * ORDER_WEIGHTS.typography,
        issue: {
          id: bucket.id,
          dimension: "typography",
          message: `The page declares ${bucket.family} with @font-face, and it did not load.`,
          measured: `${bucket.family} (not loaded)`,
          expected: `${bucket.expected} (loaded)`,
          count: bucket.elements.length,
          elements: listed,
          fixes: [],
        },
      });
    } else {
      const roleLabel = bucket.kind === "heading" ? "Heading" : "Body";
      issues.push({
        orderWeight: gain * ORDER_WEIGHTS.typography,
        issue: {
          id: bucket.id,
          dimension: "typography",
          message: `${roleLabel} text uses ${bucket.family || "(none)"} instead of ${bucket.expected}.`,
          measured: bucket.family || "(none)",
          expected: bucket.expected,
          count: bucket.elements.length,
          elements: listed,
          fixes: buildElementFixes(
            listed,
            mode,
            { "font-family": `"${bucket.expected}"` },
            { fontFamily: bucket.expected },
          ),
        },
      });
    }
  }

  return {
    reading: { id: "typography", state: stateForShare(share), reading: readingText },
    share,
    issues,
  };
}

function judgeSpacing(
  facts: PageFacts,
  targets: TasteTargets,
  mode: "html" | "artboard",
): {
  reading: TasteCheckResult["readings"][number];
  share?: number;
  issues: RankedIssue[];
} {
  const totalSections = facts.sections.length;
  if (totalSections === 0) {
    return {
      reading: {
        id: "spacing",
        state: "skipped",
        reading: "Skipped because no content sections were found.",
      },
      issues: [],
    };
  }

  const { min, max } = targets.sectionPadding;
  let rightSections = 0;
  const issues: RankedIssue[] = [];

  for (const sec of facts.sections) {
    const avgSpace = (sec.spaceAbove + sec.spaceBelow) / 2;
    if (avgSpace >= min && avgSpace <= max) {
      rightSections++;
      continue;
    }
    const bound = avgSpace < min ? min : max;
    const roundedAvg = Math.round(avgSpace);
    const ref: ElementRef = { key: sec.key };
    if (sec.nodeId !== undefined) ref.nodeId = sec.nodeId;

    const fixes: TasteFix[] =
      mode === "html"
        ? [
            {
              kind: "css",
              selector: sec.key,
              declarations: { "padding-top": `${bound}px`, "padding-bottom": `${bound}px` },
            },
          ]
        : [];

    const message =
      mode === "html"
        ? `Section averages ${roundedAvg}px of vertical space; set top and bottom padding to ${bound}px.`
        : `Section averages ${roundedAvg}px of vertical space; bring the section's top and bottom padding to ${bound}px.`;

    issues.push({
      orderWeight: (1 / totalSections) * ORDER_WEIGHTS.spacing,
      issue: {
        id: `section-padding:${sec.key}`,
        dimension: "spacing",
        message,
        measured: `${roundedAvg}px`,
        expected: `${min}-${max}px`,
        count: 1,
        elements: [ref],
        fixes,
      },
    });
  }

  const share = rightSections / totalSections;
  const readingText = `${rightSections} of ${totalSections} sections have between ${min} and ${max} px of space above and below their content.`;

  return {
    reading: { id: "spacing", state: stateForShare(share), reading: readingText },
    share,
    issues,
  };
}

function judgeShape(
  facts: PageFacts,
  targets: TasteTargets,
  mode: "html" | "artboard",
): {
  reading: TasteCheckResult["readings"][number];
  share?: number;
  issues: RankedIssue[];
} {
  const sectionKeys = new Set(facts.sections.map((s) => s.key));
  const maxWidth = facts.viewport.width * 0.9;

  const radiusElements = facts.elements.filter(
    (el) =>
      (Boolean(el.fill) || el.hasBorder || el.isImage) &&
      el.box.width >= SHAPE_MIN_SIDE_PX &&
      el.box.height >= SHAPE_MIN_SIDE_PX &&
      el.box.width < maxWidth &&
      !sectionKeys.has(el.key),
  );

  const shadowedElements = targets.noShadow ? facts.elements.filter((el) => el.hasShadow) : [];
  const hasRadius = radiusElements.length > 0;
  const hasShadows = targets.noShadow && shadowedElements.length > 0;

  if (!hasRadius && !hasShadows) {
    return {
      reading: {
        id: "shape",
        state: "skipped",
        reading: "Skipped because no shaped elements were measured.",
      },
      issues: [],
    };
  }

  const { min, max } = targets.radius;
  let rightRadius = 0;
  const radiusBuckets = new Map<number, ElementRef[]>();

  for (const el of radiusElements) {
    if (el.radius >= min && el.radius <= max) {
      rightRadius++;
      continue;
    }
    const px = Math.round(el.radius);
    let list = radiusBuckets.get(px);
    if (!list) {
      list = [];
      radiusBuckets.set(px, list);
    }
    list.push(toElementRef(el));
  }

  const radiusShare = hasRadius ? rightRadius / radiusElements.length : null;

  let shadowShare: number | null = null;
  let unionCount = 0;
  if (hasShadows) {
    const union = new Set<PageElement>([...radiusElements, ...shadowedElements]);
    unionCount = union.size;
    shadowShare = 1 - shadowedElements.length / unionCount;
  }

  let share: number;
  let activeParts = 1;
  if (!hasShadows) {
    share = radiusShare!;
  } else if (!hasRadius) {
    share = shadowShare!;
  } else {
    share = (radiusShare! + shadowShare!) / 2;
    activeParts = 2;
  }

  const parts: string[] = [];
  if (hasRadius) {
    parts.push(`${rightRadius} of ${radiusElements.length} corners are within ${min} to ${max} px.`);
  }
  if (hasShadows) {
    const count = shadowedElements.length;
    parts.push(
      count === 1
        ? "1 element has a shadow; your taste uses none."
        : `${count} elements have a shadow; your taste uses none.`,
    );
  }
  const readingText = parts.join(" ");

  const issues: RankedIssue[] = [];

  for (const [px, refs] of radiusBuckets.entries()) {
    const bound = px < min ? min : max;
    const listed = refs.slice(0, MAX_ELEMENTS_PER_ISSUE);
    const gain = refs.length / radiusElements.length / activeParts;
    issues.push({
      orderWeight: gain * ORDER_WEIGHTS.shape,
      issue: {
        id: `radius:${px}`,
        dimension: "shape",
        message: `Corner radius ${px}px is outside your ${min} to ${max} px range; set to ${bound}px.`,
        measured: `${px}px`,
        expected: `${min}-${max}px`,
        count: refs.length,
        elements: listed,
        fixes: buildElementFixes(listed, mode, { "border-radius": `${bound}px` }, { borderRadius: bound }),
      },
    });
  }

  if (hasShadows) {
    const refs = shadowedElements.map(toElementRef);
    const listed = refs.slice(0, MAX_ELEMENTS_PER_ISSUE);
    const gain = (1 - shadowShare!) / activeParts;
    issues.push({
      orderWeight: gain * ORDER_WEIGHTS.shape,
      issue: {
        id: "shadow",
        dimension: "shape",
        message:
          mode === "html"
            ? "Elements use a box shadow while your taste uses none; set box-shadow to none."
            : "Elements use a shadow while your taste uses none; remove the shadow effect.",
        measured: `${refs.length} shadowed`,
        expected: "no shadows",
        count: refs.length,
        elements: listed,
        fixes: buildElementFixes(listed, mode, { "box-shadow": "none" }, null),
      },
    });
  }

  return {
    reading: { id: "shape", state: stateForShare(share), reading: readingText },
    share,
    issues,
  };
}

/**
 * Pure deterministic taste evaluation over measured page facts.
 * Returns readings per area, ordered issues (capped at MAX_ISSUES), all issue ids,
 * and internal unrounded shares (for checkTaste and proofs; never sent to callers).
 */
export function judgeTaste(
  facts: PageFacts,
  targets: TasteTargets,
  mode: "html" | "artboard",
  options?: { tree?: import("@/lib/canvas/design-node").DesignNode },
): Pick<TasteCheckResult, "readings" | "issues" | "moreIssues"> & {
  allIssueIds: string[];
  shares: Partial<Record<TasteDimension, number>>;
} {
  const paletteRes = judgePalette(facts, targets, mode, options?.tree);
  const typoRes = judgeTypography(facts, targets, mode);
  const spacingRes = judgeSpacing(facts, targets, mode);
  const shapeRes = judgeShape(facts, targets, mode);

  const all = [paletteRes, typoRes, spacingRes, shapeRes];
  if (all.every((r) => r.reading.state === "skipped")) {
    throw new TasteCheckRefusal("The taste profile has nothing this check can measure");
  }

  const shares: Partial<Record<TasteDimension, number>> = {};
  if (paletteRes.share !== undefined) shares.palette = paletteRes.share;
  if (typoRes.share !== undefined) shares.typography = typoRes.share;
  if (spacingRes.share !== undefined) shares.spacing = spacingRes.share;
  if (shapeRes.share !== undefined) shares.shape = shapeRes.share;

  const ranked = [...paletteRes.issues, ...typoRes.issues, ...spacingRes.issues, ...shapeRes.issues];
  ranked.sort((a, b) => {
    const diff = b.orderWeight - a.orderWeight;
    if (Math.abs(diff) > 1e-12) return diff;
    return compareIds(a.issue.id, b.issue.id);
  });

  const allIssueIds = ranked.map((r) => r.issue.id).sort(compareIds);
  const issues = ranked.slice(0, MAX_ISSUES).map((r) => r.issue);
  const moreIssues = Math.max(0, ranked.length - MAX_ISSUES);

  return {
    readings: [paletteRes.reading, typoRes.reading, spacingRes.reading, shapeRes.reading],
    issues,
    moreIssues,
    allIssueIds,
    shares,
  };
}
