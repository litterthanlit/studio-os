// Runs one real component from a repo. Vite builds the component and its styles into a single page that
// needs no server, and every element in that page carries the name of the code that draws it.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ownFile } from "@/packages/instrument/src/app";
import { newDoc, NO_LOOK, type EditorDoc, type Look, type Part, type PartId } from "../document";
import { lookOf } from "./css";
import { nextApp, providersIn, type Around, type With } from "./next";
import { isPage } from "../cloud/pages";
import { rootOf } from "./root";
import { quietServices } from "./services";
import { served } from "./served";
import { ComponentIssue } from "./issues";
import { inspectComponents } from "./props";
import { designPart, readFile, type ReadPart } from "./read";
import { cut, inPage, nameIn, startOf, type Chunk, type Piece } from "./pieces";
import { hashOf } from "./write";
import { writePage, type PageParts } from "../lock";
import type { Made } from "../page/runtime";
import { PHONE, windowed } from "../page/window";
import { componentsIn, passedOn } from "./exports";
export { componentsIn } from "./exports";

export type Opening = {
  /** The app's folder on this machine. */
  folder: string;
  /** The component's file inside that folder. */
  file: string;
  /** The export to draw. Left out, it is the file's default export or its only component. */
  name?: string;
  /** Plain values to draw it with. */
  props?: Record<string, unknown>;
  /** Code for a component that shows this one in use, for when plain values aren't enough. It is never part of a change. */
  example?: string;
  repo?: string | null;
  commit?: string | null;
  /** Where the app's folder is in the repo. */
  root?: string;
  /** Chosen by the hosted runner from the validated app manifest. */
  next?: boolean;
  /** Approved workspace directories, relative to the app in the VM. */
  packages?: string[];
  /** Installed paths of the app's packages that aren't there, relative to the app. The page doesn't seem to need them. */
  left?: string[];
};
export type Opened = { doc: EditorDoc; html: string };
/** A piece the page starts without, with what the editor learns from it: the parts it draws and the files they are in. */
export type LaterPiece = Piece & { parts: PartId[]; files: Record<string, string>; classes: Look["classes"] };
/** What a build gives back before its page is written. Whoever shows the page writes it. */
export type OpenedParts = {
  doc: EditorDoc; page: PageParts;
  /** Nearest first. Missing when the page has everything. */
  later?: LaterPiece[];
  /** Every file the page is made of, relative to the app. A package isn't listed. */
  reads: string[];
};

type Plugin = { name: string; enforce?: "pre"; resolveId?(id: string, importer?: string): string | undefined; load?(id: string): string | undefined; transform?(this: { resolve(from: string, by: string): Promise<{ id: string } | null> }, code: string, id: string): Promise<{ code: string; map: null } | undefined> };
type Config = Record<string, unknown> & { plugins?: unknown[]; publicDir?: string | false };
type Output = { type: "asset"; fileName: string; source: string | Uint8Array } | ({ type: "chunk" } & Chunk);
type Vite = { rolldownVersion?: string; build(config: object): Promise<unknown>; loadConfigFromFile(env: object, file: undefined, root: string): Promise<{ path: string; config: Config; dependencies: string[] } | null> };

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const START = "studio-entry";
/** Above this much code, or this much to say about its parts, a page that is sent over a network starts with only what it needs at once. */
const WHOLE = { code: 3_000_000, parts: 800 };

async function viteFor(folder: string): Promise<Vite> {
  const { viteOf } = await import("@/packages/instrument/src/server");
  try {
    return (await viteOf(folder)) as unknown as Vite;
  } catch {
    // An app on Next or another bundler has no Vite of its own. Its component is still React and CSS.
    return (await import("vite")) as unknown as Vite;
  }
}

let last: Promise<unknown> = Promise.resolve();
/** An app's own plugins look for its files where the process runs, so one app is built at a time, from its folder. */
function inFolder<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const now = last.then(async () => {
    const was = process.cwd();
    process.chdir(folder);
    try {
      return await run();
    } finally {
      process.chdir(was);
    }
  });
  last = now.catch(() => {});
  return now;
}

/** With `large`, a big app's page comes in pieces. */
export const openParts = (opening: Opening, runtime?: string, large = false): Promise<OpenedParts> =>
  inFolder(realpathSync(opening.folder), () => build(opening, runtime, large));

export async function openComponent(opening: Opening): Promise<Opened> {
  const { doc, page } = await openParts(opening);
  return { doc, html: writePage(page) };
}

type Tried = { way: With; /** Something was drawn around it. */ around: boolean; /** It asked for a package that was left out. */ short: boolean };

/** Draws a page inside the app's own layouts, and any component inside the app's own providers. What can't be bundled is left out. */
async function build(opening: Opening, runtime: string | undefined, large: boolean): Promise<OpenedParts> {
  let first: unknown;
  for (const way of opening.next ? ["layouts", "providers", "nothing"] as const : ["providers", "nothing"] as const) {
    const tried: Tried = { way, around: false, short: false };
    try {
      const opened = await draw(opening, runtime, large, tried);
      if (tried.short) throw new ComponentIssue("packages");
      return opened;
    } catch (error) {
      // Drawing it with less around it would hide that a package is missing. The runner installs them all and asks again.
      if (tried.short || (opening.left?.length && !(error instanceof ComponentIssue && /^(?:async|server|empty)$/.test(error.issue)))) throw new ComponentIssue("packages");
      first ??= error;
      // Nothing was around it, or the component itself is the reason.
      if (!tried.around || (error instanceof ComponentIssue && (error.issue === "async" || error.issue === "empty"))) throw error;
    }
  }
  throw first;
}

async function draw({ folder: at, file, name, props = {}, example, repo = null, commit = null, root = "", next, packages, left = [] }: Opening, runtime: string | undefined, large: boolean, tried: Tried): Promise<OpenedParts> {
  const folder = realpathSync(at);
  if (ownFile(folder, join(folder, file)) !== file || !/\.[jt]sx$/.test(file) || !existsSync(join(folder, file))) throw new Error(`${file} isn't a component in this app.`);
  const entry = name ?? exportOf(readFileSync(join(folder, file), "utf8"), file);
  const passed = next && entry === "default" ? passedOn(readFileSync(join(folder, file), "utf8")) : undefined;
  let held: ComponentIssue | undefined;
  if (next) {
    const { issue } = inspectComponents(readFileSync(join(folder, file), "utf8"), file)(entry);
    if (issue) throw new ComponentIssue(issue);
  }
  const adapter = next ? nextApp(folder, packages, { file, draw: tried.way }) : undefined;
  const vite = adapter ? await import("vite") as unknown as Vite : await viteFor(folder);
  const settings = adapter ? undefined : await vite.loadConfigFromFile({ command: "build", mode: "production" }, undefined, folder);
  const theirs: Config = adapter ? {
    plugins: [adapter.plugin], resolve: { tsconfigPaths: true, dedupe: ["react", "react-dom"] },
    css: { postcss: folder }, oxc: { jsx: { runtime: "automatic" } },
  } : settings?.config ?? {};
  const page = adapter?.page ?? pageOf(folder);
  const first = adapter ? undefined : rootOf(it => existsSync(join(folder, it)) ? readFileSync(join(folder, it), "utf8") : undefined);
  const app = first?.file === file && first.name === entry ? first : undefined;
  const around = adapter?.around ?? { layouts: [], providers: app && tried.way !== "nothing" ? providersIn(folder, app.main, app.around) : [] };
  /** The app's own page, and not a part of one. Only Next.js says which files those are. */
  const fills = !!app || (!!adapter && entry === "default" && isPage(file));
  const shared = adapter ? "public" : theirs.publicDir ?? "public";

  const parts = new Map<string, ReadPart>();
  const files: Record<string, string> = {};
  /** What the page is made of even though none of it ends up among its code: styles, and files that only pass others on. */
  const behind = new Set([...(settings ? [settings.path, ...settings.dependencies.map((it) => resolve(folder, it))] : []), ...SETTINGS.map((it) => join(folder, it))]);
  const mark: Plugin = {
    name: "studio-parts",
    enforce: "pre",
    async transform(code, id) {
      const [path, query] = id.split("?");
      if (STYLE.test(path) || /\bexport\b[^;]*\bfrom\b/.test(code)) behind.add(path);
      const own = query ? undefined : ownFile(folder, path);
      const to = own === file && passed ? (await this.resolve(passed.from, id))?.id.split("?")[0] : undefined;
      if (to && existsSync(to)) {
        const { issue } = inspectComponents(readFileSync(to, "utf8"), to)(passed!.name);
        if (issue) throw (held = new ComponentIssue(issue));
      }
      if (!own || !existsSync(path)) return;
      const disk = readFileSync(path);
      // Something changed this file before Studio saw it, so a place in it is not a place in the code.
      if (own.endsWith(".css")) return void (files[own] = hashOf(disk));
      if (!/\.[jt]sx$/.test(own) || disk.toString("utf8") !== code) return;
      // A provider draws nothing of its own, so it isn't a layer.
      if (own !== file && adapter?.around.providers.some((it) => it.file === path)) return;
      const read = readFile(code, own);
      for (const part of read.parts) parts.set(part.id, part);
      files[own] = hashOf(disk);
      return { code: read.marked, map: null };
    },
  };
  const absent = new Set(left.map((path) => join(folder, path)));
  /** Notices a request that a full install would have answered, even one the code would quietly do without. */
  const short: Plugin = {
    name: "studio-packages",
    enforce: "pre",
    resolveId(id, importer) {
      const name = /^(?:@[^/]+\/)?[^./\0@][^/]*/.exec(id)?.[0];
      if (!absent.size || !name) return undefined;
      for (let dir = importer && isAbsolute(importer) ? dirname(importer.split("?")[0]) : folder; ; dir = dirname(dir)) {
        const at = join(dir, "node_modules", name);
        if (absent.has(at)) tried.short = true;
        if (absent.has(at) || existsSync(at) || dir === dirname(dir)) return undefined;
      }
    },
  };
  const beside = join(folder, dirname(file), "studio-example.tsx");
  const start: Plugin = {
    name: "studio-entry",
    enforce: "pre",
    resolveId: (id) => (id === START ? join(folder, "studio-entry.js") : id === "studio-example" ? beside : undefined),
    load(id) {
      if (id === beside) return example;
      if (id !== join(folder, "studio-entry.js")) return;
      const ways = waysOf(around);
      tried.around = ways.length > 0;
      const drawn = ways.length ? "createElement(Within)" : "shown";
      return [
        ...page.styles.map((s) => `import ${JSON.stringify(s)};`),
        `import { createElement } from "react";`,
        `import { createRoot } from "react-dom/client";`,
        example === undefined ? `import * as code from ${JSON.stringify(join(folder, file))};\nconst Shown = code[${JSON.stringify(entry)}];` : `import Shown from "studio-example";`,
        `if (!Shown) throw new Error(${JSON.stringify(`${file} has no export called ${entry}.`)});`,
        `const shown = createElement(Shown, ${JSON.stringify(example === undefined ? { ...app?.props, ...props } : {})});`,
        ...(ways.length ? [within(ways)] : []),
        // An older Next.js app has an element of its own around its pages, and sizes that.
        `createRoot(document.getElementById("root")).render(${fills && /^(?:src\/)?pages\//.test(file) ? `createElement("div", { id: "__next" }, ${drawn})` : drawn});`,
      ].join("\n");
    },
  };

  const { plugins = [], resolve: resolving, define, css, esbuild, oxc } = theirs;
  const named = nameIn(folder);
  const bundle = (output: object) => vite.build({
    root: folder,
    configFile: false,
    mode: "production",
    logLevel: "error",
    publicDir: shared,
    plugins: [...(absent.size ? [short] : []), mark, start, quietServices, ...plugins],
    resolve: resolving ?? { alias: aliasesOf(folder) },
    // Next puts the first name in every browser bundle, and code written for it expects it there. A document's own
    // address is the one thing page/browser.ts can't stand in for.
    define: { "process.env.NODE_ENV": '"production"', "document.location": "__studio.location", ...(define as object | undefined) },
    ...(css ? { css } : {}), ...(esbuild ? { esbuild } : {}), ...(oxc ? { oxc } : {}),
    build: {
      write: false, copyPublicDir: false, target: "es2022", modulePreload: false, cssCodeSplit: false, cssMinify: false, assetsInlineLimit: 100_000_000, reportCompressedSize: false,
      // A file that only holds a constant would vanish into the code that uses it, and nobody could tell it was read.
      rollupOptions: { input: { [START]: START }, output, ...(vite.rolldownVersion ? { optimization: { inlineConst: false } } : {}) },
    },
  });
  let inPieces = true;
  const built = await bundle({ format: "cjs", entryFileNames: named, chunkFileNames: named }).catch((error) => {
    // Code that waits at the top of a file can't be taken apart, so it stays one module.
    if (!/top-level await/i.test(String((error as Error)?.message))) throw error;
    inPieces = false;
    return bundle({ format: "es", ...(vite.rolldownVersion ? { codeSplitting: false } : { inlineDynamicImports: true }) });
  }).catch((error) => { throw held ?? adapter?.failure() ?? error; });
  const output = [built].flat().flatMap((b) => (b as { output: Output[] }).output);
  const chunks = output.filter((o) => o.type === "chunk");
  const styles = output.flatMap((o) => (o.type === "asset" && o.fileName.endsWith(".css") ? [typeof o.source === "string" ? o.source : Buffer.from(o.source).toString("utf8")] : [])).join("\n");

  // What the build left out isn't on screen and can't be taken hold of.
  const byFile = new Map<string, ReadPart[]>();
  for (const p of parts.values()) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
  const drawnBy = new Map(chunks.map(({ fileName, code, moduleIds }) => [fileName,
    moduleIds.flatMap((id) => byFile.get(relative(folder, id.split("?")[0])) ?? []).filter((p) => code.includes(p.id))]));
  const drawn = (pieces: Piece[]) => pieces.flatMap((it) => drawnBy.get(it.name)!);
  const all = inPieces ? cut(chunks) : { entry: "", first: chunks.map(({ fileName: name, code }) => ({ name, code, needs: [] })), later: [] };
  const everything = [...all.first, ...all.later];
  const whole = !large || (everything.reduce((size, it) => size + it.code.length, 0) <= WHOLE.code && drawn(everything).length <= WHOLE.parts);
  const pieces = whole ? everything : all.first;
  const present = new Set(drawn(pieces));
  const used = [...parts.values()].filter((p) => present.has(p));
  const everywhere = whole ? used : drawn(everything);
  if (next && !everywhere.some(p => passed ? !adapter?.around.layouts.includes(join(folder, p.file)) : p.file === file)) throw new ComponentIssue("empty");
  const usedFiles = new Set([file, ...used.map((p) => p.file)]);
  // A Next layout can mix prefixed utilities, global rules and modules.
  // Keep the edit local to this component (or its CSS module). Generating
  // a utility outside Tailwind's content globs would silently lose the edit.
  const wordsOf = (some: ReadPart[]) => some.flatMap(p => p.classes.how === "written" ? p.classes.words.flatMap(w => w.text.split(/\s+/)) : []);
  const looks = adapter ? NO_LOOK : lookOf(styles, wordsOf(everywhere));
  const classesOf = (some: ReadPart[]) => Object.fromEntries([...new Set(wordsOf(some))].flatMap((word) => (Object.hasOwn(looks.classes, word) ? [[word, looks.classes[word]]] : [])));
  const look = whole ? looks : { ...looks, classes: classesOf(used) };
  const known = Object.fromEntries(Object.entries(files).filter(([f]) => usedFiles.has(f) ||
    (adapter ? f.endsWith(".module.css") : f.endsWith(".css") && !look.tailwind)));
  const table = Object.fromEntries(used.map((p): [string, Part] => [p.id, designPart(p, look.tailwind)]));
  const doc = newDoc({ repo, commit, root, entry: { file, name: entry }, files: known, look, ...(example !== undefined ? { drawn: { example } } : Object.keys(props).length ? { drawn: { props } } : {}) }, table);
  const { html, body, scripts } = page;
  const main = inPieces ? startOf(all.entry, pieces) : "await " + inPage(pieces[0].code, "async ");
  const own = `${runtime ?? await buildRuntime()};StudioEditable.start`;
  const site = served(shared ? resolve(folder, shared) : "", { runtime: own, styles: windowed(adapter ? adapter.css(styles) : styles), main,
    later: whole ? [] : all.later.map((it) => it.code) }, large);
  const made: Made = { whole: fills, files: site.files, notes: [
    ...(adapter?.fontFallback ? ["A Google font is unavailable offline. Preview uses the system font instead."] : []),
    ...(site.boxes ? ["Some pictures are too large to show here. Gray boxes keep their place."] : []),
  ] };
  return {
    reads: madeOf(folder, [...behind, ...site.from, ...chunks.flatMap((it) => it.moduleIds.map((id) => id.split("?")[0]))]),
    doc, page: { html, body, scripts, styles: [PHONE, ...(adapter && fills ? ["#root{display:contents}"] : []), site.styles], runtime: `${own}(${!!runtime || !!adapter},${JSON.stringify(made)});`, main },
    ...(whole ? {} : { later: all.later.map((it) => {
      const own = drawnBy.get(it.name)!;
      return { ...it, parts: own.map((p) => p.id), files: Object.fromEntries(own.map((p) => [p.file, files[p.file]])), classes: classesOf(own) };
    }) }),
  };
}

const STYLE = /\.(?:css|pcss|postcss|scss|sass|less|styl)$/;
const SETTINGS = ["index.html", ...["tailwind", "postcss"].flatMap((it) => ["js", "cjs", "mjs", "ts"].map((end) => `${it}.config.${end}`))];
const PACKAGE = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/;
/** A style can name anything, even a whole picture written out, which is longer than a path may be. */
function isFile(path: string) {
  try { return !!statSync(path, { throwIfNoEntry: false })?.isFile(); } catch { return false; }
}
/** The ones of these files that are the app's own, with the files its styles name, and the folders of the packages the rest are in. */
function madeOf(folder: string, files: Iterable<string>) {
  const own = new Set<string>();
  const add = (path: string) => {
    if (own.has(path) || !isAbsolute(path)) return;
    const [inside] = PACKAGE.exec(path) ?? [];
    if (inside) return void own.add(inside);
    if (!isFile(path)) return;
    own.add(path);
    if (STYLE.test(path)) for (const [, rule, url] of readFileSync(path, "utf8").matchAll(/@(?:import|config|plugin|reference|use|forward)\s+(?:url\(\s*)?["']?([^"')\s;]+)|\burl\(\s*["']?([^"')]+)/g))
      add(resolve(dirname(path), rule ?? url));
  };
  for (const file of files) add(file);
  return [...own].map((path) => relative(folder, path)).sort();
}

type Way = { imports: string[]; tree: string };
function waysOf({ layouts, providers }: Around): Way[] {
  const from = (file: string, name: string, as: string) => `import * as ${as}From from ${JSON.stringify(file)};\nconst ${as} = ${as}From[${JSON.stringify(name)}];`;
  return [
    { imports: layouts.map((file, i) => from(file, "default", "Layout" + i)),
      tree: layouts.reduceRight((inner, file, i) => /_app\.\w+$/.test(file) ? `createElement(Layout${i}, { Component: Reached, pageProps: {} })` : `createElement(Layout${i}, { params }, ${inner})`, "createElement(Reached)") },
    { imports: providers.map(({ file, name }, i) => from(file, name, "Around" + i)),
      tree: providers.reduceRight((inner, { props }, i) => `createElement(Around${i}, ${JSON.stringify(props)}, ${inner})`, "createElement(Reached)") },
  ].filter(way => way.imports.length);
}

/** The component inside what the app puts around it. Anything that fails, or still holds the component back after a
 *  second because it waits for a server, is left out. The component is then drawn with less around it. */
const within = (ways: Way[]) => `
import { Component, useLayoutEffect } from "react";
${ways.flatMap(way => way.imports).join("\n")}
const params = Promise.resolve({});
let reached = false;
function Reached() { useLayoutEffect(() => { reached = true; }, []); return shown; }
const ways = [${ways.map(way => `() => ${way.tree}`).join(", ")}, () => shown];
class Way extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.next(); }
  render() { return this.state.failed ? null : ways[this.props.at](); }
}
class Within extends Component {
  state = { at: 0 };
  next = () => { this.setState(({ at }) => ({ at: at + 1 }), this.wait); };
  wait = () => { const { at } = this.state; if (at < ways.length - 1) setTimeout(() => { if (!reached && this.state.at === at) this.next(); }, 1000); };
  componentDidMount() { this.wait(); }
  render() { const { at } = this.state; return at === ways.length - 1 ? shown : createElement(Way, { key: at, at, next: this.next }); }
}`;

async function buildRuntime() {
  const { build: bundle } = await import("esbuild");
  const { outputFiles } = await bundle({ entryPoints: [here("../page/runtime.ts")], bundle: true, write: false, format: "iife", globalName: "StudioEditable", target: "es2022", minify: true, legalComments: "none" });
  return outputFiles[0].text;
}

type Page = { styles: string[]; scripts: string[]; html: string; body: string };

/** What the app's own page brings with it: its styles, and the attributes its themes hang on. */
function pageOf(folder: string): Page {
  const read = (file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8") : undefined);
  const stylesIn = (file: string) => [...(read(file) ?? "").matchAll(/^\s*import\s+["']([^"']+\.css)["']/gm)].map(([, s]) => (s.startsWith(".") ? join(folder, dirname(file), s) : s));
  const index = read("index.html");
  if (index === undefined) {
    const layout = ["app/layout.tsx", "src/app/layout.tsx", "app/layout.jsx", "pages/_app.tsx", "src/pages/_app.tsx", "pages/_app.jsx"].find((f) => read(f) !== undefined);
    return { styles: layout ? stylesIn(layout) : [], scripts: [], html: "", body: "" };
  }
  const attributes = (tag: string) => new RegExp(`<${tag}((?:\\s[^>]*)?)>`, "i").exec(index)?.[1] ?? "";
  const main = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/i.exec(index)?.[1].replace(/^\.?\//, "");
  const linked = [...index.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)].flatMap(([tag]) => /href=["']([^"':]+)["']/.exec(tag)?.[1] ?? []).map((s) => join(folder, s)).filter(existsSync);
  const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(([, s]) => s);
  return { styles: [...linked, ...(main ? stylesIn(main) : [])], scripts, html: attributes("html"), body: attributes("body") };
}

/** The names a TypeScript app gives its own folders, for an app whose bundler reads them from there. */
function aliasesOf(folder: string) {
  const file = join(folder, "tsconfig.json");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8").replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s: string | undefined) => s ?? "").replace(/,(\s*[}\]])/g, "$1");
  let options: { baseUrl?: string; paths?: Record<string, string[]> };
  try {
    options = (JSON.parse(text) as { compilerOptions?: typeof options }).compilerOptions ?? {};
  } catch {
    return [];
  }
  return Object.entries(options.paths ?? {}).filter(([from]) => from.endsWith("/*")).map(([from, [to]]) => ({ find: new RegExp(`^${from.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), replacement: `${resolve(folder, options.baseUrl ?? ".", to.replace(/\*$/, ""))}/` }));
}

function exportOf(source: string, file: string) {
  const names = componentsIn(source);
  if (names[0] === "default" || names.length === 1) return names[0];
  throw new Error(names.length ? `${file} has more than one component. Say which one: ${names.join(", ")}.` : `${file} doesn't export a component.`);
}
