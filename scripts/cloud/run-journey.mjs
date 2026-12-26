// Bundle local TypeScript as ESM so the real Convex Auth package resolves.
import { build } from "esbuild";
import { unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const outfile = ".cloud-journey-" + process.pid + ".mjs";
try {
  await build({
    entryPoints: [process.argv[2] === "--screen" ? "scripts/cloud/screen-journey.ts" : "scripts/cloud/session-proof.ts"],
    outfile,
    platform: "node",
    format: "esm",
    bundle: true,
    packages: "external",
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await unlink(outfile).catch(() => {});
}
