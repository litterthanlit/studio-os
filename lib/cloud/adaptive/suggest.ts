import { parse } from "@babel/parser";
import { posix } from "node:path";
import type { CloudSession, RenderInput } from "../types";
import { readDrawing, type Drawing } from "./drawing";
import { inlineParts } from "./inline";
import { staticEntry } from "../runner/static";

// Suggest one source for this page. Follow static local imports only, never
// run project code or return its text. A hint cannot grant read or play access.
export function suggestDrawing(files: RenderInput["files"],
  session: Pick<CloudSession, "rootPath" | "route" | "scrollY" | "availablePaths" | "plan">) {
  const entry = staticEntry(session.rootPath, session.route);
  if (entry) {
    if (!session.scrollY && session.availablePaths.includes(entry) && files[entry]?.length <= 2_000_000 &&
        inlineParts(Buffer.from(files[entry]).toString(), entry).length) return entry;
    return;
  }
  if (session.scrollY || !/(?:^|\n)node node_modules\/vite\/bin\/vite\.js /.test(session.plan?.command ?? "")) return;
  const prefix = session.rootPath ? session.rootPath + "/" : "";
  const html = files[prefix + "index.html"];
  if (!html || html.length > 128_000) return;
  const available = new Set(session.availablePaths);
  const queue = new Set<string>();
  const styles = new Set<string>();
  function follow(parent: string, spec: string) {
    if (!spec || spec.length > 512 || /[?#:\\%]/.test(spec) || spec.startsWith("//")) return;
    const relative = posix.normalize(spec.startsWith("/") ? spec.slice(1) : posix.join(posix.dirname(parent), spec));
    if (relative.startsWith("../") || relative.startsWith("/")) return;
    for (const suffix of ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.js", "/index.tsx", "/index.jsx"]) {
      const file = prefix + relative + suffix;
      if (available.has(file) && /\.(?:[jt]sx?|css)$/.test(file)) {
        queue.add(file);
        return;
      }
    }
  }
  for (const [tag] of Buffer.from(html).toString().matchAll(/<(?:script|link)\b[^>]{1,2048}>/gi)) {
    if (/\stype\s*=\s*["']?module\b/i.test(tag))
      follow("index.html", /\ssrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "");
    if (/^<link\b/i.test(tag) && /\srel\s*=\s*["']?stylesheet\b/i.test(tag))
      follow("index.html", /\shref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "");
  }
  let best: string | undefined, top = 0, bytes = 0;
  for (const path of queue) {
    const file = files[path];
    if (!file || queue.size > 64 || (bytes += file.length) > 750_000) return;
    const source = Buffer.from(file).toString();
    if (path.endsWith(".css")) {
      if (/(?:padding|font-size|gap|margin|border-radius|letter-spacing)\s*:\s*[\d.]+(?:px|rem|em)\b|#[\da-f]{6}\b/i.test(source))
        styles.add(path);
      continue;
    }
    let drawing: Drawing;
    try {
      const ast = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
      for (const item of ast.program.body) {
        const spec = loads(item);
        if (spec && (spec.startsWith(".") || spec.startsWith("/"))) follow(path.slice(prefix.length), spec);
      }
      drawing = readDrawing(ast.program);
    } catch { continue; }
    // Prefer actual drawing and shader math over a renderer's mount point.
    const { shader, paint, parameters } = drawing;
    if (!shader && !paint) continue;
    if (session.route !== "/") {
      // On routed apps the home page's canvas may be unrelated to the
      // current screen. Require a matching, reachable page module.
      const leaf = session.route.split("/").filter(Boolean).at(-1)?.toLowerCase();
      const name = path.split("/").at(-1)?.replace(/\.[jt]sx?$/, "").replace(/^\d+[-_]/, "").toLowerCase();
      if (!leaf || name !== leaf) continue;
    }
    const score = (shader ? 3 : 1) + Math.min(5, parameters.size);
    if (score === top) best = undefined;
    if (score > top) { top = score; best = path; }
  }
  // Never break a drawing tie by offering a less relevant stylesheet.
  if (!top && session.route === "/" && styles.size === 1) return [...styles][0];
  return best;
}

type Statement = ReturnType<typeof parse>["program"]["body"][number];

/** The module this statement loads when it runs. The build drops `import type` and braces that name only types. */
function loads(item: Statement) {
  if (item.type !== "ImportDeclaration" && item.type !== "ExportAllDeclaration" && item.type !== "ExportNamedDeclaration") return;
  if ((item.type === "ImportDeclaration" ? item.importKind : item.exportKind) === "type") return;
  const parts = item.type === "ExportAllDeclaration" ? [] : item.specifiers;
  if (parts.length && parts.every(part => (part.type === "ImportSpecifier" && part.importKind === "type") ||
      (part.type === "ExportSpecifier" && part.exportKind === "type"))) return;
  return item.source?.value;
}
