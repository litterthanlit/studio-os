import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { parse } from "@babel/parser";
import type { Node, Program } from "@babel/types";
import { imageSize } from "image-size";
import { nextTailwind } from "./next-tailwind";
import { nextFonts } from "./next-font";
import { ComponentIssue, serverImport, serverModule, type Issue } from "./issues";

// These modules are bundled into the sealed page. Preserve React props, refs
// and Studio's part markers without prefetch, navigation or an image server.
const modules: Record<string, string> = {
  "next/link": `
    import {createElement, forwardRef} from "react";
    export const useLinkStatus = () => ({pending: false});
    export default forwardRef(function Link({href, as, prefetch, replace, scroll, shallow, passHref,
      legacyBehavior, locale, onNavigate, onClick, ...rest}, ref) {
      const target = as || href;
      const path = typeof target === "string" ? target : target?.pathname || "/";
      return createElement("a", {...rest, ref, href: path, onClick(e) { e.preventDefault(); onClick?.(e); }});
    });
  `,
  "next/image": `
    import {createElement, forwardRef} from "react";
    export function getImageProps({src, width, height, fill, loader, quality, priority, preload, placeholder,
        blurDataURL, unoptimized, onLoadingComplete, overrideSrc, objectFit, objectPosition, style, onLoad, ...rest}) {
      const url = overrideSrc || src?.src || src;
      if (!fill && src?.width && src?.height) {
        if (width == null && height == null) ({width, height} = src);
        else if (height == null) height = Math.round(src.height * width / src.width);
        else if (width == null) width = Math.round(src.width * height / src.height);
      }
      const box = fill ? {position:"absolute", inset:0, width:"100%", height:"100%"} : {};
      return {props: {...rest, src: /^(data:image\\/|blob:)/.test(url) ? url : undefined,
        width, height, style: {...box, objectFit, objectPosition, ...style},
        onLoad(e) { onLoad?.(e); onLoadingComplete?.(e.currentTarget); }}};
    }
    export default forwardRef(function Image(props, ref) {
      return createElement("img", {...getImageProps(props).props, ref});
    });
  `,
  "next/navigation": `
    const idle = () => {};
    const router = {push:idle, replace:idle, refresh:idle, back:idle, forward:idle, prefetch:idle};
    const params = {}, search = new URLSearchParams(), segments = [];
    export const useRouter = () => router, usePathname = () => "/", useSearchParams = () => search;
    export const useParams = () => params, useSelectedLayoutSegment = () => null, useSelectedLayoutSegments = () => segments;
    const stop = () => { throw Error("This component needs a Next.js route. Open a client component inside it."); };
    export {stop as redirect, stop as permanentRedirect, stop as notFound, stop as forbidden, stop as unauthorized};
  `,
};

const programOf = (source: string) => parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] }).program;
type FontValues = ReturnType<ReturnType<typeof nextFonts>["read"]>["values"];
type Resolve = { resolve(id: string, importer: string): Promise<{ id: string } | null> };

function attribute(node: Node | null | undefined, fontFor: FontValues["get"]): string {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "JSXExpressionContainer") return attribute(node.expression, fontFor);
  if (node?.type === "TemplateLiteral")
    return node.quasis.map((q, i) => q.value.cooked + attribute(node.expressions[i], fontFor)).join("");
  if (node?.type === "CallExpression" && node.callee.type === "Identifier" && ["cn", "clsx", "classNames"].includes(node.callee.name))
    return node.arguments.map(arg => attribute(arg, fontFor)).filter(Boolean).join(" ");
  if (node?.type === "MemberExpression" && node.object.type === "Identifier" && node.property.type === "Identifier") {
    if (node.property.name === "className" || node.property.name === "variable")
      return fontFor(node.object.name)?.[node.property.name] ?? "";
  }
  return "";
}

function attributes(program: Program, fonts: FontValues, missing?: Set<string>) {
  const result = { html: "", body: "" };
  const fontFor = (key: string) => {
    if (!fonts.has(key)) missing?.add(key);
    return fonts.get(key);
  };
  function visit(it: Node) {
    if (it.type === "JSXOpeningElement" && it.name.type === "JSXIdentifier" && (it.name.name === "html" || it.name.name === "body")) {
      for (const a of it.attributes) {
        if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") continue;
        const key = a.name.name === "className" ? "class" : a.name.name;
        if (!/^(?:lang|dir|class|id|data-[\w-]+)$/.test(key)) continue;
        const value = attribute(a.value, fontFor).replaceAll('"', "&quot;");
        if (value) result[it.name.name] += " " + key + '="' + value + '"';
      }
      return;
    }
    for (const v of Object.values(it))
      for (const n of Array.isArray(v) ? v : [v]) if (n && typeof n.type === "string") visit(n);
  }
  visit(program);
  return result;
}

const mime: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".ico": "image/x-icon", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

function publicAsset(folder: string, url: string) {
  const type = mime[extname(url).toLowerCase()];
  if (!type || !/^\/(?!\/)/.test(url) || url.split("/").some(part => part.startsWith("."))) return;
  const dir = join(folder, "public");
  const path = join(dir, url);
  if (!existsSync(path) || !realpathSync(path).startsWith(dir + sep)) return;
  return "data:" + type + ";base64," + readFileSync(path).toString("base64");
}

// Defer to Vite only for a bare builtin explicitly disabled by its own
// importing package. Never inherit a browser map from a parent dependency.
function browserDisabled(importer: string, id: string) {
  if (!isBuiltin(id) || id.startsWith("node:")) return false;
  for (let dir = dirname(importer); basename(dir) !== "node_modules" && dir !== dirname(dir); dir = dirname(dir)) {
    const file = join(dir, "package.json");
    if (!existsSync(file)) continue;
    try {
      return JSON.parse(readFileSync(file, "utf8")).browser?.[id] === false;
    } catch { return false; }
  }
  return false;
}

export function nextApp(folder: string, packages: string[] = []) {
  const folders = [folder, ...packages.map(dir => resolve(folder, dir))];
  const tailwind = nextTailwind(folder);
  const fonts = nextFonts(folders);
  let issue: ComponentIssue | undefined;
  const stop = (why: Issue): never => { throw (issue = new ComponentIssue(why)); };
  const readFonts = (program: Program, file: string, code: string) => {
    try { return fonts.read(program, file, code); } catch { return stop("font"); }
  };
  const styles: string[] = [];
  const page = { styles, scripts: [] as string[], html: "", body: "" };
  // Only inspect the layout. Running it would also run its providers, data
  // loading and server code. CSS imports retain their order and resolution.
  const layout = ["app/layout", "src/app/layout", "pages/_app", "src/pages/_app"]
    .flatMap(stem => ["tsx", "jsx", "js", "ts"].map(ext => join(folder, stem + "." + ext))).find(existsSync);
  let resolveLayout: ((resolver: Resolve) => Promise<void>) | undefined;
  if (layout) {
    const source = readFileSync(layout, "utf8");
    const program = programOf(source);
    const values = readFonts(program, layout, source).values;
    const missing = new Set<string>();
    Object.assign(page, attributes(program, values, missing));
    // Resolve from the real layout. The synthetic entry can be outside the
    // tsconfig's include list, where Vite correctly ignores path aliases.
    resolveLayout = async resolver => {
      for (const it of program.body) {
        if (it.type !== "ImportDeclaration") continue;
        if (!it.specifiers.length && it.source.value.endsWith(".css")) {
          const sheet = await resolver.resolve(it.source.value, layout);
          if (!sheet) return stop("build");
          styles.push(sheet.id);
          continue;
        }
        // Only inspect modules whose font bindings the root actually uses.
        const wanted = it.specifiers.filter(s => missing.has(s.local.name));
        if (!wanted.length) continue;
        const known = await resolver.resolve(it.source.value, layout);
        if (!known || !/\.[cm]?[jt]sx?$/.test(known.id)) continue;
        const file = realpathSync(known.id);
        if (!folders.some(dir => file.startsWith(dir + sep))) continue;
        const text = readFileSync(file, "utf8");
        if (!text.includes("next/font/")) continue;
        const found = readFonts(programOf(text), file, text).values;
        for (const spec of wanted) {
          const font = spec.type === "ImportSpecifier" && spec.imported.type === "Identifier"
            ? found.get(spec.imported.name) : found.get("default");
          if (font) values.set(spec.local.name, font);
        }
      }
      if (missing.size) Object.assign(page, attributes(program, values));
    };
  }

  const virtual = new Map(Object.entries(modules).map(([id, code]) => [join(folder, "studio-" + id.replace("/", "-") + ".js"), code]));
  const plugin = {
    name: "studio-next", enforce: "pre" as const,
    buildStart(this: Resolve) { return resolveLayout?.(this); },
    resolveId(id: string, importer?: string) {
      if (serverImport(id)) {
        // Browser entry points can re-export server helpers. Keep those
        // imports external until tree shaking, never bundle a server shim.
        // Application and linked workspace imports still fail immediately.
        if (!importer?.includes("/node_modules/")) return stop("server");
        if (browserDisabled(importer, id)) return;
        return { id: "studio-server:" + id, external: true };
      }
      const name = id.replace(/\.js$/, "");
      if (Object.hasOwn(modules, name)) return join(folder, "studio-" + name.replace("/", "-") + ".js");
    },
    generateBundle(_: unknown, bundle: Record<string, { type: string; imports: string[]; dynamicImports: string[] }>) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        if ([...chunk.imports, ...chunk.dynamicImports].some(id => id.startsWith("studio-server:"))) stop("server");
      }
    },
    load(id: string) {
      if (virtual.has(id)) return virtual.get(id);
      // Static imports have Next's image data shape. Leave explicit ?url,
      // ?raw and CSS references to Vite. Read only resolved, included files.
      const type = mime[extname(id).toLowerCase()];
      if (!type?.startsWith("image/") || /[?#]/.test(id) || !existsSync(id)) return;
      const path = realpathSync(id);
      if (!folders.some(dir => path.startsWith(dir + sep))) return;
      const bytes = readFileSync(path);
      const src = "data:" + type + ";base64," + bytes.toString("base64");
      try {
        const { width, height } = imageSize(bytes);
        return "export default " + JSON.stringify({ src, width, height });
      } catch (error) {
        // An SVG without dimensions or a viewBox can still be sized by its caller.
        if (type !== "image/svg+xml") throw error;
        return "export default " + JSON.stringify({ src });
      }
    },
    transform(code: string, id: string) {
      if (tailwind && id.endsWith(".css") && !id.includes("/node_modules/"))
        return tailwind(code, id).catch(() => stop("styles"));
      if (!/\.[cm]?[jt]sx?$/.test(id) || virtual.has(id) || id.includes("/node_modules/")) return;
      let result = code;
      if (code.includes("use server") && serverModule(programOf(code))) stop("server");
      if (code.includes("next/font/")) result = readFonts(programOf(code), id, code).source;
      result = result.replace(/(\bsrc\s*=\s*\{?\s*)(["'])(\/[^"'\s]+)\2/g, (all, before, quote, url) => {
        const data = publicAsset(folder, url);
        return data ? before + quote + data + quote : all;
      });
      // Next accepts JSX in JavaScript. Compile it here, as Vite does for .jsx.
      // Left to Rolldown, a tsconfig with "jsx": "preserve" would keep the JSX.
      if (id.endsWith(".js") && folders.some(dir => id.startsWith(dir + sep)))
        return import("vite").then(({ transformWithOxc }) => transformWithOxc(result, id, { lang: "jsx", jsx: { runtime: "automatic" } }))
          .then(({ code }) => ({ code, map: null }));
      if (result !== code) return { code: result, map: null };
    },
  };
  const css = (built: string) => [...fonts.css, built.replace(/url\(\s*(['"]?)(\/[^)'"]+)\1\s*\)/g,
    (all, _, url) => { const data = publicAsset(folder, url); return data ? "url(" + data + ")" : all; })].join("\n");
  // Vite may wrap or replace a plugin's error.
  return { page, plugin, css, get fontFallback() { return fonts.fallback; }, failure: () => issue ?? new ComponentIssue("build") };
}
