/** What a file exports that can be drawn, by the name it is exported as. */
export function componentsIn(source: string): string[] {
  const names = new Set<string>();
  if (/^export\s+default\b/m.test(source)) names.add("default");
  for (const [, name] of source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Z]\w*)/gm)) names.add(name);
  // `export { Card }` below the code. A list with a `from` passes on another file's component, which is found there.
  const made = new Set([...source.matchAll(/^(?:async\s+)?(?:function|const|let|var|class)\s+([A-Z]\w*)/gm)].map(([, name]) => name));
  for (const [, list] of source.matchAll(/^export\s*\{([^}]*)\}(?!\s*from\b)/gm)) {
    for (const [, name, as = name] of list.matchAll(/(?:^|,)\s*(\w+)(?:\s+as\s+(\w+))?\s*(?=,|$)/g)) if (made.has(name) && (as === "default" || /^[A-Z]/.test(as))) names.add(as);
  }
  // API_URL is a constant. FAQ can be a component.
  const drawn = [...names].filter((name) => name !== "default" && !/^[A-Z\d]+_[A-Z\d_]*$/.test(name));
  return names.has("default") ? ["default", ...drawn] : drawn;
}

/** `export { default } from "../ui/Home"`. A page file that only passes on another file's component is still the page. */
export function passedOn(source: string): { name: string; from: string } | undefined {
  for (const [, list, from] of source.matchAll(/^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)) {
    const found = /(?:^|,)\s*(?:(\w+)\s+as\s+)?default\s*(?=,|$)/.exec(list);
    if (found) return { name: found[1] ?? "default", from };
  }
}

/** A page that draws nothing and only leads to another one. */
export const sendsOn = (source: string) => /\b(?:permanentRedirect|redirect)\s*\(/.test(source) && !/\/>|<\/[\w.]*>/.test(source);
