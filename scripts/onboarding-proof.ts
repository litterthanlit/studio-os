/**
 * Proof gate: GitHub-first onboarding helpers (repo picker).
 *   1. parseRepoQuery: URL vs search term
 *   2. rankReposForPicker: "looks like your app" flag, ordering, meta line, term filter
 *   3. listAppRoots: app roots in a monorepo tree
 *   4. repoInputError: messages and actions
 *   5. analyzeRepoError: signed-in vs signed-out 404 copy; findInstalledRepo for pasted URLs
 *   6. New Project modal: one-screen repo picker, no source tabs; createProjectFromAnalysis exported
 *
 * Run: npm run proof:onboarding
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  analyzeRepoError,
  findInstalledRepo,
  listAppRoots,
  parseRepoQuery,
  rankReposForPicker,
  repoInputError,
} from "../lib/repo/repo-picker";

assert.deepEqual(parseRepoQuery("https://github.com/litterthanlit/studio-os.git"), { kind: "url", fullName: "litterthanlit/studio-os" });
assert.deepEqual(parseRepoQuery("  Studio  "), { kind: "search", term: "studio" });

const now = Date.parse("2026-12-04T12:00:00Z");
const ranked = rankReposForPicker([
  { fullName: "a/old", pushedAt: "2026-11-01T00:00:00Z", language: "TypeScript" },
  { fullName: "a/studio-os", pushedAt: "2026-12-04T09:00:00Z", language: "TypeScript", private: true },
] as never, { now, hintRepoKey: "github.com/a/studio-os" });
assert.equal(ranked[0].fullName, "a/studio-os");
assert.equal(ranked[0].looksLikeYourApp, true);
assert.equal(ranked[0].meta, "TypeScript · pushed today");
assert.equal(ranked.filter((r) => r.looksLikeYourApp).length, 1);
assert.equal(rankReposForPicker(ranked, { now, term: "old" }).length, 1);

// No hint: most recent TS/JS repo pushed within 7 days gets the flag; stale repos get none.
const noHint = rankReposForPicker([
  { fullName: "a/py", pushedAt: "2026-12-04T10:00:00Z", language: "Python" },
  { fullName: "a/web", pushedAt: "2026-12-02T10:00:00Z", language: "JavaScript" },
  { fullName: "a/old", pushedAt: "2026-11-01T00:00:00Z", language: "TypeScript" },
] as never, { now });
assert.equal(noHint[0].fullName, "a/web");
assert.equal(noHint[0].looksLikeYourApp, true);
assert.equal(noHint[0].meta, "JavaScript · pushed 2 days ago");
assert.equal(noHint.filter((r) => r.looksLikeYourApp).length, 1);
assert.equal(rankReposForPicker([{ fullName: "a/old", pushedAt: "2026-11-01T00:00:00Z", language: "TypeScript" }] as never, { now })[0].looksLikeYourApp, false);
assert.equal(rankReposForPicker([{ fullName: "a/y", pushedAt: "2026-12-03T10:00:00Z", language: null }] as never, { now })[0].meta, "Repo · pushed yesterday");
assert.equal(rankReposForPicker([{ fullName: "a/n", pushedAt: null, language: "Go" }] as never, { now })[0].meta, "Go");

// The /home?repo= hint may be a raw URL or mixed case; it is normalized before matching.
const urlHint = rankReposForPicker([
  { fullName: "a/other", pushedAt: "2026-12-04T10:00:00Z", language: "TypeScript" },
  { fullName: "A/Studio-OS", pushedAt: "2026-11-01T00:00:00Z", language: "TypeScript" },
] as never, { now, hintRepoKey: "https://github.com/A/Studio-OS" });
assert.equal(urlHint[0].fullName, "A/Studio-OS");
assert.equal(urlHint[0].looksLikeYourApp, true);
assert.equal(urlHint.filter((r) => r.looksLikeYourApp).length, 1);

assert.deepEqual(listAppRoots(["package.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.mjs", "apps/docs/package.json", "apps/docs/vite.config.ts", "packages/ui/package.json"]), ["", "apps/docs", "apps/web"]);
assert.deepEqual(listAppRoots(["package.json", "src/index.ts"]), [""]);

assert.equal(repoInputError("not_found_signed_out").action, "connect_github");
assert.match(repoInputError("not_found_signed_out").message, /Connect GitHub to open private repos/);
assert.equal(repoInputError("rate_limited").action, "retry");
assert.equal(repoInputError("not_found").action, "adjust_access");
assert.equal(repoInputError("too_large").action, null);

// A 404 on a pasted URL suggests connecting GitHub only when GitHub is not connected.
assert.equal(analyzeRepoError(404, { publicRepo: true, githubConnected: false })?.action, "connect_github");
assert.match(analyzeRepoError(404, { publicRepo: true, githubConnected: false })!.message, /Connect GitHub to open private repos/);
const signedIn404 = analyzeRepoError(404, { publicRepo: true, githubConnected: true });
assert.equal(signedIn404?.action, "adjust_access");
assert.doesNotMatch(signedIn404!.message, /Connect GitHub/);
assert.equal(analyzeRepoError(404, { publicRepo: false, githubConnected: true })?.action, "adjust_access");
assert.equal(analyzeRepoError(429, { publicRepo: true, githubConnected: false })?.action, "retry");
assert.equal(analyzeRepoError(502, { publicRepo: true, githubConnected: true }), null);

// A pasted URL of an installed (possibly private) repo resolves to the installation, whatever its case or form.
const installedRepos = [{ fullName: "Acme/Private-App" }, { fullName: "acme/site" }] as never as Array<{ fullName: string }>;
assert.equal(findInstalledRepo(installedRepos as never, "https://github.com/acme/private-app.git")?.fullName, "Acme/Private-App");
assert.equal(findInstalledRepo(installedRepos as never, "vercel/next.js"), undefined);

const ROOT = path.resolve(__dirname, "..");
const modalSrc = readFileSync(path.join(ROOT, "components/new-project-modal.tsx"), "utf8");
assert.ok(!modalSrc.includes('role="tablist"'), "new-project-modal.tsx has no source tablist");
assert.ok(!modalSrc.includes('"From GitHub"'), "new-project-modal.tsx has no \"From GitHub\" tab label");
assert.ok(modalSrc.includes("Start from your repo."), "new-project-modal.tsx shows \"Start from your repo.\"");
// Closing or going back during setup aborts it: the fetch gets the signal, and an aborted run
// stops before creating the project and before navigating.
const startSetup = modalSrc.slice(modalSrc.indexOf("async function startSetup"), modalSrc.indexOf("async function handleFolderFilesChange"));
assert.match(modalSrc, /body: JSON\.stringify\(body\),\s*signal,/, "analyze fetch receives the abort signal");
const createAt = startSetup.indexOf("createProjectFromAnalysis(");
const pushAt = startSetup.indexOf("router.push(");
assert.ok(createAt > 0 && pushAt > createAt, "startSetup creates, then navigates");
assert.match(
  startSetup,
  /if \(signal\.aborted\) return;\s*const \{ projectId \} = await createProjectFromAnalysis\(/,
  "aborted setup never creates a project",
);
assert.ok(startSetup.slice(createAt, pushAt).includes("if (signal.aborted) return;"), "aborted setup never navigates");
assert.match(modalSrc, /function close\(\) \{\s*cancelSetup\(\);\s*onClose\(\);/, "close aborts setup");
assert.match(modalSrc, /function backToRepos\(\) \{\s*cancelSetup\(\);/, "Back aborts setup");

const createPath = path.join(ROOT, "lib/repo/create-project-from-analysis.ts");
assert.ok(existsSync(createPath), "lib/repo/create-project-from-analysis.ts exists");
assert.match(readFileSync(createPath, "utf8"), /export async function createProjectFromAnalysis\b/);

// Settings shows the connection only; operator App setup lives in docs/deploy/github.md.
const settingsSrc = readFileSync(path.join(ROOT, "app/(dashboard)/settings/GitHubConnectionSection.tsx"), "utf8");
assert.ok(!settingsSrc.includes("buildGithubAppManifest"), "Settings does not reference buildGithubAppManifest");
assert.ok(!settingsSrc.includes("/api/auth/github/manifest-callback"), "Settings does not reference the manifest callback");
assert.ok(!settingsSrc.includes("settings/apps/new"), "Settings has no App-creation form");
assert.ok(!settingsSrc.includes("GITHUB_APP_ID"), "Settings does not list operator env vars");
assert.ok(settingsSrc.includes("useGithubConnect"), "Settings reuses the shared connect popup hook");
const deployDoc = path.join(ROOT, "docs/deploy/github.md");
assert.ok(existsSync(deployDoc), "docs/deploy/github.md exists");
const deploySrc = readFileSync(deployDoc, "utf8");
for (const name of ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) {
  assert.ok(deploySrc.includes(name), `docs/deploy/github.md mentions ${name}`);
}
assert.ok(deploySrc.includes("/api/auth/github/manifest-callback"), "docs/deploy/github.md explains the manifest flow");

// The connect hook lives in its own module, keeps the origin check, honours returnTo, and splits error from notice.
const hookSrc = readFileSync(path.join(ROOT, "components/github/useGithubConnect.ts"), "utf8");
assert.match(hookSrc, /event\.origin\s*(?:===|!==)\s*window\.location\.origin/, "hook verifies event.origin");
assert.match(hookSrc, /returnTo:\s*string\s*=\s*"\/home"/, "hook returnTo defaults to /home");
assert.match(hookSrc, /JSON\.stringify\(\{ returnTo, popup: true \}\)/, "hook posts the returnTo parameter");
assert.match(hookSrc, /return \{ connect, connecting, notice, error \}/, "hook returns error separately from notice");
assert.ok(!readFileSync(path.join(ROOT, "components/new-project/RepoPicker.tsx"), "utf8").includes("export function useGithubConnect"), "RepoPicker no longer defines the hook");
assert.ok(/useGithubConnect\([\s\S]*?,\s*"\/settings"\s*\)/.test(settingsSrc), "Settings connects with returnTo /settings");
assert.ok(/role="alert"[\s\S]{0,120}connectError/.test(settingsSrc), "Settings shows connect failures as alerts");
const manifestRoute = readFileSync(path.join(ROOT, "app/api/auth/github/manifest-callback/route.ts"), "utf8");
assert.ok(!/Settings/.test(manifestRoute), "manifest-callback no longer points operators to Settings");
assert.ok(manifestRoute.includes("docs/deploy/github.md"), "manifest-callback points to docs/deploy/github.md");

// The GitHub App is the one way to connect: the OAuth-app mode is gone from every source tree.
const OAUTH_MODE_MARKERS = ['"github-oauth"', "getGithubOAuthConfig", "listOAuthUserRepos", "GITHUB_OAUTH_CLIENT_ID"];
function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "_generated" || entry.name === "node_modules") return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [full] : [];
  });
}
const oauthModeHits = ["app", "lib", "components", "convex"]
  .flatMap((dir) => listSourceFiles(path.join(ROOT, dir)))
  .flatMap((file) => {
    const src = readFileSync(file, "utf8");
    return OAUTH_MODE_MARKERS.filter((marker) => src.includes(marker)).map((marker) => `${path.relative(ROOT, file)}: ${marker}`);
  });
assert.deepEqual(oauthModeHits, [], "no OAuth-app mode left in app/, lib/, components/ or convex/");

console.log("onboarding proof: all checks passed");
