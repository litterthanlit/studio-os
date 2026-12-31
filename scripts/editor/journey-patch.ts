import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Independently apply the exact patch a tester would copy. Its bytes must
 * match what Studio rebuilt and Git must be able to take it back exactly. */
export function checkPatch(path: string, line: number, before: Uint8Array, after: Uint8Array, diff: string) {
  const original = Buffer.from(before).toString().split("\n");
  const changed = Buffer.from(after).toString().split("\n");
  assert.equal(changed.length, original.length);
  assert.deepEqual(changed.flatMap((text, i) => text === original[i] ? [] : [i + 1]), [line]);
  const cwd = mkdtempSync(join(tmpdir(), "studio-kept-"));
  const file = join(cwd, path);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, before);
    const apply = (...args: string[]) => execFileSync("git", ["apply", "--whitespace=error-all", ...args], { cwd, input: diff });
    apply();
    assert.deepEqual(readFileSync(file), Buffer.from(after));
    apply("--reverse");
    assert.deepEqual(readFileSync(file), Buffer.from(before));
  } finally { rmSync(cwd, { force: true, recursive: true }); }
}
