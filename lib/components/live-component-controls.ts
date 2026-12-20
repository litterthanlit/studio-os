// lib/components/live-component-controls.ts
// Contextual control selector/sanitizer (with labeled rules fallback), instant preview style
// calculator, exact JSX-range & CSS-token scoped patch generator producing git-apply-clean
// unified diffs, and honest host compatibility matrix.

import { getSupportedBindingIds } from "./analyzer/ai-control-guard";
import { findJsxOpeningTags, hashStableJson } from "./live-component-adapter";
import type {
  BindingInventory,
  BindingScalarValue,
  ComponentBinding,
  EditScopeKind,
  HostCompatibilityEntry,
  RepoFileEntry,
  SuggestedControlRef,
  SuggestedInspector,
} from "./live-component-types";

const UNSAFE_CSS_VALUE = /[;{}<>]|url\s*\(|expression\s*\(|@import|javascript:/i;

const INTENT_RULES: Array<{
  pattern: RegExp;
  keywords: RegExp;
  categories: ComponentBinding["category"][];
  rationale: string;
}> = [
  {
    pattern: /\b(press|pressed|feel|tactile|click|tap|squash|bounce|spring|motion|timing|duration|depth|scale|release|snappy|soft|quiet)\b/i,
    keywords: /press|scale|dur|depth|travel|lift|timing|motion|ease|spring/i,
    categories: ["motion", "tokens", "behavior"],
    rationale: "Verified motion and press-response bindings on this component.",
  },
  {
    pattern: /\b(color|colour|accent|background|fill|border|contrast|surface|theme|dark|light)\b/i,
    keywords: /color|accent|bg|surface|fg|border|line|ring|shadow/i,
    categories: ["tokens", "styling"],
    rationale: "Verified color and surface tokens bound to this component.",
  },
  {
    pattern: /\b(size|height|width|padding|gap|spacing|compact|dense|layout|radius|corner)\b/i,
    keywords: /size|height|width|pad|gap|radius|control|spacing/i,
    categories: ["layout", "styling", "props"],
    rationale: "Verified layout and sizing controls on this component.",
  },
  {
    pattern: /\b(label|text|copy|icon|slot|content|disabled|loading|state|variant)\b/i,
    keywords: /children|label|icon|variant|size|disabled|loading/i,
    categories: ["props", "slots", "states"],
    rationale: "Verified props, slots, and states exposed by this component.",
  },
];

const NEW_CAPABILITY_PATTERN =
  /\b(hold[- ]to[- ]confirm|add a new|keyboard shortcut|confirmation modal|drag[- ]and[- ]drop|tooltip|popover|haptic)\b/i;

/**
 * Deterministic rules-based fallback selector constrained strictly to verified bindings in
 * `inventory`. Used when no AI model key is configured or when AI output fails validation.
 */
export function selectSuggestedControls(
  inventory: BindingInventory,
  intent: string,
  maxControls = 5,
  fallbackReason = "Deterministic keyword matcher over verified bindings (AI selector not invoked).",
): SuggestedInspector {
  const cleanIntent = intent.trim();
  const supported = new Set(getSupportedBindingIds(inventory.bindings));
  const editableBindings = inventory.bindings.filter((b) => supported.has(b.id));
  const scored: Array<{ binding: ComponentBinding; score: number; rationale: string }> = [];

  for (const rule of INTENT_RULES) {
    if (!rule.pattern.test(cleanIntent)) continue;
    for (const binding of editableBindings) {
      let score = 0;
      if (rule.categories.includes(binding.category)) score += 40;
      if (
        rule.keywords.test(binding.id) ||
        rule.keywords.test(binding.label) ||
        (binding.cssVar && rule.keywords.test(binding.cssVar))
      ) {
        score += 60;
      }
      if (score > 0) {
        const existing = scored.find((s) => s.binding.id === binding.id);
        if (!existing || score > existing.score) {
          if (existing) {
            existing.score = score;
            existing.rationale = rule.rationale;
          } else {
            scored.push({ binding, score, rationale: rule.rationale });
          }
        }
      }
    }
  }

  let fallbackUsed = false;
  if (scored.length === 0) {
    fallbackUsed = true;
    for (const binding of editableBindings.slice(0, maxControls)) {
      scored.push({
        binding,
        score: binding.category === "motion" ? 30 : 10,
        rationale: "Verified editable binding discovered from source.",
      });
    }
  }

  const controls: SuggestedControlRef[] = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxControls)
    .map(({ binding, rationale }) => ({
      bindingId: binding.id,
      label: binding.label,
      rationale,
    }));

  const needsCodeAction = NEW_CAPABILITY_PATTERN.test(cleanIntent)
    ? "Ask agent to add this capability in Source"
    : undefined;

  return {
    inventoryHash: inventory.inventoryHash,
    intent: cleanIntent,
    controls,
    mode: "rules-fallback",
    fallbackUsed: fallbackUsed || true,
    fallbackReason,
    ...(needsCodeAction ? { needsCodeAction } : {}),
  };
}

/** Validates candidate values strictly against the verified binding inventory. */
export function validateBindingValues(
  inventory: BindingInventory,
  values: Record<string, BindingScalarValue>,
): { ok: true; sanitized: Record<string, BindingScalarValue> } | { ok: false; errors: string[] } {
  const byId = new Map(inventory.bindings.map((b) => [b.id, b]));
  const sanitized: Record<string, BindingScalarValue> = {};
  const errors: string[] = [];

  for (const [bindingId, raw] of Object.entries(values)) {
    const binding = byId.get(bindingId);
    if (!binding) {
      errors.push(`Unknown binding ID "${bindingId}" (not in verified inventory).`);
      continue;
    }
    if (binding.status === "requires-code" || binding.status === "unresolved") {
      errors.push(`Binding "${bindingId}" has status "${binding.status}" and requires a source patch.`);
      continue;
    }
    if (binding.widget === "range" || binding.widget === "number") {
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        errors.push(`Binding "${bindingId}" requires a finite number.`);
        continue;
      }
      if (binding.min !== undefined && raw < binding.min) {
        errors.push(`Binding "${bindingId}" value ${raw} is below minimum ${binding.min}.`);
        continue;
      }
      if (binding.max !== undefined && raw > binding.max) {
        errors.push(`Binding "${bindingId}" value ${raw} exceeds maximum ${binding.max}.`);
        continue;
      }
      sanitized[bindingId] = raw;
      continue;
    }
    if (binding.widget === "toggle") {
      if (typeof raw !== "boolean") {
        errors.push(`Binding "${bindingId}" requires a boolean.`);
        continue;
      }
      sanitized[bindingId] = raw;
      continue;
    }
    if (binding.widget === "select") {
      const str = String(raw);
      if (binding.options && !binding.options.includes(str)) {
        errors.push(`Binding "${bindingId}" value "${str}" is not in allowed options.`);
        continue;
      }
      sanitized[bindingId] = str;
      continue;
    }
    const str = String(raw);
    if (binding.cssVar && UNSAFE_CSS_VALUE.test(str)) {
      errors.push(`Binding "${bindingId}" contains disallowed CSS characters.`);
      continue;
    }
    if (str.length > 240 || /[\r\n]/.test(str)) {
      errors.push(`Binding "${bindingId}" exceeds length limit or contains line breaks.`);
      continue;
    }
    sanitized[bindingId] = str;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, sanitized };
}

/** Formats a native value into its CSS string representation (e.g. `0.94`, `120ms`, `1px`). */
export function formatBindingCssValue(binding: ComponentBinding, value: BindingScalarValue): string {
  if (typeof value === "number") {
    const rounded = Math.round(value * 1000) / 1000;
    if (binding.nativeUnit === "ms") return `${rounded}ms`;
    if (binding.nativeUnit === "px") return `${rounded}px`;
    return String(rounded);
  }
  return String(value);
}

/** Formats a native value for human display (e.g. `0.94` -> `94%`, `160` -> `160 ms`). */
export function formatBindingDisplayValue(binding: ComponentBinding, value: BindingScalarValue): string {
  if (typeof value === "number") {
    const scaled = binding.nativeToDisplayScale
      ? Math.round(value * binding.nativeToDisplayScale * 10) / 10
      : value;
    if (binding.displayUnit === "%") return `${scaled}%`;
    if (binding.displayUnit) return `${scaled} ${binding.displayUnit}`;
    return String(scaled);
  }
  return String(value);
}

/**
 * Computes transient CSS custom property & prop overrides for instant live preview manipulation
 * (< 50 ms gesture to paint, zero server calls). Respects `reducedMotion` so inline overrides
 * never override `@media (prefers-reduced-motion: reduce)` protections.
 */
export function computePreviewOverrides(
  inventory: BindingInventory,
  values: Record<string, BindingScalarValue>,
  opts?: { reducedMotion?: boolean },
): { cssVars: Record<string, string>; props: Record<string, BindingScalarValue> } {
  const cssVars: Record<string, string> = {};
  const props: Record<string, BindingScalarValue> = {};
  const byId = new Map(inventory.bindings.map((b) => [b.id, b]));
  const reducedMotion = Boolean(opts?.reducedMotion || values["behavior:reduced-motion"] === true);

  for (const [id, value] of Object.entries(values)) {
    const binding = byId.get(id);
    if (!binding) continue;
    if (binding.cssVar) {
      if (reducedMotion && binding.stateGuards.includes("prefers-reduced-motion")) {
        continue;
      }
      cssVars[binding.cssVar] = formatBindingCssValue(binding, value);
    } else if (binding.propName) {
      if (value === "" && binding.defaultValue === "") continue;
      if (binding.status === "requires-code") continue;
      props[binding.propName] = value;
    }
  }
  return { cssVars, props };
}

export type ScopedPatchResult =
  | {
      ok: true;
      scope: EditScopeKind;
      changePreviewHash: string;
      changedFiles: Array<{ path: string; before: string; after: string; summary: string }>;
      unifiedDiff: string;
    }
  | { ok: false; error: string };

function splitLinesPreserveEof(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text.length === 0) return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailingNewline };
}

/**
 * Generates a standard `git apply --check`-clean unified diff with 3 lines of context,
 * exact hunk line counts, proper no-newline markers, and trailing newline.
 */
export function buildUnifiedDiff(filePath: string, before: string, after: string, context = 3): string {
  const norm = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const oldInfo = splitLinesPreserveEof(before);
  const newInfo = splitLinesPreserveEof(after);
  const oldLines = oldInfo.lines;
  const newLines = newInfo.lines;

  // Compute LCS diff ops (for typical source files up to a few thousand lines).
  // Fast prefix/suffix trim keeps DP tiny on real files like tokens.css!
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  type Op = { kind: "equal" | "del" | "add"; oldIdx: number; newIdx: number; text: string };
  const ops: Op[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", oldIdx: i, newIdx: i, text: oldLines[i]! });
  }

  const midOld = oldLines.slice(prefix, oldEnd);
  const midNew = newLines.slice(prefix, newEnd);
  const n = midOld.length;
  const m = midNew.length;

  if (n * m <= 250_000) {
    const dp: number[][] = [];
    for (let i = 0; i <= n; i += 1) {
      dp.push(new Array<number>(m + 1).fill(0));
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i]![j] = dp[i + 1]![j + 1]! + 1;
        } else {
          dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midOld[i] === midNew[j]) {
        ops.push({ kind: "equal", oldIdx: prefix + i, newIdx: prefix + j, text: midOld[i]! });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ kind: "del", oldIdx: prefix + i, newIdx: prefix + j, text: midOld[i]! });
        i += 1;
      } else {
        ops.push({ kind: "add", oldIdx: prefix + i, newIdx: prefix + j, text: midNew[j]! });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ kind: "del", oldIdx: prefix + i, newIdx: prefix + j, text: midOld[i]! });
      i += 1;
    }
    while (j < m) {
      ops.push({ kind: "add", oldIdx: prefix + i, newIdx: prefix + j, text: midNew[j]! });
      j += 1;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      ops.push({ kind: "del", oldIdx: prefix + i, newIdx: prefix, text: midOld[i]! });
    }
    for (let j = 0; j < m; j += 1) {
      ops.push({ kind: "add", oldIdx: oldEnd, newIdx: prefix + j, text: midNew[j]! });
    }
  }

  for (let k = 0; k < oldLines.length - oldEnd; k += 1) {
    ops.push({
      kind: "equal",
      oldIdx: oldEnd + k,
      newIdx: newEnd + k,
      text: oldLines[oldEnd + k]!,
    });
  }

  // Group changed op indices into merged hunks with `context` surrounding lines
  const changedOpIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.kind !== "equal") changedOpIndices.push(idx);
  }
  if (changedOpIndices.length === 0) return "";

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changedOpIndices) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length - 1, idx + context);
    const prev = ranges.length > 0 ? ranges[ranges.length - 1] : undefined;
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const out: string[] = [
    `diff --git a/${norm} b/${norm}`,
    `--- a/${norm}`,
    `+++ b/${norm}`,
  ];

  for (const range of ranges) {
    const slice = ops.slice(range.start, range.end + 1);
    let oldCount = 0;
    let newCount = 0;
    let firstOld = -1;
    let firstNew = -1;
    for (const op of slice) {
      if (op.kind === "equal" || op.kind === "del") {
        if (firstOld === -1) firstOld = op.oldIdx + 1;
        oldCount += 1;
      }
      if (op.kind === "equal" || op.kind === "add") {
        if (firstNew === -1) firstNew = op.newIdx + 1;
        newCount += 1;
      }
    }
    const oldStart = oldCount === 0 ? Math.max(0, firstNew - 1) : firstOld;
    const newStart = newCount === 0 ? Math.max(0, firstOld - 1) : firstNew;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);

    for (const op of slice) {
      if (op.kind === "equal") {
        out.push(` ${op.text}`);
        if (
          !oldInfo.trailingNewline &&
          !newInfo.trailingNewline &&
          op.oldIdx === oldLines.length - 1
        ) {
          out.push("\\ No newline at end of file");
        }
      } else if (op.kind === "del") {
        out.push(`-${op.text}`);
        if (!oldInfo.trailingNewline && op.oldIdx === oldLines.length - 1) {
          out.push("\\ No newline at end of file");
        }
      } else {
        out.push(`+${op.text}`);
        if (!newInfo.trailingNewline && op.newIdx === newLines.length - 1) {
          out.push("\\ No newline at end of file");
        }
      }
    }
  }

  return `${out.join("\n")}\n`;
}

function escapeJsxDoubleQuoted(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function injectClassIntoOpeningTag(rawTag: string, classSnippet: string): string {
  if (rawTag.includes(classSnippet)) return rawTag;
  const doubleRe = /\bclassName="([^"]*)"/;
  if (doubleRe.test(rawTag)) {
    return rawTag.replace(doubleRe, (_m, existing: string) =>
      `className="${existing ? `${existing} ${classSnippet}` : classSnippet}"`,
    );
  }
  const singleRe = /\bclassName='([^']*)'/;
  if (singleRe.test(rawTag)) {
    return rawTag.replace(singleRe, (_m, existing: string) =>
      `className='${existing ? `${existing} ${classSnippet}` : classSnippet}'`,
    );
  }
  const insertAt = rawTag.endsWith("/>") ? rawTag.length - 2 : rawTag.length - 1;
  const prefix = rawTag.slice(0, insertAt).trimEnd();
  const suffix = rawTag.slice(insertAt);
  return `${prefix} className="${classSnippet}"${suffix === "/>" ? " />" : suffix}`;
}

function injectStyleVarIntoOpeningTag(rawTag: string, cssVar: string, cssValue: string): string {
  const styleRe = /\bstyle=\{\{([\s\S]*?)\}\}/;
  if (styleRe.test(rawTag)) {
    return rawTag.replace(styleRe, (_m, inner: string) => {
      const varRe = new RegExp(`["']${cssVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']\\s*:\\s*[^,}]+`);
      if (varRe.test(inner)) {
        return `style={{${inner.replace(varRe, `"${cssVar}": "${cssValue}"`)}}}`;
      }
      const trimmed = inner.trim();
      return `style={{ "${cssVar}": "${cssValue}"${trimmed ? `, ${trimmed}` : ""} }}`;
    });
  }
  const expr = `style={{ "${cssVar}": "${cssValue}" } as React.CSSProperties}`;
  const insertAt = rawTag.endsWith("/>") ? rawTag.length - 2 : rawTag.length - 1;
  const prefix = rawTag.slice(0, insertAt).trimEnd();
  const suffix = rawTag.slice(insertAt);
  return `${prefix} ${expr}${suffix === "/>" ? " />" : suffix}`;
}

function setScalarPropOnOpeningTag(
  rawTag: string,
  propName: string,
  value: BindingScalarValue,
): string {
  const escapedProp = propName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const formattedAttr =
    typeof value === "boolean"
      ? `${propName}={${value ? "true" : "false"}}`
      : typeof value === "number"
        ? `${propName}={${value}}`
        : `${propName}="${escapeJsxDoubleQuoted(String(value))}"`;

  const attrRe = new RegExp(
    `\\b${escapedProp}\\s*=\\s*(?:"[^"]*"|'[^']*'|\\{[^}]*\\})`,
  );
  if (attrRe.test(rawTag)) {
    return rawTag.replace(attrRe, formattedAttr);
  }
  const bareBoolRe = new RegExp(`\\b${escapedProp}(?=[\\s/>])`);
  if (bareBoolRe.test(rawTag)) {
    return rawTag.replace(bareBoolRe, formattedAttr);
  }
  const insertAt = rawTag.endsWith("/>") ? rawTag.length - 2 : rawTag.length - 1;
  const prefix = rawTag.slice(0, insertAt).trimEnd();
  const suffix = rawTag.slice(insertAt);
  return `${prefix} ${formattedAttr}${suffix === "/>" ? " />" : suffix}`;
}

function resolveUniqueCallSiteTag(
  content: string,
  componentName: string,
  targetPath: string,
  callSiteMatcher?: string,
  allowSharedListSource?: boolean,
):
  | { ok: true; tag: { start: number; end: number; rawTag: string } }
  | { ok: false; error: string } {
  const tags = findJsxOpeningTags(content, componentName, targetPath);
  if (tags.length === 0) {
    return {
      ok: false,
      error: `CALL_SITE_NOT_FOUND: No <${componentName}> usage found in ${targetPath}.`,
    };
  }
  if (!callSiteMatcher || !callSiteMatcher.trim()) {
    if (tags.length === 1) {
      const only = tags[0]!;
      if (only.insideMap && !allowSharedListSource) {
        return {
          ok: false,
          error: `SHARED_LIST_SOURCE: <${componentName}> in ${targetPath}:${only.line} is inside a .map() loop and shares source with other items.`,
        };
      }
      return { ok: true, tag: only };
    }
    return {
      ok: false,
      error: `AMBIGUOUS_CALL_SITE: Found ${tags.length} <${componentName}> usages in ${targetPath}; provide a unique callSiteMatcher or choose a broader scope.`,
    };
  }

  const matched = tags.filter(
    (t) =>
      t.rawTag.includes(callSiteMatcher) ||
      (t.elementSnippet ? t.elementSnippet.includes(callSiteMatcher) : false),
  );
  if (matched.length === 0) {
    return {
      ok: false,
      error: `CALL_SITE_NOT_FOUND: No <${componentName}> opening tag in ${targetPath} matches "${callSiteMatcher}".`,
    };
  }
  if (matched.length > 1) {
    return {
      ok: false,
      error: `AMBIGUOUS_CALL_SITE: "${callSiteMatcher}" matched ${matched.length} <${componentName}> instances in ${targetPath} (lines ${matched.map((t) => t.line).join(", ")}). Refusing to guess.`,
    };
  }
  const unique = matched[0]!;
  if (unique.insideMap && !allowSharedListSource) {
    return {
      ok: false,
      error: `SHARED_LIST_SOURCE: Matched <${componentName}> at ${targetPath}:${unique.line} is rendered inside a .map() loop and shares source with other list items.`,
    };
  }
  return { ok: true, tag: unique };
}

/**
 * Generates a minimal, git-apply-clean scoped patch for an approved live-component decision:
 * - `"shared-token"`: updates the exact CSS token declaration line in the stylesheet.
 * - `"this-context"` / `"all-uses"`: updates the component implementation file cleanly.
 * - `"this-use"`: resolves ONE exact JSX opening-tag range via `findJsxOpeningTags` (rejecting
 *   missing, ambiguous, or shared-list matches) and patches ONLY that single opening tag for
 *   CSS/motion overrides AND scalar React props without ever touching adjacent siblings.
 */
export function generateScopedPatch(input: {
  inventory: BindingInventory;
  values: Record<string, BindingScalarValue>;
  scope: EditScopeKind;
  files: readonly RepoFileEntry[];
  callSiteMatcher?: string;
  allowSharedListSource?: boolean;
}): ScopedPatchResult {
  const validated = validateBindingValues(input.inventory, input.values);
  if (!validated.ok) return { ok: false, error: validated.errors.join(" ") };

  const fileMap = new Map(
    input.files.map((f) => [f.path.replace(/\\/g, "/").replace(/^\/+/, ""), f.content]),
  );
  const changed = new Map<string, { before: string; after: string; summaries: string[] }>();

  const readCurrent = (filePath: string): string | null => {
    const norm = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
    return changed.get(norm)?.after ?? fileMap.get(norm) ?? null;
  };
  const writeNext = (filePath: string, nextContent: string, summary: string) => {
    const norm = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
    const existing = changed.get(norm);
    const before = existing?.before ?? fileMap.get(norm) ?? "";
    if (nextContent === (existing?.after ?? before)) return;
    changed.set(norm, {
      before,
      after: nextContent,
      summaries: [...(existing?.summaries ?? []), summary],
    });
  };

  const byId = new Map(input.inventory.bindings.map((b) => [b.id, b]));
  const componentNameFromId = input.inventory.componentId.split("#")[1] || "";

  // Group single-use edits targeting the same file & opening tag so CSS + prop changes compose cleanly
  // without invalidating offsets or breaking matcher matching after a prop edit (e.g. label="Second" -> "Revised").
  const thisUseEditsByFile = new Map<
    string,
    Array<{ binding: ComponentBinding; value: BindingScalarValue; symbol: string }>
  >();

  for (const [bindingId, value] of Object.entries(validated.sanitized)) {
    const binding = byId.get(bindingId);
    if (!binding) continue;
    if (binding.status === "preview-only") continue;

    const scopeInfo = binding.scopes.find((s) => s.scope === input.scope);
    if (!scopeInfo) {
      return {
        ok: false,
        error: `Scope "${input.scope}" is not supported for binding "${bindingId}".`,
      };
    }

    if (input.scope === "this-use") {
      const targetPath = scopeInfo.targetFile;
      const symbol = scopeInfo.targetSymbol || componentNameFromId;
      const list = thisUseEditsByFile.get(targetPath) ?? [];
      list.push({ binding, value, symbol });
      thisUseEditsByFile.set(targetPath, list);
      continue;
    }

    if (!binding.cssVar) {
      return {
        ok: false,
        error: `Binding "${bindingId}" only supports "this-use" prop patching.`,
      };
    }

    const cssValue = formatBindingCssValue(binding, value);

    if (input.scope === "shared-token") {
      const targetPath = scopeInfo.targetFile;
      const content = readCurrent(targetPath);
      if (content === null || !binding.sourceLine) {
        return {
          ok: false,
          error: `Could not locate token file ${targetPath} at line ${binding.sourceLine ?? "?"}.`,
        };
      }
      const tokenName = binding.aliasOf ?? binding.cssVar;
      const lines = content.split("\n");
      const lineIdx = binding.sourceLine - 1;
      const targetLine = lines[lineIdx];
      const declRe = new RegExp(
        `(${tokenName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*)([^;{}]+)(;?)`,
      );
      if (!targetLine || !declRe.test(targetLine)) {
        return {
          ok: false,
          error: `Token "${tokenName}" drifted from expected line ${binding.sourceLine} in ${targetPath}.`,
        };
      }
      lines[lineIdx] = targetLine.replace(declRe, `$1${cssValue}$3`);
      writeNext(targetPath, lines.join("\n"), `Updated shared token ${tokenName} to ${cssValue}`);
    } else if (input.scope === "this-context" || input.scope === "all-uses") {
      const targetPath = scopeInfo.targetFile;
      const content = readCurrent(targetPath);
      if (content === null) {
        return { ok: false, error: `Could not locate component file ${targetPath}.` };
      }
      const escapedVar = binding.cssVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const twScaleRe = new RegExp(`active:scale-\\[var\\(${escapedVar}\\)\\]`);
      if (twScaleRe.test(content)) {
        const next = content.replace(
          twScaleRe,
          `motion-safe:active:scale-[${cssValue}] motion-reduce:active:scale-100`,
        );
        writeNext(
          targetPath,
          next,
          `Scoped ${binding.cssVar} override (${cssValue}) on ${scopeInfo.targetSymbol ?? targetPath}`,
        );
      } else {
        const cssVarRe = new RegExp(`var\\(${escapedVar}\\)`);
        if (!cssVarRe.test(content)) {
          return {
            ok: false,
            error: `Could not safely locate ${binding.cssVar} usage inside ${targetPath}.`,
          };
        }
        const next = content.replace(cssVarRe, cssValue);
        writeNext(targetPath, next, `Scoped ${binding.cssVar} override (${cssValue}) in ${targetPath}`);
      }
    }
  }

  // Apply grouped exact-range `this-use` opening-tag edits (CSS vars + scalar props).
  for (const [targetPath, edits] of thisUseEditsByFile.entries()) {
    const content = readCurrent(targetPath);
    if (content === null) {
      return { ok: false, error: `Could not locate call-site file ${targetPath}.` };
    }
    const symbol = edits[0]!.symbol;
    const resolved = resolveUniqueCallSiteTag(
      content,
      symbol,
      targetPath,
      input.callSiteMatcher,
      input.allowSharedListSource,
    );
    if (!resolved.ok) return resolved;

    let updatedTag = resolved.tag.rawTag;
    const summaries: string[] = [];

    for (const { binding, value } of edits) {
      if (binding.cssVar) {
        const cssValue = formatBindingCssValue(binding, value);
        const isScaleMotion = /scale/i.test(binding.cssVar);
        const isReducedMotionGuarded = binding.stateGuards.includes("prefers-reduced-motion");
        if (isScaleMotion && isReducedMotionGuarded) {
          const classSnippet = `motion-safe:enabled:not-data-loading:active:scale-[${cssValue}]`;
          updatedTag = injectClassIntoOpeningTag(updatedTag, classSnippet);
        } else {
          updatedTag = injectStyleVarIntoOpeningTag(updatedTag, binding.cssVar, cssValue);
        }
        summaries.push(`Scoped ${binding.cssVar}=${cssValue} on single <${symbol}> instance`);
      } else if (binding.propName) {
        updatedTag = setScalarPropOnOpeningTag(updatedTag, binding.propName, value);
        summaries.push(`Updated prop ${binding.propName}=${JSON.stringify(value)} on single <${symbol}> instance`);
      }
    }

    const nextContent =
      content.slice(0, resolved.tag.start) + updatedTag + content.slice(resolved.tag.end);
    writeNext(targetPath, nextContent, summaries.join("; "));
  }

  if (changed.size === 0) {
    return { ok: false, error: "No editable bindings produced a source change for the requested values." };
  }

  const changedFiles = [...changed.entries()].map(([filePath, entry]) => ({
    path: filePath,
    before: entry.before,
    after: entry.after,
    summary: entry.summaries.join("; "),
  }));
  const unifiedDiff = changedFiles
    .map((f) => buildUnifiedDiff(f.path, f.before, f.after))
    .join("");
  return {
    ok: true,
    scope: input.scope,
    changePreviewHash: hashStableJson(changedFiles.map(({ path, after }) => ({ path, after }))),
    changedFiles,
    unifiedDiff,
  };
}

/**
 * Honest host capability matrix separating protocol connectivity, embedded editing,
 * browser link resume, and cloud worker execution. Never reports live verification
 * until an actual signed-in session has been exercised.
 */
export function defaultHostCompatibilityMatrix(): HostCompatibilityEntry[] {
  return [
    {
      host: "chatgpt",
      protocolConnectivity: "unverified",
      embeddedSupport: "wired_unverified",
      secureLinkFallback: "wired_unverified",
      workerExecution: "unverified",
      verifiedLive: false,
      note: "MCP Apps metadata wired; requires signed-in ChatGPT host session against deployed draft to verify live.",
    },
    {
      host: "claude",
      protocolConnectivity: "unverified",
      embeddedSupport: "wired_unverified",
      secureLinkFallback: "wired_unverified",
      workerExecution: "unverified",
      verifiedLive: false,
      note: "Remote MCP connector metadata wired; requires signed-in Claude host session against deployed draft to verify live.",
    },
    {
      host: "antigravity",
      protocolConnectivity: "unverified",
      embeddedSupport: "wired_unverified",
      secureLinkFallback: "wired_unverified",
      workerExecution: "unverified",
      verifiedLive: false,
      note: "MCP Apps bundle wired; requires live Antigravity host session against deployed draft to verify live.",
    },
    {
      host: "headless",
      protocolConnectivity: "verified",
      embeddedSupport: "tools_only",
      secureLinkFallback: "wired_unverified",
      workerExecution: "local_only",
      verifiedLive: false,
      note: "Existing production /api/mcp protocol connectivity verified read-only; draft worker execution verified in local out-of-process worker only.",
    },
  ];
}
