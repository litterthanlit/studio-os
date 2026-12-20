// Runs in a fresh network-disabled VM containing only the trusted compiler,
// the linked source archive and host-supplied, integrity-checked tarballs.
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import { verifyPackage } from "./locks.mjs";

const job = "/tmp/studio-job";
const MiB = 1024 * 1024;
const safePath = (name) =>
  typeof name === "string" &&
  name.length <= 1024 &&
  !name.includes("\\") &&
  !/\p{Cc}/u.test(name) &&
  name
    .split("/")
    .every(
      (part) => part && ![".", "..", ".git", "node_modules"].includes(part),
    );

// Count the entire expanded stream, including PAX/GNU extension headers and
// padding. Never let archive metadata create links or choose permissions.
export async function unpackArchive(source, destination, budget) {
  const tar = extract();
  const files = [];
  let root;
  tar.on("entry", (header, entry, next) => {
    // When rejecting a header, tar-stream also errors its unread child stream.
    entry.on("error", (error) => tar.destroy(error));
    try {
      const directory = header.type === "directory";
      const name = directory ? header.name.replace(/\/$/, "") : header.name;
      if (
        --budget.entries < 0 ||
        !safePath(name) ||
        (!directory && header.type !== "file") ||
        header.linkname ||
        (directory && header.size !== 0)
      )
        throw new Error("Unsupported archive entry");
      const [prefix, ...parts] = name.split("/");
      root ??= prefix;
      if (root !== prefix || (!directory && !parts.length))
        throw new Error("Expected one archive root");
      if (directory) {
        entry.on("end", next);
        entry.resume();
        return;
      }
      const relative = parts.join("/");
      const output = path.join(destination, relative);
      mkdirSync(path.dirname(output), { recursive: true });
      files.push(relative);
      pipeline(
        entry,
        createWriteStream(output, { flags: "wx", mode: 0o600 }),
      ).then(() => next(), next);
    } catch (error) {
      next(error);
    }
  });
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      budget.bytes -= chunk.length;
      if (budget.bytes < 0) done(new Error("Expanded archive exceeds limit"));
      else done(null, chunk);
    },
  });
  await pipeline(source, createGunzip(), limit, tar);
  if (!files.length) throw new Error("Empty archive");
  return files;
}

async function unpackDependencies(packages, scratch) {
  const nodeModules = path.join(scratch, "locked/node_modules");
  const budget = { bytes: 320 * MiB, entries: 50000 };
  for (const [index, item] of packages.entries()) {
    const file = path.join(job, "packages", index + ".tgz");
    if (statSync(file).size > 32 * MiB)
      throw new Error("Package archive too large");
    const bytes = readFileSync(file);
    verifyPackage(bytes, item);
    const destination = path.join(nodeModules, item.name);
    await unpackArchive(Readable.from([bytes]), destination, budget);
    const manifest = JSON.parse(
      readFileSync(path.join(destination, "package.json"), "utf8"),
    );
    if (manifest.name !== item.name || manifest.version !== item.version)
      throw new Error("Package identity mismatch");
  }
  return nodeModules;
}

function readSelection() {
  const {
    repoKey,
    baseSha,
    modulePath,
    exportName,
    packageRoot = "",
  } = JSON.parse(readFileSync(path.join(job, "input.json"), "utf8"));
  if (
    typeof repoKey !== "string" ||
    typeof baseSha !== "string" ||
    typeof exportName !== "string" ||
    !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repoKey) ||
    !/^[0-9a-f]{40}$/i.test(baseSha) ||
    !safePath(modulePath) ||
    !/\.[jt]sx?$/.test(modulePath) ||
    !/^[a-zA-Z_$][\w$]*$/.test(exportName) ||
    (packageRoot !== "" &&
      (!safePath(packageRoot) || !modulePath.startsWith(packageRoot + "/")))
  )
    throw new Error("Invalid component");
  // Deliberately omit user-provided files, paths to dependencies and overrides.
  return { repoKey, baseSha, modulePath, exportName, packageRoot };
}

async function run(phase) {
  let code = "INVALID_COMPONENT";
  const root = process.cwd();
  const scratch = mkdtempSync("/tmp/studio-compiler-");
  try {
    if (phase !== "plan" && phase !== "build") throw new Error("Unknown phase");
    const input = readSelection();
    code = "INVALID_ARCHIVE";
    const directory = path.join(scratch, "repo");
    const trackedPaths = await unpackArchive(
      createReadStream(path.join(job, "source.tar.gz")),
      directory,
      { bytes: 256 * MiB, entries: 50000 },
    );
    code = "WORKSPACE_UNSUPPORTED";
    // Only the compiler's Tailwind installation is exposed as a fallback.
    // Components and React must resolve from the verified dependency tree.
    const host = path.join(scratch, "host");
    mkdirSync(path.join(host, "node_modules"), { recursive: true });
    symlinkSync(
      path.join(root, "node_modules/tailwindcss"),
      path.join(host, "node_modules/tailwindcss"),
    );
    process.chdir(host);
    const { discover } = await import("./workspace.mjs");
    const {
      plan,
      packageRoot,
      files: sources,
      stylePaths,
      summary,
    } = await discover(input, { directory, trackedPaths });
    const files = sources.filter((f) =>
      /\.(?:[mc]?[jt]sx?|css|json)$/i.test(f.path),
    );
    if (files.length > 128 || Buffer.byteLength(JSON.stringify(files)) > MiB) {
      code = "RESULT_TOO_LARGE";
      throw new Error("Workspace files exceed limit");
    }
    if (phase === "plan") {
      writeFileSync(path.join(job, "plan.json"), JSON.stringify(plan), {
        flag: "wx",
      });
      return;
    }
    code = "PACKAGE_UNSUPPORTED";
    // Recompute the plan from the source before verifying each supplied file.
    const nodeModules = await unpackDependencies(plan.packages, scratch);
    code = "PREVIEW_FAILED";
    const load = createRequire(import.meta.url);
    const { buildLiveComponentPreviewDocument } = load(
      "../../lib/components/live-component-preview.ts",
    );
    const { analyzeComponentStatic } = load(
      "../../lib/components/analyzer/ts-component-analyzer.ts",
    );
    const analysis = analyzeComponentStatic({
      repoKey: input.repoKey,
      commitSha: input.baseSha,
      modulePath: input.modulePath,
      exportName: input.exportName,
      packageRoot,
      files,
    });
    const built = await buildLiveComponentPreviewDocument({
      files: [],
      repoDir: directory,
      packageRoot,
      nodeModulesDirs: [nodeModules],
      stylePaths,
      modulePath: input.modulePath,
      exportName: input.exportName,
      reusableTemplate: true,
    });
    if (!built.ok) throw new Error("Preview did not compile");
    code = "RESULT_TOO_LARGE";
    const result = JSON.stringify({
      ...input,
      packageRoot,
      lockSha256: plan.lockSha256,
      files,
      analysis,
      html: built.html,
      approximateTheme: summary.approximateTheme,
    });
    if (
      Buffer.byteLength(built.html) > 3 * MiB ||
      Buffer.byteLength(result) > 4 * MiB
    )
      throw new Error("Preview exceeds limit");
    writeFileSync(path.join(job, "result.json"), result, { flag: "wx" });
  } catch {
    // Do not export source snippets, paths, thrown messages or stack traces.
    writeFileSync(path.join(job, "error.json"), JSON.stringify({ code }));
    process.exitCode = 1;
  } finally {
    process.chdir(root);
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await run(process.argv[2]);
