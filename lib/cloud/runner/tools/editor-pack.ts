import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Ship Studio's own transform and browser runtime, never an app or its plugins.
 * Vite comes from the app's lock or, for Next.js only, the editor tools lock. */
export async function buildEditorRunner(root: string) {
  const { buildSync } = await import("esbuild");
  const common = { absWorkingDir: root, write: false, bundle: true, minify: true } as const;
  const runtime = buildSync({
    ...common, entryPoints: ["lib/editor/page/runtime.ts"], target: "es2022",
    format: "iife", globalName: "StudioEditable", legalComments: "none",
  }).outputFiles[0].text;
  const script = buildSync({
    ...common, platform: "node", target: "node24", format: "esm", external: ["esbuild", "vite"],
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
    stdin: {
      resolveDir: root,
      contents: `
        import { openParts } from "./lib/editor/source/open";
        import { ComponentIssue } from "./lib/editor/source/issues";
        import { readFile, writeFile } from "node:fs/promises";
        import { gzipSync } from "node:zlib";
        const [request, result] = process.argv.slice(2);
        const { large, ...opening } = JSON.parse(await readFile(request, "utf8"));
        const built = await openParts({ ...opening, folder: process.cwd() }, ${JSON.stringify(runtime)}, large).catch(error => {
          if (error instanceof ComponentIssue) return { issue: error.issue };
          throw error;
        });
        await writeFile(result, gzipSync(JSON.stringify(built)));
      `,
    },
  }).outputFiles[0].contents;
  const check = buildSync({
    ...common, platform: "node", target: "node24", format: "esm", entryPoints: ["lib/cloud/runner/tools/editor/yarn-packages.mjs"],
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url), __dirname = import.meta.dirname;' },
  }).outputFiles[0].contents;
  mkdirSync(join(root, "build"), { recursive: true });
  for (const [name, content] of [["editor-runner.mjs", script], ["yarn-packages.mjs", check]] as const) {
    const output = join(root, "build", name);
    writeFileSync(output + "." + process.pid, content);
    renameSync(output + "." + process.pid, output);
  }
}
