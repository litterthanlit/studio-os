import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import { parse } from "@babel/parser";
import type { Node, Program } from "@babel/types";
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
      const box = fill ? {position:"absolute", inset:0, width:"100%", height:"100%"} : {};
      return {props: {...rest, src: /^(data:image\\/|blob:)/.test(url) ? url : undefined,
        width: width ?? src?.width, height: height ?? src?.height, style: {...box, objectFit, objectPosition, ...style},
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

function attribute(node: Node | null | undefined, fonts: FontValues): string {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "JSXExpressionContainer") return attribute(node.expression, fonts);
  if (node?.type === "TemplateLiteral")
    return node.quasis.map((q, i) => q.value.cooked + attribute(node.expressions[i], fonts)).join("");
  if (node?.type === "MemberExpression" && node.object.type === "Identifier" && node.property.type === "Identifier") {
    const font = fonts.get(node.object.name);
    if (node.property.name === "className" || node.property.name === "variable") return font?.[node.property.name] ?? "";
  }
  return "";
}

function attributes(program: Program, fonts: FontValues) {
  const result = { html: "", body: "" };
  function visit(it: Node) {
    if (it.type === "JSXOpeningElement" && it.name.type === "JSXIdentifier" && (it.name.name === "html" || it.name.name === "body")) {
      for (const a of it.attributes) {
        if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") continue;
        const key = a.name.name === "className" ? "class" : a.name.name;
        if (!/^(?:lang|dir|class|id|data-[\w-]+)$/.test(key)) continue;
        const value = attribute(a.value, fonts).replaceAll('"', "&quot;");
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
  ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

function publicAsset(folder: string, url: string) {
  const type = mime[extname(url).toLowerCase()];
  if (!type || !/^\/(?!\/)/.test(url) || url.split("/").some(part => part.startsWith("."))) return;
  const dir = join(folder, "public");
  const path = join(dir, url);
  if (!existsSync(path) || !realpathSync(path).startsWith(dir + sep)) return;
  return "data:" + type + ";base64," + readFileSync(path).toString("base64");
}

export function nextApp(folder: string) {
  const fonts = nextFonts(folder);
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
  if (layout) {
    const source = readFileSync(layout, "utf8");
    const program = programOf(source);
    for (const it of program.body) {
      if (it.type !== "ImportDeclaration" || it.specifiers.length || !it.source.value.endsWith(".css")) continue;
      const path = it.source.value;
      styles.push(path.startsWith(".") ? join(dirname(layout), path) : path);
    }
    Object.assign(page, attributes(program, readFonts(program, layout, source).values));
  }

  const virtual = new Map(Object.entries(modules).map(([id, code]) => [join(folder, "studio-" + id.replace("/", "-") + ".js"), code]));
  const plugin = {
    name: "studio-next", enforce: "pre" as const,
    resolveId(id: string) {
      if (serverImport(id)) stop("server");
      const name = id.replace(/\.js$/, "");
      if (Object.hasOwn(modules, name)) return join(folder, "studio-" + name.replace("/", "-") + ".js");
    },
    load(id: string) { return virtual.get(id); },
    transform(code: string, id: string) {
      if (!/\.[cm]?[jt]sx?$/.test(id) || virtual.has(id) || id.includes("/node_modules/")) return;
      let result = code;
      if (code.includes("use server") && serverModule(programOf(code))) stop("server");
      if (code.includes("next/font/")) result = readFonts(programOf(code), id, code).source;
      result = result.replace(/(\bsrc\s*=\s*\{?\s*)(["'])(\/[^"'\s]+)\2/g, (all, before, quote, url) => {
        const data = publicAsset(folder, url);
        return data ? before + quote + data + quote : all;
      });
      if (result !== code) return { code: result, map: null };
    },
  };
  const css = (built: string) => [...fonts.css, built.replace(/url\(\s*(['"]?)(\/[^)'"]+)\1\s*\)/g,
    (all, _, url) => { const data = publicAsset(folder, url); return data ? "url(" + data + ")" : all; })].join("\n");
  // Vite may wrap or replace a plugin's error.
  return { page, plugin, css, failure: () => issue ?? new ComponentIssue("build") };
}
