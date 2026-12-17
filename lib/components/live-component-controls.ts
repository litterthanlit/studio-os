// lib/components/live-component-controls.ts
// Contextual AI-control selector/sanitizer, instant preview style calculator,
// scoped source patch generator, and host compatibility matrix.

import { hashStableJson } from "./live-component-adapter";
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
 * Selects 2–5 verified controls from `inventory` matching `intent`.
 * Strictly constrained to `inventory.bindings` — rejects unknown IDs, fabricated units, or
 * arbitrary code, and flags `needsCodeAction` when the request goes beyond existing controls.
 */
export function selectSuggestedControls(
  inventory: BindingInventory,
  intent: string,
  maxControls = 5,
): SuggestedInspector {
  const cleanIntent = intent.trim();
  const editableBindings = inventory.bindings.filter(
    (b) => b.status === "editable" || b.status === "inherited",
  );
  const scored: Array<{ binding: ComponentBinding; score: number; rationale: string }> = [];

  for (const rule of INTENT_RULES) {
    if (!rule.pattern.test(cleanIntent)) continue;
    for (const binding of editableBindings) {
      let score = 0;
      if (rule.categories.includes(binding.category)) score += 40;
      if (rule.keywords.test(binding.id) || rule.keywords.test(binding.label) || (binding.cssVar && rule.keywords.test(binding.cssVar))) {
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
    ...(fallbackUsed ? { fallbackUsed: true } : {}),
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
    if (UNSAFE_CSS_VALUE.test(str) || str.length > 240) {
      errors.push(`Binding "${bindingId}" contains disallowed characters or exceeds length limit.`);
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
    const scaled = binding.nativeToDisplayScale ? Math.round(value * binding.nativeToDisplayScale * 10) / 10 : value;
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
        // Respect reduced motion: never override reduced-motion protection with an inline motion value.
        continue;
      }
      cssVars[binding.cssVar] = formatBindingCssValue(binding, value);
    } else if (binding.propName) {
      props[binding.propName] = value;
    }
  }
  return { cssVars, props };
}

export type ScopedPatchResult =
  | {
      ok: true;
      scope: EditScopeKind;
      patchDigest: string;
      changedFiles: Array<{ path: string; before: string; after: string; summary: string }>;
      unifiedDiff: string;
    }
  | { ok: false; error: string };

function buildSimpleUnifiedDiff(path: string, before: string, after: string): string {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const out = [`--- a/${path}`, `+++ b/${path}`];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i += 1) {
    if (oldLines[i] !== newLines[i]) {
      out.push(`@@ -${i + 1},1 +${i + 1},1 @@`);
      if (oldLines[i] !== undefined) out.push(`-${oldLines[i]}`);
      if (newLines[i] !== undefined) out.push(`+${newLines[i]}`);
    }
  }
  return out.join("\n");
}

/**
 * Generates a minimal, reviewable scoped patch for an approved live-component decision:
 * - `"shared-token"`: updates the exact CSS token declaration line in the stylesheet (preserving
 *   `@media (prefers-reduced-motion: reduce)` and other context selectors).
 * - `"this-context"`: injects a guarded component-level override class/style on the component body
 *   so only that component changes (leaving sibling components on the shared token intact).
 * - `"this-use"`: applies a scoped override to a single selected JSX call site only.
 */
export function generateScopedPatch(input: {
  inventory: BindingInventory;
  values: Record<string, BindingScalarValue>;
  scope: EditScopeKind;
  files: readonly RepoFileEntry[];
  /** Optional single call-site marker (e.g. a data-testid or label substring) for `"this-use"`. */
  callSiteMatcher?: string;
}): ScopedPatchResult {
  const validated = validateBindingValues(input.inventory, input.values);
  if (!validated.ok) return { ok: false, error: validated.errors.join(" ") };

  const fileMap = new Map(input.files.map((f) => [f.path.replace(/\\/g, "/").replace(/^\/+/, ""), f.content]));
  const changed = new Map<string, { before: string; after: string; summaries: string[] }>();

  const readCurrent = (path: string): string | null => {
    const norm = path.replace(/\\/g, "/").replace(/^\/+/, "");
    return changed.get(norm)?.after ?? fileMap.get(norm) ?? null;
  };
  const writeNext = (path: string, nextContent: string, summary: string) => {
    const norm = path.replace(/\\/g, "/").replace(/^\/+/, "");
    const existing = changed.get(norm);
    const before = existing?.before ?? fileMap.get(norm) ?? "";
    changed.set(norm, {
      before,
      after: nextContent,
      summaries: [...(existing?.summaries ?? []), summary],
    });
  };

  const byId = new Map(input.inventory.bindings.map((b) => [b.id, b]));
  for (const [bindingId, value] of Object.entries(validated.sanitized)) {
    const binding = byId.get(bindingId);
    if (!binding || !binding.cssVar) continue;
    const cssValue = formatBindingCssValue(binding, value);
    const scopeInfo = binding.scopes.find((s) => s.scope === input.scope);
    if (!scopeInfo) {
      return { ok: false, error: `Scope "${input.scope}" is not supported for binding "${bindingId}".` };
    }

    if (input.scope === "shared-token") {
      const targetPath = scopeInfo.targetFile;
      const content = readCurrent(targetPath);
      if (content === null || !binding.sourceLine) {
        return { ok: false, error: `Could not locate token file ${targetPath} at line ${binding.sourceLine ?? "?"}.` };
      }
      const tokenName = binding.aliasOf ?? binding.cssVar;
      const lines = content.split("\n");
      const lineIdx = binding.sourceLine - 1;
      const targetLine = lines[lineIdx];
      const declRe = new RegExp(`(${tokenName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*)([^;{}]+)(;?)`);
      if (!targetLine || !declRe.test(targetLine)) {
        return { ok: false, error: `Token "${tokenName}" drifted from expected line ${binding.sourceLine} in ${targetPath}.` };
      }
      lines[lineIdx] = targetLine.replace(declRe, `$1${cssValue}$3`);
      writeNext(targetPath, lines.join("\n"), `Updated shared token ${tokenName} to ${cssValue}`);
    } else if (input.scope === "this-context") {
      const targetPath = scopeInfo.targetFile;
      const content = readCurrent(targetPath);
      if (content === null) {
        return { ok: false, error: `Could not locate component file ${targetPath}.` };
      }
      // Replace `scale-[var(--press-scale)]` / `var(--token)` with a reduced-motion-safe component
      // override expression only inside this component file, preserving `@media (prefers-reduced-motion: reduce)`.
      const escapedVar = binding.cssVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const twScaleRe = new RegExp(`active:scale-\\[var\\(${escapedVar}\\)\\]`);
      if (twScaleRe.test(content)) {
        const next = content.replace(
          twScaleRe,
          `motion-safe:active:scale-[${cssValue}] motion-reduce:active:scale-100`,
        );
        writeNext(targetPath, next, `Scoped ${binding.cssVar} override (${cssValue}) on ${scopeInfo.targetSymbol ?? targetPath}`);
      } else {
        const cssVarRe = new RegExp(`var\\(${escapedVar}\\)`);
        if (!cssVarRe.test(content)) {
          return { ok: false, error: `Could not safely locate ${binding.cssVar} usage inside ${targetPath}.` };
        }
        const next = content.replace(cssVarRe, cssValue);
        writeNext(targetPath, next, `Scoped ${binding.cssVar} override (${cssValue}) in ${targetPath}`);
      }
    } else if (input.scope === "this-use") {
      const targetPath = scopeInfo.targetFile;
      const content = readCurrent(targetPath);
      if (content === null) {
        return { ok: false, error: `Could not locate call-site file ${targetPath}.` };
      }
      const matcher = input.callSiteMatcher;
      if (!matcher || !content.includes(matcher)) {
        return { ok: false, error: `Could not uniquely locate call site in ${targetPath} for single-use patch.` };
      }
      const lines = content.split("\n");
      const idx = lines.findIndex((line) => line.includes(matcher));
      if (idx === -1) {
        return { ok: false, error: `Could not locate call site line matching "${matcher}" in ${targetPath}.` };
      }
      const line = lines[idx]!;
      const isScaleMotion = /scale/i.test(binding.cssVar);
      const isReducedMotionGuarded = binding.stateGuards.includes("prefers-reduced-motion");

      if (isScaleMotion && isReducedMotionGuarded) {
        // Reduced-motion-safe, disabled-safe, loading-safe utility class override on the single call site.
        // Never use a bare inline `--press-scale` style here because inline styles beat
        // `@media (prefers-reduced-motion: reduce)` token resets.
        const classSnippet = `motion-safe:enabled:not-data-loading:active:scale-[${cssValue}]`;
        if (/className="([^"]*)"/.test(line)) {
          lines[idx] = line.replace(/className="([^"]*)"/, `className="$1 ${classSnippet}"`);
        } else {
          lines[idx] = line.replace(matcher, `${matcher} className="${classSnippet}"`);
        }
      } else {
        const overrideExpr = `style={{ "${binding.cssVar}": "${cssValue}" } as React.CSSProperties}`;
        if (line.includes("style={{")) {
          lines[idx] = line.replace("style={{", `style={{ "${binding.cssVar}": "${cssValue}", `);
        } else {
          lines[idx] = line.replace(matcher, `${matcher} ${overrideExpr}`);
        }
      }
      writeNext(targetPath, lines.join("\n"), `Scoped ${binding.cssVar}=${cssValue} on single instance in ${targetPath}`);
    }
  }

  if (changed.size === 0) {
    return { ok: false, error: "No editable CSS/token bindings were changed in the requested values." };
  }

  const changedFiles = [...changed.entries()].map(([path, entry]) => ({
    path,
    before: entry.before,
    after: entry.after,
    summary: entry.summaries.join("; "),
  }));
  const unifiedDiff = changedFiles.map((f) => buildSimpleUnifiedDiff(f.path, f.before, f.after)).join("\n");
  return {
    ok: true,
    scope: input.scope,
    patchDigest: hashStableJson(changedFiles.map(({ path, after }) => ({ path, after }))),
    changedFiles,
    unifiedDiff,
  };
}

/**
 * Explicit compatibility matrix reporting embedded UI support and secure link fallback separately
 * for ChatGPT, Claude, Antigravity, and headless cloud agents. Never claims live verification
 * until an actual signed-in host session has been exercised.
 */
export function defaultHostCompatibilityMatrix(): HostCompatibilityEntry[] {
  return [
    {
      host: "chatgpt",
      embeddedSupport: "tools_only",
      secureLinkFallback: "supported",
      verifiedLive: false,
      note: "MCP Apps resource served via /api/mcp with OAuth PKCE; live signed-in ChatGPT iframe rendering requires external ChatGPT account verification.",
    },
    {
      host: "claude",
      embeddedSupport: "tools_only",
      secureLinkFallback: "supported",
      verifiedLive: false,
      note: "Remote MCP connector + OAuth PKCE supported; live signed-in Claude web/desktop connector rendering requires external Claude account verification.",
    },
    {
      host: "antigravity",
      embeddedSupport: "live",
      secureLinkFallback: "supported",
      verifiedLive: false,
      note: "MCP Apps bundle + inline open_component tool ready; live Antigravity Remote Agent plugin execution requires external host session verification.",
    },
    {
      host: "headless",
      embeddedSupport: "tools_only",
      secureLinkFallback: "supported",
      verifiedLive: true,
      note: "Hosted /api/mcp Streamable HTTP endpoint + OAuth metadata verified live read-only; durable decision & worker lease handoff verified via real Convex handlers.",
    },
  ];
}
