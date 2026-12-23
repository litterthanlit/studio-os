// Proves a finished app without a Mac.
//   node scripts/check.mjs [path to the .app] [--arch arm64|x64] [--unsigned]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { extractFile, getRawHeader } from "@electron/asar";
import { FuseState, FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import plist from "plist";
import { ARCHS, BUNDLE_ID, CATEGORY, FUSES, MAC, NAME, TRANSPORT, USAGE, VERSION } from "./app.mjs";
import { checkSignature, machOFiles, readMachO, walk } from "./macho.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { arch: { type: "string" }, unsigned: { type: "boolean" } } });
const app = path.resolve(positionals[0] ?? path.join(MAC, "release", `${NAME}.app`));
const contents = path.join(app, "Contents");
const resources = path.join(contents, "Resources");
const inside = (file) => path.relative(app, file);
const sha256 = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);
const readPlist = (file) => plist.parse(readFileSync(file, "utf8"));
const info = () => readPlist(path.join(contents, "Info.plist"));
const mainProgram = () => readMachO(path.join(contents, "MacOS", info().CFBundleExecutable));
const arch = () => values.arch ?? mainProgram().arch;

const failures = [];
async function check(name, run) {
  const wrong = [];
  try {
    await run((message) => wrong.push(message));
  } catch (error) {
    wrong.push(error.message);
  }
  console.log(`${wrong.length ? "FAIL" : "ok  "}  ${name}`);
  for (const message of wrong.slice(0, 12)) console.log(`        ${message}`);
  if (wrong.length > 12) console.log(`        and ${wrong.length - 12} more`);
  failures.push(...wrong);
}

await check("Info.plist", (fail) => {
  for (const { at } of walk(app)) if (at.endsWith(".plist")) readPlist(at);
  const found = info();
  const expected = {
    CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleExecutable: NAME, CFBundleIdentifier: BUNDLE_ID,
    CFBundleShortVersionString: VERSION, CFBundleVersion: VERSION, LSApplicationCategoryType: CATEGORY,
    NSAppTransportSecurity: TRANSPORT, ...USAGE,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (JSON.stringify(found[key]) !== JSON.stringify(value)) fail(`${key} is ${JSON.stringify(found[key])}`);
  }
  if (!found.NSHumanReadableCopyright?.includes(NAME)) fail("NSHumanReadableCopyright is missing");
  const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;
  const needed = mainProgram().minimum;
  if (!found.LSMinimumSystemVersion || newer(needed, found.LSMinimumSystemVersion)) {
    fail(`LSMinimumSystemVersion is ${found.LSMinimumSystemVersion}, the program needs ${needed}`);
  }
});

await check("links", (fail) => {
  const root = realpathSync(app);
  for (const { at, entry } of walk(app)) {
    if (!entry.isSymbolicLink()) continue;
    if (path.isAbsolute(readlinkSync(at))) fail(`${inside(at)} points at an absolute path`);
    else if (!existsSync(at)) fail(`${inside(at)} points at nothing`);
    else if (!realpathSync(at).startsWith(`${root}${path.sep}`)) fail(`${inside(at)} points outside the app`);
  }
  for (const { at, entry } of walk(app)) {
    if (!entry.isDirectory() || !at.endsWith(".framework")) continue;
    for (const part of walk(at).filter((item) => path.dirname(item.at) === at && item.entry.name !== "Versions")) {
      if (!part.entry.isSymbolicLink()) fail(`${inside(part.at)} should be a link`);
    }
    const current = path.join(at, "Versions", "Current");
    if (!existsSync(current) || !lstatSync(current).isSymbolicLink()) fail(`${inside(current)} should be a link`);
  }
});

await check("programs and architecture", (fail) => {
  const wanted = arch();
  if (!ARCHS.includes(wanted)) fail(`the app is built for ${wanted}`);
  const programs = machOFiles(app);
  for (const file of programs) {
    const found = readMachO(file).arch;
    if (found !== wanted) fail(`${inside(file)} is ${found}, not ${wanted}`);
  }
  const terminal = path.join(resources, "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", `darwin-${wanted}`);
  for (const name of ["pty.node", "spawn-helper"]) {
    if (!programs.includes(path.join(terminal, name))) fail(`${name} for ${wanted} is missing`);
  }
  for (const file of [path.join(terminal, "spawn-helper"), path.join(contents, "MacOS", info().CFBundleExecutable)]) {
    if (existsSync(file) && (lstatSync(file).mode & 0o111) !== 0o111) fail(`${inside(file)} is not executable`);
  }
});

await check("every account on a Mac can open it", (fail) => {
  for (const { at, entry } of [{ at: app, entry: lstatSync(app) }, ...walk(app)]) {
    if (entry.isSymbolicLink()) continue;
    const { mode } = lstatSync(at);
    const needed = entry.isDirectory() || mode & 0o100 ? 0o555 : 0o444;
    if ((mode & needed) !== needed) fail(`${path.relative(path.dirname(app), at)} is ${(mode & 0o777).toString(8)}`);
  }
});

/** A bundle's folder of content, its Info.plist and its main program. */
function bundle(folder) {
  const framework = folder.endsWith(".framework");
  const root = path.join(folder, framework ? "Versions/A" : "Contents");
  const file = path.join(root, framework ? "Resources/Info.plist" : "Info.plist");
  const name = readPlist(file).CFBundleExecutable ?? path.basename(folder, path.extname(folder));
  return { root, info: file, program: path.join(root, framework ? "" : "MacOS", name) };
}

/** Checks one bundle's seal over its own files and the bundles inside it, and returns its main program's hashes. */
function checkBundle(folder, fail) {
  const { root, info: infoFile, program } = bundle(folder);
  const sealFile = path.join(root, "_CodeSignature", "CodeResources");
  if (!existsSync(sealFile)) {
    fail(`${inside(folder)} is not signed: it has no CodeResources`);
    return [];
  }
  const seal = readFileSync(sealFile);
  const { wrong, cdhashes } = checkSignature(readMachO(program), { info: readFileSync(infoFile), resources: seal });
  for (const message of wrong) fail(`${inside(program)} ${message}`);
  const sealed = plist.parse(seal.toString("utf8")).files2;
  const nested = [];
  for (const [name, entry] of Object.entries(sealed)) {
    const file = path.join(root, name);
    if (entry.cdhash) {
      // A nested bundle, or a program on its own.
      nested.push(`${name}/`);
      const found = !existsSync(file) ? [] : lstatSync(file).isDirectory() ? checkBundle(file, fail) : checkSignature(readMachO(file)).cdhashes;
      if (!found.includes(Buffer.from(entry.cdhash).toString("base64"))) fail(`${inside(file)} is not the one that was signed`);
    } else if (!existsSync(file)) fail(`${inside(file)} was removed after signing`);
    else if (entry.symlink !== undefined) {
      if (!lstatSync(file).isSymbolicLink() || readlinkSync(file) !== entry.symlink) fail(`${inside(file)} was changed after signing`);
    } else if (lstatSync(file).isSymbolicLink() || sha256(readFileSync(file), "base64") !== Buffer.from(entry.hash2).toString("base64")) {
      fail(`${inside(file)} was changed after signing`);
    }
  }
  const unsealed = new Set([program, sealFile, path.join(root, "Info.plist"), path.join(root, "PkgInfo")]);
  for (const { at, entry } of walk(root)) {
    const name = path.relative(root, at);
    if (entry.isDirectory() || unsealed.has(at) || entry.name === ".DS_Store") continue;
    if (!(name in sealed) && !nested.some((prefix) => name.startsWith(prefix))) fail(`${inside(at)} was added after signing`);
  }
  return cdhashes;
}

if (!values.unsigned) {
  await check("ad-hoc signatures", (fail) => {
    const bundles = walk(app).filter(({ at, entry }) => entry.isDirectory() && /\.(app|framework)$/.test(at)).map(({ at }) => at);
    checkBundle(app, fail);
    // Each program by itself too, so one that no bundle seals is not missed.
    for (const file of machOFiles(app)) {
      if (bundles.concat(app).some((folder) => bundle(folder).program === file)) continue;
      for (const message of checkSignature(readMachO(file)).wrong) fail(`${inside(file)} ${message}`);
    }
    if (process.platform === "darwin") execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "pipe" });
  });
}

const asar = path.join(resources, "app.asar");

/** The files in the archive, by path, with what its header says about each. */
function archived(node = getRawHeader(asar).header, folder = "") {
  return Object.entries(node.files).flatMap(([name, entry]) =>
    entry.files ? archived(entry, `${folder}${name}/`) : [[`${folder}${name}`, entry]]);
}

const packed = () => archived().filter(([, entry]) => !entry.unpacked && entry.link === undefined).map(([name]) => [name, extractFile(asar, name)]);

await check("app.asar", (fail) => {
  const recorded = info().ElectronAsarIntegrity?.["Resources/app.asar"];
  if (recorded?.algorithm !== "SHA256" || recorded.hash !== sha256(getRawHeader(asar).headerString)) {
    fail("ElectronAsarIntegrity in Info.plist does not match app.asar");
  }
  const prebuilds = `node_modules/node-pty/prebuilds/darwin-${arch()}/`;
  const allowed = [
    /^(main|preload|studio-os)\.cjs$/, /^package\.json$/, /^ui\/(?!.*\.(map|tsx?)$)/,
    /^node_modules\/node-pty\/(package\.json|LICENSE)$/, /^node_modules\/node-pty\/lib\/(?!.*(\.test\.js|\.map)$).+\.js$/,
  ];
  const native = [`${prebuilds}pty.node`, `${prebuilds}spawn-helper`];
  const files = archived();
  const names = files.map(([name]) => name);
  for (const [name, entry] of files) {
    if (entry.link !== undefined) fail(`${name} is a link`);
    if (native.includes(name) ? !entry.unpacked : entry.unpacked || !allowed.some((pattern) => pattern.test(name))) {
      fail(`${name} should not be ${entry.unpacked ? "outside the archive" : "in the app"}`);
    }
  }
  const required = [
    "main.cjs", "preload.cjs", "studio-os.cjs", "package.json", ...native,
    "node_modules/node-pty/package.json", "node_modules/node-pty/lib/index.js", "node_modules/node-pty/lib/unixTerminal.js",
  ];
  for (const name of required) if (!names.includes(name)) fail(`${name} is missing`);
  if (!names.some((name) => /^ui\/.+\.html$/.test(name))) fail("ui/ has no page");
  for (const [name, data] of packed()) {
    if (sha256(data) !== archived().find(([other]) => other === name)[1].integrity?.hash) fail(`${name} does not match its integrity value`);
    const built = path.join(MAC, "dist", name);
    if (name !== "package.json" && !name.startsWith("node_modules/") && existsSync(built) && !data.equals(readFileSync(built))) {
      fail(`${name} is not what is in dist/`);
    }
  }
  const outside = `${asar}.unpacked`;
  for (const { at, entry } of walk(outside)) {
    if (!entry.isDirectory() && !native.includes(path.relative(outside, at))) fail(`${inside(at)} should not be there`);
  }
  for (const name of native) if (!existsSync(path.join(outside, name))) fail(`app.asar.unpacked/${name} is missing`);
});

await check("fuses", async (fail) => {
  const wire = await getCurrentFuseWire(app);
  for (const [fuse, on] of Object.entries(FUSES)) {
    if (wire[fuse] !== (on ? FuseState.ENABLE : FuseState.DISABLE)) fail(`${FuseV1Options[fuse]} should be ${on ? "on" : "off"}`);
  }
});

await check("icon", (fail) => {
  const icon = readFileSync(path.join(resources, info().CFBundleIconFile));
  if (!icon.equals(readFileSync(path.join(MAC, "assets", "icon.icns")))) fail("the icon is not assets/icon.icns");
  const sizes = {};
  for (let at = 8; at < icon.length; at += icon.readUInt32BE(at + 4)) sizes[icon.toString("latin1", at, at + 4)] = icon.readUInt32BE(at + 24);
  const wanted = { icp4: 16, icp5: 32, ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
  for (const [type, size] of Object.entries(wanted)) if (sizes[type] !== size) fail(`the icon has no ${size} pixel picture of type ${type}`);
});

const SECRETS = /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/]{40}|\bsk-(ant|proj|live)-[A-Za-z0-9_-]{20}|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40}|\bAKIA[0-9A-Z]{16}\b|\bxox[abp]-\d{6,}-/;

await check("nothing of this computer and no secrets", (fail) => {
  const repo = path.join(MAC, "..", "..");
  const files = walk(app).filter(({ entry }) => entry.isFile()).map(({ at }) => at);
  for (const file of files) {
    if (/(^\.env|\.pem$|\.map$|^\.DS_Store$|^\.npmrc$)/.test(path.basename(file))) fail(`${inside(file)} should not be there`);
    if (readFileSync(file).includes(repo)) fail(`${inside(file)} holds the path of this repository`);
  }
  // What we wrote or generated. Electron's own programs hold the paths of the machines that built them.
  const ours = [...packed(), ...files.filter((file) => /\.plist$|CodeResources$/.test(file)).map((file) => [inside(file), readFileSync(file)])];
  for (const [name, data] of ours) {
    if (data.includes(`${homedir()}/`)) fail(`${name} holds a path in your home folder`);
    if (SECRETS.test(data.toString("latin1"))) fail(`${name} holds what looks like a secret`);
  }
});

const bytes = walk(app).reduce((total, { at, entry }) => total + (entry.isFile() ? lstatSync(at).size : 0), 0);
await check(`size, ${Math.round(bytes / 1e6)} MB`, (fail) => {
  if (bytes > 400e6) fail("the app has grown past 400 MB");
});

console.log(failures.length ? `\n${failures.length} thing${failures.length === 1 ? "" : "s"} wrong in ${app}` : `\n${app} is sound${values.unsigned ? ", signatures not checked" : ""}`);
process.exit(failures.length ? 1 : 0);
