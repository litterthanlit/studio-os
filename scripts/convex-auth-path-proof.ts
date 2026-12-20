/**
 * Proof gate — Convex Auth + agent-connect path (static + helper checks).
 *
 * Live Google / Resend / upsert still need Convex dashboard secrets.
 * Run: npm run proof:convex-auth-path
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createBlankProjectWithUniqueSlug } from "../components/new-project/ExistingRepoView";
import { isConvexConfigured, getPublicConvexUrl } from "../lib/convex/is-configured";
import { mergeStudioProjects } from "../lib/studio-projects";
import {
  buildVerifiedGitHubAuthProfile,
  createVerifiedGitHubProvider,
  getConfiguredAuthProviders,
  resolveOAuthCredentials,
  resolveResendApiKey,
  selectVerifiedGitHubEmail,
} from "../convex/authPolicy";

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
  assert.match(auth, /GitHub/);
  assert.match(auth, /configuredProviders\.google/);
  assert.match(auth, /configuredProviders\.github/);
  assert.match(auth, /createVerifiedGitHubProvider/);
  assert.match(auth, /resolveResendApiKey\(\)/);
  assert.doesNotMatch(auth, /process\.env\.AUTH_RESEND_KEY\s*\?\?\s*process\.env\.RESEND_API_KEY/);
  assert.doesNotMatch(auth, /^\s*Google,\s*$/m, "Google must not be registered unconditionally");
  const authPolicySrc = read("convex/authPolicy.ts");
  assert.match(authPolicySrc, /allowDangerousEmailAccountLinking:\s*false/);
  assert.match(auth, /Anonymous/);
  assert.match(auth, /afterUserCreatedOrUpdated/);
  assert.match(auth, /storeCurrent|syncStudioUserRecord/);

  assert.deepEqual(getConfiguredAuthProviders({}), {
    google: false,
    github: false,
    resend: false,
    password: true,
    anonymous: false,
  });
  assert.deepEqual(
    getConfiguredAuthProviders({
      AUTH_GOOGLE_ID: "id-only",
      AUTH_GOOGLE_SECRET: "   ",
      AUTH_GITHUB_ID: "gh-id",
      AUTH_GITHUB_SECRET: "gh-secret",
      AUTH_RESEND_KEY: "re_123",
      ENABLE_ANON_DEV_AUTH: "true",
    }),
    {
      google: false,
      github: true,
      resend: true,
      password: true,
      anonymous: true,
    },
  );
  assert.equal(
    getConfiguredAuthProviders({
      AUTH_GOOGLE_ID: "g-id",
      AUTH_GOOGLE_SECRET: "g-secret",
    }).google,
    true,
  );
  // Blank AUTH_RESEND_KEY must fall through to trimmed RESEND_API_KEY consistently
  assert.equal(
    resolveResendApiKey({ AUTH_RESEND_KEY: "   ", RESEND_API_KEY: " re_fallback_key " }),
    "re_fallback_key",
  );
  assert.equal(resolveResendApiKey({ AUTH_RESEND_KEY: "   ", RESEND_API_KEY: "   " }), null);
  assert.equal(
    getConfiguredAuthProviders({ AUTH_RESEND_KEY: "   ", RESEND_API_KEY: " re_fallback_key " }).resend,
    true,
  );
  assert.deepEqual(resolveOAuthCredentials(" id ", " secret "), {
    clientId: "id",
    clientSecret: "secret",
  });
  assert.equal(resolveOAuthCredentials(" id ", "   "), null);

  // GitHub email verification rules: never trust unverified /user.email or unverified /user/emails
  assert.equal(
    selectVerifiedGitHubEmail(
      [{ email: "admin@studio-os.io", primary: true, verified: false }],
      "admin@studio-os.io",
    ),
    null,
  );
  assert.equal(
    selectVerifiedGitHubEmail(
      [
        { email: "unverified@example.com", primary: true, verified: false },
        { email: "verified@example.com", primary: false, verified: true },
      ],
      "unverified@example.com",
    ),
    "verified@example.com",
  );
  assert.equal(
    selectVerifiedGitHubEmail(
      [
        { email: "secondary@example.com", primary: false, verified: true },
        { email: "primary@example.com", primary: true, verified: true },
      ],
      "secondary@example.com",
    ),
    "primary@example.com",
  );
  assert.deepEqual(
    buildVerifiedGitHubAuthProfile({
      id: 42,
      login: "mallory",
      email: "admin@studio-os.io",
      emailVerified: false,
    }),
    { id: "42", name: "mallory", emailVerified: false },
  );
  assert.deepEqual(
    buildVerifiedGitHubAuthProfile({
      id: 42,
      login: "mallory",
      email: "admin@studio-os.io",
    }),
    { id: "42", name: "mallory", emailVerified: false },
  );
  assert.deepEqual(
    buildVerifiedGitHubAuthProfile({
      id: 7,
      name: "Alice",
      login: "alice",
      avatar_url: "https://avatars.githubusercontent.com/u/7",
      email: "alice@example.com",
      emailVerified: true,
    }),
    {
      id: "7",
      name: "Alice",
      image: "https://avatars.githubusercontent.com/u/7",
      email: "alice@example.com",
      emailVerified: true,
    },
  );

  const usersSrc = read("convex/users.ts");
  assert.match(usersSrc, /export const authProviders = query\(/);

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
  assert.match(login, /api\.users\.authProviders/);
  assert.match(login, /AuthProviderDiscoveryBoundary/);
  assert.match(login, /providerDiscoveryFailed/);
  assert.match(login, /signIn\("resend"/);
  assert.match(login, /signIn\("password"/);
  assert.match(login, /signIn\("google"/);
  assert.match(login, /signIn\("github"/);
}

async function testProjectCreateAwaitsConvex() {
  const modal = read("components/new-project-modal.tsx");
  const create = modal.search(/await\s+createBlankProjectWithUniqueSlug\s*\(/);
  const save = modal.indexOf("saveProject(", create);
  const navigate = modal.indexOf("router.push(", create);
  assert.ok(create >= 0 && create < save && save < navigate, "await cloud creation before saving and opening");
  assert.match(modal.slice(create, save), /upsert:\s*\(args\) => upsertProject\(args\)/);
  assert.match(modal.slice(save, navigate), /saveProject\(\{[^}]*id: slug,[^}]*convexProjectId/);

  const input = { baseSlug: "demo", takenSlugs: new Set<string>(), name: "Demo", color: "#123456" };
  const pending = Promise.withResolvers<string>();
  const result = createBlankProjectWithUniqueSlug({ ...input, upsert: () => pending.promise });
  assert.equal(await Promise.race([result, nextTurn("pending")]), "pending", "creation must wait for the cloud id");
  pending.resolve("cloud-id");
  assert.deepEqual(await result, { slug: "demo", convexProjectId: "cloud-id" });
  await assert.rejects(createBlankProjectWithUniqueSlug({
    ...input, upsert: async () => { throw new Error("UNAUTHENTICATED"); },
  }), /UNAUTHENTICATED/);

  // The copy lives in SIGN_IN_MESSAGE; the modal blocks a signed-out create with it, and the repo
  // setup flow throws it before the repo is read.
  assert.match(read("lib/repo/repo-picker.ts"), /export const SIGN_IN_MESSAGE = "Sign in to create a project/);
  assert.match(modal, /import \{[^}]*SIGN_IN_MESSAGE[^}]*\} from "@\/lib\/repo\/repo-picker"/);
  assert.match(modal, /if \(convexReady && !currentUser\) \{\s*setFormError\(SIGN_IN_MESSAGE\);\s*return;/);
  assert.match(
    read("components/new-project/useRepoSetup.ts"),
    /if \(convexReady && currentUser === null\) throw new Error\(SIGN_IN_MESSAGE\);\s*const result = await analyzeTarget\(/,
  );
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
  assert.match(panel, /One link for every agent\./);
  assert.match(panel, /connectInstructions/);
  assert.match(panel, /Open in Cursor/);
  assert.doesNotMatch(panel, /api\.agentTokens\.create/);
  assert.doesNotMatch(panel, /CURSOR_PLUGIN_SOURCE_PATH/);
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
  assert.doesNotMatch(read("components/navigation/shell-top-bar.tsx"), /acme-rebrand/);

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

  const signedOut = mergeStudioProjects(local, remote, false);
  assert.equal(signedOut.length, 2);
  assert.ok(signedOut.some((item) => item.id === "local-only"));

  const signedIn = mergeStudioProjects(local, remote, true);
  assert.equal(signedIn.length, 1);
  assert.equal(signedIn[0]?.convexProjectId, "k17abc");
  assert.equal(signedIn[0]?.name, "Synced Cloud");
}

function testOnboardingAwaitsConvex() {
  const onboardingPage = read("app/onboarding/page.tsx");
  assert.match(
    onboardingPage,
    /redirect\(["']\/auth\/login\?next=%2Fcanvas%3Fproject%3Dstarter-canvas["']\)/,
  );
  assert.equal(existsSync(join(root, "app/onboarding/onboarding-client.tsx")), false);
}

async function testVerifiedGitHubProviderRuntime() {
  const { materializeProvider } = (await import(
    "../node_modules/@convex-dev/auth/dist/server/provider_utils.js"
  )) as unknown as {
    materializeProvider: (provider: unknown) => {
      allowDangerousEmailAccountLinking?: boolean;
      userinfo: {
        url: string;
        request: (ctx: { tokens: { access_token: string }; provider: unknown }) => Promise<Record<string, unknown>>;
      };
      profile: (profile: Record<string, unknown>) => Record<string, unknown>;
    };
  };

  const materialized = materializeProvider(
    createVerifiedGitHubProvider({ clientId: "gh-id", clientSecret: "gh-secret" }),
  );
  assert.equal(materialized.allowDangerousEmailAccountLinking, false);

  const origFetch = globalThis.fetch;
  try {
    // 1. Unverified public email + unverified /user/emails -> email omitted, emailVerified: false
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/user/emails")) {
        return new Response(
          JSON.stringify([{ email: "admin@studio-os.io", primary: true, verified: false }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ id: 99, login: "mallory", email: "admin@studio-os.io" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const unverifiedRaw = await materialized.userinfo.request({
      tokens: { access_token: "gho_test" },
      provider: materialized,
    });
    const unverifiedProfile = materialized.profile(unverifiedRaw);
    assert.equal(unverifiedProfile.email, undefined);
    assert.equal(unverifiedProfile.emailVerified, false);

    // 2. /user/emails HTTP 500 -> fail closed (never trust /user.email)
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/user/emails")) {
        return new Response("error", { status: 500 });
      }
      return new Response(
        JSON.stringify({ id: 99, login: "mallory", email: "admin@studio-os.io" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const failedEmailsRaw = await materialized.userinfo.request({
      tokens: { access_token: "gho_test" },
      provider: materialized,
    });
    const failedEmailsProfile = materialized.profile(failedEmailsRaw);
    assert.equal(failedEmailsProfile.email, undefined);
    assert.equal(failedEmailsProfile.emailVerified, false);

    // 3. Verified email from /user/emails -> email included with emailVerified: true
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/user/emails")) {
        return new Response(
          JSON.stringify([
            { email: "unverified@example.com", primary: false, verified: false },
            { email: "alice@example.com", primary: true, verified: true },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ id: 7, name: "Alice", login: "alice", email: null }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const verifiedRaw = await materialized.userinfo.request({
      tokens: { access_token: "gho_test" },
      provider: materialized,
    });
    const verifiedProfile = materialized.profile(verifiedRaw);
    assert.equal(verifiedProfile.email, "alice@example.com");
    assert.equal(verifiedProfile.emailVerified, true);
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function main() {
  testConfiguredUrl();
  testAuthWiring();
  await testVerifiedGitHubProviderRuntime();
  await testProjectCreateAwaitsConvex();
  testAgentUiTruth();
  testHomeSidebarNotFake();
  testMergeProjects();
  testOnboardingAwaitsConvex();
  console.log("proof:convex-auth-path passed (8/8)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
