/** Test only. The pinned app, build scripts and tests are reviewed together. No live agent input. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { applyEdits } from "../../../lib/cloud/edits";
import { layoutOptionForSource } from "../../../lib/cloud/layout-live/validate";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { installArgs, prepare } from "../../../lib/cloud/runner/plan";
import { sanitizeFrame } from "../../../lib/cloud/runner/sandbox";
import type { CloudEdit, CloudRunner, RenderInput } from "../../../lib/cloud/types";
import { launchBrowser } from "./browser";

const run = promisify(execFile);
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const rootPath = "gallery";
const screen = "gallery/src/gallery/pages/00-showcase.tsx";
// Digest of the sorted [path, sha256] tuples at 4fdbcc358943a4b003deba6c25d24be96e7483a1.
// Never invoke Git or npm in the supplied directory, and never write back into it.
const pinned = "d962db50d049b05e1fbe3b6c2b040614adc7202f7d8932ca244a3ee22dc20cfa";
async function fixtureBytes(dir: string) {
  const files: RenderInput["files"] = Object.create(null);
  let bytes = 0;
  async function visit(path: string) {
    const absolute = join(dir, path);
    const stat = await lstat(absolute);
    assert(!stat.isSymbolicLink() && path.length < 512);
    if (stat.isDirectory()) {
      for (const name of await readdir(absolute)) {
        if (name !== "node_modules") await visit(path + "/" + name);
      }
      return;
    }
    bytes += stat.size;
    assert(stat.isFile() && bytes < 32_000_000);
    files[path] = await readFile(absolute);
  }
  await visit(rootPath);
  for (const style of ["tokens", "tailwind"]) await visit("skills/matter-ui/assets/" + style + ".css");
  const hash = createHash("sha256");
  for (const p of Object.keys(files).sort()) hash.update(JSON.stringify([p, digest(files[p])]));
  assert.equal(hash.digest("hex"), pinned, "Use a clean fixture at 4fdbcc35");
  return files;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((ready, reject) => server.on("error", reject).listen(0, "127.0.0.1", ready));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new Error("No port");
  return String(address.port);
}

// Permit only literal, inline presentation changes to existing start tags in this
// private fixture. No new JSX, code, interpolations, script, path, or URL input.
function presentationOnly({ path, find, replace }: CloudEdit) {
  assert(path === screen && /^<(?:article|div|h1|header|p|section) [^<>]+>$/.test(find));
  const prefix = find.slice(0, -1) + " style={{ ";
  assert(replace.startsWith(prefix) && replace.endsWith(" }}>"));
  const value = replace.slice(prefix.length, -4);
  const fields = value.split(/,\s*(?=[a-zA-Z]+:)/);
  assert(
    fields.every(
      (field) =>
        /^[a-zA-Z]+:(?:-?\d+(?:\.\d+)?|"[a-zA-Z0-9 ,#.%()-]+")$/.test(field) && !/url\(/i.test(field),
    ),
  );
}

export async function screenFixture(
  dir: string,
  allowedEdits: CloudEdit[][] = [],
  receiveLive?: (raw: unknown) => void,
) {
  const original = await fixtureBytes(dir);
  const known = [
    original,
    ...allowedEdits.map((edits) => {
      edits.forEach(presentationOnly);
      return applyEdits(original, { rootPath, paths: [screen] }, edits);
    }),
  ];
  const { args, generators, pkg, lock } = prepare(original, rootPath);
  const temp = await mkdtemp(join(tmpdir(), "studio-full-screen-"));
  const cwd = join(temp, rootPath);
  const close = () => rm(temp, { recursive: true, force: true, maxRetries: 3 });
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "development",
    HOME: temp,
    TMPDIR: temp,
    CI: "1",
    PATH: process.env.PATH,
    npm_config_cache: process.env.npm_config_cache || join(temp, ".npm"),
  };
  try {
    await mkdir(cwd);
    await writeFile(join(cwd, "package.json"), JSON.stringify(pkg));
    await writeFile(join(cwd, "package-lock.json"), JSON.stringify(lock));
    await run("npm", [...installArgs, "--prefer-offline"], { cwd, env, timeout: 90000 });
    for (const [path, content] of Object.entries(original)) {
      const file = join(temp, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    // Only the pinned baseline runs asset generators. Variants change presentation alone.
    for (const gen of generators)
      await run(
        process.execPath,
        ["--permission", "--allow-fs-read=" + temp, "--allow-fs-write=" + temp, gen],
        { cwd, env, timeout: 60000 },
      );
    const runner: CloudRunner = {
      async render(input) {
        input.signal?.throwIfAborted();
        assert.equal(input.rootPath, rootPath);
        assert.equal(input.route, "/showcase");
        const match = known.find(
          (k) =>
            Object.keys(k).length === Object.keys(input.files).length &&
            Object.keys(k).every((p) => input.files[p] && Buffer.from(k[p]).equals(input.files[p])),
        );
        assert(match, "Unknown screen fixture");
        await writeFile(join(temp, screen), match[screen]);
        const port = await freePort();
        const app = spawn(process.execPath, [...args.slice(0, -1), port], {
          cwd,
          env,
          detached: true,
          stdio: "ignore",
        });
        try {
          const browser = await launchBrowser();
          try {
            const frame = await capture(browser, "http://127.0.0.1:" + port, {
              ...input,
              pressSelector: input.pressSelector,
              live: receiveLive && input.option ? layoutOptionForSource(input.files, input.option) : undefined,
            });
            const safe = sanitizeFrame(frame, input);
            assert(
              safe.scrollY
                ? safe.targets.length > 0
                : safe.targets.some((t) => t.selector === "#page-showcase"),
              "Unexpected gallery view",
            );
            if (receiveLive && input.option && "liveLayout" in frame) receiveLive(frame.liveLayout);
            return safe;
          } finally {
            await browser.close();
          }
        } finally {
          if (app.pid && app.exitCode === null) process.kill(-app.pid, "SIGKILL");
        }
      },
    };
    return { files: structuredClone(original), runner, close };
  } catch (error) {
    await close();
    throw error;
  }
}
