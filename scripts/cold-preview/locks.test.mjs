import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPlan, resolvePackages, tarball, verifyPackage } from "./locks.mjs";

const integrity =
  "sha512-" + createHash("sha512").update("expected").digest("base64");
const pkg = (name, version = "1.0.0") => ({
  version,
  integrity,
  resolved: tarball({ name, version, integrity }),
});
function npmLock() {
  return {
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { button: "^1" } },
      "node_modules/button": {
        ...pkg("button"),
        dependencies: { "@ui/color": "^1" },
        peerDependencies: { react: "^1" },
      },
      "node_modules/@ui/color": pkg("@ui/color"),
      "node_modules/react": pkg("react"),
      "node_modules/unrelated": { hasInstallScript: true },
    },
  };
}
function pnpmLock() {
  return {
    lockfileVersion: "9.0",
    importers: {
      app: {
        dependencies: {
          button: { specifier: "^1", version: "1.0.0(react@1.0.0)" },
        },
      },
    },
    packages: {
      "button@1.0.0": { resolution: { integrity } },
      "react@1.0.0": { resolution: { integrity } },
    },
    snapshots: {
      "button@1.0.0(react@1.0.0)": { dependencies: { react: "1.0.0" } },
      "react@1.0.0": {},
    },
  };
}
const npmPlan = (lock) => resolvePackages("npm", lock, ".", ["button"]);
test("npm follows reachable dependencies and peers, skipping unrelated build tools", () => {
  assert.deepEqual(
    npmPlan(npmLock())
      .map((p) => p.name)
      .sort(),
    ["@ui/color", "button", "react"],
  );
  assert.equal(
    tarball({ name: "@ui/color", version: "1.0.0", integrity }),
    "https://registry.npmjs.org/@ui/color/-/color-1.0.0.tgz",
  );
});
test("pnpm resolves from the selected importer and exact peer snapshot", () => {
  const lock = pnpmLock();
  assert.deepEqual(
    resolvePackages("pnpm", lock, "app", ["button"]).map((p) => p.name),
    ["button", "react"],
  );
  assert.throws(
    () => resolvePackages("pnpm", lock, "other", ["button"]),
    /No package entry/,
  );
  lock.snapshots = {};
  assert.throws(
    () => resolvePackages("pnpm", lock, "app", ["button"]),
    /Unsupported dependency/,
  );
});
test("reject multiple versions when flattening a pnpm graph", () => {
  const lock = pnpmLock();
  lock.importers.app.dependencies.react = { version: "2.0.0" };
  lock.packages["react@2.0.0"] = { resolution: { integrity } };
  lock.snapshots["react@2.0.0"] = {};
  assert.throws(
    () => resolvePackages("pnpm", lock, "app", ["button", "react"]),
    /Multiple locked variants/,
  );
});
test("reject nested npm resolutions", () => {
  const lock = npmLock();
  lock.packages["node_modules/button/node_modules/@ui/color"] = pkg(
    "@ui/color",
    "2.0.0",
  );
  assert.throws(() => npmPlan(lock), /Nested resolution/);
});
test("reject custom registries, links, install scripts and platform restrictions", () => {
  for (const patch of [
    { resolved: "https://other.invalid/pkg" },
    { link: true },
    { hasInstallScript: true },
    { os: ["linux"] },
    { cpu: ["arm"] },
  ]) {
    const lock = npmLock();
    Object.assign(lock.packages["node_modules/button"], patch);
    assert.throws(
      () => npmPlan(lock),
      /Non-registry resolution|Unsupported dependency/,
    );
  }
});
test("host accepts only exact names, versions and integrity", () => {
  for (const patch of [
    { name: "../ui" },
    { name: "app/other" },
    { name: "https://other.invalid" },
    { version: "latest" },
    { version: "1.2.3/other" },
    { integrity: "" },
  ]) {
    assert.throws(
      () => tarball({ name: "ui", version: "1.0.0", integrity, ...patch }),
      /Expected an exact registry/,
    );
  }
});
test("detect package bytes that disagree with the lock", () => {
  const item = pkg("button");
  verifyPackage(Buffer.from("expected"), item);
  assert.throws(
    () => verifyPackage(Buffer.from("different"), item),
    /integrity mismatch/,
  );
});
test("check the manifest and reject missing, ambiguous or stale lockfiles", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cold-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const put = (name, data) =>
    writeFileSync(path.join(dir, name), JSON.stringify(data));
  const read = () => readPlan(dir, "", ["button"]);
  assert.throws(read, /one unambiguous/);
  put("package.json", { dependencies: { button: "^2" } });
  put("package-lock.json", npmLock());
  assert.throws(read, /stale direct/);
  put("package.json", { dependencies: { button: "^1" } });
  assert.equal(read().packages.length, 3);
  put("pnpm-lock.yaml", pnpmLock());
  assert.throws(read, /one unambiguous/);
});
