import { parse } from "@babel/parser";

/** Split inline statements at real module boundaries, never at semicolons in strings or comments.
 * Keep the fast line scan for conventional modules and long generated files. */
function declarations(source: string) {
  if (source.length > 200_000 || !/[^\r\n]\bexport(?:\s|\{)/.test(source)) return source;
  try {
    const { body } = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] }).program;
    return body.filter(it => it.type.endsWith("Declaration")).map(it => source.slice(it.start!, it.end!)).join("\n");
  } catch {
    return source;
  }
}

/** What a file exports that can be drawn, by the name it is exported as. */
export function componentExports(text: string) {
  const source = declarations(text);
  const names = new Set<string>();
  if (/^export\s+default\b/m.test(source)) names.add("default");
  for (const [, name] of source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Z]\w*)/gm)) names.add(name);
  // `export { Card }` below the code. A list with a `from` passes on another file's component, which is found there.
  const made = new Set([...source.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Z]\w*)/gm)].map(([, name]) => name));
  for (const [, list] of source.matchAll(/^export\s*\{([^}]*)\}(?!\s*from\b)/gm)) {
    for (const [, name, as = name] of list.matchAll(/(?:^|,)\s*(\w+)(?:\s+as\s+(\w+))?\s*(?=,|$)/g)) if (made.has(name) && (as === "default" || /^[A-Z]/.test(as))) names.add(as);
  }
  // API_URL is a constant. FAQ can be a component.
  const drawn = [...names].filter((name) => name !== "default" && !/^[A-Z\d]+_[A-Z\d_]*$/.test(name));
  // The declared name is only a search label. A build still uses "default".
  const label = /^export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Z]\w{0,79})\b/m.exec(source)?.[1]
    ?? /^export\s+default\s+([A-Z]\w{0,79})[ \t]*(?:;|$)/m.exec(source)?.[1];
  return { names: names.has("default") ? ["default", ...drawn] : drawn, label, passed: forwarded(source) };
}

export const componentsIn = (source: string) => componentExports(source).names;
export const passedOn = (source: string) => forwarded(declarations(source));

/** `export { default } from "../ui/Home"`. A page file that only passes on another file's component is still the page. */
function forwarded(source: string): { name: string; from: string } | undefined {
  for (const [, list, from] of source.matchAll(/^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)) {
    const found = /(?:^|,)\s*(?:(\w+)\s+as\s+)?default\s*(?=,|$)/.exec(list);
    if (found) return { name: found[1] ?? "default", from };
  }
}

/** A page that draws nothing and only leads to another one. */
export const sendsOn = (source: string) => /\b(?:permanentRedirect|redirect)\s*\(/.test(source) && !/\/>|<\/[\w.]*>/.test(source);
