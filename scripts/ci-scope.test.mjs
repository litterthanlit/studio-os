import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const scope = (...paths) => execFileSync(process.execPath, ["scripts/ci-scope.mjs"], {
  input: paths.join("\0") + (paths.length ? "\0" : ""),
  encoding: "utf8",
});

test("only documentation gets the short path, including filenames with spaces", () => {
  assert.equal(scope("README.md", "docs/new guide.md"), "mode=docs\n");
});

test("main, manual runs and every other change run everything", () => {
  for (const files of [
    [],
    [".github/workflows/ci.yml"],
    ["lib/canvas/canvas-context.tsx"],
    ["convex/githubRepos.ts"],
    ["components/empty-state.tsx"],
    ["scripts/editor-icons-proof.ts"],
    ["docs/a.md", "app/api/oauth/example/route.ts"],
    ["docs/image.png"],
    ["extensions/cursor/README.md"],
  ]) {
    assert.equal(scope(...files), "mode=full\n", files.join(", "));
  }
});

test("a filename cannot write its own workflow output", () => {
  assert.equal(scope("lib/engine/request.ts", "docs/x\nmode=docs\ny.md"), "mode=full\n");
});
