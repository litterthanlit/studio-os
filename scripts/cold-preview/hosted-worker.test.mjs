import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { unpackArchive } from "./hosted-worker.mjs";

async function unpack(t, entries, budget = { bytes: 32768, entries: 16 }) {
  const destination = mkdtempSync(path.join(tmpdir(), "studio-extract-"));
  t.after(() => rmSync(destination, { force: true, recursive: true }));
  const archive = pack();
  for (const entry of entries) {
    if (typeof entry === "string") archive.entry({ name: entry }, "fixture");
    else archive.entry(entry);
  }
  archive.finalize();
  const chunks = [];
  for await (const chunk of archive) chunks.push(chunk);
  const bytes = gzipSync(Buffer.concat(chunks));
  const files = await unpackArchive(
    Readable.from([bytes]),
    destination,
    budget,
  );
  return { destination, files };
}

test("single-root extraction returns regular files without the archive prefix", async (t) => {
  const { destination, files } = await unpack(t, [
    { name: "repo/", type: "directory" },
    "repo/src/button.tsx",
    "repo/package.json",
  ]);
  assert.deepEqual(files, ["src/button.tsx", "package.json"]);
  assert.equal(
    readFileSync(path.join(destination, files[0]), "utf8"),
    "fixture",
  );
});

test("reject links, device entries and mixed roots", async (t) => {
  for (const type of ["symlink", "link", "fifo"]) {
    await assert.rejects(
      unpack(t, [{ name: "repo/entry", type, linkname: "child" }]),
      /Unsupported archive/,
    );
  }
  await assert.rejects(unpack(t, ["repo/a", "other/b"]), /one archive root/);
});

test("reject non-canonical paths, vendored dependencies and duplicate files", async (t) => {
  for (const name of [
    "repo/../file",
    "repo/node_modules/a",
    "repo/.git/config",
    "repo/src\\file",
    "/absolute/file",
  ]) {
    await assert.rejects(unpack(t, [name]), /Unsupported archive/);
  }
  await assert.rejects(unpack(t, ["repo/file", "repo/file"]), /EEXIST/);
});

test("charge the compressed archives against one expanded-size and entry budget", async (t) => {
  await assert.rejects(
    unpack(t, ["repo/file"], { bytes: 512, entries: 1 }),
    /exceeds limit/,
  );
  const budget = { bytes: 65536, entries: 1 };
  await unpack(t, ["pkg/file"], budget);
  assert.ok(budget.bytes < 65536);
  await assert.rejects(
    unpack(t, ["other/file"], budget),
    /Unsupported archive/,
  );
});
