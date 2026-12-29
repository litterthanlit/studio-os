import { Module } from "node:module";
import { posix } from "node:path";
import { parse, type ImportDeclaration, type ObjectExpression } from "acorn";
import { prepareScene } from "../runner/scene";
import { unsupported, type Binding, type Files, type InstrumentSession } from "./bindings";
import type { InstrumentProgram } from "./types";

function script(text: string) {
  // Node's strip-only API neither resolves imports nor reads tsconfig. No
  // loader, transpiler plugin, build hook or code from the project runs here.
  const strip = (Module as typeof Module & { stripTypeScriptTypes?: (s: string) => string }).stripTypeScriptTypes;
  if (!strip || Buffer.byteLength(text) > 400_000) unsupported();
  const code = strip(text);
  return { code, body: parse(code, { ecmaVersion: "latest", sourceType: "module" }).body };
}

export function sceneInfo(files: Files, { route, rootPath }: InstrumentSession) {
  const prepared = prepareScene(files, rootPath);
  if (!prepared) unsupported();
  const name = route.slice("/_studio/scene/".length) || prepared.presets[0];
  const paths = prepared.scene.paths;
  const engine = paths.find((p) => p.endsWith("/src/engine.ts") || p === "src/engine.ts");
  if (!engine || !prepared.presets.includes(name)) unsupported();
  const dir = posix.dirname(engine);
  const preset = paths.find(
    (p) =>
      p.startsWith(dir + "/presets/") &&
      new RegExp("^export const " + name + "\\s*:\\s*GradientConfig\\s*=\\s*\\{", "m").test(
        Buffer.from(files[p]).toString("utf8"),
      ),
  );
  if (!preset) unsupported();
  return { name, dir, preset, paths, plan: prepared.plan.digest };
}

export function presetObject(text: string, name: string): ObjectExpression {
  for (const statement of script(text).body) {
    if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") continue;
    for (const variable of statement.declaration.declarations) {
      if (variable.id.type === "Identifier" && variable.id.name === name && variable.init?.type === "ObjectExpression")
        return variable.init;
    }
  }
  unsupported();
}

// Compile only the closed module graph the approved scene runner already
// recognized. Use module IDs into a generated array, never file or URL imports.
export function sceneProgram(binding: Binding, session: InstrumentSession, original: Files): InstrumentProgram {
  const { exact, marked, controls } = binding;
  const { name, dir, preset, paths, plan } = sceneInfo(exact, session);
  if (!session.paths.includes(preset)) unsupported();
  if (original !== exact && sceneInfo(original, session).plan !== plan) unsupported();
  const index = new Map<string, number>();
  const modules: string[] = [];
  let bytes = 0;
  let seekable = true;
  let selected = false;

  function dependency(from: string, statement: ImportDeclaration) {
    const spec = statement.source.value;
    if (typeof spec !== "string" || statement.attributes.length) unsupported();
    const sibling = /^@[\w-]+\/([\w-]+)\/enums$/.exec(spec);
    const path = sibling
      ? posix.join(dir, "../../", sibling[1], "src/enums.ts")
      : /^(?:\.\.?\/)+[\w/-]+(?:\.glsl)?$/.test(spec)
        ? posix.join(posix.dirname(from), spec + (spec.endsWith(".glsl") ? "" : ".ts"))
        : unsupported();
    const moduleRef = bundle(path);
    return statement.specifiers
      .map((specifier) => {
        const field =
          specifier.type === "ImportNamespaceSpecifier"
            ? ""
            : specifier.type === "ImportDefaultSpecifier"
              ? ".default"
              : specifier.imported.type === "Identifier"
                ? "." + specifier.imported.name
                : unsupported();
        return "const " + specifier.local.name + " = " + moduleRef + field + ";";
      })
      .join("\n");
  }

  function bundle(path: string): string {
    if (!paths.includes(path) || !Object.hasOwn(marked, path)) unsupported();
    const seen = index.get(path);
    if (seen !== undefined) return seen < 0 ? unsupported() : "__studioModules[" + seen + "]";
    index.set(path, -1);
    const data = Buffer.from(marked[path]);
    if ((bytes += data.length) > 1_000_000) unsupported();
    const text = data.toString("utf8");
    if (data.includes(0) || !data.equals(Buffer.from(text))) unsupported();
    let result: string;
    if (path.endsWith(".glsl")) {
      result = "{default:" + JSON.stringify(text) + "}";
    } else {
      const { code, body } = script(text);
      if (/\b(?:__studioValues|__studioModules)\b/.test(code)) unsupported();
      if (/\b(?:Math\.random|Date\.now|crypto\.getRandomValues)\s*\(/.test(code)) seekable = false;
      const names: string[] = [],
        imports: string[] = [],
        lines: string[] = [];
      for (const node of body) {
        if (node.type === "ImportDeclaration") {
          imports.push(dependency(path, node));
        } else if (node.type === "ExportNamedDeclaration") {
          const decl = node.declaration;
          if (!decl) unsupported();
          let line = code.slice(decl.start, decl.end);
          if (decl.type === "VariableDeclaration") {
            for (const variable of decl.declarations) {
              if (variable.id.type !== "Identifier") unsupported();
              names.push(variable.id.name);
              if (path === preset && variable.id.name === name) {
                if (variable.init?.type !== "ObjectExpression" || selected) unsupported();
                const { start, end } = variable.init;
                const object = code.slice(start, end);
                if (/\b(?:feedback|trail|imageData|distortionMapData|textMaskEnabled)\b/.test(object)) seekable = false;
                // Rewrite this exact initializer, even if a sibling has the same bytes.
                line =
                  code.slice(decl.start, start) + "() => (" + binding.bind(object) + ")" + code.slice(end, decl.end);
                selected = true;
              }
            }
          } else if (decl.id) names.push(decl.id.name);
          else unsupported();
          lines.push(line);
        } else if (node.type === "ExportAllDeclaration" || node.type === "ExportDefaultDeclaration") {
          unsupported();
        } else lines.push(code.slice(node.start, node.end));
      }
      result = "(() => {\n" + [...imports, ...lines, "return {" + names.join(",") + "};"].join("\n") + "\n})()";
    }
    const position = modules.push("__studioModules.push(" + result + ");") - 1;
    index.set(path, position);
    return "__studioModules[" + position + "]";
  }
  const engine = bundle(dir + "/engine.ts");
  const config = bundle(dir + "/config.ts");
  const moduleRef = bundle(preset);
  if (!selected) unsupported();
  const source = `(canvas, __studioValues) => {
    "use strict";
    const window = { devicePixelRatio: 1 };
    const __studioModules = [];
    ${modules.join("\n")}
    const engine = new ${engine}.GradientEngine(canvas, { preserveDrawingBuffer: true });
    engine.resize(640, 400);
    const keys = ${JSON.stringify(controls)};
    let last = [], state;
    return timeMs => {
      if (!state || keys.some((k,i) => __studioValues[k] !== last[i])) {
        last = keys.map(k => __studioValues[k]);
        state = ${config}.resolveConfig(${moduleRef}[${JSON.stringify(name)}]());
      }
      engine.setElapsedTime(timeMs / 1000);
      return !!engine.render(state);
    };
  }`;
  parse("(" + source + ")", { ecmaVersion: "latest" });
  return { kind: "shader", source, controls, width: 640, height: 400, timeMs: 1000, isSeekable: seekable };
}
