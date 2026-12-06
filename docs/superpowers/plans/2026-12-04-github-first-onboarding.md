# GitHub-First Onboarding & Claude Everywhere Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A designer picks a GitHub repo once and lands on a canvas that already holds their tokens, pages and components, with Claude built in, and the same canvas opens inside Claude.

**Architecture:** Six PRs, one per mocked screen plus 2b (pages become editable artboards), each shippable alone and in this order. (1) The New Project modal becomes a single repo picker; the analysis result creates and opens the project with no extra step. (2) A progress view runs the existing analyzer, then screenshots the repo's deployed pages into reference items. (2b) Each deployed page also becomes an editable artboard, converted from what the browser drew. (3) A Claude panel in the editor runs a Messages API tool loop over the existing MCP tools, connected in-process. (4) Connect Agent becomes one MCP link with per-client one-liners. (5) The MCP App pane inside Claude frames the real `/embed/canvas` when the host allows it.

**Tech Stack:** Next.js App Router, Convex, `@anthropic-ai/sdk` ^0.78, `@modelcontextprotocol/sdk` ^1.29 (in-memory transport), Playwright 1.63 (existing render browser), offline `tsx` proof scripts with `node:assert/strict`.

**Spec:** The five-screen canvas "Studio OS — GitHub-first onboarding" (https://claude.ai/artifact/4a2syiBTfm5ziNhkXE6MAD): `Main` (pick repo), `Analyzing` (reading repo), `Canvas` (Claude panel), `Connect` (one link), `InClaude` (canvas inside Claude). Background: Neon's sophistication report and the 2026-12-04 review in this session (streamline; GitHub is the front door; Claude in-app both ways).

## Global Constraints

- GitHub access stays read-only. Permissions: `contents: read`, `metadata: read`, plus `deployments: read` (added in Task 4). `assertReadOnlyGithubPermissions` must keep rejecting any `write` or `admin` scope.
- Never read `.env*`, keys, `.git/`, `node_modules/` or binaries (the existing `repo-file-filter.ts` rules apply unchanged).
- No cloud builds: nothing runs `npm install` or starts the user's app. Page capture loads only an already-deployed public HTTPS URL.
- Model for the Claude panel: `claude-opus-5-5`, `thinking: {type: "adaptive", display: "updates"}`, `output_config: {effort: "medium"}`, `max_tokens: 64000`, streaming. Server-side fallbacks on: `betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"]`, `fallbacks: "default"`. No forced `tool_choice` (it returns a 400 on this model).
- MCP URL shown to users: `${origin}/api/mcp` (production `https://studio-os.io/api/mcp`). No token ever appears in a command we show in the editor.
- UI follows `CLAUDE.md` § Design System: accent `#4B57DB` only, `rounded-[2px|4px|6px]`, `.mono-kicker` headers, Geist UI / Bespoke Serif display only, semantic token classes inside `app/canvas-v1`, inputs `focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40`, no emoji, no new colors. Secondary text is `#6B6B6B`, never `#A0A0A0`, for text below 24px.
- Copy is fixed where the mock shows it: modal title "Start from your repo.", search placeholder "Search your repos, or paste any GitHub URL", row button "Start", footer links "Start blank" and "Upload a folder", panel header "Claude", connect heading "One link for every agent.", connect step 2 "Press Allow when Studio OS opens. No token to paste."
- Every `useSearchParams()` sits inside `<Suspense>`.
- Proofs run offline with mocked network and model calls. Each new proof is added to `scripts/run-all-proofs.ts`.
- Roles per `CLAUDE.md`: the orchestrator writes no code. Tasks 2, 7, 8, 12 and 13 touch shared contracts or hotspot files (`new-project-modal.tsx`, `mcp-tool-registry.ts`, `mcp-app-tools.ts`, `AgentConnectPanel.tsx`) and go to Opus implementers; the rest go to Sonnet. Every task gets an Opus reviewer.
- Each PR ends with `npm run verify` and `npm run proof:all` green.

## Review Focus

1. **Preview behind a login wall** (Vercel Deployment Protection, preview passwords). The capture lands on a sign-in page. Expected: the page is marked skipped and no login screenshot is saved. Pinned by `isLoginWall` tests in Task 5.
2. **Repo with several apps** (the `data-art` case: "6 apps · HTML pages"). Expected: after reading the tree, the user picks one app, and that app's `rootPath` drives the analysis. Pinned by `listAppRoots` tests in Task 1 and the app-choice state in Task 6.
3. **Private repo URL pasted while signed out of GitHub.** Public import gets a 404. Expected: "Connect GitHub to open private repos" with the connect button, not a generic error. Pinned by `repoInputError` tests in Task 1.
4. **`ANTHROPIC_API_KEY` unset on the server.** Expected: onboarding still works, the Claude panel shows "Claude isn't set up on this server", and nothing throws. Pinned by the 503 test in Task 9.
5. **Claude edits a node the designer is editing.** Expected: both edits survive through the existing agent write path (`canvas-write-rebase.ts`) and nothing is clobbered. Pinned by the routing assertion in Task 7 (panel tools use the same dispatch as external agents) and a manual check in Task 10.

---

## File Structure

```
lib/repo/
  repo-picker.ts          NEW  parse input, rank rows, app roots, error copy (pure)
  preview-url.ts          NEW  pick + fetch deployed URL from GitHub deployments (Task 4)
  capture-pages.ts        NEW  capturable paths, login-wall check, Playwright capture (Task 5)
  setup-steps.ts          NEW  progress checklist state machine (pure) (Task 6)
  create-project-from-analysis.ts  NEW  extracted from new-project-modal handleCreate (Task 2)
  github-app.ts           MOD  manifest adds deployments: read; repo summary gains language/pushedAt
components/new-project/
  RepoPicker.tsx          NEW  screen 1
  RepoSetupProgress.tsx   NEW  screen 2
components/new-project-modal.tsx  MOD  shell only: picker → progress → open; blank/folder as secondary views
app/api/projects/capture-pages/route.ts  NEW
app/(dashboard)/settings/GitHubConnectionSection.tsx  MOD  manifest creator removed
docs/deploy/github.md     NEW  operator setup (App manifest, OAuth fallback)
lib/claude-panel/
  inprocess-tools.ts      NEW  MCP client ↔ registry over in-memory transport (Task 7)
  run-turn.ts             NEW  Messages API tool loop (Task 8)
  welcome.ts              NEW  greeting + 3 suggested asks from repo snapshot (Task 10)
app/api/claude-panel/route.ts  NEW  SSE endpoint (Task 9)
app/canvas-v1/components/ClaudePanel.tsx  NEW  screen 3 (Task 10)
app/canvas-v1/components/MiniRail.tsx      MOD  "Claude" toggle
lib/agent/connect-instructions.ts  NEW  one-link instructions per client (Task 11)
app/canvas-v1/components/AgentConnectPanel.tsx  MOD  screen 4 (Task 12)
lib/agent/mcp-app-tools.ts, packages/mcp-app-canvas/src/CanvasStage.tsx  MOD  screen 5 (Task 13)
scripts/onboarding-proof.ts, scripts/claude-panel-proof.ts  NEW  proofs
```

---

## PR 1 — Start from your repo (screen 1)

### Task 1: Picker helpers

**Files:**
- Create: `lib/repo/repo-picker.ts`
- Modify: `lib/repo/github-app.ts` (`GithubRepoSummary` gains `language: string | null` and `pushedAt: string | null` if absent; fill from the GitHub API's `language` and `pushed_at` in `listInstallationRepos` and `listOAuthUserRepos`)
- Test: `scripts/onboarding-proof.ts` (new), `package.json` script `proof:onboarding`, entry in `scripts/run-all-proofs.ts`

**Interfaces:**
- Produces:
  - `type RepoQuery = { kind: "url"; fullName: string } | { kind: "search"; term: string }`
  - `parseRepoQuery(input: string): RepoQuery`: uses `parsePublicGithubRepo`; anything it rejects is a search term (trimmed, lower-cased)
  - `type PickerRepo = GithubRepoSummary & { meta: string; looksLikeYourApp: boolean }`
  - `rankReposForPicker(repos: GithubRepoSummary[], opts: { term?: string; hintRepoKey?: string | null; now: number }): PickerRepo[]`
  - `listAppRoots(treePaths: string[]): string[]`
  - `type RepoInputErrorCode = "not_found_signed_out" | "not_found" | "rate_limited" | "too_large" | "unknown"`
  - `repoInputError(code: RepoInputErrorCode): { message: string; action: "connect_github" | "adjust_access" | "retry" | null }`

- [ ] **Step 1: Write the failing tests** in `scripts/onboarding-proof.ts`

```ts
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

assert.deepEqual(listAppRoots(["package.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.mjs", "apps/docs/package.json", "apps/docs/vite.config.ts", "packages/ui/package.json"]), ["", "apps/docs", "apps/web"]);
assert.deepEqual(listAppRoots(["package.json", "src/index.ts"]), [""]);

assert.equal(repoInputError("not_found_signed_out").action, "connect_github");
assert.match(repoInputError("not_found_signed_out").message, /Connect GitHub to open private repos/);
```

- [ ] **Step 2: Run** `npm run proof:onboarding`. Expected: FAIL, `repo-picker` module not found.
- [ ] **Step 3: Implement `lib/repo/repo-picker.ts`.**
  - `looksLikeYourApp` is true for at most one row: the row whose `normalizeRepoKey(fullName)` equals `hintRepoKey`. With no hint, it goes to the most recently pushed TypeScript/JavaScript repo pushed within 7 days. Otherwise no row gets it.
  - Rank order: the flagged row first, then by `pushedAt` descending.
  - `meta`: `${language ?? "Repo"} · pushed ${today|yesterday|N days ago}`.
  - `listAppRoots` returns `""` for the root when it qualifies. A directory qualifies when it has a `package.json` plus a `next.config.*`, `vite.config.*`, `astro.config.*` or `index.html`, or when it is the root and has a `package.json`. Sort the result.
- [ ] **Step 4: Run** `npm run proof:onboarding`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(onboarding): repo picker helpers`.

### Task 2: One-screen New Project modal

**Files:**
- Create: `components/new-project/RepoPicker.tsx`, `lib/repo/create-project-from-analysis.ts`
- Modify: `components/new-project-modal.tsx` (2,010 lines today; target under 600), `app/(dashboard)/home/home-client.tsx`

**Interfaces:**
- Consumes: Task 1 helpers; existing `POST /api/projects/analyze-repo` (`mode: "github" | "github-public" | "folder"`); `RepoAnalysisResult`.
- Produces:
  - `createProjectFromAnalysis(analysis: RepoAnalysisResult, opts: { name?: string; references?: ReferenceItem[] }): Promise<{ projectId: string }>`. This is today's `handleCreate` body: `saveProject`, `createEmptyCanvas()` with `variables = analysis.variableStore`, references appended as items, `saveUnifiedCanvas`, `saveProjectRepoBootstrap`. It does not navigate.
  - `type NewProjectSource` keeps `"blank" | "github" | "folder"`, but `"github"` is the default and no tab UI exists.
  - `<RepoPicker onPick={(target: { kind: "installed"; repo: PickerRepo } | { kind: "public"; fullName: string }) => void} onStartBlank={() => void} onUploadFolder={() => void} />`

- [ ] **Step 1: Write the failing proof check.** In `scripts/onboarding-proof.ts`, read `components/new-project-modal.tsx` and assert it has no `role="tablist"`, no `"From GitHub"` label, and contains `"Start from your repo."`. Assert `lib/repo/create-project-from-analysis.ts` exports `createProjectFromAnalysis`.
- [ ] **Step 2: Run** `npm run proof:onboarding`. Expected: FAIL on the tablist assertion.
- [ ] **Step 3: Build `RepoPicker.tsx` to the `Main` artboard.**
  - Layout: account switcher + search in one 48px field, then the rows (40px icon, name, lock for private, "Looks like your app" chip, meta line, "Start" button), then the footer ("Missing a repo? Adjust GitHub access →" on the left, "Start blank · Upload a folder" on the right).
  - Signed out of GitHub: the list area shows one "Continue with GitHub (read-only)" button (existing popup flow) with the line "Read-only: Studio OS never writes to your repository." Pasting a public URL still works.
  - `hintRepoKey` comes from a `?repo=` query on `/home` (IDE and agent deep links already know the git remote).
  - Enter on a URL query picks it. Arrow keys move the row focus. Enter on a focused row starts it.
- [ ] **Step 4: Reduce `new-project-modal.tsx` to a shell.**
  - Views: `"pick" | "setup" | "blank" | "folder"`. The default is `"pick"`.
  - Delete the source tabs, the duplicated public-import bars and the analysis-preview Create step. Blank and folder keep their existing forms but are reached only from the footer links, each with a "← Back to repos" link.
  - Folder upload goes straight to the `"setup"` view after filtering, like a repo.
  - Until Task 6 lands, `"setup"` shows the existing analysis preview and calls `createProjectFromAnalysis` automatically on success, then `router.push(`/canvas?project=${id}`)`.
- [ ] **Step 5: Update `/home`.** The empty state shows one card, "Start from a repo", which opens the modal. Remove the separate "Upload Folder" card; upload is reachable from the picker footer.
- [ ] **Step 6: Run** `npm run proof:onboarding && npm run proof:connect-repo && npm run typecheck`. Expected: PASS. Fix `connect-repo-proof` string assertions that pinned removed UI copy by switching them to the new copy; do not delete assertions about security.
- [ ] **Step 7: Manual check** (`npm run dev`, `STUDIO_OS_DEV_AUTH_BYPASS=true`). Open the modal from `/home`: no tabs; paste `vercel/next.js`, press Enter, and the canvas opens with no Create click. "Start blank" still creates a blank project.
- [ ] **Step 8: Commit** `feat(onboarding): one-screen repo picker replaces source tabs`.

### Task 3: Move operator setup out of Settings

**Files:**
- Modify: `app/(dashboard)/settings/GitHubConnectionSection.tsx`
- Create: `docs/deploy/github.md`

- [ ] **Step 1: Write the failing proof check.** Assert `GitHubConnectionSection.tsx` does not reference `buildGithubAppManifest` or `/api/auth/github/manifest-callback`, and that `docs/deploy/github.md` mentions `GITHUB_APP_ID`.
- [ ] **Step 2: Run** the proof. Expected: FAIL.
- [ ] **Step 3: Implement.** Settings shows only the connected account, its repos count, "Re-sync" per linked project, and "Disconnect". The manifest route stays; `docs/deploy/github.md` explains the App manifest flow (link to `/api/auth/github/install?manifest=1` or whatever the route expects; read it) with the env var names copied from `getGithubAppConfig`. (The OAuth fallback is deleted in Task 3b; do not document it.)
- [ ] **Step 4: Run** `npm run proof:onboarding`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(settings): GitHub section shows connection only; operator setup moves to docs`.

### Task 3b: Delete the 2-variable OAuth mode (owner decision, 2026-12-05)

The owner chose one way to connect: the GitHub App. `GithubAuthMode` becomes `"github-app" | "none"`.

**Files:**
- Modify: `lib/repo/github-app.ts`, `app/api/auth/github/install/route.ts`, `app/api/auth/github/callback/route.ts`, `app/api/integrations/github/repos/route.ts`, `app/api/integrations/github/status/route.ts`, `app/api/projects/analyze-repo/route.ts`, `components/new-project-modal.tsx` (only the `github-oauth` branches), `app/(dashboard)/settings/GitHubConnectionSection.tsx`, `scripts/connect-repo-proof.ts`, `docs/deploy/github.md`
- Convex: remove functions that only served OAuth-mode user tokens. If removing a table or field needs a data migration, leave the schema and note it in the report instead.

- [ ] **Step 1: Write the failing proof check.** In `scripts/onboarding-proof.ts`, assert that no file under `app/`, `lib/`, `components/` or `convex/` contains `"github-oauth"`, `getGithubOAuthConfig`, `listOAuthUserRepos` or `GITHUB_OAUTH_CLIENT_ID`.
- [ ] **Step 2: Run** `npm run proof:onboarding`. Expected: FAIL.
- [ ] **Step 3: Delete the mode.** `getGithubAuthMode()` returns `"github-app"` when the App is configured, else `"none"`. Keep what the GitHub App itself uses: App user-to-server code exchange, state signing, installation tokens. A shared helper whose only non-App caller goes away is renamed to its App meaning, not kept as a wrapper. `docs/deploy/github.md` drops the OAuth fallback section. `connect-repo-proof` keeps every security assertion (read-only scopes, state verification, file filter); it drops only assertions that existed for the OAuth mode.
- [ ] **Step 4: Run** `npm run proof:onboarding && npm run proof:connect-repo && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(github): delete the OAuth-app mode; the GitHub App is the one way in`.

**PR 1 gate:** `npm run verify && npm run proof:all`. Open a draft PR.

---

## PR 2 — Reading your repo (screen 2)

### Task 4: Find the deployed site

**Files:**
- Create: `lib/repo/preview-url.ts`
- Modify: `lib/repo/github-app.ts` (manifest `default_permissions.deployments = "read"`)
- Test: `scripts/onboarding-proof.ts`

**Interfaces:**
- Produces:
  - `type GithubDeploymentWithStatus = { environment: string; createdAt: string; state: string | null; environmentUrl: string | null }`
  - `pickPreviewUrl(deployments: GithubDeploymentWithStatus[], homepage: string | null): string | null`
  - `fetchRepoPreviewUrl(input: { fullName: string; token: string | null; fetchImpl?: typeof fetch }): Promise<string | null>`

- [ ] **Step 1: Write the failing tests.**

```ts
const d = (environment: string, createdAt: string, state: string, environmentUrl: string | null) => ({ environment, createdAt, state, environmentUrl });
assert.equal(pickPreviewUrl([d("Preview", "2026-12-04", "success", "https://p.vercel.app"), d("Production", "2026-12-01", "success", "https://site.com")], null), "https://site.com");
assert.equal(pickPreviewUrl([d("Preview", "2026-12-01", "success", "https://old.vercel.app"), d("Preview", "2026-12-04", "success", "https://new.vercel.app")], null), "https://new.vercel.app");
assert.equal(pickPreviewUrl([d("Production", "2026-12-04", "failure", "https://bad.com")], "https://home.com"), "https://home.com");
assert.equal(pickPreviewUrl([], "http://insecure.com"), null);
assert.equal(pickPreviewUrl([], "https://localhost:3000"), null);
assert.doesNotThrow(() => assertReadOnlyGithubPermissions({ contents: "read", metadata: "read", deployments: "read" }));
assert.throws(() => assertReadOnlyGithubPermissions({ contents: "read", metadata: "read", deployments: "write" }));
```

- [ ] **Step 2: Run** the proof. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `pickPreviewUrl` order: the newest `Production` (case-insensitive) with state `success`, then the newest `Preview` with `success`, then `homepage`. Every candidate must pass `isPublicHttpsUrl` from `lib/security/public-address`.
  - `fetchRepoPreviewUrl` makes two calls: `GET /repos/{o}/{r}/deployments?per_page=10`, then for each deployment `GET .../statuses?per_page=1`, and reads `homepage` from `GET /repos/{o}/{r}`. Send the token as a bearer when present; with no token, call unauthenticated (works for public repos). Return `null` on any non-2xx, including 403 from installs that predate the new permission.
- [ ] **Step 4: Run** the proof. Expected: PASS.
- [ ] **Step 5: Commit** `feat(repo): find a repo's deployed site from GitHub deployments`.

### Task 5: Capture pages

**Files:**
- Create: `lib/repo/capture-pages.ts`, `app/api/projects/capture-pages/route.ts`
- Test: `scripts/onboarding-proof.ts`

**Interfaces:**
- Consumes: `RepoRouteSummary`; `launchRenderBrowser`, `lockDownPage(page, "public-assets")` from `lib/render/browser.ts`; `lib/security/api-guard.ts`; `rateLimitBuckets`.
- Produces:
  - `capturablePaths(routes: RepoRouteSummary[], limit?: number): string[]` (default limit 6)
  - `isLoginWall(input: { status: number; requestedUrl: string; finalUrl: string; title: string }): boolean`
  - `type CapturedPage = { path: string; ok: true; jpegBase64: string; width: 1440; height: 900 } | { path: string; ok: false; reason: "login_wall" | "http_error" | "timeout" }`
  - `POST /api/projects/capture-pages` body `{ baseUrl: string; paths: string[] }` returns `{ pages: CapturedPage[] }`; 400 if `baseUrl` fails `isPublicHttpsUrl`, if `paths.length > 6`, or if any path does not start with `/`.

- [ ] **Step 1: Write the failing tests.**

```ts
const r = (path: string) => ({ path, filePath: "", kind: "page" });
assert.deepEqual(capturablePaths([r("/"), r("/pricing"), r("/share/[id]"), r("/api/health"), r("/(marketing)/about"), r("/[...slug]")]), ["/", "/pricing", "/about"]);
assert.equal(capturablePaths(Array.from({ length: 10 }, (_, i) => r(`/p${i}`))).length, 6);
assert.equal(isLoginWall({ status: 401, requestedUrl: "https://a.vercel.app/", finalUrl: "https://a.vercel.app/", title: "" }), true);
assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.vercel.app/", finalUrl: "https://vercel.com/login?next=x", title: "Login – Vercel" }), true);
assert.equal(isLoginWall({ status: 200, requestedUrl: "https://a.com/", finalUrl: "https://a.com/", title: "Pricing" }), false);
```

Add a route test that calls the exported `POST` with `baseUrl: "http://10.0.0.1"` and expects 400, using the request-construction pattern from `scripts/connect-repo-proof.ts`.

- [ ] **Step 2: Run** the proof. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `capturablePaths` drops dynamic segments (`[`), `/api`, and strips route groups `(x)/`, deduplicating after.
  - `isLoginWall` is true for status 401/403, or when the final host differs from the requested host and the final path contains `login`, `signin` or `sso`.
  - Capture uses one browser for all paths, sequentially: viewport 1440×900, `goto` with `waitUntil: "networkidle"` and a 8000 ms cap, then a top-fold JPEG at quality 80. Close the browser in `finally`.
  - The route is `runtime = "nodejs"` and `maxDuration = 60`.
- [ ] **Step 4: Run** the proof. Expected: PASS.
- [ ] **Step 5: Commit** `feat(repo): capture deployed pages for onboarding`.

### Task 6: Progress view and auto-open

**Files:**
- Create: `lib/repo/setup-steps.ts`, `components/new-project/RepoSetupProgress.tsx`
- Modify: `components/new-project-modal.tsx` (the `"setup"` view), `app/api/projects/analyze-repo/route.ts` (adds `previewUrl: string | null` and `treePaths` app roots to the response)
- Test: `scripts/onboarding-proof.ts`

**Interfaces:**
- Consumes: Tasks 2, 4, 5; `uploadCanvasImage(blob, transport)` from `lib/canvas/reference-upload.ts`.
- Produces:
  - `type SetupStepId = "read" | "tokens" | "pages" | "components" | "capture" | "taste"`
  - `type SetupStepStatus = "todo" | "active" | "done" | "skipped"`
  - `type SetupState = { steps: Record<SetupStepId, { status: SetupStepStatus; count?: string }>; appRoots: string[] | null; previewUrl: string | null }`
  - `initialSetupState(): SetupState`
  - `applyAnalysis(state: SetupState, analysis: RepoAnalysisResult): SetupState`
  - `applyCapture(state: SetupState, pages: CapturedPage[], total: number): SetupState`
  - `stepLabel(id: SetupStepId): string`: "Reading your code", "Colors, type and spacing", "Finding your pages", "Indexing components", "Capturing pages", "Building your taste profile"

- [ ] **Step 1: Write the failing tests.**

```ts
let s = applyAnalysis(initialSetupState(), fixtureAnalysis); // reuse an analysis fixture from connect-repo-proof
assert.equal(s.steps.read.status, "done");
assert.equal(s.steps.tokens.count, `${Object.keys(fixtureAnalysis.variableStore.tokens ?? {}).length} tokens`);
assert.equal(s.steps.pages.count, `${fixtureAnalysis.routes.length} pages`);
assert.equal(s.steps.capture.status, "active");
s = applyCapture(s, [{ path: "/", ok: true } as never, { path: "/x", ok: false, reason: "login_wall" }], 2);
assert.equal(s.steps.capture.status, "done");
assert.equal(s.steps.capture.count, "1 of 2");
assert.equal(applyCapture(applyAnalysis(initialSetupState(), fixtureAnalysis), [], 0).steps.capture.status, "skipped");
```

Check the variable store's real token field name before writing the `tokens` assertion.

- [ ] **Step 2: Run** the proof. Expected: FAIL.
- [ ] **Step 3: Implement `setup-steps.ts`** (pure reducers only).
- [ ] **Step 4: Build `RepoSetupProgress.tsx` to the `Analyzing` artboard.**
  - Left column: "litterthanlit/studio-os · main" kicker, title "Reading <repo>", an "About N s left" line, a thin accent progress bar, the checklist with counts, and a "While you wait, connect Claude" card that opens the Task 12 panel in a sheet (until PR 4 it opens the current panel).
  - Right column: stack chips, light/dark swatches from `analysis.variableStore`, fonts, and page thumbnails as they arrive.
  - Steps for reduced motion: the active spinner does not rotate under `prefers-reduced-motion`.
  - Flow: if the repo tree yields more than one app root (`listAppRoots`), show "Which app?" as a list before anything else and pass the chosen `rootPath` to analyze. Then analyze, then `fetchRepoPreviewUrl` (server side, inside `analyze-repo` so the token never reaches the client; add `previewUrl` to the response), then capture `capturablePaths(analysis.routes)`, then `createProjectFromAnalysis` with one `ReferenceItem` per captured page (`source: "url"`, `sourceUrl`, `title: path`, `weight: "default"`, laid out in a row left of the first artboard), then open the canvas.
  - Open the canvas when capture finishes or after 25 s, whichever comes first; pages still pending are marked skipped.
  - With no `previewUrl`, the capture row reads "No deployed site found" and is skipped.
- [ ] **Step 5: Run** `npm run proof:onboarding && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Manual check.** A public repo with a Vercel production deployment shows thumbnails and opens a canvas with those references. A repo with none opens with no references and no error.
- [ ] **Step 7: Commit** `feat(onboarding): reading-your-repo progress view with page capture`.

### Task 6c: Re-sync (owner decision 2)

Re-sync re-reads the repo and retakes the page captures, so a linked project never goes stale.

**Files:**
- Create: `lib/repo/resync-project.ts`
- Modify: the canvas repo chip (the "litterthanlit/studio-os · main · synced N min ago" pill in `MiniRail.tsx`, or the nearest existing linked-repo indicator) and `app/(dashboard)/settings/GitHubConnectionSection.tsx` (one "Re-sync" per linked project)
- Test: `scripts/onboarding-proof.ts`

**Interfaces:**
- Consumes: the project's stored repo link and bootstrap (`linkedRepo`, `saveProjectRepoBootstrap`), Task 4 (`previewUrl` from analyze-repo), Task 5 (`capturablePaths`, capture route), Task 6 (`applyAnalysis`, `applyCapture`).
- Produces: `mergeResync(canvas: UnifiedCanvasState, input: { variableStore; captured: CapturedPage-derived references }): UnifiedCanvasState` (pure) and `resyncProject(projectId): Promise<void>`.

- [ ] **Step 1: Write the failing tests** for `mergeResync`: a capture reference for a path that already has one is replaced in place (same position, new image, same id); a new path is appended in the capture row; references the user added by hand are never touched; artboards and user edits are never touched; `variables` come from the new analysis but keep any token the user edited (user override wins).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `mergeResync` is pure. `resyncProject` reruns analyze (same rootPath as the original), capture, then saves through the same path `createProjectFromAnalysis` uses, behind `PUSH_HISTORY` so it can be undone. The chip shows "Re-syncing…" then "synced just now"; failures show the same error copy as onboarding.
- [ ] **Step 4: Run** `npm run proof:onboarding && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(repo): re-sync re-reads the repo and retakes page captures`.

(Task 6b, PR 2b, extends `mergeResync` to refresh the page artboards it created.)

**PR 2 gate:** `npm run verify && npm run proof:all`. Open a draft PR.

---

## PR 2b — Your pages become editable artboards

Why: screenshots fill the canvas with pictures, and a designer opening litt.md still has nothing to edit. Dessn opens on real, editable pages. We load the deployed page in the locked-down render browser and convert what the browser actually drew (computed styles), so Tailwind, external CSS and CSS variables need no parsing of their own. The screenshot from Task 5 stays on the canvas as the "original", next to its artboard, so the designer can compare.

### Task 6b: Live page → DesignNode

**Files:**
- Create: `lib/import/live-page.ts`
- Modify: `lib/import/html-to-design.ts` (limits and the `svg` / form-field drops), `lib/repo/capture-pages.ts`, `app/api/projects/capture-pages/route.ts`, `components/new-project/RepoSetupProgress.tsx`, `lib/repo/create-project-from-analysis.ts`
- Test: `scripts/onboarding-proof.ts` (Chromium; register the proof in the chromium-smoke list the way `proof:render-fonts` is)

**Interfaces:**
- Consumes: `extractDesignTree`, `evaluateAtRoot`, `validateImportedTree` from `lib/import/*`; Task 5 capture loop.
- Produces:
  - `LIVE_PAGE_LIMITS = { maxElements: 6000, maxDepth: 60 }`, passed into `extractDesignTree` as an optional second argument; the existing `import_html` tool keeps today's limits (1500 / 40)
  - `capturePageAsDesign(page: Page, opts?: { rootSelector?: string }): Promise<{ ok: true; tree: DesignNode; losses: ImportLoss[] } | { ok: false; reason: string }>`
  - `CapturedPage` (Task 5) gains `tree?: DesignNode` and `losses?: number` on `ok: true`
  - `POST /api/projects/capture-pages` body gains `mode: "image" | "image+design"` (default `"image+design"`)

- [ ] **Step 1: Write the failing tests.** Load a fixture with `page.setContent` (no network): compiled Tailwind-style utility CSS in a `<style>` block, CSS variables on `:root`, a header with an inline `<svg>` logo, a `<form>` with `<input>` and `<button>`, an absolutely positioned badge, and 30 repeated cards.

```ts
const res = await capturePageAsDesign(page);
assert.equal(res.ok, true);
const types = collectNodeTypes(res.tree); // small helper in the proof
assert.ok(types.has("svg"), "inline svg survives as an svg node");
assert.ok(types.has("input"), "inputs survive as input nodes");
assert.ok(findNode(res.tree, (n) => n.style?.position === "absolute"), "absolute badge kept");
assert.equal(validateImportedTree(res.tree).ok, true);
assert.ok(countNodes(res.tree) > 1500 / 10, "repeated cards all present");
// limits stay strict for import_html
assert.match((await importHtml({ html: bigFixtureHtml(1600) })).reason ?? "", /too many elements/);
```

- [ ] **Step 2: Run** the proof. Expected: FAIL (svg dropped, limits too low).
- [ ] **Step 3: Implement.**
  - `extractDesignTree(rootSelector, limits?)`: an inline `<svg>` becomes an `svg` node holding its sanitized markup (reuse the SVG sanitizer the canvas already uses for `svg` nodes; strip scripts, event handlers, `foreignObject` and external `href`s). `<input>`, `<textarea>` and `<select>` become `input` nodes with placeholder or value as content.
  - `capturePageAsDesign` runs after the screenshot on the same page, at the same 1440 px viewport, with root `body`.
  - Failure is never fatal: the page keeps its screenshot reference and the artboard is skipped.
- [ ] **Step 4: Put pages on the canvas.** For each page with a `tree`, `createProjectFromAnalysis` adds a desktop artboard (1440 wide, named by route, e.g. `/pricing`), built the way `createInitialArtboards` in `lib/canvas/compose.ts` builds one, with the tree written through `withUpdatedTree`. Its screenshot reference sits directly left of it. The checklist row reads "Turning pages into designs · 4 of 6".
- [ ] **Step 5: Run** the proof and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Manual check** with litt.md's deployed site. The canvas opens with one editable artboard per page next to its screenshot. Text is selectable and editable, colors read from the inspector, and nothing is uneditable or blank where the screenshot shows content. Note each visible gap in the PR description.
- [ ] **Step 7: Commit** `feat(onboarding): deployed pages become editable artboards`.

**PR 2b gate:** `npm run verify && npm run proof:all`. Open a draft PR. Known limit to state in the PR: pages behind sign-in (dashboards) stay screenshot-only until a later "capture from localhost" step.

---

## PR 3 — Claude in the canvas (screen 3)

Decision: the panel runs its own loop on the Messages API rather than on Managed Agents. Its tools are this app's Convex-backed canvas operations, run with the designer's session, and the project already runs its model loops on the Messages API (`lib/engine`).

### Task 7: In-process MCP tools

**Files:**
- Create: `lib/claude-panel/inprocess-tools.ts`
- Test: `scripts/claude-panel-proof.ts` (new), `proof:claude-panel` script, `run-all-proofs.ts` entry

**Interfaces:**
- Consumes: `registerStudioOsMcpTools(server, resolveContext)`, `createInProcessMcpDispatch` (`lib/agent/mcp-inprocess-dispatch.ts`), `StudioOsMcpContext`.
- Produces:
  - `const CLAUDE_PANEL_EXCLUDED_TOOLS: readonly string[]`: every tool whose name starts with `app_`, plus `list_projects` (the panel is bound to one project)
  - `connectStudioTools(context: StudioOsMcpContext): Promise<{ tools: Anthropic.Messages.Tool[]; call(name: string, input: unknown): Promise<{ content: string; isError: boolean }>; close(): Promise<void> }>`

- [ ] **Step 1: Write the failing tests.**

```ts
const calls: string[] = [];
const ctx = { apiBase: "http://local", headers: {}, defaultProjectId: "p1", dispatch: async (path: string) => { calls.push(path); return new Response(JSON.stringify({ ok: true }), { status: 200 }); } };
const studio = await connectStudioTools(ctx);
const names = studio.tools.map((t) => t.name);
for (const n of ["get_canvas", "patch_node", "present_visual_options", "get_render"]) assert.ok(names.includes(n), n);
assert.ok(!names.some((n) => n.startsWith("app_") || n === "list_projects"));
assert.ok(studio.tools.every((t) => t.input_schema.type === "object"));
const res = await studio.call("get_canvas", { projectId: "p1" });
assert.equal(res.isError, false);
assert.ok(calls.some((p) => p.startsWith("/api/agent/")), "panel tools use the same agent routes as external agents");
assert.equal((await studio.call("patch_node", { nope: 1 })).isError, true);
await studio.close();
```

- [ ] **Step 2: Run** `npm run proof:claude-panel`. Expected: FAIL.
- [ ] **Step 3: Implement.** Create an `McpServer`, register the tools with a resolver that returns `context`, link it to an MCP `Client` with `InMemoryTransport.createLinkedPair()` from `@modelcontextprotocol/sdk/inMemory.js`, then `client.listTools()`. Map each tool to `{ name, description, input_schema: inputSchema, eager_input_streaming: true }`. `call` runs `client.callTool` and joins text content parts; an MCP `isError` or thrown error becomes `isError: true` with the message.
- [ ] **Step 4: Run** the proof. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-panel): expose Studio OS MCP tools in-process`.

### Task 8: The tool loop

**Files:**
- Create: `lib/claude-panel/run-turn.ts`
- Test: `scripts/claude-panel-proof.ts`

**Interfaces:**
- Consumes: Task 7 `connectStudioTools` result; `STUDIO_OS_MCP_INSTRUCTIONS`.
- Produces:
  - `type ClaudePanelEvent = { type: "text"; text: string } | { type: "progress"; text: string } | { type: "tool"; name: string; status: "start" | "done" | "error" } | { type: "stopped"; reason: "end_turn" | "refusal" | "max_tokens" | "turn_cap" | "error"; message?: string }`
  - `CLAUDE_PANEL_MODEL = "claude-opus-5-5"`, `CLAUDE_PANEL_TURN_CAP = 25`
  - `buildClaudePanelSystem(input: { projectId: string; repoSummary: string | null; selection: { itemId: string; nodeIds: string[] } | null }): string`
  - `runClaudePanelTurn(input: { client: Anthropic; messages: Anthropic.Beta.Messages.BetaMessageParam[]; system: string; studio: Awaited<ReturnType<typeof connectStudioTools>>; onEvent: (e: ClaudePanelEvent) => void; signal?: AbortSignal }): Promise<Anthropic.Beta.Messages.BetaMessageParam[]>`. Returns the full history to send next time.

- [ ] **Step 1: Write the failing tests** with a fake `client.beta.messages.stream` that replays scripted responses and records each request.
  - Two `tool_use` blocks in one response produce exactly one following `user` message holding two `tool_result` blocks, in order, both with matching `tool_use_id`.
  - A tool whose `call` returns `isError: true` yields a `tool_result` with `is_error: true`, and the loop continues.
  - `stop_reason: "refusal"` emits `{type: "stopped", reason: "refusal"}` and runs no tools.
  - A model that always asks for a tool stops after 25 requests with `reason: "turn_cap"`.
  - Every request has `model: "claude-opus-5-5"`, `output_config.effort: "medium"`, `thinking.type: "adaptive"`, `fallbacks: "default"`, both betas, and no `tool_choice` other than `auto`/absent.
  - The assistant content is appended to history unchanged (deep-equal to the scripted response content, thinking blocks included).
- [ ] **Step 2: Run** the proof. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Manual loop: stream, `finalMessage()`, emit `text` deltas and `progress` from `thinking` progress updates, then branch on `stop_reason`.
  - Before calling a tool, parse its input; if the stream left it incomplete or invalid, return an `is_error` tool result saying the input was invalid.
  - Catch only the SDK's typed API errors to emit `reason: "error"`.
  - The system prompt is `STUDIO_OS_MCP_INSTRUCTIONS`, then "You are working inside the designer's open canvas for project <id>; do not ask which project", then the repo summary and current selection. Keep it stable across a conversation so it caches: put selection as the last line, and pass it only when it changes, as a mid-conversation `system` message.
- [ ] **Step 4: Run** the proof. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-panel): Messages API tool loop`.

### Task 9: Streaming endpoint

**Files:**
- Create: `app/api/claude-panel/route.ts`
- Test: `scripts/claude-panel-proof.ts`

**Interfaces:**
- Consumes: Tasks 7, 8. Auth: copy the guard and identity resolution from `app/api/engine/runs/route.ts` (browser session), then `authorizeAgentProjectAccess` for the project.
- Produces: `POST /api/claude-panel` body `{ projectId: string; messages: BetaMessageParam[]; selection: {...} | null }` returning `text/event-stream` of `ClaudePanelEvent` JSON lines, ending with one `{"type":"history","messages":[...]}` event. Errors: 401 unauthenticated, 403 no project access, 429 rate limited (new bucket `claude-panel`, 30 turns per user per hour), 503 `{ error: "claude_unconfigured" }` when `ANTHROPIC_API_KEY` is unset.

- [ ] **Step 1: Write the failing test.** With `ANTHROPIC_API_KEY` deleted from `process.env`, call `POST` with a valid dev-bypass request and assert status 503 and body `{ error: "claude_unconfigured" }`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `runtime = "nodejs"`, `maxDuration = 300`. Abort the turn when the request's signal aborts. Always `studio.close()` in `finally`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-panel): streaming endpoint`.

### Task 10: Claude panel UI

**Files:**
- Create: `app/canvas-v1/components/ClaudePanel.tsx`, `lib/claude-panel/welcome.ts`
- Modify: `app/canvas-v1/components/MiniRail.tsx` (a "Claude" toggle), `app/canvas-v1/components/UnifiedCanvasView.tsx` (mount the panel on the right; the inspector and the panel share the right rail and the panel wins while open)
- Test: `scripts/claude-panel-proof.ts`

**Interfaces:**
- Produces: `buildWelcome(snapshot: { repoName: string; components: number; tokens: number; pages: number; routes: string[] } | null): { text: string; asks: [string, string, string] }`

- [ ] **Step 1: Write the failing tests.**

```ts
const w = buildWelcome({ repoName: "studio-os", components: 42, tokens: 38, pages: 6, routes: ["/", "/home", "/pricing"] });
assert.match(w.text, /studio-os is ready\. I read 42 components, 38 tokens and 6 pages/);
assert.equal(w.asks.length, 3);
assert.ok(w.asks[0].includes("/pricing"), "first ask names a real non-root route");
assert.match(buildWelcome(null).text, /What do you want to design\?/);
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `welcome.ts`.** Asks: "Redesign <first non-root route>", "Do a dark-mode pass on <second route or />", "Explore 3 directions for the hero".
- [ ] **Step 4: Build `ClaudePanel.tsx` to the `Canvas` artboard.**
  - 364px wide, `.mono-kicker` header "Claude · in this canvas" with "Sees selection" on the right.
  - Body: the welcome text and ask chips on an empty thread, then the conversation.
  - Progress lines with a small accent dot; tool events render as one muted line each ("Editing /pricing…").
  - Input "Ask Claude to design…" with the hint "@ a frame · / a command".
  - The 503 case renders "Claude isn't set up on this server." and disables the input.
  - Conversation state lives in the component for v1 (no persistence).
  - Opens by itself once when the canvas URL has `?welcome=1`, which `createProjectFromAnalysis` callers add on first open.
- [ ] **Step 5: Run** `npm run proof:claude-panel && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Manual check** with a real key.
  - Ask "Give /pricing three directions. Keep the header." Three options appear next to the artboard through `present_visual_options`.
  - While Claude patches a node, edit a different property of the same node. Both changes survive after reload.
- [ ] **Step 7: Commit** `feat(claude-panel): built-in Claude panel in the editor`.

**PR 3 gate:** `npm run verify && npm run proof:all`. Open a draft PR. Follow-up, not in this plan: once the panel has shipped, fold the prompt composer's Direction and Brainstorm entry points into it and delete the duplicates.

---

## PR 4 — One link for every agent (screen 4)

### Task 11: Instruction builder

**Files:**
- Create: `lib/agent/connect-instructions.ts`
- Test: `scripts/onboarding-proof.ts`

**Interfaces:**
- Consumes: builders in `lib/agent/mcp-config-snippets.ts` (`buildClaudeCodeOAuthAddCommand`, `buildCursorOAuthDeepLink`, `buildAntigravityOAuthAddCommand`) and the Codex builder `AgentConnectPanel.tsx` imports today.
- Produces:
  - `type AgentClientId = "claude-code" | "claude-app" | "cursor" | "codex" | "other"`
  - `type OtherAgentId = "antigravity" | "gemini" | "generic"`
  - `connectInstructions(client: AgentClientId, mcpUrl: string, other?: OtherAgentId): { label: string; sub: string; step1: string; snippet: string; deepLink?: string }`

- [ ] **Step 1: Write the failing tests.** For every client (and every `other`), `snippet` includes `mcpUrl` and does not match `/sos_|STUDIO_OS_API_TOKEN|Bearer/`. `claude-code` snippet starts with `claude mcp add`. `claude-app` `step1` is "Settings › Connectors › Add custom connector, paste" and `snippet === mcpUrl`. `cursor` has a `deepLink` starting `cursor://`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** by delegating to the existing builders; add none of your own command strings where a builder exists.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(connect): one-link instructions per agent`.

### Task 12: Connect panel

**Files:**
- Modify: `app/canvas-v1/components/AgentConnectPanel.tsx`, `app/(dashboard)/settings/AgentConnectionsSection.tsx`
- Test: `scripts/embed-canvas-proof.ts` (update string pins), `scripts/onboarding-proof.ts`

- [ ] **Step 1: Write the failing proof check.** `AgentClientLogos.tsx` contains no hand-drawn `<path d=` for the four clients and references files under `public/agents/`; each of those SVGs starts with a `<!-- source: https://` comment. `AgentConnectPanel.tsx` imports `connectInstructions` and does not import `buildClaudeCodeAddCommand`, `buildCursorMcpAddCommand` or any `*TokenAddCommand`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Rebuild the panel to the `Connect` artboard.**
  - The MCP link with "Copy link".
  - Five tabs as a 5-column grid with Claude Code selected by default. "Other agent" shows a small select for Antigravity, Gemini or another MCP client.
  - Three numbered steps.
  - Logos stay. Use each company's official mark from its press or brand page, saved as SVG under `public/agents/` with the source URL in a comment at the top of the file; replace the hand-drawn paths in `AgentClientLogos.tsx`. A client with no connection renders its mark in `var(--text-muted)` (grey, one color). A connected client renders the official colors. Add a 150 ms color transition, off under `prefers-reduced-motion`. These marks are the one exception to the single-accent and icon-source rules; record that exception in `CLAUDE.md` in the same commit.
  - A footer status that reads "Waiting for your agent…" until `summarizeAgentConnections` reports a grant, then "Connected", with a "Not now" link.
  - Personal access tokens move to Settings › Agent connections under a "Use a token instead" disclosure. Nothing token-related remains in the editor panel.
- [ ] **Step 4: Run** `npm run proof:onboarding && npm run proof:embed-canvas && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Manual check.** Run the Claude Code one-liner against the local server, press Allow, and see the pill turn to Connected.
- [ ] **Step 6: Commit** `feat(connect): one link for every agent`.

**PR 4 gate:** `npm run verify && npm run proof:all`. Open a draft PR.

---

## PR 5 — Studio OS inside Claude (screen 5)

### Task 13: Real canvas in the MCP App pane

**Files:**
- Modify: `lib/agent/mcp-app-tools.ts`, `lib/agent/mcp-tool-registry.ts` (one new app-only tool), `packages/mcp-app-canvas/src/CanvasStage.tsx`, `packages/mcp-app-canvas/src/main.tsx`, `next.config.ts` only if the `/embed/canvas` `frame-ancestors` list needs the MCP App sandbox origin
- Test: `scripts/mcp-apps-canvas-proof.ts`

**Interfaces:**
- Consumes: `POST /api/embed/session` ticket flow and `/embed/canvas` (Plan 036).
- Produces:
  - `studioCanvasResourceMeta(origin: string)`, replacing the constant `STUDIO_CANVAS_RESOURCE_META`, returns `ui.csp.frameDomains: [origin]` alongside the existing empty `connectDomains`/`resourceDomains`
  - App-only tool `app_create_embed_ticket` (`{ projectId: string }` → `{ ticket: string; expiresAt: number; embedUrl: string }`), visible to the app, not the model, following how `app_pick_brainstorm_option` is registered
  - `CanvasStage` prop `liveFrame: { embedUrl: string; ticket: string } | null`

- [ ] **Step 1: Write the failing tests.** `studioCanvasResourceMeta("https://studio-os.io").ui.csp.frameDomains` deep-equals `["https://studio-os.io"]`. The registry registers `app_create_embed_ticket` with the same app-only visibility metadata as `app_pick_brainstorm_option`. The built bundle contains `sos-live-frame` and never puts `ticket` in an iframe `src` (assert the string `?ticket=` is absent).
- [ ] **Step 2: Run** `npm run proof:mcp-apps-canvas`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - On `ui/initialize`, the app calls `app_create_embed_ticket` and renders `<iframe class="sos-live-frame" src={embedUrl}>`. After the frame's `load` event it hands over the ticket with `postMessage` to the exact embed origin, the same handshake the IDE extension uses.
  - If the tool fails, or the frame does not report ready within 5 s, render today's wireframe stage unchanged.
  - Keep the toolbar's project switcher and add "Open full editor ↗" linking to `/canvas?project=<id>`.
- [ ] **Step 4: Run** `npm run proof:mcp-apps-canvas && npm run proof:embed-auth`. Expected: PASS. Rebuild the bundle with the package's existing build script and commit the regenerated `lib/mcp-apps/studio-canvas-app-html.ts`.
- [ ] **Step 5: Manual check** in the Claude desktop app with the connector added. Ask "Open my Studio OS canvas": the pane shows real artboards with images and shaders; picking a brainstorm option in the pane reaches the chat. In a host that refuses frames, the wireframe appears instead.
- [ ] **Step 6: Commit** `feat(mcp-app): real canvas inside Claude's pane`.

**PR 5 gate:** `npm run verify && npm run proof:all`. Open a draft PR.

---

## Owner decisions (2026-12-05)

1. The 2-variable OAuth mode is deleted (Task 3b). The GitHub App is the only way to connect.
2. "Re-sync" also retakes page captures and refreshes the page artboards, so the canvas never goes stale. Tasks 5, 6 and 6b own this: Re-sync calls the same capture step as project creation and replaces the previous captures for each path.
3. CLAUDE.md was removed in Neon's cleanup (#126). The Global Constraints above are the binding design and role rules for this plan.
