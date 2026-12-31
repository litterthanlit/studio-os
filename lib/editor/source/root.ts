import { posix } from "node:path";

/** An app with one entry file has one page: the component that file draws. */
export function rootOf(read: (file: string) => string | undefined) {
  const from = /<script[^>]+src=["']\/?([^"']+\.[jt]sx?)["']/.exec(read("index.html") ?? "")?.[1];
  const source = from && read(from);
  if (!source) return;
  for (const [, tag] of source.matchAll(/<([A-Z]\w*)\s*\/>/g)) {
    const own = new RegExp(`import\\s+(?:(${tag})\\b[^"']*|[^"']*\\{[^}"']*\\b${tag}\\b[^}"']*\\}\\s*)from\\s*["'](\\.[^"']+)["']`).exec(source);
    if (!own) continue;
    const base = posix.join(posix.dirname(from), own[2]);
    const file = [base, ...["tsx", "jsx", "ts", "js"].flatMap(end => [`${base}.${end}`, `${base}/index.${end}`])].find(it => /\.[jt]sx?$/.test(it) && read(it) !== undefined);
    // The entry can give it a name of its own.
    const exported = new RegExp(`(\\w+)\\s+as\\s+${tag}\\b`).exec(own[0])?.[1] ?? tag;
    if (file) return { file, name: own[1] ? "default" : exported, main: from, tag };
  }
}
