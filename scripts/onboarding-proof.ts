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
 *  10. Re-sync: mergeResync (captures replaced in place, new paths appended in the row, hand-added
 *      references, artboards and token edits kept), one undoable step in the editor, resyncProject
 *      against a stubbed analyze route (stored rootPath, Convex canvas save, double-click guard, abort),
 *      and the chip and Settings wiring
 *
 * Run: npm run proof:onboarding
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { summarizeAgentConnections } from "@/lib/agent/agent-connection-summary";
import {
  connectInstructions,
  type AgentClientId,
  type OtherAgentId,
} from "@/lib/agent/connect-instructions";
import {
  analyzeRepoError,
  findInstalledRepo,
  listAppRoots,
  parseRepoQuery,
  rankReposForPicker,
  repoInputError,
  RESYNC_SIGN_IN_MESSAGE,
  SIGN_IN_MESSAGE,
} from "../lib/repo/repo-picker";
import { captureBasePath, capturePageUrl } from "../lib/repo/capture-paths";
import { analyzeTarget, resolveResyncErrorActions, setupErrorFrom, uploadCaptures } from "../lib/repo/setup-requests";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RepoSyncErrorPopover } from "../app/canvas-v1/components/RepoSyncChip";
import { uploadPreparedImage } from "../lib/canvas/reference-upload";
import { mergeRepoVariables } from "../lib/repo/repo-variables";
import { fetchRepoPreviewUrl, pickPreviewUrl } from "../lib/repo/preview-url";
import type { Browser } from "puppeteer-core";
import type { CapturedPage } from "../lib/repo/capture-pages";
import {
  budgetDecision,
  CAPTURE_RESPONSE_BUDGET,
  capturablePaths,
  captureDeadlineMs,
  capturePages,
  claimCaptureSlot,
  isLoginWall,
  LOGIN_WALL_CONTENT_THRESHOLD,
  MAX_CAPTURES_PER_INSTANCE,
  MAX_FALLBACK_CAPTURE_PATHS,
  mergeDiscoveredNavigationPaths,
  prioritizeCapturablePaths,
  siteRelativePath,
  splitCaptureCandidates,
} from "../lib/repo/capture-pages";
import { closeBrowserForcefully, decideRequest, MAX_REDIRECT_CHAIN } from "../lib/render/browser";
import type { PublicTransport } from "../lib/render/public-fetch";
import { POST as capturePagesPOST } from "../app/api/projects/capture-pages/route";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { assertReadOnlyGithubPermissions, buildGithubAppManifest } from "../lib/repo/github-app";
import { analyzeRepoFiles } from "../lib/repo/analyze-repo";
import { filterAllowlistedPaths, isAllowlistedRepoPath } from "../lib/repo/repo-file-filter";
import {
  activeStepLabel,
  applyAnalysis,
  applyAppRoots,
  applyCapture,
  applyCreating,
  applyPreviewUrl,
  buildCaptureArtboards,
  buildCaptureReferences,
  CAPTURE_ARTBOARD_ID_PREFIX,
  hashDesignTree,
  initialSetupState,
  MAX_MERGED_CANVAS_BYTES,
  skipCapture,
  stepLabel,
  storeSwatches,
  utf8ByteLength,
  type SetupStepId,
} from "../lib/repo/setup-steps";
import { getNodeTree, withUpdatedTree } from "../lib/canvas/canvas-item-conversion";
import type { DesignNode } from "../lib/canvas/design-node";
import { capturePageAsDesign, LIVE_PAGE_LIMITS } from "../lib/import/live-page";
import { importHtml, IMPORT_LIMITS, validateImportedTree } from "../lib/import/import-html";
import { createProjectFromAnalysis } from "../lib/repo/create-project-from-analysis";
import { createEmptyCanvas, getArtboardStartX, getMoodboardBounds, getNextMoodboardPosition, loadSavedUnifiedCanvas, saveUnifiedCanvas, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import { POST as analyzeRepoPOST } from "../app/api/projects/analyze-repo/route";
import { analyzeGithubRepo } from "../lib/repo/analyze-github";
import { takeFitOnOpen } from "../lib/canvas/fit-on-open";
import { listRepoPages, repoPageRoute } from "../lib/repo/capture-paths";
import { generateKeyPairSync } from "node:crypto";
import { isCaptureArtboard, isCaptureReference, mergeResync, resolveResyncTarget, resyncActions, resyncProject } from "../lib/repo/resync-project";
import {
  capturePageOnDemand,
  convertScreenToEditableOnDemand,
  findConvertedArtboardForScreen,
  fitsFullCanvasBudget,
  inferSiteBaseUrl,
  insertIntoPromptDraft,
  normalizeUserCapturePath,
  resolveCaptureTargetFromScreen,
  validateUserCapturePath,
} from "../lib/repo/on-demand-capture";
import { withRepoBaseline } from "../lib/repo/repo-variables";
import { decideSignedInCanvasSource, reconcileCanvasSources } from "../lib/canvas/canvas-convex-sync";
import { loadCanvasSyncMetadata } from "../lib/canvas/canvas-persistence";
import { CANVAS_CHANGED_MESSAGE } from "../lib/repo/remote-canvas";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { mergeDesignVariables } from "../lib/canvas/canvas-merge";
import { createHistoryStack, pushHistory, rebaseHistoryStack } from "../lib/canvas/history";
import type { ArtboardItem, UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";
import type { DesignVariableStore } from "../lib/canvas/design-variables";
import { selectReferencesForAgent } from "../lib/agent/agent-references";
import { engineReferencesFromItems } from "../lib/engine/references";
import { resolveAssets } from "../lib/engine/steps/resolveAssets";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";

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
assert.deepEqual(listAppRoots(["index.html", "examples/demo/package.json", "examples/demo/index.html"]), ["", "examples/demo"], "root HTML site counts as a candidate alongside nested demo");
assert.deepEqual(listAppRoots(["dist/package.json", "dist/index.html", "build/package.json", "build/index.html", "node_modules/pkg/package.json", "node_modules/pkg/index.html"]), [], "blocked build/vendor directories never qualify as app roots");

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
assert.ok(modalSrc.includes("Start a project"), "new-project-modal.tsx shows \"Start a project\"");
// Closing or going back during setup aborts it: the analyze and capture fetches get the signal, and
// an aborted run stops before creating the project and before opening the canvas. The flow lives in
// useRepoSetup; the modal's close and Back cancel it.
// The hook (start, cancel) followed by its requests (analyze, capture, upload), which live in lib.
const setupSrc =
  readFileSync(path.join(ROOT, "components/new-project/useRepoSetup.ts"), "utf8") +
  readFileSync(path.join(ROOT, "lib/repo/setup-requests.ts"), "utf8");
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
assert.equal((modalSrc.match(/<h2 id="new-project-title" ref=\{headingRef\} tabIndex=\{-1\}/g) ?? []).length, 5, "all five view headings take headingRef and tabIndex -1");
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
    if (/\/deployments\?per_page=\d+$/.test(url)) return json([{ id: 7, environment: "Production", created_at: "2026-12-01T00:00:00Z" }]);
    if (url.endsWith("/deployments/7/statuses?per_page=1")) return json([{ state: "success", environment_url: "https://site.com" }]);
    return json({ homepage: "https://home.com" });
  }) as typeof fetch;

  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: "tok", fetchImpl: makeFetch(200), lookup: publicDns }), "https://site.com");
  assert.ok(calls.length >= 2 && calls.every((c) => c.auth === "Bearer tok"), "token is sent as a bearer");
  assert.ok(calls.some((c) => c.url === "https://api.github.com/repos/a/b/deployments?per_page=10"));
  calls.length = 0;
  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: null, fetchImpl: makeFetch(200), lookup: publicDns }), "https://site.com");
  assert.ok(calls.length >= 2 && calls.every((c) => c.auth === null), "no token: no Authorization header");
  assert.ok(calls.some((c) => c.url === "https://api.github.com/repos/a/b/deployments?per_page=5"), "no token: the 5 newest deployments only");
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
    if (/\/deployments\?per_page=\d+$/.test(url)) return opts.listFails ? json({}, 403) : json([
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

  // Tokenless lookup: a Production success whose URL fails the public-https check does not end
  // the walk; the next (older) Production success is read and used, and the walk stops there.
  const statusCalls: string[] = [];
  const unusableFirst: typeof fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (/\/deployments\?per_page=\d+$/.test(url)) return json([
      { id: 3, environment: "Production", created_at: "2026-12-05T00:00:00Z" },
      { id: 2, environment: "Production", created_at: "2026-12-04T00:00:00Z" },
      { id: 1, environment: "Production", created_at: "2026-12-03T00:00:00Z" },
    ]);
    if (url.includes("/statuses")) statusCalls.push(url);
    if (url.includes("/deployments/3/statuses")) return json([{ state: "success", environment_url: "http://insecure.example" }]);
    if (url.includes("/deployments/2/statuses")) return json([{ state: "success", environment_url: "https://two.com" }]);
    if (url.includes("/deployments/1/statuses")) return json([{ state: "success", environment_url: "https://one.com" }]);
    return json({ homepage: "https://home.com" });
  }) as typeof fetch;
  assert.equal(await fetchRepoPreviewUrl({ fullName: "a/b", token: null, fetchImpl: unusableFirst, lookup: publicDns }), "https://two.com", "an unusable newest Production deploy is skipped for the next one");
  assert.equal(statusCalls.length, 2, "and the walk stops at the first usable Production success");
}

// Capture pages: which paths, login walls, and the route's input checks (offline).
async function proveCapturePages() {
  const r = (path: string) => ({ path, filePath: "", kind: "page" });
  assert.deepEqual(capturablePaths([r("/posts/:id"), r("/files/*"), r("/api-docs")]), ["/api-docs"]);
  for (const route of [r("/api"), r("/api/health"), r("/@modal/login"), r("/feed/(.)photo"), r("/404"),
    { ...r("/internal"), filePath: "app/@modal/internal/page.tsx" }]) {
    assert.equal(repoPageRoute(route), null, "Pages excludes non-page routes even when the path was pre-stripped");
  }
  assert.deepEqual(repoPageRoute(r("/(public)/api-docs")), { displayPath: "/api-docs", isDynamic: false });
  assert.deepEqual(
    listRepoPages([r("/posts/:id"), r("/(site)/pricing"), r("/pricing"), r("/api/test"), r("/")])
      .map((page) => page.displayPath),
    ["/", "/pricing", "/posts/:id"],
    "Pages and the assistant share one route list with static screens first",
  );
  for (const path of ["/posts/:id", "/files/*", "/post/[id]", "/blog/[[...slug]]"]) {
    assert.deepEqual(repoPageRoute(r(path)), { displayPath: path, isDynamic: true });
    assert.equal(normalizeUserCapturePath(path), null, "manual captures also need filled route parameters");
  }
  assert.equal(normalizeUserCapturePath("/posts/welcome"), "/posts/welcome");
  assert.deepEqual(capturablePaths([r("/"), r("/pricing"), r("/share/[id]"), r("/api/health"), r("/(marketing)/about"), r("/[...slug]")]), ["/", "/pricing", "/about"]);
  assert.equal(capturablePaths(Array.from({ length: 10 }, (_, i) => r(`/p${i}`))).length, 6);
  assert.deepEqual(capturablePaths([r("/(a)/x"), r("/(b)/x"), r("/api"), r("/y")], 1), ["/x"], "dedupes after stripping groups; limit applies");
  // Parallel-route slots and intercepting routes are not pages of their own.
  assert.deepEqual(
    capturablePaths([r("/@modal/login"), r("/feed/(.)photo"), r("/feed/(..)photo"), r("/(...)photo"), r("/a/(..)(..)photo"), r("/@modal"), r("/feed"), r("/(shop)/cart")]),
    ["/feed", "/cart"],
  );
  // Error routes (/404, /500, /_error, /not-found, localized/nested variants) must not steal capture slots.
  assert.deepEqual(
    capturablePaths([
      r("/404"),
      r("/500"),
      r("/_error"),
      r("/not-found"),
      r("/_not-found"),
      r("/error"),
      r("/global-error"),
      r("/403"),
      r("/401"),
      r("/en/404"),
      r("/en/_not-found"),
      r("/dashboard/error"),
      r("/"),
      r("/pricing"),
      r("/features"),
      r("/docs"),
      r("/blog"),
      r("/about"),
      r("/contact"),
    ]),
    ["/", "/pricing", "/features", "/docs", "/blog", "/about"],
    "error routes are excluded before taking the top 6 capture paths",
  );
  assert.equal(isLoginWall({ status: 401, requestedUrl: "https://a.vercel.app/", finalUrl: "https://a.vercel.app/", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.vercel.app/", finalUrl: "https://vercel.com/login?next=x", title: "Login – Vercel" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Pricing" }), false);
  assert.equal(isLoginWall({ status: 403, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/app", finalUrl: "https://sso.corp.com/signin", title: "" }), true);
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/app", finalUrl: "https://a.com/auth/login", title: "Acme" }), true, "redirect to /auth/* is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/app", finalUrl: "https://a.com/oauth/authorize", title: "Acme" }), true, "redirect to /oauth/* is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/login", finalUrl: "https://a.com/login", title: "Log in" }), false, "the app's own /login route, not a redirect, is not a wall");
  // Signup / registration routes are not login walls unless they redirected away to a login gate.
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signup", finalUrl: "https://a.com/signup", title: "Create account", hasPasswordField: true, nonFormTextLength: 20 }), false, "/signup is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/sign-up", finalUrl: "https://a.com/sign-up", title: "Sign up", hasPasswordField: true, nonFormTextLength: 10 }), false, "/sign-up is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/register", finalUrl: "https://a.com/register", title: "Register", hasPasswordField: true, nonFormTextLength: 10 }), false, "/register is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/register", finalUrl: "https://a.com/auth/register", title: "Register", hasPasswordField: true, nonFormTextLength: 10 }), false, "/register -> /auth/register is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signup", finalUrl: "https://a.com/auth/sign-up", title: "Create account", hasPasswordField: true, nonFormTextLength: 10 }), false, "/signup -> /auth/sign-up is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signup", finalUrl: "https://a.com/auth/signup", title: "Sign up", hasPasswordField: true, nonFormTextLength: 10 }), false, "/signup -> /auth/signup is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/docs/auth", finalUrl: "https://a.com/docs/auth/", title: "Authentication Docs" }), false, "/docs/auth -> /docs/auth/ trailing slash is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/docs/auth", finalUrl: "https://a.com/docs/auth/overview", title: "Authentication Overview" }), false, "/docs/auth -> /docs/auth/overview is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/en/docs/auth", finalUrl: "https://a.com/en/docs/auth/", title: "Authentication Docs" }), false, "/en/docs/auth -> /en/docs/auth/ trailing slash is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/en/docs/auth", finalUrl: "https://a.com/en/docs/auth/overview", title: "Authentication Overview" }), false, "/en/docs/auth -> /en/docs/auth/overview is not a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/login", title: "Acme" }), true, "/dashboard -> /login is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/auth/signin", title: "Acme" }), true, "/dashboard -> /auth/signin is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/auth/", title: "Acme" }), true, "/dashboard -> /auth/ bare auth root is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/signup", title: "Create Account", hasPasswordField: true, nonFormTextLength: 20 }), true, "/dashboard -> /signup bare auth wall is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/auth/register", title: "Create Account", hasPasswordField: true, nonFormTextLength: 20 }), true, "/dashboard -> /auth/register bare auth wall is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/en/dashboard", finalUrl: "https://a.com/en/auth", title: "Acme" }), true, "/en/dashboard -> /en/auth localized auth root is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/en-us/dashboard", finalUrl: "https://a.com/en-us/auth/", title: "Acme" }), true, "/en-us/dashboard -> /en-us/auth/ localized auth root is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/en/dashboard", finalUrl: "https://a.com/en/oauth/authorize", title: "Acme" }), true, "/en/dashboard -> /en/oauth/authorize localized oauth gate is a login wall");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signup", finalUrl: "https://a.com/login?next=/signup", title: "Log in", hasPasswordField: true }), true, "/signup redirected to /login is a login wall");
  // Content-rich marketing/landing page with an inline password field is not a login wall; bare auth page is.
  assert.equal(
    isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Acme — Build faster", hasPasswordField: true, nonFormTextLength: LOGIN_WALL_CONTENT_THRESHOLD }),
    false,
    "content-rich marketing page with inline password input is not a login wall",
  );
  assert.equal(
    isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/dashboard", title: "Acme", hasPasswordField: true, nonFormTextLength: 40 }),
    true,
    "bare page with visible password field and minimal non-form content is a login wall",
  );
  // A single-page app that shows its sign-in screen at the same URL.
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/dashboard", title: "Acme", hasPasswordField: true }), true, "same URL, visible password field");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/dashboard", finalUrl: "https://a.com/dashboard", title: "Sign in to Acme" }), true, "same URL, sign-in title");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/signin", finalUrl: "https://a.com/signin", title: "Sign in", hasPasswordField: true }), false, "the requested path is a login route");
  assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Acme — design tools", hasPasswordField: false }), false);

  // Redirect chain limit: 3-hop and up to MAX_REDIRECT_CHAIN (6) succeed; >6 fails; private-IP hop always blocked.
  assert.equal(MAX_REDIRECT_CHAIN, 6);
  const isPublicTest = async (url: string) => url.startsWith("https://") && !url.includes("10.0.0.1") && !url.includes("169.254.169.254");
  assert.equal(
    await decideRequest("public-site", { url: "https://www.example.com/en/", resourceType: "document", method: "GET", redirects: 3 }, isPublicTest),
    "fetch",
    "3-hop redirect chain succeeds",
  );
  assert.equal(
    await decideRequest("public-site", { url: "https://www.example.com/en/", resourceType: "document", method: "GET", redirects: 6 }, isPublicTest),
    "fetch",
    "6-hop redirect chain succeeds",
  );
  assert.equal(
    await decideRequest("public-site", { url: "https://www.example.com/en/", resourceType: "document", method: "GET", redirects: 7 }, isPublicTest),
    "redirect-limit",
    ">6-hop redirect loop is refused",
  );
  assert.equal(
    await decideRequest("public-site", { url: "https://10.0.0.1/internal", resourceType: "document", method: "GET", redirects: 3 }, isPublicTest),
    "block",
    "private-IP redirect hop is still blocked",
  );

  // Cold-start abort & deadline during launchRenderBrowser(): settles promptly, keeps capture slot held
  // until the late-resolving browser finishes close() (with SIGKILL fallback), then releases the slot.
  {
    let lateBrowserClosed = false;
    let resolveLateBrowser!: (browser: Browser) => void;
    const lateBrowserPromise = new Promise<Browser>((resolve) => {
      resolveLateBrowser = resolve;
    });
    let resolveClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    const abortCtrl = new AbortController();
    const coldSlot = claimCaptureSlot("user:cold-abort");
    assert.ok(coldSlot.ok, "claimed cold-start slot");
    try {
      setTimeout(() => abortCtrl.abort(), 30);
      const started = Date.now();
      const res = await capturePages({
        baseUrl: "https://example.com",
        paths: ["/", "/pricing"],
        signal: abortCtrl.signal,
        deadlineMs: 5_000,
        launchBrowser: () => lateBrowserPromise,
        onCleanupPending: coldSlot.holdUntil,
      });
      assert.ok(Date.now() - started < 1_000, "cold-start abort settles promptly instead of hanging");
      assert.deepEqual(res, [
        { path: "/", ok: false, reason: "timeout" },
        { path: "/pricing", ok: false, reason: "timeout" },
      ]);
    } finally {
      if (coldSlot.ok) coldSlot.release();
    }

    // Slot MUST stay held while the aborted browser launch is still pending.
    const whileLaunching = claimCaptureSlot("user:cold-abort");
    assert.ok(!whileLaunching.ok && whileLaunching.status === 429, "capture slot stays held while aborted launch is still pending");

    // Resolve the hung browser launch AFTER abort: browser.close() begins, slot still held until close() finishes.
    resolveLateBrowser({
      close: async () => {
        await closeGate;
        lateBrowserClosed = true;
      },
    } as unknown as Browser);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(lateBrowserClosed, false, "browser close still pending");
    const whileClosing = claimCaptureSlot("user:cold-abort");
    assert.ok(!whileClosing.ok && whileClosing.status === 429, "capture slot stays held until late browser finishes close()");

    // Finish closing the browser -> slot is now released so the next capture succeeds.
    resolveClose();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(lateBrowserClosed, true, "browser resolving after cold-start abort is closed");

    // Force-kill fallback: if browser.close() hangs past timeout, closeBrowserForcefully sends SIGKILL.
    let killedSignal: string | number | undefined;
    await closeBrowserForcefully(
      {
        close: () => new Promise<void>(() => {}),
        process: () => ({
          kill: (sig) => {
            killedSignal = sig;
            return true;
          },
        }),
      },
      30,
    );
    assert.equal(killedSignal, "SIGKILL", "closeBrowserForcefully sends SIGKILL when browser.close() hangs");

    // Verify 0 leaked slots: caller can now claim a new slot, and deadline during cold start also settles.
    const nextSlot = claimCaptureSlot("user:cold-abort");
    assert.ok(nextSlot.ok, "capture slot is released once aborted browser finishes closing");
    try {
      const started = Date.now();
      const res = await capturePages({
        baseUrl: "https://example.com",
        paths: ["/"],
        deadlineMs: 40,
        launchBrowser: () => new Promise<Browser>(() => {}),
      });
      assert.ok(Date.now() - started < 1_000, "cold-start deadline settles promptly");
      assert.deepEqual(res, [{ path: "/", ok: false, reason: "timeout" }]);
    } finally {
      if (nextSlot.ok) nextSlot.release();
    }
  }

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
  await proveCaptureReadiness();
}

async function proveCaptureReadiness() {
  // Like Studio OS, paint an SVG splash over an already populated but transparent
  // app. No requests are in flight when the app fades in after network idle.
  const splash = `<div id="splash" style="position:fixed;inset:0;z-index:10;background:#0f1729">
    <svg width="127" height="83"><rect width="120" height="12" fill="blue"/></svg></div>`;
  const routes: Record<string, string> = {
    "/": `${splash}
      <main style="opacity:0;transition:opacity 250ms linear;height:100vh;background:#00cc00">
        <h1 style="margin:0">Imported dashboard</h1>
        <div style="opacity:0">Intentionally hidden</div>
      </main>
      <script>setTimeout(() => {
        document.querySelector("main").style.opacity = "1";
        document.querySelector("#splash").remove();
      }, 1100)</script>`,
    "/stuck": `${splash}<main style="opacity:0">Never revealed</main>`,
    "/blank": '<div id="app"></div>',
    "/fixed": '<main style="position:fixed;inset:0">Fixed dashboard</main><div style="opacity:0">Hidden</div>',
    "/gated": '<script>setTimeout(() => location.replace("/login"), 950)</script>',
    "/login": '<h1>Sign in</h1>',
    // Simulate a renderer that paints animation frames but never services the
    // in-page interval poller. Avoid depending on the test machine's GPU speed.
    "/animated": `<style>html,body,main {height:100%; overflow:hidden}</style>
    <main hidden><canvas width="1440" height="900"></canvas>
      <button style="position:absolute;top:10px;left:10px">Animate</button>
    </main><script>
      window.setInterval = () => 0;
      const canvas = document.querySelector("canvas");
      const context = canvas.getContext("2d");
      function paint(time) {
        canvas.parentElement.hidden = false;
        context.fillStyle = "#0033ff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.clearRect(time % 300, 0, 10, 10);
        requestAnimationFrame(paint);
      }
      setTimeout(() => requestAnimationFrame(paint), 1100);
    </script>`,
  };
  const pages = await capturePages({
    baseUrl: "https://site.invalid",
    paths: ["/", "/stuck", "/blank", "/fixed", "/gated", "/animated"],
    lookup: async () => ["93.184.216.34"],
    transport: async (url) => new Response(
      `<!doctype html><body style="margin:0">${routes[new URL(url).pathname] ?? ""}</body>`,
      { headers: { "content-type": "text/html" } },
    ),
  });
  const [home, stuck, blank, fixed, gated, animated] = pages;
  assert.ok(home?.ok && home.tree, "an app revealed after network idle is editable");
  const pixel = await sharp(Buffer.from(home.jpegBase64, "base64"))
    .extract({ left: 720, top: 450, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(pixel[0]! < 15 && pixel[1]! > 190 && pixel[2]! < 15, "the JPEG shows the fully revealed dashboard");
  assert.deepEqual(stuck, { path: "/stuck", ok: false, reason: "timeout" });
  assert.deepEqual(blank, { path: "/blank", ok: false, reason: "timeout" });
  assert.ok(fixed?.ok && !fixed.tree, "keep the screenshot when only hidden content survives conversion");
  assert.deepEqual(gated, { path: "/gated", ok: false, reason: "login_wall" });
  assert.ok(animated?.ok && animated.tree, "a painted canvas is captured even when the page's interval poller stalls");
  const canvasPixel = await sharp(Buffer.from(animated.jpegBase64, "base64"))
    .extract({ left: 720, top: 450, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(canvasPixel[0]! < 15 && canvasPixel[2]! > 240, "the JPEG includes the canvas after it paints");
  assert.equal(animated.tree.style.height, 900, "the viewport-sized root keeps a concrete height in the editor");
  assert.equal(findNode(animated.tree, (node) => node.name === "main")?.style.height, 900, "nested viewport layers cannot collapse");
  assert.ok(findNode(animated.tree, (node) => node.content?.text === "Animate"), "controls stay editable");
  const still = findNode(animated.tree, (node) => node.type === "image")?.content?.src;
  assert.ok(still && still.startsWith("data:image/webp;base64,") && still.length <= IMPORT_LIMITS.maxDataImageBytes);
  const stillPixel = await sharp(Buffer.from(still.split(",")[1]!, "base64"))
    .resize(1, 1).raw().toBuffer();
  assert.ok(stillPixel[0]! < 15 && stillPixel[2]! > 240, "the editable artboard also includes the painted pixels");

  const { artboards } = buildCaptureArtboards(pages, []);
  assert.equal(artboards.length, 2, "only the dashboard and the animated canvas produce artboards");
  const tree = getNodeTree(artboards[0]!)!;
  const main = findNode(tree, (n) => n.name === "main");
  assert.ok(main && (main.style.opacity ?? 1) === 1, "the entire app is visible in the editable tree");
  assert.ok(findNode(main, (n) => n.content?.text === "Imported dashboard"));
  assert.ok(findNode(main, (n) => n.style.opacity === 0), "unrelated hidden content stays hidden");
  console.log("capture readiness: delayed fade, stuck splash, empty app, screenshot fallback, delayed login and animated canvas passed");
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
    // Never answers: only a deadline or an abort ends it.
    if (url === "https://site.invalid/slow") return new Promise<Response>(() => {});
    return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  // The GET goes through the stubbed global fetch instead of the pinned https transport.
  const transport: PublicTransport = (url, init) => globalThis.fetch(url, init);
  let pages;
  let tight;
  let partial: CapturedPage[] = [];
  let partialMs = 0;
  let aborted: CapturedPage[] = [];
  let abortedMs = 0;
  try {
    pages = await capturePages({ baseUrl: "https://site.invalid", paths: ["/", "/dashboard", "/bounce", "/missing", "/team", "/app"], lookup, transport });
    // A budget too small for even a quality-60 JPEG: the page is dropped as an http_error.
    tight = await capturePages({ baseUrl: "https://site.invalid", paths: ["/"], lookup, transport, budget: 1_000 });
    // A deadline shorter than the slow page: the page already taken comes back, the rest are timeout.
    let started = Date.now();
    partial = await capturePages({ baseUrl: "https://site.invalid", paths: ["/", "/slow", "/missing"], lookup, transport, deadlineMs: 9_000 });
    partialMs = Date.now() - started;
    // The request's signal (a client disconnect) closes the browser: the run ends at once.
    const disconnect = new AbortController();
    started = Date.now();
    setTimeout(() => disconnect.abort(), 4_000);
    aborted = await capturePages({ baseUrl: "https://site.invalid", paths: ["/slow", "/"], lookup, transport, signal: disconnect.signal });
    abortedMs = Date.now() - started;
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
  assert.ok(partial[0]?.ok, `deadline: the page taken in time is kept (got ${JSON.stringify(partial[0]).slice(0, 80)})`);
  assert.deepEqual(partial.slice(1), [{ path: "/slow", ok: false, reason: "timeout" }, { path: "/missing", ok: false, reason: "timeout" }], "deadline: the rest are timeout");
  assert.ok(partialMs < 9_000 + 2_500, `deadline: replied in time (${partialMs} ms)`);
  assert.deepEqual(aborted, [{ path: "/slow", ok: false, reason: "timeout" }, { path: "/", ok: false, reason: "timeout" }], "disconnect: remaining pages are timeout");
  assert.ok(abortedMs < 4_000 + 2_500, `disconnect: the browser closed at once (${abortedMs} ms, page budget 15 s)`);
  const privateFetches = fetched.filter((url) => new URL(url).hostname.endsWith("private.invalid"));
  assert.deepEqual(privateFetches, [], "no fetch to a private host: subresource, script fetch() or redirect hop");

  // Navigation-aware discovery & redirect deduplication in real Chromium (gallery-style router):
  // - /systems HTTP-redirects to / (deduplicated; does not consume a slot)
  // - /flat client-redirects to /depth (canonicalized to /depth; static /depth is not fetched twice)
  // - /matte/components is discovered from <header><nav> even though it is absent from static paths
  // - /privacy and external links are skipped and never fetched.
  const navFetched: string[] = [];
  const navTransport: PublicTransport = async (url) => {
    navFetched.push(url);
    const navBar = `<header><nav>
      <a href="/systems">Systems</a>
      <a href="/flat">Flat</a>
      <a href="/matte">Matte</a>
      <a href="/paper">Paper</a>
      <a href="/gloss">Gloss</a>
      <a href="/matte/components">Components</a>
      <a href="/privacy">Privacy</a>
      <a href="https://external.invalid/docs">External</a>
    </nav></header>`;
    if (url === "https://gallery.invalid/") {
      return html(`${navBar}<main><h1>Gallery Overview</h1></main>`, "Gallery");
    }
    if (url === "https://gallery.invalid/systems") {
      return new Response(null, { status: 302, headers: { location: "https://gallery.invalid/" } });
    }
    if (url === "https://gallery.invalid/flat") {
      return html(
        `${navBar}<main><h1>Depth World</h1></main><script>history.replaceState(null, "", "/depth");</script>`,
        "Depth",
      );
    }
    if (
      url === "https://gallery.invalid/depth" ||
      url === "https://gallery.invalid/matte" ||
      url === "https://gallery.invalid/paper" ||
      url === "https://gallery.invalid/gloss" ||
      url === "https://gallery.invalid/matte/components"
    ) {
      return html(`${navBar}<main><h1>${new URL(url).pathname}</h1></main>`, "World");
    }
    return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  };
  const discovered = await capturePages({
    baseUrl: "https://gallery.invalid",
    paths: ["/", "/systems", "/flat", "/depth"],
    discoverNavigation: true,
    mode: "image",
    lookup,
    transport: navTransport,
  });
  assert.equal(discovered.length, 6, `nav discovery fills 6 unique screens (got ${discovered.map((p) => p.path).join(", ")})`);
  assert.ok(discovered.every((p) => p.ok), "all 6 discovered screens succeeded");
  assert.deepEqual(
    discovered.map((p) => p.path),
    ["/", "/matte/components", "/depth", "/matte", "/paper", "/gloss"],
    "canonical nav discovery deduplicates /systems -> /, promotes /matte/components on overflow, and canonicalizes /flat -> /depth",
  );
  const depthPage = discovered.find((p) => p.ok && p.path === "/depth");
  assert.equal(depthPage && depthPage.ok ? depthPage.requestedPath : undefined, "/flat", "canonicalized redirect records original requestedPath");
  assert.ok(!navFetched.includes("https://gallery.invalid/depth"), "static /depth is skipped after /flat already canonicalized to /depth");
  assert.ok(!navFetched.includes("https://gallery.invalid/privacy"), "utility /privacy link is never fetched");
  assert.ok(!navFetched.some((u) => u.includes("external.invalid")), "external nav link is never fetched");

  console.log("capture pages: browser capture: 1440x900 JPEG with page scripts run; nav discovery + redirect deduplication; short deadline; disconnect; login/401/404/private/budget guards; 0 private fetches");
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

async function proveFolderAnalysis() {
  const files = [
    { path: "apps/site/package.json", content: '{"dependencies":{"next":"^15.1.0"}}' },
    { path: "apps/site/app/pricing/page.tsx", content: "export default function Pricing() { return <main />; }" },
    { path: "apps/site/components/Badge.tsx", content: "export function Badge() { return <span>New</span>; }" },
  ];
  const folder = {
    kind: "folder" as const,
    payload: { folderName: "design-app", files, allPaths: files.map((file) => file.path) },
    rootPath: "apps/site",
  };
  const originalFetch = globalThis.fetch;
  const requests: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/projects/analyze-repo");
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ analysis: fixtureAnalysis, appRoots: [], previewUrl: null });
  };
  try {
    const controller = new AbortController();
    const local = await analyzeTarget(folder, undefined, controller.signal, false);
    assert.equal(local.analysis?.linkedRepo.source, "folder-upload");
    assert.equal(local.analysis.linkedRepo.rootPath, folder.rootPath);
    assert.ok(local.analysis.routes.some((route) => route.path === "/pricing"));
    assert.match(local.analysis.suggestedBrief, /1 route and 1 component indexed\./);
    controller.abort();
    await assert.rejects(analyzeTarget(folder, undefined, controller.signal, false), { name: "AbortError" });
    assert.equal(requests.length, 0, "local folder analysis never sends the files to the server");

    await analyzeTarget(folder, undefined, new AbortController().signal, true);
    assert.deepEqual(requests, [{ mode: "folder", ...folder.payload, rootPath: folder.rootPath }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("folder analysis: local files stay in the browser, configured workspaces use the API");
}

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
  const noStaticPages = applyAnalysis(initialSetupState(), { ...fixtureAnalysis, routes: [] });
  assert.deepEqual(applyPreviewUrl(noStaticPages, null).pages, []);
  assert.deepEqual(applyPreviewUrl(noStaticPages, "https://acme.vercel.app/app").pages,
    [{ path: "/", status: "pending" }], "a deployed app with an unknown router still gets a homepage capture");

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
  assert.equal(getMoodboardBounds(six), null, "captured screens do not create an inspiration board");
  assert.deepEqual(getNextMoodboardPosition(six, 180), getNextMoodboardPosition([], 180));
  assert.equal(new Set(six.map((screen) => screen.y)).size, 2, "six desktop screens use two rows");
  for (const screen of six) {
    assert.equal(screen.width, 1440);
    assert.equal(screen.height, 900);
    assert.ok(screen.x > 732, "inspiration space is reserved");
    assert.ok(six.every((other) => other === screen || Math.abs(screen.x - other.x) >= 1440 ||
      Math.abs(screen.y - other.y) >= 900), "no overlapping captures");
  }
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
    const { convexToJson } = await import("convex/values");
    const { sanitizeConvexValue, serializeDtcgForConvex } = await import("../lib/convex/sanitize-value");
    // Verify Convex wire sanitizer preserves safe objects by reference, strips reserved "$" / non-ASCII keys without renaming safe siblings, and round-trips W3C DTCG JSON.
    const cleanObj = { primary: "#111", nested: [{ ok: true }] };
    assert.equal(sanitizeConvexValue(cleanObj), cleanObj, "already-safe objects preserve identity");
    const dirtyObj = sanitizeConvexValue({ $type: "color", _type: "keep-me", "café": "#fff" } as Record<string, unknown>);
    assert.equal(dirtyObj._type, "keep-me", "safe sibling key is never renamed by a dirty key");
    assert.equal(dirtyObj._type_2, "color", "colliding dirty key is deduplicated cleanly");
    assert.equal(dirtyObj.caf_, "#fff", "non-ASCII key is normalized to printable ASCII");
    convexToJson(dirtyObj as never);
    const dtcgStr = serializeDtcgForConvex(fixtureAnalysis.dtcg);
    assert.equal(typeof dtcgStr, "string", "DTCG payload is serialized as a JSON string for Convex");
    assert.equal((JSON.parse(dtcgStr!) as { color: Record<string, { $type: string }> }).color.accent?.$type, "color");

    // The bootstrap seeds a starter canvas document (revision 1, no references), as convex/githubRepos does.
    let remoteDoc: { revision: number; state: string; lastSavedAt: number; updatedAt: number } | null = null;
    const convex = {
      query: async (ref: unknown, args: Record<string, unknown>) => {
        convexToJson(args as never);
        calls.push({ name: getFunctionName(ref as never), args });
        return remoteDoc;
      },
      mutation: async (ref: unknown, args: Record<string, unknown>) => {
        convexToJson(args as never);
        const name = getFunctionName(ref as never);
        calls.push({ name, args });
        if (name === "projects:upsertBySlug") return "proj_convex_1";
        if (name === "githubRepos:saveProjectRepoBootstrap") {
          const starter = createEmptyCanvas();
          starter.variables = fixtureAnalysis.variableStore;
          remoteDoc = { revision: 1, state: JSON.stringify(starter), lastSavedAt: 1000, updatedAt: 1000 };
        }
        if (name === "projects:saveCanvas") {
          assert.equal(args.expectedRevision, remoteDoc!.revision, "saved over the revision it read");
          remoteDoc = { revision: remoteDoc!.revision + 1, state: String(args.state), lastSavedAt: 2000, updatedAt: 2000 };
          return { id: "doc_1", revision: remoteDoc.revision, unchanged: false };
        }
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
    assert.deepEqual(calls.map((c) => c.name), [
      "users:storeCurrent",
      "projects:upsertBySlug",
      "githubRepos:saveProjectRepoBootstrap",
      "projects:loadCanvas",
      "projects:saveCanvas",
    ], "after the bootstrap seeds the canvas document, the captures are saved into it");
    // Signed in, the Convex document is the canvas: on first open (no local sync meta) the editor
    // adopts it, so the captures must be in it.
    const remoteState = JSON.parse(String(calls[4]!.args.state)) as UnifiedCanvasState;
    assert.deepEqual(
      remoteState.items.filter((i) => i.id.startsWith("ref-capture-")).map((i) => (i as ReferenceItem).title),
      ["/", "/pricing"],
      "the saved canvas document carries the capture references",
    );
    assert.deepEqual(remoteState.variables, withRepoBaseline(fixtureAnalysis.variableStore), "and the variables with their repo baseline");
    const opened = reconcileCanvasSources({ localState: loadSavedUnifiedCanvas(projectId)!, localMeta: loadCanvasSyncMetadata(projectId), remoteDoc: { ...remoteDoc!, state: JSON.parse(remoteDoc!.state) } });
    assert.equal(decideSignedInCanvasSource({ localMeta: loadCanvasSyncMetadata(projectId), remoteDoc: { ...remoteDoc!, state: JSON.parse(remoteDoc!.state) } }), "adopt-remote");
    assert.deepEqual(
      opened.state.items.filter((i) => i.kind === "reference").map((i) => (i as ReferenceItem).title),
      ["/", "/pricing"],
      "opening the project keeps the captures",
    );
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
    assert.deepEqual(canvas!.variables, withRepoBaseline(fixtureAnalysis.variableStore), "canvas.variables is the analysis's variable store, each token marked as the repo's");

    // No capture: the canvas opens with no references and still carries the variables.
    const plain = await createProjectFromAnalysis(fixtureAnalysis, { convex: null });
    const plainCanvas = loadSavedUnifiedCanvas(plain.projectId);
    assert.equal(plainCanvas!.items.filter((item) => item.kind === "reference").length, 0);
    assert.deepEqual(plainCanvas!.variables, withRepoBaseline(fixtureAnalysis.variableStore));
    console.log("project payload: Convex mutations, references (source url, sourceUrl, title, weight) in a row left of the first artboard, canvas.variables passed");
  } finally {
    if (!hadWindow) delete g.window;
    delete g.localStorage;
  }
}

// analyze-repo with a stubbed GitHub: roots only when the tree holds several apps, then the
// analysis with previewUrl; the preview lookup runs after the files and spends few calls.
const MONO_TREE = ["package.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.mjs", "apps/docs/package.json", "apps/docs/vite.config.ts", "src/app/page.tsx"];
const MONO_CONTENTS: Record<string, string> = {
  "package.json": JSON.stringify({ name: "mono", dependencies: { next: "15.0.0", react: "19.0.0" } }),
  "next.config.ts": "export default {};",
  "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } }),
  "apps/web/next.config.mjs": "export default {};",
  "apps/docs/package.json": JSON.stringify({ name: "docs" }),
  "apps/docs/vite.config.ts": "export default {};",
  "src/app/page.tsx": "export default function Home() { return <main />; }",
};
const COMMIT_SHA = "c".repeat(40);
const TREE_SHA = "d".repeat(40);
const COMMIT = { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } };
type GithubCall = { url: string; auth: string | null; body?: string };
/** A stub of the GitHub API for acme/mono. `deployments` are newest first; every one succeeded in Production. */
function stubGithub(opts: { deploymentIds?: number[]; mintDeploymentsStatus?: number; deploymentEnv?: string } = {}) {
  const calls: GithubCall[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization");
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, auth, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const mint = url.match(/\/app\/installations\/(\d+)\/access_tokens$/);
    if (mint) {
      const permissions = (JSON.parse(body ?? "{}") as { permissions?: Record<string, string> }).permissions ?? {};
      if (permissions.deployments) {
        if (opts.mintDeploymentsStatus) return json({ message: "The permissions requested are not granted to this installation." }, opts.mintDeploymentsStatus);
        return json({ token: "tok-deploy", permissions });
      }
      return json({ token: "tok-contents", permissions });
    }
    if (url === "https://api.github.com/repos/acme/mono") return json({ default_branch: "main", homepage: "https://93.184.216.34" });
    if (url.endsWith("/commits/main?per_page=1")) return json(COMMIT);
    if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) return json({ sha: TREE_SHA, tree: MONO_TREE.map((p) => ({ path: p, type: "blob", sha: `sha-${p}`, size: 100 })) });
    if (url.includes("/git/blobs/")) {
      const p = decodeURIComponent(url.split("/git/blobs/")[1]!).replace(/^sha-/, "");
      return json({ content: Buffer.from(MONO_CONTENTS[p] ?? "").toString("base64"), encoding: "base64" });
    }
    if (/\/deployments\?per_page=\d+$/.test(url)) {
      const envName = opts.deploymentEnv ?? "Production";
      return json((opts.deploymentIds ?? []).map((id) => ({ id, environment: envName, created_at: `2026-12-0${id}T00:00:00Z` })));
    }
    const status = url.match(/\/deployments\/(\d+)\/statuses/);
    if (status) return json([{ state: "success", environment_url: `https://93.184.216.${status[1]}` }]);
    return json({ message: "not found" }, 404);
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = realFetch) };
}

async function proveAnalyzeResponse() {
  const post = async (body: unknown) => {
    const res = await analyzeRepoPOST(
      new NextRequest("http://localhost/api/projects/analyze-repo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return {
      status: res.status,
      data: (await res.json()) as {
        analysis?: unknown;
        previewUrl?: unknown;
        appRoots?: unknown;
        treeTruncated?: boolean;
        warnings?: string[];
        error?: string;
      },
    };
  };

  // 1. Several apps, no rootPath: the tree answers; no file, no deployment, no second repo read.
  let gh = stubGithub({ deploymentIds: [3, 2, 1] });
  try {
    const { status, data } = await post({ mode: "github-public", repo: "acme/mono" });
    assert.equal(status, 200, `roots-only 200 (got ${status}: ${data.error ?? ""})`);
    assert.equal(data.analysis, null, "no analysis before the app is chosen");
    assert.equal(data.previewUrl, null);
    assert.deepEqual(data.appRoots, ["", "apps/docs", "apps/web"], "app roots from the whole tree");
    assert.deepEqual(gh.calls.map((c) => c.url.replace("https://api.github.com/repos/acme/mono", "")), ["", "/commits/main?per_page=1", `/git/trees/${TREE_SHA}?recursive=1`], `3 GitHub calls (got ${gh.calls.length})`);
  } finally {
    gh.restore();
  }

  // 2. The chosen root: files first, then a frugal lookup (5 newest, statuses one at a time, stop at
  //    the first target-matched Production success), reusing the homepage from the repo record already read.
  gh = stubGithub({ deploymentIds: [3, 2, 1], deploymentEnv: "Production – web" });
  try {
    const { status, data } = await post({ mode: "github-public", repo: "acme/mono", rootPath: "apps/web" });
    assert.equal(status, 200, `analyze 200 (got ${status}: ${data.error ?? ""})`);
    assert.ok(data.analysis, "analysis present");
    assert.equal(data.previewUrl, "https://93.184.216.3", "newest Production success, found server side");
    const urls = gh.calls.map((c) => c.url);
    assert.equal(urls.filter((u) => u === "https://api.github.com/repos/acme/mono").length, 1, "repo record read once");
    assert.ok(urls.some((u) => u.endsWith("/deployments?per_page=5")), "unauthenticated: 5 deployments");
    assert.deepEqual(urls.filter((u) => u.includes("/statuses")).length, 1, "statuses stop at the first target-matched Production success");
    const lastBlob = Math.max(...urls.map((u, i) => (u.includes("/git/blobs/") ? i : -1)));
    const firstDeploy = urls.findIndex((u) => u.includes("/deployments"));
    assert.ok(lastBlob >= 0 && firstDeploy > lastBlob, "the preview lookup runs after the files, never alongside");
    assert.ok(gh.calls.every((c) => c.auth === null), "public: no token");
  } finally {
    gh.restore();
  }

  // 2b. Unscoped neutral Production deploys on a monorepo root stop at 1 status call, whereas a monorepo
  //     subfolder inspects remaining candidates before falling back to a neutral URL (to catch hostname-scoped targets/siblings).
  gh = stubGithub({ deploymentIds: [3, 2, 1] });
  try {
    const { status, data } = await post({ mode: "github-public", repo: "acme/mono", rootPath: "" });
    assert.equal(status, 200, `monorepo root analyze 200 (got ${status}: ${data.error ?? ""})`);
    assert.equal(data.previewUrl, "https://93.184.216.3", "monorepo root: newest unscoped Production success");
    assert.deepEqual(
      gh.calls.filter((c) => c.url.includes("/statuses")).length,
      1,
      "monorepo root: unscoped Production stops at 1 status call",
    );
  } finally {
    gh.restore();
  }
  gh = stubGithub({ deploymentIds: [3, 2, 1] });
  try {
    const { status, data } = await post({ mode: "github-public", repo: "acme/mono", rootPath: "apps/web" });
    assert.equal(status, 200, `monorepo subfolder neutral analyze 200 (got ${status}: ${data.error ?? ""})`);
    assert.equal(data.previewUrl, "https://93.184.216.3", "monorepo subfolder: falls back to neutral Production when no sibling/target exists");
    assert.deepEqual(
      gh.calls.filter((c) => c.url.includes("/statuses")).length,
      3,
      "monorepo subfolder: scans remaining neutral candidates to rule out hostname-scoped targets/siblings",
    );
  } finally {
    gh.restore();
  }

  // 3. "" is the repository root, chosen: analyzed, not asked again, and preserved as rootPath: "".
  gh = stubGithub();
  try {
    const { data } = await post({ mode: "github-public", repo: "acme/mono", rootPath: "" });
    assert.ok(data.analysis, "rootPath \"\" analyzes the repo root");
    assert.equal(
      (data.analysis as { linkedRepo?: { rootPath?: string } }).linkedRepo?.rootPath,
      "",
      "explicit repo-root selection is preserved as rootPath: \"\" (distinct from unset undefined)",
    );
    assert.equal(data.previewUrl, "https://93.184.216.34", "no deployments: the homepage");
  } finally {
    gh.restore();
  }

  // 4. Single nested app root (e.g. gallery/ with no root package.json): auto-resolved without asking, reads files inside gallery/.
  const realFetch = globalThis.fetch;
  const nestedTree = [
    "README.md",
    "gallery/package.json",
    "gallery/index.html",
    "gallery/vite.config.ts",
    "gallery/src/index.css",
    "gallery/src/App.tsx",
  ];
  const nestedContents: Record<string, string> = {
    "gallery/package.json": JSON.stringify({ name: "litt-gallery", dependencies: { react: "19.0.0", vite: "6.0.0" } }),
    "gallery/index.html": "<!doctype html><html><body><div id='root'></div></body></html>",
    "gallery/vite.config.ts": "export default {};",
    "gallery/src/index.css": ":root { --background: #fafafa; --accent: #4b57db; }",
    "gallery/src/App.tsx": "export function App() { return <main>Gallery</main>; }",
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (url === "https://api.github.com/repos/acme/nested") return json({ default_branch: "main", homepage: null });
    if (url.endsWith("/commits/main?per_page=1")) return json(COMMIT);
    if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) return json({ sha: TREE_SHA, tree: nestedTree.map((p) => ({ path: p, type: "blob", sha: `sha-${p}`, size: 120 })) });
    if (url.includes("/git/blobs/")) {
      const p = decodeURIComponent(url.split("/git/blobs/")[1]!).replace(/^sha-/, "");
      return json({ content: Buffer.from(nestedContents[p] ?? "").toString("base64"), encoding: "base64" });
    }
    if (url.includes("/deployments")) return json([]);
    return json({ message: "not found" }, 404);
  }) as typeof fetch;
  try {
    const { status, data } = await post({ mode: "github-public", repo: "acme/nested" });
    assert.equal(status, 200, `nested app 200 (got ${status}: ${data.error ?? ""})`);
    assert.deepEqual(data.appRoots, ["gallery"]);
    const nestedAnalysis = data.analysis as {
      linkedRepo: { rootPath?: string };
      stats: { scannedFileCount: number };
      routes: Array<{ path: string }>;
    } | null;
    assert.ok(nestedAnalysis, "single nested app is analyzed immediately without asking");
    assert.equal(nestedAnalysis!.linkedRepo.rootPath, "gallery", "linkedRepo remembers the auto-detected subfolder");
    assert.ok(nestedAnalysis!.stats.scannedFileCount >= 3, `reads files inside gallery/ (got ${nestedAnalysis!.stats.scannedFileCount})`);
    assert.ok(nestedAnalysis!.routes.some((r) => r.path === "/"), "discovers Vite index.html route inside gallery/");

    // 5. Codex P2 repro: root index.html (no root package.json) + nested examples/demo -> prompts user to choose instead of silently importing demo.
    const rootHtmlTree = ["index.html", "style.css", "examples/demo/package.json", "examples/demo/index.html"];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
      if (url === "https://api.github.com/repos/acme/root-html-demo") return json({ default_branch: "main", homepage: null });
      if (url.endsWith("/commits/main?per_page=1")) return json(COMMIT);
      if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) return json({ sha: TREE_SHA, tree: rootHtmlTree.map((p) => ({ path: p, type: "blob", sha: `sha-${p}`, size: 80 })) });
      return json({ message: "not found" }, 404);
    }) as typeof fetch;
    const rootHtmlRes = await post({ mode: "github-public", repo: "acme/root-html-demo" });
    assert.equal(rootHtmlRes.status, 200);
    assert.equal(rootHtmlRes.data.analysis, null, "root HTML site + nested demo asks the user to choose");
    assert.deepEqual(rootHtmlRes.data.appRoots, ["", "examples/demo"]);

    // 6. Codex P2 repro: checked-in dist/ with package.json + index.html is excluded so auto-detect never selects an unreadable dir.
    const distTree = ["style.css", "dist/package.json", "dist/index.html"];
    const distContents: Record<string, string> = {
      "style.css": ":root { --accent: #4b57db; }",
      "dist/package.json": JSON.stringify({ name: "built-output" }),
      "dist/index.html": "<!doctype html><html></html>",
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
      if (url === "https://api.github.com/repos/acme/with-dist") return json({ default_branch: "main", homepage: null });
      if (url.endsWith("/commits/main?per_page=1")) return json(COMMIT);
      if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) return json({ sha: TREE_SHA, tree: distTree.map((p) => ({ path: p, type: "blob", sha: `sha-${p}`, size: 80 })) });
      if (url.includes("/git/blobs/")) {
        const p = decodeURIComponent(url.split("/git/blobs/")[1]!).replace(/^sha-/, "");
        return json({ content: Buffer.from(distContents[p] ?? "").toString("base64"), encoding: "base64" });
      }
      if (url.includes("/deployments")) return json([]);
      return json({ message: "not found" }, 404);
    }) as typeof fetch;
    const distRes = await post({ mode: "github-public", repo: "acme/with-dist" });
    assert.equal(distRes.status, 200);
    assert.deepEqual(distRes.data.appRoots, [], "dist/ is never reported as an app root");
    const distAnalysis = distRes.data.analysis as {
      linkedRepo: { rootPath?: string };
      stats: { scannedFileCount: number };
    } | null;
    assert.ok(distAnalysis, "repo with checked-in dist/ still analyzes root files");
    assert.equal(distAnalysis!.linkedRepo.rootPath, undefined, "dist/ is never saved as linkedRepo.rootPath");
    assert.equal(distAnalysis!.stats.scannedFileCount, 1, "root style.css is read instead of 0 files under blocked dist/");

    // 7. Upstream GitHub 403 (non-rate-limited) maps to HTTP 403 so Re-sync can run installation recovery,
    //    while rate-limited GitHub 403s (x-ratelimit-remaining: 0) still map to HTTP 429.
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const forbiddenRes = await post({ mode: "github-public", repo: "acme/forbidden-repo" });
    assert.equal(
      forbiddenRes.status,
      403,
      `upstream non-rate-limit GitHub 403 must map to HTTP 403 (got ${forbiddenRes.status})`,
    );

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: { "content-type": "application/json", "x-ratelimit-remaining": "0" },
      })) as typeof fetch;
    const rateLimitedRes = await post({ mode: "github-public", repo: "acme/rate-limited-repo" });
    assert.equal(
      rateLimitedRes.status,
      429,
      `rate-limited GitHub 403 must still map to HTTP 429 (got ${rateLimitedRes.status})`,
    );

    // 8. Truncated tree carries treeTruncated + warnings through /api/projects/analyze-repo.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
      if (url === "https://api.github.com/repos/acme/trunc-api") return json({ default_branch: "main", homepage: null });
      if (url.endsWith("/commits/main?per_page=1")) return json(COMMIT);
      if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) {
        return json({
          sha: TREE_SHA,
          truncated: true,
          tree: [{ path: "package.json", type: "blob", sha: "sha-package.json", size: 80 }],
        });
      }
      if (url.includes("/git/blobs/")) {
        return json({
          content: Buffer.from(JSON.stringify({ name: "trunc-api", dependencies: { react: "19.0.0" } })).toString("base64"),
          encoding: "base64",
        });
      }
      if (url.includes("/deployments")) return json([]);
      return json({ message: "not found" }, 404);
    }) as typeof fetch;
    const truncApiRes = await post({ mode: "github-public", repo: "acme/trunc-api" });
    assert.equal(truncApiRes.status, 200, "truncated repo still returns 200");
    assert.equal(truncApiRes.data.treeTruncated, true, "analyze-repo surfaces treeTruncated: true");
    assert.ok(
      truncApiRes.data.warnings?.some((w) => /truncated/i.test(w)),
      "analyze-repo surfaces truncated tree warning",
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log("analyze-repo: roots only before the choice (3 calls including commit resolution), frugal lookup after the files, homepage reused, single nested app auto-detected");
}

// Installed repos: files with a contents token, the deployed-site lookup with a second token minted
// for deployments: read; an installation without that permission (422) falls back to the homepage.
async function proveInstalledPreview() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "secret", GITHUB_APP_SLUG: "studio-os" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    let gh = stubGithub({ deploymentIds: [2, 1] });
    let result;
    try {
      result = await analyzeGithubRepo({ fullName: "acme/mono", rootPath: "apps/web", installation: { installationId: 7 } });
    } finally {
      gh.restore();
    }
    assert.ok(result.analysis, "installed: analysis");
    assert.equal(result.previewUrl, "https://93.184.216.2", "installed: the Production deployment is found");
    const mints = gh.calls.filter((c) => c.url.endsWith("/app/installations/7/access_tokens"));
    assert.deepEqual(mints.map((c) => JSON.parse(c.body ?? "{}").permissions), [
      { contents: "read", metadata: "read" },
      { metadata: "read", deployments: "read" },
    ], "a contents token for files, a deployments token for the lookup");
    const deploymentCalls = gh.calls.filter((c) => c.url.includes("/deployments"));
    assert.ok(deploymentCalls.length > 0 && deploymentCalls.every((c) => c.auth === "Bearer tok-deploy"), "deployments are read with the deployments token");
    assert.ok(gh.calls.filter((c) => /\/(git|commits)\//.test(c.url)).every((c) => c.auth === "Bearer tok-contents"), "commits and files are read with the contents token");
    assert.ok(!JSON.stringify(result).includes("tok-"), "no token in the result");

    gh = stubGithub({ deploymentIds: [2, 1], mintDeploymentsStatus: 422 });
    try {
      result = await analyzeGithubRepo({ fullName: "acme/mono", rootPath: "apps/web", installation: { installationId: 7 } });
    } finally {
      gh.restore();
    }
    assert.ok(result.analysis, "422 on the deployments mint: the analysis still succeeds");
    assert.equal(result.previewUrl, "https://93.184.216.34", "install without deployments: read falls back to the homepage already read");
    assert.equal(gh.calls.filter((c) => c.url.includes("/deployments")).length, 0, "and no deployments call");
    assert.equal(gh.calls.filter((c) => c.url === "https://api.github.com/repos/acme/mono").length, 1, "the homepage comes from the one repo read, no extra call");

    assert.deepEqual(assertReadOnlyGithubPermissions({ metadata: "read", deployments: "read" }, ["metadata", "deployments"]), { metadata: "read", deployments: "read" });
    assert.throws(() => assertReadOnlyGithubPermissions({ metadata: "read", deployments: "write" }, ["metadata", "deployments"]), /WRITE_SCOPE_FORBIDDEN/);
    assert.throws(() => assertReadOnlyGithubPermissions({ metadata: "read" }, ["metadata", "deployments"]), /READ_ONLY_PERMISSION_REQUIRED/);
    assert.throws(() => assertReadOnlyGithubPermissions({ metadata: "read", deployments: "read" }), /READ_ONLY_PERMISSION_REQUIRED/, "the default still requires contents");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const routeSrc = readFileSync(path.join(ROOT, "app/api/projects/analyze-repo/route.ts"), "utf8");
  assert.match(routeSrc, /analyzeGithubRepo\(\{[\s\S]*installation: \{\s*installationId: body\.installationId/, "the route's installed path is analyzeGithubRepo");
  assert.ok(!/NextResponse\.json\(\{[^}]*token/.test(routeSrc), "the token is never in a response");
  assert.ok(!readFileSync(path.join(ROOT, "lib/repo/github-app.ts"), "utf8").includes("export async function fetchGitHubRepoFiles("), "the unused fetchGitHubRepoFiles is gone");
  console.log("analyze-repo installed: deployments token for the lookup, 422 falls back to the homepage and still analyzes");
}

// Capture deadline, local-only storage limits, fit on open, and the held canvas across a retry.
async function proveCaptureLimits() {
  assert.equal(captureDeadlineMs(22_000), 22_000);
  assert.equal(captureDeadlineMs(1), 5_000, "at least 5 s");
  assert.equal(captureDeadlineMs(600_000), 45_000, "at most 45 s");
  assert.equal(captureDeadlineMs("22000"), 45_000, "not a number: the default");
  const captureRouteSrc = readFileSync(path.join(ROOT, "app/api/projects/capture-pages/route.ts"), "utf8");
  assert.match(captureRouteSrc, /deadlineMs: captureDeadlineMs\(body\.deadlineMs\),\s*signal: req\.signal,/, "the route passes the clamped deadline and the request's signal");
  assert.match(setupSrc, /const mode: CaptureMode = opts\?\.mode \?\? "image";/, "default repo captures are screenshot-first");
  assert.match(setupSrc, /const serverDeadlineMs = opts\?\.deadlineMs \?\? CAPTURE_SERVER_DEADLINE_MS;/, "the client asks for a reply before its own wait ends");
  assert.match(setupSrc, /body: JSON\.stringify\(\{\s*baseUrl,\s*paths,[\s\S]*?mode,\s*deadlineMs: serverDeadlineMs,?\s*\}\)/, "the request forwards mode and serverDeadlineMs");
  assert.match(setupSrc, /CAPTURE_SERVER_DEADLINE_MS = CAPTURE_WAIT_MS - 3_000/);
  assert.match(setupSrc, /uploadCanvasImage\(blob, null, \{ maxSide: LOCAL_CAPTURE_MAX_SIDE, quality: LOCAL_CAPTURE_QUALITY \}\)/, "local only: captures are downscaled");
  assert.match(setupSrc, /used \+ local\.imageUrl\.length > LOCAL_CAPTURE_BUDGET/, "local only: total data-URL size is capped");
  assert.match(setupSrc, /LOCAL_CAPTURE_MAX_SIDE = 640;[\s\S]*LOCAL_CAPTURE_QUALITY = 0\.7;[\s\S]*LOCAL_CAPTURE_BUDGET = 600_000;/);
  assert.match(setupSrc, /async function start\([^)]*\) \{\s*\/\/[^\n]*\n\s*abortRun\(\);/, "a retry keeps the connect sheet's hold on the canvas");

  const [original] = await uploadCaptures([
    { ok: true, path: "/", jpegBase64: "AAAA", width: 1440, height: 900 },
  ], "https://acme.vercel.app", null, null, new AbortController().signal);
  assert.equal(original?.imageUrl, "data:image/jpeg;base64,AAAA", "keep original pixels when the local batch fits");

  // A full localStorage cannot drop the canvas: inline reference images go first.
  const store = new Map<string, string>();
  const QUOTA = 200_000;
  const used = () => [...store.entries()].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const before = store.get(k);
      store.set(k, String(v));
      if (used() > QUOTA) {
        if (before === undefined) store.delete(k);
        else store.set(k, before);
        throw new DOMException("quota", "QuotaExceededError");
      }
    },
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
    const big = `data:image/jpeg;base64,${"A".repeat(250_000)}`;
    const refs = buildCaptureReferences(
      [
        { path: "/", imageUrl: big, width: 1440, height: 900 },
        { path: "/stored", imageUrl: "https://cdn.convex.cloud/s.jpg", storageId: "st_9", contentHash: "cccc", width: 1440, height: 900 },
      ],
      "https://acme.vercel.app",
    );
    const { projectId } = await createProjectFromAnalysis(fixtureAnalysis, { convex: null, references: refs });
    const canvas = loadSavedUnifiedCanvas(projectId);
    assert.ok(canvas, "over quota: the canvas is still saved");
    assert.deepEqual(canvas!.variables, withRepoBaseline(fixtureAnalysis.variableStore), "with its variables");
    assert.deepEqual(canvas!.items.filter((i) => i.kind === "reference").map((r) => (r as ReferenceItem).title), ["/stored"], "only the inline image is dropped");
    assert.equal(takeFitOnOpen(projectId), true, "a starter canvas with references fits on first open");
    assert.equal(takeFitOnOpen(projectId), false, "once");
    const plain = await createProjectFromAnalysis(fixtureAnalysis, { convex: null });
    assert.equal(takeFitOnOpen(plain.projectId), false, "no references: no fit");

    // Only the onboarding create drops inline images: a general save over quota fails and leaves
    // the last good canvas exactly as it was (an autosave never deletes uploaded references).
    const existing = createEmptyCanvas();
    existing.variables = fixtureAnalysis.variableStore;
    existing.items = [...existing.items, { ...refs[1]!, id: "ref-existing", title: "existing" } as ReferenceItem];
    saveUnifiedCanvas("quota-general", existing, { touchSyncMeta: false });
    const before = localStorage.getItem("studio-os:canvas-v3:quota-general");
    assert.ok(before && loadSavedUnifiedCanvas("quota-general"), "the general canvas saves under quota");
    const grown = { ...existing, items: [...existing.items, { ...refs[0]!, id: "ref-big" } as ReferenceItem] };
    saveUnifiedCanvas("quota-general", grown, { touchSyncMeta: false });
    assert.equal(localStorage.getItem("studio-os:canvas-v3:quota-general"), before, "over quota: the existing canvas is unchanged");
    assert.deepEqual(
      loadSavedUnifiedCanvas("quota-general")!.items.filter((i) => i.kind === "reference").map((r) => (r as ReferenceItem).title),
      ["existing"],
      "its references are all still there",
    );
    const stateSrc = readFileSync(path.join(ROOT, "lib/canvas/unified-canvas-state.ts"), "utf8");
    assert.ok(!stateSrc.includes("withoutInlineReferenceImages"), "saveUnifiedCanvas has no reference-dropping fallback");
  } finally {
    if (!hadWindow) delete g.window;
    delete g.localStorage;
  }
  const viewSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/UnifiedCanvasView.tsx"), "utf8");
  assert.match(viewSrc, /!takeFitOnOpen\(projectId\)\) return;[\s\S]{0,200}fitScreens\(\);/, "UnifiedCanvasView fits once when the flag is set");
  console.log("capture limits: deadline clamp and wiring, local downscale and cap, onboarding quota keeps the canvas, general save over quota keeps the last canvas, fit on open passed");
}

// Re-sync: the merge is pure; the editor applies it as one undoable step; resyncProject reruns
// analyze (stored rootPath) and saves through the onboarding path.
/** The store with one token's value in one mode changed (its repo baseline untouched). */
function edited(store: DesignVariableStore, id: string, mode: string, value: string | number): DesignVariableStore {
  return { ...store, variables: store.variables.map((v) => (v.id === id ? { ...v, values: { ...v.values, [mode]: value } } : v)) };
}

function resyncFixture() {
  const baseline = fixtureAnalysis.variableStore;
  const oldCaptures = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn.convex.cloud/old-home.jpg", storageId: "st_old_1", contentHash: "old1old1old1", width: 1440, height: 900 },
      { path: "/pricing", imageUrl: "https://cdn.convex.cloud/old-pricing.jpg", storageId: "st_old_2", contentHash: "old2old2old2", width: 1440, height: 900 },
    ],
    "https://acme.vercel.app",
  ).map((ref, i) => ({ ...ref, x: 100 + i * 200, width: 180, height: 120 })); // legacy row
  // The designer moved /pricing and annotated it; that stays.
  const moved = { ...oldCaptures[1]!, x: 640, y: 900, annotation: "keep this layout", extracted: { colors: ["#000"], fonts: [], tags: [] } };
  const handAdded: ReferenceItem = {
    id: "ref-hand-1", kind: "reference", x: 100, y: 1400, width: 200, height: 150, zIndex: 9, locked: false,
    imageUrl: "https://example.com/mood.jpg", title: "Mood", source: "url", sourceUrl: "https://example.com/pricing", weight: "primary",
  };
  const artboard = {
    id: "artboard-1", kind: "artboard", x: 1600, y: 100, width: 1440, height: 900, zIndex: 3, locked: false,
    siteId: "site-1", breakpoint: "desktop", name: "Home", pageTree: { id: "root", type: "frame", name: "Home", children: [] },
  } as unknown as ArtboardItem;
  const canvas = createEmptyCanvas();
  canvas.items = [oldCaptures[0]!, moved, handAdded, artboard];
  // Onboarding marked every token as the repo's; the designer then edited the primary color and
  // added a token of their own.
  const onCanvas = edited(withRepoBaseline(baseline), "color-primary", "light", "#FF0000");
  canvas.variables = {
    ...onCanvas,
    variables: [
      ...onCanvas.variables,
      { id: "brand-glow", name: "Brand Glow", cssVar: "--brand-glow", type: "color", scope: "color", values: { light: "#00FF00", dark: "#00FF00" } },
    ],
  };
  // The repo changed its background and primary, and gained a token.
  const next = edited(edited(baseline, "color-background", "light", "#FAFAFA"), "color-primary", "light", "#222222");
  next.variables = [
    ...next.variables,
    { id: "color-ring", name: "Ring", cssVar: "--color-ring", type: "color", scope: "color", values: { light: "#4B57DB", dark: "#4B57DB" } },
  ];
  const newCaptures = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn.convex.cloud/new-home.jpg", storageId: "st_new_1", contentHash: "new1new1new1", width: 1440, height: 900 },
      { path: "/pricing", imageUrl: "https://cdn.convex.cloud/new-pricing.jpg", storageId: "st_new_2", contentHash: "new2new2new2", width: 1440, height: 900 },
      { path: "/about", imageUrl: "https://cdn.convex.cloud/new-about.jpg", storageId: "st_new_3", contentHash: "new3new3new3", width: 1440, height: 900 },
    ],
    "https://acme-next.vercel.app",
  );
  return { canvas, baseline, next, oldCaptures, moved, handAdded, artboard, newCaptures };
}

async function proveResync() {
  const fx = resyncFixture();
  const frozen = JSON.stringify(fx.canvas);
  const merged = mergeResync(fx.canvas, { variableStore: fx.next, captured: fx.newCaptures });
  assert.equal(JSON.stringify(fx.canvas), frozen, "mergeResync is pure: the input canvas is unchanged");
  const byId = new Map(merged.items.map((item) => [item.id, item]));

  // 1. A path that already has a capture: replaced in place (same id, same position, new image).
  const home = byId.get(fx.oldCaptures[0]!.id) as ReferenceItem;
  assert.ok(home, "the / capture keeps its id");
  assert.deepEqual([home.x, home.y, home.width, home.height], [fx.oldCaptures[0]!.x, fx.oldCaptures[0]!.y, fx.oldCaptures[0]!.width, fx.oldCaptures[0]!.height], "same position and size");
  assert.equal(home.imageUrl, "https://cdn.convex.cloud/new-home.jpg", "new image");
  assert.equal(home.storageId, "st_new_1");
  assert.equal(home.sourceUrl, "https://acme-next.vercel.app/", "the new deployment's URL");
  const pricing = byId.get(fx.moved.id) as ReferenceItem;
  assert.deepEqual([pricing.x, pricing.y, pricing.annotation], [640, 900, "keep this layout"], "a capture the designer moved and annotated stays where they put it");
  assert.equal(pricing.imageUrl, "https://cdn.convex.cloud/new-pricing.jpg");
  assert.equal(pricing.extracted, undefined, "facts read from the old image are dropped with it");
  assert.equal(merged.items.indexOf(home), 0, "replaced in place in the item order");

  // 2. A new path: appended in the capture row, after the rightmost capture, with a fresh id.
  const captureIds = new Set([fx.oldCaptures[0]!.id, fx.moved.id]);
  const added = merged.items.filter((item) => item.kind === "reference" && !captureIds.has(item.id) && item.id !== fx.handAdded.id) as ReferenceItem[];
  assert.equal(added.length, 1, "one new capture");
  assert.equal(added[0]!.title, "/about");
  assert.equal(merged.items.at(-1), added[0], "appended after the existing items");
  assert.equal(added[0]!.y, fx.moved.y, "in the row of the rightmost capture");
  assert.ok(added[0]!.x >= fx.moved.x + fx.moved.width, "right of the rightmost capture, no overlap");
  assert.equal(new Set(merged.items.map((i) => i.id)).size, merged.items.length, "ids stay unique");

  // 3. Hand-added references and artboards are the very same objects.
  assert.equal(byId.get(fx.handAdded.id), fx.handAdded, "a hand-added reference is never touched, even one with a matching URL path");
  assert.equal(byId.get(fx.artboard.id), fx.artboard, "artboards are never touched");
  assert.equal(merged.items.length, 5);

  // 4. Variables come from the new analysis; a token the designer edited keeps their value.
  const vars = new Map(merged.variables!.variables.map((v) => [v.id, v]));
  assert.equal(vars.get("color-background")!.values.light, "#FAFAFA", "an untouched token takes the repo's new value");
  assert.equal(vars.get("color-primary")!.values.light, "#FF0000", "the designer's edit wins over the repo");
  assert.equal(vars.get("color-primary")!.values.dark, fx.next.variables.find((v) => v.id === "color-primary")!.values.dark, "per mode: an unedited mode of an edited token still updates");
  assert.ok(vars.has("color-ring"), "a token new in the repo is added");
  assert.equal(vars.get("brand-glow")!.values.light, "#00FF00", "a token the designer added stays");
  assert.equal(merged.variables!.activeModeId, fx.canvas.variables!.activeModeId, "the active mode stays");
  // A token the designer deleted is not brought back.
  const withoutBorder = { ...fx.canvas, variables: { ...fx.canvas.variables!, variables: fx.canvas.variables!.variables.filter((v) => v.id !== "color-border") } };
  assert.ok(!mergeResync(withoutBorder, { variableStore: fx.next, captured: [] }).variables!.variables.some((v) => v.id === "color-border"), "a deleted token stays deleted");
  // Linked before baselines existed: no repoValues, no repoVariableIds. Edited values are kept;
  // tokens that already match the repo adopt it as their baseline; nothing is added (a missing token
  // may be one the designer deleted), but the repo's ids are recorded for next time.
  const legacyStore = edited(fx.baseline, "color-primary", "light", "#FF0000");
  const legacy = { ...fx.canvas, variables: { ...legacyStore, variables: legacyStore.variables.filter((v) => v.id !== "color-border") } };
  const unknown = mergeResync(legacy, { variableStore: fx.next, captured: [] });
  const unknownVars = new Map(unknown.variables!.variables.map((v) => [v.id, v]));
  assert.equal(unknownVars.get("color-primary")!.values.light, "#FF0000");
  assert.equal(unknownVars.get("color-primary")!.repoValues, undefined, "an edited token gets no baseline");
  assert.equal(unknownVars.get("color-background")!.values.light, fx.baseline.variables.find((v) => v.id === "color-background")!.values.light, "no baseline: the designer's values win");
  assert.deepEqual(unknownVars.get("color-text")!.repoValues, unknownVars.get("color-text")!.values, "a token that matches the repo adopts it as its baseline");
  assert.ok(!unknownVars.has("color-border"), "no repoVariableIds: a deleted token is not brought back");
  assert.ok(!unknownVars.has("color-ring"), "no repoVariableIds: nothing is added the first time");
  assert.deepEqual(unknown.variables!.repoVariableIds, fx.next.variables.map((v) => v.id), "the repo's ids are recorded");
  // The next Re-sync of that legacy project: adopted tokens update, deleted ones stay gone, new ones arrive.
  const legacyNext = {
    ...fx.next,
    variables: [
      ...fx.next.variables.map((v) => (v.id === "color-text" ? { ...v, values: { ...v.values, light: "#0A0A0A" } } : v)),
      { id: "color-halo", name: "Halo", cssVar: "--color-halo", type: "color" as const, scope: "color" as const, values: { light: "#4B57DB", dark: "#4B57DB" } },
    ],
  };
  const legacyLater = new Map(mergeResync(unknown, { variableStore: legacyNext, captured: [] }).variables!.variables.map((v) => [v.id, v]));
  assert.equal(legacyLater.get("color-text")!.values.light, "#0A0A0A", "an adopted token takes the repo's next value");
  assert.ok(!legacyLater.has("color-border") && legacyLater.has("color-halo"), "deleted stays gone; a token new since then is added");

  // The canvas three-way merge (a newer remote revision while the editor has unsaved variable
  // changes, and the history rebase) keeps the baseline: both sides changed color-primary.
  const base3 = withRepoBaseline(fx.baseline);
  const local3 = edited(base3, "color-primary", "dark", "#123456");
  const remote3 = mergeResync({ ...fx.canvas, variables: base3 }, { variableStore: fx.next, captured: [] }).variables!;
  const remotePrimary = remote3.variables.find((v) => v.id === "color-primary")!;
  const checkBaseline = (store: DesignVariableStore, label: string) => {
    const primary = store.variables.find((v) => v.id === "color-primary")!;
    assert.equal(primary.values.light, "#222222", `${label}: the remote's re-synced value`);
    assert.equal(primary.values.dark, "#123456", `${label}: the designer's unsaved edit`);
    assert.deepEqual(primary.repoValues, remotePrimary.repoValues, `${label}: repoValues survive`);
    assert.deepEqual(store.repoVariableIds, remote3.repoVariableIds, `${label}: repoVariableIds survive (remote changed them)`);
  };
  checkBaseline(mergeDesignVariables(base3, local3, remote3).variables!, "remote merge");
  const localIds = { ...local3, repoVariableIds: [...base3.repoVariableIds!, "color-extra"] };
  assert.ok(
    mergeDesignVariables(base3, localIds, edited(base3, "color-text", "light", "#000000")).variables!.repoVariableIds!.includes("color-extra"),
    "only the local side changed repoVariableIds: local's are kept",
  );
  let stack = pushHistory(createHistoryStack(10), "edit", [], fx.canvas.selection, [], undefined, local3);
  stack = rebaseHistoryStack(stack, { baseItems: [], remoteItems: [], baseComponents: [], remoteComponents: [], baseVariables: base3, remoteVariables: remote3 });
  checkBaseline(stack.entries[0]!.variablesBefore!, "history rebase");

  // The baseline travels with the canvas: a later Re-sync (in this or any browser) picks up the next repo change.
  const next2 = { ...fx.next, variables: fx.next.variables.map((v) => (v.id === "color-background" ? { ...v, values: { ...v.values, light: "#F0F0F0" } } : v)) };
  const later = new Map(mergeResync(merged, { variableStore: next2, captured: [] }).variables!.variables.map((v) => [v.id, v]));
  assert.equal(later.get("color-background")!.values.light, "#F0F0F0", "a second Re-sync takes the repo's next value");
  assert.equal(later.get("color-primary")!.values.light, "#FF0000", "and still keeps the designer's edit");
  // The same captures again: nothing to replace, no update, no history entry.
  const again = mergeResync(merged, { variableStore: fx.next, captured: fx.newCaptures });
  assert.ok(again.items.every((item, i) => item === merged.items[i]) && again.items.length === merged.items.length, "unchanged captures are the same objects");
  assert.deepEqual(resyncActions(merged, again), [], "an unchanged Re-sync adds no history entry");
  // A row that would grow into an artboard goes past the right edge of everything instead.
  const tight = fx.oldCaptures[0]!;
  const blocker = { ...fx.artboard, id: "artboard-tight", x: tight.x + tight.width + 40, y: tight.y };
  const crowded = mergeResync({ ...fx.canvas, items: [tight, blocker] }, { variableStore: fx.next, captured: fx.newCaptures.slice(2) });
  const placed = crowded.items.at(-1) as ReferenceItem;
  assert.equal(placed.title, "/about");
  assert.ok(placed.x >= blocker.x + blocker.width, "past the artboard's right edge, no overlap");
  // No captures this time (no deployed site, capture failed): captures already on the canvas stay.
  const none = mergeResync(fx.canvas, { variableStore: fx.next, captured: [] });
  assert.equal(none.items.length, fx.canvas.items.length);
  assert.ok(none.items.every((item, i) => item === fx.canvas.items[i]), "no captures: items untouched");
  // First captures on a canvas that has none: use the new import origin when clear of the Moodboard,
  // and shift cleanly past existing items on collision (never stranding screens far to the left).
  const fresh = { ...fx.canvas, items: [fx.handAdded, fx.artboard] };
  const first = mergeResync(fresh, { variableStore: fx.next, captured: fx.newCaptures });
  const firstRow = first.items.slice(2) as ReferenceItem[];
  assert.equal(firstRow.length, 3);
  assert.ok(firstRow.every((r) => r.y === firstRow[0]!.y), "one row");
  assert.ok(firstRow.every((r) => r.x >= fx.artboard.x + fx.artboard.width), "shifted past blocking artboard without overlap");
  const inspirationOnly = { ...fx.canvas, items: [fx.handAdded] };
  const firstWithInspiration = mergeResync(inspirationOnly, { variableStore: fx.next, captured: fx.newCaptures.slice(0, 1) });
  assert.equal(firstWithInspiration.items[1]!.x, fx.newCaptures[0]!.x, "uses the new import origin when Moodboard inspiration does not collide");

  // 5. In the editor: one PUSH_HISTORY, then the changes; one undo restores items and variables.
  const actions = resyncActions(fx.canvas, merged);
  assert.equal(actions[0]!.type, "PUSH_HISTORY", "history first, so Re-sync is undoable");
  assert.equal(actions.filter((a) => a.type === "PUSH_HISTORY").length, 1, "one undo step");
  let editor = createInitialReducerState(fx.canvas);
  for (const action of actions) editor = canvasReducer(editor, action);
  assert.deepEqual(JSON.parse(JSON.stringify(editor.items)), JSON.parse(JSON.stringify(merged.items)), "the reducer reaches the merged items");
  assert.deepEqual(editor.variables, merged.variables, "and the merged variables");
  editor = canvasReducer(editor, { type: "UNDO" });
  assert.deepEqual(JSON.parse(JSON.stringify(editor.items)), JSON.parse(JSON.stringify(fx.canvas.items)), "one undo restores the items");
  assert.deepEqual(editor.variables, fx.canvas.variables, "and the variables");
  assert.deepEqual(resyncActions(fx.canvas, fx.canvas), [], "nothing changed: no history entry");
  // Undo, then Re-sync again: the baseline undid with the values, so the repo's value comes back.
  const undone = mergeResync({ ...fx.canvas, items: editor.items, variables: editor.variables }, { variableStore: fx.next, captured: [] });
  assert.equal(undone.variables!.variables.find((v) => v.id === "color-background")!.values.light, "#FAFAFA", "after an undo a Re-sync still updates untouched tokens");

  await proveResyncProject(fx);

  // 6. Wiring: the chip and Settings.
  const chipSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/RepoSyncChip.tsx"), "utf8");
  const railSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/MiniRail.tsx"), "utf8");
  const hookSrc = readFileSync(path.join(ROOT, "components/github/useRepoResync.ts"), "utf8");
  assert.match(railSrc, /<RepoSyncChip\b/, "the canvas rail shows the repo chip");
  assert.match(chipSrc, /Re-syncing…/);
  assert.match(chipSrc, /aria-live="polite"/, "chip status changes are announced politely");
  assert.match(chipSrc, /aria-label=\{`Re-sync \$\{/, "the chip button names what it does");
  assert.match(chipSrc, /motion-reduce:animate-none/);
  assert.match(chipSrc, /resyncActions\(/, "the editor applies the merge as one undoable step");
  assert.match(settingsSrc, /useRepoResync\(/, "Settings uses the same re-sync hook");
  assert.match(settingsSrc, /Re-sync/);
  assert.match(settingsSrc, /aria-live="polite"/);
  assert.match(hookSrc, /abort\(\)/, "the hook aborts on unmount");
  assert.match(hookSrc, /convex: convexReady \? convex : null/, "Convex whenever configured, as onboarding");
  assert.match(hookSrc, /if \(!ready \|\| controllers\.current\.has\(project\.id\)\) return;/, "no run while sign-in is loading, or twice");
  assert.match(hookSrc, /outcome !== "applied"/, "a joined, aborted run is not reported as synced");
  assert.match(chipSrc, /aria-disabled=\{unavailable\}/, "the chip keeps focus while busy (aria-disabled)");
  assert.ok(!/\sdisabled=\{/.test(chipSrc), "chip: no disabled attribute");
  const linkedBlock = settingsSrc.slice(settingsSrc.indexOf("Linked projects"), settingsSrc.indexOf("{notice ?"));
  assert.match(linkedBlock, /aria-disabled=\{syncing \|\| !resyncReady\}/);
  assert.ok(!/\sdisabled=\{/.test(linkedBlock), "Settings Re-sync: no disabled attribute");
  assert.match(settingsSrc, /mono-kicker[^"]*">\s*Linked projects/, "house kicker for the list header");
  assert.ok(!/text-text-muted/.test(linkedBlock), "no #A0A0A0 token on small text");
  assert.match(linkedBlock, /className="sr-only" role="status" aria-live="polite"/, "Settings announces changes in a separate live region");
  assert.ok(!/aria-live="polite">\s*\{syncing \? "Re-syncing…" : \(syncedLabel/.test(linkedBlock), "the ticking time is not in a live region");
  const libFiles = listSourceFiles(path.join(ROOT, "lib"));
  assert.deepEqual(libFiles.filter((f) => readFileSync(f, "utf8").includes('from "@/components/')).map((f) => path.relative(ROOT, f)), [], "lib never imports components");
  assert.match(hookSrc, /syncedLabel/);
  for (const file of ["app/canvas-v1/components/RepoSyncChip.tsx", "app/(dashboard)/settings/GitHubConnectionSection.tsx"]) {
    const src = readFileSync(path.join(ROOT, file), "utf8");
    assert.ok(!/#A0A0A0/i.test(src), `${file}: no #A0A0A0`);
    assert.ok(!/rounded-(lg|xl|md|sm)\b/.test(src), `${file}: radius only 2/4/6px`);
  }
  console.log("re-sync: captures replaced in place, new paths appended in the row, hand-added references, artboards and token edits kept, one undo step, chip and Settings wiring passed");
}

async function proveResyncProject(fx: ReturnType<typeof resyncFixture>) {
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
  g.window = { localStorage, dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout };
  g.localStorage = localStorage;
  const realFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  let release: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();
  let captureGate: Promise<void> = Promise.resolve();
  let previewUrl: string | null = null;
  let captureCalls = 0;
  let capturePaths: string[] = [];
  let captureResults: CapturedPage[] = [];
  const nextAnalysis = { ...fixtureAnalysis, variableStore: fx.next, linkedRepo: { ...fixtureAnalysis.linkedRepo, lastSyncedRef: "def5678" } };
  let simulateLegacyMonorepoPrompt = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const aborted = () => new DOMException("aborted", "AbortError");
    if (url === "/api/projects/analyze-repo") {
      const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(parsedBody);
      await gate;
      if (init?.signal?.aborted) throw aborted();
      if (simulateLegacyMonorepoPrompt && parsedBody.rootPath === undefined) {
        return new Response(JSON.stringify({ analysis: null, appRoots: ["", "apps/web"], previewUrl: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ analysis: nextAnalysis, appRoots: [], previewUrl }), { status: 200 });
    }
    if (url === "/api/projects/capture-pages") {
      captureCalls += 1;
      capturePaths = JSON.parse(String(init?.body)).paths;
      await captureGate;
      if (init?.signal?.aborted) throw aborted();
      return new Response(JSON.stringify({ pages: captureResults }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    // Local only: the project was created from the analysis (each token marked as the repo's), then edited.
    const { projectId } = await createProjectFromAnalysis(fixtureAnalysis, { convex: null });
    const local = loadSavedUnifiedCanvas(projectId)!;
    saveUnifiedCanvas(projectId, { ...local, items: fx.canvas.items, variables: fx.canvas.variables });
    const project = { id: projectId, linkedRepo: { ...fixtureAnalysis.linkedRepo, installationId: 42, githubRepoId: 7, rootPath: undefined } };

    // Two clicks while the first is running: one analyze request.
    // An unknown/unset rootPath (`undefined`) omits `rootPath` so server inference can recover a missing nested app root.
    gate = new Promise((resolve) => (release = resolve));
    const a = resyncProject(project, { convex: null });
    const b = resyncProject(project, { convex: null });
    release();
    assert.deepEqual(await Promise.all([a, b]), ["applied", "applied"]);
    assert.equal(bodies.length, 1, "a second Re-sync of the same project joins the one running");
    assert.deepEqual(
      bodies[0],
      { mode: "github", installationId: 42, fullName: "acme/design-app", githubRepoId: 7, branch: "main" },
      "unknown rootPath (undefined) is omitted so Re-sync can infer a missing subfolder root",
    );
    const saved = loadSavedUnifiedCanvas(projectId)!;
    const vars = new Map(saved.variables!.variables.map((v) => [v.id, v]));
    assert.equal(vars.get("color-background")!.values.light, "#FAFAFA", "saved: the repo's new value");
    assert.equal(vars.get("color-primary")!.values.light, "#FF0000", "saved: the designer's edit kept");
    assert.ok(saved.items.some((i) => i.id === fx.artboard.id), "artboard kept");
    const { getProjectById } = await import("../lib/project-store");
    assert.equal(getProjectById(projectId)!.linkedRepo!.lastSyncedRef, "def5678", "the link records the new ref");
    assert.ok((getProjectById(projectId)!.linkedRepo!.lastAnalyzedAt ?? 0) > Date.now() - 5_000, "and when it synced");

    // An explicitly selected repo root ("") is sent directly so the server does not infer or prompt.
    await resyncProject({ ...project, linkedRepo: { ...project.linkedRepo, rootPath: "" } }, { convex: null });
    assert.equal(bodies.at(-1)!.rootPath, "", "explicit repo-root selection sends rootPath: \"\"");

    // Legacy monorepo project with rootPath: undefined falls back to rootPath: "" when the server returns appRoots including "".
    const beforeLegacy = bodies.length;
    simulateLegacyMonorepoPrompt = true;
    await resyncProject(project, { convex: null });
    simulateLegacyMonorepoPrompt = false;
    assert.equal(bodies[beforeLegacy]!.rootPath, undefined, "legacy project tries inference first");
    assert.equal(bodies[beforeLegacy + 1]!.rootPath, "", "legacy monorepo falls back to explicit repo root \"\"");

    // A stored subfolder root is sent again.
    await resyncProject({ ...project, linkedRepo: { ...project.linkedRepo, rootPath: "apps/web" } }, { convex: null });
    assert.equal(bodies.at(-1)!.rootPath, "apps/web");

    // Aborted during analyze (the chip unmounted): nothing is saved.
    let before = JSON.stringify(loadSavedUnifiedCanvas(projectId));
    gate = new Promise((resolve) => (release = resolve));
    let controller = new AbortController();
    const aborted = resyncProject(project, { convex: null, signal: controller.signal });
    controller.abort();
    // A later click does not join the aborted run: it starts its own.
    const fresh = resyncProject(project, { convex: null });
    assert.notEqual(fresh, aborted, "an aborted run is dropped at once");
    release();
    assert.equal(await aborted, "aborted", "an aborted run reports it, so nobody shows synced");
    assert.equal(await fresh, "applied");
    gate = Promise.resolve();

    // Aborted after analyze, during capture: the capture fetch gives up quietly (null), and the run
    // must still stop there rather than save what it has.
    before = JSON.stringify(loadSavedUnifiedCanvas(projectId));
    previewUrl = "https://acme.vercel.app";
    captureGate = new Promise((resolve) => (release = resolve));
    controller = new AbortController();
    const duringCapture = resyncProject(project, { convex: null, signal: controller.signal });
    while (captureCalls === 0) await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    release();
    assert.equal(await duringCapture, "aborted");
    assert.equal(JSON.stringify(loadSavedUnifiedCanvas(projectId)), before, "aborted during capture: nothing is saved");
    captureGate = Promise.resolve();

    const warnings: string[] = [];
    nextAnalysis.routes = [];
    captureResults = [{ path: "/", ok: false, reason: "login_wall" }];
    await resyncProject(project, { convex: null, onWarnings: (messages) => warnings.push(...messages) });
    assert.deepEqual(capturePaths, ["/"], "re-sync tries the same homepage as import");
    assert.match(warnings.join(" "), /sign-in/, "a successful repo sync reports that the screen was gated");
    assert.deepEqual(loadSavedUnifiedCanvas(projectId)!.items, JSON.parse(before).items, "gated pages keep the existing canvas");
    nextAnalysis.routes = fixtureAnalysis.routes;
    previewUrl = null;

    // Signed in, from Settings, in a browser with no local copy of the project: the Convex document
    // carries the token baseline, so the repo's new values arrive; the replaced revision is
    // snapshotted first; a conflict reads and merges once more; the bootstrap gets the merged variables.
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const { getFunctionName } = await import("convex/server");
    let revision = 7;
    let conflicts = 1;
    const convex = {
      query: async (ref: unknown, args: Record<string, unknown>) => {
        calls.push({ name: getFunctionName(ref as never), args });
        return { revision, state: JSON.stringify({ ...fx.canvas }), lastSavedAt: 1, updatedAt: 1 };
      },
      mutation: async (ref: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(ref as never);
        calls.push({ name, args });
        if (name === "projects:saveCanvas" && conflicts > 0) {
          conflicts -= 1;
          revision = 8; // another tab saved meanwhile
          throw new Error("CANVAS_REVISION_CONFLICT");
        }
        return name === "projects:saveCanvas" ? { id: "doc_1", revision: revision + 1, unchanged: false } : { revision, created: false };
      },
    };
    const remoteOnly = { id: "not-on-this-device", convexProjectId: "proj_convex_9", linkedRepo: project.linkedRepo };
    assert.equal(await resyncProject(remoteOnly, { convex: convex as never }), "applied");
    assert.deepEqual(calls.map((c) => c.name), [
      "projects:loadCanvas",
      "projects:ensureCanvasSnapshot",
      "projects:saveCanvas",
      "projects:loadCanvas",
      "projects:ensureCanvasSnapshot",
      "projects:saveCanvas",
      "githubRepos:saveProjectRepoBootstrap",
    ], "snapshot, save, and on a conflict read, merge and save once more");
    assert.equal(calls[1]!.args.revision, 7, "the revision being replaced is snapshotted");
    assert.equal(calls[5]!.args.expectedRevision, 8, "the retry saves against the revision it read again");
    const savedRemote = JSON.parse(String(calls[5]!.args.state)) as UnifiedCanvasState;
    assert.ok(savedRemote.items.some((i) => i.id === fx.artboard.id));
    const remoteVars = new Map(savedRemote.variables!.variables.map((v) => [v.id, v]));
    assert.equal(remoteVars.get("color-background")!.values.light, "#FAFAFA", "another browser: the repo's new value arrives");
    assert.equal(remoteVars.get("color-primary")!.values.light, "#FF0000", "another browser: the designer's edit kept");
    const bootstrap = calls[6]!.args.analysis as { ref: string; variableStore: DesignVariableStore };
    assert.equal(bootstrap.ref, "def5678");
    assert.equal(bootstrap.variableStore.variables.find((v) => v.id === "color-primary")!.values.light, "#FF0000", "design memory gets the merged variables, not the raw analysis");

    // Two conflicts in a row: onboarding-style friendly copy, not the raw Convex error.
    conflicts = 2;
    await assert.rejects(resyncProject(remoteOnly, { convex: convex as never }), (err: Error & { action?: string }) => err.message === CANVAS_CHANGED_MESSAGE && err.action === "retry");

    // In the editor: the merge is handed to the canvas instead of saved to storage.
    let applied = 0;
    await resyncProject(project, { convex: null, applyCanvas: (merge) => {
      applied += 1;
      const next = merge(fx.canvas);
      assert.ok(next.items.some((i) => i.id === fx.artboard.id));
      return next;
    } });
    assert.equal(applied, 1, "the editor applies the merge once");

    // A failed Pages/Components index write must not advance the linked revision.
    const savedIndex = localStorage.getItem(`studio-os:project-state:${projectId}`);
    const savedLink = getProjectById(projectId)!.linkedRepo;
    const setItem = localStorage.setItem;
    localStorage.setItem = (key, value) => {
      if (key === `studio-os:project-state:${projectId}`) throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    };
    try {
      await assert.rejects(resyncProject(project, { convex: null }), /Pages and Components/);
      assert.equal(localStorage.getItem(`studio-os:project-state:${projectId}`), savedIndex);
      assert.deepEqual(getProjectById(projectId)!.linkedRepo, savedLink);
    } finally {
      localStorage.setItem = setItem;
    }

    // Errors use onboarding's copy.
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "nope" }), { status: 401 })) as typeof fetch;
    await assert.rejects(resyncProject(project, { convex: null }), (err: Error) => err.message === analyzeRepoError(401, { publicRepo: false, githubConnected: true, githubConfigured: true })!.message);

    // Stale installationId 403 self-healing: re-lookup via /api/integrations/github/repos, retry with new installationId, and persist in Convex + localStorage.
    const healBodies: Array<Record<string, unknown>> = [];
    let repoLookupCalls = 0;
    const healedAnalysis = {
      ...nextAnalysis,
      linkedRepo: { ...nextAnalysis.linkedRepo, installationId: 99, githubRepoId: 777, lastSyncedRef: "healed99" },
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        healBodies.push(body);
        if (body.mode === "github" && body.installationId === 42) {
          return new Response(JSON.stringify({ error: "GitHub installation not found for current user" }), { status: 403 });
        }
        if (body.mode === "github" && body.installationId === 99) {
          return new Response(JSON.stringify({ analysis: healedAnalysis, appRoots: [], previewUrl: null }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }
      if (url === "/api/integrations/github/repos") {
        repoLookupCalls += 1;
        return new Response(
          JSON.stringify({
            repos: [
              { id: 777, installationId: 99, fullName: "acme/design-app", name: "design-app", owner: "acme", private: true, defaultBranch: "main" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const healConvexCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const healConvex = {
      query: async (ref: unknown, args: Record<string, unknown>) => {
        healConvexCalls.push({ name: getFunctionName(ref as never), args });
        return { revision: 3, state: JSON.stringify({ ...fx.canvas }), lastSavedAt: 1, updatedAt: 1 };
      },
      mutation: async (ref: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(ref as never);
        healConvexCalls.push({ name, args });
        return name === "projects:saveCanvas" ? { id: "doc_h", revision: 4, unchanged: false } : { ok: true };
      },
    };
    const staleProject = {
      id: projectId,
      convexProjectId: "proj_convex_heal",
      linkedRepo: { ...fixtureAnalysis.linkedRepo, installationId: 42, githubRepoId: 7 },
    };
    assert.equal(
      await resyncProject(staleProject, { convex: healConvex as never, github: { connected: true, configured: true } }),
      "applied",
      "Re-sync self-heals when stored installationId 403s and a fresh installationId exists",
    );
    assert.equal(repoLookupCalls, 1, "re-looked up current installations after 403");
    assert.equal(healBodies.length, 2, "retried analyze-repo once with refreshed installationId");
    assert.equal(healBodies[0]!.installationId, 42);
    assert.equal(healBodies[1]!.installationId, 99);
    const bootstrapCall = healConvexCalls.find((c) => c.name === "githubRepos:saveProjectRepoBootstrap");
    assert.equal(
      (bootstrapCall?.args.linkedRepo as { installationId?: number } | undefined)?.installationId,
      99,
      "refreshed installationId is persisted on Convex bootstrap save",
    );
    assert.equal(
      getProjectById(projectId)!.linkedRepo!.installationId,
      99,
      "refreshed installationId is persisted locally",
    );

    // Stale installationId 403 -> unmatched in current installations -> public fallback succeeds & clears stale installationId.
    const publicFallbackBodies: Array<Record<string, unknown>> = [];
    const publicAnalysis = {
      ...nextAnalysis,
      linkedRepo: { ...fixtureAnalysis.linkedRepo, lastSyncedRef: "pub123" },
    };
    delete publicAnalysis.linkedRepo.installationId;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        publicFallbackBodies.push(body);
        if (body.mode === "github") {
          return new Response(JSON.stringify({ error: "GitHub installation not found for current user" }), { status: 403 });
        }
        if (body.mode === "github-public" && body.repo === "acme/design-app") {
          return new Response(JSON.stringify({ analysis: publicAnalysis, appRoots: [], previewUrl: null }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      if (url === "/api/integrations/github/repos") {
        return new Response(JSON.stringify({ repos: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    healConvexCalls.length = 0;
    assert.equal(
      await resyncProject(staleProject, { convex: healConvex as never, github: { connected: true, configured: true } }),
      "applied",
      "Re-sync falls back to public mode when stored installationId 403s and repo is public",
    );
    assert.deepEqual(
      publicFallbackBodies.map((b) => b.mode),
      ["github", "github-public"],
      "retried in github-public mode after 403 and empty installation match",
    );
    const publicBootstrap = healConvexCalls.find((c) => c.name === "githubRepos:saveProjectRepoBootstrap");
    assert.equal(
      (publicBootstrap?.args.linkedRepo as { installationId?: number } | undefined)?.installationId,
      undefined,
      "stale installationId cleared on Convex bootstrap save after public fallback",
    );
    assert.equal(
      getProjectById(projectId)!.linkedRepo!.installationId,
      undefined,
      "stale installationId cleared locally after public fallback",
    );

    // Stale installationId 403 -> unmatched -> private repo 404s in public mode -> surfaces friendly no_access / adjust_access copy when connected.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body.mode === "github") {
          return new Response(JSON.stringify({ error: "GitHub installation not found for current user" }), { status: 403 });
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      if (url === "/api/integrations/github/repos") {
        return new Response(JSON.stringify({ repos: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      resyncProject(staleProject, { convex: null, github: { connected: true, configured: true } }),
      (err: Error & { action?: string }) =>
        err.message === repoInputError("no_access").message && err.action === "adjust_access",
      "unrecoverable private repo 403 preserves friendly adjust_access copy",
    );
    await assert.rejects(
      resyncProject(staleProject, { convex: null, github: { connected: false, configured: true } }),
      (err: Error & { action?: string }) => err.action === "connect_github",
      "disconnected user whose private repo 403s is prompted to connect GitHub",
    );

    // Installed Re-sync 404 -> no replacement installation found -> public fallback succeeds & clears stale installationId.
    const publicFallback404Bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        publicFallback404Bodies.push(body);
        if (body.mode === "github") {
          return new Response(JSON.stringify({ error: "Not Found" }), { status: 404 });
        }
        if (body.mode === "github-public" && body.repo === "acme/design-app") {
          return new Response(JSON.stringify({ analysis: publicAnalysis, appRoots: [], previewUrl: null }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      if (url === "/api/integrations/github/repos") {
        return new Response(JSON.stringify({ repos: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    healConvexCalls.length = 0;
    assert.equal(
      await resyncProject(staleProject, { convex: healConvex as never, github: { connected: true, configured: true } }),
      "applied",
      "Re-sync falls back to public mode when installed Re-sync 404s and no replacement installation exists",
    );
    assert.deepEqual(
      publicFallback404Bodies.map((b) => b.mode),
      ["github", "github-public"],
      "retried in github-public mode after installed 404 and empty installation match",
    );
    const public404Bootstrap = healConvexCalls.find((c) => c.name === "githubRepos:saveProjectRepoBootstrap");
    assert.equal(
      (public404Bootstrap?.args.linkedRepo as { installationId?: number } | undefined)?.installationId,
      undefined,
      "stale installationId cleared on Convex bootstrap save after 404 public fallback",
    );
    assert.equal(
      getProjectById(projectId)!.linkedRepo!.installationId,
      undefined,
      "stale installationId cleared locally after 404 public fallback",
    );

    // Installed Re-sync 404 -> no replacement installation -> private/deleted repo also 404s in public mode -> surfaces friendly not_found error.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        return new Response(JSON.stringify({ error: "Not Found" }), { status: 404 });
      }
      if (url === "/api/integrations/github/repos") {
        return new Response(JSON.stringify({ repos: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    await assert.rejects(
      resyncProject(staleProject, { convex: null, github: { connected: true, configured: true } }),
      (err: Error & { action?: string }) =>
        err.message === repoInputError("not_found").message && err.action === "adjust_access",
      "unrecoverable 404 after failed public fallback preserves friendly not_found copy",
    );
  } finally {
    globalThis.fetch = realFetch;
    if (!hadWindow) delete g.window;
    delete g.localStorage;
  }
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

// The final fix wave: a deployed site under a path, Re-sync's copy, token baselines per repo mode,
// aborted uploads, and Settings running one Re-sync at a time.
async function proveFinalWave() {
  // A site under a path (GitHub Pages project site, a basePath): pages resolve under it.
  const pages = "https://u.github.io/repo";
  assert.equal(captureBasePath(pages), "/repo/");
  assert.equal(captureBasePath("https://acme.vercel.app"), "/");
  for (const base of [pages, `${pages}/`, `${pages}?ref=x#top`]) {
    assert.equal(capturePageUrl(base, "/"), "https://u.github.io/repo/", `${base}: / is the site's home`);
    assert.equal(capturePageUrl(base, "/about"), "https://u.github.io/repo/about", `${base}: /about is under the base path`);
    assert.equal(capturePageUrl(base, "/docs/intro?tab=1"), "https://u.github.io/repo/docs/intro?tab=1");
  }
  for (const bad of ["/../x", "/%2e%2e/x", "/about/../../x", "//evil.com/x", "/\\evil.com", "about", "/a\u0000b", 7]) {
    assert.equal(capturePageUrl(pages, bad), null, `refused: ${JSON.stringify(bad)}`);
  }
  // A site at the root: unchanged behaviour.
  assert.equal(capturePageUrl("https://acme.vercel.app", "/"), "https://acme.vercel.app/");
  assert.equal(capturePageUrl("https://acme.vercel.app", "/about"), "https://acme.vercel.app/about");
  assert.equal(capturePageUrl("https://acme.vercel.app/", "/pricing"), "https://acme.vercel.app/pricing");
  assert.equal(capturePageUrl("https://acme.vercel.app", "//evil.com"), null);
  assert.equal(capturePageUrl("not a url", "/"), null);
  // The capture server and the references use the same resolution.
  const capturePagesSrc = readFileSync(path.join(ROOT, "lib/repo/capture-pages.ts"), "utf8");
  assert.match(capturePagesSrc, /const url = capturePageUrl\(input\.baseUrl, path\);/, "capturePages loads each path under the base path");
  assert.match(readFileSync(path.join(ROOT, "app/api/projects/capture-pages/route.ts"), "utf8"), /isPublicHttpsUrl\(baseUrl\)[\s\S]*capturePageUrl\(baseUrl, path\)/, "the route keeps the public-https check, then checks each path");
  const pageRefs = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn.convex.cloud/h.jpg", storageId: "st_h", contentHash: "hhhhhhhhhhhh", width: 1440, height: 900 },
      { path: "/about", imageUrl: "https://cdn.convex.cloud/a.jpg", storageId: "st_a", contentHash: "aaaaaaaaaaaa", width: 1440, height: 900 },
    ],
    pages,
  );
  assert.deepEqual(pageRefs.map((r) => r.sourceUrl), ["https://u.github.io/repo/", "https://u.github.io/repo/about"], "references point at the site under its base path");
  assert.deepEqual(pageRefs.map((r) => r.title), ["/", "/about"]);
  const rootRefs = buildCaptureReferences([{ path: "/about", imageUrl: "https://cdn/x.jpg", width: 1440, height: 900 }], "https://acme.vercel.app");
  assert.equal(rootRefs[0]!.sourceUrl, "https://acme.vercel.app/about");

  // Re-sync matches captures on their path under the base path. A capture of the wrong site taken
  // before base paths were honored (https://u.github.io/about) is replaced in place.
  const fx = resyncFixture();
  const stale = { ...pageRefs[1]!, id: "ref-capture-2-stale", sourceUrl: "https://u.github.io/about", contentHash: "stalestale" };
  const canvas = { ...fx.canvas, items: [pageRefs[0]!, stale] };
  const newRefs = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn.convex.cloud/h2.jpg", storageId: "st_h2", contentHash: "h2h2h2h2h2h2", width: 1440, height: 900 },
      { path: "/about", imageUrl: "https://cdn.convex.cloud/a2.jpg", storageId: "st_a2", contentHash: "a2a2a2a2a2a2", width: 1440, height: 900 },
    ],
    pages,
  );
  const based = mergeResync(canvas, { variableStore: fx.next, captured: newRefs, basePath: captureBasePath(pages) });
  assert.equal(based.items.length, 2, "both pages matched: nothing appended");
  assert.deepEqual(
    based.items.map((item) => [item.id, (item as ReferenceItem).sourceUrl, (item as ReferenceItem).imageUrl]),
    [
      [pageRefs[0]!.id, "https://u.github.io/repo/", "https://cdn.convex.cloud/h2.jpg"],
      ["ref-capture-2-stale", "https://u.github.io/repo/about", "https://cdn.convex.cloud/a2.jpg"],
    ],
    "replaced in place, now on the right site",
  );
  // A root site still matches across deployment domains.
  const rootMerged = mergeResync(fx.canvas, { variableStore: fx.next, captured: fx.newCaptures, basePath: "/" });
  assert.equal(rootMerged.items.filter((item) => item.kind === "reference").length, fx.canvas.items.filter((item) => item.kind === "reference").length + 1);
  const resyncSrc = readFileSync(path.join(ROOT, "lib/repo/resync-project.ts"), "utf8");
  assert.match(resyncSrc, /basePath: result\.previewUrl \? captureBasePath\(result\.previewUrl\) : null/, "resyncProject passes the site's base path");

  // Copy: the rate limit resets hourly; a 403 (not the user's installation, or suspended) is
  // friendly; Re-sync has its own sign-in copy; onboarding's is unchanged.
  const limited = repoInputError("rate_limited");
  assert.match(limited.message, /hour/);
  assert.doesNotMatch(limited.message, /minute/);
  const forbidden = analyzeRepoError(403, { publicRepo: false, githubConnected: true, githubConfigured: true });
  assert.equal(forbidden?.action, "adjust_access");
  assert.doesNotMatch(forbidden!.message, /installation (not found|is suspended)/, "no raw server text");
  assert.equal(SIGN_IN_MESSAGE, "Sign in to create a project that agents can connect to.");
  assert.deepEqual(setupErrorFrom(new Error(SIGN_IN_MESSAGE)), { message: SIGN_IN_MESSAGE, action: null }, "onboarding keeps its copy");
  for (const raw of [RESYNC_SIGN_IN_MESSAGE, SIGN_IN_MESSAGE, "[CONVEX M(x)] UNAUTHENTICATED"]) {
    assert.deepEqual(setupErrorFrom(new Error(raw), RESYNC_SIGN_IN_MESSAGE), { message: RESYNC_SIGN_IN_MESSAGE, action: null }, `Re-sync sign-in copy for ${raw}`);
  }
  const hookSrc = readFileSync(path.join(ROOT, "components/github/useRepoResync.ts"), "utf8");
  assert.ok(!/\bSIGN_IN_MESSAGE\b/.test(hookSrc), "Re-sync never shows onboarding's sign-in copy");
  assert.match(hookSrc, /setupErrorFrom\(error, RESYNC_SIGN_IN_MESSAGE\)/);

  // A token new in the repo gets a baseline only for the modes the repo has: a canvas mode the repo
  // lacks gets a stand-in value, which is not what the repo said.
  const withHc = withRepoBaseline(fx.baseline);
  const current = { ...withHc, modes: [...withHc.modes, { id: "hc", name: "High contrast" }] };
  const ring = fx.next.variables.find((v) => v.id === "color-ring")!;
  const once = mergeRepoVariables(current, fx.next);
  const added = once.variables.find((v) => v.id === "color-ring")!;
  assert.deepEqual(Object.keys(added.values).sort(), ["dark", "hc", "light"], "every canvas mode gets a value");
  assert.deepEqual(added.repoValues, ring.values, "the baseline is the repo's own modes only");
  const twice = mergeRepoVariables(once, fx.next);
  assert.equal(twice.variables.find((v) => v.id === "color-ring"), added, "the same repo again changes nothing");

  // Uploads stop when the signal aborts: the running POST gets the signal and nothing is registered.
  const realFetch = globalThis.fetch;
  let posted: AbortSignal | undefined;
  let registered = 0;
  globalThis.fetch = ((_: RequestInfo | URL, init?: RequestInit) => {
    posted = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }),
    );
  }) as typeof fetch;
  try {
    const controller = new AbortController();
    const prepared = { blob: new Blob(["x"], { type: "image/jpeg" }), contentType: "image/jpeg", width: 1, height: 1, contentHash: "h" };
    const upload = uploadPreparedImage(
      prepared,
      {
        generateUploadUrl: async () => "https://upload.example/u",
        register: async (args) => {
          registered += 1;
          return { url: "https://cdn/x", storageId: args.storageId, contentHash: args.contentHash };
        },
      },
      controller.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(posted, controller.signal, "the upload POST carries the signal");
    controller.abort();
    await assert.rejects(upload, /abort/i);
    assert.equal(registered, 0, "an aborted upload is not registered");
    await assert.rejects(uploadPreparedImage(prepared, { generateUploadUrl: async () => "u", register: async () => ({ url: "", storageId: "s" as never, contentHash: "" }) }, controller.signal), /abort/i, "an upload after the abort never starts");
  } finally {
    globalThis.fetch = realFetch;
  }
  const requestsSrc = readFileSync(path.join(ROOT, "lib/repo/setup-requests.ts"), "utf8");
  assert.match(requestsSrc, /uploadCanvasImage\(blob, transport, \{ signal \}\)/, "uploadCaptures passes its signal to each upload");

  // Settings runs Re-syncs one at a time (capture takes one per user; a second would get no pages).
  assert.match(hookSrc, /const previous = queue\.current;[\s\S]*await previous;\s*if \(controller\.signal\.aborted\) return;[\s\S]*finally \{\s*done\(\);/, "each run waits for the one before it and always releases the next");

  // Dead re-exports are gone; CAPTURE_WAIT_MS and SetupError stay for the modal and the progress view.
  const setupHookSrc = readFileSync(path.join(ROOT, "components/new-project/useRepoSetup.ts"), "utf8");
  assert.match(setupHookSrc, /export \{ CAPTURE_WAIT_MS, type SetupError \} from "@\/lib\/repo\/setup-requests";/);
  assert.ok(!/LOCAL_CAPTURE_|CAPTURE_SERVER_DEADLINE_MS/.test(setupHookSrc));

  // Deploy docs: the Deployments permission, and the upgrade step for an App that already exists.
  const docs = readFileSync(path.join(ROOT, "docs/deploy/github.md"), "utf8");
  assert.match(docs, /`Contents: Read-only`, `Metadata: Read-only` and `Deployments: Read-only`/);
  assert.match(docs, /## Upgrade an App that already exists[\s\S]*Each installation owner must accept/);
  assert.match(docs, /STUDIO_OS_DISABLE_SCREENSHOT=true/);
  console.log("final wave: base-path captures and references, Re-sync matching under the base path, hourly rate-limit copy, 403 and Re-sync sign-in copy, repo-mode baselines, aborted uploads, one Re-sync at a time, deploy docs passed");
}

async function proveCodexAuditFixes() {
  const publicLookup = async () => ["93.184.216.34"];

  // 1. [P2] Legacy OAuth private repo (no installationId) resolves against installed GitHub App repos before falling back.
  let repoFetchCalls = 0;
  const resolvedInstalled = await resolveResyncTarget(
    {
      source: "github",
      fullName: "acme/private-app",
      repoKey: "github.com/acme/private-app",
      defaultBranch: "main",
    },
    {
      signal: new AbortController().signal,
      github: { connected: true, configured: true },
      fetchImpl: (async () => {
        repoFetchCalls += 1;
        return new Response(
          JSON.stringify({
            repos: [
              { id: 99, installationId: 77, fullName: "acme/private-app", name: "private-app", owner: "acme", private: true, defaultBranch: "main" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    },
  );
  assert.equal(repoFetchCalls, 1, "legacy repo without installationId checks installed repos");
  assert.equal(resolvedInstalled.kind, "installed");
  if (resolvedInstalled.kind === "installed") {
    assert.equal(resolvedInstalled.repo.installationId, 77);
  }

  let skippedCalls = 0;
  const resolvedSignedOut = await resolveResyncTarget(
    {
      source: "github",
      fullName: "acme/private-app",
      repoKey: "github.com/acme/private-app",
      defaultBranch: "main",
    },
    {
      signal: new AbortController().signal,
      github: { connected: false, configured: true },
      fetchImpl: (async () => {
        skippedCalls += 1;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    },
  );
  assert.equal(skippedCalls, 0, "when GitHub is known disconnected, skip installation lookup");
  assert.equal(resolvedSignedOut.kind, "public");

  // 1b. ignoreStoredInstallationId forces fresh lookup even when linkedRepo carries a stale installationId.
  const refreshedTarget = await resolveResyncTarget(
    {
      source: "github",
      fullName: "acme/private-app",
      repoKey: "github.com/acme/private-app",
      installationId: 11,
      defaultBranch: "main",
    },
    {
      signal: new AbortController().signal,
      github: { connected: true, configured: true },
      ignoreStoredInstallationId: true,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            repos: [
              { id: 99, installationId: 88, fullName: "acme/private-app", name: "private-app", owner: "acme", private: true, defaultBranch: "main" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    },
  );
  assert.equal(refreshedTarget.kind, "installed");
  if (refreshedTarget.kind === "installed") {
    assert.equal(refreshedTarget.repo.installationId, 88, "ignoreStoredInstallationId resolves to the refreshed installationId");
  }

  // 2. [P2] Monorepo imports pick the chosen app's deployment, never a sibling app's newer deployment.
  const monorepoDeploys = [
    { environment: "Production – docs", createdAt: "2026-12-06T12:00:00Z", state: "success", environmentUrl: "https://docs.acme.com" },
    { environment: "Production – web", createdAt: "2026-12-05T12:00:00Z", state: "success", environmentUrl: "https://web.acme.com" },
  ];
  assert.equal(
    await pickPreviewUrl(monorepoDeploys, "https://acme.com", publicLookup, {
      rootPath: "apps/web",
      appRoots: ["apps/web", "apps/docs"],
    }),
    "https://web.acme.com",
    "monorepo apps/web picks Production – web over newer Production – docs",
  );
  assert.equal(
    await pickPreviewUrl([monorepoDeploys[0]!], "https://acme.com", publicLookup, {
      rootPath: "apps/web",
      appRoots: ["apps/web", "apps/docs"],
    }),
    null,
    "monorepo apps/web returns null rather than capturing sibling docs or unrelated homepage",
  );
  assert.equal(
    await pickPreviewUrl([monorepoDeploys[0]!], "https://acme.com", publicLookup, {
      rootPath: "",
      appRoots: ["", "apps/docs"],
    }),
    "https://acme.com",
    "monorepo root ignores sibling Production – docs and uses root homepage",
  );

  // 3. [P2] Cancelled folder read cannot start setup after modal closes or Back is pressed.
  const modalSrc = readFileSync(path.join(ROOT, "components/new-project-modal.tsx"), "utf8");
  assert.match(modalSrc, /setup\.cancel\(\);\s*folderReadGenRef\.current \+= 1;/, "cancelSetup invalidates in-flight folder reads");
  assert.match(
    modalSrc,
    /const gen = \+\+folderReadGenRef\.current;[\s\S]*await readFolderSelection\(fileList, normalizedRoot\);\s*if \(folderReadGenRef\.current !== gen\) return;\s*startSetup\(/,
    "resolved folder read aborts cleanly if cancelled while reading",
  );

  // 4. [P2] Standard Vite app with index.html produces "/" so onboarding and Re-sync capture it.
  const viteAnalysis = analyzeRepoFiles({
    source: "github",
    fullName: "acme/vite-landing",
    files: [
      { path: "package.json", content: JSON.stringify({ name: "vite-landing", dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }) },
      { path: "index.html", content: "<!doctype html><html><body><div id='root'></div></body></html>" },
    ],
    allPaths: ["package.json", "vite.config.ts", "index.html", "src/App.tsx"],
  });
  assert.deepEqual(capturablePaths(viteAnalysis.routes), ["/"], "standard Vite app with index.html captures /");

  // 5. [P3] Next.js parallel-route slots (@modal) are never mistaken for standalone pages.
  const slotAnalysis = analyzeRepoFiles({
    source: "github",
    fullName: "acme/next-slots",
    files: [{ path: "package.json", content: JSON.stringify({ name: "next-slots", dependencies: { next: "^16.0.0", react: "^19.0.0" } }) }],
    allPaths: ["package.json", "app/page.tsx", "app/@modal/internal/page.tsx", "app/pricing/page.tsx"],
  });
  assert.deepEqual(capturablePaths(slotAnalysis.routes), ["/", "/pricing"], "analyzer skips @modal slot-only pages");
  assert.deepEqual(
    capturablePaths([
      { path: "/", filePath: "app/page.tsx", kind: "page" },
      { path: "/internal", filePath: "app/@modal/internal/page.tsx", kind: "page" },
      { path: "/photo", filePath: "app/(.)photo/page.tsx", kind: "page" },
    ]),
    ["/"],
    "capturablePaths also rejects pre-stripped @slot and intercepting routes via filePath",
  );

  console.log("codex audit fixes: legacy OAuth re-sync, monorepo deployment scope, folder cancel guard, Vite index.html route, and @slot filter passed");
}

function collectNodeTypes(node: DesignNode, out = new Set<string>()): Set<string> {
  out.add(node.type);
  for (const child of node.children ?? []) collectNodeTypes(child, out);
  return out;
}

function findNode(node: DesignNode, pred: (n: DesignNode) => boolean): DesignNode | null {
  if (pred(node)) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, pred);
    if (hit) return hit;
  }
  return null;
}

function countNodes(node: DesignNode): number {
  return 1 + (node.children ?? []).reduce((sum, child) => sum + countNodes(child), 0);
}

function bigFixtureHtml(count: number): string {
  const items = Array.from({ length: count }, (_, i) => `<span>${i}</span>`).join("");
  return `<!doctype html><html><body style="margin:0"><div id="root" style="display:flex;flex-wrap:wrap;width:1440px">${items}</div></body></html>`;
}

async function proveLivePageDesign() {
  assert.equal(LIVE_PAGE_LIMITS.maxElements, 6000);
  assert.equal(LIVE_PAGE_LIMITS.maxDepth, 60);

  // Route rejects invalid capture mode with 400.
  const prevBypass = process.env.STUDIO_OS_DEV_AUTH_BYPASS;
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "true";
  try {
    const badMode = await capturePagesPOST(
      new NextRequest("http://localhost:3000/api/projects/capture-pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: "https://example.com", paths: ["/"], mode: "invalid" }),
      }),
    );
    assert.equal(badMode.status, 400, "invalid mode returns 400");
  } finally {
    if (prevBypass === undefined) delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
    else process.env.STUDIO_OS_DEV_AUTH_BYPASS = prevBypass;
  }

  // Offline unit checks for artboard creation, checklist label, and Re-sync artboard refresh.
  const sampleTree: DesignNode = {
    id: "root-home",
    type: "frame",
    name: "body",
    style: { width: 1440, display: "flex", flexDirection: "column", background: "#FFFFFF" },
    children: [
      {
        id: "hero-sec",
        type: "frame",
        name: "section",
        style: { width: "fill", display: "flex", flexDirection: "column", padding: { top: 48, right: 48, bottom: 48, left: 48 } },
        children: [{ id: "h1", type: "text", name: "Heading", style: { fontSize: 32, foreground: "#111111" }, content: { text: "Home v1" } }],
      },
    ],
  };
  const updatedTree: DesignNode = {
    ...sampleTree,
    children: [
      {
        ...sampleTree.children![0]!,
        children: [{ id: "h1", type: "text", name: "Heading", style: { fontSize: 32, foreground: "#111111" }, content: { text: "Home v2" } }],
      },
    ],
  };

  const withDesigns = applyCapture(
    applyPreviewUrl(applyAnalysis(initialSetupState(), fixtureAnalysis), "https://acme.vercel.app"),
    [
      { path: "/", ok: true, jpegBase64: "AAAA", width: 1440, height: 900, tree: sampleTree, losses: 1 },
      { path: "/pricing", ok: false, reason: "login_wall" },
    ],
    2,
  );
  assert.equal(withDesigns.steps.capture.status, "done");
  assert.equal(withDesigns.steps.capture.label, "Turning pages into designs");
  assert.equal(withDesigns.steps.capture.count, "1 of 2");

  const baseRefs = buildCaptureReferences(
    [
      { path: "/", imageUrl: "https://cdn/home.jpg", width: 1440, height: 900, contentHash: "h1" },
      { path: "/pricing", imageUrl: "https://cdn/pricing.jpg", width: 1440, height: 900, contentHash: "h2" },
    ],
    "https://acme.vercel.app",
  );
  const built = buildCaptureArtboards(
    [
      { path: "/", ok: true, jpegBase64: "AAAA", width: 1440, height: 900, tree: sampleTree, losses: 0 },
      { path: "/pricing", ok: true, jpegBase64: "BBBB", width: 1440, height: 900 },
    ],
    baseRefs,
  );
  assert.equal(built.artboards.length, 1, "only pages with a tree become artboards");
  const homeAb = built.artboards[0]!;
  const homeRef = built.references.find((r) => r.title === "/")!;
  assert.equal(homeAb.width, 1440);
  assert.equal(homeAb.name, "/");
  assert.ok(homeAb.id.startsWith(CAPTURE_ARTBOARD_ID_PREFIX));
  assert.ok(homeRef.x + homeRef.width < homeAb.x, "screenshot reference sits directly left of its artboard");
  assert.equal(getNodeTree(homeAb)?.children?.[0]?.children?.[0]?.content?.text, "Home v1");

  const legacy = { ...createEmptyCanvas(), items: [
    { ...homeRef, x: 100, width: 180, height: 120 },
    { ...built.references[1]!, x: 1928, width: 180, height: 120 },
    { ...homeAb, x: 328 },
  ] };
  const refresh = { variableStore: fixtureAnalysis.variableStore, captured: built.references, artboards: built.artboards };
  const upgraded = mergeResync(legacy, refresh);
  assert.deepEqual(upgraded.items.map((item) => [item.id, item.x, item.y, item.width]),
    [...built.references, ...built.artboards].map((item) => [item.id, item.x, item.y, item.width]),
    "an untouched legacy row upgrades to the screen grid");
  const moved = { ...legacy, items: legacy.items.map((item) => ({ ...item, y: 200 })) };
  assert.deepEqual(mergeResync(moved, refresh).items.map((item) => item.y), [200, 200, 200],
    "Re-sync leaves custom layout alone");

  // Re-sync refreshes an UNEDITED capture artboard in place without touching user-created artboards.
  const userAb = {
    ...homeAb,
    id: "user-artboard-1",
    name: "/",
    x: 4000,
    y: 100,
  };
  const canvas = { ...createEmptyCanvas(), items: [...built.references, homeAb, userAb], variables: withRepoBaseline(fixtureAnalysis.variableStore) };
  const nextBuilt = buildCaptureArtboards(
    [{ path: "/", ok: true, jpegBase64: "CCCC", width: 1440, height: 900, tree: updatedTree, losses: 0 }],
    buildCaptureReferences([{ path: "/", imageUrl: "https://cdn/home2.jpg", width: 1440, height: 900, contentHash: "h3" }], "https://acme.vercel.app"),
  );
  const merged = mergeResync(canvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: nextBuilt.references,
    artboards: nextBuilt.artboards,
  });
  const refreshedHome = merged.items.find((i) => i.id === homeAb.id);
  assert.ok(refreshedHome && refreshedHome.kind === "artboard");
  assert.equal(refreshedHome.x, homeAb.x, "capture artboard keeps its position on re-sync");
  assert.equal(getNodeTree(refreshedHome)?.children?.[0]?.children?.[0]?.content?.text, "Home v2", "unedited capture artboard tree refreshed in place");
  assert.equal(refreshedHome.captureSourceTreeHash, hashDesignTree(updatedTree), "hash updated after refresh");
  const untouchedUser = merged.items.find((i) => i.id === "user-artboard-1");
  assert.equal(untouchedUser, userAb, "user-created artboard is never touched by re-sync");

  // [P1] Re-sync NEVER overwrites designer edits on a captured artboard (even when the site is unchanged or updated).
  const designerTree: DesignNode = {
    ...sampleTree,
    children: [
      {
        ...sampleTree.children![0]!,
        children: [{ id: "h1", type: "text", name: "Heading", style: { fontSize: 32, foreground: "#111111" }, content: { text: "Designer Custom Heading" } }],
      },
    ],
  };
  const editedHomeAb = withUpdatedTree(homeAb, designerTree);
  const editedCanvas = { ...createEmptyCanvas(), items: [...built.references, editedHomeAb], variables: withRepoBaseline(fixtureAnalysis.variableStore) };
  const afterResyncUnchanged = mergeResync(editedCanvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: built.references,
    artboards: built.artboards,
  });
  const keptEdited = afterResyncUnchanged.items.find((i) => i.id === homeAb.id);
  assert.ok(keptEdited && keptEdited.kind === "artboard");
  assert.equal(getNodeTree(keptEdited)?.children?.[0]?.children?.[0]?.content?.text, "Designer Custom Heading", "designer edits survive re-sync of unchanged page");

  // [P2] Renaming a captured artboard matches via captureSourceRoute and never creates a duplicate.
  const renamedHomeAb = { ...homeAb, name: "Homepage concept" };
  const renamedCanvas = { ...createEmptyCanvas(), items: [...built.references, renamedHomeAb], variables: withRepoBaseline(fixtureAnalysis.variableStore) };
  const afterRenamedResync = mergeResync(renamedCanvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: nextBuilt.references,
    artboards: nextBuilt.artboards,
  });
  const captureArtboardsAfterRename = afterRenamedResync.items.filter(isCaptureArtboard);
  assert.equal(captureArtboardsAfterRename.length, 1, "renaming captured artboard does not create a duplicate on re-sync");
  assert.equal(captureArtboardsAfterRename[0]!.name, "Homepage concept", "designer display name preserved");
  assert.equal(getNodeTree(captureArtboardsAfterRename[0]!)?.children?.[0]?.children?.[0]?.content?.text, "Home v2", "unedited renamed artboard still refreshes");

  // [P3] Re-sync pairs new screenshots directly next to their own artboards.
  const twoNewBuilt = buildCaptureArtboards(
    [
      { path: "/about", ok: true, jpegBase64: "AAAA", width: 1440, height: 900, tree: sampleTree, losses: 0 },
      { path: "/contact", ok: true, jpegBase64: "BBBB", width: 1440, height: 900, tree: updatedTree, losses: 0 },
    ],
    buildCaptureReferences(
      [
        { path: "/about", imageUrl: "https://cdn/about.jpg", width: 1440, height: 900, contentHash: "ha" },
        { path: "/contact", imageUrl: "https://cdn/contact.jpg", width: 1440, height: 900, contentHash: "hc" },
      ],
      "https://acme.vercel.app",
    ),
  );
  const pairedMerged = mergeResync(canvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: twoNewBuilt.references,
    artboards: twoNewBuilt.artboards,
  });
  const aboutRef = pairedMerged.items.find((i) => i.kind === "reference" && i.title === "/about")!;
  const aboutAb = pairedMerged.items.find((i) => i.kind === "artboard" && i.captureSourceRoute === "/about")!;
  const contactRef = pairedMerged.items.find((i) => i.kind === "reference" && i.title === "/contact")!;
  const contactAb = pairedMerged.items.find((i) => i.kind === "artboard" && i.captureSourceRoute === "/contact")!;
  assert.ok(aboutRef && aboutAb && contactRef && contactAb, "both new pairs added");
  assert.ok(aboutRef.x + aboutRef.width < aboutAb.x, "/about screenshot sits left of /about artboard");
  assert.ok(aboutAb.x + aboutAb.width < contactRef.x, "/about artboard sits left of /contact screenshot");
  assert.ok(contactRef.x + contactRef.width < contactAb.x, "/contact screenshot sits left of /contact artboard");

  // [P2] Re-sync checks final serialized canvas size so two valid batches cannot exceed Convex's 1 MiB limit.
  const bulkyTree = (tag: string, count: number): DesignNode => ({
    id: `root-${tag}`,
    type: "frame",
    name: "body",
    style: { width: 1440, display: "flex", flexDirection: "column" },
    children: [
      {
        id: `sec-${tag}`,
        type: "frame",
        name: "section",
        style: { width: "fill", display: "flex", flexDirection: "column" },
        children: Array.from({ length: count }, (_, idx) => ({
          id: `t-${tag}-${idx}`,
          type: "text" as const,
          name: `Line ${idx}`,
          style: { fontSize: 14, foreground: "#111111" },
          content: { text: `${tag}-${idx}-` + "x".repeat(400) },
        })),
      },
    ],
  });
  const batch1 = buildCaptureArtboards(
    [
      { path: "/b1a", ok: true, jpegBase64: "AA", width: 1440, height: 900, tree: bulkyTree("b1a", 500), losses: 0 },
      { path: "/b1b", ok: true, jpegBase64: "BB", width: 1440, height: 900, tree: bulkyTree("b1b", 500), losses: 0 },
    ],
    buildCaptureReferences(
      [
        { path: "/b1a", imageUrl: "https://cdn/b1a.jpg", width: 1440, height: 900, contentHash: "hb1a" },
        { path: "/b1b", imageUrl: "https://cdn/b1b.jpg", width: 1440, height: 900, contentHash: "hb1b" },
      ],
      "https://acme.vercel.app",
    ),
  );
  const batch2 = buildCaptureArtboards(
    [
      { path: "/b2a", ok: true, jpegBase64: "CC", width: 1440, height: 900, tree: bulkyTree("b2a", 500), losses: 0 },
      { path: "/b2b", ok: true, jpegBase64: "DD", width: 1440, height: 900, tree: bulkyTree("b2b", 500), losses: 0 },
    ],
    buildCaptureReferences(
      [
        { path: "/b2a", imageUrl: "https://cdn/b2a.jpg", width: 1440, height: 900, contentHash: "hb2a" },
        { path: "/b2b", imageUrl: "https://cdn/b2b.jpg", width: 1440, height: 900, contentHash: "hb2b" },
      ],
      "https://acme.vercel.app",
    ),
  );
  assert.equal(batch1.artboards.length, 2, "batch 1 individually fits");
  assert.equal(batch2.artboards.length, 2, "batch 2 individually fits");
  const bulkyCanvas = { ...createEmptyCanvas(), items: [...batch1.references, ...batch1.artboards], variables: withRepoBaseline(fixtureAnalysis.variableStore) };
  const cappedMerged = mergeResync(bulkyCanvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: batch2.references,
    artboards: batch2.artboards,
  });
  const finalBytes = utf8ByteLength(JSON.stringify(cappedMerged));
  assert.ok(finalBytes <= MAX_MERGED_CANVAS_BYTES, `merged canvas stays under Convex cap (got ${finalBytes} bytes)`);
  assert.ok(cappedMerged.items.some((i) => i.kind === "reference" && i.title === "/b2b"), "screenshot references still land even when artboards hit cap");

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("live page -> DesignNode: offline artboard, checklist and Re-sync checks passed (Chromium extraction skipped)");
    return;
  }

  // Real Chromium fixture: compiled Tailwind-like utility CSS, :root vars, inline SVG (with script to strip),
  // <form> with <input>/<textarea>/<select>/<button>, absolutely positioned badge, and 30 repeated cards.
  const cards = Array.from(
    { length: 30 },
    (_, i) => `
      <article class="card relative flex flex-col gap-2 p-4 rounded bg-surface border">
        <span class="badge">New #${i + 1}</span>
        <h3 class="text-base font-semibold">Feature Card ${i + 1}</h3>
        <p class="text-sm text-muted">Concise description for card number ${i + 1}.</p>
        <div class="flex gap-2"><span>Tag A</span><span>Tag B</span></div>
      </article>`,
  ).join("");
  const fixtureHtml = `<!doctype html>
  <html>
    <head>
      <style>
        :root { --bg: #FAFAF8; --fg: #1A1A1A; --muted: #6B6B6B; --accent: #4B57DB; --surface: #FFFFFF; --border: #E5E5E0; }
        * { box-sizing: border-box; }
        body { margin: 0; font-family: sans-serif; background: var(--bg); color: var(--fg); }
        .wrap { max-width: 1200px; margin: 0 auto; padding: 32px; display: flex; flex-direction: column; gap: 32px; }
        .header { display: flex; align-items: center; justify-content: space-between; padding: 16px 0; }
        .flex { display: flex; }
        .flex-col { flex-direction: column; }
        .gap-2 { gap: 8px; }
        .gap-4 { gap: 16px; }
        .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
        .relative { position: relative; }
        .p-4 { padding: 16px; }
        .rounded { border-radius: 6px; }
        .bg-surface { background: var(--surface); }
        .border { border: 1px solid var(--border); }
        .badge { position: absolute; top: 8px; right: 8px; padding: 2px 8px; border-radius: 4px; background: var(--accent); color: #FFFFFF; font-size: 11px; }
        .input { width: 280px; height: 38px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 4px; background: #FFFFFF; color: var(--fg); }
        .btn { padding: 8px 16px; border-radius: 4px; background: var(--accent); color: #FFFFFF; border: 0; font-weight: 500; }
        .text-base { font-size: 16px; margin: 0; }
        .text-sm { font-size: 13px; margin: 0; }
        .text-muted { color: var(--muted); }
        .css-red-box { fill: #e11d48; stroke: #111827; stroke-width: 2px; }
      </style>
    </head>
    <body>
      <div class="wrap">
        <header class="header">
          <div class="flex gap-2" style="align-items:center">
            <svg width="28" height="28" viewBox="0 0 28 28" aria-label="Acme Logo" onload="window.__svgOnload = 1">
              <script>window.__svgScript = 1</script>
              <rect x="2" y="2" width="24" height="24" rx="4" fill="#4B57DB" />
              <circle cx="14" cy="14" r="5" fill="#FFFFFF" />
            </svg>
            <svg width="24" height="24" viewBox="0 0 24 24" aria-label="CSS Styled Mark">
              <rect class="css-red-box" x="2" y="2" width="20" height="20" rx="3" />
            </svg>
            <span style="font-weight:600;font-size:16px">Acme Studio</span>
          </div>
          <form class="flex gap-2">
            <input class="input" type="email" placeholder="Work email" />
            <select class="input" style="width:140px"><option selected>Design</option><option>Engineering</option></select>
            <button class="btn" type="submit">Start</button>
          </form>
        </header>
        <section class="grid-3">${cards}</section>
      </div>
    </body>
  </html>`;

  const { launchRenderBrowser } = await import("../lib/render/browser");
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await page.setContent(fixtureHtml, { waitUntil: "load" });
    const res = await capturePageAsDesign(page);
    assert.equal(res.ok, true, res.ok ? "ok" : `expected ok, got: ${res.reason}`);
    const types = collectNodeTypes(res.tree);
    assert.ok(types.has("svg"), "inline svg survives as an svg node");
    assert.ok(types.has("input"), "inputs survive as input nodes");
    const svgNode = findNode(res.tree, (n) => n.type === "svg" && n.name === "Acme Logo");
    assert.ok(svgNode?.content?.svgElements && svgNode.content.svgElements.length >= 2, "svg primitives preserved");
    assert.equal(svgNode?.content?.svgMarkup, undefined, "raw svgMarkup is stripped during validation");
    // [P2] CSS-styled SVG preserves computed fill and stroke through the sanitizer.
    const cssSvgNode = findNode(res.tree, (n) => n.type === "svg" && n.name === "CSS Styled Mark");
    const cssRect = cssSvgNode?.content?.svgElements?.find((e) => e.tag === "rect");
    assert.ok(cssRect, "CSS-styled SVG rect survived");
    assert.equal(cssRect?.attrs?.fill, "rgb(225, 29, 72)", "computed CSS fill preserved on SVG shape");
    assert.equal(cssRect?.attrs?.stroke, "rgb(17, 24, 39)", "computed CSS stroke preserved on SVG shape");
    const emailInput = findNode(res.tree, (n) => n.type === "input" && n.content?.placeholder === "Work email");
    assert.ok(emailInput && emailInput.content?.inputType === "email", "email input placeholder and type preserved");
    assert.ok(findNode(res.tree, (n) => n.style?.position === "absolute"), "absolute badge kept");
    assert.equal(validateImportedTree(res.tree).ok, true, "converted tree passes validateImportedTree");
    assert.ok(countNodes(res.tree) > 150, `repeated cards all present (got ${countNodes(res.tree)} nodes)`);

    // Do not lose the entire editable screen to a long scrollable list.
    await page.setContent(`<body style="margin:0"><main style="padding:20px">
      <a style="position:absolute;clip:rect(0,0,0,0)">Screen reader link</a>
      <h1 style="white-space:nowrap;font-family:MissingFont,sans-serif">Visible heading</h1>
      <div style="height:1000px"></div>
      ${"<p>Offscreen row</p>".repeat(400)}
    </main></body>`);
    const compact = await capturePageAsDesign(page, { maxTreeJsonBytes: 8_000 });
    assert.ok(compact.ok && compact.viewportOnly, "oversized trees retain an editable first viewport");
    assert.equal(compact.tree.style.height, 900);
    const heading = findNode(compact.tree, (node) => node.content?.text === "Visible heading");
    assert.equal(heading?.style.position, "absolute");
    assert.equal(heading?.style.fontFamily, "MissingFont, sans-serif");
    assert.ok(!JSON.stringify(compact.tree).includes("Screen reader link"));
    assert.equal(heading?.style.x, 20, "measured coordinates are relative to the parent");
    assert.ok(!JSON.stringify(compact.tree).includes("Offscreen row"));
    assert.ok(validateImportedTree(compact.tree).ok);
    assert.equal((await capturePageAsDesign(page, { maxTreeJsonBytes: 10 })).ok, false, "still enforce the hard cap");
  } finally {
    await browser.close().catch(() => undefined);
  }

  // [P2] Slow design extraction past the page deadline still returns the completed JPEG screenshot.
  const stubTransport: PublicTransport = async () =>
    new Response("<!doctype html><html><body><h1>Fast Screenshot</h1></body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  const slowExtractPages = await capturePages({
    baseUrl: "https://slow-extract.example",
    paths: ["/"],
    mode: "image+design",
    deadlineMs: 6_000,
    lookup: async () => ["93.184.216.34"],
    transport: stubTransport,
    extractDesign: () => new Promise(() => {}),
  });
  assert.equal(slowExtractPages.length, 1);
  assert.equal(slowExtractPages[0]!.ok, true, "completed JPEG survives when design extraction exceeds deadline");
  if (slowExtractPages[0]!.ok) {
    assert.ok(slowExtractPages[0]!.jpegBase64.length > 100, "JPEG bytes preserved");
    assert.equal(slowExtractPages[0]!.tree, undefined, "timed-out tree omitted cleanly");
  }

  // Existing import_html keeps its strict 1,500-element limit.
  const tooMany = await importHtml({ html: bigFixtureHtml(1600) });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.reason, /too many elements/);
  console.log("live page -> DesignNode: Chromium extraction (svg, input, absolute badge, 30 cards, validator) and strict import_html limits passed");
}

function proveConnectInstructions() {
  const mcpUrl = "https://studio-os.io/api/mcp";
  const tokenLeak = /sos_|STUDIO_OS_API_TOKEN|Bearer/;
  const clients: AgentClientId[] = ["claude-code", "claude-app", "cursor", "codex", "other"];
  const others: OtherAgentId[] = ["antigravity", "gemini", "generic"];

  for (const client of clients) {
    if (client === "other") {
      for (const other of others) {
        const res = connectInstructions(client, mcpUrl, other);
        assert.ok(res.snippet.includes(mcpUrl), `other/${other} includes mcpUrl`);
        assert.doesNotMatch(res.snippet, tokenLeak, `other/${other} has no token`);
      }
      continue;
    }
    const res = connectInstructions(client, mcpUrl);
    assert.ok(res.snippet.includes(mcpUrl), `${client} includes mcpUrl`);
    assert.doesNotMatch(res.snippet, tokenLeak, `${client} has no token`);
  }

  const claudeCode = connectInstructions("claude-code", mcpUrl);
  assert.ok(claudeCode.snippet.startsWith("claude mcp add"), "claude-code starts with claude mcp add");
  assert.match(claudeCode.authAction, /\/mcp.*Authenticate/i, "claude-code step 2 shows /mcp -> Authenticate");

  const claudeApp = connectInstructions("claude-app", mcpUrl);
  assert.equal(claudeApp.step1, "Settings › Connectors › Add custom connector, paste");
  assert.equal(claudeApp.snippet, mcpUrl);
  assert.ok(claudeApp.authAction.length > 0);

  const cursor = connectInstructions("cursor", mcpUrl);
  assert.ok(cursor.deepLink?.startsWith("cursor://"), "cursor has cursor:// deepLink");
  assert.match(cursor.authAction, /Connect.*Tools & MCP/i, "cursor step 2 shows Connect in Tools & MCP");

  const antigravity = connectInstructions("other", mcpUrl, "antigravity");
  assert.match(antigravity.authAction, /Authenticate/i, "antigravity step 2 shows Authenticate");

  const gemini = connectInstructions("other", mcpUrl, "gemini");
  assert.ok(gemini.snippet.includes("--scope user"), "gemini CLI command uses --scope user so it works from home dir");
  assert.match(gemini.authAction, /\/mcp auth/i, "gemini step 2 shows /mcp auth");

  // [P2] Project-scoped OAuth grants surface in Settings & onboarding when includeProjectScoped is true
  const scopedGrant = [{ clientName: "Claude Code", projectId: "proj_123" }];
  assert.equal(
    summarizeAgentConnections({ grants: scopedGrant, convexProjectId: null }),
    null,
    "default project-scoped check still filters out other-project grants",
  );
  const allGrantsSummary = summarizeAgentConnections({
    grants: scopedGrant,
    convexProjectId: null,
    includeProjectScoped: true,
  });
  assert.equal(allGrantsSummary?.count, 1, "includeProjectScoped includes project-scoped grants");
  assert.deepEqual(allGrantsSummary?.names, ["Claude Code"]);

  // Task 12: official SVG marks under public/agents/ and token-free AgentConnectPanel
  const logosSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/AgentClientLogos.tsx"), "utf8");
  assert.doesNotMatch(logosSrc, /<path\s+d=/, "AgentClientLogos.tsx has no hand-drawn <path d=");
  for (const file of ["claude.svg", "cursor.svg", "codex.svg", "antigravity.svg", "gemini.svg"]) {
    assert.ok(logosSrc.includes(`/agents/${file}`), `AgentClientLogos references /agents/${file}`);
    const svgPath = path.join(ROOT, "public/agents", file);
    assert.ok(existsSync(svgPath), `public/agents/${file} exists`);
    const svgText = readFileSync(svgPath, "utf8");
    assert.ok(
      svgText.startsWith("<!-- source: https://"),
      `public/agents/${file} starts with <!-- source: https:// comment`,
    );
  }
  assert.ok(logosSrc.includes("var(--text-muted)"), "disconnected logos render in var(--text-muted)");
  assert.ok(
    logosSrc.includes("duration-150") && logosSrc.includes("motion-reduce:transition-none"),
    "logos transition over 150ms, off under prefers-reduced-motion",
  );

  const panelSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/AgentConnectPanel.tsx"), "utf8");
  assert.ok(panelSrc.includes("connectInstructions"), "AgentConnectPanel imports connectInstructions");
  for (const forbidden of [
    "buildClaudeCodeAddCommand",
    "buildCursorMcpAddCommand",
    "buildCodexAddCommand",
    "TokenAddCommand",
    "api.agentTokens.create",
    "api.agentTokens.listMine",
  ]) {
    assert.ok(!panelSrc.includes(forbidden), `AgentConnectPanel must not reference ${forbidden}`);
  }
  assert.ok(panelSrc.includes("One link for every agent."), "heading matches mockup");
  assert.ok(panelSrc.includes("instruction.authAction"), "step 2 renders the client-specific OAuth start action");
  assert.ok(
    panelSrc.includes("Press Allow when Studio OS opens. No token to paste."),
    "step 2 matches mockup",
  );
  assert.ok(panelSrc.includes("Waiting for your agent…") && panelSrc.includes("Connected"), "footer status copy matches spec");
  assert.ok(panelSrc.includes("grid-cols-5"), "5-column client selector");
  assert.ok(panelSrc.includes("includeProjectScoped: !projectId"), "onboarding without projectId includes project-scoped grants");

  const progressSrc = readFileSync(path.join(ROOT, "components/new-project/RepoSetupProgress.tsx"), "utf8");
  assert.ok(
    progressSrc.includes("projectId={readyProjectId ?? undefined}"),
    "RepoSetupProgress passes readyProjectId to AgentConnectPanel",
  );
  assert.ok(
    progressSrc.includes("connectToggleRef.current?.focus"),
    "RepoSetupProgress returns focus to the toggle button on Not now",
  );

  const railSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/MiniRail.tsx"), "utf8");
  assert.match(
    railSrc,
    /onClose=\{\(\) => \{\s*setAgentOpen\(false\);\s*agentButtonRef\.current\?\.focus\(\{ preventScroll: true \}\);\s*\}\}/,
    "MiniRail Not now restores focus to the Connect agent trigger just like Escape",
  );

  const settingsSrc = readFileSync(
    path.join(ROOT, "app/(dashboard)/settings/AgentConnectionsSection.tsx"),
    "utf8",
  );
  assert.ok(settingsSrc.includes("Use a token instead"), "Settings puts PATs under Use a token instead disclosure");
  assert.ok(settingsSrc.includes("includeProjectScoped: true"), "Settings includes project-scoped grants for logo status");
  assert.ok(settingsSrc.includes("token.lastUsedAt"), "Settings ignores unused personal access tokens for logo status");

  const designMd = readFileSync(path.join(ROOT, "DESIGN.md"), "utf8");
  assert.ok(designMd.includes("public/agents/"), "DESIGN.md records the official agent marks exception");

  console.log("connect instructions & panel (Tasks 11-12 + 5 Codex fixes): verified");
}

function proveRepoTokenParserHardening() {
  // 1. Bug #15a: single-quoted & backtick globs / URLs in tailwind.config.ts must NOT be stripped as comments
  const twSingleQuote = analyzeRepoFiles({
    source: "github",
    fullName: "acme/tw-single-quote",
    files: [
      {
        path: "package.json",
        content: JSON.stringify({
          name: "tw-single-quote",
          dependencies: { react: "^18.3.1" },
          devDependencies: {
            vite: "^5.4.0",
            tailwindcss: "^3.4.14",
            "@tailwindcss/typography": "^0.5.15",
            "@tailwindcss/forms": "^0.5.9",
            "@tailwindcss/aspect-ratio": "^0.4.2",
          },
        }),
      },
      {
        path: "tailwind.config.ts",
        content: [
          "// Leading line comment",
          "export default {",
          "  darkMode: 'class',",
          "  content: ['./src/**/*.{js,ts,jsx,tsx}', `./app/*.tsx`, './components/it\\'s/*.tsx'],",
          "  theme: {",
          "    extend: {",
          "      backgroundImage: {",
          "        hero: 'url(https://cdn.example.com/hero.png)',",
          "        alt: `url(https://cdn.example.com/alt/*keep*/.png)`,",
          "      },",
          "      colors: {",
          "        primary: '#0f766e',",
          "        accent: `#f59e0b`,",
          "        background: '#fafaf9',",
          "      },",
          "      fontFamily: {",
          "        sans: ['Manrope', 'sans-serif'],",
          "      },",
          "      borderRadius: {",
          "        md: '10px',",
          "      },",
          "    },",
          "  },",
          "};",
        ].join("\n"),
      },
    ],
  });
  assert.equal(twSingleQuote.designTokens.colors.primary, "#0F766E", "Bug #15a: primary extracted despite single-quoted glob & URL");
  assert.equal(twSingleQuote.designTokens.colors.accent, "#F59E0B", "Bug #15a: backtick accent color extracted");
  assert.equal(twSingleQuote.designTokens.colors.background, "#FAFAF9", "Bug #15a: background color extracted");
  assert.equal(twSingleQuote.designTokens.typography.fontFamily, "Manrope", "Bug #15a: fontFamily extracted");
  assert.equal(twSingleQuote.designTokens.radii.md, "10px", "Bug #15a: borderRadius extracted");
  assert.equal(twSingleQuote.stats.hasDarkMode, true, "Bug #15a: darkMode extracted");
  // Bug #15d: Tailwind v3 with @tailwindcss/typography, forms, aspect-ratio stays v3
  assert.equal(twSingleQuote.tailwindVersion, "v3", "Bug #15d: TW v3 plugins must not misclassify project as TW v4");

  // Bug #15d: Tailwind v4 detected specifically via version >= 4, v4 packages, or v4 CSS directives
  for (const [label, deps, css] of [
    ["tailwindcss ^4", { tailwindcss: "^4.1.0" }, ""],
    ["@tailwindcss/postcss", { "@tailwindcss/postcss": "^4.0.0" }, ""],
    ["@tailwindcss/vite", { "@tailwindcss/vite": "^4.0.0" }, ""],
    ["@tailwindcss/cli", { "@tailwindcss/cli": "^4.0.0" }, ""],
    ["CSS @import tailwindcss", {}, '@import "tailwindcss";\n:root { --accent: #2563eb; }'],
    ["CSS @theme", {}, "@theme { --color-accent: #2563eb; }"],
  ] as const) {
    const res = analyzeRepoFiles({
      source: "github",
      fullName: "acme/tw-v4-check",
      files: [
        { path: "package.json", content: JSON.stringify({ devDependencies: deps }) },
        ...(css ? [{ path: "src/app/globals.css", content: css }] : []),
      ],
    });
    assert.equal(res.tailwindVersion, "v4", `Bug #15d: ${label} must classify as v4`);
  }

  // 2. Bug #15b: CSS priority & cascade ordering (lowest-priority -> highest-priority)
  // Even when higher-priority CSS arrives FIRST (as filterAllowlistedPaths outputs it),
  // app-local globals.css / app/*.css strictly overrides lower-priority CSS and external/sibling CSS.
  const cascadeAnalysis = analyzeRepoFiles({
    source: "github",
    fullName: "acme/cascade-order",
    rootPath: "apps/web",
    files: [
      { path: "apps/web/package.json", content: JSON.stringify({ dependencies: { next: "^15.0.0", react: "^19.0.0" } }) },
      // Highest priority passed FIRST (worst-case order from filterAllowlistedPaths)
      {
        path: "apps/web/src/app/globals.css",
        content: ":root { --background: #fcfcfb; --primary: #1d4ed8; --font-sans: 'Plus Jakarta Sans', sans-serif; }",
      },
      {
        path: "apps/web/src/app/tokens.css",
        content: ":root { --background: #f0f0f0; --accent: #ea580c; }",
      },
      {
        path: "apps/web/src/styles/legacy/reset.css",
        content: ":root { --background: #999999; --primary: #ff0000; --accent: #00ff00; --border: #d4d4d8; --font-sans: 'LegacyFont', sans-serif; }",
      },
      {
        path: "packages/tokens/tokens.css",
        content: ":root { --background: #eeeeee; --surface: #f4f4f5; }",
      },
      {
        path: "apps/docs/src/styles/tokens.css",
        content: ":root { --background: #111111; --primary: #ff00ff; --surface: #222222; }",
      },
    ],
    allPaths: [
      "apps/web/package.json",
      "apps/web/next.config.ts",
      "apps/web/src/app/globals.css",
      "apps/web/src/app/tokens.css",
      "apps/web/src/styles/legacy/reset.css",
      "packages/tokens/tokens.css",
      "apps/docs/package.json",
      "apps/docs/next.config.ts",
      "apps/docs/src/styles/tokens.css",
    ],
  });
  assert.equal(cascadeAnalysis.designTokens.colors.background, "#FCFCFB", "Bug #15b: globals.css wins over app/tokens.css, legacy CSS, shared, and sibling");
  assert.equal(cascadeAnalysis.designTokens.colors.primary, "#1D4ED8", "Bug #15b: globals.css primary wins over legacy & sibling");
  assert.equal(cascadeAnalysis.designTokens.colors.accent, "#EA580C", "Bug #15b: app/tokens.css accent wins over legacy CSS");
  assert.equal(cascadeAnalysis.designTokens.colors.border, "#D4D4D8", "Bug #15b: lower-priority local CSS supplies unset border default");
  assert.equal(cascadeAnalysis.designTokens.colors.surface, "#F4F4F5", "Bug #15b: shared packages/tokens beats sibling app CSS for external defaults");
  assert.equal(cascadeAnalysis.designTokens.typography.fontFamily, "Plus Jakarta Sans", "Bug #15b: highest-priority CSS font leads fontMap");

  // 3. Bug #15c: nested @layer / @media / @supports / &.dark + :not(.dark) & .dark-* safety + CSS Color 4
  const nestedAndColor4 = analyzeRepoFiles({
    source: "github",
    fullName: "acme/css-color4",
    files: [
      { path: "package.json", content: JSON.stringify({ dependencies: { next: "^15.0.0", react: "^19.0.0" } }) },
      {
        path: "src/app/globals.css",
        content: `
          @layer base {
            :root {
              --background: oklch(1 0 0);
              --foreground: oklch(.145 0 none);
              --primary: oklch(0.65 50% 240 / 0.8);
              --secondary: oklab(0.6 -0.1 0.05);
              --accent: rgb(255 0 0 / 50%);
              --border: hsl(210 50% 40% / 0.5);
              &.dark {
                --background: oklch(.145 0 none);
                --foreground: oklch(0.985 0 none);
              }
            }
            :root:not(.dark) {
              --ring: #2563eb;
            }
            .dark-theme {
              --background: #ff00ff;
            }
            .dark-card {
              --primary: #00ff00;
            }
            .dark-badge {
              --foreground: #ffff00;
            }
            .card.dark {
              --background: #123456;
            }
            .dark .card {
              --background: #654321;
            }
            @media (prefers-color-scheme: dark) {
              @supports (color: oklch(0 0 0)) {
                :root {
                  --surface: oklch(0.2 0.02 240);
                }
              }
            }
          }
        `,
      },
    ],
  });
  assert.equal(nestedAndColor4.extractedCssVars.light["--background"], "#ffffff", "Bug #15c: light oklch(1 0 0) parsed inside @layer base");
  assert.equal(nestedAndColor4.extractedCssVars.light["--foreground"], "#0a0a0a", "Bug #15c: oklch(.145 0 none) normalized to #0a0a0a");
  assert.match(nestedAndColor4.extractedCssVars.light["--primary"] ?? "", /^rgba\(\d+, \d+, \d+, 0\.8\)$/, "Bug #15c: oklch(0.65 50% 240 / 0.8) preserves % chroma & alpha");
  assert.match(nestedAndColor4.extractedCssVars.light["--secondary"] ?? "", /^#[0-9a-f]{6}$/, "Bug #15c: oklab(...) normalized to hex");
  assert.equal(nestedAndColor4.extractedCssVars.light["--accent"], "rgba(255, 0, 0, 0.5)", "Bug #15c: space-separated rgb(255 0 0 / 50%)");
  assert.equal(nestedAndColor4.extractedCssVars.light["--border"], "rgba(51, 102, 153, 0.5)", "Bug #15c: space-separated hsl(210 50% 40% / 0.5)");
  assert.equal(nestedAndColor4.extractedCssVars.light["--ring"], "#2563eb", "Bug #15c: :root:not(.dark) classified as light");
  assert.equal(nestedAndColor4.extractedCssVars.dark["--ring"], undefined, "Bug #15c: :root:not(.dark) never classified as dark");
  assert.equal(nestedAndColor4.extractedCssVars.dark["--background"], "#0a0a0a", "Bug #15c: nested &.dark extracts dark background without .dark-theme/.card.dark/.dark .card pollution");
  assert.equal(nestedAndColor4.extractedCssVars.dark["--foreground"], "#fafafa", "Bug #15c: nested &.dark extracts dark foreground without .dark-badge pollution");
  assert.equal(nestedAndColor4.extractedCssVars.dark["--primary"], undefined, "Bug #15c: .dark-card never classified as dark");
  assert.match(nestedAndColor4.extractedCssVars.dark["--surface"] ?? "", /^#[0-9a-f]{6}$/, "Bug #15c: nested @media/@supports dark surface extracted");
  assert.equal(nestedAndColor4.designTokens.colors.accent, "#FF0000", "Bug #15c: Color 4 accent converts to hex in designTokens");
  assert.notEqual(nestedAndColor4.designTokens.colors.secondary, "#2A2A2A", "Bug #15c: oklab secondary converts to real hex (not fallback)");

  // Verify a stylesheet with ONLY :not(.dark) and .dark-* classes does NOT trigger hasDarkMode
  const noFalseDark = analyzeRepoFiles({
    source: "github",
    fullName: "acme/no-false-dark",
    files: [
      {
        path: "styles.css",
        content: `
          :root:not(.dark) { --background: #ffffff; }
          :not(.dark) { --primary: #111111; }
          .dark-theme { --background: #000000; }
          .dark-card { --surface: #111111; }
          .dark-badge { --accent: #222222; }
        `,
      },
    ],
  });
  assert.equal(noFalseDark.stats.hasDarkMode, false, "Bug #15c: :not(.dark) and .dark-* never trigger hasDarkMode");
  assert.deepEqual(noFalseDark.extractedCssVars.dark, {}, "Bug #15c: :not(.dark) and .dark-* produce 0 dark vars");

  // 4. Bug #15d: monorepo framework scoping (sibling .astro must NOT leak into selected app)
  const monorepoScoped = analyzeRepoFiles({
    source: "github",
    fullName: "acme/monorepo-scope",
    rootPath: "apps/web",
    files: [
      {
        path: "apps/web/package.json",
        content: JSON.stringify({ name: "web", dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
      },
    ],
    allPaths: [
      "apps/web/package.json",
      "apps/web/vite.config.ts",
      "apps/web/src/App.tsx",
      "apps/docs/package.json",
      "apps/docs/astro.config.mjs",
      "apps/docs/src/pages/index.astro",
    ],
  });
  assert.equal(monorepoScoped.framework, "vite-react", "Bug #15d: sibling .astro app does not hijack selected rootPath framework");

  const rootWithAstroSibling = analyzeRepoFiles({
    source: "github",
    fullName: "acme/root-plus-astro-docs",
    files: [
      {
        path: "package.json",
        content: JSON.stringify({ name: "root-app", dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
      },
    ],
    allPaths: [
      "package.json",
      "vite.config.ts",
      "src/App.tsx",
      "docs/package.json",
      "docs/astro.config.mjs",
      "docs/src/pages/index.astro",
    ],
  });
  assert.equal(rootWithAstroSibling.framework, "vite-react", "Bug #15d: sibling Astro sub-app does not hijack root app framework");

  // 5. Bug #16a: `export default ComponentName`, `.astro` components/layouts, and `app/*.css`
  assert.equal(isAllowlistedRepoPath("app/styles.css"), true, "Bug #16a: app/styles.css allowlisted");
  assert.equal(isAllowlistedRepoPath("app/tokens.css"), true, "Bug #16a: app/tokens.css allowlisted");
  assert.equal(isAllowlistedRepoPath("src/app/styles.css"), true, "Bug #16a: src/app/styles.css allowlisted");
  assert.equal(isAllowlistedRepoPath("src/components/HeroCard.astro"), true, "Bug #16a: .astro component allowlisted");
  assert.equal(isAllowlistedRepoPath("src/layouts/Layout.astro"), true, "Bug #16a: .astro layout allowlisted");
  assert.equal(isAllowlistedRepoPath("src/pages/index.astro"), true, "Bug #16a: pages/index.astro allowlisted");

  const filteredAstroAndAppCss = filterAllowlistedPaths([
    "package.json",
    "app/styles.css",
    "app/tokens.css",
    "src/app/theme.css",
    "src/layouts/Layout.astro",
    "src/components/HeroCard.astro",
    "src/components/HeroCard.stories.astro",
    "src/components/ExportDefaultCard.tsx",
  ]);
  assert.ok(filteredAstroAndAppCss.selected.includes("app/styles.css"), "Bug #16a: filterAllowlistedPaths keeps app/styles.css");
  assert.ok(filteredAstroAndAppCss.selected.includes("app/tokens.css"), "Bug #16a: filterAllowlistedPaths keeps app/tokens.css");
  assert.ok(filteredAstroAndAppCss.selected.includes("src/app/theme.css"), "Bug #16a: filterAllowlistedPaths keeps src/app/theme.css");
  assert.ok(filteredAstroAndAppCss.selected.includes("src/layouts/Layout.astro"), "Bug #16a: filterAllowlistedPaths keeps .astro layout");
  assert.ok(filteredAstroAndAppCss.selected.includes("src/components/HeroCard.astro"), "Bug #16a: filterAllowlistedPaths keeps .astro component");
  assert.ok(!filteredAstroAndAppCss.selected.includes("src/components/HeroCard.stories.astro"), "Bug #16a: .stories.astro still excluded");

  const componentAndAstroAnalysis = analyzeRepoFiles({
    source: "github",
    fullName: "acme/astro-and-default-exports",
    files: [
      { path: "package.json", content: JSON.stringify({ dependencies: { astro: "^5.0.0", react: "^19.0.0" } }) },
      { path: "app/styles.css", content: ":root { --accent: #0ea5e9; }" },
      {
        path: "src/components/ExportDefaultCard.tsx",
        content: `
          interface ExportDefaultCardProps {
            title: string;
            compact?: boolean;
          }
          function ExportDefaultCard({ title, compact }: ExportDefaultCardProps) {
            return <div data-compact={compact}>{title}</div>;
          }
          export default ExportDefaultCard;
        `,
      },
      {
        path: "src/components/MemoWidget.tsx",
        content: `
          const MemoWidget = ({ label }: { label: string }) => <span>{label}</span>;
          export default React.memo(MemoWidget);
        `,
      },
      {
        path: "src/components/hero-card.astro",
        content: `---
          interface Props {
            heading: string;
            ctaLabel?: string;
          }
          const { heading } = Astro.props;
          ---
          <section><h1>{heading}</h1></section>
        `,
      },
    ],
  });
  const defaultCard = componentAndAstroAnalysis.components.find((c) => c.name === "ExportDefaultCard");
  assert.ok(defaultCard, "Bug #16a: export default ComponentName indexed");
  assert.deepEqual(defaultCard.props, ["title", "compact"], "Bug #16a: export default ComponentName extracts props");
  assert.ok(componentAndAstroAnalysis.components.some((c) => c.name === "MemoWidget"), "Bug #16a: export default React.memo(ComponentName) indexed");
  const astroCard = componentAndAstroAnalysis.components.find((c) => c.name === "HeroCard");
  assert.ok(astroCard, "Bug #16a: .astro component indexed");
  assert.deepEqual(astroCard.props, ["heading", "ctaLabel"], "Bug #16a: .astro frontmatter Props extracted");
  assert.equal(componentAndAstroAnalysis.designTokens.colors.accent, "#0EA5E9", "Bug #16a: app/styles.css CSS vars extracted");

  // 6. P2 #25: Malformed `%` in Google Fonts URL must not throw URIError
  const malformedFonts = analyzeRepoFiles({
    source: "github",
    fullName: "acme/malformed-google-fonts",
    files: [
      {
        path: "index.html",
        content: `
          <html>
            <head>
              <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bad%ZZFont:wght@400&family=Space+Grotesk:wght@400;700&display=swap" />
              <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=100%&display=swap" />
            </head>
          </html>
        `,
      },
    ],
  });
  assert.ok(
    malformedFonts.fonts.some((f) => f.family === "Space Grotesk" && f.weights.includes("700")),
    "P2 #25: valid sibling Google Font still extracted after malformed % sequence",
  );
  assert.ok(
    !malformedFonts.fonts.some((f) => f.family.includes("%")),
    "P2 #25: malformed % font family is not emitted",
  );

  // 7. Strict Color 4 alpha parsing: reject trailing garbage units/tokens like `50px` or `0.5 junk`
  const invalidAlphaAnalysis = analyzeRepoFiles({
    source: "github",
    fullName: "acme/invalid-alpha",
    files: [
      {
        path: "app/globals.css",
        content: `
          :root {
            --bad-rgb: rgb(255 0 0 / 50px);
            --bad-oklch: oklch(0.6 0.15 240 / 0.5 junk);
            --bad-hsl: hsl(210 80% 50% / 20em);
            --good-rgb: rgb(255 0 0 / 50%);
            --good-oklch: oklch(0.6 0.15 240 / 0.5);
          }
        `,
      },
    ],
  });
  const alphaVars = invalidAlphaAnalysis.extractedCssVars.light;
  assert.equal(alphaVars["--bad-rgb"], undefined, "strict parseAlpha rejects rgb(255 0 0 / 50px)");
  assert.equal(alphaVars["--bad-hsl"], undefined, "strict parseAlpha rejects hsl(210 80% 50% / 20em)");
  assert.ok(
    !alphaVars["--bad-oklch"]?.startsWith("rgba(") && !alphaVars["--bad-oklch"]?.startsWith("#"),
    "strict parseAlpha does not parse oklch(0.6 0.15 240 / 0.5 junk) as a valid color",
  );
  assert.equal(alphaVars["--good-rgb"], "rgba(255, 0, 0, 0.5)", "strict parseAlpha accepts valid percentage alpha");
  assert.match(alphaVars["--good-oklch"] ?? "", /^rgba\(\d+, \d+, \d+, 0\.5\)$/, "strict parseAlpha accepts valid decimal alpha");

  console.log("repo token parser hardening (Bugs #15a-d, #16a, P2 #25): verified");
}

async function proveResyncEdgeCasePolish() {
  // 1. Public branch preserved on Re-sync (direct public target, refreshed installed target, 403/404 fallback, and analyzeGithubRepo).
  const publicBranchTarget = await resolveResyncTarget(
    {
      source: "github",
      fullName: "acme/public-branch-app",
      defaultBranch: "release/v2",
    },
    {
      signal: new AbortController().signal,
      github: { connected: false, configured: true },
    },
  );
  assert.equal(publicBranchTarget.kind, "public");
  if (publicBranchTarget.kind === "public") {
    assert.equal(publicBranchTarget.branch, "release/v2", "resolveResyncTarget preserves defaultBranch on public targets");
  }

  const installedBranchPreserved = await resolveResyncTarget(
    {
      source: "github",
      fullName: "acme/public-branch-app",
      defaultBranch: "release/v2",
    },
    {
      signal: new AbortController().signal,
      github: { connected: true, configured: true },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            repos: [
              { id: 101, installationId: 55, fullName: "acme/public-branch-app", name: "public-branch-app", owner: "acme", private: false, defaultBranch: "main" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    },
  );
  assert.equal(installedBranchPreserved.kind, "installed");
  if (installedBranchPreserved.kind === "installed") {
    assert.equal(
      installedBranchPreserved.repo.defaultBranch,
      "release/v2",
      "resolveResyncTarget preserves configured branch over repo defaultBranch when matching installed repos",
    );
  }

  const g = globalThis as unknown as { window?: unknown; localStorage?: unknown };
  const hadWindow = "window" in g;
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const realFetch = globalThis.fetch;
  const memStore = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => void memStore.set(k, String(v)),
    removeItem: (k: string) => void memStore.delete(k),
    key: (i: number) => [...memStore.keys()][i] ?? null,
    get length() {
      return memStore.size;
    },
    clear: () => memStore.clear(),
  };
  g.window = {
    localStorage: mockLocalStorage,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
  };
  g.localStorage = mockLocalStorage;
  try {
    const sentBodies: Array<Record<string, unknown>> = [];
    const branchAnalysis = {
      ...fixtureAnalysis,
      linkedRepo: { ...fixtureAnalysis.linkedRepo, defaultBranch: "release/v2", lastSyncedRef: "rel2sha" },
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/analyze-repo") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        if (body.mode === "github") {
          return new Response(JSON.stringify({ error: "GitHub installation not found for current user" }), { status: 403 });
        }
        return new Response(JSON.stringify({ analysis: branchAnalysis, appRoots: [], previewUrl: null }), { status: 200 });
      }
      if (url === "/api/integrations/github/repos") {
        return new Response(JSON.stringify({ repos: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const { projectId } = await createProjectFromAnalysis(branchAnalysis, { convex: null });
    // Direct public repo re-sync forwards branch.
    assert.equal(
      await resyncProject(
        { id: projectId, linkedRepo: { source: "github", fullName: "acme/design-app", defaultBranch: "release/v2" } },
        { convex: null, github: { connected: false, configured: true } },
      ),
      "applied",
    );
    assert.deepEqual(sentBodies[0], {
      mode: "github-public",
      repo: "acme/design-app",
      branch: "release/v2",
    }, "direct public Re-sync sends branch to /api/projects/analyze-repo");

    // Stale installed 403 -> public fallback also preserves branch.
    sentBodies.length = 0;
    assert.equal(
      await resyncProject(
        { id: projectId, linkedRepo: { source: "github", fullName: "acme/design-app", installationId: 42, defaultBranch: "release/v2" } },
        { convex: null, github: { connected: true, configured: true } },
      ),
      "applied",
    );
    assert.equal(sentBodies.length, 2);
    assert.equal(sentBodies[0]!.mode, "github");
    assert.equal(sentBodies[0]!.branch, "release/v2");
    assert.equal(sentBodies[1]!.mode, "github-public");
    assert.equal(sentBodies[1]!.branch, "release/v2", "public fallback after 403 preserves branch");

    // analyzeGithubRepo respects explicit branch for tree fetch and records requested branch in linkedRepo.defaultBranch.
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "https://api.github.com/repos/acme/branched-public") {
        return new Response(JSON.stringify({ default_branch: "main", pushed_at: "2026-12-10T00:00:00Z" }), { status: 200 });
      }
      if (url.endsWith("/commits/release%2Fv2?per_page=1")) return Response.json(COMMIT);
      if (url.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)) {
        return new Response(
          JSON.stringify({
            sha: TREE_SHA,
            truncated: false,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: "blob1", size: 60 },
              { path: "app/globals.css", mode: "100644", type: "blob", sha: "blob2", size: 60 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/git/blobs/blob1")) {
        return new Response(
          JSON.stringify({ encoding: "base64", content: Buffer.from(JSON.stringify({ name: "branched", dependencies: { next: "16.0.0" } })).toString("base64") }),
          { status: 200 },
        );
      }
      if (url.includes("/git/blobs/blob2")) {
        return new Response(
          JSON.stringify({ encoding: "base64", content: Buffer.from(":root { --color-primary: #123456; }").toString("base64") }),
          { status: 200 },
        );
      }
      if (url.includes("/deployments")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const branchedResult = await analyzeGithubRepo({ fullName: "acme/branched-public", branch: "release/v2" });
    assert.ok(requestedUrls.some((u) => u.endsWith("/commits/release%2Fv2?per_page=1")), "analyzeGithubRepo pins the requested branch");
    assert.ok(requestedUrls.some((u) => u.endsWith(`/git/trees/${TREE_SHA}?recursive=1`)), "analyzeGithubRepo fetches the pinned tree");
    assert.equal(branchedResult.analysis?.linkedRepo.lastSyncedRef, COMMIT_SHA, "the project records a checkoutable commit");
    assert.equal(branchedResult.analysis?.linkedRepo.defaultBranch, "release/v2", "analyzeGithubRepo records requested branch in linkedRepo.defaultBranch");
  } finally {
    globalThis.fetch = realFetch;
    if (hadWindow) {
      g.window = prevWindow;
    } else {
      delete g.window;
    }
    if (prevLocalStorage !== undefined) {
      g.localStorage = prevLocalStorage;
    } else {
      delete g.localStorage;
    }
  }

  // 2. mergeRepoVariables updates stand-in modes when real repo tokens arrive while preserving user overrides & variable IDs.
  const fx = resyncFixture();
  const baseWithHc: DesignVariableStore = {
    ...withRepoBaseline(fx.baseline),
    modes: [...fx.baseline.modes, { id: "hc", name: "High contrast" }],
  };
  // Sync 1: repo adds color-ring with only light + dark; hc gets stand-in "#4B57DB".
  const sync1 = mergeRepoVariables(baseWithHc, fx.next);
  const ring1 = sync1.variables.find((v) => v.id === "color-ring")!;
  assert.equal(ring1.values.hc, "#4B57DB", "sync 1: hc receives stand-in value");
  assert.equal("hc" in (ring1.repoValues ?? {}), false, "sync 1: hc absent from repoValues");

  // Sync 2 (still no hc in repo, light changes): unedited stand-in hc follows fallback; designer-edited stand-in stays put.
  const editedHcStore = edited(sync1, "color-ring", "hc", "#FF00FF");
  const repoLightChanged: DesignVariableStore = {
    ...fx.next,
    variables: fx.next.variables.map((v) =>
      v.id === "color-ring" ? { ...v, values: { light: "#5555FF", dark: "#222244" } } : v,
    ),
  };
  const sync2Unedited = mergeRepoVariables(sync1, repoLightChanged);
  assert.equal(
    sync2Unedited.variables.find((v) => v.id === "color-ring")!.values.hc,
    "#5555FF",
    "sync 2: unedited stand-in mode tracks updated repo fallback",
  );
  const sync2Edited = mergeRepoVariables(editedHcStore, repoLightChanged);
  assert.equal(
    sync2Edited.variables.find((v) => v.id === "color-ring")!.values.hc,
    "#FF00FF",
    "sync 2: designer-edited stand-in mode is preserved",
  );

  // Sync 3: repo now ships real hc mode tokens!
  const repoWithRealHc: DesignVariableStore = {
    ...repoLightChanged,
    modes: [...repoLightChanged.modes, { id: "hc", name: "High contrast" }],
    variables: repoLightChanged.variables.map((v) =>
      v.id === "color-ring" ? { ...v, values: { light: "#5555FF", dark: "#222244", hc: "#0000FF" } } : v,
    ),
  };
  const sync3Unedited = mergeRepoVariables(sync2Unedited, repoWithRealHc);
  const ring3Unedited = sync3Unedited.variables.find((v) => v.id === "color-ring")!;
  assert.equal(ring3Unedited.id, "color-ring", "stable variable id preserved");
  assert.equal(ring3Unedited.values.hc, "#0000FF", "sync 3: unedited stand-in mode adopts real repo token instead of freezing");
  assert.equal(ring3Unedited.repoValues?.hc, "#0000FF", "sync 3: repoValues records newly arrived mode");
  assert.deepEqual(sync3Unedited.repoVariableIds, repoWithRealHc.variables.map((v) => v.id), "repoVariableIds preserved");

  // Sync 4: subsequent update to real hc mode also propagates.
  const repoUpdatedHc: DesignVariableStore = {
    ...repoWithRealHc,
    variables: repoWithRealHc.variables.map((v) =>
      v.id === "color-ring" ? { ...v, values: { light: "#5555FF", dark: "#222244", hc: "#00AAFF" } } : v,
    ),
  };
  const sync4 = mergeRepoVariables(sync3Unedited, repoUpdatedHc);
  assert.equal(sync4.variables.find((v) => v.id === "color-ring")!.values.hc, "#00AAFF", "sync 4: subsequent updates to formerly stand-in mode propagate");

  // Designer override on hc before repo introduced hc stays protected.
  const sync3Edited = mergeRepoVariables(sync2Edited, repoWithRealHc);
  const ring3Edited = sync3Edited.variables.find((v) => v.id === "color-ring")!;
  assert.equal(ring3Edited.values.hc, "#FF00FF", "sync 3: legitimate designer override on previously stand-in mode is preserved");
  assert.equal(ring3Edited.values.dark, "#222244", "sync 3: unedited sibling modes still update");

  // Light-only baseline -> repo later adds dark mode tokens.
  const lightOnlyCanvas: DesignVariableStore = {
    modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
    activeModeId: "light",
    variables: [
      { id: "color-brand", name: "Brand", cssVar: "--color-brand", type: "color", scope: "color", values: { light: "#112233", dark: "#112233" }, repoValues: { light: "#112233" } },
      { id: "color-custom", name: "Custom", cssVar: "--color-custom", type: "color", scope: "color", values: { light: "#112233", dark: "#AA00AA" }, repoValues: { light: "#112233" } },
    ],
    repoVariableIds: ["color-brand", "color-custom"],
  };
  const repoAddsDark: DesignVariableStore = {
    modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
    activeModeId: "light",
    variables: [
      { id: "color-brand", name: "Brand", cssVar: "--color-brand", type: "color", scope: "color", values: { light: "#112233", dark: "#99CCFF" } },
      { id: "color-custom", name: "Custom", cssVar: "--color-custom", type: "color", scope: "color", values: { light: "#112233", dark: "#99CCFF" } },
    ],
  };
  const withDark = mergeRepoVariables(lightOnlyCanvas, repoAddsDark);
  assert.equal(withDark.variables.find((v) => v.id === "color-brand")!.values.dark, "#99CCFF", "stand-in dark mode updates when repo adds real dark token");
  assert.equal(withDark.variables.find((v) => v.id === "color-custom")!.values.dark, "#AA00AA", "designer-customized dark mode preserved when repo adds dark token");

  // Canvas removed repo's activeModeId ("light") while keeping "dark" + custom "hc":
  // stand-in fallback stays aligned with canvas-filtered repoValues ("dark"), so when repo
  // later ships real "hc" tokens the stand-in mode still updates instead of freezing.
  const noLightCanvas: DesignVariableStore = {
    modes: [{ id: "dark", name: "Dark" }, { id: "hc", name: "High contrast" }],
    activeModeId: "dark",
    variables: [
      {
        id: "color-surface",
        name: "Surface",
        cssVar: "--color-surface",
        type: "color",
        scope: "color",
        values: { dark: "#111111", hc: "#111111" },
        repoValues: { dark: "#111111" },
      },
    ],
    repoVariableIds: ["color-surface"],
  };
  const repoDarkChanged: DesignVariableStore = {
    modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
    activeModeId: "light",
    variables: [
      {
        id: "color-surface",
        name: "Surface",
        cssVar: "--color-surface",
        type: "color",
        scope: "color",
        values: { light: "#FFFFFF", dark: "#222222" },
      },
    ],
  };
  const noLightSync1 = mergeRepoVariables(noLightCanvas, repoDarkChanged);
  assert.equal(
    noLightSync1.variables[0]!.values.hc,
    "#222222",
    "stand-in fallback prefers canvas-filtered repoValues when repo activeModeId is absent from canvas",
  );
  const repoDarkAndHc: DesignVariableStore = {
    modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }, { id: "hc", name: "High contrast" }],
    activeModeId: "light",
    variables: [
      {
        id: "color-surface",
        name: "Surface",
        cssVar: "--color-surface",
        type: "color",
        scope: "color",
        values: { light: "#FFFFFF", dark: "#222222", hc: "#000000" },
      },
    ],
  };
  const noLightSync2 = mergeRepoVariables(noLightSync1, repoDarkAndHc);
  assert.equal(
    noLightSync2.variables[0]!.values.hc,
    "#000000",
    "stand-in mode still adopts real repo token on next re-sync when repo activeModeId is absent from canvas",
  );

  // 3. Artboard height updated on Re-sync without clobbering user position, rename, edited artboards, or manual artboards.
  const shortTree: DesignNode = {
    id: "root-h1",
    type: "frame",
    name: "body",
    style: { width: 1440, height: 900, display: "flex", flexDirection: "column" },
    children: [{ id: "t1", type: "text", name: "Title", style: { fontSize: 28, foreground: "#111111" }, content: { text: "Short v1" } }],
  };
  const tallTree: DesignNode = {
    id: "root-h2",
    type: "frame",
    name: "body",
    style: { width: 1440, height: 2240, display: "flex", flexDirection: "column" },
    children: [{ id: "t1", type: "text", name: "Title", style: { fontSize: 28, foreground: "#111111" }, content: { text: "Tall v2" } }],
  };
  const shorterAgainTree: DesignNode = {
    id: "root-h3",
    type: "frame",
    name: "body",
    style: { width: 1440, height: 1120, display: "flex", flexDirection: "column" },
    children: [{ id: "t1", type: "text", name: "Title", style: { fontSize: 28, foreground: "#111111" }, content: { text: "Medium v3" } }],
  };
  const initialAbBuilt = buildCaptureArtboards(
    [{ path: "/", ok: true, jpegBase64: "AA", width: 1440, height: 900, tree: shortTree, losses: 0 }],
    buildCaptureReferences([{ path: "/", imageUrl: "https://cdn/s1.jpg", width: 1440, height: 900, contentHash: "s1" }], "https://acme.vercel.app"),
  );
  const movedCaptureAb: ArtboardItem = {
    ...initialAbBuilt.artboards[0]!,
    x: 720,
    y: 260,
    name: "Moved Home",
  };
  const manualAb: ArtboardItem = {
    ...movedCaptureAb,
    id: "artboard-manual-keep",
    name: "Manual Screen",
    x: 2600,
    y: 120,
    height: 950,
  };
  const heightCanvas = {
    ...createEmptyCanvas(),
    items: [...initialAbBuilt.references, movedCaptureAb, manualAb],
    variables: withRepoBaseline(fixtureAnalysis.variableStore),
  };
  const tallAbBuilt = buildCaptureArtboards(
    [{ path: "/", ok: true, jpegBase64: "BB", width: 1440, height: 900, tree: tallTree, losses: 0 }],
    buildCaptureReferences([{ path: "/", imageUrl: "https://cdn/s2.jpg", width: 1440, height: 900, contentHash: "s2" }], "https://acme.vercel.app"),
  );
  const tallerMerged = mergeResync(heightCanvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: tallAbBuilt.references,
    artboards: tallAbBuilt.artboards,
  });
  const tallerAb = tallerMerged.items.find((i) => i.id === movedCaptureAb.id) as ArtboardItem;
  assert.equal(tallerAb.height, 2240, "capture artboard height updates to match taller captured page");
  assert.deepEqual([tallerAb.x, tallerAb.y, tallerAb.width, tallerAb.name], [720, 260, 1440, "Moved Home"], "user position, width, and custom name preserved");
  assert.equal(tallerMerged.items.find((i) => i.id === manualAb.id), manualAb, "unrelated manual artboard untouched");

  // Undo restores both the previous tree and previous height in one step.
  const heightActions = resyncActions(heightCanvas, tallerMerged);
  let heightEditor = createInitialReducerState(heightCanvas);
  for (const action of heightActions) heightEditor = canvasReducer(heightEditor, action);
  assert.equal((heightEditor.items.find((i) => i.id === movedCaptureAb.id) as ArtboardItem).height, 2240, "reducer applies updated artboard height");
  heightEditor = canvasReducer(heightEditor, { type: "UNDO" });
  assert.equal((heightEditor.items.find((i) => i.id === movedCaptureAb.id) as ArtboardItem).height, 900, "single undo restores previous artboard height");

  // Shrinking height on a later re-sync also updates cleanly.
  const shorterAbBuilt = buildCaptureArtboards(
    [{ path: "/", ok: true, jpegBase64: "CC", width: 1440, height: 900, tree: shorterAgainTree, losses: 0 }],
    buildCaptureReferences([{ path: "/", imageUrl: "https://cdn/s3.jpg", width: 1440, height: 900, contentHash: "s3" }], "https://acme.vercel.app"),
  );
  const shorterMerged = mergeResync(tallerMerged, {
    variableStore: fixtureAnalysis.variableStore,
    captured: shorterAbBuilt.references,
    artboards: shorterAbBuilt.artboards,
  });
  assert.equal((shorterMerged.items.find((i) => i.id === movedCaptureAb.id) as ArtboardItem).height, 1120, "capture artboard height shrinks when page gets shorter");

  // Designer-edited capture artboard keeps its height and edits.
  const designerEditedAb = withUpdatedTree(movedCaptureAb, {
    ...shortTree,
    children: [{ id: "t1", type: "text", name: "Title", style: { fontSize: 28, foreground: "#111111" }, content: { text: "Designer edited" } }],
  }) as ArtboardItem;
  const editedHeightMerged = mergeResync(
    { ...heightCanvas, items: [...initialAbBuilt.references, designerEditedAb] },
    { variableStore: fixtureAnalysis.variableStore, captured: tallAbBuilt.references, artboards: tallAbBuilt.artboards },
  );
  assert.equal((editedHeightMerged.items.find((i) => i.id === movedCaptureAb.id) as ArtboardItem).height, 900, "designer-edited capture artboard height is not overwritten");

  // 4. RepoSyncChip renders actionable recovery buttons for all error classifications.
  assert.deepEqual(
    resolveResyncErrorActions({ message: RESYNC_SIGN_IN_MESSAGE, action: null }, { projectId: "proj-1" }),
    { signInHref: "/auth/login?next=%2Fcanvas%3Fproject%3Dproj-1", githubAction: null, canRetry: false, settingsHref: null },
  );
  assert.equal(
    resolveResyncErrorActions({ message: RESYNC_SIGN_IN_MESSAGE, action: null }, { projectId: "proj/1&a=b" }).signInHref,
    `/auth/login?next=${encodeURIComponent("/canvas?project=proj%2F1%26a%3Db")}`,
    "projectId is URI-encoded inside the /canvas?project= redirect target",
  );
  assert.deepEqual(
    resolveResyncErrorActions(repoInputError("not_found_signed_out"), { projectId: "proj-1", githubConfigured: true }),
    { signInHref: null, githubAction: { kind: "connect_github", label: "Connect GitHub" }, canRetry: true, settingsHref: "/settings" },
  );
  assert.deepEqual(
    resolveResyncErrorActions(repoInputError("no_access"), { projectId: "proj-1", githubConfigured: true }),
    { signInHref: null, githubAction: { kind: "adjust_access", label: "Adjust GitHub access" }, canRetry: true, settingsHref: "/settings" },
  );
  assert.deepEqual(
    resolveResyncErrorActions(repoInputError("no_access"), { projectId: "proj-1", githubConfigured: false }),
    { signInHref: null, githubAction: null, canRetry: true, settingsHref: "/settings" },
  );
  assert.deepEqual(
    resolveResyncErrorActions(repoInputError("rate_limited"), { projectId: "proj-1" }),
    { signInHref: null, githubAction: null, canRetry: true, settingsHref: null },
  );
  assert.deepEqual(
    resolveResyncErrorActions(repoInputError("too_large"), { projectId: "proj-1" }),
    { signInHref: null, githubAction: null, canRetry: false, settingsHref: null },
  );

  const renderPopover = (overrides: Partial<React.ComponentProps<typeof RepoSyncErrorPopover>>) =>
    renderToStaticMarkup(
      React.createElement(RepoSyncErrorPopover, {
        error: repoInputError("unknown"),
        projectId: "proj-42",
        githubConfigured: true,
        unavailable: false,
        connecting: false,
        connectNotice: null,
        connectError: null,
        onRetry: () => {},
        onConnectGithub: () => {},
        onDismiss: () => {},
        ...overrides,
      }),
    );

  const retryHtml = renderPopover({ error: repoInputError("rate_limited") });
  assert.match(retryHtml, /role="alert"/);
  assert.match(retryHtml, />Try again<\/button>/, "retryable error renders Try again button");
  assert.match(retryHtml, /aria-label="Dismiss re-sync error"/);
  assert.ok(!/\sdisabled(?==|>|\s)/.test(retryHtml), "no native disabled attribute on alert buttons");

  const connectHtml = renderPopover({ error: repoInputError("not_found_signed_out") });
  assert.match(connectHtml, />Connect GitHub<\/button>/, "connect_github error renders Connect GitHub button");
  assert.match(connectHtml, />Try again<\/button>/, "connect_github error also offers Try again");

  const adjustHtml = renderPopover({ error: repoInputError("no_access") });
  assert.match(adjustHtml, />Adjust GitHub access<\/button>/, "adjust_access error renders Adjust GitHub access button");
  assert.match(adjustHtml, />Try again<\/button>/);

  const connectingHtml = renderPopover({ error: repoInputError("no_access"), connecting: true, connectNotice: "GitHub authorization was cancelled." });
  assert.match(connectingHtml, />Connecting…<\/button>/, "connecting state labels the GitHub button");
  assert.match(connectingHtml, /aria-disabled="true"/);
  assert.match(connectingHtml, /GitHub authorization was cancelled\./);

  const unconfiguredHtml = renderPopover({ error: repoInputError("no_access"), githubConfigured: false });
  assert.doesNotMatch(unconfiguredHtml, /Adjust GitHub access/);
  assert.match(unconfiguredHtml, /href="\/settings"[^>]*>Settings<\/a>/, "unconfigured GitHub App surfaces Settings fallback link");
  assert.match(unconfiguredHtml, />Try again<\/button>/);

  const signInHtml = renderPopover({ error: { message: RESYNC_SIGN_IN_MESSAGE, action: null } });
  assert.match(signInHtml, /href="\/auth\/login\?next=%2Fcanvas%3Fproject%3Dproj-42"[^>]*>Sign in<\/a>/, "sign-in error renders Sign in link to /canvas?project=");
  assert.doesNotMatch(signInHtml, />Try again<\/button>/, "sign-in error never renders Try again");

  const chipSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/RepoSyncChip.tsx"), "utf8");
  assert.match(chipSrc, /useGithubConnect\(/, "RepoSyncChip wires useGithubConnect for GitHub error recovery");
  assert.match(chipSrc, /<RepoSyncErrorPopover\b/, "RepoSyncChip renders RepoSyncErrorPopover on error");
  assert.match(chipSrc, /const returnTo = `\/canvas\?project=\$\{encodeURIComponent\(project\.id\)\}`;/, "RepoSyncChip uses /canvas?project= for GitHub OAuth returnTo");
  assert.ok(!chipSrc.includes("/project/"), "RepoSyncChip does not reference non-existent /project/ route");
  assert.match(chipSrc, /if \(!githubStatus \|\| !githubStatus\.connected \|\| status\?\.status === "error"\)/, "RepoSyncChip refreshes GitHub status on retry when disconnected or recovering from an error");
  assert.match(chipSrc, /!fresh\?\.connected/, "RepoSyncChip skips auto-resync when GitHub remains disconnected after popup close");
  assert.ok(!chipSrc.includes("text-red-500"), "RepoSyncChip uses semantic destructive color token instead of hardcoded text-red-500");

  // Sibling-matching designer override on an absent mode (e.g. setting hc to dark's value) is preserved when repo ships hc.
  const siblingEditedHc = edited(sync2Unedited, "color-ring", "hc", "#222244");
  const sync3SiblingEdited = mergeRepoVariables(siblingEditedHc, repoWithRealHc);
  assert.equal(
    sync3SiblingEdited.variables.find((v) => v.id === "color-ring")!.values.hc,
    "#222244",
    "designer override matching another repo mode value is preserved when repo later adds that mode",
  );

  console.log("re-sync edge-case polish (Bug #26: public branch, stand-in variable modes, artboard height, RepoSyncChip actions): passed");
}

async function proveCaptureReferencePriorityAndResync() {
  const routes = ["/", "/pricing", "/about", "/docs", "/blog", "/settings"];
  // Simulate an existing pre-fix canvas: 6 ref-capture-* items with default weight and no referenceKind field.
  const existingCaptures: ReferenceItem[] = buildCaptureReferences(
    routes.map((p, i) => ({
      path: p,
      imageUrl: `https://cdn.convex.cloud/v1-cap-${i + 1}.jpg`,
      storageId: `st_v1_${i + 1}`,
      contentHash: `v1cap${i + 1}000000`,
      width: 1440,
      height: 900,
    })),
    "https://acme.vercel.app",
  ).map((ref) => {
    const legacy = { ...ref } as Record<string, unknown>;
    delete legacy.referenceKind;
    return legacy as ReferenceItem;
  });

  const inspirations: ReferenceItem[] = [1, 2, 3].map((n) => ({
    id: `ref-insp-${n}`,
    kind: "reference" as const,
    x: 100 * n,
    y: 540,
    width: 240,
    height: 180,
    zIndex: 10 + n,
    locked: false,
    imageUrl: `https://cdn.convex.cloud/insp-${n}.jpg`,
    title: `Inspiration ${n}`,
    source: "upload" as const,
    weight: "default" as const,
  }));

  const existingCanvas = createEmptyCanvas();
  existingCanvas.items = [...existingCaptures, ...inspirations];
  existingCanvas.variables = withRepoBaseline(fixtureAnalysis.variableStore);

  // 1. Existing canvas: all 3 inspirations reach MCP selector and engine perception ahead of the 6 captures.
  const mcpBefore = selectReferencesForAgent(existingCanvas.items);
  assert.deepEqual(
    mcpBefore.selected.map((r) => r.id),
    ["ref-insp-1", "ref-insp-2", "ref-insp-3", existingCaptures[0]!.id],
    "existing canvas: MCP selects all 3 inspirations plus 1 current screen",
  );

  const engineRefsBefore = engineReferencesFromItems(
    existingCanvas.items.filter((i): i is ReferenceItem => i.kind === "reference"),
  );
  const resolvedBefore = await resolveAssets.run({
    input: { projectId: "proj-onb", mode: "screen", target: "editor", prompt: "Redesign pricing", references: engineRefsBefore },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);
  const perceivedBefore: string[] = [];
  await analyzeReferences.run({
    input: { projectId: "proj-onb", mode: "screen", target: "editor", prompt: "Redesign pricing", references: engineRefsBefore },
    checkpoints: { resolveAssets: resolvedBefore },
    deps: {
      perceiveReference: async (ref: { id: string }) => {
        perceivedBefore.push(ref.id);
        return { assetId: ref.id, composition: null, qualities: [], measured: { grid: null, type: null }, mode: "unknown", confidence: 0.5 };
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);
  assert.deepEqual(
    perceivedBefore,
    ["ref-insp-1", "ref-insp-2", "ref-insp-3", existingCaptures[0]!.id, existingCaptures[1]!.id, existingCaptures[2]!.id],
    "existing canvas: engine perception sees all 3 inspirations first and keeps 3 captures as context",
  );

  // 2. Re-sync refreshes all 6 captures in place AND appends a 7th captured page (/billing),
  //    while preserving explicit designer choices (primary weight on /pricing, annotation on /blog).
  const editedCanvas: UnifiedCanvasState = {
    ...existingCanvas,
    items: existingCanvas.items.map((item) => {
      if (item.id === existingCaptures[1]!.id) return { ...item, weight: "primary" as const };
      if (item.id === existingCaptures[4]!.id) return { ...item, annotation: "Keep this card rhythm" };
      return item;
    }),
  };
  const refreshedCaptures = buildCaptureReferences(
    [...routes, "/billing"].map((p, i) => ({
      path: p,
      imageUrl: `https://cdn.convex.cloud/v2-cap-${i + 1}.jpg`,
      storageId: `st_v2_${i + 1}`,
      contentHash: `v2cap${i + 1}000000`,
      width: 1440,
      height: 900,
    })),
    "https://acme.vercel.app",
  );
  const resynced = mergeResync(editedCanvas, {
    variableStore: fixtureAnalysis.variableStore,
    captured: refreshedCaptures,
  });

  // Explicit choices survive re-sync, and all 3 inspirations still reach MCP & engine perception.
  const pricingAfter = resynced.items.find((i) => i.id === existingCaptures[1]!.id) as ReferenceItem;
  const blogAfter = resynced.items.find((i) => i.id === existingCaptures[4]!.id) as ReferenceItem;
  assert.equal(pricingAfter.weight, "primary", "re-sync preserves explicit primary weight on captured page");
  assert.equal(blogAfter.annotation, "Keep this card rhythm", "re-sync preserves annotation on captured page");
  assert.equal(pricingAfter.imageUrl, "https://cdn.convex.cloud/v2-cap-2.jpg", "re-sync refreshes capture image in place");

  const mcpAfterPromoted = selectReferencesForAgent(resynced.items);
  assert.deepEqual(
    mcpAfterPromoted.selected.map((r) => r.id),
    [existingCaptures[1]!.id, "ref-insp-1", "ref-insp-2", "ref-insp-3"],
    "after re-sync: explicit primary capture ranks first and all 3 inspirations remain selected",
  );

  // When /pricing returns to default weight, all 3 inspirations come first and annotated /blog fills the 4th context slot.
  const demotedItems = resynced.items.map((item) =>
    item.id === existingCaptures[1]!.id ? { ...item, weight: "default" as const } : item,
  );
  const mcpAfterDemoted = selectReferencesForAgent(demotedItems);
  assert.deepEqual(
    mcpAfterDemoted.selected.map((r) => r.id),
    ["ref-insp-1", "ref-insp-2", "ref-insp-3", existingCaptures[4]!.id],
    "after re-sync with default weights: all 3 inspirations come first and annotated capture fills the context slot",
  );

  const engineRefsAfter = engineReferencesFromItems(
    demotedItems.filter((i): i is ReferenceItem => i.kind === "reference"),
  );
  const resolvedAfter = await resolveAssets.run({
    input: { projectId: "proj-onb", mode: "screen", target: "editor", prompt: "Redesign pricing", references: engineRefsAfter },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);
  assert.deepEqual(
    resolvedAfter.assets.slice(0, 4).map((a) => a.id),
    ["ref-insp-1", "ref-insp-2", "ref-insp-3", existingCaptures[4]!.id],
    "after re-sync (including 7th new capture): engine still puts all 3 inspirations first",
  );

  console.log("capture reference priority on existing canvases and after re-sync: passed");
}

async function proveStep2NavigationDiscoveryAndResyncLayout() {
  // 1. Canonical site-relative path normalization (including GitHub Pages basePath and cross-origin denial).
  assert.equal(siteRelativePath("https://litt.md", "https://litt.md/"), "/");
  assert.equal(siteRelativePath("https://litt.md", "https://litt.md/depth/"), "/depth");
  assert.equal(siteRelativePath("https://litt.md", "https://litt.md/matte/components#buttons"), "/matte/components");
  assert.equal(siteRelativePath("https://litt.md", "https://litt.md/depth?from=flat"), "/depth");
  assert.equal(siteRelativePath("https://litt.md", "https://litt.md/depth?page=2", { rejectQueryParams: true }), null);
  assert.equal(siteRelativePath("https://litt.md", "https://other.example.com/depth"), null);
  assert.equal(siteRelativePath("https://litt.md", "mailto:hi@litt.md"), null);
  assert.equal(siteRelativePath("https://u.github.io/repo", "https://u.github.io/repo/"), "/");
  assert.equal(siteRelativePath("https://u.github.io/repo", "https://u.github.io/repo/about/"), "/about");
  assert.equal(siteRelativePath("https://u.github.io/repo", "https://u.github.io/other-repo/about"), null);

  // 2. Prioritized static candidate ranking puts "/" and core screens ahead of legal/auth/deep routes.
  const r = (p: string) => ({ path: p, filePath: `app${p === "/" ? "" : p}/page.tsx`, kind: "page" as const });
  const ranked = prioritizeCapturablePaths([
    r("/privacy"),
    r("/terms"),
    r("/blog/2026/launch/deep-post"),
    r("/login"),
    r("/pricing"),
    r("/"),
    r("/components"),
    r("/about"),
    r("/dashboard"),
  ]);
  assert.equal(ranked[0], "/", "homepage always ranks first");
  assert.ok(ranked.includes("/components") && ranked.includes("/pricing") && ranked.includes("/dashboard"), "core screens outrank legal/auth");
  assert.ok(!ranked.includes("/privacy") && !ranked.includes("/terms") && !ranked.includes("/login"), "utility routes pushed past top 6");

  const split = splitCaptureCandidates(Array.from({ length: 30 }, (_, i) => r(i === 15 ? "/" : `/page-${i}`)));
  assert.equal(split.paths[0], "/");
  assert.equal(split.paths.length, 6);
  assert.equal(split.fallbackPaths.length, MAX_FALLBACK_CAPTURE_PATHS);

  const manyRoutes = [r("/"), ...Array.from({ length: 66 }, (_, i) => r(`/page-${i}`)), r("/dashboard")];
  assert.deepEqual(splitCaptureCandidates(manyRoutes).paths.slice(0, 2), ["/", "/dashboard"],
    "rank high-value routes even when they occur past the first 64 candidates");

  // 3. Navigation link merging follows primary <nav> order, skips active/utility/external/captured, and handles overflow.
  const mergedQueue = mergeDiscoveredNavigationPaths({
    baseUrl: "https://litt.md",
    navLinks: [
      { href: "https://litt.md/", tier: "nav", label: "Home", order: 0, isActive: true },
      { href: "https://litt.md/depth", tier: "nav", label: "Depth", order: 1 },
      { href: "https://litt.md/matte", tier: "nav", label: "Matte", order: 2 },
      { href: "https://litt.md/matte/components", tier: "nav", label: "Components", order: 3 },
      { href: "https://litt.md/privacy", tier: "nav", label: "Privacy", order: 4 },
      { href: "https://external.example/docs", tier: "nav", label: "External", order: 5 },
      { href: "https://litt.md/paper", tier: "main", label: "Paper", order: 6 },
      { href: "https://litt.md/blog/2026/a-very-long-release-announcement-post-slug-here", tier: "main", label: "Post", order: 7 },
      { href: "https://litt.md/terms", tier: "footer", label: "Terms", order: 8 },
    ],
    staticPaths: ["/", "/systems", "/gloss"],
    visitedPaths: new Set(["/"]),
    capturedFinalPaths: new Set(["/"]),
    maxAdditional: 5,
  });
  assert.deepEqual(
    mergedQueue,
    ["/depth", "/matte", "/matte/components", "/paper", "/systems", "/gloss"],
    "primary nav comes first, then representative main links, then static fallbacks; utility/external/long-blog skipped",
  );

  // Overflow primary nav (> remaining slots) preserves overview/components links ahead of secondary marketing links.
  const overflowQueue = mergeDiscoveredNavigationPaths({
    baseUrl: "https://acme.app",
    navLinks: [
      { href: "https://acme.app/blog", tier: "nav", label: "Blog", order: 0 },
      { href: "https://acme.app/careers", tier: "nav", label: "Careers", order: 1 },
      { href: "https://acme.app/contact", tier: "nav", label: "Contact", order: 2 },
      { href: "https://acme.app/matte", tier: "nav", label: "Matte", order: 3 },
      { href: "https://acme.app/depth", tier: "nav", label: "Depth", order: 4 },
      { href: "https://acme.app/components", tier: "nav", label: "Components", order: 5 },
      { href: "https://acme.app/overview", tier: "nav", label: "Overview", order: 6 },
    ],
    staticPaths: ["/"],
    visitedPaths: new Set(["/"]),
    capturedFinalPaths: new Set(["/"]),
    maxAdditional: 5,
  });
  assert.deepEqual(
    overflowQueue.slice(0, 4),
    ["/components", "/overview", "/matte", "/depth"],
    "overflow nav promotes high-signal overview/components and product pages ahead of blog/careers/contact",
  );

  // 4. applyCapture reflects newly discovered SPA routes and canonical redirected paths cleanly.
  const spaState = applyPreviewUrl(
    applyAnalysis(initialSetupState(), { ...fixtureAnalysis, routes: [r("/")] }),
    "https://litt.md",
  );
  const spaCaptured = applyCapture(
    spaState,
    [
      { path: "/", ok: true, jpegBase64: "AAA", width: 1440, height: 900 },
      { path: "/depth", requestedPath: "/flat", ok: true, jpegBase64: "BBB", width: 1440, height: 900 },
      { path: "/matte/components", ok: true, jpegBase64: "CCC", width: 1440, height: 900 },
    ],
    spaState.pages.length,
  );
  assert.equal(spaCaptured.steps.capture.count, "3 of 3");
  assert.deepEqual(
    spaCaptured.pages.map((p) => [p.path, p.status]),
    [["/", "captured"], ["/depth", "captured"], ["/matte/components", "captured"]],
    "applyCapture appends discovered screens and updates total count",
  );

  // 5. Route validation rejects malformed discoverNavigation or invalid/oversized fallbackPaths.
  const PUBLIC_BASE = "https://93.184.216.34";
  const post = (body: unknown) =>
    capturePagesPOST(
      new NextRequest("http://localhost/api/projects/capture-pages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  assert.equal((await post({ baseUrl: PUBLIC_BASE, paths: ["/"], discoverNavigation: "yes" })).status, 400);
  assert.equal(
    (await post({ baseUrl: PUBLIC_BASE, paths: ["/"], fallbackPaths: Array.from({ length: MAX_FALLBACK_CAPTURE_PATHS + 1 }, (_, i) => `/p${i}`) })).status,
    400,
  );
  assert.equal((await post({ baseUrl: PUBLIC_BASE, paths: ["/"], fallbackPaths: ["//evil.com"] })).status, 400);

  // 6. Step 2 Re-sync layout fixes: partial legacy thumbnail upgrade (5 of 6) & Moodboard inspiration origin.
  const sixRefs = buildCaptureReferences(
    ["/", "/depth", "/matte", "/paper", "/gloss", "/matte/components"].map((p, idx) => ({
      path: p,
      imageUrl: `https://cdn.convex.cloud/screen-${idx}.jpg`,
      storageId: `st_${idx}`,
      contentHash: `hash${idx}hash${idx}hash${idx}`,
      width: 1440,
      height: 900,
    })),
    "https://litt.md",
  );
  const legacySix = sixRefs.map((ref, idx) => ({
    ...ref,
    x: 100 + idx * 200,
    y: 146,
    width: 180,
    height: 120,
    contentHash: `old${idx}old${idx}old${idx}`,
  }));
  const partialUpgrade = mergeResync(
    { ...createEmptyCanvas(), items: legacySix },
    { variableStore: fixtureAnalysis.variableStore, captured: sixRefs.slice(0, 5) },
  );
  assert.equal(partialUpgrade.items.length, 6);
  assert.deepEqual(
    partialUpgrade.items.map((item) => item.width),
    Array(6).fill(1440),
    "5 of 6 refreshed pages upgrades the untouched legacy row to 1440px screens without leaving 180px thumbnails",
  );
  // Zero overlapping bounding boxes in the upgraded 3x2 grid.
  for (let i = 0; i < partialUpgrade.items.length; i++) {
    for (let j = i + 1; j < partialUpgrade.items.length; j++) {
      const a = partialUpgrade.items[i]!;
      const b = partialUpgrade.items[j]!;
      const overlaps = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlaps, false, `upgraded screens ${a.id} and ${b.id} must not overlap`);
    }
  }
  // 0 of 6 refreshed keeps the legacy canvas completely untouched.
  const zeroUpgrade = mergeResync(
    { ...createEmptyCanvas(), items: legacySix },
    { variableStore: fixtureAnalysis.variableStore, captured: [] },
  );
  assert.deepEqual(zeroUpgrade.items.map((item) => item.width), Array(6).fill(180), "0 refreshed pages leaves legacy row untouched");

  // First screen on a canvas with Moodboard inspiration lands at the new import origin (x = 852).
  const moodInspiration: ReferenceItem = {
    ...legacySix[0]!,
    id: "inspiration-1",
    referenceKind: "inspiration",
  };
  const withInsp = mergeResync(
    { ...createEmptyCanvas(), items: [moodInspiration] },
    { variableStore: fixtureAnalysis.variableStore, captured: sixRefs.slice(0, 1) },
  );
  assert.deepEqual(withInsp.items[0], moodInspiration, "existing inspiration is untouched");
  assert.equal(withInsp.items[1]!.x, sixRefs[0]!.x, "first screen uses the new import origin right of the Moodboard");

  // Default image+design capture can yield a mix of screenshots with and without editable copies.
  const mixed = buildCaptureArtboards([{
    path: "/", ok: true, jpegBase64: "AAAA", width: 1440, height: 900, losses: 0,
    tree: { id: "root", type: "frame", name: "Page", style: { width: 1440, height: 900 }, children: [] },
  }], sixRefs);
  const paired = mergeResync(
    { ...createEmptyCanvas(), items: [moodInspiration] },
    { variableStore: fixtureAnalysis.variableStore, captured: mixed.references, artboards: mixed.artboards },
  );
  assert.deepEqual(paired.items[0], moodInspiration);
  assert.deepEqual(
    paired.items.filter(isCaptureReference).map(({ x, y }) => [x, y]),
    sixRefs.map(({ x, y }) => [x, y]),
    "the first screens keep their grid clear of the Moodboard even with an editable copy",
  );
  const copies = paired.items.filter(isCaptureArtboard);
  assert.equal(copies.length, 1);
  assert.ok(copies[0]!.x > Math.max(...sixRefs.map((ref) => ref.x + ref.width)));

  const designOnly = mergeResync(
    { ...createEmptyCanvas(), items: [moodInspiration] },
    { variableStore: fixtureAnalysis.variableStore, captured: [], artboards: mixed.artboards },
  );
  assert.ok(designOnly.items[1]!.x >= sixRefs[0]!.x, "an editable copy also clears the Moodboard if upload fails");

  console.log("step 2 nav discovery, redirect deduplication and re-sync layout fixes: passed");
}

async function proveStep3ScreenshotFirstAndPagesBrowser() {
  // 1. Default requestCapture sends mode: "image" (screenshot-first); opt-in overrides to "image+design".
  const sentBodies: Array<Record<string, unknown>> = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({ pages: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    const { requestCapture } = await import("../lib/repo/setup-requests");
    await requestCapture("https://litt.md", ["/"], new AbortController().signal, { discoverNavigation: true });
    await requestCapture("https://litt.md", ["/matte/components"], new AbortController().signal, {
      mode: "image+design",
      deadlineMs: 30_000,
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
  assert.equal(sentBodies[0]?.mode, "image", "default onboarding/re-sync capture is screenshot-first");
  assert.equal(sentBodies[0]?.discoverNavigation, true);
  assert.equal(sentBodies[1]?.mode, "image+design", "opt-in conversion explicitly requests image+design");
  assert.equal(sentBodies[1]?.deadlineMs, 30_000);

  // 2. Site base URL inference, plain-route validation, and Screen target resolution (including GitHub Pages subpaths).
  assert.equal(normalizeUserCapturePath("matte/components"), "/matte/components");
  assert.equal(normalizeUserCapturePath("matte/components#buttons"), null, "hash variants rejected before capture");
  assert.equal(normalizeUserCapturePath("/pricing?plan=pro"), null, "query variants rejected before capture");
  const queryCheck = validateUserCapturePath("/pricing?plan=pro");
  assert.ok(!queryCheck.ok && /query parameters/i.test(queryCheck.error), "query rejection explains unsupported variant");
  assert.equal(normalizeUserCapturePath("https://evil.com/x"), null);
  assert.equal(normalizeUserCapturePath("//evil.com/x"), null);

  const ghPagesScreen = buildCaptureReferences(
    [{ path: "/about", imageUrl: "https://cdn/about.jpg", contentHash: "aaa111222333", width: 1440, height: 900 }],
    "https://u.github.io/repo",
  )[0]!;
  assert.deepEqual(
    resolveCaptureTargetFromScreen(ghPagesScreen, null),
    { baseUrl: "https://u.github.io/repo", path: "/about" },
    "derives subpath baseUrl and route cleanly for older GitHub Pages projects",
  );
  assert.equal(
    inferSiteBaseUrl(null, [ghPagesScreen]),
    "https://u.github.io/repo",
    "falls back to existing captured screens when previewUrl was not persisted",
  );
  assert.equal(inferSiteBaseUrl("https://litt.md", []), "https://litt.md");

  // 3. On-demand single-page capture: adds new screen clear of Moodboard & existing items, refreshes existing in place.
  const moodInsp: ReferenceItem = {
    id: "insp-1",
    kind: "reference",
    x: 100,
    y: 146,
    width: 180,
    height: 120,
    zIndex: 1,
    locked: false,
    imageUrl: "https://example.com/insp.jpg",
    title: "Inspiration",
    source: "url",
    referenceKind: "inspiration",
  };
  let capturedMode: string | undefined;
  const added = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "matte/components",
    convex: null,
    convexProjectId: null,
    existingItems: [moodInsp],
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths, _sig, opts) => {
      capturedMode = opts?.mode ?? "image";
      return [{ path: paths[0]!, ok: true, jpegBase64: "AAAA", width: 1440, height: 900 }];
    },
    uploadCapturesImpl: async (pages, base) =>
      buildCaptureReferences(
        pages.filter((p): p is Extract<CapturedPage, { ok: true }> => p.ok).map((p) => ({
          path: p.path,
          imageUrl: `https://cdn${p.path}.jpg`,
          contentHash: "newhash123456",
          width: 1440,
          height: 900,
        })),
        base,
      ),
  });
  assert.ok(added.ok && added.placement.action === "add", "captures a new page onto the canvas");
  assert.equal(capturedMode, "image", "on-demand Pages browser capture is screenshot-first");
  assert.ok(added.placement.item.x >= 852, "new on-demand screen clears the Moodboard");
  assert.equal(added.placement.item.title, "/matte/components");

  // Capturing the same route again refreshes the existing Screen in place (no duplicate).
  const refreshed = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "/matte/components",
    convex: null,
    convexProjectId: null,
    existingItems: [moodInsp, added.placement.item],
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths) => [{ path: paths[0]!, ok: true, jpegBase64: "BBBB", width: 1440, height: 900 }],
    uploadCapturesImpl: async (pages, base) =>
      buildCaptureReferences(
        pages.filter((p): p is Extract<CapturedPage, { ok: true }> => p.ok).map((p) => ({
          path: p.path,
          imageUrl: `https://cdn${p.path}-v2.jpg`,
          contentHash: "v2hash123456",
          width: 1440,
          height: 900,
        })),
        base,
      ),
  });
  assert.ok(refreshed.ok && refreshed.placement.action === "update", "re-capturing an existing route refreshes in place");
  assert.equal(refreshed.placement.itemId, added.placement.item.id);
  assert.equal(refreshed.placement.changes.imageUrl, "https://cdn/matte/components-v2.jpg");

  // Invalid path & login wall surface clear user errors.
  const badPath = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "https://evil.com/steal",
    convex: null,
    convexProjectId: null,
    existingItems: [],
    signal: new AbortController().signal,
  });
  assert.ok(!badPath.ok && /starting with \//.test(badPath.error));
  const loginWall = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "/admin",
    convex: null,
    convexProjectId: null,
    existingItems: [],
    signal: new AbortController().signal,
    requestCaptureImpl: async () => [{ path: "/admin", ok: false, reason: "login_wall" }],
  });
  assert.ok(!loginWall.ok && /sign-in/i.test(loginWall.error));

  // 4. Opt-in Screen -> editable Design conversion requests image+design, avoids overlaps, and handles dense/non-convertible pages gracefully.
  const secondScreen = {
    ...added.placement.item,
    id: "ref-capture-2-next",
    x: added.placement.item.x + 1440 + 160,
    title: "/depth",
    sourceUrl: "https://litt.md/depth",
  };
  let convertMode: string | undefined;
  const converted = await convertScreenToEditableOnDemand({
    screen: added.placement.item,
    existingItems: [moodInsp, added.placement.item, secondScreen],
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths, _sig, opts) => {
      convertMode = opts?.mode;
      return [{
        path: paths[0]!,
        ok: true,
        jpegBase64: "AAAA",
        width: 1440,
        height: 900,
        losses: 0,
        tree: { id: "root", type: "frame", name: "Components", style: { width: 1440, height: 900 }, children: [] },
      }];
    },
  });
  assert.equal(convertMode, "image+design", "opt-in conversion explicitly uses image+design");
  assert.ok(converted.ok, "editable conversion returns a valid DesignNode artboard");
  assert.ok(
    converted.artboard.x >= secondScreen.x + secondScreen.width,
    "when another screen sits immediately to the right, converted artboard shifts cleanly past existing items without overlap",
  );
  assert.equal(
    findConvertedArtboardForScreen([moodInsp, added.placement.item, secondScreen, converted.artboard], added.placement.item)?.id,
    converted.artboard.id,
  );

  // Dense page that succeeds as a screenshot without a layer tree reports a calm, helpful message.
  const denseFail = await convertScreenToEditableOnDemand({
    screen: added.placement.item,
    existingItems: [moodInsp, added.placement.item],
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths) => [{
      path: paths[0]!,
      ok: true,
      jpegBase64: "AAAA",
      width: 1440,
      height: 900,
    }],
  });
  assert.ok(!denseFail.ok && /editable layers/i.test(denseFail.error));

  // 5. Late results after source removal, replacement, or project switch are discarded silently.
  let liveCanvasState: UnifiedCanvasState = { ...createEmptyCanvas(), items: [moodInsp, added.placement.item] };
  const removedMidFlight = await convertScreenToEditableOnDemand({
    screen: added.placement.item,
    existingItems: liveCanvasState.items,
    getLatestState: () => liveCanvasState,
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths) => {
      // Simulate the user deleting the source screen while conversion is in flight.
      liveCanvasState = { ...liveCanvasState, items: [moodInsp] };
      return [{
        path: paths[0]!,
        ok: true,
        jpegBase64: "AAAA",
        width: 1440,
        height: 900,
        losses: 0,
        tree: { id: "root", type: "frame", name: "Components", style: { width: 1440, height: 900 }, children: [] },
      }];
    },
  });
  assert.ok(!removedMidFlight.ok && removedMidFlight.stale === true, "late conversion after source removal is discarded as stale");

  let activeProject = "proj-a";
  const switchedMidFlight = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "/depth",
    convex: null,
    convexProjectId: null,
    existingItems: [moodInsp],
    getLatestState: () => ({ ...createEmptyCanvas(), items: [moodInsp] }),
    isStillCurrent: () => activeProject === "proj-a",
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths) => {
      activeProject = "proj-b";
      return [{ path: paths[0]!, ok: true, jpegBase64: "AAAA", width: 1440, height: 900 }];
    },
  });
  assert.ok(!switchedMidFlight.ok && switchedMidFlight.stale === true, "late capture after project change is discarded as stale");

  // 6. Full serialized canvas size guard includes variables/metadata, not just the items array.
  const bulkyVariables = {
    ...fixtureAnalysis.variableStore,
    variables: Array.from({ length: 1200 }, (_, i) => ({
      id: `v-${i}`,
      name: `Token ${i}`,
      cssVar: `--token-${i}`,
      type: "color" as const,
      scope: "color" as const,
      values: { light: "#112233", dark: "#ddeeff", extra: "x".repeat(650) },
    })),
  };
  const nearLimitCanvas: UnifiedCanvasState = { ...createEmptyCanvas(), items: [moodInsp], variables: bulkyVariables };
  assert.equal(
    fitsFullCanvasBudget(nearLimitCanvas, [moodInsp, added.placement.item]),
    false,
    "full-state size guard catches canvases near MAX_MERGED_CANVAS_BYTES when variables carry most bytes",
  );
  const overBudgetAdd = await capturePageOnDemand({
    baseUrl: "https://litt.md",
    path: "/depth",
    convex: null,
    convexProjectId: null,
    existingItems: nearLimitCanvas.items,
    getLatestState: () => nearLimitCanvas,
    signal: new AbortController().signal,
    requestCaptureImpl: async (_base, paths) => [{ path: paths[0]!, ok: true, jpegBase64: "AAAA", width: 1440, height: 900 }],
    uploadCapturesImpl: async (pages, base) =>
      buildCaptureReferences(
        pages.filter((p): p is Extract<CapturedPage, { ok: true }> => p.ok).map((p) => ({
          path: p.path,
          imageUrl: `https://cdn${p.path}.jpg`,
          contentHash: "bigbudget123",
          width: 1440,
          height: 900,
        })),
        base,
      ),
  });
  assert.ok(!overBudgetAdd.ok && /size limit/i.test(overBudgetAdd.error), "Add rejects when full canvas exceeds size limit");

  // 7. On-demand alias redirect (/old -> /pricing under /app) updates existing /pricing once without duplicating.
  const appPricing = buildCaptureReferences(
    [{ path: "/pricing", imageUrl: "https://cdn/pricing.jpg", contentHash: "oldpricing123", width: 1440, height: 900 }],
    "https://site.invalid/app",
  )[0]!;
  const aliasCapture = await capturePageOnDemand({
    baseUrl: "https://site.invalid/app",
    path: "/old",
    convex: null,
    convexProjectId: null,
    existingItems: [appPricing],
    signal: new AbortController().signal,
    requestCaptureImpl: async () => [{
      path: "/pricing",
      requestedPath: "/old",
      ok: true,
      jpegBase64: "AAAA",
      width: 1440,
      height: 900,
    }],
    uploadCapturesImpl: async (pages, base) =>
      buildCaptureReferences(
        pages.filter((p): p is Extract<CapturedPage, { ok: true }> => p.ok).map((p) => ({
          path: p.path,
          imageUrl: `https://cdn${p.path}-new.jpg`,
          contentHash: "newpricing456",
          width: 1440,
          height: 900,
        })),
        base,
      ),
  });
  assert.ok(aliasCapture.ok && aliasCapture.canonicalPath === "/pricing");
  assert.equal(aliasCapture.placement.action, "update", "canonicalized alias updates existing /pricing instead of duplicating");
  if (aliasCapture.placement.action === "update") {
    assert.equal(aliasCapture.placement.itemId, appPricing.id);
  }

  // The destination is known only after a redirect, and may change again during upload.
  for (const phase of ["capture", "upload"]) {
    for (const change of ["deleted", "replaced", "added", "retagged"]) {
      const initial = change === "added" ? [] : [appPricing];
      let items = initial;
      const update = () => {
        if (change === "deleted") items = [];
        else if (change === "retagged") items = [{ ...appPricing, referenceKind: "inspiration" }];
        else items = [{ ...appPricing, contentHash: "more-recent" }];
      };
      let uploaded = false;
      const late = await capturePageOnDemand({
        baseUrl: "https://site.invalid/app",
        path: "/old",
        convex: null,
        convexProjectId: null,
        existingItems: initial,
        getLatestState: () => ({ ...createEmptyCanvas(), items }),
        signal: new AbortController().signal,
        requestCaptureImpl: async () => {
          if (phase === "capture") update();
          return [{ path: "/pricing", requestedPath: "/old", ok: true, jpegBase64: "AAAA", width: 1440, height: 900 }];
        },
        uploadCapturesImpl: async () => {
          uploaded = true;
          if (phase === "upload") update();
          return [{ ...appPricing, imageUrl: "https://cdn/delayed.jpg" }];
        },
      });
      assert.ok(!late.ok && late.stale, `ignore a late alias response when the screen was ${change} during ${phase}`);
      assert.equal(uploaded, phase === "upload", "avoid uploading a stale screenshot");
    }
  }

  // 8. "Use in prompt" preserves existing non-empty drafts at caret or appended, including two components.
  const firstInsert = insertIntoPromptDraft("", "Use SaveButton (@/components/button)", null);
  assert.equal(firstInsert.value, "Use SaveButton (@/components/button) ");
  const draft = "Make the card 12px smaller but keep typography unchanged.";
  const appended = insertIntoPromptDraft(draft, "Use Card (@/components/card)", null);
  assert.ok(appended.value.includes(draft) && appended.value.includes("Use Card (@/components/card)"), "unfocused insert appends without discarding draft");
  const atCaret = insertIntoPromptDraft("Refine button press feel", "Use Button (@/ui/button)", { start: 6, end: 6 });
  assert.equal(atCaret.value, "Refine Use Button (@/ui/button) button press feel");
  assert.equal(atCaret.cursor, "Refine Use Button (@/ui/button)".length);

  // 9. Left panel Pages & Components browser, /api-docs preservation, and Create editable copy CTA wiring.
  const leftPanelSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/EditorLeftPanel.tsx"), "utf8");
  assert.match(leftPanelSrc, /RepoPages/, "EditorLeftPanel renders RepoPages");
  assert.match(leftPanelSrc, /RepoComponents/, "EditorLeftPanel renders RepoComponents");
  assert.match(leftPanelSrc, /hasPagesTab = routes\.length > 0 \|\| Boolean\(siteBaseUrl\)/, "Pages tab remains available for zero-route sites with a preview URL");
  const repoPagesSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/RepoPages.tsx"), "utf8");
  assert.match(repoPagesSrc, /listRepoPages\(routes\)/, "Pages shares the tested public route filter");
  const canvasRefSrc = readFileSync(path.join(ROOT, "app/canvas-v1/components/CanvasReference.tsx"), "utf8");
  assert.match(canvasRefSrc, /Create editable copy/, "CanvasReference exposes Create editable copy action");

  console.log("step 3 screenshot-first defaults, opt-in conversion and Pages & Components browser: passed");
}

proveDeployedSite()
  .then(proveCapturePages)
  .then(proveFolderAnalysis)
  .then(proveSetupProgress)
  .then(proveProjectPayload)
  .then(proveAnalyzeResponse)
  .then(proveInstalledPreview)
  .then(proveCaptureLimits)
  .then(proveResync)
  .then(proveFinalWave)
  .then(proveProgressView)
  .then(proveCodexAuditFixes)
  .then(proveLivePageDesign)
  .then(proveConnectInstructions)
  .then(proveRepoTokenParserHardening)
  .then(proveResyncEdgeCasePolish)
  .then(proveCaptureReferencePriorityAndResync)
  .then(proveStep2NavigationDiscoveryAndResyncLayout)
  .then(proveStep3ScreenshotFirstAndPagesBrowser)
  .then(
  () => console.log("onboarding proof: all checks passed"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
