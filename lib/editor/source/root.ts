import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { Identifier, JSXElement, JSXOpeningElement, Node, Statement, StringLiteral } from "@babel/types";

/** The values written out on an element. `all` says whether that is everything it is given. */
export function written({ attributes }: JSXOpeningElement) {
  const props: Record<string, string | number | boolean> = {};
  let all = true;
  for (const a of attributes) {
    const value = a.type !== "JSXAttribute" ? undefined : a.value?.type === "JSXExpressionContainer" ? a.value.expression : a.value;
    if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") all = false;
    else if (!value) props[a.name.name] = true;
    else if (value.type === "StringLiteral" || value.type === "NumericLiteral" || value.type === "BooleanLiteral") props[a.name.name] = value.value;
    else all = false;
  }
  return { props, all };
}

/** A component around the page that can be drawn again: everything it is given is written out. */
export type Wrapper = { local: string; props: Record<string, string | number | boolean> };
export function wrapperOf(it: JSXOpeningElement): Wrapper[] {
  const { props, all } = written(it);
  return all && it.name.type === "JSXIdentifier" && /^[A-Z]/.test(it.name.name) ? [{ local: it.name.name, props }] : [];
}

type Read = (file: string) => string | undefined;

function bodyOf(file: string, source: string): Statement[] {
  try { return parse(source, { sourceType: "module", plugins: [...(/\.tsx?$/.test(file) ? ["typescript" as const] : []), "jsx"] }).program.body; } catch { return []; }
}
const text = (it: Identifier | StringLiteral) => it.type === "Identifier" ? it.name : it.value;

/** The app's own file behind an import, if it is one. */
function fileOf(read: Read, by: string, from: string) {
  // "@/App" is src/App in nearly every app that has such a name, and App in the rest.
  const alias = /^[@~]\/(.+)/.exec(from)?.[1];
  if (!alias && !from.startsWith(".")) return;
  return (alias ? ["src/" + alias, alias] : [posix.join(posix.dirname(by), from)]).flatMap(base =>
    [base, ...["tsx", "jsx", "ts", "js"].flatMap(end => [`${base}.${end}`, `${base}/index.${end}`])]).find(at => /\.[jt]sx?$/.test(at) && read(at) !== undefined);
}

/** What a name in this file is imported as, and from where. */
function importOf(body: Statement[], local: string) {
  for (const it of body) {
    const spec = it.type === "ImportDeclaration" && it.specifiers.find(s => s.local.name === local);
    if (spec && spec.type !== "ImportNamespaceSpecifier") return { from: it.source.value, name: spec.type === "ImportDefaultSpecifier" ? "default" : text(spec.imported) };
  }
}

/** The file that has the component, past any index file that only passes it on. */
function sourceOf(read: Read, by: string, from: string, name: string, hops = 8): { file: string; name: string } | undefined {
  const file = fileOf(read, by, from);
  if (!file || !hops) return;
  const body = bodyOf(file, read(file)!);
  const on = (next: { from: string; name: string } | undefined) => next && sourceOf(read, file, next.from, next.name, hops - 1);
  let all: { file: string; name: string } | undefined;
  for (const it of body) {
    if (it.type === "ExportNamedDeclaration") for (const spec of it.specifiers) {
      if (spec.type !== "ExportSpecifier" || text(spec.exported) !== name) continue;
      const found = on(it.source ? { from: it.source.value, name: spec.local.name } : importOf(body, spec.local.name));
      return found ?? { file, name };
    }
    if (it.type === "ExportNamedDeclaration" && it.declaration && ("id" in it.declaration ? [it.declaration] : "declarations" in it.declaration ? it.declaration.declarations : [])
      .some(made => made.id?.type === "Identifier" && made.id.name === name)) return { file, name };
    if (it.type === "ExportDefaultDeclaration" && name === "default")
      return (it.declaration.type === "Identifier" ? on(importOf(body, it.declaration.name)) : undefined) ?? { file, name };
    if (it.type === "ExportAllDeclaration" && name !== "default" && !all) all = on({ from: it.source.value, name });
  }
  return all ?? (hops === 8 ? { file, name } : undefined);
}

/** An app with one entry file has one page: the component that file draws, inside whatever the file puts around it. */
export function rootOf(read: Read) {
  // As a browser does, "./src/main.tsx" and "/src/main.tsx" are the same file. Scripts from other sites aren't the app's.
  const main = [...(read("index.html") ?? "").matchAll(/<script[^>]+src=["']([^"']+\.[jt]sx?)["']/g)]
    .map(([, src]) => posix.join("/", src).slice(1)).find(file => read(file));
  const source = main && read(main);
  if (!source) return;
  const body = bodyOf(main, source);
  const found = (it: JSXElement) => {
    const tag = it.openingElement.name.type === "JSXIdentifier" && it.openingElement.name.name;
    const from = tag && importOf(body, tag);
    const at = from && sourceOf(read, main, from.from, from.name);
    if (at) return { ...at, main, props: written(it.openingElement).props };
  };
  const nodes = (it: unknown): Node[] => (Array.isArray(it) ? it : [it]).filter(n => typeof n?.type === "string");
  // What a name in this file stands for, so <Root /> and render(app) lead to what they draw.
  const named = new Map<string, Node>();
  const mounted: Node[] = [];
  (function look(it: Node) {
    if (it.type === "VariableDeclarator" && it.id.type === "Identifier" && it.init) named.set(it.id.name, it.init);
    if (it.type === "FunctionDeclaration" && it.id) named.set(it.id.name, it.body);
    if (it.type === "CallExpression") {
      const call = it.callee.type === "MemberExpression" ? it.callee.property : it.callee;
      if (call.type === "Identifier" && /^(?:render|hydrate|hydrateRoot)$/.test(call.name)) mounted.push(...it.arguments);
    }
    for (const v of Object.values(it)) nodes(v).forEach(look);
  })({ type: "BlockStatement", body } as Node);
  // The innermost one of the app's own is the screen. What holds it is a provider or a frame.
  const seen = new Set<Node>();
  const visit = (it: Node, around: Wrapper[]): (NonNullable<ReturnType<typeof found>> & { around: Wrapper[] }) | undefined => {
    if (seen.has(it)) return;
    seen.add(it);
    const first = (all: Node[], within = around) => { for (const n of all) { const root = visit(n, within); if (root) return root; } };
    if (it.type === "JSXElement") {
      const inner = first(it.children, [...around, ...wrapperOf(it.openingElement)]);
      const own = inner ? undefined : found(it);
      return inner ?? (own ? { ...own, around } : first([it.openingElement]));
    }
    if (it.type === "Identifier" || it.type === "JSXIdentifier") return first(nodes(named.get(it.name)));
    return first(Object.values(it).flatMap(nodes));
  };
  for (const it of mounted) {
    const root = visit(it, []);
    if (root) return root;
  }
}
