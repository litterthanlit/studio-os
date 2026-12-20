// lib/components/live-component-preview.ts
// Isolated server-side live component preview bundler.
// Compiles ANY real React repository component (buttons, badges, segmented controls, cards, etc.)
// with its actual package dependencies, tsconfig path aliases, and CSS stylesheets via
// Tailwind v4 (@tailwindcss/postcss) + esbuild into a self-contained preview document supporting
// initial saved state on frame 1, honest mount error reporting, and live postMessage updates.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import { analyzeCssAndProviderContexts } from "./analyzer/css-context-analyzer";
import type {
  BindingScalarValue,
  RepoFileEntry,
} from "./live-component-types";

export type LiveComponentPreviewRequest = {
  files: readonly RepoFileEntry[];
  modulePath: string;
  exportName: string;
  /** Optional pinned local checkout root for real transitive imports, tsconfig paths, and CSS. */
  repoDir?: string;
  /** Optional package root relative to repoDir (e.g. "gallery" or "apps/v4"). */
  packageRoot?: string;
  /** Optional real node_modules directories (e.g. installed package deps) searched before fallback. */
  nodeModulesDirs?: readonly string[];
  initialProps?: Record<string, BindingScalarValue>;
  initialCssVars?: Record<string, string>;
  initialReducedMotion?: boolean;
  context?: Record<string, string>;
  stylePaths?: string[];
  childrenText?: string;
  /** Emit a reusable document with a separate JSON data slot for hosted previews. */
  reusableTemplate?: boolean;
};

export type LiveComponentPreviewResult =
  | {
      ok: true;
      html: string;
      compiledBytes: number;
      mountedExport: string;
      mountedModule: string;
    }
  | {
      ok: false;
      error: string;
    };

function normalizeRel(p: string): string {
  const clean = p.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("..")) {
    throw new Error(`Unsafe file path in preview bundle: ${p}`);
  }
  return clean;
}

/** Strips JSONC comments (respecting string literals) and trailing commas for tsconfig.json parsing. */
function parseJsonc(raw: string): Record<string, unknown> | null {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, "$1");
  try {
    const parsed = JSON.parse(withoutTrailingCommas);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type TsconfigAlias = {
  prefix: string;
  suffix: string;
  targets: string[];
  baseDirRel: string;
};

function loadTsconfigAliases(
  files: readonly RepoFileEntry[],
  repoDir?: string,
  packageRoot?: string,
): TsconfigAlias[] {
  const normPkg = packageRoot && packageRoot !== "." ? normalizeRel(packageRoot) : "";
  const candidateRelPaths = [
    ...(normPkg ? [`${normPkg}/tsconfig.json`] : []),
    "tsconfig.json",
  ];

  let rawText: string | null = null;
  let configDirRel = normPkg;

  for (const cand of candidateRelPaths) {
    const inFiles = files.find((f) => normalizeRel(f.path) === cand);
    if (inFiles) {
      rawText = inFiles.content;
      configDirRel = path.posix.dirname(cand) === "." ? "" : path.posix.dirname(cand);
      break;
    }
    if (repoDir) {
      const abs = path.join(repoDir, cand);
      if (existsSync(abs)) {
        rawText = readFileSync(abs, "utf8");
        configDirRel = path.posix.dirname(cand) === "." ? "" : path.posix.dirname(cand);
        break;
      }
    }
  }
  if (!rawText) return [];

  const parsed = parseJsonc(rawText);
  const compilerOptions =
    parsed && typeof parsed.compilerOptions === "object" && parsed.compilerOptions !== null
      ? (parsed.compilerOptions as Record<string, unknown>)
      : null;
  if (!compilerOptions) return [];

  const baseUrl = typeof compilerOptions.baseUrl === "string" ? compilerOptions.baseUrl : ".";
  const baseDirRel = path.posix
    .normalize(path.posix.join(configDirRel || ".", baseUrl))
    .replace(/^\.\/?/, "");
  const pathsObj =
    compilerOptions.paths && typeof compilerOptions.paths === "object"
      ? (compilerOptions.paths as Record<string, unknown>)
      : {};

  const aliases: TsconfigAlias[] = [];
  for (const [pattern, rawTargets] of Object.entries(pathsObj)) {
    if (!Array.isArray(rawTargets)) continue;
    const targets = rawTargets
      .filter((t): t is string => typeof t === "string")
      // Skip type-only @types overrides (e.g. "react": ["./node_modules/@types/react"])
      .filter((t) => !t.includes("node_modules/@types"));
    if (targets.length === 0) continue;

    const starIdx = pattern.indexOf("*");
    if (starIdx >= 0) {
      aliases.push({
        prefix: pattern.slice(0, starIdx),
        suffix: pattern.slice(starIdx + 1),
        targets,
        baseDirRel,
      });
    } else {
      aliases.push({
        prefix: pattern,
        suffix: "",
        targets,
        baseDirRel,
      });
    }
  }
  // Longer prefixes first so specific aliases match before broad `@/*`.
  aliases.sort((a, b) => b.prefix.length - a.prefix.length);
  return aliases;
}

/**
 * Statically inspects `vite.config.{ts,js,mjs}` for `define: { ... }` compile-time constants
 * (never executes repo config code) so Vite projects mount cleanly without ReferenceError.
 */
function loadViteDefines(
  files: readonly RepoFileEntry[],
  repoDir?: string,
  packageRoot?: string,
): Record<string, string> {
  const normPkg = packageRoot && packageRoot !== "." ? normalizeRel(packageRoot) : "";
  const candidates = [
    ...(normPkg
      ? [`${normPkg}/vite.config.ts`, `${normPkg}/vite.config.mts`, `${normPkg}/vite.config.js`, `${normPkg}/vite.config.mjs`]
      : []),
    "vite.config.ts",
    "vite.config.mts",
    "vite.config.js",
    "vite.config.mjs",
  ];
  let cfgText: string | null = null;
  for (const cand of candidates) {
    const fromFiles = files.find((f) => normalizeRel(f.path) === cand);
    if (fromFiles) {
      cfgText = fromFiles.content;
      break;
    }
    if (repoDir) {
      const abs = path.join(repoDir, cand);
      if (existsSync(abs)) {
        cfgText = readFileSync(abs, "utf8");
        break;
      }
    }
  }
  if (!cfgText) return {};

  // Read package.json version as a sensible static fallback for *_VERSION* constants.
  let pkgVersion = "0.0.0";
  const pkgPaths = [...(normPkg ? [`${normPkg}/package.json`] : []), "package.json"];
  for (const pp of pkgPaths) {
    const fromFiles = files.find((f) => normalizeRel(f.path) === pp);
    let raw = fromFiles ? fromFiles.content : null;
    if (raw === null && repoDir && existsSync(path.join(repoDir, pp))) {
      raw = readFileSync(path.join(repoDir, pp), "utf8");
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { version?: unknown };
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          pkgVersion = parsed.version.trim();
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  const defineMatch = /\bdefine\s*:\s*\{([\s\S]*?)\}/m.exec(cfgText);
  if (!defineMatch) return {};
  const defines: Record<string, string> = {};
  const entryRe = /^\s*([A-Za-z_$][A-Za-z0-9_$.]*|"[^"]+"|'[^']+')\s*:\s*([^,\n}]+)/gm;
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(defineMatch[1]!)) !== null) {
    const key = m[1]!.replace(/^['"]|['"]$/g, "");
    const rawVal = m[2]!.trim();
    if (!key || key === "process.env.NODE_ENV") continue;
    if (/^["'].*["']$/.test(rawVal) || /^(?:true|false|-?\d+(?:\.\d+)?)$/.test(rawVal)) {
      defines[key] = rawVal;
    } else if (/VERSION/i.test(key)) {
      defines[key] = JSON.stringify(pkgVersion);
    } else {
      defines[key] = JSON.stringify("preview");
    }
  }
  return defines;
}

const RESOLVE_EXTS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".json"];

function resolveFileCandidate(absCandidate: string): string | null {
  try {
    if (existsSync(/*turbopackIgnore: true*/ absCandidate) && statSync(/*turbopackIgnore: true*/ absCandidate).isFile()) {
      return absCandidate;
    }
  } catch {
    // ignore
  }
  for (const ext of RESOLVE_EXTS) {
    const withExt = `${absCandidate}${ext}`;
    if (existsSync(/*turbopackIgnore: true*/ withExt)) return withExt;
  }
  for (const ext of RESOLVE_EXTS) {
    const idxFile = path.join(absCandidate, `index${ext}`);
    if (existsSync(/*turbopackIgnore: true*/ idxFile)) return idxFile;
  }
  return null;
}

function createPreviewResolverPlugin(opts: {
  workDir: string;
  repoDir?: string;
  inlineFonts: ReturnType<typeof previewFonts>;
  nodePaths: readonly string[];
  aliases: readonly TsconfigAlias[];
}): esbuild.Plugin {
  const { workDir, repoDir, aliases } = opts;
  const resolvedRoots = (dirs: readonly string[]) => dirs
    .filter((dir) => existsSync(dir))
    .map((dir) => realpathSync(dir) + path.sep);
  const sourceRoots = resolvedRoots(repoDir ? [workDir, repoDir] : [workDir]);
  const styleRoots = [...sourceRoots, ...resolvedRoots(opts.nodePaths)];

  const tryRoots = (relPath: string): string | null => {
    const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const inWork = resolveFileCandidate(path.join(workDir, clean));
    if (inWork) return inWork;
    if (repoDir) {
      const inRepo = resolveFileCandidate(path.join(repoDir, clean));
      if (inRepo) return inRepo;
    }
    return null;
  };

  return {
    name: "studio-preview-resolver",
    setup(build) {
      // Global styles are handled by PostCSS. CSS Modules need esbuild's
      // normal resolution (including aliases) to generate their JS exports.
      build.onResolve({ filter: /\.css(?:\?.*)?$/ }, (args) => {
        if (/\.module\.css(?:\?.*)?$/.test(args.path) || args.importer.endsWith(".css")) return null;
        return { path: args.path, namespace: "studio-ignored-css" };
      });
      build.onLoad({ filter: /.*/, namespace: "studio-ignored-css" }, () => ({
        contents: "",
        loader: "js",
      }));
      build.onLoad({ filter: /\.css$/, namespace: "file" }, (args) => {
        const file = realpathSync(args.path);
        const root = styleRoots.find((dir) => file.startsWith(dir));
        if (!root) {
          return { errors: [{ text: "Stylesheet outside preview workspace." }] };
        }
        // CSS Modules go through esbuild instead of the global stylesheet pass.
        // An overlay in workDir uses the same relative path as the checkout.
        if (sourceRoots.includes(root)) {
          const css = readFileSync(/*turbopackIgnore: true*/ file, "utf8");
          if (/@font-face\b/i.test(css)) {
            return {
              contents: opts.inlineFonts(css, path.relative(root, file)),
              loader: file.endsWith(".module.css") ? "local-css" : "css",
              resolveDir: path.dirname(file),
            };
          }
        }
        return null;
      });

      // 1. Resolve tsconfig path aliases (e.g. `@/*`, `@/app/(create)/*`) against workDir then repoDir.
      if (aliases.length > 0) {
        build.onResolve({ filter: /^[^.]/ }, (args) => {
          for (const alias of aliases) {
            const hasWildcard = alias.targets.some((t) => t.includes("*"));
            if (hasWildcard) {
              if (!args.path.startsWith(alias.prefix) || !args.path.endsWith(alias.suffix)) continue;
              const mid = args.path.slice(
                alias.prefix.length,
                alias.suffix.length > 0 ? args.path.length - alias.suffix.length : undefined,
              );
              for (const target of alias.targets) {
                const replaced = target.replace("*", mid);
                const rel = path.posix
                  .normalize(path.posix.join(alias.baseDirRel || ".", replaced))
                  .replace(/^\.\/?/, "");
                const found = tryRoots(rel);
                if (found) return { path: found };
              }
            } else if (args.path === alias.prefix) {
              for (const target of alias.targets) {
                const rel = path.posix
                  .normalize(path.posix.join(alias.baseDirRel || ".", target))
                  .replace(/^\.\/?/, "");
                const found = tryRoots(rel);
                if (found) return { path: found };
              }
            }
          }
          return null;
        });
      }

      // 2. Resolve relative imports across workDir -> repoDir so partial file overrides still reach real checkout files.
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.resolveDir) return null;
        const localHit = resolveFileCandidate(path.resolve(args.resolveDir, args.path));
        if (localHit) return { path: localHit };

        if (repoDir) {
          // Map workDir relative location back into repoDir
          const relFromWork = path.relative(workDir, args.resolveDir);
          if (!relFromWork.startsWith("..") && !path.isAbsolute(relFromWork)) {
            const repoResolveDir = path.join(repoDir, relFromWork);
            const repoHit = resolveFileCandidate(path.resolve(repoResolveDir, args.path));
            if (repoHit) return { path: repoHit };
          }
        }
        return null;
      });
    },
  };
}

// The isolated iframe allows data fonts only. Resolve each face relative to
// its own stylesheet before imports are flattened, even for nested imports.
// Keep room for the JS bundle in the worker's 3 MiB document budget.
function previewFonts(repoDir: string | undefined) {
  const root = repoDir ? realpathSync(/*turbopackIgnore: true*/ repoDir) : null;
  let bytesLeft = 512 * 1024;
  function resolveSource(source: string, cssPath: string): string | null {
    if (/^local\(|^url\(\s*["']?data:/i.test(source)) return source;
    const url = /^url\(\s*(["']?)([^"')?#]+\.woff2?)(?:[?#][^"')]*?)?\1\s*\)/i.exec(source);
    if (!root || !url || /^(?:\/|[a-z]+:)|\\/i.test(url[2])) return null;
    const file = path.resolve(root, path.dirname(cssPath), url[2]);
    if (!file.startsWith(root + path.sep)) return null;
    try {
      const real = realpathSync(/*turbopackIgnore: true*/ file);
      if (!real.startsWith(root + path.sep)) return null;
      const info = statSync(/*turbopackIgnore: true*/ real);
      if (!info.isFile() || info.size < 44 || info.size > bytesLeft) return null;
      const bytes = readFileSync(/*turbopackIgnore: true*/ real);
      const woff2 = /\.woff2$/i.test(file);
      if (bytes.toString("ascii", 0, 4) !== (woff2 ? "wOF2" : "wOFF") ||
          bytes.readUInt32BE(8) !== bytes.length) return null;
      bytesLeft -= bytes.length;
      return 'url("data:font/' + (woff2 ? "woff2" : "woff") + ';base64,' +
        bytes.toString("base64") + '")' + source.slice(url[0].length);
    } catch {
      // Missing optional assets should fall through to the next font source.
      return null;
    }
  }
  return (css: string, cssPath: string) => {
    if (!/@font-face\b/i.test(css)) return css;
    const sheet = postcss.parse(css);
    sheet.walkAtRules(/^font-face$/i, (face) => {
      face.walkDecls(/^src$/i, (decl) => {
        const sources = postcss.list.comma(decl.value)
          .map((source) => resolveSource(source, cssPath)).filter(Boolean);
        if (sources.length) decl.value = sources.join(", ");
        else decl.remove();
      });
    });
    return sheet.toString();
  };
}

function inlineRelativeCssImports(
  cssContent: string,
  cssRelPath: string,
  files: readonly RepoFileEntry[],
  repoDir: string | undefined,
  visited: Set<string>,
  inlineFonts: ReturnType<typeof previewFonts>,
): string {
  const normSelf = normalizeRel(cssRelPath);
  if (visited.has(normSelf) || normSelf.endsWith(".module.css")) return "";
  visited.add(normSelf);
  const baseDir = path.posix.dirname(normSelf) === "." ? "" : path.posix.dirname(normSelf);

  const sanitized = inlineFonts(cssContent, normSelf)
    .replace(/@import\s+["']tailwindcss["']\s*;/g, "/* tailwindcss provided by preview host */")
    .replace(/@import\s+["']tw-animate-css["']\s*;/g, "/* tw-animate-css omitted */")
    .replace(/@import\s+["']shadcn\/tailwind\.css["']\s*;/g, "/* shadcn/tailwind.css omitted */")
    .replace(/@plugin\s+["'][^"']+["']\s*;/g, "/* external plugin omitted */");

  return sanitized.replace(
    /@import\s+(?:url\(\s*)?["'](\.[^"']+)["']\s*\)?\s*;/g,
    (_full, relTarget: string) => {
      const joined = path.posix
        .normalize(path.posix.join(baseDir || ".", relTarget))
        .replace(/^\.\/?/, "");
      if (joined.startsWith("..")) return `/* skipped out-of-tree css import ${relTarget} */`;
      const fromFiles = files.find((f) => normalizeRel(f.path) === joined);
      let nestedContent: string | null = fromFiles ? fromFiles.content : null;
      if (nestedContent === null && repoDir) {
        const abs = path.join(repoDir, joined);
        if (existsSync(abs)) {
          nestedContent = readFileSync(abs, "utf8");
        }
      }
      if (nestedContent === null) {
        return `/* unresolved relative css import ${relTarget} */`;
      }
      return `/* inlined ${joined} */\n${inlineRelativeCssImports(nestedContent, joined, files, repoDir, visited, inlineFonts)}`;
    },
  );
}

/**
 * Builds an isolated, self-contained HTML document mounting the ACTUAL React component
 * (`exportName` from `modulePath`) with its real package dependencies, tsconfig path aliases,
 * CSS tokens, and Tailwind v4 rules.
 *
 * Frame 1 applies `initialProps`, `initialCssVars`, and `initialReducedMotion` before posting
 * `STUDIO_LIVE_PREVIEW_READY`. If the component throws during render/mount, posts
 * `STUDIO_LIVE_PREVIEW_ERROR` and does NOT falsely claim ready.
 *
 * Supports live `postMessage` updates from the parent Studio inspector:
 * `{ type: "STUDIO_LIVE_PREVIEW_UPDATE", cssVars, props, reducedMotion, context }`
 */
export async function buildLiveComponentPreviewDocument(
  req: LiveComponentPreviewRequest,
): Promise<LiveComponentPreviewResult> {
  const workDir = mkdtempSync(path.join(tmpdir(), "studio-live-preview-"));
  const repoRoot = process.cwd();
  try {
    const normModule = normalizeRel(req.modulePath);
    const normPkg = req.packageRoot && req.packageRoot !== "." ? normalizeRel(req.packageRoot) : "";
    const writtenCssPaths: string[] = [];

    for (const file of req.files) {
      const rel = normalizeRel(file.path);
      const dest = path.join(workDir, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.content, "utf8");
      if (rel.endsWith(".css")) {
        writtenCssPaths.push(rel);
      }
    }

    // Collect CSS files from req.files or req.repoDir (when stylePaths specify pinned checkout CSS).
    const requestedCssPaths =
      req.stylePaths && req.stylePaths.length > 0
        ? req.stylePaths.map(normalizeRel)
        : writtenCssPaths;

    const globalStyles: RepoFileEntry[] = [];
    const visitedCss = new Set<string>();
    const inlineFonts = previewFonts(req.repoDir);
    for (const cssPath of requestedCssPaths) {
      // Only imported modules belong in the preview, and never as globals.
      if (cssPath.endsWith(".module.css")) continue;
      const fromFiles = req.files.find((f) => normalizeRel(f.path) === cssPath);
      let cssContent: string | null = fromFiles ? fromFiles.content : null;
      if (cssContent === null && req.repoDir) {
        const abs = path.join(req.repoDir, cssPath);
        if (existsSync(abs)) {
          cssContent = readFileSync(abs, "utf8");
        }
      }
      if (cssContent !== null) {
        const inlined = inlineRelativeCssImports(
          cssContent,
          cssPath,
          req.files,
          req.repoDir,
          visitedCss,
          inlineFonts,
        );
        globalStyles.push({ path: cssPath, content: inlined });
      }
    }

    if (req.reusableTemplate && globalStyles.some(({ content }) => /@(config|plugin)\b/i.test(content))) {
      return { ok: false, error: "Executable stylesheet directives are unsupported in isolated previews." };
    }
    const { contexts } = analyzeCssAndProviderContexts({ files: globalStyles });
    const contextRules = contexts.map(({ key, apply }) => [key, apply]);

    const initialCssVars = req.initialCssVars ?? {};
    const initialCssVarRules = Object.entries(initialCssVars)
      .filter(([k]) => k.startsWith("--"))
      .map(([k, v]) => `  ${k}: ${v};`)
      .join("\n");

    const mountEntryPath = path.join(workDir, "__studio_preview_entry.tsx");
    const relImport = `./${normModule.replace(/\.(?:tsx|ts|jsx|js)$/, "")}`;

    // Load before the target module so even module-level reads see the
    // requested context. Only the analyzer's application rules enter the frame.
    const stateSource = `
export const initialState = ${req.reusableTemplate
  ? 'JSON.parse(document.getElementById("studio-preview-state")!.textContent || "{}")'
  : JSON.stringify({
      context: req.context,
      initialProps: req.initialProps,
      initialCssVars,
      initialReducedMotion: req.initialReducedMotion,
      childrenText: req.childrenText,
    })};
const rules = new Map(${JSON.stringify(contextRules)});
const appliedClasses = new Set<string>();
const appliedAttributes = new Set<string>();

export function applyContext(context: Record<string, string>) {
  const root = document.documentElement;
  for (const name of appliedClasses) root.classList.remove(name);
  for (const name of appliedAttributes) root.removeAttribute(name);
  appliedClasses.clear();
  appliedAttributes.clear();

  const mountAttrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(context)) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) || typeof value !== "string" ||
        !/^[a-zA-Z0-9_.-]{1,120}$/.test(value)) continue;
    const rule = rules.get(key);
    if (rule?.mechanism === "class") {
      const name = rule.valueToClass[value];
      if (typeof name === "string" && !root.classList.contains(name)) {
        root.classList.add(name);
        appliedClasses.add(name);
      }
      continue;
    }
    // Keep legacy data attributes for contexts with no CSS descriptor.
    const name = rule?.attributeName ?? "data-" + key;
    const attr = rule ? rule.valueToAttribute[value] : value;
    if (typeof attr !== "string" || /^data-studio-/i.test(name)) continue;
    root.setAttribute(name, attr);
    appliedAttributes.add(name);
    if (name.startsWith("data-")) mountAttrs[name] = attr;
  }
  return mountAttrs;
}

export const INITIAL_CONTEXT = applyContext(initialState.context ?? {});
if (initialState.initialReducedMotion) document.documentElement.dataset.studioReducedMotion = "true";
`;
    writeFileSync(path.join(workDir, "__studio_preview_state.ts"), stateSource, "utf8");

    const mountSource = `
import { initialState, INITIAL_CONTEXT, applyContext } from "./__studio_preview_state.ts";
import React, { Component, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as TargetMod from ${JSON.stringify(relImport)};

const MODULE_PATH = ${JSON.stringify(normModule)};
const EXPORT_NAME = ${JSON.stringify(req.exportName)};
const DEFAULT_KEY = "default";
const modRecord = TargetMod as Record<string, unknown>;
const TargetComponent = (modRecord[EXPORT_NAME] ?? modRecord[DEFAULT_KEY]) as
  | React.ComponentType<Record<string, unknown>>
  | undefined;

const INITIAL_PROPS: Record<string, unknown> = initialState.initialProps ?? {};
const INITIAL_CSS_VARS: Record<string, string> = initialState.initialCssVars ?? {};
const INITIAL_REDUCED_MOTION = Boolean(initialState.initialReducedMotion);
const HAS_DEFAULT_CHILDREN = initialState.childrenText !== "";
const DEFAULT_CHILDREN = initialState.childrenText ?? ${JSON.stringify(req.exportName)};

function applyCssVars(vars: Record<string, string>) {
  for (const [k, v] of Object.entries(vars)) {
    if (typeof k === "string" && k.startsWith("--") && typeof v === "string") {
      document.documentElement.style.setProperty(k, v);
    }
  }
}

// Apply initial CSS vars synchronously before first paint.
applyCssVars(INITIAL_CSS_VARS);

function reportPreviewError(message: string) {
  window.parent?.postMessage(
    {
      type: "STUDIO_LIVE_PREVIEW_ERROR",
      exportName: EXPORT_NAME,
      modulePath: MODULE_PATH,
      error: message,
    },
    "*",
  );
}

window.addEventListener("error", (event) => {
  reportPreviewError(event.message || String(event.error || "Preview runtime error"));
});

window.addEventListener("unhandledrejection", (event) => {
  reportPreviewError(String(event.reason || "Unhandled preview rejection"));
});

type BoundaryProps = {
  children: React.ReactNode;
  onError: (message: string) => void;
};

type BoundaryState = {
  errorMessage: string | null;
};

class PreviewErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { errorMessage: null };
  }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    const message = error instanceof Error ? error.message : String(error || "Render error");
    return { errorMessage: message };
  }

  componentDidCatch(error: unknown) {
    const message = error instanceof Error ? error.message : String(error || "Render error");
    this.props.onError(message);
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div
          data-studio-preview-error="true"
          style={{
            padding: 16,
            borderRadius: 10,
            border: "1px solid rgba(220, 38, 38, 0.35)",
            background: "rgba(254, 242, 242, 0.9)",
            color: "#991b1b",
            fontFamily: "system-ui, sans-serif",
            fontSize: 12,
            maxWidth: 420,
          }}
        >
          <strong>Preview mount failed ({EXPORT_NAME})</strong>
          <div style={{ marginTop: 4 }}>{this.state.errorMessage}</div>
        </div>
      );
    }
    return this.props.children;
  }
}

function ReadyNotifier({
  appliedProps,
  appliedCssVars,
}: {
  appliedProps: Record<string, unknown>;
  appliedCssVars: Record<string, string>;
}) {
  useEffect(() => {
    window.parent?.postMessage(
      {
        type: "STUDIO_LIVE_PREVIEW_READY",
        exportName: EXPORT_NAME,
        modulePath: MODULE_PATH,
        appliedProps,
        appliedCssVars,
      },
      "*",
    );
  }, []);
  return null;
}

function MissingExportNotice({ message }: { message: string }) {
  useEffect(() => {
    reportPreviewError(message);
  }, [message]);
  return <div data-studio-preview-error="true">{message}</div>;
}

function PreviewHost() {
  const [liveContext, setLiveContext] = useState(INITIAL_CONTEXT);
  const [liveProps, setLiveProps] = useState<Record<string, unknown>>(INITIAL_PROPS);
  const [liveCssVars, setLiveCssVars] = useState<Record<string, string>>(INITIAL_CSS_VARS);
  const [reducedMotion, setReducedMotion] = useState<boolean>(INITIAL_REDUCED_MOTION);
  const [mountError, setMountError] = useState<string | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.type !== "STUDIO_LIVE_PREVIEW_UPDATE") return;
      if (msg.context && typeof msg.context === "object" && !Array.isArray(msg.context)) {
        setLiveContext(applyContext(msg.context));
      }
      if (msg.cssVars && typeof msg.cssVars === "object") {
        const cleanVars: Record<string, string> = {};
        for (const [k, v] of Object.entries(msg.cssVars)) {
          if (typeof k === "string" && k.startsWith("--") && typeof v === "string") {
            cleanVars[k] = v;
          }
        }
        setLiveCssVars((prev) => {
          for (const prevKey of Object.keys(prev)) {
            if (!(prevKey in cleanVars)) {
              document.documentElement.style.removeProperty(prevKey);
            }
          }
          applyCssVars(cleanVars);
          return cleanVars;
        });
      }
      if (msg.props && typeof msg.props === "object") {
        setLiveProps({ ...msg.props });
      }
      if (typeof msg.reducedMotion === "boolean") {
        setReducedMotion(msg.reducedMotion);
        document.documentElement.dataset.studioReducedMotion = msg.reducedMotion ? "true" : "false";
      }
      window.parent?.postMessage(
        {
          type: "STUDIO_LIVE_PREVIEW_APPLIED",
          exportName: EXPORT_NAME,
          modulePath: MODULE_PATH,
        },
        "*",
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!TargetComponent) {
    return <MissingExportNotice message={"Export " + EXPORT_NAME + " not found in " + MODULE_PATH} />;
  }

  const resolvedChildren =
    liveProps.children !== undefined
      ? liveProps.children
      : HAS_DEFAULT_CHILDREN
        ? DEFAULT_CHILDREN
        : undefined;
  const propsWithoutChildren: Record<string, unknown> = { ...liveProps };
  delete propsWithoutChildren.children;

  return (
    <div
      data-studio-live-mount={mountError ? "false" : "true"}
      data-studio-reduced-motion={reducedMotion ? "true" : "false"}
      {...liveContext}
      style={{ ...liveCssVars, minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, boxSizing: "border-box" }}
    >
      <PreviewErrorBoundary
        onError={(err) => {
          setMountError(err);
          reportPreviewError(err);
        }}
      >
        {resolvedChildren !== undefined ? (
          <TargetComponent {...propsWithoutChildren}>{resolvedChildren as React.ReactNode}</TargetComponent>
        ) : (
          <TargetComponent {...propsWithoutChildren} />
        )}
        <ReadyNotifier appliedProps={liveProps} appliedCssVars={liveCssVars} />
      </PreviewErrorBoundary>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PreviewHost />);
`;
    writeFileSync(mountEntryPath, mountSource, "utf8");

    const aliases = loadTsconfigAliases(req.files, req.repoDir, req.packageRoot);
    const viteDefines = loadViteDefines(req.files, req.repoDir, req.packageRoot);

    const nodePaths: string[] = [];
    for (const dir of req.nodeModulesDirs ?? []) {
      if (dir && existsSync(dir) && !nodePaths.includes(dir)) {
        nodePaths.push(dir);
      }
    }
    if (req.repoDir) {
      const pkgNm = normPkg ? path.join(req.repoDir, normPkg, "node_modules") : "";
      if (pkgNm && existsSync(pkgNm) && !nodePaths.includes(pkgNm)) {
        nodePaths.push(pkgNm);
      }
      const rootNm = path.join(req.repoDir, "node_modules");
      if (existsSync(rootNm) && !nodePaths.includes(rootNm)) {
        nodePaths.push(rootNm);
      }
    }
    const studioNm = path.join(repoRoot, "node_modules");
    if (!nodePaths.includes(studioNm)) {
      nodePaths.push(studioNm);
    }

    const jsBuild = await esbuild.build({
      entryPoints: [mountEntryPath],
      outfile: path.join(workDir, "__studio_preview_bundle.js"),
      metafile: true,
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      nodePaths,
      plugins: [
        createPreviewResolverPlugin({
          workDir,
          repoDir: req.repoDir,
          inlineFonts,
          nodePaths,
          aliases,
        }),
      ],
      define: {
        ...viteDefines,
        "import.meta.env": JSON.stringify({
          BASE_URL: "./",
          MODE: "production",
          DEV: false,
          PROD: true,
        }),
        "process.env.NODE_ENV": '"production"',
      },
      loader: {
        ".module.css": "local-css",
        ".tsx": "tsx",
        ".ts": "ts",
        ".jsx": "jsx",
        ".js": "js",
      },
    });

    const tailwindSources: string[] = [`@source ".";`];
    if (req.repoDir) {
      const root = realpathSync(req.repoDir);
      const sources = new Set<string>();
      for (const input of Object.keys(jsBuild.metafile.inputs)) {
        const abs = path.resolve(input);
        if (!/\.[cm]?[jt]sx?$/.test(input) || !existsSync(abs)) continue;
        const file = realpathSync(abs);
        const rel = path.relative(root, file).split(path.sep).join("/");
        if (path.isAbsolute(rel) || rel.startsWith("../") || rel.split("/").includes("node_modules")) continue;
        if (/^[A-Za-z0-9_@./ -]+$/.test(file)) sources.add(file);
      }
      for (const file of [...sources].sort()) {
        tailwindSources.push(`@source ${JSON.stringify(file)};`);
      }
    }

    // esbuild has already scoped module selectors. Only send modules using
    // @apply through the existing Tailwind pass, which also emits theme vars.
    const moduleCss = jsBuild.outputFiles.find((file) => file.path.endsWith(".css"))?.text;
    let tailwindModuleCss = "";
    if (moduleCss?.includes("@apply")) {
      const modules = postcss.parse(moduleCss);
      modules.walkAtRules((rule) => {
        if (rule.name === "reference" && /^(?:"tailwindcss"|'tailwindcss')$/.test(rule.params)) {
          rule.remove(); // The preview already supplies this reference.
        } else if (/^(import|reference|source|plugin|config|theme|tailwind|utility|custom-variant)$/i.test(rule.name)) {
          throw new Error("Unsupported stylesheet directive in CSS Module.");
        }
      });
      tailwindModuleCss = modules.toString();
    }

    const entryCss = [
      `@import "${path.join(repoRoot, "node_modules/tailwindcss/index.css")}";`,
      ...tailwindSources,
      `@custom-variant data-loading (&[data-loading]);`,
      ...globalStyles.map((file) => `/* ${file.path} */\n${file.content}`),
      ...(initialCssVarRules ? [`:root {\n${initialCssVarRules}\n}`] : []),
      `html[data-studio-reduced-motion="true"] * { transition-duration: 0ms !important; animation-duration: 0ms !important; }`,
      `html[data-studio-reduced-motion="true"], [data-studio-live-mount][data-studio-reduced-motion="true"] { --press-scale: 1 !important; --press-depth: 0px !important; }`,
      ...(tailwindModuleCss ? [tailwindModuleCss] : []),
    ].join("\n");

    const cssEntryPath = path.join(workDir, "__studio_preview.css");
    writeFileSync(cssEntryPath, entryCss, "utf8");

    const cssResult = await postcss([tailwindcss({ base: workDir })]).process(entryCss, {
      from: cssEntryPath,
    });

    const jsBundle = jsBuild.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
    const html = `<!doctype html>
<html lang="en" >
  <head>
    <meta charset="utf-8" />
    ${req.reusableTemplate ? '<script type="application/json" id="studio-preview-state">{}</script>' : ""}
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <style>${cssResult.css}</style>
    ${moduleCss && !tailwindModuleCss ? `<style>${moduleCss}</style>` : ""}
  </head>
  <body style="margin:0;background:transparent;">
    <div id="root"></div>
    <script>${jsBundle}</script>
  </body>
</html>`;

    return {
      ok: true,
      html,
      compiledBytes: Buffer.byteLength(html, "utf8"),
      mountedExport: req.exportName,
      mountedModule: normModule,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to build live component preview",
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
