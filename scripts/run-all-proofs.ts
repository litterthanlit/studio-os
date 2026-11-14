/**
 * Runs every `proof:*` script in package.json plus `security:regression`, one after another,
 * and prints a pass/fail table. Exit code 1 when any fails.
 *
 *   npm run proof:all              # all of them
 *   npm run proof:all -- intent    # only scripts whose name contains "intent"
 *   npm run proof:all -- --strict  # also exit 1 when any proof skipped a check
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const scripts = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>);
const strict = process.argv.includes("--strict");
const filter = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const names = scripts
  .filter((name) => (name.startsWith("proof:") && name !== "proof:all") || name === "security:regression")
  .filter((name) => !filter || name.includes(filter));

const results: { name: string; ok: boolean; seconds: number; tail: string; skipped: number }[] = [];
for (const name of names) {
  const started = Date.now();
  const run = spawnSync("npm", ["run", "-s", name], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim().split("\n");
  const ok = run.status === 0;
  const skipped = output.filter((line) => /\bSKIP\b|\bSkipping\b/.test(line)).length;
  results.push({ name, ok, seconds: (Date.now() - started) / 1000, tail: output.slice(ok ? -1 : -12).join("\n"), skipped });
  const label = !ok ? "FAIL" : skipped > 0 ? `pass (${skipped} skipped)` : "pass";
  console.log(`${label}  ${name.padEnd(32)} ${((Date.now() - started) / 1000).toFixed(1)}s  ${ok ? output.at(-1) ?? "" : ""}`);
  if (!ok) console.log(results.at(-1)!.tail.replace(/^/gm, "      "));
}

const failed = results.filter((result) => !result.ok);
const skippedProofs = results.filter((result) => result.ok && result.skipped > 0);
console.log(
  `\n${results.length - failed.length}/${results.length} passed` +
    `${failed.length ? `; failed: ${failed.map((f) => f.name).join(", ")}` : ""}` +
    `${skippedProofs.length ? `; ${skippedProofs.length} proofs skipped checks: ${skippedProofs.map((r) => r.name).join(", ")}` : ""}`,
);
process.exit(failed.length || (strict && skippedProofs.length) ? 1 : 0);
