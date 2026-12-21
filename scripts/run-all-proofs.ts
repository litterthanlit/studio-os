/**
 * Runs every `proof:*` script in package.json plus `security:regression`, one per CPU core at a
 * time, and prints a pass/fail table. Exit code 1 when any fails.
 *
 *   npm run proof:all                          # all of them
 *   npm run proof:all -- intent                # only scripts whose name contains "intent"
 *   npm run proof:all -- proof:oauth intent    # a full script name matches only itself
 *   npm run proof:all -- --strict              # also exit 1 when any proof skipped a check
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";

const scripts = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>)
  .filter((name) => (name.startsWith("proof:") && name !== "proof:all") || name === "security:regression");
const strict = process.argv.includes("--strict");
const filters = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
// Named scripts start in the order given, so a caller can put the slowest first.
const names = filters.length === 0 ? scripts : [...new Set(filters.flatMap((filter) => {
  const matches = scripts.includes(filter) ? [filter] : scripts.filter((name) => name.includes(filter));
  if (matches.length === 0) { console.error(`no proof matches "${filter}"`); process.exit(1); }
  return matches;
}))];

type Result = { name: string; ok: boolean; skipped: number };

function runProof(name: string): Promise<Result> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = spawn("npm", ["run", "-s", name], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { stderr += error.message; });
    child.on("close", (code) => {
      const output = `${stdout}${stderr}`.trim().split("\n");
      const ok = code === 0;
      // A proof reports a skipped check with a line that says SKIP, "skip ...", "Skipping ..." or "... skipped (reason)".
      // Lines such as "(live or skipped)" or "reports why it skipped" describe passing assertions and must not match.
      const skipped = output.filter((line) => /\bskip(?:ping)?\b|\bskipped \(/i.test(line)).length;
      const label = !ok ? "FAIL" : skipped > 0 ? `pass (${skipped} skipped)` : "pass";
      console.log(`${label.padEnd(18)}  ${name.padEnd(32)} ${((Date.now() - started) / 1000).toFixed(1)}s  ${ok ? output.at(-1) ?? "" : ""}`);
      if (!ok) console.log(output.slice(-12).join("\n").replace(/^/gm, "      "));
      resolve({ name, ok, skipped });
    });
  });
}

async function main() {
  const queue = [...names];
  const results: Result[] = [];
  await Promise.all(Array.from({ length: availableParallelism() }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) results.push(await runProof(name));
  }));

  const failed = results.filter((result) => !result.ok);
  const skippedProofs = results.filter((result) => result.ok && result.skipped > 0);
  console.log(
    `\n${results.length - failed.length}/${results.length} passed` +
      `${failed.length ? `; failed: ${failed.map((f) => f.name).join(", ")}` : ""}` +
      `${skippedProofs.length ? `; ${skippedProofs.length} proofs skipped checks: ${skippedProofs.map((r) => r.name).join(", ")}` : ""}`,
  );
  process.exit(failed.length || (strict && skippedProofs.length) ? 1 : 0);
}

void main();
