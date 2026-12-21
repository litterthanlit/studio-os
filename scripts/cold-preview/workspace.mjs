// Shared by the local proof and the hosted planner. Keep the tool working
// directory stable before importing esbuild so metafile paths resolve correctly.
import { createRequire } from "node:module";
import { readPlan } from "./locks.mjs";
import { previewStyles } from "./styles.mjs";

const { build } = await import("esbuild");
const load = createRequire(import.meta.url);
const { resolveAuthorizedComponentWorkspace } = load(
  "../../lib/components/live-component-workspace.ts",
);
const { discoverComponentCatalog, buildBindingInventory } = load(
  "../../lib/components/live-component-adapter.ts",
);
export async function discover(input, archive) {
  const ws = await resolveAuthorizedComponentWorkspace(input, archive);
  const { immutableCheckoutDir: dir, files, packageRoot, stylePaths } = ws;
  if (!dir || !files.some((f) => f.path === input.modulePath))
    throw new Error("Missing module at pinned revision");
  const catalog = discoverComponentCatalog({
    repoKey: input.repoKey,
    commitSha: input.baseSha,
    packageRoot,
    files,
  });
  const component = catalog.components.find(
    (c) =>
      c.modulePath === input.modulePath && c.exportName === input.exportName,
  );
  if (!component)
    throw new Error(
      "Selected export was not discovered in its declared module",
    );
  const inv = buildBindingInventory({
    catalog,
    componentId: component.id,
    files,
    context: input.context,
  });
  for (const [k, v] of Object.entries(input.context ?? {})) {
    if (
      !inv.contextDimensions?.some((d) => d.key === k && d.options.includes(v))
    )
      throw new Error("Unsupported context " + k);
  }
  const { metafile } = await build({
    absWorkingDir: dir,
    entryPoints: [input.modulePath],
    bundle: true,
    metafile: true,
    write: false,
    outfile: "component.js",
    // This pass only identifies package dependencies. The preview compiler
    // resolves and bounds font data against the immutable checkout.
    loader: { ".module.css": "local-css", ".woff": "empty", ".woff2": "empty" },
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const roots = new Set(["react", "react-dom"]);
  for (const output of Object.values(metafile.outputs)) {
    for (const entry of output.imports) {
      if (entry.kind === "url-token") continue;
      const parts = entry.path.split("/");
      roots.add(parts.slice(0, entry.path.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  const plan = readPlan(dir, packageRoot, [...roots].sort());
  const stylePlan = previewStyles(dir, stylePaths);
  const summary = {
    componentId: component.id,
    exampleId: inv.exampleId,
    inventoryHash: inv.inventoryHash,
    context: inv.context,
    ...stylePlan,
    bindings: inv.bindings.length,
    sourceFiles: files.length,
  };
  return {
    dir,
    packageRoot,
    files,
    stylePaths: stylePlan.styles,
    summary,
    plan,
  };
}
