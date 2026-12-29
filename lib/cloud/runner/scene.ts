import { posix } from "node:path";
import { CloudError, digest, editable } from "../edits";
import type { RenderInput } from "../types";
import type { LaunchPlan } from "./plan";
import { sceneClient, sceneServer } from "./scene-runtime";

type Files = RenderInput["files"];
export type ScenePreparation = {
  plan: LaunchPlan;
  args: string[];
  prefix: string;
  pkg: typeof pkg;
  lock: typeof lock;
  styles: string[];
  modules: string[];
  generators: string[];
  scene: { paths: string[]; entry: { path: string; content: Buffer } };
};

const pkg = { dependencies: { typescript: "5.9.3" } };
const lock = {
  lockfileVersion: 3,
  packages: {
    "": pkg,
    "node_modules/typescript": {
      version: pkg.dependencies.typescript,
      resolved: "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz",
      integrity:
        "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==",
      bin: { tsc: "bin/tsc", tsserver: "bin/tsserver" },
    },
  },
};

const declaration = /^export const ([A-Za-z][\w]{0,63})\s*:\s*GradientConfig\s*=\s*\{/gm;
const modulePath = /^(?:[\w-]+\/){1,8}[\w-]+\.(?:ts|glsl)$/;

function sourceText(files: Files, path: string) {
  const bytes = files[path];
  if (!bytes || bytes.byteLength > 1_000_000) throw new CloudError("Missing or oversized shader source.");
  return Buffer.from(bytes).toString("utf8");
}

/** Detect a standalone GradientEngine at the selected root. Only static source
 * imports under its src/ and sibling workspace enum modules are eligible. No
 * project compiler settings, scripts, dependency declarations or server code. */
export function prepareScene(
  files: Files,
  rootPath: string,
): (ScenePreparation & { presets: string[] }) | null {
  const prefix = rootPath ? rootPath + "/" : "";
  if (rootPath.length > 256 || !editable(prefix + "src/engine.ts", rootPath))
    throw new CloudError("Choose a valid shader root.");
  const names = Object.keys(files)
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .sort();
  const engines = names.filter((p) => /^(?:[\w-]+\/){0,3}src\/engine\.ts$/.test(p));
  if (engines.length !== 1) return null;
  const read = (path: string) => sourceText(files, prefix + path);
  const source = engines[0].slice(0, -"engine.ts".length);
  const config = source + "config.ts";
  const engine = read(engines[0]);
  if (
    !/^export class GradientEngine\b/m.test(engine) ||
    !["setElapsedTime", "render", "startLoop", "resize"].every((method) => engine.includes(method + "(")) ||
    !Object.hasOwn(files, prefix + config) ||
    !/^export function resolveConfig\(/m.test(read(config))
  )
    return null;

  const presets = new Map<string, string>();
  const pending = new Set([engines[0], config]);
  const dir = source + "presets/";
  for (const path of names) {
    if (!path.startsWith(dir) || !/^[\w-]+\.ts$/.test(path.slice(dir.length))) continue;
    for (const [, name] of read(path).matchAll(declaration)) {
      if (presets.has(name) || presets.size >= 64)
        throw new CloudError("Ambiguous or oversized preset list.");
      presets.set(name, path);
      pending.add(path);
    }
  }
  if (!presets.size) return null;
  const imports: Record<string, string> = {};
  let total = 0;
  for (const path of pending) {
    if (!modulePath.test(path) || !editable(prefix + path, rootPath) || pending.size > 64)
      throw new CloudError("Unsupported shader module path.");
    const text = read(path);
    if ((total += files[prefix + path].byteLength) > 4_000_000)
      throw new CloudError("Shader runtime too large.");
    if (path.endsWith(".glsl")) continue;
    for (const [, spec] of text.matchAll(/^import\b[^"';]{1,2048}\bfrom[ \t]+["']([^"'\r\n]{1,256})["']/gm)) {
      if (spec.startsWith(".")) {
        const child = posix.join(posix.dirname(path), spec);
        if (!child.startsWith(source)) throw new CloudError("Shader import outside the runtime.");
        pending.add(child.endsWith(".glsl") ? child : child + ".ts");
        continue;
      }
      const match = /^(@[\w-]+\/([\w-]+))\/enums$/.exec(spec);
      if (!match || source === "src/" || match[2] === "node_modules")
        throw new CloudError("Only standalone shader runtimes are supported.");
      if (Object.hasOwn(imports, spec)) continue;
      const sibling = posix.join(source, "../../", match[2]);
      const manifest = read(sibling + "/package.json");
      let metadata;
      try {
        metadata = JSON.parse(manifest);
      } catch {
        throw new CloudError("Invalid shader workspace metadata.");
      }
      if (metadata?.name !== match[1] || metadata.exports?.["./enums"] !== "./src/enums.ts")
        throw new CloudError("Unsupported shader workspace export.");
      const enums = sibling + "/src/enums";
      imports[spec] = "/" + enums;
      pending.add(enums + ".ts");
    }
  }
  if (![...pending].some((path) => path.endsWith(".glsl"))) return null;
  const paths = [...pending].sort();
  const entry = "studio-scene.mjs";
  if (Object.hasOwn(files, prefix + entry)) throw new CloudError("Reserved shader preview path.");
  const client =
    "const { source, presets } = " + JSON.stringify({ source, presets: [...presets] }) + ";\n" + sceneClient;
  const settings = { paths, imports, presets: [...presets], client };
  const server =
    "const { paths, imports, presets, client } = " + JSON.stringify(settings) + ";\n" + sceneServer;
  const install =
    "npm ci --ignore-scripts (Studio compiler only, TypeScript " + pkg.dependencies.typescript + ")";
  const command =
    "node " + entry + "\nRun the project's isolated WebGL preset in Chromium. No editor or package scripts.";
  return {
    plan: { command, install, digest: digest([prefix, command, install, lock, server]) },
    args: [entry],
    prefix,
    pkg,
    lock,
    generators: [],
    styles: [],
    modules: [],
    scene: {
      paths: paths.map((p) => prefix + p),
      entry: { path: prefix + entry, content: Buffer.from(server) },
    },
    presets: [...presets.keys()],
  };
}
