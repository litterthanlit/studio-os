import ts from "typescript";
import type { RepoFileEntry } from "../live-component-types";
import { posixDirname, posixJoin } from "./posix-path";
import type {
  DiscoveredContextDescriptor,
  SourceEvidence,
  StyleImportEvidence,
} from "./types";
import { sanitizeRepoRelPath } from "./virtual-repo-fs";

function lineAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function toTitleLabel(key: string): string {
  return key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function compareEvidence(a: SourceEvidence, b: SourceEvidence): number {
  return (
    a.filePath.localeCompare(b.filePath) ||
    a.line - b.line ||
    a.column - b.column ||
    (a.symbolName ?? "").localeCompare(b.symbolName ?? "")
  );
}

const IGNORED_DATA_ATTRS = new Set([
  "slot",
  "state",
  "side",
  "align",
  "orientation",
  "disabled",
  "loading",
  "active",
  "open",
  "closed",
  "checked",
  "selected",
  "highlighted",
  "placeholder",
  "body",
  "styled",
  "mounted",
  "visible",
  "expanded",
  "swiping",
  "swiped",
  "removed",
  "front",
  "index",
  "type",
  "promise",
  "dismissible",
  "lifting",
  "inverted",
  "sonner-toast",
  "sonner-toaster",
  "content",
  "title",
  "description",
  "button",
  "icon",
  "action",
  "cancel",
  "close-button",
  "dialog-footer",
  "studio-reduced-motion",
  "studio-preview",
  "studio-live-stage",
]);

const CLASS_FAMILY_PREFIXES = ["style", "theme", "world", "mode"] as const;

const BUILTIN_REACT_HOOKS = new Set([
  "useState",
  "useEffect",
  "useLayoutEffect",
  "useMemo",
  "useCallback",
  "useRef",
  "useId",
  "useReducer",
  "useContext",
  "useTransition",
  "useDeferredValue",
  "useSyncExternalStore",
  "useInsertionEffect",
  "useImperativeHandle",
  "useDebugValue",
  "useOptimistic",
  "useActionState",
  "useFormStatus",
]);

export type MissingStylesheetRef = {
  fromFile: string;
  specifier: string;
  expectedPath: string;
  line: number;
};

/**
 * Collects AST nodes reachable strictly from the selected export declaration
 * (including local non-exported helper functions/constants invoked within the
 * same source file), WITHOUT scanning sibling exports in the same module.
 */
function collectReachableNodesForExport(
  exportDecl: ts.Declaration,
  sf: ts.SourceFile,
): ts.Node[] {
  const localDecls = new Map<string, ts.Node>();
  const exportedNames = new Set<string>();

  for (const stmt of sf.statements) {
    const isExported = Boolean(
      ts.canHaveModifiers(stmt) &&
        ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      if (isExported) exportedNames.add(stmt.name.text);
      else localDecls.set(stmt.name.text, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) {
          if (isExported) exportedNames.add(d.name.text);
          else localDecls.set(d.name.text, d);
        }
      }
    } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        exportedNames.add(el.propertyName?.text ?? el.name.text);
      }
    }
  }

  // Ensure local declarations referenced by `export { Foo }` aren't treated as non-exported helpers of another export
  for (const expName of exportedNames) {
    localDecls.delete(expName);
  }

  const visitedRoots = new Set<ts.Node>([exportDecl]);
  const queue: ts.Node[] = [exportDecl];
  const reachable: ts.Node[] = [];

  while (queue.length > 0) {
    const root = queue.shift()!;
    reachable.push(root);
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n)) {
        const helper = localDecls.get(n.text);
        if (helper && !visitedRoots.has(helper)) {
          visitedRoots.add(helper);
          queue.push(helper);
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(root);
  }

  return reachable;
}

export function analyzeCssAndProviderContexts(input: {
  files: readonly RepoFileEntry[];
  targetModulePath?: string;
  targetSourceFile?: ts.SourceFile;
  selectedExportDecl?: ts.Declaration;
  importedModulePaths?: readonly string[];
}): {
  contexts: DiscoveredContextDescriptor[];
  styleImports: StyleImportEvidence[];
  missingStylesheets: MissingStylesheetRef[];
} {
  const contexts: DiscoveredContextDescriptor[] = [];
  const styleImports: StyleImportEvidence[] = [];
  const missingStylesheets: MissingStylesheetRef[] = [];

  // Canonicalize file enumeration order while preserving CSS cascade order WITHIN each file
  const canonicalFiles: Array<{ rel: string; content: string }> = [];
  const fileSet = new Set<string>();
  for (const entry of input.files) {
    const rel = sanitizeRepoRelPath(entry.path);
    if (!rel) continue;
    canonicalFiles.push({ rel, content: entry.content });
    fileSet.add(rel);
  }
  canonicalFiles.sort((a, b) => a.rel.localeCompare(b.rel));

  // ---------------------------------------------------------------------------
  // 1. Scan CSS files (in canonical path order; preserving in-file CSS cascade order)
  // ---------------------------------------------------------------------------
  const darkEvidence: SourceEvidence[] = [];
  const classFamilies = new Map<
    string,
    Map<string, { className: string; evidence: SourceEvidence[] }>
  >();
  const dataAttrs = new Map<
    string,
    Map<string, { evidence: SourceEvidence[]; setsCssVar: boolean }>
  >();
  const dirOptions = new Map<string, SourceEvidence[]>();
  let hasRootTokenBlock = false;

  for (const { rel, content } of canonicalFiles) {
    if (!rel.endsWith(".css")) continue;
    const cleaned = stripCssComments(content);

    // Track missing relative `@import "./generated.css";` references (e.g. litt.md matter.css)
    const parentDir = posixDirname(rel);
    for (const m of cleaned.matchAll(/@import\s+["'](\.[^"']+\.css)["']\s*;/g)) {
      const spec = m[1];
      const expected = sanitizeRepoRelPath(
        parentDir === "." ? spec : posixJoin(parentDir, spec),
      );
      if (expected && !fileSet.has(expected)) {
        missingStylesheets.push({
          fromFile: rel,
          specifier: spec,
          expectedPath: expected,
          line: lineAtOffset(cleaned, m.index ?? 0),
        });
      }
    }

    if (/:root\s*\{[^}]*--[a-zA-Z0-9_-]+\s*:/.test(cleaned)) {
      hasRootTokenBlock = true;
    }

    // 1a. Detect `.dark` class selector or `@custom-variant dark (&:is(.dark *));`
    const darkVariantRegex = /@custom-variant\s+dark\s*\([^;]*\.dark[^;]*\)\s*;/g;
    for (const m of cleaned.matchAll(darkVariantRegex)) {
      darkEvidence.push({
        filePath: rel,
        line: lineAtOffset(cleaned, m.index ?? 0),
        column: 1,
        snippet: m[0].trim(),
        provenance: "css-class",
      });
    }
    const darkSelectorRegex = /(?:^|[\s,}])(?:html|body|:root)?\.dark(?=[\s,{:.[>+~]|$)/gm;
    for (const m of cleaned.matchAll(darkSelectorRegex)) {
      darkEvidence.push({
        filePath: rel,
        line: lineAtOffset(cleaned, m.index ?? 0),
        column: 1,
        snippet: m[0].trim(),
        provenance: "css-class",
      });
    }

    // 1b. Detect `@custom-variant <prefix>-<name> ...` and `.<prefix>-<name>` token blocks
    for (const prefix of CLASS_FAMILY_PREFIXES) {
      const customVariantRe = new RegExp(
        `@custom-variant\\s+(${prefix}-([a-z0-9-]+))\\s*\\([^;]*\\.${prefix}-[a-z0-9-]+[^;]*\\)\\s*;`,
        "gi",
      );
      for (const m of cleaned.matchAll(customVariantRe)) {
        const className = m[1].toLowerCase();
        const option = m[2].toLowerCase();
        if (!classFamilies.has(prefix)) classFamilies.set(prefix, new Map());
        const fam = classFamilies.get(prefix)!;
        if (!fam.has(option)) fam.set(option, { className, evidence: [] });
        fam.get(option)!.evidence.push({
          filePath: rel,
          line: lineAtOffset(cleaned, m.index ?? 0),
          column: 1,
          snippet: m[0].trim(),
          provenance: "css-class",
        });
      }

      const classBlockRe = new RegExp(
        `(?:^|[\\s,}])(?:html|body|:root)?\\.(${prefix}-([a-z0-9-]+))(?=[\\s,{:.[>+~])([^{]*\\{[^}]*\\})`,
        "gim",
      );
      for (const m of cleaned.matchAll(classBlockRe)) {
        const className = m[1].toLowerCase();
        const option = m[2].toLowerCase();
        const block = m[3] ?? "";
        if (!/--[a-zA-Z0-9_-]+\s*:|color-scheme\s*:|background|color\s*:/.test(block)) {
          continue;
        }
        if (!classFamilies.has(prefix)) classFamilies.set(prefix, new Map());
        const fam = classFamilies.get(prefix)!;
        if (!fam.has(option)) fam.set(option, { className, evidence: [] });
        fam.get(option)!.evidence.push({
          filePath: rel,
          line: lineAtOffset(cleaned, m.index ?? 0),
          column: 1,
          snippet: `.${className}`,
          provenance: "css-class",
        });
      }
    }

    // 1c. Detect `[data-<key>="<value>"]` rules
    const dataAttrRe = /\[data-([a-z0-9-]+)=["']([^"'\s]+)["']\]([^{};]*\{[^}]*\})?/gi;
    for (const m of cleaned.matchAll(dataAttrRe)) {
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (!val || IGNORED_DATA_ATTRS.has(key)) continue;
      const block = m[3] ?? "";
      const setsCssVar = /--[a-zA-Z0-9_-]+\s*:/.test(block);
      if (!dataAttrs.has(key)) dataAttrs.set(key, new Map());
      const vals = dataAttrs.get(key)!;
      if (!vals.has(val)) vals.set(val, { evidence: [], setsCssVar: false });
      const rec = vals.get(val)!;
      rec.setsCssVar = rec.setsCssVar || setsCssVar;
      rec.evidence.push({
        filePath: rel,
        line: lineAtOffset(cleaned, m.index ?? 0),
        column: 1,
        snippet: `[data-${key}="${val}"]`,
        provenance: "css-data-attr",
      });
    }

    // 1d. Detect `[dir="rtl"]`, `[dir="ltr"]`, `:dir(rtl)`, `:dir(ltr)`
    const dirAttrRe = /\[dir=["'](ltr|rtl)["']\]|:dir\((ltr|rtl)\)/gi;
    for (const m of cleaned.matchAll(dirAttrRe)) {
      const val = (m[1] || m[2]).toLowerCase();
      if (!dirOptions.has(val)) dirOptions.set(val, []);
      dirOptions.get(val)!.push({
        filePath: rel,
        line: lineAtOffset(cleaned, m.index ?? 0),
        column: 1,
        snippet: m[0],
        provenance: "css-dir",
      });
    }
  }

  // Emit `.dark` class context
  if (darkEvidence.length > 0) {
    darkEvidence.sort(compareEvidence);
    contexts.push({
      key: "theme",
      label: "Theme (CSS class)",
      mechanism: "class",
      options: ["light", "dark"],
      defaultOption: "light",
      apply: {
        mechanism: "class",
        target: "html",
        valueToClass: { light: null, dark: "dark" },
      },
      evidence: darkEvidence.slice(0, 6),
      runtimeEffectVerified: false,
      supportedByCurrentPreviewRenderer: false,
      note:
        'Applies class "dark" on <html>. Current PR #188 preview renderer only writes data-* attributes and ignores class contexts.',
    });
  }

  // Emit discovered class families (`.style-*`, `.theme-*`, `.world-*`, `.mode-*`) in canonical order
  for (const prefix of [...classFamilies.keys()].sort()) {
    const optionsMap = classFamilies.get(prefix)!;
    const sorted = [...optionsMap.keys()].sort();
    if (sorted.length === 0) continue;
    const valueToClass: Record<string, string | null> = { default: null };
    const evidence: SourceEvidence[] = [];
    for (const opt of sorted) {
      const item = optionsMap.get(opt)!;
      item.evidence.sort(compareEvidence);
      valueToClass[opt] = item.className;
      if (item.evidence[0]) evidence.push(item.evidence[0]);
    }
    const key =
      prefix === "theme" && contexts.some((c) => c.key === "theme")
        ? "theme-variant"
        : prefix;
    contexts.push({
      key,
      label: `${toTitleLabel(prefix)} (CSS class)`,
      mechanism: "class",
      options: ["default", ...sorted],
      defaultOption: "default",
      apply: {
        mechanism: "class",
        target: "html",
        valueToClass,
      },
      evidence: evidence.slice(0, 12),
      runtimeEffectVerified: false,
      supportedByCurrentPreviewRenderer: false,
      note: `Applies class ".${prefix}-<value>" on <html>. Not supported by current data-attribute-only preview renderer.`,
    });
  }

  // Emit `[data-*="..."]` contexts in canonical key order
  for (const key of [...dataAttrs.keys()].sort()) {
    const valsMap = dataAttrs.get(key)!;
    const sorted = [...valsMap.keys()].sort();
    const anySetsVar = [...valsMap.values()].some((v) => v.setsCssVar);
    if (sorted.length < 2 && !(sorted.length === 1 && (anySetsVar || hasRootTokenBlock))) {
      continue;
    }
    const valueToAttribute: Record<string, string | null> = {};
    const options: string[] = [];
    if (sorted.length === 1) {
      options.push("default");
      valueToAttribute.default = null;
    }
    for (const v of sorted) {
      options.push(v);
      valueToAttribute[v] = v;
    }
    const evidence: SourceEvidence[] = [];
    for (const v of sorted) {
      const evs = valsMap.get(v)?.evidence ?? [];
      evs.sort(compareEvidence);
      if (evs[0]) evidence.push(evs[0]);
    }
    const dedupKey = contexts.some((c) => c.key === key && c.mechanism !== "data-attribute")
      ? `data-${key}`
      : key;
    contexts.push({
      key: dedupKey,
      label: toTitleLabel(key),
      mechanism: "data-attribute",
      options,
      defaultOption: options.includes("light")
        ? "light"
        : options.includes("default")
          ? "default"
          : options[0],
      apply: {
        mechanism: "data-attribute",
        target: "html",
        attributeName: `data-${key}`,
        valueToAttribute,
      },
      evidence: evidence.slice(0, 8),
      runtimeEffectVerified: false,
      supportedByCurrentPreviewRenderer: true,
    });
  }

  // Emit `dir` attribute context
  if (dirOptions.size > 0) {
    const allDirOpts = [...new Set(["ltr", "rtl", ...dirOptions.keys()])].sort();
    const evidence: SourceEvidence[] = [];
    for (const k of [...dirOptions.keys()].sort()) {
      const evs = dirOptions.get(k)!;
      evs.sort(compareEvidence);
      if (evs[0]) evidence.push(evs[0]);
    }
    contexts.push({
      key: "direction",
      label: "Text Direction (dir)",
      mechanism: "attribute",
      options: allDirOpts,
      defaultOption: "ltr",
      apply: {
        mechanism: "attribute",
        target: "html",
        attributeName: "dir",
        valueToAttribute: { ltr: "ltr", rtl: "rtl" },
      },
      evidence: evidence.slice(0, 4),
      runtimeEffectVerified: false,
      supportedByCurrentPreviewRenderer: false,
      note:
        'Applies HTML attribute dir="ltr"|"rtl" on <html>. Never translate to data-direction.',
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Scan repo for exported `*Provider` definitions (in canonical order)
  // ---------------------------------------------------------------------------
  const repoProviders = new Map<string, { filePath: string; line: number }>();
  for (const { rel, content } of canonicalFiles) {
    if (!/\.(?:ts|tsx|js|jsx)$/.test(rel)) continue;
    if (!/Provider\b/.test(content)) continue;
    const sf = ts.createSourceFile(
      rel,
      content,
      ts.ScriptTarget.Latest,
      false,
      rel.endsWith(".tsx") || rel.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const recordDef = (name: string, node: ts.Node) => {
      if (!/Provider$/.test(name) || repoProviders.has(name)) return;
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      repoProviders.set(name, { filePath: rel, line: pos.line + 1 });
    };
    for (const stmt of sf.statements) {
      if (
        (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
        stmt.name &&
        stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        recordDef(stmt.name.text, stmt);
      } else if (
        ts.isVariableStatement(stmt) &&
        stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) recordDef(decl.name.text, decl);
        }
      } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          recordDef(el.name.text, el);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Scan ONLY the target module for style imports AND ONLY the selected
  //    export's reachable AST body for React Context Provider usage!
  //    (Prevents sibling exports in the same file from leaking providers.)
  // ---------------------------------------------------------------------------
  const providerEvidenceMap = new Map<
    string,
    {
      providerName: string;
      hookName?: string;
      importPath?: string;
      confidence: "certain" | "uncertain";
      evidence: SourceEvidence[];
    }
  >();

  const targetRel = sanitizeRepoRelPath(input.targetModulePath ?? "");
  const targetSf =
    input.targetSourceFile ??
    (targetRel
      ? (() => {
          const hit = canonicalFiles.find((f) => f.rel === targetRel);
          if (!hit) return undefined;
          return ts.createSourceFile(
            targetRel,
            hit.content,
            ts.ScriptTarget.Latest,
            true,
            targetRel.endsWith(".tsx") || targetRel.endsWith(".jsx")
              ? ts.ScriptKind.TSX
              : ts.ScriptKind.TS,
          );
        })()
      : undefined);

  if (targetSf && targetRel) {
    // 3a. Collect top-level style imports and imported hook/provider symbol map
    const importedHookMap = new Map<string, { importedName: string; specifier: string; line: number; col: number }>();
    const importedProviderMap = new Map<string, { importedName: string; specifier: string; line: number; col: number }>();

    for (const stmt of targetSf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const spec = stmt.moduleSpecifier.text;
      const pos = targetSf.getLineAndCharacterOfPosition(stmt.getStart(targetSf));

      if (/\.module\.css$/i.test(spec)) {
        const resolved = spec.startsWith(".")
          ? sanitizeRepoRelPath(posixJoin(posixDirname(targetRel), spec)) ?? undefined
          : undefined;
        styleImports.push({
          kind: "css-module",
          specifier: spec,
          resolvedPath: resolved,
          fromFile: targetRel,
          line: pos.line + 1,
          supportedByCurrentPreviewRenderer: false,
        });
      } else if (/\.css$/i.test(spec)) {
        const resolved = spec.startsWith(".")
          ? sanitizeRepoRelPath(posixJoin(posixDirname(targetRel), spec)) ?? undefined
          : undefined;
        styleImports.push({
          kind: "stylesheet",
          specifier: spec,
          resolvedPath: resolved,
          fromFile: targetRel,
          line: pos.line + 1,
          supportedByCurrentPreviewRenderer: false,
        });
      }

      if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
        for (const el of stmt.importClause.namedBindings.elements) {
          const local = el.name.text;
          const imported = el.propertyName?.text ?? local;
          if (/Provider$/.test(imported)) {
            importedProviderMap.set(local, {
              importedName: imported,
              specifier: spec,
              line: pos.line + 1,
              col: pos.character + 1,
            });
          } else if (/^use[A-Z]/.test(imported) && !BUILTIN_REACT_HOOKS.has(imported)) {
            importedHookMap.set(local, {
              importedName: imported,
              specifier: spec,
              line: pos.line + 1,
              col: pos.character + 1,
            });
          }
        }
      }
    }

    // 3b. Walk ONLY the selected export's reachable AST (never sibling exports!)
    const rootsToWalk: ts.Node[] =
      input.selectedExportDecl && input.selectedExportDecl.getSourceFile() === targetSf
        ? collectReachableNodesForExport(input.selectedExportDecl, targetSf)
        : input.selectedExportDecl
          ? [input.selectedExportDecl]
          : [targetSf];

    const recordProvider = (entry: {
      stemKey: string;
      providerName: string;
      hookName?: string;
      importPath?: string;
      confidence: "certain" | "uncertain";
      evidence: SourceEvidence;
    }) => {
      const existing = providerEvidenceMap.get(entry.stemKey) ?? {
        providerName: entry.providerName,
        hookName: entry.hookName,
        importPath: entry.importPath,
        confidence: entry.confidence,
        evidence: [],
      };
      if (entry.confidence === "certain") existing.confidence = "certain";
      existing.hookName = existing.hookName ?? entry.hookName;
      existing.importPath = existing.importPath ?? entry.importPath;
      existing.evidence.push(entry.evidence);
      providerEvidenceMap.set(entry.stemKey, existing);
    };

    for (const root of rootsToWalk) {
      const rootSf = root.getSourceFile();
      const rootRel = sanitizeRepoRelPath(rootSf.fileName.replace(/^\/repo\//, "")) ?? targetRel;

      const walkExport = (node: ts.Node) => {
        // Direct call to an imported custom hook (e.g. `useMaterial()`, `useWorkspace()`, `useTheme()`)
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const calleeName = node.expression.text;
          const hookInfo = importedHookMap.get(calleeName);
          if (hookInfo) {
            const stem = hookInfo.importedName.slice(3);
            const providerName = `${stem}Provider`;
            const hasKnownProviderDef = repoProviders.has(providerName);
            const matchesContextName =
              /^(Material|Theme|Direction|ColorMode|Palette|Workspace|DesignSystem|Appearance|Accent|Mode|World|Device|Locale|Brand|Style)/i.test(
                stem,
              );
            if (hasKnownProviderDef || matchesContextName) {
              const pos = rootSf.getLineAndCharacterOfPosition(node.getStart(rootSf));
              recordProvider({
                stemKey: stem.toLowerCase(),
                providerName,
                hookName: hookInfo.importedName,
                importPath: hookInfo.specifier,
                confidence: hasKnownProviderDef ? "certain" : "uncertain",
                evidence: {
                  filePath: rootRel,
                  line: pos.line + 1,
                  column: pos.character + 1,
                  symbolName: hookInfo.importedName,
                  snippet: `${calleeName}()`,
                  provenance: "provider-hook",
                },
              });
            }
          }
        }

        // Direct `useContext(SomeContext)` or `React.useContext(SomeContext)` inside selected export
        if (
          ts.isCallExpression(node) &&
          ((ts.isIdentifier(node.expression) && node.expression.text === "useContext") ||
            (ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === "useContext")) &&
          node.arguments.length >= 1
        ) {
          const argText = node.arguments[0].getText(rootSf).trim();
          const stem = argText.replace(/(?:Context|Ctx)$/, "");
          if (stem && /^[A-Z]/.test(stem)) {
            const providerName = `${stem}Provider`;
            const pos = rootSf.getLineAndCharacterOfPosition(node.getStart(rootSf));
            recordProvider({
              stemKey: stem.toLowerCase(),
              providerName,
              hookName: `useContext(${argText})`,
              confidence: repoProviders.has(providerName) ? "certain" : "uncertain",
              evidence: {
                filePath: rootRel,
                line: pos.line + 1,
                column: pos.character + 1,
                symbolName: argText,
                snippet: `useContext(${argText})`,
                provenance: "provider-hook",
              },
            });
          }
        }

        // Direct JSX usage of an imported `<XxxProvider>` inside selected export
        if (ts.isJsxOpeningLikeElement(node) && ts.isIdentifier(node.tagName)) {
          const provInfo = importedProviderMap.get(node.tagName.text);
          if (provInfo) {
            const stem = provInfo.importedName.replace(/Provider$/, "");
            const pos = rootSf.getLineAndCharacterOfPosition(node.getStart(rootSf));
            recordProvider({
              stemKey: stem.toLowerCase(),
              providerName: provInfo.importedName,
              importPath: provInfo.specifier,
              confidence: "certain",
              evidence: {
                filePath: rootRel,
                line: pos.line + 1,
                column: pos.character + 1,
                symbolName: provInfo.importedName,
                snippet: `<${provInfo.importedName}>`,
                provenance: "provider-jsx",
              },
            });
          }
        }

        ts.forEachChild(node, walkExport);
      };

      walkExport(root);
    }
  }

  // Emit provider contexts in canonical order
  for (const stemKey of [...providerEvidenceMap.keys()].sort()) {
    const info = providerEvidenceMap.get(stemKey)!;
    const def = repoProviders.get(info.providerName);
    if (def) {
      info.evidence.push({
        filePath: def.filePath,
        line: def.line,
        column: 1,
        symbolName: info.providerName,
        snippet: `export ${info.providerName}`,
        provenance: "provider-jsx",
      });
    }
    info.evidence.sort(compareEvidence);
    contexts.push({
      key: `provider:${stemKey}`,
      label: `${info.providerName} (React Context)`,
      mechanism: "provider",
      options: [],
      apply: {
        mechanism: "provider",
        providerName: info.providerName,
        hookName: info.hookName,
        importPath: info.importPath,
        confidence: info.confidence,
      },
      evidence: info.evidence,
      runtimeEffectVerified: false,
      supportedByCurrentPreviewRenderer: false,
      note:
        info.confidence === "certain"
          ? "Selected export consumes a React Context provider. Static evidence alone cannot prove runtime context behavior without mounting the provider."
          : "Selected export invokes a context-like hook without a matching exported *Provider definition in the provided files (uncertain candidate).",
    });
  }

  // Final canonical sort of contexts and styleImports/missingStylesheets
  const mechanismOrder: Record<DiscoveredContextDescriptor["mechanism"], number> = {
    class: 0,
    "data-attribute": 1,
    attribute: 2,
    provider: 3,
  };
  contexts.sort(
    (a, b) =>
      mechanismOrder[a.mechanism] - mechanismOrder[b.mechanism] ||
      a.key.localeCompare(b.key),
  );
  styleImports.sort(
    (a, b) =>
      a.fromFile.localeCompare(b.fromFile) ||
      a.line - b.line ||
      a.specifier.localeCompare(b.specifier),
  );
  missingStylesheets.sort(
    (a, b) =>
      a.fromFile.localeCompare(b.fromFile) ||
      a.line - b.line ||
      a.expectedPath.localeCompare(b.expectedPath),
  );

  return { contexts, styleImports, missingStylesheets };
}
