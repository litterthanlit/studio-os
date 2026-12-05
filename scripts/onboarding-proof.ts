/**
 * Proof gate: GitHub-first onboarding helpers (repo picker).
 *   1. parseRepoQuery: URL vs search term
 *   2. rankReposForPicker: "looks like your app" flag, ordering, meta line, term filter
 *   3. listAppRoots: app roots in a monorepo tree
 *   4. repoInputError: messages and actions
 *
 * Run: npm run proof:onboarding
 */
import assert from "node:assert/strict";
import { listAppRoots, parseRepoQuery, rankReposForPicker, repoInputError } from "../lib/repo/repo-picker";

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

assert.deepEqual(listAppRoots(["package.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.mjs", "apps/docs/package.json", "apps/docs/vite.config.ts", "packages/ui/package.json"]), ["", "apps/docs", "apps/web"]);
assert.deepEqual(listAppRoots(["package.json", "src/index.ts"]), [""]);

assert.equal(repoInputError("not_found_signed_out").action, "connect_github");
assert.match(repoInputError("not_found_signed_out").message, /Connect GitHub to open private repos/);
assert.equal(repoInputError("rate_limited").action, "retry");
assert.equal(repoInputError("not_found").action, "adjust_access");
assert.equal(repoInputError("too_large").action, null);

console.log("onboarding proof: all checks passed");
