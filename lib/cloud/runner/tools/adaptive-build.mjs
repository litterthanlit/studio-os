// Run only as the unprivileged project account with networking already denied.
// This process (including the imported Vite and the app config) is untrusted.
import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

// A workspace can keep Vite above the app folder.
const [input, output, vite = "node_modules/vite"] = process.argv.slice(2);
const modules = new Map(JSON.parse(await readFile(input, "utf8")).map(m => [m.file, m.code]));
const root = process.cwd();
const { build } = await import(pathToFileURL(join(root, vite, "dist/node/index.js")).href);
const built = await build({
  root,
  base: "./",
  logLevel: "error",
  plugins: [{
    name: "studio-private-play",
    enforce: "pre",
    transform(_, id) {
      const [path, query] = id.split("?");
      if (/\b(?:raw|url|worker)\b/.test(query ?? "")) return;
      const code = modules.get(relative(root, path));
      if (code) return { code, map: null };
    },
  }],
  build: {
    write: false,
    sourcemap: false,
    minify: true,
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 2_000_000,
    rollupOptions: {
      input: join(root, "index.html"),
      output: { inlineDynamicImports: true },
    },
  },
});
const files = new Map([built].flat().flatMap(b => b.output.map(x => [x.fileName, x])));
function local(name, kind) {
  const part = files.get(name.replace(/^\.?\//, ""));
  if (!part || part.type !== kind) throw new Error("Requires external assets");
  return kind === "chunk" ? part.code : Buffer.from(part.source).toString("utf8");
}
// Only outputs emitted by this build are eligible. Never follow a URL in HTML.
const html = local("index.html", "asset")
  .replace(/<script\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>\s*<\/script\s*>/gi, (_, src) =>
    '<script type="module">' + local(src, "chunk").replace(/<\/script/gi, "<\\/script") + "</script>")
  .replace(/<link\b[^>]*>/gi, tag => {
    if (!/\brel=["']stylesheet["']/i.test(tag)) return "";
    const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) throw new Error("Missing stylesheet");
    return "<style>" + local(href, "asset").replace(/<\/style/gi, "<\\/style") + "</style>";
  });
if (!html) throw new Error("Unsupported static app");
// Report an oversized build without writing its contents or forwarding logs.
if (Buffer.byteLength(html) > 5_400_000) process.exit(65);
await writeFile(output, html, { flag: "wx", mode: 0o644 });
