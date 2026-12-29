import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, resolve, sep } from "node:path";
import type { Node, Program } from "@babel/types";

type Font = { className: string; variable?: string; style: { fontFamily: string; fontWeight?: number; fontStyle?: string } };
type Options = {
  variable?: string; src?: string | { src: string; weight?: string; style?: string }[];
  weight?: string | string[]; style?: string | string[]; subsets?: string[]; axes?: string[];
};
type Face = { path: string; weight: string; style: string };
const unavailable = () => new Error("Unsupported offline font");

// next/font requires literal options. Never evaluate project code to discover them.
function literal(node: Node | null | undefined): unknown {
  if (node?.type === "StringLiteral" || node?.type === "NumericLiteral" || node?.type === "BooleanLiteral") return node.value;
  if (node?.type === "ArrayExpression") return node.elements.map(literal);
  if (node?.type === "ObjectExpression") return Object.fromEntries(node.properties.map(p => {
    if (p.type === "ObjectProperty" && !p.computed && (p.key.type === "Identifier" || p.key.type === "StringLiteral"))
      return [p.key.type === "Identifier" ? p.key.name : p.key.value, literal(p.value)];
    throw unavailable();
  }));
  throw unavailable();
}

function local(folders: string[], file: string, opts: Options): Face[] {
  if (!opts.src) throw unavailable();
  return [opts.src].flat().map(entry => {
    const { src, weight, style } = typeof entry === "string" ? { ...opts, src: entry } : entry;
    const path = realpathSync(resolve(dirname(file), src));
    if (!folders.some(folder => path.startsWith(folder + sep)) || !/\.(woff2?|otf|ttf)$/i.test(path)) throw unavailable();
    return { path, weight: String(weight ?? "400"), style: String(style ?? "normal") };
  });
}

// Google fonts are available only from the offline Fontsource files installed
// under the builder's lock or by the app. No remote CSS, URL or dynamic install.
function google(file: string, family: string, opts: Options): Face[] {
  const slug = family.toLowerCase().replaceAll("_", "-");
  if (!/^[a-z0-9-]+$/.test(slug)) throw unavailable();
  const axis = Array.isArray(opts.axes) && opts.axes.includes("opsz") ? "standard" : "wght";
  const roots = [createRequire(import.meta.url), createRequire(file)];
  const faces: Face[] = [];
  for (const style of [opts.style ?? "normal"].flat()) {
    if (style !== "normal" && style !== "italic") throw unavailable();
    for (const subset of [opts.subsets ?? "latin"].flat()) {
      if (!/^[a-z0-9-]+$/.test(subset)) throw unavailable();
      const base = slug + "/files/" + slug + "-" + subset + "-";
      const suffix = "-" + style + ".woff2";
      const find = (name: string) => {
        for (const req of roots) {
          try { return req.resolve(name); } catch {}
        }
      };
      const variable = find("@fontsource-variable/" + base + axis + suffix);
      if (variable) {
        const css = readFileSync(resolve(dirname(variable), "..", axis + ".css"), "utf8");
        const weight = /font-weight:\s*([\d ]+);/.exec(css)?.[1];
        if (!weight) throw unavailable();
        faces.push({ path: variable, weight, style });
      } else {
        for (const weight of [opts.weight ?? "400"].flat()) {
          if (!/^\d{1,4}$/.test(weight)) throw unavailable();
          const path = find("@fontsource/" + base + weight + suffix);
          if (!path) throw unavailable();
          faces.push({ path, weight: String(weight), style });
        }
      }
    }
  }
  return faces;
}

export function nextFonts(folders: string[]) {
  const css = new Set<string>();
  const fonts = new Map<string, Font>();
  let fallback = false;
  function make(file: string, family: string, opts: Options): Font {
    const key = JSON.stringify([family, opts, family === "local" ? file : ""]);
    const cached = fonts.get(key);
    if (cached) return cached;
    const id = "studio-font-" + fonts.size;
    let name = family === "local" ? id : family.replaceAll("_", " ");
    let faces: Face[];
    if (family === "local") {
      faces = local(folders, file, opts);
      if (!faces.length) throw unavailable();
    } else {
      try { faces = google(file, family, opts); } catch { faces = []; }
      if (!faces.length) {
        fallback = true;
        name = "system-ui";
      }
    }
    for (const { path, weight, style } of faces) {
      if (!/^(?:normal|bold|\d{1,4}(?: \d{1,4})?)$/.test(weight) || !/^(?:normal|italic|oblique)$/.test(style)) throw unavailable();
      // Keep Fontsource's copyright and license with the embedded fonts.
      const license = resolve(dirname(path), "..", "LICENSE");
      if (family !== "local" && existsSync(license))
        css.add("/*! " + readFileSync(license, "utf8").replaceAll("*/", "* /") + " */");
      const uri = "data:font/" + extname(path).slice(1) + ";base64," + readFileSync(path).toString("base64");
      css.add("@font-face{font-family:'" + name + "';src:url(" + uri + ");font-style:" + style + ";font-weight:" + weight + ";font-display:swap}");
    }
    const font: Font = { className: id, style: { fontFamily: name } };
    // Generic families must be unquoted in both rules and CSS variables.
    const cssFamily = faces.length ? "'" + name + "'" : name;
    let rule = "font-family:" + cssFamily;
    if (typeof opts.weight === "string" && /^\d{1,4}$/.test(opts.weight)) rule += ";font-weight:" + (font.style.fontWeight = +opts.weight);
    if (typeof opts.style === "string" && /^(normal|italic|oblique)$/.test(opts.style)) rule += ";font-style:" + (font.style.fontStyle = opts.style);
    css.add("." + id + "{" + rule + "}");
    if (opts.variable && /^--[\w-]+$/.test(opts.variable)) {
      font.variable = id + "-variable";
      css.add("." + font.variable + "{" + opts.variable + ":" + cssFamily + "}");
    }
    fonts.set(key, font);
    return font;
  }

  /** For the layout read only its bindings. For a component replace the calls
   * after JSX instrumentation, so edited offsets still refer to the real file. */
  function read(program: Program, file: string, source: string) {
    const imports = new Map<string, string>();
    const values = new Map<string, Font>();
    const replacements: { start: number; end: number; text: string }[] = [];
    for (const it of program.body) {
      if (it.type !== "ImportDeclaration" || !/^next\/font\/(google|local)$/.test(it.source.value)) continue;
      for (const spec of it.specifiers) {
        if (spec.type === "ImportDefaultSpecifier") imports.set(spec.local.name, "local");
        if (spec.type === "ImportSpecifier" && spec.imported.type === "Identifier") imports.set(spec.local.name, spec.imported.name);
      }
      replacements.push({ start: it.start!, end: it.end!, text: "" });
    }
    for (const it of program.body) {
      const decl = it.type === "ExportNamedDeclaration" ? it.declaration : it;
      if (decl?.type !== "VariableDeclaration") continue;
      for (const { id, init } of decl.declarations) {
        if (id.type !== "Identifier" || init?.type !== "CallExpression" || init.callee.type !== "Identifier") continue;
        const family = imports.get(init.callee.name);
        if (!family) continue;
        const value = make(file, family, (init.arguments.length ? literal(init.arguments[0]) : {}) as Options);
        values.set(id.name, value);
        replacements.push({ start: init.start!, end: init.end!, text: JSON.stringify(value) });
      }
    }
    for (const it of program.body) {
      if (it.type === "ExportDefaultDeclaration" && it.declaration.type === "Identifier") {
        const font = values.get(it.declaration.name);
        if (font) values.set("default", font);
      }
    }
    for (const { start, end, text } of replacements.sort((a, b) => b.start - a.start))
      source = source.slice(0, start) + text + source.slice(end);
    return { values, source };
  }
  return { read, css, get fallback() { return fallback; } };
}
