import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import { isBlockedSecretPath } from "../../repo/repo-file-filter";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";
import { appEnvironment } from "./editor-install";

type Files = RenderInput["files"];

const builtin = (id: string) => /^(?:node:)?(fs|path|url|process)$/.exec(id)?.[1];

// An initial slash here marks a path we resolved *inside the archive*. It
// cannot come from a string literal. Never resolve against the host cwd or
// let normalization clamp an escape above the repository to its root.
function anchored(dir: string, ...parts: string[]) {
  const path = posix.join(dir, ...parts);
  if (path !== ".." && !path.startsWith("../") && path.length <= 512) return "/" + path;
}

// Resolve module bindings before reads. Locally defined names must not
// stand in for the built-ins, even if the declaration comes later.
function bindings(statements: Node[], dirname?: string) {
  const imports = new Map([["require", "require"], ["URL", "url.URL"], ["process", "process"]]);
  const paths = new Map<string, string>();
  if (dirname) paths.set("__dirname", "/" + dirname);
  function shadow(id?: Node | null) {
    if (id?.type === "Identifier") {
      imports.delete(id.name);
      paths.delete(id.name);
    } else if (id?.type === "ObjectPattern") {
      for (const prop of id.properties) shadow(prop.type === "RestElement" ? prop.argument : prop.value);
    } else if (id?.type === "ArrayPattern") id.elements.forEach(shadow);
    else if (id?.type === "AssignmentPattern") shadow(id.left);
    else if (id?.type === "RestElement") shadow(id.argument);
  }
  for (const statement of statements) {
    if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") shadow(statement.id);
    if (statement.type === "VariableDeclaration") {
      for (const { id } of statement.declarations) shadow(id);
    }
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    const mod = builtin(statement.source.value);
    for (const spec of statement.specifiers) {
      shadow(spec.local);
      if (!mod) continue;
      if (spec.type !== "ImportSpecifier") imports.set(spec.local.name, mod);
      else if (spec.importKind !== "type" && spec.imported.type === "Identifier")
        imports.set(spec.local.name, mod + "." + spec.imported.name);
    }
  }
  const required = (node: Node) => node.type === "CallExpression" && node.callee.type === "Identifier" &&
    imports.get(node.callee.name) === "require" && node.arguments.length === 1 && node.arguments[0].type === "StringLiteral"
    ? builtin(node.arguments[0].value) : undefined;
  const method = (node: Node) => {
    if (node.type === "Identifier") return imports.get(node.name);
    if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
      const mod = node.object.type === "Identifier" ? imports.get(node.object.name) : required(node.object);
      if (mod) return mod + "." + node.property.name;
    }
  };
  return { imports, paths, required, method };
}

/** Recognize direct, top-level fs reads, without loading config or running
 * generators. Only literal paths and known Node path operations can resolve.
 * Don't descend into functions, conditional branches or imported helpers. */
function reads(bytes: Uint8Array, file: string, root: string, predev: boolean) {
  if (bytes.length > 256_000) return [];
  const source = Buffer.from(bytes).toString();
  if (!source.includes("readFileSync")) return [];
  let program;
  try { program = parse(source, { sourceType: "unambiguous", plugins: ["typescript"] }).program; }
  catch { return []; }
  const statements = program.body.map(item => item.type === "ExportNamedDeclaration" && item.declaration ? item.declaration : item);
  const esm = file.endsWith(".mjs") || program.sourceType === "module";
  const { imports, paths, required, method } = bindings(statements, predev && esm ? undefined : posix.dirname(file));
  const helpers = new Set<string>();
  const found: string[] = [];
  const meta = (node: Node | undefined, name: string) => node?.type === "MemberExpression" && !node.computed &&
    node.object.type === "MetaProperty" && node.object.meta.name === "import" &&
    node.property.type === "Identifier" && node.property.name === name;
  const relativeUrl = (node?: Node) => node?.type === "NewExpression" && method(node.callee) === "url.URL" &&
    meta(node.arguments[1], "url") ? node.arguments[0] : undefined;

  function inspect(node: Node | null | undefined, depth = 0): string | undefined {
    if (!node || depth > 16) return;
    const visit = (n: Node) => inspect(n, depth + 1);
    if (node.type === "StringLiteral" && node.value.length <= 512 && /^(?!\/)[\w./-]+$/.test(node.value)) return node.value;
    if (node.type === "Identifier") return paths.get(node.name);
    if (meta(node, "dirname")) return "/" + posix.dirname(file);
    if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      visit(node.object);
      return;
    }
    if (node.type === "BinaryExpression") {
      visit(node.left);
      visit(node.right);
      return;
    }
    if (node.type === "ObjectExpression") {
      for (const prop of node.properties) if (prop.type === "ObjectProperty") visit(prop.value);
      return;
    }
    if (node.type === "AssignmentExpression" && node.operator === "=") {
      visit(node.right);
      return;
    }
    // predev starts with env -i. Only the fallback of an absent variable
    // can name a directory. Never read a variable from the Studio process.
    if (predev && node.type === "LogicalExpression" && ["||", "??"].includes(node.operator)) {
      const { left } = node;
      if (left.type === "MemberExpression" && !left.computed && left.property.type === "Identifier" && method(left.object) === "process.env") {
        const key = left.property.name;
        if (!appEnvironment.some(pair => pair.startsWith(key + "="))) return visit(node.right);
      }
      return;
    }
    const relative = relativeUrl(node);
    if (relative) {
      const path = visit(relative);
      if (path && !path.startsWith("/")) return anchored(posix.dirname(file), path);
    }
    if (node.type !== "CallExpression") return;
    const fn = method(node.callee);
    const args = node.arguments.map(visit);
    const first = args[0];
    if (fn === "process.cwd" && !args.length) return "/" + root;
    if (fn === "fs.readFileSync" && first) {
      const path = first.startsWith("/") ? first : anchored(root, first);
      if (path?.endsWith(".css")) found.push(path.slice(1));
    } else if (fn === "url.fileURLToPath") {
      if (meta(node.arguments[0], "url")) return "/" + file;
      if (relativeUrl(node.arguments[0])) return first;
    } else if (fn === "path.dirname" && first && first !== "/." && first !== "/") return posix.dirname(first);
    else if ((fn === "path.join" || fn === "path.resolve") && first && args.length <= 16) {
      const rest = args.slice(1);
      if (!rest.every((part): part is string => !!part && !part.startsWith("/"))) return;
      if (first.startsWith("/")) return anchored(first.slice(1), ...rest);
      if (fn === "path.resolve") return anchored(root, first, ...rest);
      const path = posix.join(first, ...rest);
      if (path.length <= 512) return path;
    } else if (node.callee.type === "Identifier" && helpers.has(node.callee.name) && first && !first.startsWith("/"))
      return anchored(posix.dirname(file), first);
    else visit(node.callee);
  }

  for (const statement of statements) {
    if (statement.type === "ExpressionStatement") inspect(statement.expression);
    if (statement.type === "ExportDefaultDeclaration") inspect(statement.declaration);
    if (statement.type !== "VariableDeclaration") continue;
    for (const { id, init } of statement.declarations) {
      const value = inspect(init);
      if (statement.kind !== "const" || !init) continue;
      const mod = required(init);
      if (mod && id.type === "ObjectPattern") {
        for (const prop of id.properties)
          if (prop.type === "ObjectProperty" && !prop.computed && prop.key.type === "Identifier" && prop.value.type === "Identifier")
            imports.set(prop.value.name, mod + "." + prop.key.name);
      }
      if (id.type !== "Identifier") continue;
      if (mod) imports.set(id.name, mod);
      if (value) paths.set(id.name, value);
      // const here = p => fileURLToPath(new URL(p, import.meta.url))
      if (init.type !== "ArrowFunctionExpression" || init.async || init.params.length !== 1 || init.params[0].type !== "Identifier") continue;
      const call = init.body;
      if (call.type !== "CallExpression" || method(call.callee) !== "url.fileURLToPath") continue;
      const param = relativeUrl(call.arguments[0]);
      if (param?.type === "Identifier" && param.name === init.params[0].name) helpers.add(id.name);
    }
  }
  return found;
}

/** The settings Vite loads, in the order it looks for them. */
export const viteConfig = (files: Files, prefix: string) =>
  ["js", "mjs", "ts", "cjs", "mts", "cts"].map(ext => prefix + "vite.config." + ext).find(path => Object.hasOwn(files, path));

/** Inspect only Vite's first config and the exact scripts accepted by preparation().
 * A read never adds a directory, a package, or a second executable. */
export function editorStyles(files: Files, root: string, framework: string, generators: string[], skipped: string[]) {
  const prefix = root + "/";
  const config = framework === "vite" && viteConfig(files, prefix);
  const candidates = new Set(config ? reads(files[config], config, root, false) : []);
  for (const script of generators) {
    const file = prefix + script;
    for (const path of reads(files[file], file, root, true)) candidates.add(path);
  }
  const omitted = new Set(skipped);
  // Keep sibling packages out of both the upload and the list of omissions,
  // even when a sibling's manifest was itself removed by the secret filter.
  const inPackage = (path: string) => {
    for (let dir = posix.dirname(path); dir !== "." && !root.startsWith(dir + "/"); dir = posix.dirname(dir)) {
      const manifest = dir + "/package.json";
      if (Object.hasOwn(files, manifest) || omitted.has(manifest)) return true;
    }
    return false;
  };
  const requested = new Set<string>();
  const included: string[] = [];
  let bytes = 0;
  for (const path of candidates) {
    if (path.startsWith(prefix) || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.css$/.test(path)) continue;
    if (inPackage(path)) continue;
    requested.add(path);
    if (omitted.has(path) || !Object.hasOwn(files, path) || isBlockedSecretPath(path)) continue;
    bytes += files[path].length;
    included.push(path);
    if (included.length > 16 || bytes > 2_000_000 || included.join(", ").length > 1600)
      throw new CloudError("Too many shared styles for this component.", 413);
  }
  return { included: included.sort(), requested };
}
