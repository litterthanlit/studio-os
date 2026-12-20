// A deliberately narrow adapter for tracked, zero-prop React examples. Mount the
// example itself so its imports, CSS, providers and sibling usages all participate.
import { execFileSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import type { BehaviorAssertion } from "./verification-contract";
import type { DiscoveredFixtureBundle, FixtureDiscoveryInput } from "./verification-descriptor";
import { RepositoryFixtureSchema } from "@/tests/live-component-verifier/contract/fixture";
import { sha256Hex, stableSerialize } from "@/tests/live-component-verifier/contract/decision";

const dir = ".studio-verify";

function isSafeRepoPath(p: string): boolean {
  if (!p || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  const segments = p.split("/");
  return segments.every(
    (seg) => seg.length > 0 && seg !== "." && seg !== ".." && /^[a-zA-Z0-9._()[\]@+-]+$/.test(seg),
  );
}

function importsComponent(file: ts.SourceFile, modulePath: string, name: string, root?: string) {
  return file.statements.some((node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return false;
    const spec = node.moduleSpecifier.text;
    const resolved = spec.startsWith(".")
      ? [path.posix.join(path.posix.dirname(file.fileName), spec)]
      : spec.startsWith("@/")
        ? root && root !== "."
          ? [path.posix.join(root, spec.slice(2)), path.posix.join(root, "src", spec.slice(2))]
          : [spec.slice(2), path.posix.join("src", spec.slice(2))]
        : [];
    if (!resolved.includes(modulePath) && !resolved.includes(modulePath.replace(/\.[tj]sx$/, "")))
      return false;
    const clause = node.importClause;
    const named = clause?.namedBindings;
    return (
      clause?.name?.text === name ||
      (named &&
        ts.isNamedImports(named) &&
        named.elements.some((e) => !e.propertyName && e.name.text === name))
    );
  });
}

export function pinnedExampleImports(source: string, example: string, input: FixtureDiscoveryInput) {
  const file = ts.createSourceFile(example, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return importsComponent(file, input.modulePath!, input.exportName!, input.packageRoot);
}

function staticMount(source: string, example: string, modulePath: string, name: string, root?: string) {
  const file = ts.createSourceFile(example, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (!importsComponent(file, modulePath, name, root)) return;
  const exports = file.statements
    .filter(ts.isFunctionDeclaration)
    .filter(
      (fn) =>
        fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        fn.parameters.length === 0 &&
        fn.name &&
        /^[A-Z]\w*$/.test(fn.name.text),
    );
  const fn = exports[0];
  if (exports.length !== 1 || !fn?.body || !fn.name) return;
  const returns = fn.body.statements.filter(ts.isReturnStatement);
  if (returns.length !== 1 || !returns[0]?.expression) return;
  let rootNode: ts.Expression = returns[0].expression;
  while (ts.isParenthesizedExpression(rootNode)) rootNode = rootNode.expression;
  // Walk past static wrappers (including a provider), then require a single row
  // of literal, non-conditional instances with no spread props or list expansion.
  const labels: string[] = [];
  while (ts.isJsxElement(rootNode) || ts.isJsxFragment(rootNode)) {
    const children: ts.JsxChild[] = rootNode.children.filter((c) => !ts.isJsxText(c) || !!c.text.trim());
    if (!children.length || children.length > 32 || !children.every(ts.isJsxElement)) return;
    if (children.length === 1 && children[0]!.openingElement.tagName.getText(file) !== name) {
      rootNode = children[0]!;
      continue;
    }
    for (const child of children) {
      const open = child.openingElement;
      const text = child.children[0];
      if (
        open.tagName.getText(file) !== name ||
        open.attributes.properties.some(ts.isJsxSpreadAttribute) ||
        child.children.length !== 1 ||
        !text ||
        !ts.isJsxText(text) ||
        !text.text.trim()
      )
        return;
      labels.push(text.text.trim().replace(/\s+/g, " "));
    }
    break;
  }
  if (!labels.length || new Set(labels).size !== labels.length) return;
  return {
    labels,
    symbol: fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      ? "Example"
      : `{ ${fn.name.text} as Example }`,
  };
}

// Fixed build process, no repository scripts, config plugins, or shell interpolation.
// Dependencies come from the pre-provisioned package directory supplied to the verifier.
function buildScript(symbol: string, examplePath: string) {
  const entry = `import {createRoot} from "react-dom/client";
import ${symbol} from ${JSON.stringify("./" + examplePath)};
createRoot(document.getElementById("root")).render(<Example />);`;
  return `const fs = require("node:fs");
const path = require("node:path");
const cwdReal = fs.realpathSync(process.cwd());
const roots = [cwdReal, fs.realpathSync("node_modules")];
const exts = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
require("esbuild").build({
  stdin: { contents: ${JSON.stringify(entry)}, loader: "tsx", resolveDir: cwdReal },
  bundle: true, jsx: "automatic", platform: "browser", tsconfigRaw: {},
  plugins: [{ name: "local-files", setup(build) {
    build.onResolve({filter: /^@\\//}, ({path: spec}) => {
      const sub = spec.slice(2);
      for (const base of [path.join(cwdReal, "src", sub), path.join(cwdReal, sub)]) {
        for (const ext of exts) {
          const cand = base + ext;
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { path: cand };
        }
      }
      return undefined;
    });
    build.onLoad({filter: /.*/, namespace: "file"}, ({path: file}) => {
      const real = fs.realpathSync(file);
      if (!roots.some(root => real.startsWith(root + path.sep))) {
        return { errors: [{text: "Import outside the provisioned package"}] };
      }
    });
  }}],
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: ".studio-verify/dist/app.js"
}).then(() => {
  if (!fs.existsSync(".studio-verify/dist/app.css")) fs.writeFileSync(".studio-verify/dist/app.css", "");
}).catch(() => { process.exitCode = 1; });
`;
}

export function generateReactSetup(
  input: FixtureDiscoveryInput,
): Pick<DiscoveredFixtureBundle, "fixture" | "harness" | "recipe"> | undefined {
  const { baseRepoPath, baseSha, modulePath, exportName, targetFiles, bindingId } = input;
  const root = input.packageRoot || ".";
  const prefix = root === "." ? "" : root + "/";
  const example = targetFiles?.[0];
  const prop = /^prop:([a-z][a-z0-9-]*)$/.exec(bindingId ?? "")?.[1];
  if (
    !baseRepoPath ||
    !baseSha ||
    !/^[0-9a-f]{40}$/.test(baseSha) ||
    !prop ||
    !modulePath ||
    !example ||
    !exportName ||
    !/^[A-Z]\w*$/.test(exportName) ||
    input.scope !== "this-use" ||
    targetFiles?.length !== 1 ||
    ![example, modulePath].every((p) => isSafeRepoPath(p) && p.startsWith(prefix) && /\.[jt]sx$/.test(p))
  ) {
    return;
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: baseRepoPath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const read = (file: string) => git("cat-file", "blob", `${baseSha}:${file}`);
  const tree = git("ls-tree", "-r", baseSha, "--", root);
  if (/^(?:120000|160000) /m.test(tree) || /(?:\t|\/)(?:node_modules|\.studio-verify)\//m.test(tree)) return;
  const pkg = JSON.parse(read(prefix + "package.json"));
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  const attr = `data-${prop}`;
  if (
    !dependencies.react ||
    !dependencies["react-dom"] ||
    !new RegExp(`\\s${attr}\\s*=`).test(read(modulePath))
  )
    return;
  const mount = staticMount(read(example), example, modulePath, exportName, root);
  if (!mount) return;

  const ids = mount.labels.map(
    (label) => "usage-" + sha256Hex(stableSerialize({ example, exportName, label })).slice(0, 16),
  );
  const controls = ids.map((id, i) => ({
    id,
    label: mount.labels[i]!,
    selector: `#root [${attr}]:nth-child(${i + 1})`,
  }));
  const fixture = RepositoryFixtureSchema.parse({
    schemaVersion: "live-component-fixture/v1",
    fixtureId:
      "react-example-" + sha256Hex(stableSerialize({ modulePath, example, exportName, prop })).slice(0, 16),
    repository: input.repoKey,
    description: `Tracked ${exportName} usages in ${example}`,
    build: {
      workingDir: root,
      buildCommand: "node .studio-verify/build.cjs",
      distDir: ".studio-verify/dist",
    },
    readySelector: "#root > *",
    controls: Object.fromEntries(controls.map((c) => [c.id, c])),
  });
  const harness = {
    files: [
      {
        relativePath: prefix + dir + "/build.cjs",
        content: buildScript(mount.symbol, example.slice(prefix.length)),
      },
      {
        relativePath: prefix + dir + "/dist/index.html",
        content:
          '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="app.css"></head><body><div id="root"></div><script src="app.js"></script></body></html>',
      },
    ],
  };
  // The initial observation pass collects each usage with the same method. Its
  // provisional roles and expected values never become approval criteria.
  const behaviorAssertions: BehaviorAssertion[] = controls.map((c, i) => ({
    id: c.id,
    label: c.label,
    controlId: c.id,
    trigger: "idle",
    category: i === 0 ? "target-effect" : "protected-invariant",
    measurement: { kind: "attribute", name: attr, expected: null },
  }));
  behaviorAssertions.push({
    id: "runtime",
    label: "No unexpected browser errors",
    category: "runtime",
    trigger: "idle",
    measurement: { kind: "no-runtime-errors" },
  });
  return {
    fixture,
    harness,
    recipe: {
      baseRevision: baseSha,
      sourceComponentName: exportName,
      sourceFilePath: modulePath,
      stateDescription: fixture.description,
      route: "/index.html",
      viewport: { width: 960, height: 480, dpr: 1 },
      pauseUnrelatedAnimations: [],
      behaviorAssertions,
      protectedConsumers: [],
      visualExpectations: [{ id: "example-idle", mode: "idle", label: "Tracked example at rest" }],
      scopeSpec: {
        targetControlId: ids[0]!,
        inScopeControlIds: [ids[0]!],
        protectedControlIds: ids.slice(1),
        summary: fixture.description,
        requireFullConsumerCoverage: true,
        knownAffectedConsumers: controls.map((c, i) => ({
          id: c.id,
          controlId: c.id,
          filePath: example,
          label: c.label,
          role: i === 0 ? "in-scope" : "protected",
          reason: "Mounted tracked example usage.",
        })),
      },
    },
  };
}
