import type { EditScope, SelectionPayload } from "./protocol";

export type EditablePropKey =
  | "padding"
  | "paddingInline"
  | "paddingBlock"
  | "borderRadius"
  | "height"
  | "backgroundColor"
  | "color"
  | "fontSize"
  | "fontWeight"
  | "gap";

export const ALL_EDITABLE_PROPS: readonly EditablePropKey[] = [
  "padding",
  "paddingInline",
  "paddingBlock",
  "borderRadius",
  "height",
  "backgroundColor",
  "color",
  "fontSize",
  "fontWeight",
  "gap",
] as const;

export interface SourceManifestEntry {
  sourceId: string;
  file: string;
  line: number;
  column: number;
  componentName: string | null;
  label: string;
  kind: "single" | "repeated";
  editableProps: readonly EditablePropKey[];
  repoRelative: true;
}

export type SourceManifest = Readonly<Record<string, SourceManifestEntry>>;

export type ReadOnlyReason =
  | "unmapped-source"
  | "unverified-manifest"
  | "dynamic-html"
  | "shadow-dom"
  | "ambiguous-source";

export type OnlyThisBlockReason =
  | "missing-stable-key"
  | "duplicate-stable-key"
  | "not-repeated";

export interface ScopeResolution {
  all: { allowed: true; count: number };
  onlyThis:
    | { allowed: true; instanceKey: string }
    | { allowed: false; reason: OnlyThisBlockReason; explanation: string };
}

export type ResolvedSelection =
  | {
      editable: true;
      sourceId: string;
      entry: SourceManifestEntry;
      twinCount: number;
      instanceKey: string | null;
      bubbledFromDecorativeChild: boolean;
      scopes: ScopeResolution;
      explanation: string;
    }
  | {
      editable: false;
      reason: ReadOnlyReason;
      explanation: string;
      rawSourceAttr: string | null;
    };

export interface SourceEdit {
  sourceId: string;
  scope: EditScope;
  instanceKey?: string | null;
  prop: EditablePropKey;
  value: string | number;
}

export interface ValidatedSourceEdit {
  sourceId: string;
  scope: EditScope;
  instanceKey: string | null;
  prop: EditablePropKey;
  cssProperty: string;
  cssValue: string;
  entry: SourceManifestEntry;
}

export interface RejectedSourceEdit {
  edit: SourceEdit;
  reason: string;
}

export interface ScopedCssResult {
  css: string;
  applied: ValidatedSourceEdit[];
  rejected: RejectedSourceEdit[];
}

export interface SourceEditPatchSummary {
  sourceId: string;
  file: string;
  line: number;
  column: number;
  location: string;
  componentName: string | null;
  label: string;
  scope: EditScope;
  scopeLabel: string;
  instanceKey: string | null;
  prop: EditablePropKey;
  cssProperty: string;
  cssValue: string;
  summary: string;
}

export interface SourceAttributeNames {
  sourceAttr: string;
  keyAttr: string;
}

export const DEFAULT_SOURCE_ATTRS: SourceAttributeNames = {
  sourceAttr: "data-studio-source",
  keyAttr: "data-studio-key",
};

export const INSTANCE_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const SOURCE_ID_RE = /^[A-Za-z0-9._:/@-]{1,280}$/;
export const SAFE_ATTR_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

const DECORATIVE_TAGS = new Set([
  "span",
  "svg",
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "g",
  "strong",
  "em",
  "small",
  "b",
  "i",
  "img",
]);

const BUBBLE_HOST_TAGS = new Set(["button", "a"]);

const ALLOWED_FONT_WEIGHTS = new Set([
  100, 200, 300, 400, 500, 600, 700, 800, 900,
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d{1,3}))?\s*\)$/;
const PX_STRING_RE = /^(\d{1,3})px$/;
const FORBIDDEN_CSS_SUBSTRINGS = [
  "</style",
  "@import",
  "expression(",
  "url(",
  "javascript:",
  "behavior:",
  ";",
  "{",
  "}",
  "\0",
  "\r",
  "\n",
];

interface PropSpec {
  cssProperty: string;
  kind: "px" | "color" | "fontWeight";
  min?: number;
  max?: number;
}

const PROP_SPECS: Record<EditablePropKey, PropSpec> = {
  padding: { cssProperty: "padding", kind: "px", min: 0, max: 64 },
  paddingInline: { cssProperty: "padding-inline", kind: "px", min: 0, max: 64 },
  paddingBlock: { cssProperty: "padding-block", kind: "px", min: 0, max: 64 },
  borderRadius: { cssProperty: "border-radius", kind: "px", min: 0, max: 48 },
  height: { cssProperty: "height", kind: "px", min: 24, max: 320 },
  backgroundColor: { cssProperty: "background-color", kind: "color" },
  color: { cssProperty: "color", kind: "color" },
  fontSize: { cssProperty: "font-size", kind: "px", min: 10, max: 72 },
  fontWeight: { cssProperty: "font-weight", kind: "fontWeight" },
  gap: { cssProperty: "gap", kind: "px", min: 0, max: 64 },
};

const EDITABLE_PROP_SET = new Set<string>(ALL_EDITABLE_PROPS);

export function isValidInstanceKey(
  value: string | null | undefined,
): value is string {
  return typeof value === "string" && INSTANCE_KEY_RE.test(value);
}

/**
 * Ensures a manifest file path is strictly repo-relative, free of path
 * traversal (`..`), not inside `node_modules`, and free of control chars.
 */
export function isSafeRepoRelativePath(file: string): boolean {
  if (typeof file !== "string" || file.length === 0 || file.length > 260) {
    return false;
  }
  if (
    file.startsWith("/") ||
    file.startsWith("\\") ||
    /^[A-Za-z]:/.test(file) ||
    file.includes("\\") ||
    file.includes("\0")
  ) {
    return false;
  }
  if (!/^[A-Za-z0-9._/@-]+$/.test(file)) return false;
  const segments = file.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return false;
    if (seg === "node_modules") return false;
  }
  return true;
}

export function isValidManifestEntry(
  sourceId: string,
  entry: SourceManifestEntry | undefined,
): entry is SourceManifestEntry {
  if (!entry || typeof entry !== "object") return false;
  if (!SOURCE_ID_RE.test(sourceId) || entry.sourceId !== sourceId) return false;
  if (entry.repoRelative !== true) return false;
  if (!isSafeRepoRelativePath(entry.file)) return false;
  if (!Number.isInteger(entry.line) || entry.line < 1) return false;
  if (!Number.isInteger(entry.column) || entry.column < 1) return false;
  if (
    entry.componentName !== null &&
    (typeof entry.componentName !== "string" ||
      entry.componentName.length === 0)
  ) {
    return false;
  }
  if (typeof entry.label !== "string" || entry.label.length === 0) {
    return false;
  }
  if (entry.kind !== "single" && entry.kind !== "repeated") return false;
  if (!Array.isArray(entry.editableProps)) return false;
  for (const prop of entry.editableProps) {
    if (!EDITABLE_PROP_SET.has(prop)) return false;
  }
  return true;
}

/**
 * Converts a list of verified manifest entries (for example from one or more
 * `instrumentJsxSource` calls) into an immutable `SourceManifest` lookup map.
 * Entries that fail `isValidManifestEntry` are dropped fail-closed.
 */
export function createSourceManifest(
  entries: readonly SourceManifestEntry[],
): SourceManifest {
  const out: Record<string, SourceManifestEntry> = Object.create(null);
  for (const entry of entries) {
    if (entry && isValidManifestEntry(entry.sourceId, entry)) {
      out[entry.sourceId] = entry;
    }
  }
  return out;
}

function lookupVerifiedEntry(
  sourceId: string,
  manifest: SourceManifest,
): SourceManifestEntry | null {
  if (!Object.prototype.hasOwnProperty.call(manifest, sourceId)) return null;
  const entry = manifest[sourceId];
  return isValidManifestEntry(sourceId, entry) ? entry : null;
}

function buildScopes(
  entry: SourceManifestEntry,
  twinCount: number,
  instanceKey: string | null,
  duplicateKeyCount: number,
): ScopeResolution {
  const effectiveCount = Math.max(1, twinCount);
  const isRepeated = entry.kind === "repeated" || effectiveCount > 1;

  if (!isRepeated) {
    return {
      all: { allowed: true, count: 1 },
      onlyThis: {
        allowed: false,
        reason: "not-repeated",
        explanation: "Only one instance of this element is rendered.",
      },
    };
  }

  if (!isValidInstanceKey(instanceKey)) {
    return {
      all: { allowed: true, count: effectiveCount },
      onlyThis: {
        allowed: false,
        reason: "missing-stable-key",
        explanation: `No valid stable key on this repeated ${entry.label.toLowerCase()}. You can edit All ${effectiveCount} together, while Only this one stays read-only.`,
      },
    };
  }

  if (duplicateKeyCount > 0) {
    return {
      all: { allowed: true, count: effectiveCount },
      onlyThis: {
        allowed: false,
        reason: "duplicate-stable-key",
        explanation: `Stable key "${instanceKey}" is duplicated across ${duplicateKeyCount + 1} items. Only this one is locked read-only so edits never hit the wrong row.`,
      },
    };
  }

  return {
    all: { allowed: true, count: effectiveCount },
    onlyThis: { allowed: true, instanceKey },
  };
}

/**
 * Strict fail-closed resolver from a live sandbox DOM selection to a verified
 * build-time source manifest entry.
 *
 * NEVER infers a source from component type, CSS class, text label, or sibling index.
 */
export function resolveSelectionToSource(
  selection: SelectionPayload,
  manifest: SourceManifest,
): ResolvedSelection {
  // 1. Shadow DOM is always read-only.
  if (selection.inShadowDom) {
    return {
      editable: false,
      reason: "shadow-dom",
      explanation:
        "This element lives inside a Shadow DOM boundary. Studio keeps it read-only instead of guessing its source.",
      rawSourceAttr: selection.rawSourceAttr,
    };
  }

  // 2. Dynamic raw HTML (dangerouslySetInnerHTML / innerHTML) is always read-only,
  //    even if a descendant inside the raw HTML island carries a valid source attr.
  if (
    selection.hasUnmappedInnerHtml ||
    selection.ancestors.some((anc) => anc.hasDynamicHtml)
  ) {
    return {
      editable: false,
      reason: "dynamic-html",
      explanation:
        "This element comes from raw HTML (dangerouslySetInnerHTML / innerHTML) with no verified JSX source mapping. Read-only.",
      rawSourceAttr: selection.rawSourceAttr,
    };
  }

  // 3. Direct source mapping on the clicked node.
  if (selection.rawSourceAttr !== null && selection.rawSourceAttr.length > 0) {
    const entry = lookupVerifiedEntry(selection.rawSourceAttr, manifest);
    if (!entry) {
      return {
        editable: false,
        reason: "unverified-manifest",
        explanation: `Source "${selection.rawSourceAttr}" is not in the verified build manifest or points outside the repository. Read-only.`,
        rawSourceAttr: selection.rawSourceAttr,
      };
    }

    const twinCount = Math.max(1, selection.twinCount);
    const scopes = buildScopes(
      entry,
      twinCount,
      selection.instanceKey,
      selection.duplicateKeyCount,
    );

    return {
      editable: true,
      sourceId: entry.sourceId,
      entry,
      twinCount,
      instanceKey: isValidInstanceKey(selection.instanceKey)
        ? selection.instanceKey
        : null,
      bubbledFromDecorativeChild: false,
      scopes,
      explanation: `${entry.label} (${entry.file}:${entry.line})`,
    };
  }

  // 4. Clicked node has NO direct source attribute. Inspect ancestors strictly.
  let closestMappedIndex = -1;
  for (let i = 0; i < selection.ancestors.length; i += 1) {
    const anc = selection.ancestors[i];
    if (anc.hasDynamicHtml) {
      return {
        editable: false,
        reason: "dynamic-html",
        explanation:
          "This element sits inside a raw HTML island (dangerouslySetInnerHTML / innerHTML). Read-only.",
        rawSourceAttr: null,
      };
    }
    if (anc.sourceAttr !== null && anc.sourceAttr.length > 0) {
      closestMappedIndex = i;
      break;
    }
  }

  if (closestMappedIndex === -1) {
    return {
      editable: false,
      reason: "unmapped-source",
      explanation:
        "No verified source mapping was found on this element (for example, a third-party widget or runtime-injected node). Read-only.",
      rawSourceAttr: null,
    };
  }

  const owningAncestor = selection.ancestors[closestMappedIndex];
  const owningSourceId = owningAncestor.sourceAttr!;
  const entry = lookupVerifiedEntry(owningSourceId, manifest);

  if (!entry) {
    return {
      editable: false,
      reason: "unverified-manifest",
      explanation: `Owning source "${owningSourceId}" is not in the verified build manifest or points outside the repository. Read-only.`,
      rawSourceAttr: owningSourceId,
    };
  }

  // Allow clean child-to-owning-control bubbling ONLY when:
  // - clicked node is decorative/non-interactive (`span`, `svg`, `path`, etc.),
  // - no intermediate unmapped ancestor is interactive,
  // - owning mapped ancestor is a single `button` or `a`.
  const intermediateInteractive = selection.ancestors
    .slice(0, closestMappedIndex)
    .some((anc) => anc.interactive);

  const canBubbleCleanly =
    selection.decorativeTarget &&
    DECORATIVE_TAGS.has(selection.tag) &&
    !intermediateInteractive &&
    BUBBLE_HOST_TAGS.has(owningAncestor.tag);

  if (!canBubbleCleanly) {
    return {
      editable: false,
      reason: "ambiguous-source",
      explanation: `This <${selection.tag}> has no direct source mapping inside mapped <${owningAncestor.tag}> (${entry.file}:${entry.line}). Studio keeps it read-only instead of guessing.`,
      rawSourceAttr: null,
    };
  }

  const twinCount = Math.max(1, selection.twinCount);
  const instanceKey = owningAncestor.instanceKey ?? selection.instanceKey;
  const scopes = buildScopes(
    entry,
    twinCount,
    instanceKey,
    selection.duplicateKeyCount,
  );

  return {
    editable: true,
    sourceId: entry.sourceId,
    entry,
    twinCount,
    instanceKey: isValidInstanceKey(instanceKey) ? instanceKey : null,
    bubbledFromDecorativeChild: true,
    scopes,
    explanation: `Selected owning ${entry.label} (${entry.file}:${entry.line}) from inner <${selection.tag}>.`,
  };
}

function hasForbiddenCssToken(raw: string): boolean {
  const lower = raw.toLowerCase();
  for (const token of FORBIDDEN_CSS_SUBSTRINGS) {
    if (lower.includes(token)) return true;
  }
  return false;
}

export function sanitizeEditValue(
  prop: EditablePropKey,
  value: string | number,
): string | null {
  const spec = PROP_SPECS[prop];
  if (!spec) return null;

  if (typeof value === "string" && hasForbiddenCssToken(value)) {
    return null;
  }

  if (spec.kind === "px") {
    let numeric: number;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return null;
      numeric = Math.round(value);
    } else if (typeof value === "string") {
      const match = PX_STRING_RE.exec(value.trim());
      if (!match) return null;
      numeric = Number.parseInt(match[1], 10);
    } else {
      return null;
    }
    const min = spec.min ?? 0;
    const max = spec.max ?? 320;
    const clamped = Math.max(min, Math.min(max, numeric));
    return `${clamped}px`;
  }

  if (spec.kind === "fontWeight") {
    const numeric =
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d{3}$/.test(value.trim())
          ? Number.parseInt(value.trim(), 10)
          : Number.NaN;
    if (!ALLOWED_FONT_WEIGHTS.has(numeric)) return null;
    return String(numeric);
  }

  if (spec.kind === "color") {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (HEX_COLOR_RE.test(trimmed)) return trimmed;
    const rgbMatch = RGB_COLOR_RE.exec(trimmed);
    if (rgbMatch) {
      const r = Number.parseInt(rgbMatch[1], 10);
      const g = Number.parseInt(rgbMatch[2], 10);
      const b = Number.parseInt(rgbMatch[3], 10);
      if (r > 255 || g > 255 || b > 255) return null;
      if (rgbMatch[4] !== undefined) {
        const a = Number.parseFloat(rgbMatch[4]);
        if (!Number.isFinite(a) || a < 0 || a > 1) return null;
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
      return `rgb(${r}, ${g}, ${b})`;
    }
    return null;
  }

  return null;
}

export function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function resolveSafeAttrs(
  attrs: SourceAttributeNames,
): SourceAttributeNames | null {
  if (
    !SAFE_ATTR_NAME_RE.test(attrs.sourceAttr) ||
    !SAFE_ATTR_NAME_RE.test(attrs.keyAttr)
  ) {
    return null;
  }
  return attrs;
}

function buildSelector(
  sourceId: string,
  scope: EditScope,
  instanceKey: string | null,
  attrs: SourceAttributeNames,
): string {
  const base = `[${attrs.sourceAttr}="${escapeCssAttrValue(sourceId)}"]`;
  if (scope === "only-this" && instanceKey) {
    return `${base}[${attrs.keyAttr}="${escapeCssAttrValue(instanceKey)}"]`;
  }
  return base;
}

/**
 * Emits deterministic, injection-safe scoped CSS rules for verified edits only.
 * `"all"` rules are always emitted before `"only-this"` rules so per-instance
 * overrides cascade cleanly on top of shared component edits.
 */
export function buildScopedEditCss(
  edits: readonly SourceEdit[],
  manifest: SourceManifest,
  attrs: SourceAttributeNames = DEFAULT_SOURCE_ATTRS,
): ScopedCssResult {
  const safeAttrs = resolveSafeAttrs(attrs);
  if (!safeAttrs) {
    return {
      css: "",
      applied: [],
      rejected: edits.map((edit) => ({
        edit,
        reason: "Unsafe attribute selector names.",
      })),
    };
  }

  const deduped = new Map<string, ValidatedSourceEdit>();
  const rejected: RejectedSourceEdit[] = [];

  for (const edit of edits) {
    const entry = lookupVerifiedEntry(edit.sourceId, manifest);
    if (!entry) {
      rejected.push({
        edit,
        reason: "Source is not in the verified build manifest.",
      });
      continue;
    }

    if (
      !EDITABLE_PROP_SET.has(edit.prop) ||
      !entry.editableProps.includes(edit.prop)
    ) {
      rejected.push({
        edit,
        reason: `Property "${edit.prop}" is not editable for ${entry.label}.`,
      });
      continue;
    }

    if (edit.scope !== "all" && edit.scope !== "only-this") {
      rejected.push({ edit, reason: "Invalid edit scope." });
      continue;
    }

    let instanceKey: string | null = null;
    if (edit.scope === "only-this") {
      if (!isValidInstanceKey(edit.instanceKey)) {
        rejected.push({
          edit,
          reason:
            "Missing or invalid stable instance key for Only this one edit.",
        });
        continue;
      }
      instanceKey = edit.instanceKey;
    }

    const sanitized = sanitizeEditValue(edit.prop, edit.value);
    if (sanitized === null) {
      rejected.push({
        edit,
        reason: `Unsafe or out-of-range CSS value for "${edit.prop}".`,
      });
      continue;
    }

    const spec = PROP_SPECS[edit.prop];
    const dedupeKey = `${edit.sourceId}\0${edit.scope}\0${instanceKey ?? ""}\0${edit.prop}`;
    deduped.set(dedupeKey, {
      sourceId: entry.sourceId,
      scope: edit.scope,
      instanceKey,
      prop: edit.prop,
      cssProperty: spec.cssProperty,
      cssValue: sanitized,
      entry,
    });
  }

  // Deterministic sort: "all" before "only-this", then sourceId, instanceKey, prop.
  const applied = [...deduped.values()].sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "all" ? -1 : 1;
    if (a.sourceId !== b.sourceId) return a.sourceId.localeCompare(b.sourceId);
    const keyA = a.instanceKey ?? "";
    const keyB = b.instanceKey ?? "";
    if (keyA !== keyB) return keyA.localeCompare(keyB);
    return a.cssProperty.localeCompare(b.cssProperty);
  });

  const blocks = new Map<string, string[]>();
  for (const item of applied) {
    const selector = buildSelector(
      item.sourceId,
      item.scope,
      item.instanceKey,
      safeAttrs,
    );
    const decls = blocks.get(selector) ?? [];
    decls.push(`  ${item.cssProperty}: ${item.cssValue} !important;`);
    blocks.set(selector, decls);
  }

  const css = [...blocks.entries()]
    .map(([selector, decls]) => `${selector} {\n${decls.join("\n")}\n}`)
    .join("\n\n");

  // Final defense-in-depth invariant: generated CSS must never contain tag-breakout or active URLs.
  if (/<\/style|@import|expression\(|url\(|javascript:/i.test(css)) {
    return {
      css: "",
      applied: [],
      rejected: [
        ...rejected,
        ...edits.map((edit) => ({
          edit,
          reason: "Blocked by defense-in-depth CSS safety check.",
        })),
      ],
    };
  }

  return { css, applied, rejected };
}

/**
 * Produces a clean structured handoff summary mapping each validated edit back
 * to `file:line` and `"All N"` / `"Only this one (key=...)"` for inspector UI
 * and coding-agent handoff.
 */
export function describeSourceEdit(
  edits: readonly SourceEdit[],
  manifest: SourceManifest,
  twinCounts?: Readonly<Record<string, number>>,
): SourceEditPatchSummary[] {
  const { applied } = buildScopedEditCss(edits, manifest);
  return applied.map((item) => {
    const location = `${item.entry.file}:${item.entry.line}:${item.entry.column}`;
    const count = twinCounts?.[item.sourceId];
    const scopeLabel =
      item.scope === "only-this" && item.instanceKey
        ? `Only this one (key=${item.instanceKey})`
        : item.entry.kind === "repeated" && count && count > 1
          ? `All ${count}`
          : item.entry.kind === "repeated"
            ? "All instances"
            : "Single element";

    return {
      sourceId: item.sourceId,
      file: item.entry.file,
      line: item.entry.line,
      column: item.entry.column,
      location,
      componentName: item.entry.componentName,
      label: item.entry.label,
      scope: item.scope,
      scopeLabel,
      instanceKey: item.instanceKey,
      prop: item.prop,
      cssProperty: item.cssProperty,
      cssValue: item.cssValue,
      summary: `${item.entry.file}:${item.entry.line} (${item.entry.label} · ${scopeLabel}): set ${item.cssProperty} to ${item.cssValue}`,
    };
  });
}
