// Trusted, fixed Node program. Checks the packages of a Yarn 4 lockfile before anything installs them, and writes down
// the SHA-512 of each download that passed. npm or packages.mjs then refuses anything else.
//   node yarn-packages.mjs <package-lock.json or list.json> <checksums.json>
// Yarn's checksums are of the zip that Yarn makes from a download, so Yarn's own library makes the same zip here.
// Yarn has none for a package that is made for some computers only. npm's signature vouches for those.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { ppath } from "@yarnpkg/fslib";
import { getLibzipPromise, ZipFS } from "@yarnpkg/libzip";
import { extract } from "tar-stream";

const LIMIT = 60_000, THREADS = 2, AT_ONCE = 16, TRIES = 3, MOST = 1024 ** 3;
/** The time that Yarn gives every file. */
const SAFE_TIME = 456789000;
/** https://registry.npmjs.org/-/npm/v1/keys. An older key still vouches for what it signed. */
const KEYS = Object.fromEntries(Object.entries({
  "SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1Olb3zMAFFxXKHiIkQO5cJ3Yhl5i6UPp+IhuteBJbuHcA5UogKo0EWtlWwW6KSaKoTNEYL7JlCQiVnkhBktUgg==",
  "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==",
}).map(([id, key]) => [id, createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" })]));

if (isMainThread) await main();
else await work(workerData);

async function main() {
  const [target, checksums] = process.argv.slice(2);
  const file = JSON.parse(readFileSync(target, "utf8")), sums = JSON.parse(readFileSync(checksums, "utf8"));
  const glibc = !!process.report.getReport().header.glibcVersionRuntime;
  const allows = (list, mine) => !list || (!list.includes("!" + mine) && (list.every(it => it[0] === "!") || list.includes(mine)));
  const wanted = Array.isArray(file.packages) ? file.packages.map(it => [it.path, it]) : Object.entries(file.packages);
  const jobs = new Map();
  for (const [path, it] of wanted) {
    const url = it.url ?? it.resolved;
    if (!Object.hasOwn(sums, path) || it.link || it.inBundle) continue;
    if (it.optional && !(allows(it.os, process.platform) && allows(it.cpu, process.arch) && allows(it.libc, glibc ? "glibc" : "musl"))) continue;
    // The same package can be in several places.
    const job = jobs.get(url + sums[path]) ?? { url, sum: sums[path], places: [] };
    job.places.push(it);
    jobs.set(url + sums[path], job);
  }
  setTimeout(() => {
    console.error("Out of time");
    process.exit(1);
  }, LIMIT).unref();
  const list = [...jobs.values()], next = new Int32Array(new SharedArrayBuffer(4));
  await Promise.all(Array.from({ length: THREADS }, () => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { jobs: list.map(({ url, sum }) => ({ url, sum })), next } })
      .on("message", ([i, integrity]) => { for (const it of list[i].places) it.integrity = integrity; })
      .on("error", fail).on("exit", code => code ? fail(Error("Worker stopped")) : done());
  })));
  const missed = list.find(it => it.places.some(place => !place.integrity));
  if (missed) throw Error("Unchecked: " + missed.url);
  writeFileSync(target, JSON.stringify(file));
}

async function work({ jobs, next }) {
  const libzip = await getLibzipPromise();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let i; (i = Atomics.add(next, 0, 1)) < jobs.length;) {
      const { url, sum } = jobs[i];
      const [, name, version] = /^https:\/\/registry\.npmjs\.org\/((?:@[^/]+\/)?[^/@]+)\/-\/[^/]*?-(\d+\.\d+\.\d+[\w.+-]*)\.tgz$/.exec(url) ?? [];
      if (!name) throw Error("Not a public package: " + url);
      const bytes = await download(url), integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
      if (sum ? await zipped(libzip, bytes, name, sum.split("/")[0]) !== sum : !await signed(name, version, integrity))
        throw Error("Wrong checksum for " + url);
      parentPort.postMessage([i, integrity]);
    }
  }));
  parentPort.close();
}

async function download(url) {
  for (let left = TRIES; ; left--) {
    try {
      const answer = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
      if (!answer.ok) throw Error(url + " answered " + answer.status);
      return Buffer.from(await answer.arrayBuffer());
    } catch (error) {
      if (left <= 1) throw error;
    }
  }
}

async function signed(name, version, integrity) {
  const { dist } = JSON.parse(await download("https://registry.npmjs.org/" + name.replace("/", "%2f") + "/" + version));
  return !!dist?.signatures?.some(({ keyid, sig }) => Object.hasOwn(KEYS, keyid) &&
    verify("sha256", Buffer.from(name + "@" + version + ":" + integrity), KEYS[keyid], Buffer.from(sig, "base64")));
}

/** What convertToZip does in @yarnpkg/core, with the same calls in the same order. */
async function zipped(libzip, bytes, name, key) {
  const zip = new ZipFS(null, { libzip, level: key.includes("c") ? Number(key.split("c")[1]) : "mixed" });
  const base = "/node_modules/" + name, times = [SAFE_TIME, SAFE_TIME];
  zip.mkdirpSync(base, { chmod: 0o755, utimes: times });
  const tar = extract();
  tar.end(gunzipSync(bytes, { maxOutputLength: MOST }));
  for await (const entry of tar) {
    const { name: path, type, mode } = entry.header, parts = [];
    for await (const part of entry) parts.push(part);
    const steps = path.split("/"), inside = steps.slice(1).join("/");
    if (path.startsWith("/") || steps.includes("..") || !inside) continue;
    const to = ppath.join(base, inside), made = { chmod: type === "directory" || mode & 0o111 ? 0o755 : 0o644 };
    if (type !== "directory" && type !== "file" && type !== "contiguous-file" && type !== "symlink") continue;
    zip.mkdirpSync(ppath.dirname(to), { chmod: 0o755, utimes: times });
    if (type === "directory") zip.mkdirpSync(to, made);
    else if (type === "symlink") zip.symlinkSync(entry.header.linkname, to);
    else zip.writeFileSync(to, Buffer.concat(parts), { mode: made.chmod });
    (type === "symlink" ? zip.lutimesSync : zip.utimesSync).call(zip, to, ...times);
  }
  return key + "/" + createHash("sha512").update(zip.getBufferAndClose()).digest("hex");
}
