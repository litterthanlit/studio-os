// Makes release/Studio OS.app and its zip from dist/. It runs on a Mac and on Linux.
//   node scripts/package.mjs [--arch arm64|x64] [--no-sign]
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import { flipFuses, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { ARCHS, BUNDLE_ID, CATEGORY, ELECTRON, FUSES, MAC, NAME, TRANSPORT, USAGE, VERSION } from "./app.mjs";
import { machOFiles, walk } from "./macho.mjs";

const require = createRequire(import.meta.url);
const DIST = path.join(MAC, "dist");
const RELEASE = path.join(MAC, "release");
const STAGING = path.join(RELEASE, ".staging");
const WORK = path.join(RELEASE, ".work");
const APP = path.join(RELEASE, `${NAME}.app`);

class Problem extends Error {}

function options() {
  const { values } = parseArgs({ options: { arch: { type: "string" }, "no-sign": { type: "boolean" } } });
  const arch = values.arch ?? (process.platform === "darwin" && process.arch === "x64" ? "x64" : "arm64");
  if (!ARCHS.includes(arch)) throw new Problem(`--arch is arm64 or x64, not ${arch}.`);
  return { arch, sign: !values["no-sign"] };
}

/** The program that signs. Looked for before anything else, so a missing one costs no time. */
function findSigner() {
  if (process.platform === "darwin") return "codesign";
  const program = process.env.RCODESIGN || "rcodesign";
  try {
    execFileSync(program, ["--version"], { stdio: "ignore" });
    return program;
  } catch {
    throw new Problem([
      "Signing needs rcodesign, and it isn’t here. Apple Silicon won’t open an app that isn’t signed.",
      "Get apple-codesign 0.29.0 or newer from https://github.com/indygreg/apple-platform-rs/releases,",
      "check it against its .sha256 file, then put it on your PATH or set RCODESIGN to it.",
      "To make an app only to look at, add --no-sign.",
    ].join("\n"));
  }
}

/** Only what the app needs: the built files, and node-pty's JavaScript and programs for this architecture. */
function stage(arch) {
  for (const needed of ["main.cjs", "preload.cjs", "studio-os.cjs", "ui", "package.json"]) {
    if (!existsSync(path.join(DIST, needed))) throw new Problem(`dist/${needed} is missing. Run “npm run build” first.`);
  }
  rmSync(STAGING, { recursive: true, force: true });
  cpSync(DIST, STAGING, { recursive: true, filter: (from) => !from.endsWith(".map") });
  const from = path.dirname(require.resolve("node-pty/package.json"));
  const to = path.join(STAGING, "node_modules", "node-pty");
  const windows = /(\.test|testUtils.*|windows\w*|conpty\w*)\.js$|\.map$|[\\/]worker$/;
  for (const part of ["package.json", "LICENSE", "lib", path.join("prebuilds", `darwin-${arch}`)]) {
    cpSync(path.join(from, part), path.join(to, part), { recursive: true, filter: (file) => !windows.test(file) });
  }
  // npm ships it without the executable bit, and then every terminal fails with "posix_spawnp failed".
  chmodSync(path.join(to, "prebuilds", `darwin-${arch}`, "spawn-helper"), 0o755);
}

async function assemble(arch) {
  rmSync(WORK, { recursive: true, force: true });
  const [folder] = await packager({
    dir: STAGING,
    out: WORK,
    name: NAME,
    platform: "darwin",
    arch,
    electronVersion: ELECTRON,
    // The checksums that came with the electron package, not ones fetched beside the download.
    download: { checksums: require("electron/checksums.json") },
    prune: false,
    // Its one warning otherwise is about an icon format this app doesn't use.
    quiet: true,
    asar: { unpackDir: "node_modules/node-pty/prebuilds" },
    // Only packaging on a Mac can write it, and it adds nothing to an ad-hoc signature. Off so both make the same app.
    asarIntegrityDigest: false,
    appBundleId: BUNDLE_ID,
    appVersion: VERSION,
    appCategoryType: CATEGORY,
    appCopyright: `Copyright © ${new Date().getFullYear()} Studio OS`,
    icon: path.join(MAC, "assets", "icon.icns"),
    extendInfo: { ...USAGE, NSAppTransportSecurity: TRANSPORT },
    extendHelperInfo: USAGE,
  });
  rmSync(APP, { recursive: true, force: true });
  cpSync(path.join(folder, `${NAME}.app`), APP, { recursive: true, verbatimSymlinks: true });
  // Their licences travel with the app.
  for (const licence of ["LICENSE", "LICENSES.chromium.html"]) {
    copyFileSync(path.join(folder, licence), path.join(APP, "Contents", "Resources", licence === "LICENSE" ? "LICENSE.electron" : licence));
  }
  // Whoever builds it may keep new files to themselves. The app has to open for every account on a Mac.
  chmodSync(APP, 0o755);
  for (const { at, entry } of walk(APP)) {
    if (!entry.isSymbolicLink()) chmodSync(at, entry.isDirectory() || statSync(at).mode & 0o100 ? 0o755 : 0o644);
  }
  rmSync(WORK, { recursive: true, force: true });
  rmSync(STAGING, { recursive: true, force: true });
}

/** Inside out: every loose program first, then each bundle, the deepest first. */
function sign(signer) {
  if (signer !== "codesign") {
    execFileSync(signer, ["sign", APP], { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    return;
  }
  // codesign given a bundle's main program signs the whole bundle, too early for what is inside it.
  const main = /\.app\/Contents\/MacOS\/[^/]+$|\.framework\/Versions\/A\/[^/]+$/;
  const programs = machOFiles(APP);
  const bundles = new Set([APP]);
  for (const file of programs) {
    for (let at = path.dirname(file); at !== APP; at = path.dirname(at)) if (/\.(app|framework)$/.test(at)) bundles.add(at);
  }
  const depth = (file) => file.split(path.sep).length;
  for (const target of [...programs.filter((file) => !main.test(file)), ...[...bundles].sort((a, b) => depth(b) - depth(a))]) {
    execFileSync("codesign", ["--force", "--sign", "-", target], { stdio: ["ignore", "ignore", "pipe"] });
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", APP], { stdio: ["ignore", "ignore", "pipe"] });
}

/** Both keep links and executable bits, which an Electron framework is full of. */
function zip(arch) {
  const name = `${NAME}-${VERSION}-${arch}.zip`;
  rmSync(path.join(RELEASE, name), { force: true });
  const [program, args] = process.platform === "darwin"
    ? ["ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", `${NAME}.app`, name]]
    : ["zip", ["-qry", name, `${NAME}.app`]];
  execFileSync(program, args, { cwd: RELEASE });
  return path.join(RELEASE, name);
}

async function main() {
  const { arch, sign: signing } = options();
  const signer = signing ? findSigner() : null;
  mkdirSync(RELEASE, { recursive: true });
  writeFileSync(path.join(RELEASE, ".gitignore"), "*\n");
  stage(arch);
  await assemble(arch);
  await flipFuses(APP, { version: FuseVersion.V1, strictlyRequireAllFuses: true, ...FUSES });
  if (signer) sign(signer);
  const archive = zip(arch);
  console.log(`\nMade ${path.relative(process.cwd(), APP)} for ${arch}${signer ? "" : ", not signed"}`);
  console.log(`and ${path.relative(process.cwd(), archive)} (${Math.round(statSync(archive).size / 1e6)} MB)`);
}

main().catch((error) => {
  console.error(error instanceof Problem ? error.message : error);
  if (error.stderr) console.error(String(error.stderr));
  process.exit(1);
});
