/**
 * Proof gate: GitHub-first onboarding helpers (repo picker).
 *   1. parseRepoQuery: URL vs search term
 *   2. rankReposForPicker: "looks like your app" flag, ordering, meta line, term filter
 *   3. listAppRoots: app roots in a monorepo tree
 *   4. repoInputError: messages and actions
 *   5. analyzeRepoError: 401 sign-in copy, signed-in vs signed-out vs unconfigured 404 copy; findInstalledRepo for pasted URLs
 *   6. New Project modal: one-screen repo picker, no source tabs; createProjectFromAnalysis exported
 *   7. Dialog focus, connect-popup refresh, client-only search, row names, legacy OAuth token purge
 *   8. Capture pages: capturablePaths, isLoginWall, the response budget, capture slots, route input
 *      checks (400/401), and (with Chromium) a capture of a stubbed site: JPEG, login walls (redirect,
 *      401, same-URL sign-in screen), 404, redirect to a private host, a budget too small to fit
 *   9. Reading-your-repo progress: setup-steps reducers, capture references laid out left of the first
 *      artboard, the createProjectFromAnalysis payload (mocked Convex, stubbed localStorage), the
 *      analyze-repo response (previewUrl, appRoots) with a stubbed GitHub, and the progress view's
 *      abort, sign-in, focus and reduced-motion invariants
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
  SIGN_IN_MESSAGE,
} from "../lib/repo/repo-picker";
import { fetchRepoPreviewUrl, pickPreviewUrl } from "../lib/repo/preview-url";
import { budgetDecision, CAPTURE_RESPONSE_BUDGET, capturablePaths, capturePages, claimCaptureSlot, isLoginWall, MAX_CAPTURES_PER_INSTANCE } from "../lib/repo/capture-pages";
import type { PublicTransport } from "../lib/render/public-fetch";
import { POST as capturePagesPOST } from "../app/api/projects/capture-pages/route";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { assertReadOnlyGithubPermissions, buildGithubAppManifest } from "../lib/repo/github-app";
import { analyzeRepoFiles } from "../lib/repo/analyze-repo";
import {
  activeStepLabel,
  applyAnalysis,
  applyAppRoots,
  applyCapture,
  applyCreating,
  applyPreviewUrl,
  buildCaptureReferences,
  initialSetupState,
  skipCapture,
  stepLabel,
  storeSwatches,
  type SetupStepId,
} from "../lib/repo/setup-steps";
import { createProjectFromAnalysis } from "../lib/repo/create-project-from-analysis";
import { getArtboardStartX, loadSavedUnifiedCanvas, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import { POST as analyzeRepoPOST } from "../app/api/projects/analyze-repo/route";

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

// A 404 on a pasted URL suggests connecting GitHub only when the App is configured and GitHub is not connected.
const gh = (githubConnected: boolean, githubConfigured = true) => ({ publicRepo: true, githubConnected, githubConfigured });
assert.equal(analyzeRepoError(404, gh(false))?.action, "connect_github");
assert.match(analyzeRepoError(404, gh(false))!.message, /Connect GitHub to open private repos/);
const signedIn404 = analyzeRepoError(404, gh(true));
assert.equal(signedIn404?.action, "adjust_access");
assert.doesNotMatch(signedIn404!.message, /Connect GitHub/);
assert.equal(analyzeRepoError(404, { publicRepo: false, githubConnected: true, githubConfigured: true })?.action, "adjust_access");
// No GitHub App on the deployment: a 404 is a plain not-found, never "Connect GitHub".
const unconfigured404 = analyzeRepoError(404, gh(false, false));
assert.deepEqual(unconfigured404, repoInputError("not_found"));
assert.doesNotMatch(unconfigured404!.message, /Connect GitHub/);
assert.notEqual(unconfigured404!.action, "connect_github");
assert.equal(analyzeRepoError(429, gh(false))?.action, "retry");
assert.equal(analyzeRepoError(502, gh(true)), null);
// A 401 means the Studio OS session is missing: sign-in copy and no retry action, whatever the GitHub state.
for (const opts of [gh(false), gh(true), gh(false, false)]) {
  assert.deepEqual(analyzeRepoError(401, opts), { message: SIGN_IN_MESSAGE, action: null });
}
assert.deepEqual(repoInputError("sign_in_required"), { message: SIGN_IN_MESSAGE, action: null });

// A pasted URL of an installed (possibly private) repo resolves to the installation, whatever its case or form.
const installedRepos = [{ fullName: "Acme/Private-App" }, { fullName: "acme/site" }] as never as Array<{ fullName: string }>;
assert.equal(findInstalledRepo(installedRepos as never, "https://github.com/acme/private-app.git")?.fullName, "Acme/Private-App");
assert.equal(findInstalledRepo(installedRepos as never, "vercel/next.js"), undefined);

const ROOT = path.resolve(__dirname, "..");
const modalSrc = readFileSync(path.join(ROOT, "components/new-project-modal.tsx"), "utf8");
assert.ok(!modalSrc.includes('role="tablist"'), "new-project-modal.tsx has no source tablist");
assert.ok(!modalSrc.includes('"From GitHub"'), "new-project-modal.tsx has no \"From GitHub\" tab label");
assert.ok(modalSrc.includes("Start from your repo."), "new-project-modal.tsx shows \"Start from your repo.\"");
// Closing or going back during setup aborts it: the analyze and capture fetches get the signal, and
// an aborted run stops before creating the project and before opening the canvas. The flow lives in
// useRepoSetup; the modal's close and Back cancel it.
const setupSrc = readFileSync(path.join(ROOT, "components/new-project/useRepoSetup.ts"), "utf8");
const startSetup = setupSrc.slice(setupSrc.indexOf("async function start("), setupSrc.indexOf("function chooseRoot("));
assert.ok(startSetup.length > 200, "useRepoSetup has start() followed by chooseRoot()");
assert.match(setupSrc, /body: JSON\.stringify\(body\),\s*signal,/, "analyze fetch receives the abort signal");
assert.match(setupSrc, /signal\.addEventListener\("abort", stop\)/, "closing the dialog also aborts the capture request");
const createAt = startSetup.indexOf("createProjectFromAnalysis(");
const openAt = startSetup.indexOf("finish(projectId)");
assert.ok(createAt > 0 && openAt > createAt, "start() creates, then opens the canvas");
assert.match(setupSrc, /function finish\(projectId: string\) \{\s*if \(!holdRef\.current\) return openCanvas\(projectId\);/, "finish opens the canvas unless the connect sheet holds it");
assert.match(setupSrc, /function cancel\(\) \{\s*abortRef\.current\?\.abort\(\);\s*abortRef\.current = null;\s*holdRef\.current = false;\s*setReadyProjectId\(null\);/, "cancel drops a held canvas without opening it");
assert.match(
  startSetup,
  /if \(signal\.aborted\) return;\s*const \{ projectId \} = await createProjectFromAnalysis\(/,
  "aborted setup never creates a project",
);
assert.ok(startSetup.slice(createAt, openAt).includes("if (signal.aborted) return;"), "aborted setup never opens the canvas");
assert.match(modalSrc, /function close\(\) \{\s*cancelSetup\(\);\s*onClose\(\);/, "close aborts setup");
assert.match(modalSrc, /function backToRepos\(\) \{\s*cancelSetup\(\);/, "Back aborts setup");
assert.match(modalSrc, /function cancelSetup\(\) \{\s*setup\.cancel\(\);/, "cancelSetup aborts the hook's run");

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

// Signed out of Studio OS: the modal says so before calling analyze-repo, and uses the shared sign-in copy.
assert.ok(!/const SIGN_IN_MESSAGE\s*=/.test(modalSrc + setupSrc), "SIGN_IN_MESSAGE comes from lib/repo/repo-picker");
assert.match(
  startSetup,
  /if \(convexReady && currentUser === null\) throw new Error\(SIGN_IN_MESSAGE\);\s*const result = await analyzeTarget\(/,
  "a signed-out user is told to sign in before the repo is read",
);
assert.match(setupSrc, /githubConfigured:\s*target\.kind === "installed"/, "setup passes githubConfigured to analyzeRepoError");

// Dialog focus: every view heading is focusable, the hook moves focus to it on view change,
// restores the opener on close, and the Tab trap pulls focus back from outside the dialog.
assert.equal((modalSrc.match(/<h2 id="new-project-title" ref=\{headingRef\} tabIndex=\{-1\}/g) ?? []).length, 4, "all four view headings take headingRef and tabIndex -1");
assert.match(modalSrc, /useDialogFocus\(modalRef, headingRef, focusKey\)/, "modal uses useDialogFocus");
assert.match(modalSrc, /const focusKey = view === "setup" \? `setup:\$\{setup\.phase\}` : view;/, "the setup view's phases (Which app?, progress, error) each move focus to the heading");
const focusSrc = readFileSync(path.join(ROOT, "components/new-project/useDialogFocus.ts"), "utf8");
assert.match(focusSrc, /headingRef\.current\?\.focus\(\)/, "view change focuses the heading");
assert.match(focusSrc, /\}, \[dialogRef, headingRef, view\]\);/, "heading focus runs when view changes");
assert.match(focusSrc, /opener\.focus\(\)/, "closing restores focus to the opener");
assert.match(focusSrc, /if \(!dialog\.contains\(active\)\) \{\s*e\.preventDefault\(\);/, "Tab from outside the dialog is pulled back in");

// Adjust GitHub access: a closed popup refreshes the caller (GitHub does not redirect back for existing installs).
assert.match(
  hookSrc,
  /if \(!popup\.closed\) return;\s*finish\(\);\s*onChangeRef\.current\(\);/,
  "closing the connect popup calls onChange",
);

// Search filters the one listing on the client: no per-term refetch against the rate-limited route.
const pickerSrc = readFileSync(path.join(ROOT, "components/new-project/RepoPicker.tsx"), "utf8");
assert.ok(!pickerSrc.includes("?q="), "RepoPicker never sends ?q= to the repos route");
assert.ok(!/loadRepos\(searchTerm\)/.test(pickerSrc), "RepoPicker does not refetch per search term");
// Row buttons are named by their content (repo name, Private, flag, meta), not an aria-label that hides it.
assert.ok(!/aria-label=\{`Start from/.test(pickerSrc), "repo rows have no aria-label overriding their content");
assert.match(pickerSrc, /<span className="sr-only">Private<\/span>/, "private repos announce Private");

// Legacy OAuth-mode tokens (repo scope) are purged by a one-shot internal mutation that matches only those rows.
const tokensSrc = readFileSync(path.join(ROOT, "convex/providerTokens.ts"), "utf8");
const purgeAt = tokensSrc.indexOf("export const purgeLegacyGithubOAuthTokens = internalMutation(");
assert.ok(purgeAt > 0, "providerTokens exports purgeLegacyGithubOAuthTokens as an internalMutation");
const purgeSrc = tokensSrc.slice(purgeAt, tokensSrc.indexOf("\n});", purgeAt));
assert.match(purgeSrc, /if \(row\.provider === "github" && row\.metadata\?\.mode === "oauth"\) \{\s*await ctx\.db\.delete\(row\._id\);/, "purge deletes only provider github + metadata.mode oauth rows");
assert.equal((purgeSrc.match(/ctx\.db\.delete\(/g) ?? []).length, 1, "purge has exactly one delete, behind the filter");
assert.match(purgeSrc, /returns: v\.object\(\{ deleted: v\.number\(\) \}\)/, "purge returns the count");
assert.ok(deploySrc.includes("npx convex run providerTokens:purgeLegacyGithubOAuthTokens"), "docs/deploy/github.md tells operators how to run the purge");

// Find the deployed site (GitHub deployments), offline: DNS and fetch are stubbed.
async function proveDeployedSite() {
  const publicDns = async () => ["93.184.216.34"];
  const d = (environment: string, createdAt: string, state: string, environmentUrl: string | null) => ({ environment, createdAt, state, environmentUrl });
  assert.equal(await pickPreviewUrl([d("Preview", "2026-12-04", "success", "https://p.vercel.app"), d("Production", "2026-12-01", "success", "https://site.com")], null, publicDns), "https://site.com");
  assert.equal(await pickPreviewUrl([d("Preview", "2026-12-01", "success", "https://old.vercel.app"), d("Preview", "2026-12-04", "success", "https://new.vercel.app")], null, publicDns), "https://new.vercel.app");
  assert.equal(await pickPreviewUrl([d("Production", "2026-12-04", "failure", "https://bad.com")], "https://home.com", publicDns), "https://home.com");
  assert.equal(await pickPreviewUrl([], "http://insecure.com", publicDns), null);
  assert.equal(await pickPreviewUrl([], "https://localhost:3000", publicDns), null);
  assert.equal(await pickPreviewUrl([d("production", "2026-12-04", "success", "https://127.0.0.1")], null, publicDns), null);

  assert.doesNotThrow(() => assertReadOnlyGithubPermissions({ contents: "read", metadata: "read", deployments: "read" }));
  assert.throws(() => assertReadOnlyGithubPermissions({ contents: "read", metadata: "read", deployments: "write" }));
  assert.equal(buildGithubAppManifest("https://studio-os.io").default_permissions.deployments, "read");

  const calls: { url: string; auth: string | null }[] = [];
  const makeFetch = (status: number): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    const json = (body: unknown, s = status) => new Response(JSON.stringify(body), { status: s });
    if (status < 200 || status > 299) return json({ message: "nope" });
    if (url.endsWith("/deployments?per_page=10")) return json([{ id: 7, environment: "Production", created_at: "2026-12-01T00:00:00Z" }]);
    if (url.endsWith("/deployments/7/statuses?per_page=1")) return json([{ state: "success", environment_url: "https://site.com" }]);
    return json({ homepage: "https://home.com" });
  }) as typeof fetch;

  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: "tok", fetchImpl: makeFetch(200), lookup: publicDns }), "https://site.com");
  assert.ok(calls.length >= 2 && calls.every((c) => c.auth === "Bearer tok"), "token is sent as a bearer");
  assert.ok(calls.some((c) => c.url === "https://api.github.com/repos/a/b/deployments?per_page=10"));
  calls.length = 0;
  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: null, fetchImpl: makeFetch(200), lookup: publicDns }), "https://site.com");
  assert.ok(calls.length >= 2 && calls.every((c) => c.auth === null), "no token: no Authorization header");
  // Name validation: no fetch for a malformed or traversing name.
  calls.length = 0;
  for (const bad of ["a/b/../x", "a/b?x=", "a/..", "../b", "a"]) {
    assert.equal(await fetchRepoPreviewUrl({ fullName: bad, token: "tok", fetchImpl: makeFetch(200), lookup: publicDns }), null, bad);
  }
  assert.equal(calls.length, 0, "invalid names make no fetch call");

  // Partial data: a failing status call or deployments list does not lose the homepage / other deployments.
  const partialFetch = (opts: { listFails?: boolean; failId?: number }): typeof fetch => (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, s = 200) => new Response(JSON.stringify(body), { status: s });
    if (url.endsWith("/deployments?per_page=10")) return opts.listFails ? json({}, 403) : json([
      { id: 1, environment: "Production \u2013 site", created_at: "2026-12-01T00:00:00Z" },
      { id: 2, environment: "Production", created_at: "2026-12-03T00:00:00Z" },
      { environment: "Production", created_at: "2026-12-04T00:00:00Z" },
    ]);
    if (url.includes("/deployments/undefined/")) throw new Error("deployment without an id was queried");
    if (url.includes("/deployments/2/statuses")) return json({}, 404);
    if (url.includes("/deployments/1/statuses")) return json([{ state: "success", environment_url: "https://one.com" }]);
    return json({ homepage: "https://home.com" });
  }) as typeof fetch;
  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: null, fetchImpl: partialFetch({}), lookup: publicDns }), "https://one.com", "failed status call drops only that deployment; 'Production – x' matches");
  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: null, fetchImpl: partialFetch({ listFails: true }), lookup: publicDns }), "https://home.com", "deployments list failure falls back to homepage");
  assert.equal(await pickPreviewUrl([d("Preview \u2013 site", "2026-12-04", "success", "https://pv.com"), d("preview-site", "2026-12-01", "success", "https://pv2.com"), d("Previews", "2026-12-05", "success", "https://no.com")], null, publicDns), "https://pv.com");
  for (const status of [403, 404, 500]) {
    assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: "tok", fetchImpl: makeFetch(status), lookup: publicDns }), null, `${status} gives null`);
  }
}

// Capture pages: which paths, login walls, and the route's input checks (offline).
async function proveCapturePages() {
  const r = (path: string) => ({ path, filePath: "", kind: "page" });
  assert.deepEqual(capturablePaths([r("/"), r("/pricing"), r("/share/[id]"), r("/api/health"), r("/(marketing)/about"), r("/[...slug]")]), ["/", "/pricing", "/about"]);
  assert.equal(capturablePaths(Array.from({ length: 10 }, (_, i) => r(`/p${i}`))).length, 6);
  assert.deepEqual(capturablePaths([r("/(a)/x"), r("/(b)/x"), r("/api"), r("/y")], 1), ["/x"], "dedupes after stripping groups; limit applies");
  // Parallel-route slots and intercepting routes are not pages of their own.
  assert.deepEqual(
    capturablePaths([r("/@modal/login"), r("/feed/(.)photo"), r("/feed/(..)photo"), r("/(...)photo"), r("/a/(..)(..)photo"), r("/@modal"), r("/feed"), r("/(shop)/cart")]),
    ["/feed", "/cart"],
  );
  assert.equal(isLoginWall({ status: 401, requestedUrl: "https://a.vercel.app/", finalUrl: "https://a.vercel.app/", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.vercel.app/", finalUrl: "https://vercel.com/login?next=x", title: "Login – Vercel" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Pricing" }), false);
  assert.equal(isLoginWall({ status: 403, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/app", finalUrl: "https://sso.corp.com/signin", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/login", finalUrl: "https://a.com/login", title: "Log in" }), false, "the app's own /login route, not a redirect, is not a wall");
  // A single-page app that shows its sign-in screen at the same URL.
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/dashboard", title: "Acme", hasPasswordField: true }), true, "same URL, visible password field");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/dashboard", title: "Sign in to Acme" }), true, "same URL, sign-in title");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signin", finalUrl: "https://a.com/signin", title: "Sign in", hasPasswordField: true }), false, "the requested path is a login route");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Acme — design tools", hasPasswordField: false }), false);

  // Response budget: keep within the page's share, else retake once at quality 60, else keep only if it fits what is left.
  assert.equal(budgetDecision({ length: 400_000, quality: 80, used: 0, pagesLeft: 6 }), "keep");
  assert.equal(budgetDecision({ length: 700_000, quality: 80, used: 0, pagesLeft: 6 }), "retake", "over its share at 80");
  assert.equal(budgetDecision({ length: 650_000, quality: 60, used: 0, pagesLeft: 6 }), "keep", "over its share at 60 but within what is left");
  assert.equal(budgetDecision({ length: 600_000, quality: 60, used: 3_000_000, pagesLeft: 2 }), "drop", "past what is left");
  assert.equal(budgetDecision({ length: 500_000, quality: 60, used: 3_000_000, pagesLeft: 2 }), "keep", "exactly what is left");
  // Six image-heavy pages (1.2 MB at 80, 800 KB at 60): what is kept never exceeds the budget.
  let used = 0;
  const kept: number[] = [];
  for (let i = 0; i < 6; i++) {
    let quality = 80;
    for (;;) {
      const length = quality === 80 ? 1_200_000 : 800_000;
      const decision = budgetDecision({ length, quality, used, pagesLeft: 6 - i });
      if (decision === "retake") { quality = 60; continue; }
      if (decision === "keep") { used += length; kept.push(i); }
      break;
    }
  }
  assert.ok(used <= CAPTURE_RESPONSE_BUDGET, `kept ${used} <= ${CAPTURE_RESPONSE_BUDGET}`);
  assert.deepEqual(kept, [0, 1, 2, 3], "four pages at quality 60 fit; the last two are dropped");
  assert.ok(CAPTURE_RESPONSE_BUDGET + 64 * 1024 < 4.5 * 1024 * 1024, "budget plus JSON stays under the 4.5 MB function response limit");

  // Capture slots: one per caller, MAX_CAPTURES_PER_INSTANCE across callers.
  assert.equal(MAX_CAPTURES_PER_INSTANCE, 2);
  const a = claimCaptureSlot("user:a");
  assert.ok(a.ok);
  const again = claimCaptureSlot("user:a");
  assert.ok(!again.ok && again.status === 429, "same caller twice: 429");
  const b = claimCaptureSlot("user:b");
  assert.ok(b.ok);
  const c = claimCaptureSlot("user:c");
  assert.ok(!c.ok && c.status === 503 && /busy/.test(c.error), "a third caller while two run: 503 busy");
  if (a.ok) { a.release(); a.release(); }
  const c2 = claimCaptureSlot("user:c");
  assert.ok(c2.ok, "a released slot is free again");
  if (b.ok) b.release();
  if (c2.ok) c2.release();

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    capturePagesPOST(
      new NextRequest("http://localhost/api/projects/capture-pages", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    );
  const PUBLIC_BASE = "https://93.184.216.34";
  const badBodies: Array<[string, unknown]> = [
    ["http private base", { baseUrl: "http://10.0.0.1", paths: ["/"] }],
    ["https private base", { baseUrl: "https://10.0.0.1", paths: ["/"] }],
    ["http public base", { baseUrl: "http://93.184.216.34", paths: ["/"] }],
    ["localhost base", { baseUrl: "https://localhost", paths: ["/"] }],
    ["metadata base", { baseUrl: "https://169.254.169.254", paths: ["/"] }],
    ["missing base", { paths: ["/"] }],
    ["7 paths", { baseUrl: PUBLIC_BASE, paths: ["/", "/a", "/b", "/c", "/d", "/e", "/f"] }],
    ["relative path", { baseUrl: PUBLIC_BASE, paths: ["pricing"] }],
    ["absolute URL path", { baseUrl: PUBLIC_BASE, paths: ["https://evil.com/"] }],
    ["protocol-relative path", { baseUrl: PUBLIC_BASE, paths: ["//10.0.0.1/"] }],
    ["backslash path", { baseUrl: PUBLIC_BASE, paths: ["/\\10.0.0.1/"] }],
    ["non-string path", { baseUrl: PUBLIC_BASE, paths: [7] }],
    ["paths not an array", { baseUrl: PUBLIC_BASE, paths: "/" }],
    ["not an object", ["/"]],
  ];
  for (const [label, body] of badBodies) {
    const res = await post(body);
    assert.equal(res.status, 400, `${label}: 400 (got ${res.status})`);
  }
  // Auth is required once the dev bypass is off.
  const bypass = process.env.STUDIO_OS_DEV_AUTH_BYPASS;
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
  try {
    assert.equal((await post({ baseUrl: PUBLIC_BASE, paths: ["/"] })).status, 401, "signed out: 401");
  } finally {
    if (bypass === undefined) delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
    else process.env.STUDIO_OS_DEV_AUTH_BYPASS = bypass;
  }
  const routeSrc = readFileSync(path.join(ROOT, "app/api/projects/capture-pages/route.ts"), "utf8");
  assert.match(routeSrc, /export const runtime = "nodejs";/);
  assert.match(routeSrc, /export const maxDuration = 60;/);
  assert.match(routeSrc, /requireAuth: true/);
  assert.match(routeSrc, /namespace: "capture-pages"/);
  assert.match(routeSrc, /claimCaptureSlot\(/, "the route takes a capture slot");
  assert.match(routeSrc, /slot\.release\(\)/, "and releases it");
  const captureSrc = readFileSync(path.join(ROOT, "lib/repo/capture-pages.ts"), "utf8");
  assert.match(captureSrc, /lockDownPage\(page, "public-site"/, "capture pages are locked down with the public-site policy");
  console.log("capture pages: capturablePaths (groups, slots, intercepting routes), isLoginWall (incl. same-URL sign-in), budgetDecision, capture slots, route 400/401 checks passed");

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("capture pages: SKIP browser capture (STUDIO_OS_DISABLE_SCREENSHOT=true)");
    return;
  }
  await proveCaptureInBrowser();
}

// A real Chromium capture of a site served by a stubbed fetch: the browser has no network of its
// own, so every file reaches it through the server-side fetch (stubbed here) and DNS is stubbed.
async function proveCaptureInBrowser() {
  const lookup = async (host: string) => (host.endsWith("private.invalid") ? ["10.0.0.1"] : ["93.184.216.34"]);
  const fetched: string[] = [];
  const html = (body: string, title = "Site") =>
    new Response(`<!DOCTYPE html><html><head><title>${title}</title></head><body style="margin:0">${body}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    fetched.push(url);
    if (url === "https://site.invalid/") {
      return html(`<div id="hero" style="width:100vw;height:100vh;background:#fff"></div><script src="/app.js"></script><img src="https://cdn.private.invalid/x.png"><script>fetch("https://api.private.invalid/secret").catch(() => {})</script>`);
    }
    if (url === "https://site.invalid/app.js") {
      return new Response(`document.getElementById("hero").style.background = "rgb(255, 0, 0)";`, { status: 200, headers: { "content-type": "text/javascript" } });
    }
    if (url === "https://site.invalid/dashboard") return new Response(null, { status: 302, headers: { location: "https://auth.invalid/login?next=/dashboard" } });
    if (url.startsWith("https://auth.invalid/login")) return html("<form>Sign in</form>", "Sign in");
    if (url === "https://site.invalid/bounce") return new Response(null, { status: 302, headers: { location: "https://metadata.private.invalid/latest" } });
    if (url === "https://site.invalid/app") return html(`<h1>Acme</h1><div id="root"></div><script>document.getElementById("root").innerHTML = '<input type="email"><input type="password">';</script>`, "Acme");
    if (url === "https://site.invalid/team") return new Response("<title>Authentication required</title>", { status: 401, headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  // The GET goes through the stubbed global fetch instead of the pinned https transport.
  const transport: PublicTransport = (url, init) => globalThis.fetch(url, init);
  let pages;
  let tight;
  try {
    pages = await capturePages({ baseUrl: "https://site.invalid", paths: ["/", "/dashboard", "/bounce", "/missing", "/team", "/app"], lookup, transport });
    // A budget too small for even a quality-60 JPEG: the page is dropped as an http_error.
    tight = await capturePages({ baseUrl: "https://site.invalid", paths: ["/"], lookup, transport, budget: 1_000 });
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(pages.map((p) => p.path), ["/", "/dashboard", "/bounce", "/missing", "/team", "/app"]);
  const home = pages[0]!;
  assert.ok(home.ok, `home captured (got ${JSON.stringify(home)})`);
  if (home.ok) {
    assert.equal(home.width, 1440);
    assert.equal(home.height, 900);
    const jpeg = Buffer.from(home.jpegBase64, "base64");
    const meta = await sharp(jpeg).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 1440);
    assert.equal(meta.height, 900);
    const { data } = await sharp(jpeg).extract({ left: 700, top: 400, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[0]! > 200 && data[1]! < 60 && data[2]! < 60, `the page's own script ran (pixel ${[...data].join(",")})`);
  }
  assert.deepEqual(pages[1], { path: "/dashboard", ok: false, reason: "login_wall" }, "redirect to a login host is a login wall, no screenshot");
  assert.deepEqual(pages[2], { path: "/bounce", ok: false, reason: "http_error" }, "redirect to a private host is blocked");
  assert.deepEqual(pages[3], { path: "/missing", ok: false, reason: "http_error" });
  assert.deepEqual(pages[4], { path: "/team", ok: false, reason: "login_wall" });
  assert.deepEqual(pages[5], { path: "/app", ok: false, reason: "login_wall" }, "a script-drawn password field at the same URL is a login wall");
  assert.deepEqual(tight, [{ path: "/", ok: false, reason: "http_error" }], "over the response budget: no image");
  const privateFetches = fetched.filter((url) => new URL(url).hostname.endsWith("private.invalid"));
  assert.deepEqual(privateFetches, [], "no fetch to a private host: subresource, script fetch() or redirect hop");
  console.log("capture pages: browser capture: 1440x900 JPEG with page scripts run; login redirect, 401, same-URL sign-in screen, 404, redirect-to-private and an over-budget page give no screenshot; 0 private fetches");
}

// Reading-your-repo progress: reducers, capture references, the project payload, the analyze response.
const fixtureAnalysis = analyzeRepoFiles({
  source: "github",
  fullName: "acme/design-app",
  defaultBranch: "main",
  ref: "abc1234",
  files: [
    {
      path: "package.json",
      content: JSON.stringify({ name: "design-app", dependencies: { next: "^15.1.0", react: "^19.0.0" }, devDependencies: { tailwindcss: "^4.0.0" } }),
    },
    { path: "src/app/layout.tsx", content: `import { Inter } from "next/font/google"; const inter = Inter({ subsets: ["latin"] }); export default function L({ children }) { return <html><body className={inter.className}>{children}</body></html>; }` },
    { path: "src/app/page.tsx", content: "export default function Home() { return <main />; }" },
    { path: "src/app/pricing/page.tsx", content: "export default function Pricing() { return <main />; }" },
    { path: "src/app/share/[id]/page.tsx", content: "export default function Share() { return <main />; }" },
    { path: "src/components/ui/button.tsx", content: "export function Button() { return <button />; }" },
    {
      path: "src/app/globals.css",
      content: `@import "tailwindcss";
        :root { --background: #ffffff; --foreground: #111111; --primary: #4f46e5; --border: #e5e5e5; --radius: 0.5rem; }
        .dark { --background: #0b0b0c; --foreground: #fafafa; --primary: #818cf8; --border: #27272a; }`,
    },
  ],
});

async function proveSetupProgress() {
  const tokenCount = fixtureAnalysis.variableStore.variables.length;
  assert.ok(tokenCount > 0 && fixtureAnalysis.routes.length >= 3, "fixture has tokens and routes");
  const ids: SetupStepId[] = ["read", "tokens", "pages", "components", "capture", "taste"];
  assert.deepEqual(ids.map(stepLabel), [
    "Reading your code",
    "Colors, type and spacing",
    "Finding your pages",
    "Indexing components",
    "Capturing pages",
    "Building your taste profile",
  ]);
  const start = initialSetupState();
  assert.equal(start.steps.read.status, "active");
  assert.ok(ids.slice(1).every((id) => start.steps[id].status === "todo"));
  assert.equal(start.appRoots, null);
  assert.equal(start.previewUrl, null);
  assert.equal(activeStepLabel(start), "Reading your code");

  // The brief's tests, verbatim except the token field: the variable store keeps tokens in `variables`.
  let s = applyAnalysis(initialSetupState(), fixtureAnalysis);
  assert.equal(s.steps.read.status, "done");
  assert.equal(s.steps.tokens.count, `${tokenCount} tokens`);
  assert.equal(s.steps.pages.count, `${fixtureAnalysis.routes.length} pages`);
  assert.equal(s.steps.capture.status, "active");
  s = applyCapture(s, [{ path: "/", ok: true } as never, { path: "/x", ok: false, reason: "login_wall" }], 2);
  assert.equal(s.steps.capture.status, "done");
  assert.equal(s.steps.capture.count, "1 of 2");
  assert.equal(applyCapture(applyAnalysis(initialSetupState(), fixtureAnalysis), [], 0).steps.capture.status, "skipped");

  const analyzed = applyAnalysis(initialSetupState(), fixtureAnalysis);
  assert.equal(analyzed.steps.read.count, `${fixtureAnalysis.stats.scannedFileCount} files`);
  assert.equal(analyzed.steps.components.count, `${fixtureAnalysis.components.length}`);
  assert.deepEqual(analyzed.pages.map((p) => [p.path, p.status]), [["/", "pending"], ["/pricing", "pending"]], "capturable pages wait as pending; /share/[id] is not capturable");

  // No deployed site: the capture row says so and is skipped; nothing pending is left.
  const noSite = applyPreviewUrl(analyzed, null);
  assert.equal(noSite.steps.capture.status, "skipped");
  assert.equal(noSite.steps.capture.count, "No deployed site found");
  assert.equal(noSite.previewUrl, null);
  assert.ok(noSite.pages.every((p) => p.status === "skipped"));
  const withSite = applyPreviewUrl(analyzed, "https://acme.vercel.app");
  assert.equal(withSite.steps.capture.status, "active");
  assert.equal(withSite.previewUrl, "https://acme.vercel.app");

  // Captured pages carry their thumbnail; a page the response left out (the 25 s cap) is skipped.
  const captured = applyCapture(withSite, [{ path: "/", ok: true, jpegBase64: "AAAA", width: 1440, height: 900 }], 2);
  assert.deepEqual(captured.pages.map((p) => p.status), ["captured", "skipped"]);
  assert.equal(captured.pages[0]!.imageUrl, "data:image/jpeg;base64,AAAA");
  assert.equal(captured.steps.capture.count, "1 of 2");
  const failed = applyCapture(withSite, [{ path: "/", ok: false, reason: "login_wall" }, { path: "/pricing", ok: false, reason: "timeout" }], 2);
  assert.equal(failed.steps.capture.status, "skipped", "nothing captured: skipped, not done");
  assert.deepEqual(failed.pages.map((p) => p.status), ["failed", "failed"]);
  // 503 (disabled or busy), 429 and the 25 s cap all skip the capture; they are never an error.
  const skipped = skipCapture(withSite);
  assert.equal(skipped.steps.capture.status, "skipped");
  assert.ok(skipped.pages.every((p) => p.status === "skipped"));
  const creating = applyCreating(captured);
  assert.equal(creating.steps.taste.status, "active");
  assert.equal(activeStepLabel(creating), "Building your taste profile");

  // Several app roots: the choice comes first, before anything is read.
  const roots = applyAppRoots(initialSetupState(), ["", "apps/docs", "apps/web"]);
  assert.deepEqual(roots.appRoots, ["", "apps/docs", "apps/web"]);

  const lower = (list: string[]) => list.map((c) => c.toLowerCase());
  const raw = storeSwatches(fixtureAnalysis.variableStore);
  const swatches = { light: lower(raw.light), dark: lower(raw.dark) };
  assert.ok(swatches.light.includes("#ffffff") && swatches.light.includes("#4f46e5"), `light swatches from the store (${swatches.light.join(",")})`);
  assert.ok(swatches.dark.includes("#0b0b0c"), `dark swatches from the store (${swatches.dark.join(",")})`);

  // References: one per uploaded capture, in a row left of where the first artboard goes.
  const refs = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn.convex.cloud/a.jpg", storageId: "st_1", contentHash: "aaaaaaaaaaaaaaaa", width: 1440, height: 900 },
      { path: "/pricing", imageUrl: "https://cdn.convex.cloud/b.jpg", storageId: "st_2", contentHash: "bbbbbbbbbbbbbbbb", width: 1440, height: 900 },
    ],
    "https://acme.vercel.app",
  );
  assert.deepEqual(refs.map((r) => [r.kind, r.source, r.sourceUrl, r.title, r.weight]), [
    ["reference", "url", "https://acme.vercel.app/", "/", "default"],
    ["reference", "url", "https://acme.vercel.app/pricing", "/pricing", "default"],
  ]);
  assert.equal(refs[0]!.storageId, "st_1");
  assert.equal(new Set(refs.map((r) => r.id)).size, 2, "unique ids");
  assert.equal(refs[0]!.y, refs[1]!.y, "one row");
  assert.ok(refs[1]!.x >= refs[0]!.x + refs[0]!.width, "left to right, no overlap");
  const six = buildCaptureReferences(
    Array.from({ length: 6 }, (_, i) => ({ path: `/p${i}`, imageUrl: `https://cdn/x${i}.jpg`, width: 1440, height: 900 })),
    "https://acme.vercel.app",
  );
  const artboardX = getArtboardStartX(six);
  assert.ok(six.every((r) => r.x + r.width < artboardX), "all six references sit left of the first artboard");
  console.log("setup progress: steps, counts, no deployed site, capture outcomes, app roots, swatches, capture references passed");
}

// createProjectFromAnalysis with captured references: a mocked Convex client and stubbed localStorage.
async function proveProjectPayload() {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
  };
  const g = globalThis as unknown as { window?: unknown; localStorage?: unknown };
  const hadWindow = "window" in g;
  g.window = { localStorage, dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };
  g.localStorage = localStorage;
  try {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const { getFunctionName } = await import("convex/server");
    const convex = {
      mutation: async (ref: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(ref as never);
        calls.push({ name, args });
        if (name === "projects:upsertBySlug") return "proj_convex_1";
        return null;
      },
    };
    let seenProjectId: unknown = "unset";
    const { projectId } = await createProjectFromAnalysis(fixtureAnalysis, {
      convex: convex as never,
      references: async (convexProjectId) => {
        seenProjectId = convexProjectId;
        return buildCaptureReferences(
          [
            { path: "/", imageUrl: "https://cdn.convex.cloud/a.jpg", storageId: "st_1", contentHash: "aaaaaaaaaaaa", width: 1440, height: 900 },
            { path: "/pricing", imageUrl: "https://cdn.convex.cloud/b.jpg", storageId: "st_2", contentHash: "bbbbbbbbbbbb", width: 1440, height: 900 },
          ],
          "https://acme.vercel.app",
        );
      },
    });
    assert.equal(seenProjectId, "proj_convex_1", "references are built once the Convex project exists, so uploads can target it");
    assert.deepEqual(calls.map((c) => c.name), ["users:storeCurrent", "projects:upsertBySlug", "githubRepos:saveProjectRepoBootstrap"]);
    assert.equal(calls[1]!.args.linkedRepoKey, fixtureAnalysis.linkedRepo.repoKey);
    assert.equal((calls[2]!.args.analysis as { variableStore: unknown }).variableStore, fixtureAnalysis.variableStore);

    const canvas = loadSavedUnifiedCanvas(projectId);
    assert.ok(canvas, "the starter canvas is saved");
    const refs = canvas!.items.filter((item): item is ReferenceItem => item.kind === "reference");
    assert.deepEqual(refs.map((r) => ({ source: r.source, sourceUrl: r.sourceUrl, title: r.title, weight: r.weight, storageId: r.storageId })), [
      { source: "url", sourceUrl: "https://acme.vercel.app/", title: "/", weight: "default", storageId: "st_1" },
      { source: "url", sourceUrl: "https://acme.vercel.app/pricing", title: "/pricing", weight: "default", storageId: "st_2" },
    ]);
    assert.equal(refs[0]!.y, refs[1]!.y, "references in one row");
    assert.ok(refs.every((r) => r.x + r.width < getArtboardStartX(canvas!.items)), "left of the first artboard");
    assert.deepEqual(canvas!.variables, fixtureAnalysis.variableStore, "canvas.variables is the analysis's variable store");

    // No capture: the canvas opens with no references and still carries the variables.
    const plain = await createProjectFromAnalysis(fixtureAnalysis, { convex: null });
    const plainCanvas = loadSavedUnifiedCanvas(plain.projectId);
    assert.equal(plainCanvas!.items.filter((item) => item.kind === "reference").length, 0);
    assert.deepEqual(plainCanvas!.variables, fixtureAnalysis.variableStore);
    console.log("project payload: Convex mutations, references (source url, sourceUrl, title, weight) in a row left of the first artboard, canvas.variables passed");
  } finally {
    if (!hadWindow) delete g.window;
    delete g.localStorage;
  }
}

// analyze-repo with a stubbed GitHub: the response adds previewUrl and the tree's app roots.
async function proveAnalyzeResponse() {
  const realFetch = globalThis.fetch;
  const tree = ["package.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.mjs", "apps/docs/package.json", "apps/docs/vite.config.ts", "src/app/page.tsx"];
  const contents: Record<string, string> = {
    "package.json": JSON.stringify({ name: "mono", dependencies: { next: "15.0.0", react: "19.0.0" } }),
    "next.config.ts": "export default {};",
    "apps/web/package.json": JSON.stringify({ name: "web" }),
    "apps/web/next.config.mjs": "export default {};",
    "apps/docs/package.json": JSON.stringify({ name: "docs" }),
    "apps/docs/vite.config.ts": "export default {};",
    "src/app/page.tsx": "export default function Home() { return <main />; }",
  };
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "https://api.github.com/repos/acme/mono") return json({ default_branch: "main", homepage: "https://93.184.216.34" });
    if (url.includes("/git/trees/")) return json({ sha: "abc1234", tree: tree.map((p) => ({ path: p, type: "blob", sha: `sha-${p}`, size: 100 })) });
    if (url.includes("/git/blobs/")) {
      const p = decodeURIComponent(url.split("/git/blobs/")[1]!).replace(/^sha-/, "");
      return json({ content: Buffer.from(contents[p] ?? "").toString("base64"), encoding: "base64" });
    }
    if (url.endsWith("/deployments?per_page=10")) return json([]);
    return json({ message: "not found" }, 404);
  }) as typeof fetch;
  try {
    const res = await analyzeRepoPOST(
      new NextRequest("http://localhost/api/projects/analyze-repo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "github-public", repo: "acme/mono" }),
      }),
    );
    const data = (await res.json()) as { analysis?: unknown; previewUrl?: unknown; appRoots?: unknown; error?: string };
    assert.equal(res.status, 200, `analyze-repo 200 (got ${res.status}: ${data.error ?? ""})`);
    assert.ok(data.analysis, "analysis present");
    assert.equal(data.previewUrl, "https://93.184.216.34", "previewUrl found server side (repo homepage, no deployments)");
    assert.deepEqual(data.appRoots, ["", "apps/docs", "apps/web"], "app roots from the whole tree");
    assert.ok(requested.some((u) => u.endsWith("/deployments?per_page=10")), "deployments were read server side");
  } finally {
    globalThis.fetch = realFetch;
  }
  const routeSrc = readFileSync(path.join(ROOT, "app/api/projects/analyze-repo/route.ts"), "utf8");
  assert.match(routeSrc, /mintReadOnlyInstallationToken\(body\.installationId\)/, "installed repos mint the read-only token in the route");
  assert.match(routeSrc, /fetchRepoPreviewUrl\(\{ fullName: body\.fullName\.trim\(\), token \}\)/, "the installation token is used for the deployed-site lookup, server side");
  assert.ok(!/token[,\s]*\}\);\s*$/.test(routeSrc) && !/NextResponse\.json\(\{[^}]*token/.test(routeSrc), "the token is never in a response");
  console.log("analyze-repo: previewUrl and appRoots in the response, token stays server side");
}

// The progress view: polite announcements, reduced-motion spinner, design rules.
function proveProgressView() {
  const viewSrc = readFileSync(path.join(ROOT, "components/new-project/RepoSetupProgress.tsx"), "utf8");
  assert.match(viewSrc, /aria-live="polite"/, "progress is announced politely");
  assert.match(viewSrc, /\{announcement\}/, "the live region carries one line per step, not the ticking seconds");
  assert.match(viewSrc, /motion-reduce:animate-none/, "the spinner stops under prefers-reduced-motion");
  assert.match(viewSrc, /No deployed site found|stepCount/, "capture row text comes from the reducers");
  assert.match(viewSrc, /While you wait, connect Claude/);
  assert.match(viewSrc, /Which app\?|appRoots/);
  assert.ok(!existsSync(path.join(ROOT, "components/new-project/SetupStatus.tsx")), "SetupStatus is replaced by RepoSetupProgress");
  for (const file of ["components/new-project/RepoSetupProgress.tsx", "components/new-project/AnalysisPreview.tsx", "components/new-project-modal.tsx"]) {
    const src = readFileSync(path.join(ROOT, file), "utf8");
    assert.ok(!/#A0A0A0/i.test(src), `${file}: no #A0A0A0`);
    assert.ok(!/rounded-(lg|xl|md|full|sm)\b/.test(src), `${file}: radius only 2/4/6px`);
    assert.ok(!/gradient/i.test(src), `${file}: no gradients`);
  }
  assert.match(modalSrc, /Which app\?/, "the modal heading asks Which app? when the repo has several");
  assert.ok(modalSrc.split("\n").length <= 640, `modal stays near 600 lines (${modalSrc.split("\n").length})`);
  assert.match(setupSrc, /CAPTURE_WAIT_MS = 25_000/, "the canvas opens after 25 s at most");
  assert.match(setupSrc, /uploadCanvasImage\(/, "captured JPEGs are stored with uploadCanvasImage");
  console.log("progress view: aria-live, reduced motion, design rules, 25 s cap, uploads passed");
}

proveDeployedSite().then(proveCapturePages).then(proveSetupProgress).then(proveProjectPayload).then(proveAnalyzeResponse).then(proveProgressView).then(
  () => console.log("onboarding proof: all checks passed"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
