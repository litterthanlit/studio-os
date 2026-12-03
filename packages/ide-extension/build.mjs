import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const pkgDir = path.dirname(fileURLToPath(import.meta.url));
const entryPoint = path.join(pkgDir, "src", "extension.ts");
const outfile = path.join(pkgDir, "dist", "extension.js");

async function main() {
  await esbuild.build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node18",
    external: ["vscode"],
    sourcemap: false,
    minify: true,
    logLevel: "info",
  });
}

main().catch((error) => {
  console.error("[studio-os-canvas] build failed:", error);
  process.exit(1);
});
