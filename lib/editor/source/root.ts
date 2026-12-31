import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { ImportDeclaration, JSXElement, Node } from "@babel/types";

/** An app with one entry file has one page: the component that file draws, inside whatever the file puts around it. */
export function rootOf(read: (file: string) => string | undefined) {
  const main = /<script[^>]+src=["']\/?([^"']+\.[jt]sx?)["']/.exec(read("index.html") ?? "")?.[1];
  const source = main && read(main);
  if (!source) return;
  let body: Node[];
  try { body = parse(source, { sourceType: "module", plugins: [...(main.endsWith(".ts") || main.endsWith(".tsx") ? ["typescript" as const] : []), "jsx"] }).program.body; } catch { return; }
  const imports = body.filter((it): it is ImportDeclaration => it.type === "ImportDeclaration" && it.source.value.startsWith("."));
  const found = (it: JSXElement) => {
    const { name } = it.openingElement;
    if (name.type !== "JSXIdentifier") return;
    for (const from of imports) {
      const spec = from.specifiers.find(s => s.local.name === name.name);
      if (!spec || spec.type === "ImportNamespaceSpecifier") continue;
      const base = posix.join(posix.dirname(main), from.source.value);
      const file = [base, ...["tsx", "jsx", "ts", "js"].flatMap(end => [`${base}.${end}`, `${base}/index.${end}`])].find(at => /\.[jt]sx?$/.test(at) && read(at) !== undefined);
      if (file) return { file, main, tag: name.name, name: spec.type === "ImportDefaultSpecifier" ? "default" : spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value };
    }
  };
  // The innermost one of the app's own is the screen. What holds it is a provider or a frame.
  const visit = (it: Node): ReturnType<typeof found> => {
    for (const v of it.type === "JSXElement" ? it.children : Object.values(it)) for (const n of Array.isArray(v) ? v : [v]) {
      const inner = n && typeof n.type === "string" && visit(n);
      if (inner) return inner;
    }
    return it.type === "JSXElement" ? found(it) : undefined;
  };
  for (const it of body) {
    const root = visit(it);
    if (root) return root;
  }
}
