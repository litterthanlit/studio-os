import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const LITT_PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";
export const SHADCN_PINNED_SHA = "b19754fa65a9b47d361d1c4c3d4167505fdaf41c";

function checkout(dir: string, repo: string, sha: string) {
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: dir, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  git("init", "--quiet");
  git("fetch", "--quiet", "--no-tags", "--depth=1", `https://github.com/${repo}.git`, sha);
  git("checkout", "--quiet", "--detach", "FETCH_HEAD");
  assert.equal(git("rev-parse", "HEAD").trim(), sha, `Unexpected revision for ${repo}`);
  console.log(`Checked out ${repo}@${sha}`);
  return dir;
}

function install(dir: string, manifestDir: string) {
  // Keep the Git trees clean and exclude repository npm config and lifecycle scripts.
  mkdirSync(dir);
  for (const file of ["package.json", "package-lock.json"]) {
    copyFileSync(join(manifestDir, file), join(dir, file));
  }
  execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
  return join(dir, "node_modules");
}

/** Provision only the pinned public examples used by this proof, outside the Studio checkout. */
export function provisionComponentProofFixtures() {
  const root = mkdtempSync(join(tmpdir(), "studio-component-proof-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  const litt = checkout(join(root, "litt"), "litterthanlit/litt.md", LITT_PINNED_SHA);
  const shadcn = checkout(join(root, "shadcn"), "shadcn-ui/ui", SHADCN_PINNED_SHA);
  // The drawer's server routes discover the same paths as the detached worker and verifier.
  process.env.LITT_MD_FIXTURE_DIR = litt;
  process.env.SHADCN_UI_FIXTURE_DIR = shadcn;
  process.env.LITT_MD_NODE_MODULES = install(join(root, "gallery-deps"), join(litt, "gallery"));
  process.env.SHADCN_UI_NODE_MODULES = install(join(root, "badge-deps"),
    "tests/live-component-verifier/fixtures/shadcn-badge/deps");
}
