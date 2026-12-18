// lib/components/live-component-adapter.ts
// Repo-independent component discovery, CSS token & alias tracing, shared consumer impact analysis,
// and BindingInventory construction. Zero hardcoded repository or theme/world names.

import type {
  AffectedConsumer,
  BindingCategory,
  BindingInventory,
  BindingScalarValue,
  ComponentAdapterStatus,
  ComponentBinding,
  ComponentRecord,
  ComponentStack,
  ContextDimension,
  DiscoveredComponentCatalog,
  EditScopeKind,
  ExampleRecord,
  JsxCallSite,
  RepoFileEntry,
  ScopeImpact,
  SourceTargetRecord,
} from "./live-component-types";

export const LIVE_COMPONENT_ADAPTER_VERSION = "1.1.0";

/** Deterministic isomorphic 64-bit hex hash (ES2021-safe, no Node crypto dependency). */
export function hashStableJson(value: unknown): string {
  const json = JSON.stringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < json.length; i += 1) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function normalizeSlash(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Exact ES2021-safe JSX opening-tag scanner.
 * Locates every `<ComponentName ...>` or `<ComponentName ... />` range individually
 * (even when multiple siblings share the same line), respecting strings, template
 * literals, comments, and balanced `{...}` JSX expressions.
 */
export function findJsxOpeningTags(
  source: string,
  componentName: string,
  filePath = "",
): JsxCallSite[] {
  const results: JsxCallSite[] = [];
  if (!componentName) return results;
  const escaped = componentName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startRe = new RegExp(`<${escaped}(?=[\\s/>])`, "g");

  let m: RegExpExecArray | null;
  while ((m = startRe.exec(source)) !== null) {
    const start = m.index;
    // Skip matches inside line comments on the same line.
    const lineStartIdx = source.lastIndexOf("\n", start) + 1;
    const prefixOnLine = source.slice(lineStartIdx, start);
    if (prefixOnLine.includes("//")) continue;

    let i = start + componentName.length + 1;
    let braceDepth = 0;
    let quote: '"' | "'" | "`" | null = null;
    let end = -1;

    while (i < source.length) {
      const ch = source[i]!;
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        if (braceDepth > 0) braceDepth -= 1;
        i += 1;
        continue;
      }
      if (braceDepth === 0 && ch === ">") {
        end = i + 1;
        break;
      }
      i += 1;
    }

    if (end === -1) continue;
    const before = source.slice(0, start);
    const line = before.split("\n").length;
    const column = start - lineStartIdx + 1;
    const lookback = source.slice(Math.max(0, start - 320), start);
    const insideMap = /\.map\s*\(\s*(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>/.test(lookback);
    const rawTag = source.slice(start, end);
    let elementSnippet = rawTag;
    if (!rawTag.endsWith("/>")) {
      const closeTag = `</${componentName}>`;
      const closeIdx = source.indexOf(closeTag, end);
      if (closeIdx !== -1 && closeIdx - start <= 240) {
        elementSnippet = source.slice(start, closeIdx + closeTag.length);
      }
    }

    results.push({
      filePath: normalizeSlash(filePath),
      componentName,
      start,
      end,
      line,
      column,
      rawTag,
      elementSnippet,
      insideMap,
    });
    startRe.lastIndex = end;
  }

  return results;
}

function toTitleCase(raw: string): string {
  return raw
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

/** Detects whether a repository uses React (with/without Storybook, Vite, Next) or an unsupported stack. */
export function detectProjectStack(files: readonly RepoFileEntry[]): {
  stack: ComponentStack;
  unsupportedReason?: string;
  unsupportedLimits: string[];
} {
  const paths = files.map((f) => normalizeSlash(f.path));
  const pkgFiles = files.filter((f) => /(?:^|\/)package\.json$/.test(normalizeSlash(f.path)));
  const deps = new Set<string>();
  for (const pkg of pkgFiles) {
    try {
      const parsed = JSON.parse(pkg.content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      for (const bag of [parsed.dependencies, parsed.devDependencies, parsed.peerDependencies]) {
        if (!bag || typeof bag !== "object") continue;
        for (const key of Object.keys(bag)) deps.add(key);
      }
    } catch {
      // Ignore malformed package.json during static detection.
    }
  }

  const hasVue = paths.some((p) => p.endsWith(".vue")) || deps.has("vue") || deps.has("nuxt");
  const hasSvelte = paths.some((p) => p.endsWith(".svelte")) || deps.has("svelte");
  const hasAngular = paths.some((p) => /(?:^|\/)angular\.json$/.test(p)) || deps.has("@angular/core");
  const hasSwift = paths.some((p) => p.endsWith(".swift") || /(?:^|\/)Package\.swift$/.test(p));
  const hasReact =
    deps.has("react") ||
    paths.some((p) => /\.(?:tsx|jsx)$/.test(p) && !p.includes(".vue") && !p.includes(".svelte"));
  const hasStorybook =
    paths.some((p) => /\.stories\.(?:tsx|jsx|ts|js|mdx)$/.test(p)) ||
    Array.from(deps).some((d) => d === "storybook" || d.startsWith("@storybook/"));
  const hasVite = deps.has("vite") || paths.some((p) => /(?:^|\/)vite\.config\.[mc]?[jt]s$/.test(p));
  const hasNext = deps.has("next") || paths.some((p) => /(?:^|\/)next\.config\.[mc]?[jt]s$/.test(p));

  if (!hasReact) {
    const detected = hasVue
      ? "Vue"
      : hasSvelte
        ? "Svelte"
        : hasAngular
          ? "Angular"
          : hasSwift
            ? "Swift"
            : "non-React";
    return {
      stack: "unsupported",
      unsupportedReason: `${detected} live component mounting is not yet supported. Source browsing and scoped diff requests remain available.`,
      unsupportedLimits: [
        `No live component preview adapter for ${detected} yet (React with/without Storybook is supported first).`,
        "Source files remain readable for inspection and agent diff preparation.",
        "Visual and motion verification require a compatible preview adapter.",
      ],
    };
  }

  if (hasStorybook) {
    return { stack: "react-storybook", unsupportedLimits: [] };
  }
  if (hasVite) {
    return { stack: "react-vite", unsupportedLimits: [] };
  }
  if (hasNext) {
    return { stack: "react-next", unsupportedLimits: [] };
  }
  return {
    stack: "react-generic",
    unsupportedLimits: ["No Vite, Next.js, or Storybook config detected; generated examples may need provider setup."],
  };
}

type CssVarDecl = {
  name: string;
  rawValue: string;
  aliasOf?: string;
  filePath: string;
  line: number;
  selector: string;
  mediaQuery?: string;
  contextAttr?: string;
  contextValue?: string;
};

/** Parses CSS custom property declarations alongside their selector, media query, and line number. */
function parseCssCustomProperties(files: readonly RepoFileEntry[]): CssVarDecl[] {
  const decls: CssVarDecl[] = [];
  for (const file of files) {
    const path = normalizeSlash(file.path);
    if (!path.endsWith(".css")) continue;
    const text = file.content;
    // Strip block comments while preserving newlines so line numbers stay accurate.
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
    const lines = clean.split("\n");

    const blockStack: Array<{ kind: "media" | "rule"; header: string }> = [];
    let pendingHeader = "";

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      let cursor = 0;
      while (cursor < line.length) {
        const openIdx = line.indexOf("{", cursor);
        const closeIdx = line.indexOf("}", cursor);
        const nextBrace =
          openIdx === -1 ? closeIdx : closeIdx === -1 ? openIdx : Math.min(openIdx, closeIdx);

        const chunk = nextBrace === -1 ? line.slice(cursor) : line.slice(cursor, nextBrace);
        const currentRule = [...blockStack].reverse().find((b) => b.kind === "rule");
        const currentMedia = [...blockStack].reverse().find((b) => b.kind === "media");

        if (currentRule) {
          const declRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);?/g;
          let m: RegExpExecArray | null;
          while ((m = declRegex.exec(chunk)) !== null) {
            const name = m[1]!;
            const rawValue = m[2]!.trim();
            const aliasMatch = /^var\(\s*(--[a-zA-Z0-9_-]+)/.exec(rawValue);
            const attrMatch = /\[data-([a-zA-Z0-9_-]+)=["']([^"']+)["']\]/.exec(currentRule.header);
            decls.push({
              name,
              rawValue,
              ...(aliasMatch ? { aliasOf: aliasMatch[1] } : {}),
              filePath: path,
              line: idx + 1,
              selector: currentRule.header.trim(),
              ...(currentMedia ? { mediaQuery: currentMedia.header.trim() } : {}),
              ...(attrMatch ? { contextAttr: `data-${attrMatch[1]}`, contextValue: attrMatch[2] } : {}),
            });
          }
        } else {
          pendingHeader += ` ${chunk}`;
        }

        if (nextBrace === -1) break;

        if (line[nextBrace] === "{") {
          const header = (pendingHeader + (currentRule ? "" : "")).replace(/\s+/g, " ").trim();
          const kind = header.startsWith("@media") || header.startsWith("@supports") ? "media" : "rule";
          blockStack.push({ kind, header: header || (currentRule?.header ?? "") });
          pendingHeader = "";
        } else {
          blockStack.pop();
          pendingHeader = "";
        }
        cursor = nextBrace + 1;
      }
    }
  }
  return decls;
}

/** Extracts exported React component symbols, typed props, and slot names from a TSX/JSX file. */
function parseReactComponentExports(file: RepoFileEntry): Array<{
  exportName: string;
  propNames: string[];
  slotNames: string[];
  cssVarsUsed: string[];
  stateGuards: string[];
  dataAttrHints: Array<{ attr: string; value: string }>;
}> {
  const content = file.content;
  const exportNames = new Set<string>();
  const exportPatterns = [
    /export\s+(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(/g,
    /export\s+const\s+([A-Z][A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*(?:React\.)?(?:forwardRef|memo|\()/g,
    /export\s+const\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?\(/g,
  ];
  for (const re of exportPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      exportNames.add(m[1]!);
    }
  }
  // Support bottom named export lists like `export { Badge, badgeVariants }` when a local
  // PascalCase function/const definition exists in the same module.
  const exportListRe = /export\s*\{([^}]+)\}/g;
  let el: RegExpExecArray | null;
  while ((el = exportListRe.exec(content)) !== null) {
    const items = el[1]!.split(",");
    for (const rawItem of items) {
      const cleaned = rawItem.trim().replace(/^type\s+/, "");
      const asParts = cleaned.split(/\s+as\s+/);
      const localName = asParts[0]?.trim() || "";
      const exportedName = (asParts[1] ?? localName).trim();
      if (/^[A-Z][A-Za-z0-9_]*$/.test(exportedName)) {
        const localDeclRe = new RegExp(`\\b(?:function|const)\\s+${localName}\\b`);
        if (localDeclRe.test(content)) {
          exportNames.add(exportedName);
        }
      }
    }
  }
  if (exportNames.size === 0) return [];

  // Extract prop names and slot names from TypeScript interfaces/types and destructured params.
  const propNames = new Set<string>();
  const slotNames = new Set<string>();
  const destructureRe = /function\s+[A-Z][A-Za-z0-9_]*\s*\(\s*\{([\s\S]*?)\}/g;
  let dm: RegExpExecArray | null;
  while ((dm = destructureRe.exec(content)) !== null) {
    const parts = dm[1]!.split(",");
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.startsWith("...")) continue;
      const ident = /^([a-zA-Z_][a-zA-Z0-9_]*)/.exec(trimmed)?.[1];
      if (ident) propNames.add(ident);
    }
  }
  const propsBlockRe = /(?:interface|type)\s+[A-Z][A-Za-z0-9_]*Props[^{]*\{([\s\S]*?)\n\}/g;
  let block: RegExpExecArray | null;
  while ((block = propsBlockRe.exec(content)) !== null) {
    const body = block[1]!;
    const propLineRe = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\??\s*:\s*([^;\n]+)/gm;
    let p: RegExpExecArray | null;
    while ((p = propLineRe.exec(body)) !== null) {
      const name = p[1]!;
      const typeExpr = p[2]!;
      propNames.add(name);
      if (/ReactNode|ReactElement|JSX\.Element/.test(typeExpr) || /^(children|icon|leftSlot|rightSlot|prefix|suffix|spinner)$/.test(name)) {
        slotNames.add(name);
      }
    }
  }
  if (/\bchildren\b/.test(content)) slotNames.add("children");

  // Extract CSS custom properties referenced via var(--x) or Tailwind v4 syntax (--x).
  const cssVarsUsed = new Set<string>();
  const varUseRe = /(?:var\(|\()(--[a-zA-Z0-9_-]+)\)/g;
  let v: RegExpExecArray | null;
  while ((v = varUseRe.exec(content)) !== null) {
    cssVarsUsed.add(v[1]!);
  }
  const quotedVarRe = /["'](--[a-zA-Z0-9_-]+)["']/g;
  while ((v = quotedVarRe.exec(content)) !== null) {
    cssVarsUsed.add(v[1]!);
  }

  // Extract explicit state guards present in classes/JSX.
  const stateGuards = new Set<string>();
  if (/disabled:|aria-disabled|:disabled/.test(content)) stateGuards.add("disabled");
  if (/data-loading|aria-busy|\bloading\b/.test(content)) stateGuards.add("loading");
  if (/motion-safe:|prefers-reduced-motion/.test(content)) stateGuards.add("prefers-reduced-motion");
  if (/focus-visible:/.test(content)) stateGuards.add("focus-visible");

  // Extract any literal data-* attribute tags on the rendered root (e.g., data-body="matte").
  const dataAttrHints: Array<{ attr: string; value: string }> = [];
  const dataAttrRe = /data-([a-zA-Z0-9_-]+)=["']([^"']+)["']/g;
  let d: RegExpExecArray | null;
  while ((d = dataAttrRe.exec(content)) !== null) {
    dataAttrHints.push({ attr: `data-${d[1]}`, value: d[2]! });
  }

  return [...exportNames].map((exportName) => ({
    exportName,
    propNames: [...propNames],
    slotNames: [...slotNames],
    cssVarsUsed: [...cssVarsUsed],
    stateGuards: [...stateGuards],
    dataAttrHints,
  }));
}

/** Parses Storybook `.stories.{tsx,jsx,ts,js}` examples without executing repository code. */
function parseStorybookExamples(
  files: readonly RepoFileEntry[],
  components: readonly ComponentRecord[],
): ExampleRecord[] {
  const examples: ExampleRecord[] = [];
  const byName = new Map<string, ComponentRecord>();
  for (const c of components) {
    if (!byName.has(c.exportName)) byName.set(c.exportName, c);
  }
  const styleImports = files
    .map((f) => normalizeSlash(f.path))
    .filter((p) => p.endsWith(".css"))
    .slice(0, 6);

  for (const file of files) {
    const path = normalizeSlash(file.path);
    if (!/\.stories\.(?:tsx|jsx|ts|js)$/.test(path)) continue;
    const compMatch = /component\s*:\s*([A-Z][A-Za-z0-9_]*)/.exec(file.content);
    const comp = compMatch ? byName.get(compMatch[1]!) : undefined;
    if (!comp) continue;

    const storyRe = /export\s+const\s+([A-Z][A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*\{([\s\S]*?)\n\};/g;
    let m: RegExpExecArray | null;
    while ((m = storyRe.exec(file.content)) !== null) {
      const storyName = m[1]!;
      const body = m[2]!;
      const props: Record<string, BindingScalarValue> = {};
      const argsMatch = /args\s*:\s*\{([\s\S]*?)\}/.exec(body);
      if (argsMatch) {
        const pairRe = /([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(?:"([^"]*)"|'([^']*)'|(true|false)|(-?\d+(?:\.\d+)?))/g;
        let pair: RegExpExecArray | null;
        while ((pair = pairRe.exec(argsMatch[1]!)) !== null) {
          const key = pair[1]!;
          if (pair[2] !== undefined) props[key] = pair[2];
          else if (pair[3] !== undefined) props[key] = pair[3];
          else if (pair[4] !== undefined) props[key] = pair[4] === "true";
          else if (pair[5] !== undefined) props[key] = Number(pair[5]);
        }
      }
      examples.push({
        id: `story:${path}#${storyName}`,
        componentId: comp.id,
        title: toTitleCase(storyName),
        source: "storybook",
        filePath: path,
        props,
        context: {},
        styleImports,
      });
    }
  }
  return examples;
}

/** Discovers context dimensions (such as theme/material/brand/mode) purely from CSS `[data-*="..."]` blocks. */
function discoverContextDimensions(cssDecls: readonly CssVarDecl[]): ContextDimension[] {
  const byAttr = new Map<string, { values: Set<string>; file: string }>();
  for (const decl of cssDecls) {
    if (!decl.contextAttr || !decl.contextValue) continue;
    // Skip state attributes like data-loading / data-chosen / data-state.
    if (/^data-(loading|disabled|chosen|selected|active|open|closed|state|pressed)$/.test(decl.contextAttr)) {
      continue;
    }
    const existing = byAttr.get(decl.contextAttr) ?? { values: new Set<string>(), file: decl.filePath };
    existing.values.add(decl.contextValue);
    byAttr.set(decl.contextAttr, existing);
  }
  const dims: ContextDimension[] = [];
  for (const [attr, info] of byAttr.entries()) {
    if (info.values.size < 2) continue;
    const key = attr.replace(/^data-/, "");
    dims.push({
      key,
      label: toTitleCase(key),
      attributeName: attr,
      options: [...info.values].sort(),
      sourceEvidence: info.file,
    });
  }
  return dims;
}

/**
 * Discovers components, examples, and context dimensions from repository files without executing
 * repository code and without any hardcoded repository or world names.
 */
export function discoverComponentCatalog(input: {
  repoKey: string;
  commitSha: string;
  packageRoot?: string;
  files: readonly RepoFileEntry[];
}): DiscoveredComponentCatalog {
  const packageRoot = normalizeSlash(input.packageRoot ?? "");
  const stackInfo = detectProjectStack(input.files);
  const cssDecls = parseCssCustomProperties(input.files);
  const contextDimensions = discoverContextDimensions(cssDecls);

  if (stackInfo.stack === "unsupported") {
    const sourceFiles = input.files
      .map((f) => normalizeSlash(f.path))
      .filter((p) => /\.(?:vue|svelte|ts|tsx|js|jsx|css|swift)$/.test(p))
      .slice(0, 40);
    return {
      repoKey: input.repoKey,
      commitSha: input.commitSha,
      packageRoot,
      stack: "unsupported",
      unsupportedReason: stackInfo.unsupportedReason,
      unsupportedLimits: stackInfo.unsupportedLimits,
      components: sourceFiles.map((filePath) => {
        const base = filePath.split("/").pop()?.replace(/\.[^.]+$/, "") || "Component";
        return {
          id: `${input.repoKey}:${packageRoot}:${filePath}#${base}`,
          repoKey: input.repoKey,
          commitSha: input.commitSha,
          packageRoot,
          modulePath: filePath,
          exportName: base,
          stack: "unsupported",
          adapterStatus: "unsupported",
          unsupportedReason: stackInfo.unsupportedReason,
          sourceFiles: [filePath],
          propNames: [],
          slotNames: [],
        };
      }),
      examples: [],
      contextDimensions,
    };
  }

  const components: ComponentRecord[] = [];
  const styleImports = input.files
    .map((f) => normalizeSlash(f.path))
    .filter((p) => p.endsWith(".css"))
    .slice(0, 8);

  for (const file of input.files) {
    const path = normalizeSlash(file.path);
    if (!/\.(?:tsx|jsx)$/.test(path)) continue;
    if (/\.stories\.|\.test\.|\.spec\./.test(path)) continue;
    const exports = parseReactComponentExports(file);
    for (const exp of exports) {
      const adapterStatus: ComponentAdapterStatus =
        stackInfo.stack === "react-storybook" || stackInfo.stack === "react-vite" || stackInfo.stack === "react-next"
          ? "source_confirmed"
          : "indexed";
      components.push({
        id: `${input.repoKey}:${packageRoot}:${path}#${exp.exportName}`,
        repoKey: input.repoKey,
        commitSha: input.commitSha,
        packageRoot,
        modulePath: path,
        exportName: exp.exportName,
        stack: stackInfo.stack,
        adapterStatus,
        sourceFiles: [path],
        propNames: exp.propNames,
        slotNames: exp.slotNames,
      });
    }
  }

  const storybookExamples = parseStorybookExamples(input.files, components);
  const trackedUsageExamples = discoverTrackedUsageExamples(
    input.files,
    components,
    contextDimensions,
    styleImports,
  );
  const componentsWithExplicitExample = new Set([
    ...storybookExamples.map((ex) => ex.componentId),
    ...trackedUsageExamples.map((ex) => ex.componentId),
  ]);
  const generatedExamples: ExampleRecord[] = [];
  const defaultContext: Record<string, string> = {};
  for (const dim of contextDimensions) {
    if (dim.options[0]) defaultContext[dim.key] = dim.options[0];
  }
  for (const comp of components) {
    if (componentsWithExplicitExample.has(comp.id)) continue;
    generatedExamples.push({
      id: `generated:${comp.id}`,
      componentId: comp.id,
      title: `${comp.exportName} default`,
      source: "generated",
      filePath: comp.modulePath,
      props: comp.slotNames.includes("children") ? { children: comp.exportName } : {},
      context: { ...defaultContext },
      styleImports,
    });
  }

  return {
    repoKey: input.repoKey,
    commitSha: input.commitSha,
    packageRoot,
    stack: stackInfo.stack,
    unsupportedLimits: stackInfo.unsupportedLimits,
    components,
    examples: [...storybookExamples, ...trackedUsageExamples, ...generatedExamples],
    contextDimensions,
  };
}

/**
 * Discovers real tracked example/demo/usage files that import and render a discovered component.
 * Purely structural (imports + JSX tags); never hardcodes repo names, worlds, or component names.
 */
function discoverTrackedUsageExamples(
  files: readonly RepoFileEntry[],
  components: readonly ComponentRecord[],
  contextDimensions: readonly ContextDimension[],
  styleImports: readonly string[],
): ExampleRecord[] {
  const defaultContext: Record<string, string> = {};
  for (const dim of contextDimensions) {
    if (dim.options[0]) defaultContext[dim.key] = dim.options[0];
  }

  const byExportName = new Map<string, ComponentRecord[]>();
  for (const comp of components) {
    const list = byExportName.get(comp.exportName) ?? [];
    list.push(comp);
    byExportName.set(comp.exportName, list);
  }

  const results: Array<{ sharedDepth: number; priority: number; example: ExampleRecord }> = [];
  const seen = new Set<string>();

  const sharedDirDepth = (a: string, b: string): number => {
    const ap = a.split("/").slice(0, -1);
    const bp = b.split("/").slice(0, -1);
    let d = 0;
    while (d < ap.length && d < bp.length && ap[d] === bp[d]) d += 1;
    return d;
  };

  for (const file of files) {
    const filePath = normalizeSlash(file.path);
    if (!/\.(?:tsx|jsx)$/.test(filePath)) continue;
    if (/\.stories\.|\.test\.|\.spec\.|(?:^|\/)(?:scripts|lint-fixtures|fixtures|__fixtures__|__tests__)\//i.test(filePath)) continue;

    // Parse ES imports: `import { A, B as C } from "..."` and `import A from "..."`
    const importRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
    let im: RegExpExecArray | null;
    while ((im = importRe.exec(file.content)) !== null) {
      const clause = im[1]!;
      const spec = im[2]!;
      const importedSymbols: Array<{ imported: string; local: string }> = [];

      const namedMatch = /\{([\s\S]*?)\}/.exec(clause);
      if (namedMatch) {
        for (const raw of namedMatch[1]!.split(",")) {
          const part = raw.trim().replace(/^type\s+/, "");
          if (!part) continue;
          const asMatch = /^([A-Z][A-Za-z0-9_]*)(?:\s+as\s+([A-Z][A-Za-z0-9_]*))?$/.exec(part);
          if (asMatch) {
            importedSymbols.push({ imported: asMatch[1]!, local: asMatch[2] || asMatch[1]! });
          }
        }
      }
      const defaultMatch = /^([A-Z][A-Za-z0-9_]*)\b/.exec(clause.trim());
      if (defaultMatch) {
        importedSymbols.push({ imported: defaultMatch[1]!, local: defaultMatch[1]! });
      }

      const specStem = spec
        .replace(/^[@~][^/]*\//, "")
        .replace(/^\.+\//, "")
        .replace(/\.(?:tsx|jsx|ts|js)$/, "")
        .toLowerCase();
      const specBase = specStem.split("/").pop() ?? "";

      for (const sym of importedSymbols) {
        const candidates = byExportName.get(sym.imported);
        if (!candidates || candidates.length === 0) continue;

        // Match candidate whose modulePath aligns with the import specifier (prefer exact stem suffix)
        const matched =
          candidates.find((c) => {
            if (c.modulePath === filePath) return false;
            const modStem = c.modulePath.replace(/\.(?:tsx|jsx|ts|js)$/, "").toLowerCase();
            return specStem.length > 0 && modStem.endsWith(specStem);
          }) ??
          candidates.find((c) => {
            if (c.modulePath === filePath) return false;
            const modStem = c.modulePath.replace(/\.(?:tsx|jsx|ts|js)$/, "").toLowerCase();
            const modBase = modStem.split("/").pop() ?? "";
            return specBase.length > 0 && (modBase === specBase || modStem.endsWith(`/${specBase}/index`));
          });
        if (!matched) continue;

        // Confirm the file actually renders `<LocalName ...>`
        const tagRe = new RegExp(`<${sym.local}(?=[\\s/>])([^>]*?)(/?)>`);
        const tagMatch = tagRe.exec(file.content);
        if (!tagMatch) continue;

        const key = `${matched.id}::${filePath}`;
        if (seen.has(key)) continue;
        seen.add(key);

        // Extract literal props from the first rendered JSX opening tag
        const props: Record<string, BindingScalarValue> = {};
        const attrs = tagMatch[1] ?? "";
        const propRe = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{(true|false|-?\d+(?:\.\d+)?)\})/g;
        let pm: RegExpExecArray | null;
        while ((pm = propRe.exec(attrs)) !== null) {
          const propName = pm[1]!;
          if (propName === "className" || propName === "style" || propName === "key") continue;
          if (pm[2] !== undefined) props[propName] = pm[2];
          else if (pm[3] !== undefined) props[propName] = pm[3];
          else if (pm[4] === "true" || pm[4] === "false") props[propName] = pm[4] === "true";
          else if (pm[4] !== undefined) props[propName] = Number(pm[4]);
        }

        const baseName = filePath.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "example";
        const priority = /(?:demo|registry|stories)\.(?:tsx|jsx)$/i.test(filePath)
          ? 0
          : /(?:^|\/)(?:examples?|demos?|stories|showcase|preview)\//i.test(filePath)
            ? 1
            : 2;
        results.push({
          sharedDepth: sharedDirDepth(filePath, matched.modulePath),
          priority,
          example: {
            id: `gallery:${filePath}#${matched.exportName}`,
            componentId: matched.id,
            title: `${toTitleCase(baseName)} (${matched.exportName})`,
            source: "gallery",
            filePath,
            props,
            context: { ...defaultContext },
            styleImports: [...styleImports],
          },
        });
      }
    }
  }

  results.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.sharedDepth - a.sharedDepth ||
      a.example.filePath.localeCompare(b.example.filePath),
  );
  return results.map((r) => r.example);
}

function classifyCssVar(
  name: string,
  resolvedValue: string,
): {
  category: BindingCategory;
  widget: ComponentBinding["widget"];
  nativeUnit: string;
  displayUnit?: string;
  nativeToDisplayScale?: number;
  min?: number;
  max?: number;
  step?: number;
  defaultValue: BindingScalarValue;
  label: string;
} {
  const lower = name.toLowerCase();
  const label = toTitleCase(name.replace(/^--/, ""));

  const msMatch = /^(-?\d+(?:\.\d+)?)ms$/i.exec(resolvedValue);
  if (msMatch) {
    const val = Number(msMatch[1]);
    return {
      category: "motion",
      widget: "range",
      nativeUnit: "ms",
      displayUnit: "ms",
      min: 0,
      max: Math.max(600, Math.ceil(val * 3)),
      step: 10,
      defaultValue: val,
      label,
    };
  }
  const secMatch = /^(-?\d+(?:\.\d+)?)s$/i.exec(resolvedValue);
  if (secMatch) {
    const ms = Math.round(Number(secMatch[1]) * 1000);
    return {
      category: "motion",
      widget: "range",
      nativeUnit: "ms",
      displayUnit: "ms",
      min: 0,
      max: Math.max(600, ms * 3),
      step: 10,
      defaultValue: ms,
      label,
    };
  }
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/i.exec(resolvedValue);
  if (pxMatch) {
    const val = Number(pxMatch[1]);
    const isMotion = /press|depth|travel|lift|offset|shift/.test(lower);
    const isLayout = /gap|pad|height|width|control|size/.test(lower);
    return {
      category: isMotion ? "motion" : isLayout ? "layout" : "styling",
      widget: "range",
      nativeUnit: "px",
      displayUnit: "px",
      min: isMotion ? 0 : 0,
      max: isMotion ? 8 : Math.max(64, Math.ceil(val * 2)),
      step: isMotion ? 0.5 : 1,
      defaultValue: val,
      label,
    };
  }
  const numMatch = /^(-?\d+(?:\.\d+)?)$/.exec(resolvedValue);
  if (numMatch) {
    const val = Number(numMatch[1]);
    const isScale = /scale/.test(lower);
    return {
      category: isScale ? "motion" : "tokens",
      widget: "range",
      nativeUnit: isScale ? "ratio" : "number",
      displayUnit: isScale ? "%" : undefined,
      nativeToDisplayScale: isScale ? 100 : undefined,
      min: isScale ? 0.8 : 0,
      max: isScale ? 1.05 : Math.max(10, val * 2),
      step: isScale ? 0.01 : 0.1,
      defaultValue: val,
      label,
    };
  }
  if (/^(#|rgb|hsl|oklch|oklab)/i.test(resolvedValue)) {
    return {
      category: "tokens",
      widget: "color",
      nativeUnit: "color",
      defaultValue: resolvedValue,
      label,
    };
  }
  return {
    category: /ease|spring|dur|motion|press/.test(lower) ? "motion" : "tokens",
    widget: "text",
    nativeUnit: "string",
    defaultValue: resolvedValue,
    label,
  };
}

/**
 * Resolves a component's real implementation files, CSS custom properties (following `var(--alias)`
 * chains), reduced-motion/state guards, shared consumers by scope, and typed props/slots into a
 * deterministic `BindingInventory`.
 */
export function buildBindingInventory(input: {
  catalog: DiscoveredComponentCatalog;
  files: readonly RepoFileEntry[];
  componentId: string;
  exampleId?: string;
  context?: Record<string, string>;
  state?: string;
}): BindingInventory {
  const component = input.catalog.components.find((c) => c.id === input.componentId);
  if (!component) {
    throw new Error(`COMPONENT_NOT_FOUND: Component not found in catalog: ${input.componentId}`);
  }
  if (input.exampleId) {
    const explicitExample = input.catalog.examples.find(
      (e) => e.id === input.exampleId && e.componentId === component.id,
    );
    if (!explicitExample) {
      throw new Error(`EXAMPLE_NOT_FOUND: Example "${input.exampleId}" not found for ${component.id}`);
    }
  }
  const example =
    (input.exampleId
      ? input.catalog.examples.find((e) => e.id === input.exampleId && e.componentId === component.id)
      : undefined) ??
    input.catalog.examples.find((e) => e.componentId === component.id) ??
    ({
      id: `generated:${component.id}`,
      componentId: component.id,
      title: `${component.exportName} default`,
      source: "generated",
      filePath: component.modulePath,
      props: {},
      context: {},
      styleImports: [],
    } satisfies ExampleRecord);

  const context: Record<string, string> = { ...example.context, ...(input.context ?? {}) };
  const state = input.state ?? "default";
  const cssDecls = parseCssCustomProperties(input.files);

  // Locate related implementation files when a public component dispatches to context-specific bodies.
  const contextValues = Object.values(context).map((v) => v.toLowerCase());
  const normalizedFiles = input.files.map((f) => ({ path: normalizeSlash(f.path), content: f.content }));
  const primaryFile = normalizedFiles.find((f) => f.path === component.modulePath);
  const compBaseName = component.modulePath.split("/").pop()?.replace(/\.[^.]+$/, "").toLowerCase() ?? "";

  const relatedImplFiles: RepoFileEntry[] = [];
  if (primaryFile) relatedImplFiles.push(primaryFile);
  for (const file of normalizedFiles) {
    if (file.path === component.modulePath || !/\.(?:tsx|jsx|css)$/.test(file.path)) continue;
    const lowerPath = file.path.toLowerCase();
    const matchesContext = contextValues.some((cv) => cv && lowerPath.includes(`/${cv}/`));
    const matchesComponentFile = compBaseName && lowerPath.endsWith(`/${compBaseName}.tsx`);
    if (matchesContext && matchesComponentFile) {
      relatedImplFiles.push(file);
    }
  }
  const activeImplFile = relatedImplFiles.length > 1 ? relatedImplFiles[1]! : primaryFile;

  // Gather all CSS variables referenced by the component and its active context implementation.
  const usedVars = new Set<string>();
  const componentGuards = new Set<string>();
  for (const file of relatedImplFiles) {
    const parsed = parseReactComponentExports(file);
    for (const exp of parsed) {
      for (const v of exp.cssVarsUsed) usedVars.add(v);
      for (const g of exp.stateGuards) componentGuards.add(g);
    }
    // Also inspect CSS files imported directly by the component file.
    const varRe = /(?:var\(|\()(--[a-zA-Z0-9_-]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = varRe.exec(file.content)) !== null) usedVars.add(m[1]!);
  }

  // Detect whether any CSS file has a prefers-reduced-motion guard for each variable.
  const reducedMotionGuardedVars = new Set<string>();
  for (const decl of cssDecls) {
    if (decl.mediaQuery && /prefers-reduced-motion\s*:\s*reduce/i.test(decl.mediaQuery)) {
      reducedMotionGuardedVars.add(decl.name);
    }
  }

  // Helper: pick the winning non-reduced-motion declaration for `varName` under `context`.
  const resolveDecl = (varName: string, visited = new Set<string>()): {
    effective: CssVarDecl | null;
    terminal: CssVarDecl | null;
    aliasChain: string[];
  } => {
    if (visited.has(varName)) return { effective: null, terminal: null, aliasChain: [] };
    visited.add(varName);
    const matching = cssDecls.filter(
      (d) =>
        d.name === varName &&
        !(d.mediaQuery && /prefers-reduced-motion/i.test(d.mediaQuery)),
    );
    if (matching.length === 0) return { effective: null, terminal: null, aliasChain: [] };

    // Prefer exact context selector match, then :root / base declaration.
    const contextMatch = matching.filter(
      (d) =>
        d.contextValue &&
        contextValues.includes(d.contextValue.toLowerCase()),
    );
    const rootMatch = matching.filter((d) => !d.contextValue);
    const chosen =
      contextMatch.length > 0
        ? contextMatch[contextMatch.length - 1]!
        : rootMatch.length > 0
          ? rootMatch[rootMatch.length - 1]!
          : matching[0]!;

    if (chosen.aliasOf) {
      const next = resolveDecl(chosen.aliasOf, visited);
      return {
        effective: chosen,
        terminal: next.terminal ?? chosen,
        aliasChain: [chosen.aliasOf, ...next.aliasChain],
      };
    }
    return { effective: chosen, terminal: chosen, aliasChain: [] };
  };

  // Scan ALL component files in the repo to build real shared-consumer impact tables per CSS variable.
  const consumersByVar = new Map<string, AffectedConsumer[]>();
  for (const file of normalizedFiles) {
    if (!/\.(?:tsx|jsx)$/.test(file.path) || /\.stories\.|\.test\.|\.spec\./.test(file.path)) continue;
    const exports = parseReactComponentExports(file);
    for (const exp of exports) {
      const lowerPath = file.path.toLowerCase();
      const ctxHint = exp.dataAttrHints.find((h) => h.attr === "data-body" || h.attr === "data-material")?.value;
      for (const v of exp.cssVarsUsed) {
        const list = consumersByVar.get(v) ?? [];
        const isCurrentImpl =
          file.path === activeImplFile?.path || file.path === component.modulePath;
        const sameContext =
          !ctxHint ||
          contextValues.length === 0 ||
          contextValues.includes(ctxHint.toLowerCase()) ||
          contextValues.some((cv) => lowerPath.includes(`/${cv}/`));
        const role: AffectedConsumer["role"] = isCurrentImpl
          ? "target"
          : sameContext
            ? "affected"
            : "protected";
        if (!list.some((item) => item.filePath === file.path && item.component === exp.exportName)) {
          list.push({
            component: exp.exportName,
            filePath: file.path,
            ...(ctxHint ? { context: ctxHint } : {}),
            role,
          });
        }
        consumersByVar.set(v, list);
      }
    }
  }

  const bindings: ComponentBinding[] = [];
  const sourceTargets: SourceTargetRecord[] = [];
  const seenBindingIds = new Set<string>();

  if (activeImplFile) {
    sourceTargets.push({
      targetId: `impl:${activeImplFile.path}`,
      kind: activeImplFile.path === component.modulePath ? "component-impl" : "context-impl",
      filePath: activeImplFile.path,
      symbol: component.exportName,
      affectedConsumers: [
        { component: component.exportName, filePath: activeImplFile.path, role: "target" },
      ],
    });
  }

  // 1. CSS custom property bindings (motion, layout, styling, tokens).
  for (const varName of usedVars) {
    const { effective, terminal, aliasChain } = resolveDecl(varName);
    if (!effective || !terminal) continue;
    const classified = classifyCssVar(varName, terminal.rawValue);
    const id = `css:${varName}`;
    if (seenBindingIds.has(id)) continue;
    seenBindingIds.add(id);

    const guards = [...componentGuards];
    if (reducedMotionGuardedVars.has(varName) && !guards.includes("prefers-reduced-motion")) {
      guards.push("prefers-reduced-motion");
    }

    const consumers = consumersByVar.get(varName) ?? [
      { component: component.exportName, filePath: activeImplFile?.path ?? component.modulePath, role: "target" },
    ];
    const scopes: ScopeImpact[] = [
      {
        scope: "this-use",
        label: "Only this use",
        targetFile: example.filePath,
        targetSymbol: component.exportName,
        tokenName: varName,
        affectedConsumers: [
          { component: `${component.exportName} (selected instance)`, filePath: example.filePath, role: "target" },
          ...consumers
            .filter((c) => c.role !== "target")
            .map((c) => ({ ...c, role: "protected" as const, reason: "Outside single call site" })),
        ],
        note: "Applies a scoped override to this single instance only.",
      },
      ...(activeImplFile
        ? [
            {
              scope: "this-context" as EditScopeKind,
              label: contextValues.length > 0 ? `All ${component.exportName} in ${contextValues.join(" / ")}` : `All ${component.exportName}`,
              targetFile: activeImplFile.path,
              targetSymbol: component.exportName,
              tokenName: varName,
              affectedConsumers: [
                { component: component.exportName, filePath: activeImplFile.path, role: "target" as const },
                ...consumers
                  .filter((c) => c.filePath !== activeImplFile.path)
                  .map((c) => ({ ...c, role: "protected" as const, reason: "Other component stays on shared token" })),
              ],
              note: "Updates the component implementation locally without changing the shared token.",
            },
          ]
        : []),
      {
        scope: "shared-token",
        label: `Shared token (${terminal.name})`,
        targetFile: terminal.filePath,
        tokenName: terminal.name,
        affectedConsumers: consumers,
        note:
          consumers.filter((c) => c.role === "affected").length > 0
            ? `Also updates ${consumers.filter((c) => c.role === "affected").map((c) => c.component).join(", ")}.`
            : "Updates the shared CSS token definition.",
      },
      ...(activeImplFile
        ? [
            {
              scope: "all-uses" as EditScopeKind,
              label: `All uses of ${component.exportName}`,
              targetFile: activeImplFile.path,
              targetSymbol: component.exportName,
              tokenName: varName,
              affectedConsumers: [
                { component: component.exportName, filePath: activeImplFile.path, role: "target" as const },
              ],
              note: `Updates ${component.exportName} across all call sites without changing shared tokens.`,
            },
          ]
        : []),
    ];

    sourceTargets.push({
      targetId: `token:${terminal.filePath}:${terminal.line}:${terminal.name}`,
      kind: "shared-token",
      filePath: terminal.filePath,
      lineStart: terminal.line,
      lineEnd: terminal.line,
      tokenName: terminal.name,
      affectedConsumers: consumers,
    });

    bindings.push({
      id,
      label: classified.label,
      category: classified.category,
      status: aliasChain.length > 0 ? "inherited" : "editable",
      widget: classified.widget,
      nativeUnit: classified.nativeUnit,
      ...(classified.displayUnit ? { displayUnit: classified.displayUnit } : {}),
      ...(classified.nativeToDisplayScale ? { nativeToDisplayScale: classified.nativeToDisplayScale } : {}),
      ...(classified.min !== undefined ? { min: classified.min } : {}),
      ...(classified.max !== undefined ? { max: classified.max } : {}),
      ...(classified.step !== undefined ? { step: classified.step } : {}),
      defaultValue: classified.defaultValue,
      effectiveValue: classified.defaultValue,
      ...(aliasChain.length > 0 ? { inheritedFrom: aliasChain.join(" -> "), aliasOf: terminal.name } : {}),
      cssVar: varName,
      stateGuards: guards,
      sourceFile: terminal.filePath,
      sourceLine: terminal.line,
      scopes,
    });
  }

  // 2. Typed React props & slot bindings.
  const NON_SCALAR_PROPS = new Set([
    "className",
    "style",
    "rootProps",
    "spinner",
    "fun",
    "enter",
    "select",
    "options",
    "ref",
    "children",
  ]);
  for (const propName of component.propNames) {
    const isSlot = component.slotNames.includes(propName);
    const id = `${isSlot ? "slot" : "prop"}:${propName}`;
    if (seenBindingIds.has(id)) continue;
    seenBindingIds.add(id);
    const isBool = /^(disabled|loading|block|iconOnly|open|checked|selected|show[A-Z])/.test(propName);
    const category: BindingCategory = isSlot
      ? "slots"
      : /^(disabled|loading|selected|open|checked)$/.test(propName)
        ? "states"
        : /^on[A-Z]/.test(propName)
          ? "behavior"
          : "props";
    const requiresCode =
      category === "behavior" || isSlot || NON_SCALAR_PROPS.has(propName);
    bindings.push({
      id,
      label: toTitleCase(propName),
      category,
      status: requiresCode ? "requires-code" : "editable",
      widget: isBool ? "toggle" : "text",
      nativeUnit: isBool ? "boolean" : "string",
      defaultValue: example.props[propName] ?? (isBool ? false : ""),
      effectiveValue: example.props[propName] ?? (isBool ? false : ""),
      propName,
      stateGuards: [],
      sourceFile: component.modulePath,
      scopes: requiresCode
        ? []
        : [
            {
              scope: "this-use",
              label: "Only this use",
              targetFile: example.filePath,
              targetSymbol: component.exportName,
              affectedConsumers: [
                { component: component.exportName, filePath: example.filePath, role: "target" },
              ],
            },
          ],
    });
  }

  // 3. Responsive breakpoint & interaction-state inspection bindings (always available in All properties).
  const inspectionBindings: ComponentBinding[] = [
    {
      id: "breakpoint:viewport",
      label: "Viewport width",
      category: "breakpoints",
      status: "preview-only",
      widget: "select",
      nativeUnit: "px",
      options: ["375", "768", "1280", "1440"],
      defaultValue: "1440",
      effectiveValue: "1440",
      stateGuards: [],
      sourceFile: component.modulePath,
      scopes: [],
    },
    {
      id: "state:interaction",
      label: "Preview state",
      category: "states",
      status: "preview-only",
      widget: "select",
      nativeUnit: "state",
      options: ["default", "hover", "active", "focus-visible", "disabled", "loading"],
      defaultValue: state,
      effectiveValue: state,
      stateGuards: [],
      sourceFile: component.modulePath,
      scopes: [],
    },
    {
      id: "behavior:reduced-motion",
      label: "Reduced motion",
      category: "behavior",
      status: "preview-only",
      widget: "toggle",
      nativeUnit: "boolean",
      defaultValue: false,
      effectiveValue: false,
      stateGuards: ["prefers-reduced-motion"],
      sourceFile: component.modulePath,
      scopes: [],
    },
  ];
  for (const b of inspectionBindings) {
    if (!seenBindingIds.has(b.id)) {
      seenBindingIds.add(b.id);
      bindings.push(b);
    }
  }

  const inventoryBody = {
    adapterVersion: LIVE_COMPONENT_ADAPTER_VERSION,
    componentId: component.id,
    exampleId: example.id,
    commitSha: input.catalog.commitSha,
    context,
    ...(input.catalog.contextDimensions.length > 0
      ? { contextDimensions: input.catalog.contextDimensions }
      : {}),
    state,
    bindings,
    sourceTargets,
    unsupportedLimits: input.catalog.unsupportedLimits,
  };

  return {
    inventoryHash: hashStableJson(inventoryBody),
    ...inventoryBody,
  };
}
