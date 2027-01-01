// An app loads some of its code only once it wants it, such as a page of a router. Its bundler cuts there, and writes
// every piece as CommonJS, so one can be handed to the page long after the first one ran.
import { createHash } from "node:crypto";

export type Chunk = { fileName: string; code: string; imports: string[]; dynamicImports: string[]; moduleIds: string[]; isEntry: boolean };
/** Some of the app's code, by the name the rest asks for it. Everything it `needs` has to be there before it runs. */
export type Piece = { name: string; needs: string[]; code: string };

export const PIECE_NAME = /^[\w-]{1,64}\.js$/;
/** What the page has a stand-in for. See Scope in page/browser.ts. The code sits one function further in, so it can use any
 *  of these names for something of its own. */
const NAMES = "window,self,globalThis,location,history";
/** A piece that starts from the same file keeps its name from one build to the next, wherever the app's folder is. */
export const nameIn = (folder: string) => ({ facadeModuleId, moduleIds }: { facadeModuleId: string | null; moduleIds: string[] }) =>
  createHash("sha256").update((facadeModuleId ?? moduleIds.join("\n")).replaceAll(folder, "")).digest("base64url").slice(0, 12) + ".js";

/** How both of Vite's bundlers write `import()` here. What it asks for may still be on its way, so it has to wait. */
const LAZY = /Promise\.resolve\(\)\.then\((\(\)\s*=>\s*|function\s*\(\)\s*\{\s*return\s+)((?:[\w$]+\()?require\((["'`])\.\/([\w-]+\.js)\3\))/g;

/** What the page starts with, and the rest in the order the app could come to want it. */
export function cut(chunks: Chunk[], wanted: string[] = []): { entry: string; first: Piece[]; later: Piece[] } {
  const names = new Set(chunks.map((it) => it.fileName));
  const lazy = new Map<string, Set<string>>();
  const pieces = new Map(chunks.map(({ fileName: name, code, imports, dynamicImports }): [string, Piece] => {
    const asks = new Set<string>();
    lazy.set(name, asks);
    const patient = code.replace(LAZY, (whole, open: string, call: string, _quote, to: string) => {
      if (!names.has(to)) return whole;
      asks.add(to);
      return `require.later("${to}").then(${open}${call}`;
    });
    // Anything asked for in a way this doesn't know can't wait, so it is there from the start.
    const needs = [...new Set([...imports, ...dynamicImports.filter((it) => !asks.has(it))])].filter((it) => names.has(it) && it !== name);
    return [name, { name, needs, code: patient }];
  }));
  const order: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    if (seen.has(name) || !names.has(name)) return;
    seen.add(name);
    pieces.get(name)!.needs.forEach(add);
    order.push(name);
  };
  const entry = chunks.find((it) => it.isEntry)!.fileName;
  for (const name of [entry, ...wanted]) add(name);
  const start = order.length;
  for (let i = 0; i < order.length; i += 1) lazy.get(order[i])!.forEach(add);
  const list = order.map((name) => pieces.get(name)!);
  return { entry, first: list.slice(0, start), later: list.slice(start) };
}

/** Puts a piece at hand. Nothing in it runs until the app asks for it. */
export const defined = ({ name, needs, code }: Piece) =>
  `__studio.add(${JSON.stringify(name)},${JSON.stringify(needs)},function(module,exports,require,${NAMES}){(function(){"use strict";\n${code}\n})()});`;
/** The app's code as it is, for a page that isn't in pieces. */
export const inPage = (code: string, wait = "") => `(function(${NAMES}){return (${wait}function(){${code}\n})()})(...__studio.scope);`;
/** The first script of a page made of pieces. */
export const startOf = (entry: string, pieces: Piece[]) => `${pieces.map(defined).join("\n")}\n__studio.run(${JSON.stringify(entry)});`;
