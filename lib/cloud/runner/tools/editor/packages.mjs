// Trusted, fixed Node program. Puts the lockfile's public packages on disk in place of `npm ci --ignore-scripts`:
// the same tarballs, checked against the lockfile's checksums when it has them, with no scripts, no .bin links and no cache.
// Anything unexpected stops it, and the runner lets npm do the whole job instead.
//   node packages.mjs <list.json>      run in the folder that gets node_modules
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";

// npm needs the rest of the time a build has.
const LIMIT = 30_000;
const THREADS = 2, AT_ONCE = 16, TRIES = 3;
const BLOCK = 512, MOST = 1024 ** 3;

if (isMainThread) await main();
else await work(workerData);

async function main() {
  const { packages, links } = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const glibc = !!process.report.getReport().header.glibcVersionRuntime;
  const allows = (list, mine) => !list || (!list.includes("!" + mine) && (list.every(it => it[0] === "!") || list.includes(mine)));
  const jobs = packages.filter(({ path, os, cpu, libc, optional }) => {
    if (allows(os, process.platform) && allows(cpu, process.arch) && allows(libc, glibc ? "glibc" : "musl")) return true;
    if (!optional) throw Error("Unsupported platform for " + path);
    return false;
  });
  setTimeout(() => {
    console.error("Out of time");
    process.exit(1);
  }, LIMIT).unref();
  rmSync("node_modules", { recursive: true, force: true });
  const next = new Int32Array(new SharedArrayBuffer(4));
  await Promise.all(Array.from({ length: THREADS }, () => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { jobs, next } })
      .on("error", fail).on("exit", code => code ? fail(Error("Worker stopped")) : done());
  })));
  for (const [path, target] of links) {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), target), path);
  }
}

async function work({ jobs, next }) {
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let i; (i = Atomics.add(next, 0, 1)) < jobs.length;) {
      const { path, url, integrity } = jobs[i];
      unpack(gunzipSync(await download(url, integrity), { maxOutputLength: MOST }), path);
    }
  }));
  parentPort.close();
}

async function download(url, integrity) {
  for (let left = TRIES; ; left--) {
    try {
      const answer = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!answer.ok) throw Error(url + " answered " + answer.status);
      const bytes = Buffer.from(await answer.arrayBuffer());
      const kind = integrity?.split("-")[0];
      if (kind && kind + "-" + createHash(kind).update(bytes).digest("base64") !== integrity) throw Error("Wrong checksum for " + url);
      return bytes;
    } catch (error) {
      if (left <= 1) throw error;
    }
  }
}

/** The regular files of a package, without the folder they are packed in. npm drops links and devices too. */
function unpack(tar, dir) {
  const made = new Set();
  let long, real, whole = false;
  for (let at = 0; at + BLOCK <= tar.length && tar[at]; ) {
    const text = (from, length) => {
      const field = tar.subarray(at + from, at + from + length), end = field.indexOf(0);
      return field.toString("utf8", 0, end < 0 ? length : end);
    };
    const octal = (from, length) => {
      const value = text(from, length).trim();
      if (!/^[0-7]*$/.test(value)) throw Error("Unreadable header in " + dir);
      return parseInt(value || "0", 8);
    };
    const mode = octal(100, 8), size = real ?? octal(124, 12), type = text(156, 1) || "0";
    const split = text(257, 6).startsWith("ustar") ? text(345, 155) : "";
    const name = long ?? (split ? split + "/" : "") + text(0, 100);
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    if (body.length !== size) throw Error("Cut off: " + dir);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      ({ path: long = long, size: real } = extended(body));
      continue;
    }
    if (type === "L") {
      long = body.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "g") continue;
    long = real = undefined;
    if (type !== "0" && type !== "7") continue;
    const steps = name.split("/").filter(step => step && step !== ".").slice(1);
    if (!steps.length || name.startsWith("/") || steps.some(step => step === ".." || /[\\\0]/.test(step))) throw Error("Unsafe path in " + dir);
    const to = join(dir, ...steps), folder = dirname(to);
    if (!made.has(folder)) {
      mkdirSync(folder, { recursive: true });
      made.add(folder);
    }
    writeFileSync(to, body, { mode: mode & 0o111 ? 0o755 : 0o644 });
    whole ||= steps.join("/") === "package.json";
  }
  if (!whole) throw Error("No package.json in " + dir);
}

/** What a pax header says about the next file. Its other records don't change what is written. */
function extended(body) {
  const said = {};
  for (let at = 0; at < body.length; ) {
    const space = body.indexOf(32, at), length = Number(body.toString("latin1", at, space));
    if (space < 0 || !Number.isInteger(length) || length < 5) throw Error("Unreadable pax header");
    const record = body.toString("utf8", space + 1, at + length - 1), equals = record.indexOf("=");
    const key = record.slice(0, equals), value = record.slice(equals + 1);
    if (key === "path") said.path = value;
    if (key === "size") {
      if (!/^\d+$/.test(value)) throw Error("Unreadable pax size");
      said.size = Number(value);
    }
    at += length;
  }
  return said;
}
