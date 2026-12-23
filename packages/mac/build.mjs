/** Makes packages/mac/dist, which is the whole app apart from Electron and node-pty. */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The proof builds the same way with stand-ins, through `plugins` and `buildUi`. */
export async function buildApp({ out = path.join(here, "dist"), plugins = [], buildUi } = {}) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, "ui"), { recursive: true });
  const common = { bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "warning" };
  // playwright-core is only loaded to drive Chrome, which the Mac app never does.
  const external = ["electron", "node-pty", "playwright-core"];
  const entry = (name, from) => build({ ...common, external, plugins, entryPoints: [from], outfile: path.join(out, name) });
  const ui = buildUi ?? (await import(pathToFileURL(path.join(here, "src", "ui", "build.mjs")).href)).buildUi;
  await Promise.all([
    entry("main.cjs", path.join(here, "src", "main.ts")),
    entry("preload.cjs", path.join(here, "src", "preload.ts")),
    // The agent may run this with an older Node than Electron's.
    build({ ...common, target: "node20", external: ["playwright-core"], entryPoints: [path.join(here, "..", "connect", "src", "cli.ts")], outfile: path.join(out, "studio-os.cjs") }),
    ui({ out: path.join(out, "ui") }),
  ]);
  const { name, productName, version } = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  writeFileSync(path.join(out, "package.json"), JSON.stringify({ name, productName, version, main: "main.cjs" }, null, 2));
}

/** npm ships node-pty's starter without the bit that lets a Mac run it, so no terminal would open. */
function makeRunnable() {
  const prebuilds = path.join(here, "node_modules", "node-pty", "prebuilds");
  for (const name of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
    const helper = path.join(prebuilds, name, "spawn-helper");
    if (name.startsWith("darwin-") && existsSync(helper)) chmodSync(helper, 0o755);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  makeRunnable();
  await buildApp();
}
