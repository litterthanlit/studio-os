/**
 * Proof gate — Convex Auth + agent-connect path (static + helper checks).
 *
 * Live Google / Resend / upsert still need Convex dashboard secrets.
 * Run: npm run proof:convex-auth-path
 */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { NextRequest } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { createStudioApi } from "../hooks/use-studio-api";
import { guardRequest } from "../lib/security/api-guard";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isConvexConfigured, getPublicConvexUrl } from "../lib/convex/is-configured";
import { mergeStudioProjects } from "../lib/studio-projects";
import { getProjects, subscribeToProjects, uniqueProjectSlug } from "../lib/project-store";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string) {
  return readFileSync(join(root, relative), "utf8");
}

function testConfiguredUrl() {
  const previous = process.env.NEXT_PUBLIC_CONVEX_URL;
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
  assert.equal(getPublicConvexUrl(), null);
  assert.equal(isConvexConfigured(), false);

  process.env.NEXT_PUBLIC_CONVEX_URL = "https://placeholder.convex.cloud";
  assert.equal(getPublicConvexUrl(), null);
  assert.equal(isConvexConfigured(), false);

  process.env.NEXT_PUBLIC_CONVEX_URL = "https://happy-animal-123.convex.cloud";
  assert.equal(getPublicConvexUrl(), "https://happy-animal-123.convex.cloud");
  assert.equal(isConvexConfigured(), true);

  if (previous === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = previous;
}

function testAuthWiring() {
  const authConfig = read("convex/auth.config.ts");
  assert.match(authConfig, /CONVEX_SITE_URL/);
  assert.match(authConfig, /applicationID:\s*"convex"/);

  const auth = read("convex/auth.ts");
  assert.match(auth, /convexAuth\(/);
  assert.match(auth, /Password/);
  assert.match(auth, /Resend/);
  assert.match(auth, /Google/);
  assert.match(auth, /Anonymous/);
  assert.match(auth, /afterUserCreatedOrUpdated/);
  assert.match(auth, /storeCurrent|syncStudioUserRecord/);

  const http = read("convex/http.ts");
  assert.match(http, /auth\.addHttpRoutes\(http\)/);

  const schema = read("convex/schema.ts");
  assert.match(schema, /authTables/);
  assert.match(schema, /\.index\("email"/);

  const provider = read("app/convex-provider.tsx");
  assert.match(provider, /ConvexAuthProvider/);
  assert.match(provider, /getPublicConvexUrl/);
  assert.match(provider, /if \(!convexUrl\)/);
  assert.match(provider, /ConvexProvider/);
  assert.match(provider, /ConvexUserSync/);

  const helpers = read("convex/auth.ts");
  assert.match(helpers, /getCurrentUser/);

  const login = read("app/auth/login/page.tsx");
  assert.doesNotMatch(login, /Convex auth provider is not configured for this deployment yet/);
  assert.match(login, /signIn\("resend"/);
  assert.match(login, /signIn\("password"/);
  assert.match(login, /signIn\("google"/);
}

function testProjectCreateAwaitsConvex() {
  const modal = read("components/new-project-modal.tsx");
  assert.match(modal, /await upsertProject/);
  assert.match(modal, /convexProjectId/);
  assert.match(modal, /Sign in to create a project/);
  assert.doesNotMatch(modal, /Couldn['']t sync to cloud — saved locally/);
  assert.doesNotMatch(modal, /useConvexAuth/);
}

function testAgentUiTruth() {
  const settings = read("app/(dashboard)/settings/AgentConnectionsSection.tsx");
  assert.doesNotMatch(settings, /sos_live_YOUR_TOKEN/);
  assert.match(settings, /Convex project ids/);
  assert.match(settings, /CURSOR_PLUGIN_SOURCE_PATH/);
  assert.match(settings, /STUDIO_OS_API_TOKEN/);
  assert.match(settings, /CURSOR_PLUGIN_LOCAL_PATH/);
  assert.doesNotMatch(settings, /cursor\.com\/marketplace/);
  assert.match(settings, /Generate a token to copy Claude and Codex snippets/);

  const panel = read("app/canvas-v1/components/AgentConnectPanel.tsx");
  assert.match(panel, /Connect Cursor/);
  assert.match(panel, /Sign in to connect Cursor/);
  assert.match(panel, /CURSOR_CONNECT_TOKEN_NAME/);
  assert.match(panel, /CURSOR_PLUGIN_SOURCE_PATH/);
  assert.match(panel, /api\.agentTokens\.create/);
  assert.match(panel, /STUDIO_OS_API_TOKEN/);
  assert.doesNotMatch(panel, /Open Settings to generate a token/);
  assert.doesNotMatch(panel, /this project id/);
  assert.doesNotMatch(panel, /cursor\.com\/marketplace/);
}

function testHomeSidebarNotFake() {
  const home = read("app/(dashboard)/home/home-client.tsx");
  assert.doesNotMatch(home, /Aura Skincare/);
  assert.doesNotMatch(home, /const RECENT_PROJECTS/);
  assert.match(home, /useStudioProjects/);

  const sidebar = read("components/navigation/sidebar.tsx");
  assert.doesNotMatch(sidebar, /acme-rebrand/);
  assert.match(sidebar, /useStudioProjects/);

  const hook = read("hooks/use-studio-projects.ts");
  assert.match(hook, /api\.projects\.listMine/);
  assert.match(hook, /"skip"/);
  assert.doesNotMatch(hook, /useConvexAuth/);
}

function testMergeProjects() {
  const local = [
    {
      id: "local-only",
      name: "Local Draft",
      brief: "",
      color: "#111111",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "synced",
      name: "Synced Local",
      brief: "",
      color: "#4B57DB",
      createdAt: "2026-02-01T00:00:00.000Z",
      convexProjectId: "k17abc",
    },
  ];
  const remote = [
    {
      _id: "k17abc",
      name: "Synced Cloud",
      slug: "synced",
      color: "#4B57DB",
      createdAt: Date.parse("2026-02-01T00:00:00.000Z"),
    },
  ];

  const offline = mergeStudioProjects(local, remote, "offline");
  assert.deepEqual(offline.map((row) => row.id), ["local-only", "synced"]);
  const signedOut = mergeStudioProjects(local, remote, "signed-out");
  assert.deepEqual(signedOut.map((row) => row.id), ["local-only"]);

  const signedIn = mergeStudioProjects(local, remote, "signed-in");
  assert.equal(signedIn.length, 1);
  assert.equal(signedIn[0]?.convexProjectId, "k17abc");
  assert.equal(signedIn[0]?.name, "Synced Cloud");
  assert.equal(signedIn[0]?.hasLocalCopy, true);
  assert.deepEqual(mergeStudioProjects(local, undefined, "signed-in"), []);
  assert.deepEqual(mergeStudioProjects(local, [], "signed-in"), []);

  const anotherAccount = mergeStudioProjects(local, [
    { ...remote[0], _id: "other", name: "Other owner", color: "#222222" },
    { _id: "new", slug: "remote-only", name: "Remote only", createdAt: Date.parse("2026-03-01") },
  ], "signed-in");
  assert.deepEqual(anotherAccount.map((row) => row.id), ["remote-only", "synced"]);
  assert.ok(anotherAccount.every((row) => !row.hasLocalCopy));
  assert.equal(anotherAccount[1]?.name, "Other owner");
  assert.equal(anotherAccount[1]?.color, "#222222");
}

function testProjectCacheSync() {
  const local = Array.from({ length: 100 }, (_, i) => ({
    id: `project-${i}`, name: `Project ${i}`, brief: "", color: "#4B57DB", createdAt: "2026-01-01",
  }));
  const remote = local.map(({ id, name }) => ({ slug: id, name, _id: `remote-${id}` }));
  let raw = JSON.stringify(local);
  let reads = 0;
  let writes = 0;
  let notifications = 0;
  const events = new EventTarget();
  const storage = {
    "studio-os:canvas-v3:retained": "offline draft",
    "studio-os:canvas-v3-sync:retained-2": "cloud revision",
    getItem() { reads++; return raw; },
    setItem(_key: string, value: string) { writes++; raw = value; },
  };
  Object.assign(globalThis, { window: Object.assign(events, { localStorage: storage }) });
  const unsubscribe = subscribeToProjects(() => { notifications++; getProjects(); });
  try {
    const rows = mergeStudioProjects(getProjects(), remote, "signed-in");
    assert.equal(rows.length, 100);
    assert.ok(rows.every((row) => !row.hasLocalCopy), "matching slugs cannot establish ownership");
    assert.deepEqual({ reads, writes, notifications }, { reads: 1, writes: 0, notifications: 0 });
    assert.equal(uniqueProjectSlug("Project 1", ["project-1-2"]), "project-1-3");
    assert.equal(uniqueProjectSlug("Retained"), "retained-3");
    assert.equal(uniqueProjectSlug("Starter Canvas"), "starter-canvas-2");
    assert.equal(uniqueProjectSlug("Sample Project"), "sample-project-2");
    assert.equal(uniqueProjectSlug("Проект"), "project");
    assert.equal(uniqueProjectSlug("A".repeat(90), ["a".repeat(80)]), "a".repeat(78) + "-2");
    const storageEvent = (key: string | null) => events.dispatchEvent(Object.assign(new Event("storage"), { key }));
    storageEvent("studio-os:canvas-session:example");
    assert.equal(notifications, 0);
    storageEvent("studio-os:projects");
    storageEvent(null);
    assert.equal(notifications, 2);
    unsubscribe();
    storageEvent("studio-os:projects");
    assert.equal(notifications, 2);
  } finally {
    unsubscribe();
    Reflect.deleteProperty(globalThis, "window");
  }
}

function testOnboardingAwaitsConvex() {
  const onboarding = read("app/onboarding/onboarding-client.tsx");
  assert.match(onboarding, /await upsertProject/);
  assert.match(onboarding, /setProjectConvexId/);
  assert.match(onboarding, /storeCurrent/);
  assert.doesNotMatch(onboarding, /useConvexAuth/);
}

async function testEditorApiAuth() {
  const previous = process.env;
  process.env = { ...previous, STUDIO_OS_DEV_AUTH_BYPASS: "false", NEXT_PUBLIC_CONVEX_URL: "https://fixture.convex.cloud" };
  try {
    const setAuth = mock.method(ConvexHttpClient.prototype, "setAuth", () => {});
    mock.method(ConvexHttpClient.prototype, "query", async () => ({ _id: "test-user" }));
    mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
      assert.equal(init.mode, "same-origin");
      const request = new NextRequest(new Request(new URL(path, "https://studio.example"), init));
      assert.equal(request.headers.get("Content-Type"), "application/json");
      const result = await guardRequest(request, { requireAuth: true });
      return result.ok ? Response.json({ user: result.userId }) : result.response;
    });

    const init = { method: "POST", headers: new Headers({ "Content-Type": "application/json" }) };
    const signedIn = await createStudioApi("test-token")("/api/taste/extract", init);
    assert.deepEqual(await signedIn.json(), { user: "test-user" });
    assert.equal(setAuth.mock.calls[0].arguments[0], "test-token");
    const anonymous = await createStudioApi(null)("/api/taste/extract", init);
    assert.equal(anonymous.status, 401, "a previous request's credentials must not leak");
  } finally {
    mock.restoreAll();
    process.env = previous;
  }
}

async function main() {
  testConfiguredUrl();
  testAuthWiring();
  testProjectCreateAwaitsConvex();
  testAgentUiTruth();
  testHomeSidebarNotFake();
  testMergeProjects();
  testProjectCacheSync();
  testOnboardingAwaitsConvex();
  await testEditorApiAuth();
  console.log("proof:convex-auth-path passed (9/9)");
}

main();
