import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const checks = Object.keys(scripts).filter((name) =>
  name.startsWith("proof:") || name === "security:regression" || name === "qa:canvas-trust"
);
const failures = [];

// Keep each proof in its own process. Several install mocks or change process.env.
for (const name of checks) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", name], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) failures.push(name);
}

console.log(`\n${checks.length - failures.length}/${checks.length} checks passed.`);
if (failures.length) {
  console.error(`Failed checks include ${failures.join(", ")}`);
  process.exitCode = 1;
}
