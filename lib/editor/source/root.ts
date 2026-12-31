import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { ImportDeclaration, JSXElement, JSXOpeningElement, Node } from "@babel/types";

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

/** An app with one entry file has one page: the component that file draws, inside whatever the file puts around it. */
export function rootOf(read: (file: string) => string | undefined) {
  const main = /<script[^>]+src=["']\/?([^"']+\.[jt]sx?)["']/.exec(read("index.html") ?? "")?.[1];
  const source = main && read(main);
  if (!source) return;
  let body: Node[];
  try { body = parse(source, { sourceType: "module", plugins: [...(main.endsWith(".ts") || main.endsWith(".tsx") ? ["typescript" as const] : []), "jsx"] }).program.body; } catch { return; }
  const imports = body.filter((it): it is ImportDeclaration => it.type === "ImportDeclaration" && /^(?:\.|[@~]\/)/.test(it.source.value));
  const found = (it: JSXElement) => {
    const { name } = it.openingElement;
    if (name.type !== "JSXIdentifier") return;
    for (const from of imports) {
      const spec = from.specifiers.find(s => s.local.name === name.name);
      if (!spec || spec.type === "ImportNamespaceSpecifier") continue;
      // "@/App" is src/App in nearly every app that has such a name, and App in the rest.
      const alias = /^[@~]\/(.+)/.exec(from.source.value)?.[1];
      const file = (alias ? ["src/" + alias, alias] : [posix.join(posix.dirname(main), from.source.value)]).flatMap(base =>
        [base, ...["tsx", "jsx", "ts", "js"].flatMap(end => [`${base}.${end}`, `${base}/index.${end}`])]).find(at => /\.[jt]sx?$/.test(at) && read(at) !== undefined);
      if (file) return { file, main, props: written(it.openingElement).props, tag: name.name, name: spec.type === "ImportDefaultSpecifier" ? "default" : spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value };
    }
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
  const visit = (it: Node): ReturnType<typeof found> => {
    if (seen.has(it)) return;
    seen.add(it);
    const first = (all: Node[]) => { for (const n of all) { const root = visit(n); if (root) return root; } };
    if (it.type === "JSXElement") return first(it.children) ?? found(it) ?? first([it.openingElement]);
    if (it.type === "Identifier" || it.type === "JSXIdentifier") return first(nodes(named.get(it.name)));
    return first(Object.values(it).flatMap(nodes));
  };
  for (const it of mounted) {
    const root = visit(it);
    if (root) return root;
  }
}
