// Trusted, fixed Node program passed as argv by the runner. No project code,
// hooks or configuration may run here. All paths are relative to the fresh VM.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, chownSync, createReadStream, createWriteStream, lstatSync, mkdtempSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

const [action, input] = process.argv.slice(1);
const { roots, drive, key, ready, limit, env } = JSON.parse(input);
const modules = roots.map(dir => join(dir, "node_modules"));
const archive = join(drive, "packages.tar.zst");
const maxTar = 1024 ** 3;
const chunkSize = 256 * 1024;
const read = path => createReadStream(path, { highWaterMark: chunkSize });
// The runner has assigned the project to the app account. This helper runs
// under sudo, with a different uid from both npm jobs and the build.
const account = statSync("project");

function directories(base) {
  return modules.filter((dir, i) => {
    const path = join(base, dir);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    // Hoisted workspace members often have no local packages.
    if (!stat && i > 0 && roots[i] !== "studio") return false;
    if (!stat?.isDirectory() || realpathSync(path) !== resolve(path)) throw Error();
    return true;
  });
}

function protect() {
  const dirs = directories(".");
  // chmod alone is reversible by the file owner. Protect ancestors too,
  // otherwise a writable app root permits renaming the whole install away.
  execFileSync("chown", ["-hR", process.getuid() + ":" + process.getgid(), "--", ...dirs]);
  execFileSync("chmod", ["-R", "a-s,a-w,a+rX", "--", ...dirs]);
  const parents = new Set();
  for (const dir of dirs) {
    if (dir.startsWith("studio/")) continue;
    for (let path = dirname(dir); path !== "."; path = dirname(path)) parents.add(path);
  }
  for (const path of parents) {
    chownSync(path, process.getuid(), account.gid);
    chmodSync(path, 0o1775); // studioapp can still create sources and generated assets.
  }
}

async function* bounded(stream, max, hash) {
  let bytes = 0;
  for await (const chunk of stream) {
    if ((bytes += chunk.length) > max) throw Error();
    hash?.update(chunk);
    yield chunk;
  }
}

async function tar(args, transfer) {
  const child = spawn("tar", ["-b", "256", ...args], {
    uid: account.uid, gid: account.gid, stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin" },
  });
  const done = once(child, "close");
  try {
    const [[code]] = await Promise.all([done, transfer(child)]);
    if (code !== 0) throw Error();
  } finally {
    child.kill();
    await done;
  }
}

async function save(runtime) {
  const hash = createHash("sha256").update(key);
  const pending = archive + ".partial";
  const dirs = directories(".");
  const output = createWriteStream(pending, { flags: "wx", mode: 0o600 });
  // No dereferencing. Keep workspace and bin links, never their targets.
  await tar(["-cf", "-", "--exclude=.package-lock.json", "--", ...dirs],
    ({ stdout }) => pipeline(stdout, stream => bounded(stream, maxTar),
      zlib.createZstdCompress({ chunkSize, params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } }),
      stream => bounded(stream, limit, hash), output));
  renameSync(pending, archive);
  writeFileSync("receipt.json", JSON.stringify({ runtime, sha256: hash.digest("hex"), bytes: output.bytesWritten }),
    { flag: "wx", mode: 0o644 });
}

async function restore(runtime) {
  const stat = lstatSync(archive);
  if (runtime !== ready.runtime || !stat.isFile() || stat.size !== ready.bytes || stat.size > limit) throw Error();
  const stage = mkdtempSync(".restore-");
  const copy = join(stage, "verified.zst");
  const moved = [];
  try {
    // Copy once from the read-only mount. Authenticate every byte against
    // Convex before decompression. No partial tree enters module resolution.
    const hash = createHash("sha256").update(key);
    await pipeline(read(archive), stream => bounded(stream, limit, hash),
      createWriteStream(copy, { flags: "wx", mode: 0o600 }));
    if (hash.digest("hex") !== ready.sha256) throw Error();
    chownSync(stage, account.uid, account.gid);
    // Drain the verified stream through its final padded block. Otherwise tar
    // can exit successfully at the first zero block while Node is still writing.
    await tar(["-xf", "-", "--ignore-zeros", "--no-same-owner", "-C", stage], ({ stdin }) =>
      pipeline(read(copy), zlib.createZstdDecompress({ chunkSize }), stream => bounded(stream, maxTar), stdin));
    for (const dir of directories(stage)) {
      renameSync(join(stage, dir), dir);
      moved.push(dir);
    }
  } catch (error) {
    for (const dir of moved) rmSync(dir, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (action === "protect") protect();
else {
  const runtime = createHash("sha256").update(JSON.stringify([
    process.version, process.platform, process.arch, process.versions.modules,
    process.report.getReport().header.glibcVersionRuntime,
    // Includes npm-version and the image's effective npm defaults. Hash
    // locally, never return or persist the configuration itself.
    execFileSync("npm", ["config", "list", "--json", "--long"], {
      env, uid: account.uid, gid: account.gid, encoding: "utf8",
    }),
  ])).digest("hex");
  if (action === "save") await save(runtime);
  else if (action === "restore") await restore(runtime);
  else throw Error();
}
