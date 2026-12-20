import ts from "typescript";
import type { RepoFileEntry } from "../live-component-types";
import { posixDirname, posixJoin, posixNormalize } from "./posix-path";
import type { MissingSourceFile } from "./types";

const VIRTUAL_ROOT = "/repo";
const VIRTUAL_TYPES_ROOT = "/__studio_types__";

/**
 * Minimal ambient type declarations embedded in memory so TypeScript can resolve
 * React, CVA, and standard ES utility types inside a repository-confined virtual
 * host WITHOUT touching host node_modules or executing repository code/plugins.
 */
const BUILTIN_LIB_DTS = `
declare type Partial<T> = { [P in keyof T]?: T[P] };
declare type Required<T> = { [P in keyof T]-?: T[P] };
declare type Readonly<T> = { readonly [P in keyof T]: T[P] };
declare type Pick<T, K extends keyof T> = { [P in K]: T[P] };
declare type Record<K extends keyof any, T> = { [P in K]: T };
declare type Exclude<T, U> = T extends U ? never : T;
declare type Extract<T, U> = T extends U ? T : never;
declare type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
declare type NonNullable<T> = T & {};
declare type Parameters<T extends (...args: any) => any> = T extends (...args: infer P) => any ? P : never;
declare type ReturnType<T extends (...args: any) => any> = T extends (...args: any) => infer R ? R : any;
interface Array<T> { length: number; [n: number]: T; }
interface ReadonlyArray<T> { readonly length: number; readonly [n: number]: T; }
interface Function {}
interface Object {}
interface String {}
interface Number {}
interface Boolean {}
interface RegExp {}
interface Promise<T> {}
interface Map<K, V> {}
interface Set<T> {}
interface HTMLElement {}
interface HTMLButtonElement extends HTMLElement {}
interface HTMLSpanElement extends HTMLElement {}
interface HTMLDivElement extends HTMLElement {}
interface HTMLInputElement extends HTMLElement {}
interface HTMLAnchorElement extends HTMLElement {}
interface SVGSVGElement extends HTMLElement {}
interface Event {}
interface MouseEvent extends Event {}
interface KeyboardEvent extends Event {}
interface FocusEvent extends Event {}
`;

const BUILTIN_REACT_DTS = `
declare namespace React {
  type Key = string | number | bigint;
  type ReactNode = string | number | boolean | null | undefined | ReactElement | Iterable<ReactNode>;
  interface ReactElement<P = any, T = any> { type: T; props: P; key: string | null; }
  type CSSProperties = { [key: string]: string | number | undefined };
  type RefObject<T> = { readonly current: T | null };
  type RefCallback<T> = (instance: T | null) => void;
  type Ref<T> = RefCallback<T> | RefObject<T> | null | undefined;
  type ForwardedRef<T> = Ref<T>;
  interface Attributes { key?: Key | null; }
  interface RefAttributes<T> extends Attributes { ref?: Ref<T>; }
  interface DOMAttributes<T = HTMLElement> {
    children?: ReactNode;
    onClick?: (event: MouseEvent) => void;
    onChange?: (event: Event) => void;
    onFocus?: (event: FocusEvent) => void;
    onBlur?: (event: FocusEvent) => void;
    onKeyDown?: (event: KeyboardEvent) => void;
    onMouseEnter?: (event: MouseEvent) => void;
    onMouseLeave?: (event: MouseEvent) => void;
  }
  interface HTMLAttributes<T = HTMLElement> extends DOMAttributes<T> {
    id?: string;
    className?: string;
    style?: CSSProperties;
    title?: string;
    role?: string;
    tabIndex?: number;
    hidden?: boolean;
    dir?: "ltr" | "rtl" | "auto";
    "aria-label"?: string;
    "aria-disabled"?: boolean | "true" | "false";
    "aria-busy"?: boolean | "true" | "false";
  }
  interface ButtonHTMLAttributes<T = HTMLButtonElement> extends HTMLAttributes<T> {
    disabled?: boolean;
    type?: "submit" | "reset" | "button";
    name?: string;
    value?: string | ReadonlyArray<string> | number;
    form?: string;
  }
  interface InputHTMLAttributes<T = HTMLInputElement> extends HTMLAttributes<T> {
    disabled?: boolean;
    type?: string;
    value?: string | ReadonlyArray<string> | number;
    placeholder?: string;
    readOnly?: boolean;
    required?: boolean;
  }
  interface AnchorHTMLAttributes<T = HTMLAnchorElement> extends HTMLAttributes<T> {
    href?: string;
    target?: string;
    rel?: string;
  }
  interface IntrinsicElements {
    button: ButtonHTMLAttributes<HTMLButtonElement> & RefAttributes<HTMLButtonElement>;
    span: HTMLAttributes<HTMLSpanElement> & RefAttributes<HTMLSpanElement>;
    div: HTMLAttributes<HTMLDivElement> & RefAttributes<HTMLDivElement>;
    section: HTMLAttributes<HTMLElement> & RefAttributes<HTMLElement>;
    a: AnchorHTMLAttributes<HTMLAnchorElement> & RefAttributes<HTMLAnchorElement>;
    input: InputHTMLAttributes<HTMLInputElement> & RefAttributes<HTMLInputElement>;
    [elemName: string]: HTMLAttributes<HTMLElement> & RefAttributes<HTMLElement>;
  }
  type ComponentProps<T extends keyof IntrinsicElements | JSXElementConstructor<any>> =
    T extends JSXElementConstructor<infer P>
      ? P
      : T extends keyof IntrinsicElements
        ? IntrinsicElements[T]
        : {};
  type ComponentPropsWithoutRef<T extends keyof IntrinsicElements | JSXElementConstructor<any>> =
    Omit<ComponentProps<T>, "ref">;
  type ComponentPropsWithRef<T extends keyof IntrinsicElements | JSXElementConstructor<any>> =
    ComponentProps<T>;
  type JSXElementConstructor<P> = ((props: P) => ReactNode) | (new (props: P) => { props: P });
  type FunctionComponent<P = {}> = (props: P) => ReactNode;
  type FC<P = {}> = FunctionComponent<P>;
  interface ForwardRefExoticComponent<P> extends FunctionComponent<P> {
    $$typeof?: symbol;
    displayName?: string;
  }
  interface NamedExoticComponent<P = {}> extends FunctionComponent<P> {
    $$typeof?: symbol;
    displayName?: string;
  }
  type PropsWithoutRef<P> = P extends any ? ("ref" extends keyof P ? Omit<P, "ref"> : P) : P;
  type ForwardRefRenderFunction<T, P = {}> = (props: P, ref: ForwardedRef<T>) => ReactNode;
  function forwardRef<T, P = {}>(
    render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>,
  ): ForwardRefExoticComponent<PropsWithoutRef<P> & RefAttributes<T>>;
  function memo<P extends object>(
    Component: FunctionComponent<P>,
  ): NamedExoticComponent<P>;
  function createContext<T>(defaultValue: T): any;
  function useContext<T>(context: any): T;
  function useState<T>(initial: T | (() => T)): [T, (v: T | ((prev: T) => T)) => void];
  function useEffect(effect: () => void | (() => void), deps?: readonly any[]): void;
  function useMemo<T>(factory: () => T, deps?: readonly any[]): T;
  function useCallback<T extends Function>(callback: T, deps?: readonly any[]): T;
  function useRef<T>(initial: T): { current: T };
  function useId(): string;
}
declare module "react" {
  export = React;
  export as namespace React;
}
declare namespace JSX {
  type Element = React.ReactElement<any, any>;
  interface IntrinsicElements extends React.IntrinsicElements {}
}
`;

const BUILTIN_CVA_DTS = `
declare module "class-variance-authority" {
  type StringToBoolean<T> = T extends "true" | "false" ? boolean : T;
  type ConfigSchema = Record<string, Record<string, any>>;
  type ConfigVariants<T extends ConfigSchema> = {
    [Variant in keyof T]?: StringToBoolean<keyof T[Variant]> | null | undefined;
  };
  type Config<T> = T extends ConfigSchema
    ? {
        variants?: T;
        defaultVariants?: ConfigVariants<T>;
        compoundVariants?: Array<ConfigVariants<T> & { class?: any; className?: any }>;
      }
    : never;
  type Props<T> = T extends ConfigSchema
    ? ConfigVariants<T> & { class?: any; className?: any }
    : { class?: any; className?: any };
  export function cva<T>(base?: any, config?: Config<T>): (props?: Props<T>) => string;
  export type VariantProps<Component extends (...args: any) => any> = Omit<
    NonNullable<Parameters<Component>[0]>,
    "class" | "className"
  >;
}
`;

const TS_EXTENSIONS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * Normalizes a repository-relative path and guarantees it cannot escape `/repo`.
 * Rejects `..`, NUL bytes, drive letters, and leading slashes.
 */
export function sanitizeRepoRelPath(raw: string): string | null {
  if (!raw || raw.includes("\0") || /^[A-Za-z]:/.test(raw)) return null;
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const normalized = posixNormalize(cleaned);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    return null;
  }
  return normalized;
}

export function toVirtualPath(relPath: string): string {
  const safe = sanitizeRepoRelPath(relPath);
  if (!safe) {
    throw new Error(`PATH_OUTSIDE_REPO: Unsafe repository path "${relPath}"`);
  }
  return `${VIRTUAL_ROOT}/${safe}`;
}

export function fromVirtualPath(virtualPath: string): string | null {
  const norm = posixNormalize(virtualPath.replace(/\\/g, "/"));
  if (!norm.startsWith(`${VIRTUAL_ROOT}/`)) return null;
  return norm.slice(VIRTUAL_ROOT.length + 1);
}

/** Strips JSONC comments and trailing commas without executing anything. */
function parseJsoncReadOnly(raw: string): Record<string, unknown> | null {
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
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
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  const noTrailingCommas = out.replace(/,\s*([}\]])/g, "$1");
  try {
    const parsed = JSON.parse(noTrailingCommas);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type TsPathRule = {
  baseDir: string;
  patternPrefix: string;
  patternSuffix: string;
  hasWildcard: boolean;
  targets: string[];
};

export type VirtualRepoWorkspace = {
  filesByVirtualPath: Map<string, string>;
  filesByRelPath: Map<string, string>;
  pathRules: TsPathRule[];
  missingFiles: MissingSourceFile[];
  rejectedPaths: string[];
  resolveModuleSpecifier: (
    specifier: string,
    fromRelPath: string,
  ) => { resolvedRelPath?: string; candidates: string[]; isExternal: boolean };
  createCompilerHost: () => ts.CompilerHost;
};

function extractTsPathRules(
  filesByRelPath: Map<string, string>,
  packageRoot: string,
): TsPathRule[] {
  const candidates: string[] = [];
  const normPkg = sanitizeRepoRelPath(packageRoot) ?? "";
  if (normPkg) candidates.push(`${normPkg}/tsconfig.json`);
  candidates.push("tsconfig.json");
  // Deterministic ordering for nested tsconfig files
  const nested = [...filesByRelPath.keys()]
    .filter((rel) => rel.endsWith("/tsconfig.json") && !candidates.includes(rel))
    .sort();
  candidates.push(...nested);

  const rules: TsPathRule[] = [];
  for (const tsconfigPath of candidates) {
    const raw = filesByRelPath.get(tsconfigPath);
    if (!raw) continue;
    const parsed = parseJsoncReadOnly(raw);
    const co = parsed?.compilerOptions as Record<string, unknown> | undefined;
    if (!co || typeof co !== "object") continue;

    const configDir = posixDirname(tsconfigPath);
    const baseUrlRaw = typeof co.baseUrl === "string" ? co.baseUrl : ".";
    const resolvedBase = posixNormalize(
      configDir === "." ? baseUrlRaw : posixJoin(configDir, baseUrlRaw),
    );
    if (resolvedBase.startsWith("..")) continue;
    const baseDir = resolvedBase === "." ? "" : resolvedBase;

    const pathsObj = co.paths as Record<string, unknown> | undefined;
    if (!pathsObj || typeof pathsObj !== "object") continue;
    for (const pattern of Object.keys(pathsObj).sort()) {
      const rawTargets = pathsObj[pattern];
      if (!Array.isArray(rawTargets)) continue;
      const targets = rawTargets.filter((t): t is string => typeof t === "string");
      if (!targets.length) continue;
      const starIdx = pattern.indexOf("*");
      rules.push({
        baseDir,
        patternPrefix: starIdx >= 0 ? pattern.slice(0, starIdx) : pattern,
        patternSuffix: starIdx >= 0 ? pattern.slice(starIdx + 1) : "",
        hasWildcard: starIdx >= 0,
        targets,
      });
    }
  }
  return rules;
}

/**
 * Creates a strictly repository-confined, read-only virtual filesystem and TypeScript
 * `CompilerHost`. Never reads from host disk, never imports `node:path`, and never
 * executes repository code. Canonicalizes file insertion order for determinism.
 */
export function createVirtualRepoWorkspace(input: {
  files: readonly RepoFileEntry[];
  packageRoot?: string;
}): VirtualRepoWorkspace {
  const filesByRelPath = new Map<string, string>();
  const filesByVirtualPath = new Map<string, string>();
  const rejectedPaths: string[] = [];

  // Canonicalize file enumeration order so inventory/hashes never depend on input array order
  const normalizedEntries: Array<{ rel: string; content: string }> = [];
  for (const entry of input.files) {
    const safe = sanitizeRepoRelPath(entry.path);
    if (!safe) {
      rejectedPaths.push(entry.path);
      continue;
    }
    normalizedEntries.push({ rel: safe, content: entry.content });
  }
  rejectedPaths.sort();
  normalizedEntries.sort((a, b) => a.rel.localeCompare(b.rel));

  for (const { rel, content } of normalizedEntries) {
    filesByRelPath.set(rel, content);
    filesByVirtualPath.set(`${VIRTUAL_ROOT}/${rel}`, content);
  }

  const builtinStubs = new Map<string, string>([
    [`${VIRTUAL_TYPES_ROOT}/lib.studio.d.ts`, BUILTIN_LIB_DTS],
    [`${VIRTUAL_TYPES_ROOT}/react/index.d.ts`, BUILTIN_REACT_DTS],
    [`${VIRTUAL_TYPES_ROOT}/class-variance-authority/index.d.ts`, BUILTIN_CVA_DTS],
  ]);

  const pathRules = extractTsPathRules(filesByRelPath, input.packageRoot ?? "");
  const missingFiles: MissingSourceFile[] = [];
  const missingSeen = new Set<string>();

  function recordMissing(specifier: string, fromFile: string, candidatePaths: string[], reason: string) {
    const key = `${fromFile}::${specifier}`;
    if (missingSeen.has(key)) return;
    missingSeen.add(key);
    missingFiles.push({ specifier, fromFile, candidatePaths, reason });
  }

  function expandCandidateFiles(baseRel: string): string[] {
    const clean = sanitizeRepoRelPath(baseRel);
    if (!clean) return [];
    if (/\.css$/i.test(clean)) return [clean];
    const out: string[] = [];
    if (/\.(?:ts|tsx|d\.ts|mts|cts|js|jsx|mjs|cjs)$/.test(clean)) {
      out.push(clean);
      if (clean.endsWith(".js")) {
        const stem = clean.slice(0, -3);
        out.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`);
      } else if (clean.endsWith(".jsx")) {
        const stem = clean.slice(0, -4);
        out.push(`${stem}.tsx`, `${stem}.ts`);
      }
      return out;
    }
    for (const ext of TS_EXTENSIONS) {
      out.push(`${clean}${ext}`);
    }
    for (const ext of TS_EXTENSIONS) {
      out.push(`${clean}/index${ext}`);
    }
    return out;
  }

  function resolveModuleSpecifier(
    specifier: string,
    fromRelPath: string,
  ): { resolvedRelPath?: string; candidates: string[]; isExternal: boolean } {
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
      const fromDir = posixDirname(fromRelPath);
      const joined = posixNormalize(
        fromDir === "." ? specifier : posixJoin(fromDir, specifier),
      );
      if (joined.startsWith("..") || joined.startsWith("/")) {
        return { candidates: [], isExternal: false };
      }
      const candidates = expandCandidateFiles(joined);
      for (const c of candidates) {
        if (filesByRelPath.has(c)) {
          return { resolvedRelPath: c, candidates, isExternal: false };
        }
      }
      return { candidates: candidates.slice(0, 4), isExternal: false };
    }

    const aliasCandidates: string[] = [];
    for (const rule of pathRules) {
      let matchedRemainder: string | null = null;
      if (rule.hasWildcard) {
        if (
          specifier.startsWith(rule.patternPrefix) &&
          specifier.endsWith(rule.patternSuffix) &&
          specifier.length >= rule.patternPrefix.length + rule.patternSuffix.length
        ) {
          matchedRemainder = specifier.slice(
            rule.patternPrefix.length,
            rule.patternSuffix.length ? specifier.length - rule.patternSuffix.length : undefined,
          );
        }
      } else if (specifier === rule.patternPrefix) {
        matchedRemainder = "";
      }
      if (matchedRemainder === null) continue;

      for (const target of rule.targets) {
        const mapped = rule.hasWildcard ? target.replace("*", matchedRemainder) : target;
        const joined = posixNormalize(
          rule.baseDir ? posixJoin(rule.baseDir, mapped) : mapped,
        );
        if (joined.startsWith("..") || joined.startsWith("/")) continue;
        const expanded = expandCandidateFiles(joined);
        for (const c of expanded) {
          if (filesByRelPath.has(c)) {
            return { resolvedRelPath: c, candidates: expanded, isExternal: false };
          }
        }
        aliasCandidates.push(...expanded.slice(0, 3));
      }
    }
    if (aliasCandidates.length > 0) {
      return { candidates: [...new Set(aliasCandidates)].slice(0, 6), isExternal: false };
    }

    if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
      const rest = specifier.slice(2);
      const pkg = sanitizeRepoRelPath(input.packageRoot ?? "") ?? "";
      const roots = [...(pkg ? [`${pkg}/src`, pkg] : []), "src", ""];
      const fallbackCandidates: string[] = [];
      for (const r of roots) {
        const base = r ? `${r}/${rest}` : rest;
        const expanded = expandCandidateFiles(base);
        for (const c of expanded) {
          if (filesByRelPath.has(c)) {
            return { resolvedRelPath: c, candidates: expanded, isExternal: false };
          }
        }
        fallbackCandidates.push(...expanded.slice(0, 2));
      }
      return { candidates: [...new Set(fallbackCandidates)].slice(0, 6), isExternal: false };
    }

    return { candidates: [], isExternal: true };
  }

  function createCompilerHost(): ts.CompilerHost {
    const sourceFileCache = new Map<string, ts.SourceFile>();

    const readVirtualFile = (fileName: string): string | undefined => {
      const norm = posixNormalize(fileName.replace(/\\/g, "/"));
      if (builtinStubs.has(norm)) return builtinStubs.get(norm);
      if (filesByVirtualPath.has(norm)) return filesByVirtualPath.get(norm);
      return undefined;
    };

    const host: ts.CompilerHost = {
      getSourceFile(fileName, languageVersion) {
        const norm = posixNormalize(fileName.replace(/\\/g, "/"));
        const cached = sourceFileCache.get(norm);
        if (cached) return cached;
        const text = readVirtualFile(norm);
        if (text === undefined) return undefined;
        const sf = ts.createSourceFile(norm, text, languageVersion, true);
        sourceFileCache.set(norm, sf);
        return sf;
      },
      getDefaultLibFileName() {
        return `${VIRTUAL_TYPES_ROOT}/lib.studio.d.ts`;
      },
      writeFile() {
        // Read-only virtual host: never writes to disk.
      },
      getCurrentDirectory() {
        return VIRTUAL_ROOT;
      },
      getCanonicalFileName(fileName) {
        return posixNormalize(fileName.replace(/\\/g, "/"));
      },
      useCaseSensitiveFileNames() {
        return true;
      },
      getNewLine() {
        return "\n";
      },
      fileExists(fileName) {
        const norm = posixNormalize(fileName.replace(/\\/g, "/"));
        return builtinStubs.has(norm) || filesByVirtualPath.has(norm);
      },
      readFile(fileName) {
        return readVirtualFile(fileName);
      },
      directoryExists(dirName) {
        const norm = posixNormalize(dirName.replace(/\\/g, "/")).replace(/\/+$/, "");
        if (norm === VIRTUAL_ROOT || norm === VIRTUAL_TYPES_ROOT) return true;
        const prefix = `${norm}/`;
        for (const k of filesByVirtualPath.keys()) {
          if (k.startsWith(prefix)) return true;
        }
        return false;
      },
      getDirectories() {
        return [];
      },
      resolveModuleNames(moduleNames, containingFile) {
        const fromRel = fromVirtualPath(containingFile) ?? "";
        return moduleNames.map((specifier) => {
          if (specifier === "react" || specifier === "react/jsx-runtime") {
            return {
              resolvedFileName: `${VIRTUAL_TYPES_ROOT}/react/index.d.ts`,
              extension: ts.Extension.Dts,
              isExternalLibraryImport: true,
            };
          }
          if (specifier === "class-variance-authority") {
            return {
              resolvedFileName: `${VIRTUAL_TYPES_ROOT}/class-variance-authority/index.d.ts`,
              extension: ts.Extension.Dts,
              isExternalLibraryImport: true,
            };
          }
          if (/\.(?:css|scss|sass|less|svg|png|jpg|jpeg|webp|woff2?)$/.test(specifier)) {
            return undefined;
          }

          const res = resolveModuleSpecifier(specifier, fromRel);
          if (res.resolvedRelPath) {
            const vPath = `${VIRTUAL_ROOT}/${res.resolvedRelPath}`;
            const ext = vPath.endsWith(".d.ts")
              ? ts.Extension.Dts
              : vPath.endsWith(".tsx")
                ? ts.Extension.Tsx
                : vPath.endsWith(".jsx")
                  ? ts.Extension.Jsx
                  : vPath.endsWith(".js") || vPath.endsWith(".mjs") || vPath.endsWith(".cjs")
                    ? ts.Extension.Js
                    : ts.Extension.Ts;
            return {
              resolvedFileName: vPath,
              extension: ext,
              isExternalLibraryImport: false,
            };
          }

          if (!res.isExternal && fromRel) {
            recordMissing(
              specifier,
              fromRel,
              res.candidates,
              `Imported module "${specifier}" from "${fromRel}" is missing from the virtual file set.`,
            );
          }
          return undefined;
        });
      },
    };
    return host;
  }

  return {
    filesByVirtualPath,
    filesByRelPath,
    pathRules,
    missingFiles,
    rejectedPaths,
    resolveModuleSpecifier,
    createCompilerHost,
  };
}
