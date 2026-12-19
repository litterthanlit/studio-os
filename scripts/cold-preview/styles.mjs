import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// A clean tree can be missing generated CSS. For local diagnostics only, use
// a single tracked Tailwind theme paired with a discovered token stylesheet.
// Preserve the missing path in the report. Never manufacture the missing file.
export function previewStyles(dir, styles) {
  const missing = new Set();
  const candidates = new Set();
  for (const style of styles) {
    const css = readFileSync(path.join(dir, style), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const parent = path.posix.dirname(style);
    for (const [, file] of css.matchAll(
      /@import\s+["'](\.[^"']+\.css)["']\s*;/g,
    )) {
      const imported = path.posix.join(parent, file);
      if (imported.startsWith("../"))
        throw new Error("Style import outside repository");
      if (!existsSync(path.join(dir, imported))) missing.add(imported);
    }
    if (path.posix.basename(style) !== "tokens.css") continue;
    const candidate = path.posix.join(parent, "tailwind.css");
    if (styles.includes(candidate) || !existsSync(path.join(dir, candidate)))
      continue;
    const source = readFileSync(path.join(dir, candidate), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    if (
      /@import\s+["']\.\/tokens\.css["']\s*;/.test(source) &&
      /@theme\s+inline\s*\{/.test(source)
    )
      candidates.add(candidate);
  }
  if (missing.size === 0) return { styles };
  if (missing.size !== 1 || candidates.size !== 1)
    throw new Error("Unresolved CSS imports: " + [...missing].join(", "));
  const [theme] = candidates;
  return {
    styles: [theme, ...styles],
    approximateTheme: { missing: [...missing][0], inferred: theme },
  };
}
