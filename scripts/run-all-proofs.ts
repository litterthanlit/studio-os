/**
 * Runs every `proof:*` script in package.json plus `security:regression`, one after another,
 * and prints a pass/fail table. Exit code 1 when any fails.
 *
 *   npm run proof:all              # all of them
 *   npm run proof:all -- intent    # only scripts whose name contains "intent"
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const scripts = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>);
const filter = process.argv[2];
const names = scripts
  .filter((name) => (name.startsWith("proof:") && name !== "proof:all") || name === "security:regression")
  .filter((name) => !filter || name.includes(filter));

const results: { name: string; ok: boolean; seconds: number; tail: string }[] = [];
for (const name of names) {
  const started = Date.now();
  const run = spawnSync("npm", ["run", "-s", name], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim().split("\n");
  const ok = run.status === 0;
  results.push({ name, ok, seconds: (Date.now() - started) / 1000, tail: output.slice(ok ? -1 : -12).join("\n") });
  console.log(`${ok ? "pass" : "FAIL"}  ${name.padEnd(32)} ${((Date.now() - started) / 1000).toFixed(1)}s  ${ok ? output.at(-1) ?? "" : ""}`);
  if (!ok) console.log(results.at(-1)!.tail.replace(/^/gm, "      "));
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.name).join(", ")}` : ""}`);
process.exit(failed.length ? 1 : 0);
