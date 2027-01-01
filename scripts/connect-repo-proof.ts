/**
 * Proof gate — Connect Repo V1 (repo analyzer, security, GitHub App, MCP auto-bind, Convex schema):
 *   1. normalizeRepoKey & normalizeRootPath across HTTPS, SSH, credential-stripped URLs, owner/repo, and .. rejection
 *   2. isBlockedSecretPath & filterAllowlistedPaths blocking .env*, *.pem, id_rsa, .git/, node_modules/, traversal
 *   3. analyzeRepoFiles on Next.js App Router + Tailwind v4 @theme + shadcn HSL :root/.dark + next/font/google + @/components/ui/button
 *   4. analyzeRepoFiles on Tailwind v3 tailwind.config.ts + Vite React + src/pages/
 *   5. CSS var XSS/injection & secret-value rejection (url(...), </style>, ;, sk_live_...)
 *   6. GitHub App security (assertReadOnlyGithubPermissions + HMAC state sign/verify/tamper/expiry)
 *   7. MCP repo auto-bind resolution + monorepo rootPath tie-break + git origin helper + brief repoContext + SKILL.md / mcp-tool-registry.ts checks
 *   8. Convex security & cascade checks (schema tables/indexes, PROJECT_CHILD_TABLES, assertServiceSecret imports)
 *   9. GitHub auth mode (github-app / none), manifest builder, popup state, & strict public repo parser
 *  10. Popup postMessage origin isolation & Studio OS UI invariants (zero rounded-lg/xl, zero emojis, github-public wiring)
 *  11. listInstallationRepos pagination (mocked fetch): Link rel="next", short-page stop, foreign-host Link, page cap
 *  12. 1-click OAuth-first connect flow, callback install chaining, loop prevention & PROVIDER_TOKEN_ENCRYPTION_KEY resilience
 *  13. Convex syncInstallationsForServer stale pruning & ConvexError codes (FakeConvex)
 *  14. /api/integrations/github/repos per-installation failure isolation & warnings
 *  15. Nested Vite/worlds/tokens.css indexing, vercel.json root inference, and MCP get_repo_index / get_repo_file tools
 *  16. /user/installations multi-page pagination & no-prune guard when pagination hits cap
 *  17. extractedCssVars deterministic capping prevents EXTRACTEDCSSVARS_TOO_LARGE
 *  18. Bug #16b & Inefficiency #1: tree truncation, git symlinks, 2k folder cap, workspace root auto-resolve, GitHub API quota & Settings fetch hygiene
 *  19. PR #147 Codex findings #1, #2, #4: raw blob SHA-1 verification + mismatch fallback, workspace-root web app preservation, truncated-tree subtree fetch & warning propagation
 *
 * Run: npm run proof:connect-repo
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RepoComponents } from "../app/canvas-v1/components/RepoComponents";
import { TasteCard } from "../app/canvas-v1/components/TasteCard";
import { POST as agentDesignBriefPOST } from "../app/api/agent/design-brief/route";
import { POST as agentRepoFilePOST } from "../app/api/agent/repo-file/route";
import { POST as agentRepoIndexPOST } from "../app/api/agent/repo-index/route";
import { GET as githubCallbackGET } from "../app/api/auth/github/callback/route";
import { GITHUB_OAUTH_STATE_COOKIE } from "../app/api/auth/github/install/route";
import { GET as githubReposGET } from "../app/api/integrations/github/repos/route";
import { AnalysisPreview } from "../components/new-project/AnalysisPreview";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { buildAgentRepoIndexPayload } from "../lib/agent/agent-repo-context";
import { isDefaultDesignTokens } from "../lib/agent/default-design-tokens";
import { loadEffectiveAgentDesignState } from "../lib/agent/effective-design-state";
import { resolveRepoMatchedProjectId } from "../lib/agent/convex-agent-client";
import { MCP_TOOL_COUNTS, registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { buildDesignContract } from "../lib/canvas/agent-design-contract";
import { decodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { buildDesignTreePrompt } from "../lib/canvas/design-tree-prompt";
import { buildSpatialEyesContext } from "../lib/render/canvas-snapshot";
import { inspectorTaste } from "../lib/taste/inspector-taste";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import { isSafeCssVarName, isSafeVariableColor } from "../lib/canvas/design-variables";
import { isRepoSeedLayer } from "../lib/design-memory/types";
import { analyzeGithubRepo } from "../lib/repo/analyze-github";
import { analyzeRepoFiles } from "../lib/repo/analyze-repo";
import { createProjectFromAnalysis, saveRepoBootstrap } from "../lib/repo/create-project-from-analysis";
import {
  assertReadOnlyGithubPermissions,
  buildGithubAppManifest,
  buildRawGithubFileUrl,
  clearGithubTreeCache,
  computeGitBlobSha,
  fetchGitHubRepoFileContentsWithToken,
  fetchGitHubRepoFilesWithToken,
  fetchGitHubRepoTreeWithToken,
  getGithubAuthMode,
  isGithubAppConfigured,
  listAllUserInstallations,
  listInstallationRepos,
  listUserInstallations,
  MAX_INSTALLATION_PAGES,
  parseNextGithubLinkUrl,
  parsePublicGithubRepo,
  signGithubOAuthState,
  verifyGithubOAuthState,
} from "../lib/repo/github-app";
import {
  isIgnoredFolderPath,
  MAX_FOLDER_ALL_PATHS,
  readFolderSelection,
} from "../lib/repo/read-folder-selection";
import {
  filterAllowlistedPaths,
  isBlockedSecretPath,
  sanitizeRelativeRepoPath,
  isAllowlistedRepoPath,
} from "../lib/repo/repo-file-filter";
import {
  hasRootWebAppMarker,
  hasWebFrameworkDependency,
  inferVercelAppRoot,
  isWorkspaceContainerPackageJson,
  listAppRoots,
  SIGN_IN_MESSAGE,
} from "../lib/repo/repo-picker";
import { analyzeTarget, setupErrorFrom } from "../lib/repo/setup-requests";
import { applyAnalysis, applyWarnings, initialSetupState } from "../lib/repo/setup-steps";
import { normalizeRepoKey, normalizeRootPath } from "../lib/repo/repo-types";
import {
  normalizeGitRepoKey,
  readGitOriginRepoKey,
} from "../packages/ide-extension/src/workspace-config";

const ROOT = path.resolve(__dirname, "..");
const COMMIT_SHA = "c".repeat(40);
const TREE_SHA = "d".repeat(40);
const COMMIT = { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } };

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

async function main() {
  const results: Array<{ name: string; ok: boolean; error?: string }> = [];

  const check = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS  ${name}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      results.push({ name, ok: false, error: msg });
      console.log(`FAIL  ${name}\n      ${msg}`);
    }
  };

  await check("1. normalizeRepoKey & normalizeRootPath across URLs, SSH, credentials, and traversal", () => {
    assert.equal(normalizeRepoKey("acme/web-app"), "github.com/acme/web-app");
    assert.equal(
      normalizeRepoKey("https://github.com/Acme/Web-App.git"),
      "github.com/acme/web-app",
    );
    assert.equal(
      normalizeRepoKey("https://user:ghp_secretToken123@github.com/Acme/Web-App.git?ref=main#top"),
      "github.com/acme/web-app",
    );
    assert.equal(
      normalizeRepoKey("ssh://git@github.com/Acme/Web-App.git"),
      "github.com/acme/web-app",
    );
    assert.equal(
      normalizeRepoKey("git@github.com:Acme/Web-App.git"),
      "github.com/acme/web-app",
    );
    assert.equal(
      normalizeRepoKey("gitlab.com/Design-Org/Core-UI"),
      "gitlab.com/design-org/core-ui",
    );
    assert.equal(normalizeRepoKey("javascript:alert(1)"), null);
    assert.equal(normalizeRepoKey("../evil/repo"), null);
    assert.equal(normalizeRepoKey("not-a-repo"), null);

    assert.equal(normalizeRootPath("./apps/web/"), "apps/web");
    assert.equal(normalizeRootPath("\\packages\\ui\\"), "packages/ui");
    assert.equal(normalizeRootPath(".."), "");
    assert.equal(normalizeRootPath("apps/../secrets"), "");
    assert.equal(normalizeRootPath("C:\\Users\\foo"), "");
  });

  await check("2. isBlockedSecretPath & filterAllowlistedPaths block secrets, artifacts, and traversal", () => {
    const blocked = [
      ".env",
      ".env.local",
      ".env.production",
      "apps/web/.env",
      "certs/server.pem",
      "keys/private.key",
      ".ssh/id_rsa",
      ".ssh/id_rsa.pub",
      "id_ed25519",
      "id_ecdsa",
      "ios/AuthKey_1.p8",
      "android/upload.jks",
      ".npmrc",
      ".netrc",
      ".git/config",
      "node_modules/react/index.js",
      ".next/static/chunk.js",
      "../secret.ts",
      "/etc/passwd",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "public/hero.png",
    ];
    for (const p of blocked) {
      assert.equal(isBlockedSecretPath(p), true, `Expected blocked: ${p}`);
    }
    assert.equal(sanitizeRelativeRepoPath("../.env"), null);
    assert.equal(sanitizeRelativeRepoPath("/etc/passwd"), null);
    assert.equal(sanitizeRelativeRepoPath("src/app/globals.css\0.txt"), null);

    const filtered = filterAllowlistedPaths([
      ".env",
      ".env.local",
      "certs/dev.pem",
      "id_rsa",
      ".git/HEAD",
      "node_modules/lucide-react/index.js",
      "../outside.css",
      "package.json",
      "tsconfig.json",
      "components.json",
      "src/app/globals.css",
      "src/app/layout.tsx",
      "src/components/ui/button.tsx",
      "src/components/ui/button.test.tsx",
    ]);

    assert.deepEqual(filtered.selected, [
      "components.json",
      "package.json",
      "tsconfig.json",
      "src/app/globals.css",
      "src/app/layout.tsx",
      "src/components/ui/button.tsx",
    ]);
    assert.equal(filtered.skippedCount, 8);
  });

  await check("3. analyzeRepoFiles on Next.js App Router + Tailwind v4 @theme + shadcn HSL + next/font/google", () => {
    const analysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/design-app",
      defaultBranch: "main",
      ref: "abc1234",
      files: [
        {
          path: "package.json",
          content: JSON.stringify({
            name: "design-app",
            dependencies: {
              next: "^15.1.0",
              react: "^19.0.0",
              "lucide-react": "^0.475.0",
              "@radix-ui/react-dialog": "^1.1.0",
            },
            devDependencies: {
              tailwindcss: "^4.0.0",
              "@tailwindcss/postcss": "^4.0.0",
            },
          }),
        },
        {
          path: "tsconfig.json",
          content: JSON.stringify({
            compilerOptions: {
              paths: {
                "@/*": ["./src/*"],
              },
            },
          }),
        },
        {
          path: "components.json",
          content: JSON.stringify({
            style: "new-york",
            aliases: {
              components: "@/components",
              ui: "@/components/ui",
            },
          }),
        },
        {
          path: "src/app/layout.tsx",
          content: `
            import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
            const sans = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["400", "600", "700"] });
            const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"] });
            export default function RootLayout({ children }: { children: React.ReactNode }) {
              return <html><body className={sans.className}>{children}</body></html>;
            }
          `,
        },
        {
          path: "src/app/globals.css",
          content: `
            @import "tailwindcss";
            @theme {
              --color-brand: #4f46e5;
              --font-sans: "Plus Jakarta Sans", sans-serif;
              --radius-lg: 0.75rem;
            }
            :root {
              --background: 0 0% 100%;
              --foreground: 222.2 84% 4.9%;
              --primary: 243 75% 59%;
              --secondary: 210 40% 96.1%;
              --border: 214.3 31.8% 91.4%;
              --radius: 0.5rem;
            }
            .dark {
              --background: 222.2 84% 4.9%;
              --foreground: 210 40% 98%;
              --primary: 243 75% 65%;
              --secondary: 217.2 32.6% 17.5%;
              --border: 217.2 32.6% 17.5%;
            }
          `,
        },
        {
          path: "src/components/ui/button.tsx",
          content: `
            import * as React from "react";
            export interface ButtonProps {
              variant?: "default" | "outline";
              size?: "sm" | "md" | "lg";
            }
            export function Button({ variant = "default", size = "md" }: ButtonProps) {
              return <button data-variant={variant} data-size={size} />;
            }
          `,
        },
      ],
      allPaths: [
        "package.json",
        "tsconfig.json",
        "components.json",
        "src/app/layout.tsx",
        "src/app/globals.css",
        "src/app/page.tsx",
        "src/app/(marketing)/pricing/page.tsx",
        "src/app/dashboard/settings/page.tsx",
        "src/components/ui/button.tsx",
      ],
    });

    assert.equal(analysis.framework, "nextjs-app");
    assert.equal(analysis.tailwindVersion, "v4");
    assert.ok(analysis.uiLibraries.includes("shadcn/ui"));
    assert.ok(analysis.uiLibraries.includes("lucide-react"));
    assert.equal(analysis.linkedRepo.repoKey, "github.com/acme/design-app");
    assert.equal(analysis.stats.hasDarkMode, true);

    assert.ok(analysis.designTokens.colors.background);
    assert.ok(analysis.designTokens.colors.accent);
    assert.ok(analysis.designTokens.typography.fontFamily.includes("Plus Jakarta Sans"));

    assert.ok(analysis.variableStore.modes.some((m) => /light/i.test(m.name)));
    assert.ok(analysis.variableStore.modes.some((m) => /dark/i.test(m.name)));
    assert.ok(analysis.variableStore.variables.length >= 4);

    assert.ok(analysis.dtcg && typeof analysis.dtcg === "object");
    assert.ok(analysis.tasteProfile.summary.length > 10);
    assert.equal(analysis.tasteProfile.confidence, 0.85);

    assert.ok(analysis.fonts.some((f) => f.family === "Plus Jakarta Sans"));
    assert.ok(analysis.routes.some((r) => r.path === "/"));
    assert.ok(analysis.routes.some((r) => r.path === "/pricing"));
    assert.ok(analysis.routes.some((r) => r.path === "/dashboard/settings"));

    const buttonComp = analysis.components.find((c) => c.name === "Button");
    assert.ok(buttonComp, "Button component extracted");
    assert.equal(buttonComp.importPath, "@/components/ui/button");
  });

  const analyzeCss = (css: string, extra: Array<{ path: string; content: string }> = []) =>
    analyzeRepoFiles({
      source: "folder-upload",
      fullName: "acme/theme",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "theme", dependencies: { react: "19.0.0" } }) },
        { path: "src/index.css", content: css },
        ...extra,
      ],
    });
  const darkValue = (analysis: ReturnType<typeof analyzeRepoFiles>, id: string) =>
    analysis.variableStore.variables.find((variable) => variable.id === id)?.values.dark;

  await check("3b. The accent is the app's brand color in every common theme shape", () => {
    const shadcnDefault = analyzeCss(`
      @import "tailwindcss";
      @custom-variant dark (&:is(.dark *));
      @theme inline {
        --color-background: var(--background);
        --color-primary: var(--primary);
        --color-accent: var(--accent);
        --color-ring: var(--ring);
        --radius-sm: calc(var(--radius) - 4px);
        --radius-md: calc(var(--radius) - 2px);
        --radius-lg: var(--radius);
      }
      :root {
        --radius: 0.625rem;
        --background: oklch(1 0 0);
        --foreground: oklch(0.145 0 0);
        --primary: oklch(0.205 0 0);
        --accent: oklch(0.97 0 0);
        --ring: oklch(0.708 0 0);
      }
      .dark {
        --background: oklch(0.145 0 0);
        --foreground: oklch(0.985 0 0);
        --primary: oklch(0.922 0 0);
        --accent: oklch(0.269 0 0);
        --ring: oklch(0.556 0 0);
      }
    `);
    assert.equal(shadcnDefault.designTokens.colors.primary, "#171717");
    assert.equal(shadcnDefault.designTokens.colors.accent, "#171717", "shadcn's hover grey is not the brand");
    assert.equal(darkValue(shadcnDefault, "color-accent"), "#E5E5E5", "nor is its dark hover grey");
    assert.equal(shadcnDefault.designTokens.radii.md, "10px", "an unreadable calc() does not hide the readable --radius");

    const shadcnColored = analyzeCss(`
      :root { --background: 0 0% 100%; --primary: 221.2 83.2% 53.3%; --accent: 210 40% 96.1%; --ring: 215 20% 65%; }
      .dark { --background: 222.2 84% 4.9%; --primary: 217.2 91.2% 59.8%; --accent: 217.2 32.6% 17.5%; }
    `);
    assert.equal(shadcnColored.designTokens.colors.accent, shadcnColored.designTokens.colors.primary);
    assert.equal(shadcnColored.designTokens.colors.accent, "#2563EB");
    assert.equal(darkValue(shadcnColored, "color-accent"), "#3B82F6");

    const plainTheme = analyzeCss(`
      @import "tailwindcss";
      @theme { --color-background: #fdfcfb; --color-brand: #7c3aed; --color-ink: #1c1917; }
    `);
    assert.equal(plainTheme.designTokens.colors.accent, "#7C3AED");

    const realAccent = analyzeCss(`
      :root { --background: #ffffff; --primary: #111111; --accent: #e4572e; --ring: #2563eb; }
    `);
    assert.equal(realAccent.designTokens.colors.accent, "#E4572E", "a real accent beats a black primary and a blue ring");

    const quietAccent = analyzeCss(":root { --background: #ffffff; --primary: #111111; --accent: #87a08b; }");
    assert.equal(quietAccent.designTokens.colors.accent, "#87A08B", "a muted accent is still the repo's accent");
  });

  await check("3c. A value for print, contrast, motion or one width never replaces the normal one", () => {
    const base = "--background: #ffffff; --primary: #2563eb; --radius: 8px;";
    for (const condition of [
      "print",
      "(prefers-contrast: more)",
      "(forced-colors: active)",
      "(prefers-reduced-motion: reduce)",
      "(min-width: 768px)",
      "screen and (max-width: 40rem)",
      "(prefers-color-scheme: dark) and (prefers-contrast: more)",
    ]) {
      const analysis = analyzeCss(`
        :root { ${base} }
        @media ${condition} { :root { --background: #000001; --primary: #000002; --radius: 0; --only-here: #000003; } }
      `);
      const { light, dark } = analysis.extractedCssVars;
      assert.deepEqual([light["--background"], light["--primary"]], ["#ffffff", "#2563eb"], condition);
      assert.equal(light["--only-here"], undefined, condition);
      assert.deepEqual(dark, {}, condition);
      assert.equal(analysis.designTokens.radii.md, "8px", condition);
      assert.equal(analysis.stats.hasDarkMode, false, condition);
    }
    const container = analyzeCss(`:root { ${base} } @container (min-width: 40rem) { :root { --primary: #000002; } }`);
    assert.equal(container.extractedCssVars.light["--primary"], "#2563eb");

    for (const wrap of [
      (css: string) => `@media screen { ${css} }`,
      (css: string) => `@media not print { ${css} }`,
      (css: string) => `@media print, screen { ${css} }`,
      (css: string) => `@layer base { ${css} }`,
      (css: string) => `@supports (color: oklch(0 0 0)) { ${css} }`,
      (css: string) => `@layer theme { @supports (display: grid) { ${css} } }`,
      (css: string) => css.replace(":root", "@theme").replace("--background", "--color-background"),
    ]) {
      const light = analyzeCss(wrap(":root { --background: #fefce8; }")).extractedCssVars.light;
      assert.equal(light["--background"] ?? light["--color-background"], "#fefce8", wrap("…"));
    }

    for (const dark of [
      "@media (prefers-color-scheme: dark) { :root { --background: #09090b; } }",
      "@media screen and (prefers-color-scheme: dark) { :root { --background: #09090b; } }",
      "@layer base { @media (prefers-color-scheme: dark) { :root { --background: #09090b; } } }",
      ":root { @media (prefers-color-scheme: dark) { --background: #09090b; } }",
      ".dark { --background: #09090b; }",
      "[data-theme='dark'] { --background: #09090b; }",
    ]) {
      const analysis = analyzeCss(`:root { ${base} } ${dark}`);
      assert.equal(analysis.extractedCssVars.light["--background"], "#ffffff", dark);
      assert.equal(analysis.extractedCssVars.dark["--background"], "#09090b", dark);
      assert.equal(analysis.stats.hasDarkMode, true, dark);
    }
    const lightLast = analyzeCss(`
      :root { --background: #09090b; }
      @media (prefers-color-scheme: light) { :root { --background: #ffffff; } }
    `);
    assert.equal(lightLast.extractedCssVars.light["--background"], "#ffffff");
  });

  await check("3d. A component name guessed from a file name is called a guess everywhere", () => {
    const readme = Array.from({ length: 5 }, (_, i) => `docs/page-${i}.md`);
    const analysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/library",
      ref: "abc1234",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "library", dependencies: { react: "19.0.0" } }) },
        { path: "src/components/card.tsx", content: "export function PricingCard() { return <div />; }" },
      ],
      allPaths: ["package.json", "src/components/card.tsx", "src/components/data-grid.tsx", "src/components/nav.tsx", ...readme],
    });
    assert.deepEqual(
      analysis.components.map(({ name, source }) => [name, source]),
      [["PricingCard", "read"], ["DataGrid", "inferred"], ["Nav", "inferred"]],
    );

    const steps = applyAnalysis(initialSetupState(), analysis).steps;
    assert.equal(steps.read.count, "2 of 9 files");
    assert.equal(steps.components.count, "1 read, 2 guessed");

    const summary = { stats: analysis.stats };
    const markup = renderToStaticMarkup(createElement(RepoComponents, { components: analysis.components, summary }));
    const text = markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /1 read from source, 2 guessed from file names/);
    assert.match(text, /2 of 9 files read/);
    assert.equal(text.match(/· guessed/g)?.length, 2);
    assert.doesNotMatch(text, /PricingCard · guessed/);

    const snapshot = { ref: "abc1234", linkedRepo: analysis.linkedRepo, components: analysis.components, routes: [], fonts: [], summary };
    const index = buildAgentRepoIndexPayload({ projectId: "p", snapshot });
    const brief = buildAgentDesignBrief({ designTokens: analysis.designTokens, repoSnapshot: snapshot }).repoContext!;
    for (const payload of [index, brief]) {
      assert.deepEqual(payload.components.map(({ source }) => source), ["read", "inferred", "inferred"]);
      assert.equal(
        payload.componentNote,
        '2 of 9 files read. Component names read from source: 1. Guessed from file names: 2 (source: "inferred"). Open the file with get_repo_file before using a guessed name.',
      );
    }

    // Rows stored before the marks existed: neither read nor guessed is claimed.
    const oldComponents = analysis.components.map(({ name, importPath, filePath }) => ({ name, importPath, filePath }));
    const oldSummary = { stats: { ...analysis.stats, repoFileCount: undefined } };
    const oldText = renderToStaticMarkup(createElement(RepoComponents, { components: oldComponents, summary: oldSummary }));
    assert.match(oldText, /3 found\. Re-sync to see which were read from source\./);
    assert.doesNotMatch(oldText, /guessed|files read/);
    const oldIndex = buildAgentRepoIndexPayload({ projectId: "p", snapshot: { ...snapshot, components: oldComponents, summary: oldSummary } });
    assert.match(oldIndex.componentNote!, /^This sync did not record which files were read/);
    assert.ok(oldIndex.components.every((component) => !("source" in component)));
  });

  const SHADCN_CSS = `@import "tailwindcss";
    :root { --radius: 0.625rem; --background: oklch(1 0 0); --foreground: oklch(0.145 0 0); --card: oklch(1 0 0);
      --primary: oklch(0.205 0 0); --secondary: oklch(0.97 0 0); --muted-foreground: oklch(0.556 0 0);
      --accent: oklch(0.97 0 0); --border: oklch(0.922 0 0); }
    .dark { --background: oklch(0.145 0 0); --foreground: oklch(0.985 0 0); --border: oklch(1 0 0 / 10%); }
    @theme inline { --radius-md: calc(var(--radius) - 2px); --color-background: var(--background); --color-accent: var(--accent); }`;
  type StoredAnalysis = ReturnType<typeof analyzeRepoFiles>;
  const STUDIO_FILLERS = {
    primary: "#111111", secondary: "#2A2A2A", accent: "#4B57DB", background: "#FAFAF8",
    surface: "#FFFFFF", text: "#111111", textMuted: "#6B6B6B", border: "#E5E5E0",
  };
  /** The same repo as analyzer 1.0.0 saved it: every gap filled with Studio's values, no record of which. */
  const asSavedBefore = (analysis: StoredAnalysis): StoredAnalysis => {
    const taste: Record<string, unknown> = { ...analysis.tasteProfile };
    delete taste.repoFound;
    const colors = {
      ...STUDIO_FILLERS,
      ...Object.fromEntries(Object.entries(analysis.found.colors).map(([role, color]) => [role, color!.value])),
    };
    const { background, surface, text, accent, secondary } = colors;
    return {
      ...analysis,
      found: undefined as never,
      designTokens: {
        ...analysis.designTokens,
        colors,
        typography: {
          ...analysis.designTokens.typography,
          fontFamily: analysis.fonts.length > 0 ? analysis.designTokens.typography.fontFamily : "Geist Sans",
        },
        spacing: { unit: 8, scale: { "0": "0", "1": "8px", "2": "16px", "3": "24px", "4": "32px", "6": "48px", "8": "64px" } },
        radii: { sm: "4px", md: "6px", lg: "9px", xl: "12px", full: "9999px" },
        shadows: { sm: "0 1px 2px rgba(0,0,0,0.06)", md: "0 4px 6px -1px rgba(0,0,0,0.1)", lg: "0 10px 15px -3px rgba(0,0,0,0.1)" },
        animation: {
          spring: {
            smooth: { stiffness: 220, damping: 26 },
            snappy: { stiffness: 320, damping: 22 },
            gentle: { stiffness: 160, damping: 28 },
            bouncy: { stiffness: 400, damping: 16 },
          },
        },
      },
      tasteProfile: {
        ...taste,
        summary: analysis.suggestedBrief,
        confidence: 0.85,
        adjectives: ["light-editorial", "structured", "custom-css"],
        archetypeMatch: "Design-Engineered Web App",
        archetypeConfidence: 0.85,
        colorBehavior: {
          ...(taste.colorBehavior as object),
          suggestedColors: { background, surface, text, accent, secondary },
        },
      },
    };
  };
  /** One project on a fake Convex. `sync` imports, `brief` is what get_design_brief builds from the stored rows. */
  const repoProject = async (name: string) => {
    installConvexAuthStub();
    const [githubRepos, memory, designState] = await Promise.all([
      import("../convex/githubRepos"), import("../convex/designMemory"), import("../convex/designState"),
    ]);
    const db = new FakeConvex();
    const owner = seedOwner(db, name);
    db.as(owner.userId);
    const projectId = owner.projectId as string;
    const effective = () => loadEffectiveAgentDesignState({
      projectId, auth: {} as never, loadSnapshot: () => db.run(memory.getSnapshot, { projectId }),
    });
    return {
      sync: (analysis: StoredAnalysis) => saveRepoBootstrap(
        { mutation: (_ref: unknown, args: Record<string, unknown>) => db.run(githubRepos.saveProjectRepoBootstrap, args) } as never,
        projectId as never,
        analysis,
      ),
      layer: async () => (await db.run(memory.getSnapshot, { projectId })).tasteLayers.find((row: { kind: string }) => row.kind === "derived"),
      setTaste: (tasteProfile: unknown) => db.run(designState.save, { projectId, tasteProfile }),
      taste: async () => (await db.run(designState.get, { projectId }))?.tasteProfile,
      setLayer: (layer: Record<string, unknown>) => db.run(memory.saveTasteLayer, { projectId, kind: "derived", ...layer }),
      effective,
      brief: async () => {
        const state = await effective();
        return buildAgentDesignBrief({
          tasteProfile: state.effectiveTaste, layeredTaste: state.layeredTaste,
          designTokens: state.effectiveTokens, tokensAlreadyLayered: true,
          repoSnapshot: await db.run(githubRepos.getProjectRepoSnapshot, { projectId }),
        });
      },
    };
  };
  const STUDIO_COLORS = /#4B57DB|#FAFAF8|#E5E5E0|Geist Sans/i;

  await check("3e. A repo with no colors is told so, and Studio's own never stand in for them", async () => {
    const analysis = analyzeCss("body { margin: 0; }");
    assert.deepEqual(analysis.found, { colors: {}, fonts: [], radius: null });
    assert.ok(isDefaultDesignTokens(analysis.designTokens), "values to draw with are the neutral defaults");
    assert.doesNotMatch(JSON.stringify(analysis), STUDIO_COLORS);
    const markup = renderToStaticMarkup(createElement(AnalysisPreview, { analysis }));
    assert.match(markup, /No color variables found\./);
    assert.match(markup, /No fonts found\./);
    assert.doesNotMatch(markup, /background-color/);
    assert.equal(applyAnalysis(initialSetupState(), analysis).steps.tokens.count, "None found");

    const project = await repoProject("empty-repo");
    await project.sync(analysis);
    const layer = await project.layer();
    assert.deepEqual(layer.provenance, [{ source: "fallback", confidence: 0 }], "nothing was measured");
    assert.ok(isRepoSeedLayer(layer), "a later sync may still replace it");

    const brief = await project.brief();
    assert.equal(
      brief.tasteSummary.summary,
      "No taste profile yet. No color variables found in the files Studio read. No fonts found. No corner radius variable found. The token values are neutral placeholders, so choose colors and type that fit the brief.",
    );
    assert.match(brief.repoContext!.designNote!, /^No color variables found in the files Studio read\. No fonts found\. No corner radius variable found\. These token values are neutral placeholders, so choose your own: /);
    assert.deepEqual([...brief.directives.hard, ...brief.directives.soft], [], "nothing tells the agent what to follow");
    assert.deepEqual([brief.targets.palette, brief.targets.headingFont, brief.targets.bodyFont], [[], null, null]);
    assert.doesNotMatch(JSON.stringify(brief), STUDIO_COLORS);

    const { layeredTaste, effectiveTokens, effectiveTaste } = await project.effective();
    assert.equal(effectiveTaste, null);
    assert.match(buildDesignTreePrompt(effectiveTokens, "A bakery site", "Bakery", { layeredTaste }), /## Palette and Type \(your choice\)/);

    const seen = buildSpatialEyesContext({
      items: [], bounds: { x: 0, y: 0, width: 10, height: 10 }, effectiveDesignState: await project.effective(),
    }).tasteSummary!;
    assert.deepEqual([seen.palette, seen.density, seen.colorMode], [[], null, null]);
    const box = { width: 200, height: 100, background: "#ffffff", borderRadius: 40 };
    assert.deepEqual(inspectorTaste(box, "frame", await project.taste()).hints, [], "unknown corners correct nobody");

    const card = renderToStaticMarkup(createElement(TasteCard, {
      tasteProfile: await project.taste(), fidelityMode: "balanced", onFidelityChange() {}, onRefresh() {},
      isRefreshing: false, refreshError: false, hasReferences: false,
    }));
    assert.match(card, /No color variables or fonts found in the files Studio read\./);
    assert.doesNotMatch(card, /85%|Design-Engineered|Density|Hero:|CTA/);

    await project.sync(analyzeCss(":root { --background: #101010; --primary: #ff5500; }"));
    assert.equal((await project.taste()).repoFound.colors.accent.value, "#FF5500", "colors added later arrive on the next sync");
  });

  await check("3f. Only what the repo sets is claimed, with its source", async () => {
    // Set to exactly what Studio used to fill in: still the repo's own values.
    const same = analyzeCss(":root { --background: #fafaf8; --surface: #ffffff; --foreground: #111111; --accent: #4b57db; }");
    assert.deepEqual(same.found.colors.background, { value: "#FAFAF8", from: "--background in src/index.css" });
    assert.deepEqual(same.found.colors.accent, { value: "#4B57DB", from: "--accent in src/index.css" });
    const sameColors = await repoProject("same-colors");
    await sameColors.sync(same);
    const sameBrief = await sameColors.brief();
    assert.deepEqual(sameBrief.targets.palette, ["#fafaf8", "#ffffff", "#111111", "#4b57db"]);
    assert.match(sameBrief.repoContext!.designNote!, /accent #4B57DB \(--accent in src\/index\.css\)/);

    const some = await repoProject("some-colors");
    await some.sync(analyzeCss(":root { --brand: #e11d48; }"));
    const partial = await some.brief();
    assert.deepEqual(partial.directives.hard, [], "a start is not a rule");
    assert.deepEqual(partial.directives.soft.map((d) => d.rule), [
      "Keep the colors found in this repo: accent #E11D48, primary #E11D48. Not found: background, surface, text, muted text, secondary, border. Choose those to fit. Their token values are placeholders.",
    ]);
    assert.deepEqual(partial.targets.palette, [], "colors the agent has to choose cannot fail a palette check");
    assert.equal(partial.tasteSummary.colorMode, null);
    assert.match(partial.repoContext!.designNote!, /choose your own: secondary, background, surface, text, textMuted, border, fontFamily, radii\./);

    const shop = await repoProject("shadcn");
    const shadcn = analyzeCss(SHADCN_CSS, [{
      path: "app/layout.tsx",
      content: `import { Geist, Geist_Mono } from "next/font/google"; const a = Geist({ subsets: ["latin"] }); const b = Geist_Mono({ subsets: ["latin"] }); export default function L() { return null; }`,
    }]);
    assert.equal(darkValue(shadcn, "color-border"), "#232323", "a 10% white line is drawn as it looks, not as white");
    await shop.sync(shadcn);
    const brief = await shop.brief();
    assert.deepEqual(brief.directives.hard.map((d) => d.rule), [
      "Primary palette MUST use only: #FFFFFF, #FFFFFF, #0A0A0A, #171717, #F5F5F5",
      "Heading font MUST be: Geist",
      "Corner radius found in this repo: 10px",
    ], "a code font is not the body font");
    assert.deepEqual(brief.directives.soft.map((d) => d.dimension), ["colorMode"], "no invented layout, imagery or CTA rules");
    assert.deepEqual([brief.tasteSummary.archetype, brief.tasteSummary.density, brief.tasteSummary.adjectives], [null, null, []]);
    assert.doesNotMatch(brief.repoContext!.designNote!, /placeholder/, "nothing is missing");
    assert.match(brief.repoContext!.designNote!, /Studio did not read type scale, spacing, shadows or motion from the repo/);

    const contract = JSON.stringify(buildDesignContract({
      projectId: "p", projectName: "Shop", state: createEmptyCanvas(),
      tasteProfile: await shop.taste(), designTokens: (await shop.effective()).effectiveTokens,
    }));
    assert.match(contract, /Colors found in this repo: background #FFFFFF/);
    assert.doesNotMatch(contract, /grid behavior|CTA tone: technical|archetype logic/);
  });

  await check("3g. A project synced before findings were recorded keeps its real colors and drops Studio's", async () => {
    const empty = await repoProject("old-empty");
    const oldEmpty = asSavedBefore(analyzeCss("body { margin: 0; }"));
    assert.match(JSON.stringify(oldEmpty.designTokens), STUDIO_COLORS, "the fixture holds Studio's fillers");
    const provenance = [{ source: "measured", confidence: 0.85 }];
    // With the origin marker, and as rows were before it existed.
    for (const origin of ["repo-seed", undefined]) {
      await empty.sync(oldEmpty);
      await empty.setLayer({ data: { ...oldEmpty.tasteProfile, origin }, provenance });
      const brief = await empty.brief();
      assert.doesNotMatch(JSON.stringify(brief), STUDIO_COLORS);
      assert.match(brief.tasteSummary.summary, /No color variables found in the files Studio read\./);
      assert.match(brief.repoContext!.designNote!, /Re-sync the project to be sure\./);
    }
    // An open tab from before the update still sends the old shape.
    await empty.sync(oldEmpty);
    assert.deepEqual((await empty.layer()).provenance, [{ source: "fallback", confidence: 0 }]);

    const branded = await repoProject("old-branded");
    await branded.sync(asSavedBefore(analyzeCss(":root { --background: #fafaf8; --primary: #e11d48; }")));
    const brief = await branded.brief();
    assert.match(brief.repoContext!.designNote!, /background #FAFAF8 \(--background\)/, "a variable proves the color is the repo's");
    assert.match(brief.repoContext!.designNote!, /accent #E11D48 \(--primary\)/);
    assert.equal(brief.tokens.colors.background, "#FAFAF8");
    assert.equal(brief.tokens.colors.border, "#E5E5E5", "Studio's border gives way to a neutral");
    assert.match(brief.repoContext!.designNote!, /choose your own: [^.]*border/);

    // A designer's profile that happens to hold the same colors is theirs: no re-sync may touch it.
    const designer = await repoProject("old-designer");
    await designer.sync(oldEmpty);
    await designer.setLayer({ data: { ...oldEmpty.tasteProfile, origin: undefined, summary: "Mine" }, provenance: [] });
    await designer.sync(analyzeCss(":root { --primary: #e11d48; }"));
    const kept = await designer.taste();
    assert.equal(kept.summary, "Mine");
    assert.equal(kept.colorBehavior.suggestedColors.accent, "#4B57DB");

    // Corrections made on top of a seed survive, and they count as taste.
    await empty.setTaste({ ...(await empty.taste()), userOverrides: { palette: ["#4B57DB", "#FFFFFF"] } });
    await empty.sync(analyzeCss("body { margin: 0; }"));
    const corrected = await empty.brief();
    assert.deepEqual(corrected.targets.palette, ["#4b57db", "#ffffff"]);
    assert.doesNotMatch(JSON.stringify(corrected.directives), /Choose a palette/, "the designer already chose one");
  });

  await check("3h. Colors under the repo's own names are kept and passed on, never called missing", async () => {
    const TRAIL = ":root { --color-page: #f4f1ea; --color-ink: #22301f; --color-moss: #4f6f3a; }";
    const trail = analyzeCss(TRAIL);
    assert.deepEqual(trail.found.colors, {}, "no name says what its color is for");
    assert.deepEqual(trail.found.named, [
      { name: "--color-page", value: "#F4F1EA", from: "--color-page in src/index.css" },
      { name: "--color-ink", value: "#22301F", from: "--color-ink in src/index.css" },
      { name: "--color-moss", value: "#4F6F3A", from: "--color-moss in src/index.css" },
    ]);
    const project = await repoProject("trail");
    await project.sync(trail);
    const brief = await project.brief();
    assert.match(brief.repoContext!.designNote!, /^Colors it names without saying what they are for: #F4F1EA \(--color-page in src\/index\.css\), /);
    assert.deepEqual(brief.directives.hard, []);
    assert.match(brief.directives.soft[0]!.rule, /^Build the palette from the colors this repo names: --color-page #F4F1EA, --color-ink #22301F, --color-moss #4F6F3A\./);
    assert.doesNotMatch(JSON.stringify(brief), /No color/);
    const card = renderToStaticMarkup(createElement(TasteCard, {
      tasteProfile: await project.taste(), fidelityMode: "balanced", onFidelityChange() {}, onRefresh() {},
      isRefreshing: false, refreshError: false, hasReferences: false,
    }));
    assert.match(card, /title="#4F6F3A"/, "the card shows them");
    assert.match(card, /No fonts found in the files Studio read\./);

    const some = analyzeCss(":root { --brand: #e11d48; --cream: #fbf7f0; --cream-2: #fbf7f0; }").found;
    assert.deepEqual(some.named!.map(({ name }) => name), ["--cream"], "each color once, and none that fills a role");
    const darkOnly = analyzeCss(".dark { --background: #09090b; --primary: #f97316; }").found;
    assert.deepEqual(darkOnly.named!.map(({ value }) => value), ["#09090B", "#F97316"], "an app that names only its dark colors");
    assert.equal(analyzeCss(SHADCN_CSS).found.named, undefined, "a whole palette needs no list");

    const old = await repoProject("old-trail");
    await old.sync(asSavedBefore(trail));
    assert.match((await old.brief()).repoContext!.designNote!, /--color-moss #4F6F3A/, "also from a sync before this was recorded");
    const oldBrand = await repoProject("old-brand");
    const savedBrand = asSavedBefore(analyzeCss(":root { --brand: #b4532a; }"));
    savedBrand.designTokens.colors.accent = STUDIO_FILLERS.accent;
    await oldBrand.sync(savedBrand);
    assert.equal((await oldBrand.brief()).tokens.colors.accent, "#B4532A", "the token agrees with the note");
  });

  await check("3i. Pale accents, color scales, square corners, page fonts and shared themes are read", async () => {
    const accent = (css: string) => analyzeCss(`:root { --background: #fff; ${css} }`).found.colors.accent?.value;
    assert.equal(accent("--primary: #2b2b2b; --accent: #e8dcc4; --ring: #2563eb;"), "#E8DCC4", "sand is the accent of a grey app");
    assert.equal(accent("--accent: #e8dcc4; --ring: #2563eb;"), "#E8DCC4", "a focus ring does not replace it");
    assert.equal(accent("--primary: #1d9bf0; --accent: #e3ecf6;"), "#1D9BF0", "a wash behind a hovered row is not the accent");
    assert.equal(accent("--primary: #4f46e5; --accent: #fde68a;"), "#FDE68A", "a light yellow is");
    assert.equal(accent("--primary: #171717; --accent: #f1f5f9;"), "#171717");

    const scale = analyzeCss("body { margin: 0; }", [{
      path: "tailwind.config.js",
      content: 'module.exports = { theme: { extend: { colors: { primary: { 50: "#eef2ff", 500: "#6366f1", 600: "#4f46e5" } } } } }',
    }]);
    assert.equal(scale.found.colors.primary!.value, "#6366F1");

    const { radii } = analyzeCss(":root { --radius: 0; }").designTokens;
    assert.deepEqual([radii.sm, radii.md, radii.lg, radii.xl], ["0px", "0px", "0px", "0px"]);
    assert.deepEqual(analyzeCss('/* body { font-family: Comic; } */ html, body { margin: 0; font-family: "Lora", serif; }').found.fonts, ["Lora"]);
    assert.deepEqual(analyzeCss("body { font-family: system-ui, sans-serif; } .tbody { font-family: Nope; }").found.fonts, []);

    assert.ok(isAllowlistedRepoPath("packages/ui/src/styles/globals.css", "apps/web"));
    assert.ok(!isAllowlistedRepoPath("apps/docs/src/globals.css", "apps/web"), "another app's styles are not this app's");

    const flat = await repoProject("flat");
    await flat.sync(analyzeCss(":root { --background: #fff; --card: #f8f8f8; --foreground: #111; --brand: #b4532a; }"));
    const { directives, repoContext } = await flat.brief();
    assert.match(directives.hard[0]!.rule, /MUST use only/);
    assert.match(repoContext!.designNote!, /build what you need from the values found above: /);
    assert.doesNotMatch(repoContext!.designNote!, /choose your own/, "the note does not contradict the rule");
  });

  await check("4. analyzeRepoFiles on Tailwind v3 tailwind.config.ts + Vite React + src/pages/", () => {
    const analysis = analyzeRepoFiles({
      source: "folder-upload",
      fullName: "acme/vite-dashboard",
      files: [
        {
          path: "package.json",
          content: JSON.stringify({
            name: "vite-dashboard",
            dependencies: {
              react: "^18.3.1",
              "react-dom": "^18.3.1",
            },
            devDependencies: {
              vite: "^5.4.0",
              tailwindcss: "^3.4.14",
            },
          }),
        },
        {
          path: "tailwind.config.ts",
          content: `
            export default {
              darkMode: "class",
              theme: {
                extend: {
                  colors: {
                    primary: "#0f766e",
                    accent: "#f59e0b",
                    background: "#fafaf9",
                  },
                  fontFamily: {
                    sans: ["Inter", "sans-serif"],
                    mono: ["Fira Code", "monospace"],
                  },
                  borderRadius: {
                    lg: "10px",
                  },
                },
              },
            };
          `,
        },
        {
          path: "src/index.css",
          content: `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n`,
        },
        {
          path: "src/components/MetricCard.tsx",
          content: `export const MetricCard = ({ title }: { title: string }) => <div>{title}</div>;`,
        },
      ],
      allPaths: [
        "package.json",
        "tailwind.config.ts",
        "src/index.css",
        "src/pages/Home.tsx",
        "src/pages/Billing.tsx",
        "src/components/MetricCard.tsx",
      ],
    });

    assert.equal(analysis.framework, "vite-react");
    assert.equal(analysis.tailwindVersion, "v3");
    assert.ok(analysis.routes.some((r) => /home/i.test(r.path)));
    assert.ok(analysis.routes.some((r) => /billing/i.test(r.path)));
    assert.ok(analysis.components.some((c) => c.name === "MetricCard"));
  });

  await check("5. CSS var XSS/injection & secret-value rejection", () => {
    const analysis = analyzeRepoFiles({
      source: "folder-upload",
      fullName: "acme/untrusted-repo",
      files: [
        {
          path: ".env",
          content: `STRIPE_SECRET=sk_live_51SuperSecret999999\n`,
        },
        {
          path: "src/app/globals.css",
          content: `
            :root {
              --safe-accent: #2563eb;
              --xss-url: url(https://evil.example/leak);
              --xss-tag: #fff</style><script>alert(1)</script>;
              --xss-semi: "#fff; background: red";
              --xss-expr: expression(alert(1));
              --leaked-key: sk_live_51AbCdEfGhIjKlMnOp;
              --leaked-ghp: ghp_1234567890abcdef123456;
            }
          `,
        },
      ],
    });

    const lightVars = analysis.extractedCssVars.light;
    assert.equal(lightVars["--safe-accent"], "#2563eb");
    assert.equal(lightVars["--xss-url"], undefined);
    assert.equal(lightVars["--xss-tag"], undefined);
    assert.equal(lightVars["--xss-semi"], undefined);
    assert.equal(lightVars["--xss-expr"], undefined);
    assert.equal(lightVars["--leaked-key"], undefined);
    assert.equal(lightVars["--leaked-ghp"], undefined);

    const serialized = JSON.stringify(analysis);
    assert.ok(!serialized.includes("sk_live_"), "secret token stripped from output");
    assert.ok(!serialized.includes("ghp_123456"), "GitHub PAT stripped from output");
    assert.ok(!serialized.includes("</style>"), "XSS tag stripped from output");
    assert.ok(!serialized.includes("evil.example"), "url(...) payload stripped from output");

    for (const v of analysis.variableStore.variables) {
      assert.ok(isSafeCssVarName(v.cssVar), `unsafe cssVar emitted: ${v.cssVar}`);
      for (const val of Object.values(v.values)) {
        if (v.type === "color") {
          assert.ok(isSafeVariableColor(String(val)), `unsafe color emitted: ${String(val)}`);
        }
      }
    }
  });

  await check("6. GitHub App security: read-only permissions & HMAC state verification", () => {
    assert.deepEqual(
      assertReadOnlyGithubPermissions({ contents: "read", metadata: "read" }),
      { contents: "read", metadata: "read" },
    );
    assert.throws(
      () => assertReadOnlyGithubPermissions({ contents: "write", metadata: "read" }),
      /GITHUB_WRITE_SCOPE_FORBIDDEN/,
    );
    assert.throws(
      () => assertReadOnlyGithubPermissions({ contents: "admin", metadata: "read" }),
      /GITHUB_WRITE_SCOPE_FORBIDDEN/,
    );
    assert.throws(
      () => assertReadOnlyGithubPermissions({ metadata: "read" }),
      /GITHUB_READ_ONLY_PERMISSION_REQUIRED/,
    );

    const testSecret = "proof-test-github-oauth-secret-value";
    const t0 = 1_700_000_000_000;
    const state = signGithubOAuthState(
      {
        userId: "user_123",
        returnTo: "/home?tab=repos",
        nowMs: t0,
        ttlMs: 60_000,
      },
      testSecret,
    );

    const verified = verifyGithubOAuthState(state, {
      expectedUserId: "user_123",
      nowMs: t0 + 5_000,
      secret: testSecret,
    });
    assert.ok(verified);
    assert.equal(verified.userId, "user_123");
    assert.equal(verified.returnTo, "/home?tab=repos");

    // Wrong user rejected
    assert.equal(
      verifyGithubOAuthState(state, {
        expectedUserId: "user_other",
        nowMs: t0 + 5_000,
        secret: testSecret,
      }),
      null,
    );

    // Tampered signature/payload rejected
    const [p, s] = state.split(".");
    const tampered = `${p}.${s!.slice(0, -1)}${s!.endsWith("a") ? "b" : "a"}`;
    assert.equal(
      verifyGithubOAuthState(tampered, {
        expectedUserId: "user_123",
        nowMs: t0 + 5_000,
        secret: testSecret,
      }),
      null,
    );

    // Expired state rejected
    assert.equal(
      verifyGithubOAuthState(state, {
        expectedUserId: "user_123",
        nowMs: t0 + 60_001,
        secret: testSecret,
      }),
      null,
    );

    // Open-redirect returnTo is sanitized by signGithubOAuthState
    const evilRedirectState = signGithubOAuthState(
      { userId: "user_123", returnTo: "https://evil.example/phish", nowMs: t0 },
      testSecret,
    );
    const safeVerified = verifyGithubOAuthState(evilRedirectState, {
      expectedUserId: "user_123",
      nowMs: t0 + 1_000,
      secret: testSecret,
    });
    assert.equal(safeVerified?.returnTo, "/home");
  });

  await check("7. MCP repo auto-bind resolution, monorepo rootPath tie-break, git origin helper, brief repoContext, and docs/registry sync", async () => {
    const monorepoProjects = [
      {
        id: "proj-docs",
        linkedRepo: { fullName: "acme/mono", repoKey: "github.com/acme/mono", rootPath: "apps/docs" },
        linkedRepoKey: "github.com/acme/mono",
        updatedAt: 200,
      },
      {
        id: "proj-web",
        linkedRepo: { fullName: "acme/mono", repoKey: "github.com/acme/mono", rootPath: "apps/web" },
        linkedRepoKey: "github.com/acme/mono",
        updatedAt: 100,
      },
      {
        id: "proj-root",
        linkedRepo: { fullName: "acme/mono", repoKey: "github.com/acme/mono" },
        linkedRepoKey: "github.com/acme/mono",
        updatedAt: 50,
      },
      {
        id: "proj-other",
        linkedRepo: { fullName: "acme/other", repoKey: "github.com/acme/other" },
        linkedRepoKey: "github.com/acme/other",
        updatedAt: 500,
      },
    ];

    assert.deepEqual(
      resolveRepoMatchedProjectId(monorepoProjects, "https://github.com/acme/mono.git", "./apps/web/"),
      { matchedProjectId: "proj-web", matchedRepoKey: "github.com/acme/mono" },
    );
    assert.deepEqual(
      resolveRepoMatchedProjectId(monorepoProjects, "git@github.com:acme/mono.git"),
      { matchedProjectId: "proj-root", matchedRepoKey: "github.com/acme/mono" },
    );
    assert.deepEqual(
      resolveRepoMatchedProjectId(monorepoProjects, "acme/other"),
      { matchedProjectId: "proj-other", matchedRepoKey: "github.com/acme/other" },
    );
    assert.deepEqual(
      resolveRepoMatchedProjectId(monorepoProjects, "acme/unknown"),
      { matchedProjectId: null, matchedRepoKey: "github.com/acme/unknown" },
    );

    // IDE extension git origin helper strips credentials and reads .git/config
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "studio-os-git-origin-"));
    try {
      mkdirSync(path.join(tmpDir, ".git"), { recursive: true });
      writeFileSync(
        path.join(tmpDir, ".git", "config"),
        `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://x-access-token:ghp_secret999@github.com/Acme/Studio.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
      );
      const repoKey = await readGitOriginRepoKey(tmpDir);
      assert.equal(repoKey, "github.com/acme/studio");
      assert.equal(normalizeGitRepoKey("git@github.com:Acme/Studio.git"), "github.com/acme/studio");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    // Brief includes compact repoContext when repoSnapshot is passed
    const brief = buildAgentDesignBrief({
      designTokens: {
        colors: {
          primary: "#111827",
          secondary: "#6366f1",
          accent: "#4f46e5",
          background: "#ffffff",
          surface: "#f8fafc",
          text: "#0f172a",
          textMuted: "#64748b",
          border: "#e2e8f0",
        },
        typography: {
          fontFamily: "Plus Jakarta Sans",
          scale: {
            xs: "12px",
            sm: "14px",
            base: "16px",
            lg: "18px",
            xl: "20px",
            "2xl": "24px",
            "3xl": "30px",
            "4xl": "36px",
          },
          weights: { normal: 400, medium: 500, semibold: 600, bold: 700 },
          lineHeight: { tight: "1.2", normal: "1.5", relaxed: "1.75" },
        },
        spacing: { unit: 8, scale: { sm: "8px", md: "16px", lg: "24px" } },
        radii: { sm: "4px", md: "8px", lg: "12px", xl: "16px", full: "9999px" },
        shadows: {
          sm: "0 1px 2px rgba(0,0,0,0.05)",
          md: "0 4px 6px rgba(0,0,0,0.08)",
          lg: "0 10px 15px rgba(0,0,0,0.1)",
        },
        animation: {
          spring: {
            smooth: { stiffness: 120, damping: 20 },
            snappy: { stiffness: 300, damping: 25 },
            gentle: { stiffness: 80, damping: 18 },
            bouncy: { stiffness: 250, damping: 12 },
          },
        },
      },
      repoSnapshot: {
        fullName: "acme/design-app",
        framework: "nextjs-app",
        tailwindVersion: "v4",
        fonts: [{ family: "Plus Jakarta Sans", source: "next/font/google", weights: ["400", "700"] }],
        routes: [{ path: "/", kind: "app-router" }],
        components: [{ name: "Button", importPath: "@/components/ui/button" }],
      },
    });
    assert.equal(brief.repoContext?.fullName, "acme/design-app");
    assert.equal(brief.repoContext?.framework, "nextjs-app");
    assert.equal(brief.repoContext?.components[0]?.importPath, "@/components/ui/button");

    // Verify 37 registered tools preserved + open_canvas / list_projects support repo auto-bind
    const registered = new Map<
      string,
      { config: { inputSchema?: Record<string, unknown>; _meta?: Record<string, unknown> }; handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown> }
    >();
    const mockServer = {
      registerTool: (
        name: string,
        config: { inputSchema?: Record<string, unknown>; _meta?: Record<string, unknown> },
        handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>,
      ) => {
        registered.set(name, { config, handler });
      },
    } as unknown as McpServer;

    const apiCalls: Array<{ path: string; body: unknown }> = [];
    registerStudioOsMcpTools(mockServer, () => ({
      apiBase: "https://studio-os.io",
      headers: { Authorization: "Bearer test" },
      dispatch: async (reqPath, init) => {
        const parsedBody = init.body ? JSON.parse(init.body) : {};
        apiCalls.push({ path: reqPath, body: parsedBody });
        if (reqPath === "/api/agent/projects") {
          return new Response(
            JSON.stringify({
              projects: [
                {
                  id: "proj-bound-repo",
                  name: "Bound App",
                  slug: "bound-app",
                  updatedAt: 100,
                  linkedRepo: { source: "github", fullName: "acme/bound-app", repoKey: "github.com/acme/bound-app" },
                  linkedRepoKey: "github.com/acme/bound-app",
                },
              ],
              matchedProjectId: "proj-bound-repo",
              matchedRepoKey: "github.com/acme/bound-app",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            projectId: "proj-bound-repo",
            projectName: "Bound App",
            revision: 3,
            canvasUrl: "https://studio-os.io/canvas?project=bound-app",
            summary: { items: [], pendingDirections: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    }));

    assert.equal(
      registered.size,
      MCP_TOOL_COUNTS.total,
      `MCP tool registry must retain exactly ${MCP_TOOL_COUNTS.total} tools`,
    );
    assert.ok("repo" in (registered.get("list_projects")?.config.inputSchema ?? {}));
    assert.ok("rootPath" in (registered.get("list_projects")?.config.inputSchema ?? {}));
    assert.ok("repo" in (registered.get("open_canvas")?.config.inputSchema ?? {}));
    assert.ok("rootPath" in (registered.get("open_canvas")?.config.inputSchema ?? {}));

    const openRes = (await registered.get("open_canvas")!.handler(
      { repo: "https://github.com/acme/bound-app.git" },
      {},
    )) as { structuredContent: Record<string, unknown> };
    assert.equal(openRes.structuredContent.projectId, "proj-bound-repo");
    assert.equal(
      (openRes.structuredContent.linkedRepo as { fullName?: string } | undefined)?.fullName,
      "acme/bound-app",
    );
    assert.equal(apiCalls[0]?.path, "/api/agent/projects");
    assert.equal(apiCalls[1]?.path, "/api/agent/canvas");

    const docFiles = [
      "extensions/cursor/skills/studio-canvas/SKILL.md",
      "extensions/claude/skills/studio-canvas/SKILL.md",
      "extensions/antigravity/skills/studio-canvas/SKILL.md",
      "extensions/gemini/skills/studio-canvas/SKILL.md",
      "extensions/gemini/GEMINI.md",
    ];
    for (const docPath of docFiles) {
      const content = readRepoFile(docPath);
      assert.ok(content.includes("`list_projects`"), `${docPath} mentions list_projects`);
      assert.ok(content.includes("`open_canvas`"), `${docPath} mentions open_canvas`);
      assert.ok(content.includes("`repo`"), `${docPath} documents repo auto-match parameter`);
    }
  });

  await check("8. Convex security & cascade checks", () => {
    const schema = readRepoFile("convex/schema.ts");
    assert.ok(schema.includes("githubInstallations"), "convex/schema.ts defines githubInstallations");
    assert.ok(schema.includes("repoSnapshots"), "convex/schema.ts defines repoSnapshots");
    assert.ok(schema.includes("by_owner_repo_key"), "convex/schema.ts defines by_owner_repo_key index");

    const projects = readRepoFile("convex/projects.ts");
    assert.ok(
      projects.includes('"repoSnapshots"') || projects.includes("repoSnapshots"),
      "convex/projects.ts includes repoSnapshots in PROJECT_CHILD_TABLES",
    );

    const githubRepos = readRepoFile("convex/githubRepos.ts");
    assert.match(
      githubRepos,
      /import\s*\{[^}]*\bassertServiceSecret\b[^}]*\}\s*from\s*["']\.\/authHelpers["']/,
      "convex/githubRepos.ts imports assertServiceSecret from ./authHelpers",
    );

    const providerTokens = readRepoFile("convex/providerTokens.ts");
    assert.match(
      providerTokens,
      /import\s*\{[^}]*\bassertServiceSecret\b[^}]*\}\s*from\s*["']\.\/authHelpers["']/,
      "convex/providerTokens.ts imports assertServiceSecret from ./authHelpers",
    );
  });

  await check("9. GitHub App auth mode, manifest builder, popup OAuth state & strict public repo parser", () => {
    const githubEnvKeys = [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "GITHUB_APP_SLUG",
    ] as const;
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of githubEnvKeys) {
      savedEnv[key] = process.env[key];
    }

    try {
      for (const key of githubEnvKeys) {
        delete process.env[key];
      }
      assert.equal(getGithubAuthMode(), "none");
      assert.equal(isGithubAppConfigured(), false);

      // A client ID and secret alone configure nothing: the GitHub App is the one way in.
      process.env.GITHUB_CLIENT_ID = "app-client-id";
      process.env.GITHUB_CLIENT_SECRET = "app-client-secret";
      assert.equal(getGithubAuthMode(), "none");
      assert.equal(isGithubAppConfigured(), false);

      process.env.GITHUB_APP_ID = "123456";
      process.env.GITHUB_APP_PRIVATE_KEY = "-----BEGIN RSA PRIVATE KEY-----\\nTEST\\n-----END RSA PRIVATE KEY-----";
      process.env.GITHUB_APP_SLUG = "studio-os-app";
      assert.equal(getGithubAuthMode(), "github-app");
      assert.equal(isGithubAppConfigured(), true);
    } finally {
      for (const key of githubEnvKeys) {
        if (savedEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = savedEnv[key];
        }
      }
    }

    const popupSecret = "proof-popup-oauth-secret";
    const t0 = 1_700_000_000_000;
    const popupState = signGithubOAuthState(
      { userId: "u1", returnTo: "/home", popup: true, nowMs: t0 },
      popupSecret,
    );
    const verifiedPopup = verifyGithubOAuthState(popupState, {
      expectedUserId: "u1",
      nowMs: t0 + 1_000,
      secret: popupSecret,
    });
    assert.ok(verifiedPopup);
    assert.equal(verifiedPopup.userId, "u1");
    assert.equal(verifiedPopup.returnTo, "/home");
    assert.equal(verifiedPopup.popup, true);

    const manifest = buildGithubAppManifest("https://studio-os.io");
    assert.equal(manifest.request_oauth_on_install, true);
    assert.deepEqual(manifest.default_permissions, {
      contents: "read",
      metadata: "read",
      deployments: "read",
    });
    assert.equal(manifest.redirect_url, "https://studio-os.io/api/auth/github/manifest-callback");
    assert.deepEqual(manifest.callback_urls, ["https://studio-os.io/api/auth/github/callback"]);
    assert.equal(manifest.hook_attributes.url, "https://studio-os.io/api/auth/github/callback");

    // Verify manifest-callback route exists and sets no-store + exchanges code
    const manifestCallbackSource = readRepoFile("app/api/auth/github/manifest-callback/route.ts");
    assert.ok(manifestCallbackSource.includes("exchangeGithubAppManifestCode"));
    assert.ok(manifestCallbackSource.includes("no-store"));

    // Link header parser accepts only https://api.github.com next URLs
    assert.equal(
      parseNextGithubLinkUrl(
        '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"',
      ),
      "https://api.github.com/user/repos?page=2",
    );
    assert.equal(
      parseNextGithubLinkUrl('<https://evil.example.com/user/repos?page=2>; rel="next"'),
      null,
    );

    // Strict public repo parser: valid inputs
    assert.equal(parsePublicGithubRepo("vercel/next.js"), "vercel/next.js");
    assert.equal(parsePublicGithubRepo("https://github.com/vercel/next.js"), "vercel/next.js");
    assert.equal(parsePublicGithubRepo("https://github.com/vercel/next.js.git"), "vercel/next.js");
    assert.equal(parsePublicGithubRepo("github.com/acme/web-app/"), "acme/web-app");

    // Strict public repo parser: rejected inputs
    assert.equal(parsePublicGithubRepo("https://evil.com/vercel/next.js"), null);
    assert.equal(parsePublicGithubRepo("http://github.com/vercel/next.js"), null);
    assert.equal(parsePublicGithubRepo("https://tok@github.com/vercel/next.js"), null);
    assert.equal(parsePublicGithubRepo("https://github.com/vercel/next.js/tree/main"), null);
    assert.equal(parsePublicGithubRepo("../secret/repo"), null);
  });

  await check("10. Popup postMessage origin isolation, read-only disclosure, rate-limit surface & UI invariants", async () => {
    const callbackSource = readRepoFile("app/api/auth/github/callback/route.ts");
    assert.ok(
      !/postMessage\([^)]*,\s*["']\*["']\s*\)/.test(callbackSource),
      "callback route must NEVER use wildcard postMessage(..., '*')",
    );
    assert.ok(
      callbackSource.includes("JSON.stringify(origin)") &&
        callbackSource.includes("targetOrigin") &&
        callbackSource.includes("window.opener.postMessage(payload, targetOrigin)"),
      "callback route must postMessage using exact serialized origin",
    );
    assert.ok(
      callbackSource.includes("\\\\u003c"),
      "callback route must escape '<' as \\u003c in serialized inline script JSON",
    );

    // The connect URL never asks for an OAuth scope: access comes from the App's read-only permissions.
    const installSource = readRepoFile("app/api/auth/github/install/route.ts");
    assert.ok(!/[?&]scope=/.test(installSource), "install route must not request an OAuth scope such as repo");

    const statusSource = readRepoFile("app/api/integrations/github/status/route.ts");
    assert.ok(statusSource.includes("permissionModel"), "status route exposes permissionModel");

    const modalSource = readRepoFile("components/new-project-modal.tsx");
    // The GitHub connect popup and its disclosure live in the repo picker the modal renders.
    const pickerSource = readRepoFile("components/new-project/RepoPicker.tsx");
    const hookSource = readRepoFile("components/github/useGithubConnect.ts");
    const settingsSource = readRepoFile("app/(dashboard)/settings/GitHubConnectionSection.tsx");

    const originCheckRegex = /event\.origin\s*(?:===|!==)\s*window\.location\.origin/;
    assert.ok(
      originCheckRegex.test(hookSource),
      "useGithubConnect.ts must verify event.origin against window.location.origin",
    );
    // Settings no longer carries its own popup listener; it reuses the origin-checked hook above.
    assert.ok(
      settingsSource.includes("useGithubConnect") && pickerSource.includes("useGithubConnect") && !settingsSource.includes("addEventListener") && !pickerSource.includes("addEventListener"),
      "GitHubConnectionSection.tsx must connect through the origin-checked useGithubConnect hook",
    );
    // The modal's setup flow lives in useRepoSetup; its requests (analyze, capture) in lib/repo/setup-requests.
    const setupSource =
      readRepoFile("components/new-project/useRepoSetup.ts") + readRepoFile("lib/repo/setup-requests.ts");
    const progressSource = readRepoFile("components/new-project/RepoSetupProgress.tsx");
    assert.ok(
      /mode:\s*["']github-public["']/.test(setupSource) && modalSource.includes("useRepoSetup("),
      "the new-project modal must wire mode: 'github-public' (through useRepoSetup)",
    );
    assert.ok(
      modalSource.includes('data-prevent-modal-enter="true"') &&
        modalSource.includes("e.target.dataset.preventModalEnter"),
      "new-project-modal.tsx excludes branch/subfolder/search inputs from global Enter create",
    );
    assert.ok(
      settingsSource.includes("contents: read") && !settingsSource.includes("write access"),
      "GitHubConnectionSection.tsx discloses read-only access and nothing broader",
    );
    assert.ok(
      pickerSource.includes("Continue with GitHub (read-only)") && !pickerSource.includes("write access"),
      "RepoPicker.tsx discloses read-only access and nothing broader",
    );

    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|\p{Extended_Pictographic}/u;
    for (const [label, src] of [
      ["components/new-project-modal.tsx", modalSource],
      ["components/new-project/RepoPicker.tsx", pickerSource],
      ["components/new-project/useRepoSetup.ts", setupSource],
      ["components/new-project/RepoSetupProgress.tsx", progressSource],
      ["app/(dashboard)/settings/GitHubConnectionSection.tsx", settingsSource],
    ] as const) {
      assert.ok(!/\brounded-(?:xl|lg)\b/.test(src), `${label} must not contain rounded-xl or rounded-lg`);
      assert.ok(!emojiRegex.test(src), `${label} must not contain emojis`);
    }

    // Mocked fetch check: rate-limited blob response surfaces GITHUB_RATE_LIMITED:429.
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/rate-limited") {
          return new Response(JSON.stringify({ default_branch: "main" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/commits?sha=main&per_page=1")) return Response.json([COMMIT]);
        if (url.startsWith("https://api.github.com/repos/acme/rate-limited/git/trees/")) {
          return new Response(
            JSON.stringify({
              sha: TREE_SHA,
              tree: [{ path: "package.json", type: "blob", sha: "blob-pkg", size: 64 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://api.github.com/repos/acme/rate-limited/git/blobs/blob-pkg") {
          return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "x-ratelimit-remaining": "0",
            },
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      await assert.rejects(
        () => fetchGitHubRepoFilesWithToken({ token: null, fullName: "acme/rate-limited" }),
        /GITHUB_RATE_LIMITED:429/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await check("11. listInstallationRepos follows Link rel=\"next\" with a page cap (mocked fetch)", async () => {
    const envKeys = ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_SLUG", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GITHUB_APP_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
    process.env.GITHUB_APP_SLUG = "studio-os-app";
    process.env.GITHUB_CLIENT_ID = "app-client-id";
    process.env.GITHUB_CLIENT_SECRET = "app-client-secret";

    const LIST = "https://api.github.com/installation/repositories";
    const repo = (n: number) => ({ id: n, full_name: `acme/repo-${n}`, name: `repo-${n}`, private: n % 2 === 0, default_branch: "main" });
    const json = (body: unknown, link?: string) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json", ...(link ? { Link: link } : {}) },
      });
    const next = (url: string) => `<${url}>; rel="next", <${LIST}?per_page=1&page=99>; rel="last"`;

    let pages: Record<string, () => Response> = {};
    const listCalls: string[] = [];
    const mintBodies: unknown[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.github.com/app/installations/42/access_tokens") {
        mintBodies.push(JSON.parse(String(init?.body)));
        return json({ token: "ghs_test", expires_at: "2026-12-05T00:00:00Z", permissions: { contents: "read", metadata: "read" } });
      }
      if (url.startsWith(LIST)) {
        listCalls.push(url);
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer ghs_test", "listing uses the minted installation token");
        const page = pages[url];
        if (page) return page();
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    try {
      // Three pages joined by Link rel="next"; the third has no next link.
      pages = {
        [`${LIST}?per_page=1`]: () => json({ repositories: [repo(1)] }, next(`${LIST}?per_page=1&page=2`)),
        [`${LIST}?per_page=1&page=2`]: () => json({ repositories: [repo(2)] }, next(`${LIST}?per_page=1&page=3`)),
        [`${LIST}?per_page=1&page=3`]: () => json({ repositories: [repo(3)] }),
      };
      const { repos: all, incomplete } = await listInstallationRepos({ installationId: 42, perPage: 1 });
      assert.equal(incomplete, false);
      assert.deepEqual(all.map((r) => r.fullName), ["acme/repo-1", "acme/repo-2", "acme/repo-3"]);
      assert.equal(all[1]?.private, true);
      assert.equal(listCalls.length, 3);
      assert.deepEqual(mintBodies[0], { permissions: { contents: "read", metadata: "read" } }, "token is minted read-only");

      // A short page ends the walk even if GitHub sends a next link.
      listCalls.length = 0;
      pages = {
        [`${LIST}?per_page=2`]: () => json({ repositories: [repo(1)] }, next(`${LIST}?per_page=2&page=2`)),
        [`${LIST}?per_page=2&page=2`]: () => json({ repositories: [repo(2), repo(3)] }),
      };
      const shortPage = await listInstallationRepos({ installationId: 42, perPage: 2 });
      assert.equal(shortPage.repos.length, 1);
      assert.equal(shortPage.incomplete, true);
      assert.equal(listCalls.length, 1);

      // A next link off api.github.com is never followed (the token must not leave GitHub).
      listCalls.length = 0;
      pages = {
        [`${LIST}?per_page=1`]: () => json({ repositories: [repo(1)] }, '<https://evil.example/installation/repositories?page=2>; rel="next"'),
      };
      const foreignNext = await listInstallationRepos({ installationId: 42, perPage: 1 });
      assert.equal(foreignNext.repos.length, 1);
      assert.equal(foreignNext.incomplete, true);
      assert.deepEqual(listCalls, [`${LIST}?per_page=1`]);

      // An endless chain stops at the 5-page cap.
      listCalls.length = 0;
      pages = {};
      for (let n = 1; n <= 10; n += 1) {
        const url = n === 1 ? `${LIST}?per_page=1` : `${LIST}?per_page=1&page=${n}`;
        pages[url] = () => json({ repositories: [repo(n)] }, next(`${LIST}?per_page=1&page=${n + 1}`));
      }
      const capped = await listInstallationRepos({ installationId: 42, perPage: 1 });
      assert.equal(listCalls.length, 5, "listing stops after MAX_REPO_PAGES requests");
      assert.equal(capped.incomplete, true);
      assert.deepEqual(capped.repos.map((r) => r.id), [1, 2, 3, 4, 5]);
    } finally {
      globalThis.fetch = originalFetch;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });

  await check("12. 1-click OAuth-first connect flow, install chaining, loop prevention & missing encryption key resilience", async () => {
    // State round-trip preserves installAttempted
    const stateSecret = "proof-connect-flow-secret";
    const t0 = 1_700_000_000_000;
    const stateWithAttempt = signGithubOAuthState(
      { userId: "u_flow", returnTo: "/settings", popup: true, installAttempted: true, nowMs: t0 },
      stateSecret,
    );
    const decodedAttempt = verifyGithubOAuthState(stateWithAttempt, {
      expectedUserId: "u_flow",
      nowMs: t0 + 1_000,
      secret: stateSecret,
    });
    assert.ok(decodedAttempt);
    assert.equal(decodedAttempt.installAttempted, true);

    // Static invariants on install, callback & Convex providerTokens
    const installSource = readRepoFile("app/api/auth/github/install/route.ts");
    const callbackSource = readRepoFile("app/api/auth/github/callback/route.ts");
    const providerTokensSource = readRepoFile("convex/providerTokens.ts");
    assert.ok(installSource.includes('action: "auto" | "install" | "oauth" = "auto"'), "install route defaults action to auto");
    assert.ok(installSource.includes("listUserGithubInstallationsFromConvex"), "install route checks existing installations in auto mode");
    assert.ok(!/[?&]scope=/.test(callbackSource), "callback route must never request an OAuth scope");
    assert.ok(
      callbackSource.indexOf("syncInstallationsForServer") < callbackSource.indexOf("storeTokensForServer"),
      "callback route syncs installations before storing optional encrypted user tokens",
    );
    assert.ok(
      callbackSource.indexOf("upsertInstallationForServer") < callbackSource.indexOf("storeTokensForServer"),
      "callback route upserts installations before storing optional encrypted user tokens",
    );
    assert.ok(
      providerTokensSource.includes('skippedReason: "encryption_key_missing"'),
      "providerTokens.storeTokensForServer returns typed skippedReason when encryption key is absent",
    );
    assert.ok(
      providerTokensSource.includes("if (!hasEncryptionKey()) return null;"),
      "providerTokens.getAccessTokenForServer returns null when encryption key is absent",
    );

    // Runtime callback tests with mocked GitHub + Convex fetch
    const envKeys = [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_SLUG",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "CONVEX_INTERNAL_API_SECRET",
      "NEXT_PUBLIC_CONVEX_URL",
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GITHUB_APP_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
    process.env.GITHUB_APP_SLUG = "studio-os-app";
    process.env.GITHUB_CLIENT_ID = "app-client-id";
    process.env.GITHUB_CLIENT_SECRET = "app-client-secret";
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-convex-secret";
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-convex.example.test";

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    const sampleInstallation = {
      id: 190086586,
      account: { id: 7001, login: "litterthanlit", type: "User" },
      repository_selection: "all",
      permissions: { contents: "read", metadata: "read", deployments: "read" },
      suspended_at: null,
    };

    const buildCallbackReq = (query: string, cookieState: string) =>
      new NextRequest(`https://studio-os.io/api/auth/github/callback?${query}`, {
        headers: {
          host: "studio-os.io",
          "x-forwarded-proto": "https",
          cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${cookieState}`,
        },
      });

    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    const originalError = console.error;
    try {
      console.warn = () => {};
      console.error = () => {};

      // Case A: Already-installed user completes OAuth; Convex returns typed skippedReason OR redacted prod "Server Error" -> still connects!
      const convexCallOrder: string[] = [];
      let githubInstallationsResponse: unknown[] = [sampleInstallation];
      let storeTokenMode: "ok" | "typed-missing-key" | "redacted-server-error" = "typed-missing-key";
      let syncInstallationsMode: "ok" | "missing-function" | "forbidden-error" = "ok";
      let storedAccessToken: string | null = null;
      let getTokenMode: "value" | "redacted-server-error" = "value";

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://github.com/login/oauth/access_token") {
          return jsonRes({ access_token: "ghu_proof_token", scope: "", token_type: "bearer" });
        }
        if (url === "https://api.github.com/user") return jsonRes({ id: 7001, login: "litterthanlit" });
        if (url.startsWith("https://api.github.com/user/installations")) {
          return jsonRes({ installations: githubInstallationsResponse });
        }
        if (url.startsWith("https://proof-convex.example.test/api/")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
          convexCallOrder.push(body.path ?? "unknown");
          if (body.path === "githubRepos:syncInstallationsForServer") {
            if (syncInstallationsMode === "missing-function") {
              return jsonRes({
                status: "error",
                errorMessage: "Could not find public function for 'githubRepos:syncInstallationsForServer'",
              });
            }
            if (syncInstallationsMode === "forbidden-error") {
              return jsonRes({
                status: "error",
                errorMessage: "FORBIDDEN",
              });
            }
            return jsonRes({ status: "success", value: { upserted: githubInstallationsResponse.length, pruned: 0 } });
          }
          if (body.path === "githubRepos:upsertInstallationForServer") {
            return jsonRes({ status: "success", value: { ok: true } });
          }
          if (body.path === "providerTokens:storeTokensForServer") {
            if (storeTokenMode === "typed-missing-key") {
              return jsonRes({
                status: "success",
                value: { ok: false, skippedReason: "encryption_key_missing" },
              });
            }
            if (storeTokenMode === "redacted-server-error") {
              return jsonRes({
                status: "error",
                errorMessage: "Server Error",
              });
            }
            return jsonRes({ status: "success", value: { ok: true } });
          }
          if (body.path === "providerTokens:getAccessTokenForServer") {
            if (getTokenMode === "redacted-server-error") {
              return jsonRes({
                status: "error",
                errorMessage: "Server Error",
              });
            }
            return jsonRes({ status: "success", value: storedAccessToken });
          }
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const stateA = signGithubOAuthState({ userId: "user_1", returnTo: "/home", popup: true });
      const resA = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_1&state=${encodeURIComponent(stateA)}`, stateA),
      );
      assert.equal(resA.status, 200);
      const htmlA = await resA.text();
      assert.ok(htmlA.includes('"status":"connected"'), "typed skippedReason must not block connecting an existing installation");
      assert.deepEqual(
        convexCallOrder,
        ["githubRepos:syncInstallationsForServer", "providerTokens:storeTokensForServer"],
        "installations are synced before storing encrypted user tokens",
      );

      // Case A1b: Graceful fallback to upsertInstallationForServer when Convex hasn't deployed syncInstallationsForServer yet
      convexCallOrder.length = 0;
      syncInstallationsMode = "missing-function";
      const resA1b = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_1_fallback&state=${encodeURIComponent(stateA)}`, stateA),
      );
      assert.equal(resA1b.status, 200);
      assert.ok(
        (await resA1b.text()).includes('"status":"connected"'),
        "missing syncInstallationsForServer falls back cleanly to upsertInstallationForServer",
      );
      assert.deepEqual(
        convexCallOrder,
        [
          "githubRepos:syncInstallationsForServer",
          "githubRepos:upsertInstallationForServer",
          "providerTokens:storeTokensForServer",
        ],
        "fallback calls upsertInstallationForServer before storeTokensForServer",
      );

      // Case A1c: Real Convex failure (not missing-function) fails closed without falling back
      convexCallOrder.length = 0;
      syncInstallationsMode = "forbidden-error";
      const resA1c = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_1_failclosed&state=${encodeURIComponent(stateA)}`, stateA),
      );
      assert.equal(resA1c.status, 200);
      assert.ok((await resA1c.text()).includes('"status":"error"'), "non-missing-function sync error fails closed");
      assert.deepEqual(
        convexCallOrder,
        ["githubRepos:syncInstallationsForServer"],
        "non-missing-function error does not fall back to upsertInstallationForServer",
      );
      syncInstallationsMode = "ok";

      // Case A2 (Codex P1 repro): Production Convex redacts Error to "Server Error" -> still connects existing AND chains first-time user to install screen
      storeTokenMode = "redacted-server-error";
      const resA2 = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_1b&state=${encodeURIComponent(stateA)}`, stateA),
      );
      assert.equal(resA2.status, 200);
      assert.ok(
        (await resA2.text()).includes('"status":"connected"'),
        "redacted production Convex Server Error on storeTokensForServer must not block connecting",
      );

      // Case B: First-time user completes OAuth with 0 installations (even under redacted Server Error) -> chained redirect to /apps/<slug>/installations/new with installAttempted cookie
      convexCallOrder.length = 0;
      githubInstallationsResponse = [];
      const stateB = signGithubOAuthState({ userId: "user_new", returnTo: "/home", popup: true });
      const resB = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_2&state=${encodeURIComponent(stateB)}`, stateB),
      );
      assert.equal(resB.status, 307);
      const locationB = resB.headers.get("location") ?? "";
      assert.ok(
        locationB.startsWith("https://github.com/apps/studio-os-app/installations/new?state="),
        `expected install redirect, got: ${locationB}`,
      );
      const nextStateB = new URL(locationB).searchParams.get("state") ?? "";
      const decodedNextB = verifyGithubOAuthState(nextStateB);
      assert.ok(decodedNextB && decodedNextB.installAttempted === true, "chained install state marks installAttempted: true");
      const setCookieB = resB.headers.get("set-cookie") ?? "";
      assert.ok(setCookieB.includes(`${GITHUB_OAUTH_STATE_COOKIE}=${nextStateB}`), "chained redirect refreshes state cookie");

      // Case C: Returning after install attempt with still 0 installations -> cancelled (no redirect loop)
      storeTokenMode = "ok";
      const resC = await githubCallbackGET(
        buildCallbackReq(`code=oauth_code_3&state=${encodeURIComponent(nextStateB)}`, nextStateB),
      );
      assert.equal(resC.status, 200);
      const htmlC = await resC.text();
      assert.ok(htmlC.includes('"status":"cancelled"'), "second 0-installation callback returns cancelled instead of looping");

      // Case D: !code & setup_action=update with stored token syncs installations directly when installation_id matches
      githubInstallationsResponse = [sampleInstallation];
      getTokenMode = "value";
      storedAccessToken = "ghu_stored_token";
      const stateD = signGithubOAuthState({ userId: "user_1", returnTo: "/settings", popup: true, installAttempted: true });
      const resD = await githubCallbackGET(
        buildCallbackReq(`setup_action=update&installation_id=190086586&state=${encodeURIComponent(stateD)}`, stateD),
      );
      assert.equal(resD.status, 200);
      assert.ok((await resD.text()).includes('"status":"connected"'), "post-update sync connects using stored token when installation_id is present");

      // Case D2 (Codex P2 repro): !code & setup_action=install for a new org installation_id NOT visible to stored token -> retries OAuth instead of falsely reporting connected
      const resD2 = await githubCallbackGET(
        buildCallbackReq(`setup_action=install&installation_id=999999999&state=${encodeURIComponent(stateD)}`, stateD),
      );
      assert.equal(resD2.status, 307);
      const locationD2 = resD2.headers.get("location") ?? "";
      assert.ok(
        locationD2.startsWith("https://github.com/login/oauth/authorize?"),
        `expected OAuth retry when installation_id is omitted from stored token list, got: ${locationD2}`,
      );
      assert.ok(!/[?&]scope=/.test(locationD2), "OAuth retry redirect must not include scope=");
      const nextStateD2 = new URL(locationD2).searchParams.get("state") ?? "";
      const decodedNextD2 = verifyGithubOAuthState(nextStateD2);
      assert.ok(decodedNextD2 && decodedNextD2.installAttempted === true, "OAuth retry state marks installAttempted: true");
      const setCookieD2 = resD2.headers.get("set-cookie") ?? "";
      assert.ok(setCookieD2.includes(`${GITHUB_OAUTH_STATE_COOKIE}=${nextStateD2}`), "OAuth retry refreshes state cookie");

      // Case E: !code & setup_action=update with write permission fails closed with error (never silently bounces)
      githubInstallationsResponse = [
        { ...sampleInstallation, permissions: { contents: "write", metadata: "read" } },
      ];
      const resE = await githubCallbackGET(
        buildCallbackReq(`setup_action=update&installation_id=190086586&state=${encodeURIComponent(stateD)}`, stateD),
      );
      assert.equal(resE.status, 200);
      assert.ok((await resE.text()).includes('"status":"error"'), "write permission on post-install sync fails closed");

      // Case F: !code & setup_action=install when encryption key is unset (or redacted Server Error) -> falls back cleanly to OAuth with installAttempted: true
      getTokenMode = "redacted-server-error";
      const stateF = signGithubOAuthState({ userId: "user_1", returnTo: "/home", popup: true });
      const resF = await githubCallbackGET(
        buildCallbackReq(`setup_action=install&installation_id=190086586&state=${encodeURIComponent(stateF)}`, stateF),
      );
      assert.equal(resF.status, 307);
      const locationF = resF.headers.get("location") ?? "";
      assert.ok(
        locationF.startsWith("https://github.com/login/oauth/authorize?"),
        `expected OAuth fallback redirect, got: ${locationF}`,
      );
      assert.ok(!/[?&]scope=/.test(locationF), "OAuth fallback redirect must not include scope=");
      const nextStateF = new URL(locationF).searchParams.get("state") ?? "";
      const decodedNextF = verifyGithubOAuthState(nextStateF);
      assert.ok(decodedNextF && decodedNextF.installAttempted === true, "OAuth fallback state marks installAttempted: true");
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
      globalThis.fetch = originalFetch;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });

  await check("13. Convex syncInstallationsForServer prunes stale rows & throws structured ConvexError codes", async () => {
    installConvexAuthStub();
    const prevSecret = process.env.CONVEX_INTERNAL_API_SECRET;
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-sync-secret";
    try {
      const githubRepos = await import("../convex/githubRepos");
      const db = new FakeConvex();
      const alice = seedOwner(db, "alice");
      const bob = seedOwner(db, "bob");

      // Seed Alice with 2 installations (101 active, 202 suspended) and Bob with 1 installation (303)
      await db.run(githubRepos.upsertInstallationForServer, {
        serviceSecret: "proof-sync-secret",
        userId: alice.userId,
        installationId: 101,
        accountLogin: "alice-org",
        accountType: "Organization",
        repositorySelection: "all",
        permissionsSnapshot: { contents: "read", metadata: "read" },
      });
      await db.run(githubRepos.upsertInstallationForServer, {
        serviceSecret: "proof-sync-secret",
        userId: alice.userId,
        installationId: 202,
        accountLogin: "alice-stale",
        accountType: "Organization",
        repositorySelection: "selected",
        permissionsSnapshot: { contents: "read", metadata: "read" },
        suspendedAt: 1_700_000_000_000,
      });
      await db.run(githubRepos.upsertInstallationForServer, {
        serviceSecret: "proof-sync-secret",
        userId: bob.userId,
        installationId: 303,
        accountLogin: "bob-user",
        accountType: "User",
        repositorySelection: "all",
        permissionsSnapshot: { contents: "read", metadata: "read" },
      });

      // Bad service secret rejected
      assert.match(
        await db.fails(githubRepos.syncInstallationsForServer, {
          serviceSecret: "wrong-secret",
          userId: alice.userId,
          installations: [],
        }),
        /FORBIDDEN/,
      );

      // Sync Alice with [101 (updated), 404 (new)] -> prunes 202, keeps Bob's 303 untouched
      const syncResult = await db.run(githubRepos.syncInstallationsForServer, {
        serviceSecret: "proof-sync-secret",
        userId: alice.userId,
        installations: [
          {
            installationId: 101,
            accountLogin: "alice-org-renamed",
            accountType: "Organization",
            repositorySelection: "selected",
            permissionsSnapshot: { contents: "read", metadata: "read" },
          },
          {
            installationId: 404,
            accountLogin: "alice-new",
            accountType: "User",
            repositorySelection: "all",
            permissionsSnapshot: { contents: "read", metadata: "read" },
          },
        ],
      });
      assert.deepEqual(syncResult, { upserted: 2, pruned: 1 });

      const aliceRows = await db.run(githubRepos.listInstallationsForServer, {
        serviceSecret: "proof-sync-secret",
        userId: alice.userId,
      });
      assert.deepEqual(
        aliceRows.map((r: { installationId: number; accountLogin: string }) => [r.installationId, r.accountLogin]).sort((a: [number, string], b: [number, string]) => a[0] - b[0]),
        [
          [101, "alice-org-renamed"],
          [404, "alice-new"],
        ],
        "stale installation 202 pruned while 101 updated and 404 inserted",
      );

      const bobRows = await db.run(githubRepos.listInstallationsForServer, {
        serviceSecret: "proof-sync-secret",
        userId: bob.userId,
      });
      assert.deepEqual(
        bobRows.map((r: { installationId: number }) => r.installationId),
        [303],
        "other user's installations are never pruned",
      );

      // Syncing Alice with [] prunes all remaining rows for Alice
      const emptySync = await db.run(githubRepos.syncInstallationsForServer, {
        serviceSecret: "proof-sync-secret",
        userId: alice.userId,
        installations: [],
      });
      assert.deepEqual(emptySync, { upserted: 0, pruned: 2 });
      assert.equal(
        (await db.run(githubRepos.listInstallationsForServer, { serviceSecret: "proof-sync-secret", userId: alice.userId })).length,
        0,
      );

      // Structured ConvexError codes on expected domain errors
      await assert.rejects(
        () =>
          db.run(githubRepos.syncInstallationsForServer, {
            serviceSecret: "proof-sync-secret",
            userId: "users:nonexistent",
            installations: [],
          }),
        (err: unknown) =>
          err instanceof ConvexError && (err.data as { code?: string })?.code === "USER_NOT_FOUND",
        "syncInstallationsForServer throws ConvexError USER_NOT_FOUND",
      );

      await assert.rejects(
        () =>
          db.run(githubRepos.getProjectRepoSnapshotForUserAgent, {
            projectId: alice.projectId,
            actingUserId: bob.userId,
            serviceSecret: "proof-sync-secret",
          }),
        (err: unknown) =>
          err instanceof ConvexError && (err.data as { code?: string })?.code === "PROJECT_FORBIDDEN",
        "getProjectRepoSnapshotForUserAgent throws ConvexError PROJECT_FORBIDDEN",
      );

      // P1 Bug #12(b): loadSnapshotForProject returns ownerId + linkedRepo even when no repoSnapshots
      // row exists yet (while still returning null for unlinked projects).
      const prevUserless = process.env.ALLOW_SERVICE_AGENT_ACCESS;
      process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
      try {
        const unlinkedSnap = await db.run(githubRepos.getProjectRepoSnapshotForAgent, {
          projectId: alice.projectId,
          serviceSecret: "proof-sync-secret",
        });
        assert.equal(unlinkedSnap, null, "unlinked project without snapshot row returns null");

        const linkedNoSnapProjectId = db.insertRaw("projects", {
          ownerId: alice.userId,
          name: "Linked Without Snapshot",
          slug: "linked-without-snapshot",
          status: "active",
          linkedRepo: {
            source: "github",
            fullName: "alice/private-design-system",
            installationId: 777,
            defaultBranch: "main",
            lastSyncedRef: "deadbeef1234",
            rootPath: "apps/web",
          },
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        const linkedNoSnapForAgent = await db.run(githubRepos.getProjectRepoSnapshotForAgent, {
          projectId: linkedNoSnapProjectId,
          serviceSecret: "proof-sync-secret",
        });
        assert.ok(linkedNoSnapForAgent, "linked project without snapshot row still returns ownerId + linkedRepo");
        assert.equal(linkedNoSnapForAgent.ownerId, alice.userId, "ownerId preserved when no snapshot row exists");
        assert.equal(linkedNoSnapForAgent.projectId, linkedNoSnapProjectId);
        assert.equal(linkedNoSnapForAgent.fullName, "alice/private-design-system");
        assert.equal(linkedNoSnapForAgent.linkedRepo?.installationId, 777);
        assert.deepEqual(linkedNoSnapForAgent.routes, []);
        assert.deepEqual(linkedNoSnapForAgent.components, []);
        assert.deepEqual(linkedNoSnapForAgent.fonts, []);

        db.as(alice.userId);
        const linkedNoSnapForUser = await db.run(githubRepos.getProjectRepoSnapshot, {
          projectId: linkedNoSnapProjectId,
        });
        assert.equal(linkedNoSnapForUser?.ownerId, alice.userId);
        assert.equal(linkedNoSnapForUser?.linkedRepo?.fullName, "alice/private-design-system");
      } finally {
        if (prevUserless === undefined) delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
        else process.env.ALLOW_SERVICE_AGENT_ACCESS = prevUserless;
      }

      db.as(alice.userId);
      await assert.rejects(
        () =>
          db.run(githubRepos.saveProjectRepoBootstrap, {
            projectId: alice.projectId,
            linkedRepo: { source: "github", fullName: "alice/app" },
            analysis: {
              analyzerVersion: "v1",
              ref: "main",
              framework: "nextjs-app",
              tailwindVersion: "v4",
              fonts: [],
              routes: [],
              components: [],
              extractedCssVars: { huge: "x".repeat(300 * 1024) },
              designTokens: {},
              variableStore: { modes: [{ id: "light", name: "Light" }], activeModeId: "light", variables: [] },
              dtcg: "{}",
              tasteProfile: {},
              summary: {},
            },
          }),
        (err: unknown) =>
          err instanceof ConvexError && (err.data as { code?: string })?.code === "EXTRACTEDCSSVARS_TOO_LARGE",
        "assertSnapshotSize throws ConvexError EXTRACTEDCSSVARS_TOO_LARGE",
      );
    } finally {
      if (prevSecret === undefined) delete process.env.CONVEX_INTERNAL_API_SECRET;
      else process.env.CONVEX_INTERNAL_API_SECRET = prevSecret;
    }
  });

  await check("14. /api/integrations/github/repos isolates per-installation 404/403/500 & skips suspended rows", async () => {
    const envKeys = [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_SLUG",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "CONVEX_INTERNAL_API_SECRET",
      "NEXT_PUBLIC_CONVEX_URL",
      "STUDIO_OS_DEV_AUTH_BYPASS",
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GITHUB_APP_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
    process.env.GITHUB_APP_SLUG = "studio-os-app";
    process.env.GITHUB_CLIENT_ID = "app-client-id";
    process.env.GITHUB_CLIENT_SECRET = "app-client-secret";
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-repos-secret";
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-convex.example.test";
    process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    let convexInstallations: Array<{
      installationId: number;
      accountLogin: string;
      accountType: "User" | "Organization";
      ownAccount?: boolean;
      repositorySelection: "all" | "selected";
      suspendedAt?: number;
    }> = [];
    let mintBehavior: Record<number, { status: number; body?: unknown }> = {};
    const mintedInstallationIds: number[] = [];
    let largeAccount = false;
    let pagesFetched = 0;

    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    try {
      console.warn = () => {};
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://proof-convex.example.test/api/")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
          if (body.path === "users:current") {
            return jsonRes({ status: "success", value: { _id: "users:picker_test" } });
          }
          if (body.path === "providerSecurity:consumeServerRoute") {
            return jsonRes({ status: "success", value: { allowed: true, retryAfterMs: 0, remaining: 59 } });
          }
          if (body.path === "githubRepos:listInstallations") {
            return jsonRes({ status: "success", value: convexInstallations });
          }
        }
        const mintMatch = url.match(/^https:\/\/api\.github\.com\/app\/installations\/(\d+)\/access_tokens$/);
        if (mintMatch) {
          const id = Number(mintMatch[1]);
          mintedInstallationIds.push(id);
          const behavior = mintBehavior[id] ?? { status: 200 };
          if (behavior.status !== 200) {
            return jsonRes(behavior.body ?? { message: "Not Found" }, behavior.status);
          }
          return jsonRes({
            token: `ghs_tok_${id}`,
            expires_at: "2026-12-08T00:00:00Z",
            permissions: { contents: "read", metadata: "read" },
          });
        }
        if (url.startsWith("https://api.github.com/installation/repositories")) {
          const auth = new Headers(init?.headers).get("Authorization");
          if (auth === "Bearer ghs_tok_101") {
            if (largeAccount) {
              const page = Number(new URL(url).searchParams.get("page") ?? 1);
              pagesFetched++;
              const repositories = Array.from({ length: 100 }, (_, i) => {
                const id = (page - 1) * 100 + i + 1;
                return { id, full_name: `good-org/private-${id}`, name: `private-${id}`,
                  owner: { login: "good-org" }, private: true, default_branch: "main" };
              });
              const result = jsonRes({ repositories, total_count: 600 });
              if (page < 6) result.headers.set("link", `<https://api.github.com/installation/repositories?per_page=100&page=${page + 1}>; rel="next"`);
              return result;
            }
            return jsonRes({
              repositories: [
                {
                  id: 1001,
                  full_name: "good-org/web-app",
                  name: "web-app",
                  owner: { login: "good-org" },
                  private: true,
                  default_branch: "main",
                  updated_at: "2026-12-07T10:00:00Z",
                },
              ],
            });
          }
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const makeReq = () =>
        new NextRequest("https://studio-os.io/api/integrations/github/repos", {
          headers: { Authorization: "Bearer test-user-jwt" },
        });

      // Case 1: 1 healthy (101) + 1 uninstalled/404 (202) + 1 suspended (303) -> 200 with healthy repos + warnings + staleInstallationIds
      convexInstallations = [
        { installationId: 101, accountLogin: "good-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
        { installationId: 202, accountLogin: "removed-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
        { installationId: 303, accountLogin: "suspended-org", accountType: "Organization", repositorySelection: "all", suspendedAt: 1_700_000_000_000 },
      ];
      mintBehavior = { 101: { status: 200 }, 202: { status: 404 } };
      mintedInstallationIds.length = 0;

      const res1 = await githubReposGET(makeReq());
      assert.equal(res1.status, 200, "revoked org must not 502-break healthy installation");
      const data1 = (await res1.json()) as {
        repos: Array<{ fullName: string; installationId: number }>;
        staleInstallationIds: number[];
        warnings: Array<{ installationId: number; code: string }>;
      };
      assert.deepEqual(data1.repos.map((r) => r.fullName), ["good-org/web-app"]);
      assert.deepEqual(data1.staleInstallationIds, [202]);
      assert.ok(data1.warnings.some((w) => w.installationId === 202 && w.code === "installation_revoked"));
      assert.ok(data1.warnings.some((w) => w.installationId === 303 && w.code === "installation_suspended"));
      assert.ok(!mintedInstallationIds.includes(303), "suspended installation is skipped before minting");

      // Case 2: ALL active installations revoked (404 / 403) -> 200 with empty repos + warnings + staleInstallationIds
      convexInstallations = [
        { installationId: 202, accountLogin: "removed-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
        { installationId: 203, accountLogin: "revoked-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
      ];
      mintBehavior = { 202: { status: 404 }, 203: { status: 403, body: { message: "This installation has been suspended" } } };
      const res2 = await githubReposGET(makeReq());
      assert.equal(res2.status, 200, "all-revoked installations return 200 with empty repos + warnings");
      const data2 = (await res2.json()) as {
        repos: unknown[];
        staleInstallationIds: number[];
        warnings: Array<{ installationId: number; code: string }>;
      };
      assert.deepEqual(data2.repos, []);
      assert.deepEqual(data2.staleInstallationIds, [202, 203]);
      assert.equal(data2.warnings.length, 2);

      // Case 3: ALL active installations fail with transient 500 (not revoked) -> 502
      convexInstallations = [
        { installationId: 401, accountLogin: "outage-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
      ];
      mintBehavior = { 401: { status: 500, body: { message: "Internal Server Error" } } };
      const res3 = await githubReposGET(makeReq());
      assert.equal(res3.status, 502, "all-transient failures still return 502");
      const data3 = (await res3.json()) as { error?: string; staleInstallationIds: number[]; warnings: Array<{ code: string }> };
      assert.ok(data3.error);
      assert.deepEqual(data3.staleInstallationIds, []);
      assert.equal(data3.warnings[0]?.code, "installation_fetch_failed");

      // Case 4: 1 healthy + 1 transient 500 -> 200 with healthy repos + warning
      convexInstallations = [
        { installationId: 101, accountLogin: "good-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
        { installationId: 401, accountLogin: "outage-org", accountType: "User", ownAccount: true, repositorySelection: "all" },
      ];
      mintBehavior = { 101: { status: 200 }, 401: { status: 500 } };
      const res4 = await githubReposGET(makeReq());
      assert.equal(res4.status, 200, "partial transient failure still returns healthy repos");
      const data4 = (await res4.json()) as { repos: Array<{ fullName: string }>; warnings: Array<{ code: string }> };
      assert.deepEqual(data4.repos.map((r) => r.fullName), ["good-org/web-app"]);
      assert.equal(data4.warnings[0]?.code, "installation_fetch_failed");

      // A repository beyond the page cap is still private. The picker needs to know which account is partial.
      largeAccount = true;
      convexInstallations = convexInstallations.filter(inst => inst.installationId === 101);
      const res5 = await githubReposGET(makeReq());
      assert.equal(res5.status, 200);
      const data5 = await res5.json() as { repos: unknown[]; warnings: Array<{ code: string; accountLogin: string }> };
      assert.equal(pagesFetched, 5, "respect the existing per-installation cap");
      assert.equal(data5.repos.length, 500);
      assert.deepEqual(data5.warnings.map(w => [w.code, w.accountLogin]), [["installation_incomplete", "good-org"]]);
    } finally {
      console.warn = originalWarn;
      globalThis.fetch = originalFetch;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });

  await check("15. Nested Vite/worlds/tokens.css indexing, vercel.json root inference & MCP get_repo_index / get_repo_file", async () => {
    // 1. inferVercelAppRoot handles outputDirectory, --prefix commands, rootDirectory, and rejects blocked dirs
    const vercelTree = ["vercel.json", "gallery/package.json", "gallery/src/app.tsx", "dist/package.json"];
    assert.equal(
      inferVercelAppRoot(JSON.stringify({ outputDirectory: "gallery/dist" }), vercelTree),
      "gallery",
    );
    assert.equal(
      inferVercelAppRoot(JSON.stringify({ installCommand: "npm ci --prefix gallery" }), vercelTree),
      "gallery",
    );
    assert.equal(
      inferVercelAppRoot(JSON.stringify({ rootDirectory: "dist" }), vercelTree),
      null,
      "blocked dist directory is rejected by inferVercelAppRoot",
    );

    // 2. Allowlist includes sibling shared tokens.css and nested worlds/ components
    const littAllPaths = [
      "vercel.json",
      "skills/litt-md/assets/tokens.css",
      "gallery/package.json",
      "gallery/index.html",
      "gallery/vite.config.ts",
      "gallery/src/app.css",
      "gallery/src/gallery/pages/00-flat.tsx",
      "gallery/src/gallery/pages/01-button.tsx",
      "gallery/src/components/activity-timeline.tsx",
      "gallery/src/components/prompt-box.tsx",
      "gallery/src/components/tool-connectors.tsx",
      "gallery/src/components/agent-diff.tsx",
      "gallery/src/components/tool-use.tsx",
      "gallery/src/components/agent-timeline.tsx",
      "gallery/src/worlds/flat/button.tsx",
      "gallery/src/worlds/flat/input.tsx",
    ];
    const filtered = filterAllowlistedPaths(littAllPaths, "gallery", 40);
    assert.ok(
      filtered.selected.includes("skills/litt-md/assets/tokens.css"),
      "shared tokens.css outside nested rootPath is allowlisted",
    );
    assert.ok(
      filtered.selected.includes("gallery/src/worlds/flat/button.tsx"),
      "worlds/flat components are allowlisted",
    );

    // 3. analyzeRepoFiles extracts base tokens (ignoring [data-material="press"] override), custom pages, and tree-backed components/worlds
    const littAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "litterthanlit/litt.md",
      defaultBranch: "main",
      rootPath: "gallery",
      ref: "e160f0c",
      files: [
        {
          path: "gallery/package.json",
          content: JSON.stringify({
            name: "litt-md-gallery",
            dependencies: { react: "19.3.0" },
            devDependencies: { vite: "6.4.4", tailwindcss: "4.3.3" },
          }),
        },
        {
          path: "skills/litt-md/assets/tokens.css",
          content: `
            :root, [data-theme="light"] {
              --font-sans: "Geist", sans-serif;
              --canvas: #ffffff;
              --surface-1: #ffffff;
              --surface-2: #f3f5f8;
              --fg: #0d1014;
              --fg-muted: #636871;
              --line: #e2e6eb;
              --accent-blue: #0957fd;
              --accent: var(--accent-blue);
            }
            [data-theme="dark"] {
              --canvas: #0d1014;
              --fg: #f3f5f8;
            }
            [data-material="press"][data-theme="light"] {
              --canvas: #e4dfd2;
              --accent: #0d0c0a;
            }
          `,
        },
        {
          path: "gallery/src/components/activity-timeline.tsx",
          content: "export function ActivityTimeline({ items }: { items: unknown[] }) { return <div />; }",
        },
      ],
      allPaths: littAllPaths,
    });

    assert.equal(littAnalysis.framework, "vite-react");
    assert.equal(littAnalysis.tailwindVersion, "v4");
    assert.equal(littAnalysis.designTokens.colors.background, "#FFFFFF");
    assert.equal(littAnalysis.designTokens.colors.text, "#0D1014");
    assert.equal(littAnalysis.designTokens.colors.accent, "#0957FD");
    assert.equal(littAnalysis.designTokens.colors.border, "#E2E6EB");
    assert.ok(littAnalysis.routes.some((r) => r.path === "/"), "keeps root SPA route from index.html");
    assert.ok(littAnalysis.routes.some((r) => r.path === "/flat"), "discovers custom gallery/pages/00-flat.tsx as /flat");

    const compNames = new Set(littAnalysis.components.map((c) => c.name));
    for (const expected of ["ActivityTimeline", "PromptBox", "ToolConnectors", "AgentDiff", "ToolUse", "AgentTimeline", "Button", "Input"]) {
      assert.ok(compNames.has(expected), `expected component ${expected} to be indexed`);
    }

    // 4. buildAgentRepoIndexPayload groups worlds/flat + filters + warns when 0 routes/0 components
    const flatIdx = buildAgentRepoIndexPayload({
      projectId: "proj_litt",
      snapshot: {
        ref: "e160f0c",
        framework: littAnalysis.framework,
        tailwindVersion: littAnalysis.tailwindVersion,
        fonts: littAnalysis.fonts,
        routes: littAnalysis.routes,
        components: littAnalysis.components,
        extractedCssVars: littAnalysis.extractedCssVars,
        linkedRepo: littAnalysis.linkedRepo,
      },
      group: "worlds/flat",
    });
    assert.equal(flatIdx.warning, undefined);
    assert.equal(flatIdx.linkedRepo?.rootPath, "gallery");
    assert.equal(flatIdx.linkedRepo?.lastSyncedRef, "e160f0c");
    assert.equal(flatIdx.components.length, 2, "filters to worlds/flat components");
    assert.ok(flatIdx.groups.some((g) => g.group === "worlds/flat" && g.world === "flat" && g.count === 2));

    const emptyWarnBrief = buildAgentDesignBrief({
      designTokens: littAnalysis.designTokens,
      linkedRepoFallback: { fullName: "litterthanlit/litt.md", rootPath: null, lastSyncedRef: "e160f0c" },
    });
    assert.ok(emptyWarnBrief.repoContext?.warning?.includes("0 routes and 0 components indexed"), "brief warns on unindexed linked repo");

    // 5. MCP registry registers get_repo_index + get_repo_file and in-process dispatcher wires both
    const registered: string[] = [];
    const mockServer = {
      registerTool(name: string) {
        registered.push(name);
      },
    } as unknown as McpServer;
    registerStudioOsMcpTools(mockServer, () => ({
      apiBase: "http://localhost:3000",
      headers: { Authorization: "Bearer test" },
      defaultProjectId: "proj_litt",
    }));
    assert.ok(registered.includes("get_repo_index"), "MCP registers get_repo_index");
    assert.ok(registered.includes("get_repo_file"), "MCP registers get_repo_file");
    assert.equal(registered.length, MCP_TOOL_COUNTS.total);
    const dispatchSrc = readRepoFile("lib/agent/mcp-inprocess-dispatch.ts");
    assert.ok(dispatchSrc.includes('"/api/agent/repo-index"') && dispatchSrc.includes('"/api/agent/repo-file"'));

    // 6. fetchGitHubRepoFileContentsWithToken uses Git Trees + Blobs and blocks secrets/traversal/binary/symlinks
    const origFetch = globalThis.fetch;
    const fetchedBlobShas: string[] = [];
    const trees: Record<string, Array<{ path: string; mode: string; type: string; sha: string; size?: number }>> = {
      e160f0c: [
        { path: "gallery", mode: "040000", type: "tree", sha: "tree-gallery" },
      ],
      "tree-gallery": [
        { path: "src", mode: "040000", type: "tree", sha: "tree-src" },
      ],
      "tree-src": [
        { path: "components", mode: "040000", type: "tree", sha: "tree-components" },
        { path: "bin.dat", mode: "100644", type: "blob", sha: "blob-bin", size: 8 },
        { path: "safe-link.tsx", mode: "120000", type: "blob", sha: "blob-symlink-env", size: 11 },
        { path: "linked-dir", mode: "120000", type: "blob", sha: "blob-symlink-dir", size: 10 },
      ],
      "tree-components": [
        { path: "prompt-box.tsx", mode: "100644", type: "blob", sha: "blob-prompt-box", size: 46 },
      ],
    };
    const blobs: Record<string, { content: string; size: number }> = {
      "blob-prompt-box": { content: "export function PromptBox() { return <form />; }", size: 46 },
      "blob-bin": { content: "abc\0def", size: 7 },
      "blob-symlink-env": { content: "../../../.env", size: 13 },
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/contents/")) {
        throw new Error("fetchGitHubRepoFileContentsWithToken must not use GitHub Contents API (follows symlinks)");
      }
      const treeMatch = url.match(/\/git\/trees\/([^?]+)$/);
      if (treeMatch) {
        const key = decodeURIComponent(treeMatch[1]!);
        const entries = trees[key];
        if (!entries) return new Response("Not found", { status: 404 });
        return new Response(
          JSON.stringify({ sha: key, tree: entries }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const blobMatch = url.match(/\/git\/blobs\/([^?]+)$/);
      if (blobMatch) {
        const sha = decodeURIComponent(blobMatch[1]!);
        fetchedBlobShas.push(sha);
        const item = blobs[sha];
        if (!item) return new Response("Not found", { status: 404 });
        return new Response(
          JSON.stringify({
            size: item.size,
            encoding: "base64",
            content: Buffer.from(item.content).toString("base64"),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;
    try {
      const readRes = await fetchGitHubRepoFileContentsWithToken({
        token: null,
        fullName: "litterthanlit/litt.md",
        ref: "e160f0c",
        paths: [
          "gallery/src/components/prompt-box.tsx",
          ".env",
          "../secret.ts",
          "gallery/src/bin.dat",
          "gallery/src/safe-link.tsx",
          "gallery/src/linked-dir/config.ts",
        ],
      });
      assert.equal(readRes.ref, "e160f0c");
      assert.equal(readRes.files[0]?.content, "export function PromptBox() { return <form />; }");
      assert.match(readRes.files[1]?.error ?? "", /blocked|invalid/i);
      assert.match(readRes.files[2]?.error ?? "", /blocked|invalid/i);
      assert.match(readRes.files[3]?.error ?? "", /binary/i);
      assert.match(readRes.files[4]?.error ?? "", /symlink/i, "leaf symlink to blocked target is rejected");
      assert.match(readRes.files[5]?.error ?? "", /symlink/i, "ancestor directory symlink is rejected");
      assert.ok(!fetchedBlobShas.includes("blob-symlink-env"), "symlink blob is never fetched");
      assert.ok(!fetchedBlobShas.includes("blob-symlink-dir"), "directory symlink blob is never fetched");
    } finally {
      globalThis.fetch = origFetch;
    }

    // 7. Service-authenticated design-brief / repo-index / repo-file without a repo snapshot never 502 on agentListProjects
    const envKeys = ["CONVEX_INTERNAL_API_SECRET", "NEXT_PUBLIC_CONVEX_URL"] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-service-secret";
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-convex-service.example.test";
    const serviceConvexCalls: string[] = [];
    const origFetch2 = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://proof-convex-service.example.test/api/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
        const fnPath = body.path ?? "";
        serviceConvexCalls.push(fnPath);
        if (fnPath === "projects:listMine" || fnPath === "projects:listMineForUserAgent") {
          throw new Error("service-secret auth must never call agentListProjects");
        }
        if (fnPath === "providerSecurity:consumeServerRoute") {
          return new Response(
            JSON.stringify({ status: "success", value: { allowed: true, retryAfterMs: 0, remaining: 119 } }),
            { status: 200 },
          );
        }
        if (fnPath === "projects:assertProjectAccessForAgent") {
          return new Response(JSON.stringify({ status: "success", value: { ok: true } }), { status: 200 });
        }
        if (fnPath === "projects:loadCanvasForAgent") {
          return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 });
        }
        if (fnPath === "designMemory:listPreferencesForAgent" || fnPath === "approvals:list") {
          return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 });
        }
        if (
          fnPath === "designMemory:getSnapshotForAgent" ||
          fnPath === "designState:getForAgent" ||
          fnPath === "githubRepos:getProjectRepoSnapshotForAgent"
        ) {
          return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 });
        }
        return new Response(`Unexpected Convex fnPath: ${fnPath}`, { status: 404 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;
    try {
      const makeServiceReq = (routePath: string, payload: Record<string, unknown>) =>
        new NextRequest(`https://studio-os.io${routePath}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-studio-os-service-secret": "proof-service-secret",
          },
          body: JSON.stringify(payload),
        });

      const briefRes = await agentDesignBriefPOST(
        makeServiceReq("/api/agent/design-brief", { projectId: "proj_no_repo" }),
      );
      assert.equal(briefRes.status, 200, "service-auth design-brief without repo snapshot returns 200 (not 502)");
      const briefJson = (await briefRes.json()) as { brief?: { repoContext?: unknown } };
      assert.ok(briefJson.brief, "design brief payload returned");
      assert.equal(briefJson.brief?.repoContext, undefined, "no repoContext when unlinked");

      const indexRes = await agentRepoIndexPOST(
        makeServiceReq("/api/agent/repo-index", { projectId: "proj_no_repo" }),
      );
      assert.equal(indexRes.status, 200, "service-auth repo-index without snapshot returns 200");
      const indexJson = (await indexRes.json()) as { linkedRepo?: unknown };
      assert.equal(indexJson.linkedRepo, null);

      const fileRes = await agentRepoFilePOST(
        makeServiceReq("/api/agent/repo-file", { projectId: "proj_no_repo", path: "README.md" }),
      );
      assert.equal(fileRes.status, 404, "service-auth repo-file without linked repo returns 404 (not 502)");
      assert.ok(
        !serviceConvexCalls.includes("projects:listMine") && !serviceConvexCalls.includes("projects:listMineForUserAgent"),
        "service-secret fallback skips project listing",
      );
    } finally {
      globalThis.fetch = origFetch2;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    // 7b. P1 Bug #12(b): serviceSecret (no actingUserId) reading private repo files & tree
    //     when project.linkedRepo exists without a repoSnapshots row resolves ownerId from
    //     loadSnapshotForProject and mints an installation token without calling listMine.
    const privEnvKeys = [
      "CONVEX_INTERNAL_API_SECRET",
      "NEXT_PUBLIC_CONVEX_URL",
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "GITHUB_APP_SLUG",
    ] as const;
    const savedPrivEnv = Object.fromEntries(privEnvKeys.map((k) => [k, process.env[k]]));
    const { privateKey: privRepoKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-service-secret";
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-convex-private-nosnap.example.test";
    process.env.GITHUB_APP_ID = "99123";
    process.env.GITHUB_APP_PRIVATE_KEY = privRepoKey.export({ type: "pkcs1", format: "pem" }).toString();
    process.env.GITHUB_CLIENT_ID = "Iv1.proofclient";
    process.env.GITHUB_CLIENT_SECRET = "proof-client-secret";
    process.env.GITHUB_APP_SLUG = "studio-os-test";

    const privConvexCalls: Array<{ path: string; args?: Record<string, unknown> }> = [];
    const origFetchPriv = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://proof-convex-private-nosnap.example.test/api/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          path?: string;
          args?: Record<string, unknown> | Array<Record<string, unknown>>;
        };
        const fnPath = body.path ?? "";
        const fnArgs = Array.isArray(body.args) ? body.args[0] : body.args;
        privConvexCalls.push({ path: fnPath, args: fnArgs });
        if (fnPath === "projects:listMine" || fnPath === "projects:listMineForUserAgent") {
          throw new Error("service-secret auth must never call agentListProjects");
        }
        if (fnPath === "providerSecurity:consumeServerRoute") {
          return new Response(
            JSON.stringify({ status: "success", value: { allowed: true, retryAfterMs: 0, remaining: 119 } }),
            { status: 200 },
          );
        }
        if (fnPath === "projects:assertProjectAccessForAgent") {
          return new Response(JSON.stringify({ status: "success", value: { ok: true } }), { status: 200 });
        }
        if (fnPath === "projects:loadCanvasForAgent") {
          return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 });
        }
        if (fnPath === "designMemory:listPreferencesForAgent" || fnPath === "approvals:list") {
          return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 });
        }
        if (fnPath === "designMemory:getSnapshotForAgent" || fnPath === "designState:getForAgent") {
          return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 });
        }
        if (fnPath === "githubRepos:getProjectRepoSnapshotForAgent") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                ownerId: "users:owner_alice",
                projectId: "proj_private_nosnap",
                fullName: "acme/private-app",
                linkedRepo: {
                  source: "github",
                  fullName: "acme/private-app",
                  installationId: 888,
                  defaultBranch: "main",
                  lastSyncedRef: "abc123def",
                  rootPath: "apps/web",
                },
                fonts: [],
                routes: [],
                components: [],
                extractedCssVars: null,
                summary: null,
              },
            }),
            { status: 200 },
          );
        }
        if (fnPath === "githubRepos:listInstallationsForServer") {
          assert.equal(fnArgs?.userId, "users:owner_alice", "token lookup must use project ownerId from snapshot");
          return new Response(
            JSON.stringify({ status: "success", value: [{ installationId: 888, accountType: "User", ownAccount: true }] }),
            { status: 200 },
          );
        }
        return new Response(`Unexpected Convex fnPath: ${fnPath}`, { status: 404 });
      }
      if (url === "https://api.github.com/app/installations/888/access_tokens") {
        return new Response(
          JSON.stringify({
            token: "ghs_priv_nosnap_token",
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            permissions: { contents: "read", metadata: "read" },
          }),
          { status: 201 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-app/git/trees/abc123def?recursive=1") {
        const authHdr = new Headers(init?.headers).get("authorization");
        assert.equal(authHdr, "Bearer ghs_priv_nosnap_token", "private repo tree fetch must send minted installation token");
        return new Response(
          JSON.stringify({
            sha: "abc123def",
            tree: [
              { path: "apps/web/README.md", type: "blob", mode: "100644" },
              { path: "apps/web/src/components/Hero.tsx", type: "blob", mode: "100644" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-app/git/trees/abc123def") {
        const authHdr = new Headers(init?.headers).get("authorization");
        assert.equal(authHdr, "Bearer ghs_priv_nosnap_token", "private repo file tree step must send minted installation token");
        return new Response(
          JSON.stringify({
            sha: "abc123def",
            tree: [{ path: "apps", type: "tree", mode: "040000", sha: "tree_apps" }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-app/git/trees/tree_apps") {
        return new Response(
          JSON.stringify({
            sha: "tree_apps",
            tree: [{ path: "web", type: "tree", mode: "040000", sha: "tree_web" }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-app/git/trees/tree_web") {
        return new Response(
          JSON.stringify({
            sha: "tree_web",
            tree: [{ path: "README.md", type: "blob", mode: "100644", sha: "blob_readme", size: 14 }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-app/git/blobs/blob_readme") {
        const authHdr = new Headers(init?.headers).get("authorization");
        assert.equal(authHdr, "Bearer ghs_priv_nosnap_token", "private repo blob fetch must send minted installation token");
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from("# Private App\n").toString("base64"),
            size: 14,
          }),
          { status: 200 },
        );
      }
      return new Response(`Unexpected URL: ${url}`, { status: 404 });
    }) as typeof fetch;

    try {
      const makePrivServiceReq = (routePath: string, payload: Record<string, unknown>) =>
        new NextRequest(`https://studio-os.io${routePath}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-studio-os-service-secret": "proof-service-secret",
          },
          body: JSON.stringify(payload),
        });

      const privFileRes = await agentRepoFilePOST(
        makePrivServiceReq("/api/agent/repo-file", {
          projectId: "proj_private_nosnap",
          path: "apps/web/README.md",
        }),
      );
      assert.equal(privFileRes.status, 200, "serviceSecret repo-file succeeds on private repo without repoSnapshots row");
      const privFileJson = (await privFileRes.json()) as { files?: Array<{ path: string; content?: string }> };
      assert.equal(privFileJson.files?.[0]?.content, "# Private App\n");

      const privIndexRes = await agentRepoIndexPOST(
        makePrivServiceReq("/api/agent/repo-index", {
          projectId: "proj_private_nosnap",
          includeTree: true,
        }),
      );
      assert.equal(privIndexRes.status, 200, "serviceSecret repo-index with includeTree succeeds on private repo without repoSnapshots row");
      const privIndexJson = (await privIndexRes.json()) as {
        linkedRepo?: { fullName?: string } | null;
        treeMatches?: string[];
        warning?: string;
      };
      assert.equal(privIndexJson.linkedRepo?.fullName, "acme/private-app");
      assert.ok(privIndexJson.treeMatches?.includes("apps/web/src/components/Hero.tsx"));
      assert.ok(privIndexJson.warning?.includes("0 routes and 0 components"));

      const privBriefRes = await agentDesignBriefPOST(
        makePrivServiceReq("/api/agent/design-brief", {
          projectId: "proj_private_nosnap",
        }),
      );
      assert.equal(privBriefRes.status, 200, "serviceSecret design-brief surfaces unindexed linkedRepo without repoSnapshots row");
      const privBriefJson = (await privBriefRes.json()) as {
        brief?: { repoContext?: { fullName?: string; warning?: string } };
      };
      assert.equal(privBriefJson.brief?.repoContext?.fullName, "acme/private-app");
      assert.ok(privBriefJson.brief?.repoContext?.warning?.includes("0 routes and 0 components"));
      assert.ok(
        !privConvexCalls.some((c) => c.path === "projects:listMine" || c.path === "projects:listMineForUserAgent"),
        "linkedRepo-only snapshot never triggers agentListProjects",
      );
    } finally {
      globalThis.fetch = origFetchPriv;
      for (const key of privEnvKeys) {
        if (savedPrivEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedPrivEnv[key];
      }
    }

    // 8. Two-app monorepo: sibling app's tokens.css cannot overwrite selected app's palette, while shared defaults apply
    const twoAppPaths = [
      "apps/web/package.json",
      "apps/web/next.config.ts",
      "apps/web/src/app/globals.css",
      "apps/docs/package.json",
      "apps/docs/next.config.ts",
      "apps/docs/src/styles/tokens.css",
      "packages/tokens/tokens.css",
    ];
    const webFiltered = filterAllowlistedPaths(twoAppPaths, "apps/web", 40);
    assert.ok(webFiltered.selected.includes("apps/web/src/app/globals.css"), "selected app CSS is allowlisted");
    assert.ok(webFiltered.selected.includes("packages/tokens/tokens.css"), "shared non-app tokens.css is allowlisted");
    assert.ok(!webFiltered.selected.includes("apps/docs/src/styles/tokens.css"), "sibling app tokens.css is excluded");

    const twoAppAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/two-app",
      rootPath: "apps/web",
      files: [
        { path: "apps/web/package.json", content: JSON.stringify({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } }) },
        { path: "apps/web/src/app/globals.css", content: ":root { --accent: #1155ff; }" },
        // Even if a sibling or shared tokens.css is processed AFTER the selected app's CSS, app-local wins
        { path: "apps/docs/src/styles/tokens.css", content: ":root { --color-accent: #ff00aa; --accent: #ff00aa; --background: #050505; }" },
      ],
      allPaths: twoAppPaths,
    });
    assert.equal(twoAppAnalysis.designTokens.colors.accent, "#1155FF", "selected app's accent beats sibling tokens.css");
    assert.equal(twoAppAnalysis.extractedCssVars.light["--accent"], "#1155ff", "selected app CSS var takes precedence over external");
    assert.equal(twoAppAnalysis.designTokens.colors.background, "#050505", "external tokens still act as defaults for unset tokens");

    // 9. Numbered routes in Next.js Pages Router and Astro are preserved verbatim (only custom gallery strips ^\d+-)
    const nextPagesAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/next-pages",
      files: [{ path: "package.json", content: JSON.stringify({ dependencies: { next: "15.0.0", react: "19.0.0" } }) }],
      allPaths: ["package.json", "pages/2026-report.tsx", "pages/report.tsx"],
    });
    assert.deepEqual(
      nextPagesAnalysis.routes.map((r) => [r.path, r.filePath]),
      [
        ["/2026-report", "pages/2026-report.tsx"],
        ["/report", "pages/report.tsx"],
      ],
      "Next.js numbered route pages/2026-report.tsx does not collapse into pages/report.tsx",
    );

    const astroAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/astro-site",
      files: [{ path: "package.json", content: JSON.stringify({ dependencies: { astro: "5.0.0" } }) }],
      allPaths: ["package.json", "src/pages/2026-report.astro", "src/pages/report.astro"],
    });
    assert.deepEqual(
      astroAnalysis.routes.map((r) => [r.path, r.filePath]),
      [
        ["/2026-report", "src/pages/2026-report.astro"],
        ["/report", "src/pages/report.astro"],
      ],
      "Astro numbered route src/pages/2026-report.astro is preserved verbatim",
    );
  });

  await check("16. /user/installations multi-page pagination & callback no-prune guard on incomplete pagination", async () => {
    const makeRawInst = (id: number) => ({
      id,
      account: { login: `org-${id}`, type: "Organization" },
      repository_selection: "all",
      permissions: { contents: "read", metadata: "read" },
      suspended_at: null,
    });

    const envKeys = [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_SLUG",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "CONVEX_INTERNAL_API_SECRET",
      "NEXT_PUBLIC_CONVEX_URL",
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GITHUB_APP_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
    process.env.GITHUB_APP_SLUG = "studio-os-app";
    process.env.GITHUB_CLIENT_ID = "app-client-id";
    process.env.GITHUB_CLIENT_SECRET = "app-client-secret";
    process.env.CONVEX_INTERNAL_API_SECRET = "proof-inst-page-secret";
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-convex-pages.example.test";

    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    try {
      console.warn = () => {};

      // 1. Multi-page pagination (2 pages: 100 + 2 items) combines all 102 installations and marks complete: true
      const fetchedUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url === "https://api.github.com/user/installations?per_page=100") {
          return new Response(
            JSON.stringify({
              installations: Array.from({ length: 100 }, (_, i) => makeRawInst(i + 1)),
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                Link: '<https://api.github.com/user/installations?per_page=100&page=2>; rel="next"',
              },
            },
          );
        }
        if (url === "https://api.github.com/user/installations?per_page=100&page=2") {
          return new Response(
            JSON.stringify({
              installations: [makeRawInst(101), makeRawInst(102)],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const paged = await listAllUserInstallations("ghu_test_multi");
      assert.equal(paged.complete, true, "2-page pagination reaching short final page is complete");
      assert.equal(paged.installations.length, 102, "combines installations across all pages");
      assert.equal(paged.installations[0]?.installationId, 1);
      assert.equal(paged.installations[101]?.installationId, 102);
      assert.equal(fetchedUrls.length, 2);

      // Backwards-compatible listUserInstallations also returns all 102
      const compat = await listUserInstallations("ghu_test_multi");
      assert.equal(compat.length, 102);

      // 1b. Short page (< perPage) with explicit rel="next" MUST still follow page 2 and return complete: true
      const shortPageFetchedUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        shortPageFetchedUrls.push(url);
        if (url === "https://api.github.com/user/installations?per_page=100") {
          return new Response(
            JSON.stringify({
              installations: [makeRawInst(201)],
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                Link: '<https://api.github.com/user/installations?per_page=100&page=2>; rel="next"',
              },
            },
          );
        }
        if (url === "https://api.github.com/user/installations?per_page=100&page=2") {
          return new Response(
            JSON.stringify({
              installations: [makeRawInst(202)],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const shortPaged = await listAllUserInstallations("ghu_test_short_next");
      assert.equal(shortPageFetchedUrls.length, 2, "must follow explicit rel=next even when page 1 has fewer than perPage items");
      assert.equal(shortPaged.complete, true, "following short page rel=next to final page without rel=next is complete");
      assert.deepEqual(
        shortPaged.installations.map((i) => i.installationId),
        [201, 202],
        "returns installations from both short page 1 and page 2",
      );

      // 1c. Short page (< perPage) with foreign-host rel="next" MUST mark complete: false without fetching foreign host
      let shortForeignCalled = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!url.startsWith("https://api.github.com/")) {
          shortForeignCalled = true;
          return new Response("evil", { status: 500 });
        }
        return new Response(
          JSON.stringify({
            installations: [makeRawInst(301)],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Link: '<https://evil.example/user/installations?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }) as typeof fetch;

      const shortForeignRes = await listAllUserInstallations("ghu_test_short_foreign");
      assert.equal(shortForeignCalled, false, "foreign-host rel=next on short page is never fetched");
      assert.equal(shortForeignRes.complete, false, "rejected rel=next on short page marks pagination incomplete");

      // 2. Foreign-host Link header is rejected and marks complete: false so caller will not prune
      let foreignCalled = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!url.startsWith("https://api.github.com/")) {
          foreignCalled = true;
          return new Response("evil", { status: 500 });
        }
        return new Response(
          JSON.stringify({
            installations: [makeRawInst(1), makeRawInst(2)],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Link: '<https://evil.example/user/installations?page=2>; rel="next"',
            },
          },
        );
      }) as typeof fetch;

      const foreignRes = await listAllUserInstallations("ghu_test_foreign", { perPage: 2 });
      assert.equal(foreignCalled, false, "foreign-host next link is never fetched");
      assert.equal(foreignRes.complete, false, "rejected rel=next marks pagination incomplete");

      // 3. Page cap hit with remaining rel="next": returns complete: false
      let capFetches = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        capFetches += 1;
        const pageNum = Number(new URL(url).searchParams.get("page") ?? "1");
        return new Response(
          JSON.stringify({
            installations: [makeRawInst(pageNum * 10 + 1), makeRawInst(pageNum * 10 + 2)],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Link: `<https://api.github.com/user/installations?per_page=2&page=${pageNum + 1}>; rel="next"`,
            },
          },
        );
      }) as typeof fetch;

      const capped = await listAllUserInstallations("ghu_test_cap", { perPage: 2, maxPages: 3 });
      assert.equal(capFetches, 3, "stops at maxPages");
      assert.equal(capped.complete, false, "hitting maxPages with remaining rel=next marks complete: false");
      assert.equal(capped.installations.length, 6);

      // 4. Callback with incomplete pagination (hits MAX_INSTALLATION_PAGES with remaining rel="next")
      //    must NOT call syncInstallationsForServer (no pruning!), and instead upserts via upsertInstallationForServer.
      const convexCalls: Array<{ path: string; args?: Record<string, unknown> }> = [];
      let callbackPageCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(JSON.stringify({ access_token: "ghu_cb_capped", scope: "" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "https://api.github.com/user") {
          return new Response(JSON.stringify({ id: 7002, login: "many-orgs" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.startsWith("https://api.github.com/user/installations")) {
          callbackPageCalls += 1;
          const pageNum = Number(new URL(url).searchParams.get("page") ?? "1");
          // Return 100 items on every page plus rel="next" so callback hits MAX_INSTALLATION_PAGES with complete === false
          return new Response(
            JSON.stringify({
              installations: Array.from({ length: 100 }, (_, i) => makeRawInst((pageNum - 1) * 100 + i + 1)),
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                Link: `<https://api.github.com/user/installations?per_page=100&page=${pageNum + 1}>; rel="next"`,
              },
            },
          );
        }
        if (url.startsWith("https://proof-convex-pages.example.test/api/")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string; args?: Record<string, unknown> };
          convexCalls.push({ path: body.path ?? "unknown", args: body.args });
          return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const cbState = signGithubOAuthState({ userId: "user_many_orgs", returnTo: "/home", popup: true });
      const cbReq = new NextRequest(
        `https://studio-os.io/api/auth/github/callback?code=oauth_many&state=${encodeURIComponent(cbState)}`,
        {
          headers: {
            host: "studio-os.io",
            "x-forwarded-proto": "https",
            cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${cbState}`,
          },
        },
      );
      const cbRes = await githubCallbackGET(cbReq);
      assert.equal(cbRes.status, 200);
      assert.ok((await cbRes.text()).includes('"status":"connected"'));
      assert.equal(callbackPageCalls, MAX_INSTALLATION_PAGES, "callback fetches up to MAX_INSTALLATION_PAGES");
      assert.equal(
        convexCalls.some((c) => c.path === "githubRepos:syncInstallationsForServer"),
        false,
        "callback MUST NOT prune via syncInstallationsForServer when pagination is incomplete",
      );
      assert.equal(
        convexCalls.filter((c) => c.path === "githubRepos:upsertInstallationForServer").length,
        MAX_INSTALLATION_PAGES * 100,
        "callback falls back to upsertInstallationForServer for all fetched installations without pruning",
      );
    } finally {
      console.warn = originalWarn;
      globalThis.fetch = originalFetch;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });

  await check("17. extractedCssVars deterministic capping prevents EXTRACTEDCSSVARS_TOO_LARGE", async () => {
    const { capExtractedCssVars, MAX_EXTRACTED_CSS_VARS_BYTES } = await import("../lib/repo/analyze-repo");
    const { saveRepoBootstrap } = await import("../lib/repo/create-project-from-analysis");
    const { convexToJson } = await import("convex/values");

    // 1. Analyze a synthetic repo with > 300 KiB of CSS variables across light & dark modes
    const bulkLightLines: string[] = [
      "  --background: #ffffff;",
      "  --foreground: #111111;",
      "  --primary: #2563eb;",
      "  --accent: #f97316;",
    ];
    const bulkDarkLines: string[] = [
      "  --background: #0a0a0c;",
      "  --foreground: #f4f4f6;",
      "  --primary: #60a5fa;",
      "  --accent: #fb923c;",
    ];
    for (let i = 0; i < 4500; i += 1) {
      const hex = `#${((i * 2654435761) >>> 0).toString(16).padStart(6, "0").slice(0, 6)}`;
      const name = `--generated-utility-scale-token-${String(i).padStart(4, "0")}`;
      bulkLightLines.push(`  ${name}: ${hex};`);
      bulkDarkLines.push(`  ${name}: ${hex};`);
    }
    const hugeCss = `:root {\n${bulkLightLines.join("\n")}\n}\n.dark {\n${bulkDarkLines.join("\n")}\n}\n`;
    const hugeAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/huge-css-tokens",
      defaultBranch: "main",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "huge-css-tokens", dependencies: { next: "16.0.0", react: "19.0.0" } }) },
        { path: "app/globals.css", content: hugeCss },
      ],
      allPaths: ["package.json", "app/globals.css"],
    });

    const extractedBytes = Buffer.byteLength(JSON.stringify(hugeAnalysis.extractedCssVars), "utf8");
    const dtcgBytes = Buffer.byteLength(JSON.stringify(hugeAnalysis.dtcg), "utf8");
    assert.ok(
      extractedBytes <= MAX_EXTRACTED_CSS_VARS_BYTES,
      `analyzeRepoFiles caps extractedCssVars (${extractedBytes} <= ${MAX_EXTRACTED_CSS_VARS_BYTES})`,
    );
    assert.ok(dtcgBytes <= 128 * 1024, `analyzeRepoFiles caps dtcg (${dtcgBytes} <= 131072)`);
    assert.equal(hugeAnalysis.extractedCssVars.light["--background"], "#ffffff", "core semantic light token preserved");
    assert.equal(hugeAnalysis.extractedCssVars.dark["--background"], "#0a0a0c", "core semantic dark token preserved");
    assert.equal(hugeAnalysis.extractedCssVars.light["--accent"], "#f97316", "core semantic accent preserved");
    assert.equal(hugeAnalysis.extractedCssVars.dark["--accent"], "#fb923c", "core semantic dark accent preserved");

    // Deterministic output across repeated runs
    const cappedOnce = capExtractedCssVars({
      light: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`--z-bulk-${i}`, `#${String(i).padStart(6, "0").slice(0, 6)}`]).concat([["--primary", "#123456"]])),
      dark: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`--z-bulk-${i}`, `#${String(i).padStart(6, "0").slice(0, 6)}`]).concat([["--primary", "#abcdef"]])),
    });
    const cappedTwice = capExtractedCssVars({
      light: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`--z-bulk-${i}`, `#${String(i).padStart(6, "0").slice(0, 6)}`]).concat([["--primary", "#123456"]])),
      dark: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`--z-bulk-${i}`, `#${String(i).padStart(6, "0").slice(0, 6)}`]).concat([["--primary", "#abcdef"]])),
    });
    assert.deepEqual(cappedOnce, cappedTwice, "capExtractedCssVars is deterministic");
    assert.equal(cappedOnce.light["--primary"], "#123456");
    assert.equal(cappedOnce.dark["--primary"], "#abcdef");

    // 2. saveRepoBootstrap caps even an uncapped 350 KiB extractedCssVars payload before crossing Convex wire
    const uncappedHugeVars: Record<string, string> = { "--background": "#fafafa", "--accent": "#4b57db" };
    for (let i = 0; i < 6000; i += 1) {
      uncappedHugeVars[`--overflow-token-entry-${String(i).padStart(5, "0")}`] = "#112233";
    }
    assert.ok(
      Buffer.byteLength(JSON.stringify({ light: uncappedHugeVars, dark: uncappedHugeVars }), "utf8") > 300 * 1024,
      "fixture exceeds Convex 256 KiB limit before capping",
    );

    const db = new FakeConvex();
    const owner = seedOwner(db, "css-cap-owner");
    db.as(owner.userId);
    const ghRepos = await import("../convex/githubRepos");
    let capturedArgs: Record<string, unknown> | null = null;
    const fakeConvexClient = {
      mutation: async (_ref: unknown, args: Record<string, unknown>) => {
        convexToJson(args as never);
        capturedArgs = args;
        return await db.run(ghRepos.saveProjectRepoBootstrap, args);
      },
    };

    await saveRepoBootstrap(fakeConvexClient as never, owner.projectId as never, {
      ...hugeAnalysis,
      extractedCssVars: { light: uncappedHugeVars, dark: uncappedHugeVars },
    });
    assert.ok(capturedArgs !== null, "saveProjectRepoBootstrap succeeded without EXTRACTEDCSSVARS_TOO_LARGE");
    const sentVars = (capturedArgs as { analysis: { extractedCssVars: { light: Record<string, string>; dark: Record<string, string> } } }).analysis.extractedCssVars;
    assert.ok(
      Buffer.byteLength(JSON.stringify(sentVars), "utf8") <= MAX_EXTRACTED_CSS_VARS_BYTES,
      "client-side saveRepoBootstrap capped extractedCssVars before sending",
    );
    assert.equal(sentVars.light["--background"], "#fafafa");
    assert.equal(sentVars.dark["--accent"], "#4b57db");
  });

  await check("18. Bug #16b & Inefficiency #1: tree truncation, git symlinks, 2k folder cap, workspace auto-resolve & GitHub quota", async () => {
    const originalFetch = globalThis.fetch;
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const hexSha = (n: number) => n.toString(16).padStart(40, "a");

    try {
      clearGithubTreeCache();

      // 18a. treeData.truncated === true propagated cleanly & git symlinks (mode "120000") skipped
      const truncPkgContent = JSON.stringify({ name: "trunc-app", dependencies: { react: "19.0.0" } });
      const truncCssContent = ":root { --accent: #2563eb; }";
      const fetchedUrlsA: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchedUrlsA.push(url);
        if (url === "https://api.github.com/repos/acme/truncated-symlink") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T10:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/truncated-symlink/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (
          url === "https://api.github.com/repos/acme/truncated-symlink/git/trees/main?recursive=1" ||
          url === `https://api.github.com/repos/acme/truncated-symlink/git/trees/${TREE_SHA}?recursive=1`
        ) {
          return jsonRes({
            sha: TREE_SHA,
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(truncPkgContent)), size: Buffer.byteLength(truncPkgContent) },
              { path: "src/app/globals.css", mode: "120000", type: "blob", sha: hexSha(2), size: 14 },
              { path: "src/components/SecretLink.tsx", mode: "120000", type: "blob", sha: hexSha(3), size: 12 },
              { path: "src/styles/theme.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(truncCssContent)), size: Buffer.byteLength(truncCssContent) },
            ],
          });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/truncated-symlink/${COMMIT_SHA}/`)) {
          assert.equal(init?.redirect, "manual", "raw fetches must disable redirects to prevent foreign-host hops");
          assert.equal(new Headers(init?.headers).get("authorization"), null, "raw fetches must never send auth headers");
          const rel = url.replace(`https://raw.githubusercontent.com/acme/truncated-symlink/${COMMIT_SHA}/`, "");
          if (rel === "package.json") {
            return new Response(truncPkgContent, { status: 200 });
          }
          if (rel === "src/styles/theme.css") {
            return new Response(truncCssContent, { status: 200 });
          }
          throw new Error(`Symlink or unexpected path must never be fetched: ${rel}`);
        }
        if (url.includes("/git/blobs/")) {
          throw new Error(`Public repo raw fetch should not hit /git/blobs/: ${url}`);
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const truncFiles = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/truncated-symlink",
      });
      assert.equal(truncFiles.truncated, true, "fetchGitHubRepoFilesWithToken propagates treeData.truncated");
      assert.ok(!truncFiles.allPaths.includes("src/app/globals.css"), "git symlink (mode 120000) excluded from allPaths");
      assert.ok(!truncFiles.allPaths.includes("src/components/SecretLink.tsx"), "component symlink excluded from allPaths");
      assert.deepEqual(
        truncFiles.files.map((f) => f.path),
        ["package.json", "src/styles/theme.css"],
        "only real non-symlink files are fetched",
      );

      const truncTree = await fetchGitHubRepoTreeWithToken({
        token: null,
        fullName: "acme/truncated-symlink",
        ref: "main",
      });
      assert.equal(truncTree.truncated, true, "fetchGitHubRepoTreeWithToken propagates treeData.truncated");
      assert.ok(!truncTree.paths.includes("src/app/globals.css"), "tree helper excludes git symlinks");

      clearGithubTreeCache();
      const truncAnalyze = await analyzeGithubRepo({ fullName: "acme/truncated-symlink" });
      assert.equal(truncAnalyze.treeTruncated, true, "analyzeGithubRepo propagates treeTruncated: true");
      assert.ok(
        truncAnalyze.warnings?.some((w) => /truncated/i.test(w)),
        "analyzeGithubRepo includes truncated tree warning",
      );
      assert.ok(truncAnalyze.analysis, "truncated repo still completes best-effort analysis");

      // 18b. readFolderSelection ignores node_modules/junk/assets BEFORE applying 2,000-file cap and preserves src/
      const fakeFile = (webkitRelativePath: string, content = "") =>
        ({
          name: webkitRelativePath.split("/").pop() ?? "file",
          webkitRelativePath,
          size: Buffer.byteLength(content, "utf8"),
          text: async () => content,
        }) as unknown as File;

      assert.equal(isIgnoredFolderPath(".cache/webpack/chunk.js"), true);
      assert.equal(isIgnoredFolderPath("assets/logo.svg"), true);
      assert.equal(isIgnoredFolderPath("src/app/page.tsx"), false);

      const noisyFiles: File[] = [];
      for (let i = 0; i < 2500; i += 1) {
        noisyFiles.push(fakeFile(`my-app/node_modules/pkg-${i}/index.js`, "module.exports = {};"));
      }
      for (let i = 0; i < 500; i += 1) {
        noisyFiles.push(fakeFile(`my-app/.cache/entry-${i}.json`, "{}"));
        noisyFiles.push(fakeFile(`my-app/assets/icon-${i}.svg`, "<svg/>"));
      }
      // Also add 2,200 non-ignored docs files sorting alphabetically BEFORE src/ to verify prioritization!
      for (let i = 0; i < 2200; i += 1) {
        noisyFiles.push(fakeFile(`my-app/docs/note-${String(i).padStart(4, "0")}.md`, "# doc"));
      }
      noisyFiles.push(
        fakeFile("my-app/package.json", JSON.stringify({ name: "my-app", dependencies: { next: "15.0.0", react: "19.0.0" } })),
        fakeFile("my-app/src/app/globals.css", ":root { --accent: #4f46e5; }"),
        fakeFile("my-app/src/app/page.tsx", "export default function Home() { return <main />; }"),
        fakeFile("my-app/src/components/HeroCard.tsx", "export function HeroCard() { return <section />; }"),
      );

      const folderPayload = await readFolderSelection(noisyFiles as unknown as FileList, "");
      assert.equal(folderPayload.folderName, "my-app");
      assert.equal(folderPayload.allPaths.length, MAX_FOLDER_ALL_PATHS, "allPaths respects the 2,000-file cap");
      assert.ok(
        !folderPayload.allPaths.some((p) => p.startsWith("node_modules/") || p.startsWith(".cache/") || p.endsWith(".svg")),
        "ignored directories and binary/asset files never consume the 2,000-file cap",
      );
      assert.ok(folderPayload.allPaths.includes("package.json"), "package.json preserved under 2k cap");
      assert.ok(folderPayload.allPaths.includes("src/app/globals.css"), "src/app/globals.css preserved under 2k cap");
      assert.ok(folderPayload.allPaths.includes("src/app/page.tsx"), "src/app/page.tsx preserved under 2k cap");
      assert.ok(folderPayload.allPaths.includes("src/components/HeroCard.tsx"), "src/components/HeroCard.tsx preserved under 2k cap");
      assert.ok(folderPayload.files.some((f) => f.path === "src/components/HeroCard.tsx"), "src/ component read cleanly");

      // 18c. Monorepo workspace root auto-resolve (and PR #140 regressions preserved!)
      assert.equal(
        isWorkspaceContainerPackageJson(JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*", "packages/*"] })),
        true,
      );
      assert.equal(
        isWorkspaceContainerPackageJson(JSON.stringify({ name: "root-app", workspaces: ["packages/*"], dependencies: { next: "15.0.0" } })),
        false,
      );
      // Workspace manifest (pnpm-workspace.yaml / turbo.json) + single nested app -> auto-resolves to ["apps/web"]
      assert.deepEqual(
        listAppRoots([
          "package.json",
          "pnpm-workspace.yaml",
          "apps/web/package.json",
          "apps/web/next.config.ts",
          "packages/ui/package.json",
        ]),
        ["apps/web"],
        "pnpm workspace root without web entry does not compete with single nested web app",
      );
      assert.deepEqual(
        listAppRoots([
          "package.json",
          "turbo.json",
          "apps/web/package.json",
          "apps/web/vite.config.ts",
        ]),
        ["apps/web"],
        "turbo workspace root without web entry does not compete with single nested web app",
      );
      // npm/yarn workspaces in root package.json (no turbo.json/pnpm-workspace.yaml) -> auto-resolves to ["apps/web"]
      assert.deepEqual(
        listAppRoots(
          ["package.json", "apps/web/package.json", "apps/web/next.config.ts"],
          { rootPackageJson: JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*"] }) },
        ),
        ["apps/web"],
        "root package.json with workspaces field does not compete with single nested web app",
      );
      // PR #140 regressions preserved!
      assert.deepEqual(
        listAppRoots(["index.html", "examples/demo/package.json", "examples/demo/index.html"]),
        ["", "examples/demo"],
        "PR #140: root static HTML site still counts as a candidate alongside nested demo",
      );
      assert.deepEqual(
        listAppRoots(["dist/package.json", "dist/index.html", "build/package.json", "build/index.html", "node_modules/a/package.json", "node_modules/a/index.html"]),
        [],
        "PR #140: blocked directories stay excluded from app roots",
      );
      assert.deepEqual(
        listAppRoots(["package.json", "turbo.json", "next.config.ts", "apps/web/package.json", "apps/web/next.config.ts"]),
        ["", "apps/web"],
        "root with explicit next.config.ts stays a candidate even if turbo.json exists",
      );

      // End-to-end analyzeGithubRepo on npm-workspaces monorepo (no turbo.json) auto-resolves to apps/web cleanly
      clearGithubTreeCache();
      let pkgFetchCount = 0;
      const npmMonoRootPkg = JSON.stringify({ name: "acme-mono", private: true, workspaces: ["apps/*"] });
      const npmMonoWebPkg = JSON.stringify({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const npmMonoWebCss = ":root { --accent: #0ea5e9; }";
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/npm-mono") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T11:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/npm-mono/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/npm-mono/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(npmMonoRootPkg)), size: Buffer.byteLength(npmMonoRootPkg) },
              { path: "apps/web/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(npmMonoWebPkg)), size: Buffer.byteLength(npmMonoWebPkg) },
              { path: "apps/web/next.config.ts", mode: "100644", type: "blob", sha: hexSha(12), size: 20 },
              { path: "apps/web/src/app/globals.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(npmMonoWebCss)), size: Buffer.byteLength(npmMonoWebCss) },
            ],
          });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/npm-mono/${COMMIT_SHA}/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/npm-mono/${COMMIT_SHA}/`, "");
          if (rel === "package.json") {
            pkgFetchCount += 1;
            return new Response(npmMonoRootPkg, { status: 200 });
          }
          if (rel === "apps/web/package.json") {
            return new Response(npmMonoWebPkg, { status: 200 });
          }
          if (rel === "apps/web/src/app/globals.css") {
            return new Response(npmMonoWebCss, { status: 200 });
          }
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const monoAuto = await analyzeGithubRepo({ fullName: "acme/npm-mono" });
      assert.deepEqual(monoAuto.appRoots, ["apps/web"], "npm workspace root auto-resolves to single nested app");
      assert.ok(monoAuto.analysis, "auto-resolved monorepo analyzes immediately without prompting");
      assert.equal(monoAuto.analysis?.linkedRepo.rootPath, "apps/web");
      assert.equal(pkgFetchCount, 1, "root package.json read once and reused from per-call blob cache");

      // 18d. Public quota reduction (raw.githubusercontent.com, redirect guard) + 0 duplicate git/trees across 2-step monorepo pick
      assert.equal(buildRawGithubFileUrl("acme", "web", "main", ".env"), null, "raw URL builder rejects blocked secret paths");
      assert.equal(buildRawGithubFileUrl("acme", "web", "main", "../secret.txt"), null, "raw URL builder rejects traversal");
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "release/v1", "src/app/globals.css"),
        "https://raw.githubusercontent.com/acme/web/release/v1/src/app/globals.css",
      );

      clearGithubTreeCache();
      let publicPushedAt = "2026-12-08T12:00:00Z";
      const publicApiCalls: string[] = [];
      const publicRawCalls: string[] = [];
      const quotaRootPkg = JSON.stringify({ name: "quota-mono", private: true });
      const quotaWebPkg = JSON.stringify({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const quotaWebCss = ":root { --accent: #22c55e; }";
      const quotaCompSrc = "export function Comp() { return <div />; }";
      const multiAppTreeEntries = [
        { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(quotaRootPkg)), size: Buffer.byteLength(quotaRootPkg) },
        { path: "pnpm-workspace.yaml", mode: "100644", type: "blob", sha: hexSha(21), size: 25 },
        { path: "apps/web/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(quotaWebPkg)), size: Buffer.byteLength(quotaWebPkg) },
        { path: "apps/web/next.config.ts", mode: "100644", type: "blob", sha: hexSha(23), size: 20 },
        { path: "apps/web/src/app/globals.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(quotaWebCss)), size: Buffer.byteLength(quotaWebCss) },
        ...Array.from({ length: 12 }, (_, idx) => ({
          path: `apps/web/src/components/Comp${idx}.tsx`,
          mode: "100644",
          type: "blob",
          sha: computeGitBlobSha(Buffer.from(quotaCompSrc)),
          size: Buffer.byteLength(quotaCompSrc),
        })),
        { path: "apps/docs/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(quotaWebPkg)), size: Buffer.byteLength(quotaWebPkg) },
        { path: "apps/docs/vite.config.ts", mode: "100644", type: "blob", sha: hexSha(26), size: 20 },
      ];

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("https://api.github.com/")) publicApiCalls.push(url);
        if (url.startsWith("https://raw.githubusercontent.com/")) publicRawCalls.push(url);
        if (url === "https://api.github.com/repos/acme/quota-public") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: publicPushedAt });
        }
        if (url === "https://api.github.com/repos/acme/quota-public/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/quota-public/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({ sha: TREE_SHA, tree: multiAppTreeEntries });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/quota-public/${COMMIT_SHA}/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/quota-public/${COMMIT_SHA}/`, "");
          if (rel === "package.json") {
            return new Response(quotaRootPkg, { status: 200 });
          }
          if (rel.endsWith("package.json")) {
            return new Response(quotaWebPkg, { status: 200 });
          }
          if (rel.endsWith(".css")) {
            return new Response(quotaWebCss, { status: 200 });
          }
          return new Response(quotaCompSrc, { status: 200 });
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      // Step 1: multi-app picker stops after tree
      const step1 = await analyzeGithubRepo({ fullName: "acme/quota-public" });
      assert.equal(step1.analysis, null);
      assert.deepEqual(step1.appRoots, ["apps/docs", "apps/web"]);
      // Step 2: user selects apps/web -> reuses cached tree (0 duplicate git/trees) & fetches 14+ files via raw.githubusercontent.com (0 /git/blobs/ REST calls!)
      const step2 = await analyzeGithubRepo({ fullName: "acme/quota-public", rootPath: "apps/web" });
      assert.ok(step2.analysis);
      assert.equal(
        publicApiCalls.filter((u) => u.includes("/git/trees/")).length,
        1,
        "2-step monorepo pick fetches git/trees exactly once (0 duplicates)",
      );
      assert.equal(
        publicApiCalls.filter((u) => u.includes("/git/blobs/")).length,
        0,
        "public import reads files via raw.githubusercontent.com (0 /git/blobs/ REST calls)",
      );
      assert.ok(publicRawCalls.length >= 14, `fetched all allowlisted files via raw host (got ${publicRawCalls.length})`);

      // Pushing a new commit (pushed_at changes) invalidates tree cache cleanly
      publicPushedAt = "2026-12-08T12:05:00Z";
      await analyzeGithubRepo({ fullName: "acme/quota-public", rootPath: "apps/web" });
      assert.equal(
        publicApiCalls.filter((u) => u.includes("/git/trees/")).length,
        2,
        "changed pushed_at invalidates cached tree on re-sync",
      );

      // 18e. Redirect from raw.githubusercontent.com to foreign host is NEVER followed (falls back cleanly to /git/blobs/)
      clearGithubTreeCache();
      let foreignHostHit = false;
      let restFallbackBlobHit = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("evil.example")) {
          foreignHostHit = true;
          return new Response("pwned", { status: 200 });
        }
        if (url === "https://api.github.com/repos/acme/raw-redirect") {
          return jsonRes({ default_branch: "main", homepage: null });
        }
        if (url === "https://api.github.com/repos/acme/raw-redirect/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/raw-redirect/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [{ path: "package.json", mode: "100644", type: "blob", sha: hexSha(50), size: 40 }],
          });
        }
        if (url.startsWith("https://raw.githubusercontent.com/")) {
          return new Response(null, { status: 302, headers: { location: "https://evil.example/secret" } });
        }
        if (url === `https://api.github.com/repos/acme/raw-redirect/git/blobs/${hexSha(50)}`) {
          restFallbackBlobHit = true;
          return jsonRes({
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ name: "safe-fallback" })).toString("base64"),
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const redirRes = await fetchGitHubRepoFilesWithToken({ token: null, fullName: "acme/raw-redirect" });
      assert.equal(foreignHostHit, false, "3xx redirect on raw.githubusercontent.com is never followed");
      assert.equal(restFallbackBlobHit, true, "falls back cleanly to /git/blobs/ when raw returns 3xx");
      assert.equal(redirRes.files.length, 1);

      // 18f. Installed repo import batches 15 files into 1 single GraphQL call (0 /git/blobs/ REST calls) & 0 duplicate trees
      clearGithubTreeCache();
      const installedCalls: string[] = [];
      const installedTreeEntries = [
        { path: "package.json", mode: "100644", type: "blob", sha: hexSha(100), size: 90 },
        { path: "src/app/globals.css", mode: "100644", type: "blob", sha: hexSha(101), size: 35 },
        ...Array.from({ length: 13 }, (_, idx) => ({
          path: `src/components/Item${idx}.tsx`,
          mode: "100644",
          type: "blob",
          sha: hexSha(110 + idx),
          size: 50,
        })),
      ];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        installedCalls.push(url);
        if (url.startsWith("https://raw.githubusercontent.com/")) {
          throw new Error("Authenticated installation fetch must NEVER call raw.githubusercontent.com");
        }
        if (url === "https://api.github.com/repos/acme/private-batch") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T13:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/private-batch/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/private-batch/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({ sha: TREE_SHA, tree: installedTreeEntries });
        }
        if (url === "https://api.github.com/graphql") {
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer ghs_inst_token");
          const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
          const repoPayload: Record<string, { byteSize: number; isBinary: boolean; text: string }> = {};
          const aliasMatches = [...(body.query ?? "").matchAll(/f(\d+):\s*object\(oid:\s*"([a-f0-9]+)"\)/gi)];
          for (const m of aliasMatches) {
            const alias = `f${m[1]}`;
            const oid = m[2]!;
            const text =
              oid === hexSha(100)
                ? JSON.stringify({ name: "priv-app", dependencies: { next: "15.0.0", react: "19.0.0" } })
                : oid === hexSha(101)
                  ? ":root { --accent: #ec4899; }"
                  : "export function Item() { return <div />; }";
            repoPayload[alias] = { byteSize: Buffer.byteLength(text, "utf8"), isBinary: false, text };
          }
          return jsonRes({ data: { repository: repoPayload } });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const installedFetched = await fetchGitHubRepoFilesWithToken({
        token: "ghs_inst_token",
        fullName: "acme/private-batch",
        cacheScope: "inst:99",
      });
      assert.equal(installedFetched.files.length, 15, "all 15 installed repo files fetched");
      assert.equal(
        installedCalls.filter((u) => u === "https://api.github.com/graphql").length,
        1,
        "installed repo batches all 15 blobs into 1 GraphQL call",
      );
      assert.equal(
        installedCalls.filter((u) => u.includes("/git/blobs/")).length,
        0,
        "0 individual /git/blobs/ REST calls needed when GraphQL batch succeeds",
      );
      assert.equal(
        installedCalls.filter((u) => u.includes("/git/trees/")).length,
        1,
        "single git/trees fetch",
      );

      // 18g. Settings GitHubConnectionSection does not eagerly call /api/integrations/github/repos or depend on raw currentUser object
      const settingsSrc = readRepoFile("app/(dashboard)/settings/GitHubConnectionSection.tsx");
      assert.ok(
        !settingsSrc.includes("/api/integrations/github/repos"),
        "GitHubConnectionSection must not eagerly fetch /api/integrations/github/repos on mount",
      );
      assert.ok(
        !/\[\s*convexReady\s*,\s*currentUser\s*,\s*signedIn\s*\]/.test(settingsSrc),
        "GitHubConnectionSection status effect must depend on stable primitive user ID rather than raw currentUser object",
      );

      // 18h. Failed readBlobByPath during resolveRootPath does NOT poison blobContentCache, and
      //      unnormalized paths under symlinks (e.g. ./link/file.ts) are excluded from parseGitTreeEntries.
      clearGithubTreeCache();
      let pkgAttempts = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/transient-read") {
          return jsonRes({ default_branch: "main", homepage: null });
        }
        if (url === "https://api.github.com/repos/acme/transient-read/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/transient-read/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: hexSha(201), size: 64 },
              { path: "link", mode: "120000", type: "blob", sha: hexSha(202), size: 12 },
              { path: "./link/secret.css", mode: "100644", type: "blob", sha: hexSha(203), size: 32 },
            ],
          });
        }
        if (url.startsWith("https://raw.githubusercontent.com/")) {
          return new Response("upstream error", { status: 503 });
        }
        if (url === `https://api.github.com/repos/acme/transient-read/git/blobs/${hexSha(201)}`) {
          pkgAttempts += 1;
          if (pkgAttempts === 1) {
            return new Response("transient 503", { status: 503 });
          }
          return jsonRes({
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ name: "recovered-app" })).toString("base64"),
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const recovered = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/transient-read",
        resolveRootPath: async (_paths, readBlob) => {
          const probe = await readBlob("package.json");
          assert.equal(probe, null, "first transient 503 read returns null");
          return "";
        },
      });
      assert.equal(pkgAttempts, 2, "failed readBlobByPath is not cached, so main fetch retries package.json");
      assert.deepEqual(
        recovered.allPaths,
        ["package.json"],
        "parseGitTreeEntries excludes unnormalized ./link/secret.css under symlink link",
      );
      assert.equal(recovered.files.length, 1, "retried package.json succeeds and is returned");

      // Persistent 503 across readBlobByPath and main loop must throw GITHUB_FILES_FETCH_INCOMPLETE:502
      clearGithubTreeCache();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/persistent-503") {
          return jsonRes({ default_branch: "main", homepage: null });
        }
        if (url === "https://api.github.com/repos/acme/persistent-503/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/persistent-503/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [{ path: "package.json", mode: "100644", type: "blob", sha: hexSha(204), size: 64 }],
          });
        }
        if (url.startsWith("https://raw.githubusercontent.com/") || url.includes("/git/blobs/")) {
          return new Response("service unavailable", { status: 503 });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      await assert.rejects(
        () =>
          fetchGitHubRepoFilesWithToken({
            token: null,
            fullName: "acme/persistent-503",
            resolveRootPath: async (_paths, readBlob) => {
              await readBlob("package.json");
              return "";
            },
          }),
        /GITHUB_FILES_FETCH_INCOMPLETE:502/,
        "persistent blob 503 after readBlobByPath surfaces GITHUB_FILES_FETCH_INCOMPLETE:502 instead of empty files",
      );
    } finally {
      clearGithubTreeCache();
      globalThis.fetch = originalFetch;
    }
  });

  await check("19. PR #147 Codex findings #1, #2, #4: raw SHA-1 verification, workspace-root apps & truncated subtree fetch + warnings", async () => {
    const originalFetch = globalThis.fetch;
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    try {
      // 19a. Finding #1: Exact git blob SHA-1 verification on raw.githubusercontent.com + immutable /git/blobs fallback on branch drift
      assert.equal(
        computeGitBlobSha(Buffer.from("hello", "utf8")),
        "b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0",
        "computeGitBlobSha matches git hash-object SHA-1 exactly",
      );

      clearGithubTreeCache();
      const pkgPinned = JSON.stringify({ name: "single-rev-app", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const cssPinned = ":root { --accent: #2563eb; }";
      const cssDrifted = ":root { --accent: #ef4444; } /* newer commit pushed mid-import */";
      const cardPinned = "export function Card() { return <section>Pinned</section>; }";

      const pkgSha = computeGitBlobSha(Buffer.from(pkgPinned, "utf8"));
      const cssSha = computeGitBlobSha(Buffer.from(cssPinned, "utf8"));
      const cardSha = computeGitBlobSha(Buffer.from(cardPinned, "utf8"));

      const rawHits: string[] = [];
      const blobHits: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/single-rev") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T14:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/single-rev/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/single-rev/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: pkgSha, size: Buffer.byteLength(pkgPinned) },
              { path: "src/app/globals.css", mode: "100644", type: "blob", sha: cssSha, size: Buffer.byteLength(cssPinned) },
              { path: "src/components/Card.tsx", mode: "100644", type: "blob", sha: cardSha, size: Buffer.byteLength(cardPinned) },
            ],
          });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/single-rev/${COMMIT_SHA}/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/single-rev/${COMMIT_SHA}/`, "");
          rawHits.push(rel);
          if (rel === "package.json") return new Response(pkgPinned, { status: 200 });
          // Simulate a stale raw-host response for globals.css only
          if (rel === "src/app/globals.css") return new Response(cssDrifted, { status: 200 });
          if (rel === "src/components/Card.tsx") return new Response(cardPinned, { status: 200 });
        }
        if (url.startsWith("https://api.github.com/repos/acme/single-rev/git/blobs/")) {
          const sha = url.split("/git/blobs/")[1]!;
          blobHits.push(sha);
          if (sha === cssSha) {
            return jsonRes({
              encoding: "base64",
              content: Buffer.from(cssPinned, "utf8").toString("base64"),
            });
          }
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const singleRev = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/single-rev",
      });
      assert.equal(singleRev.files.length, 3, "all 3 files fetched cleanly");
      assert.equal(
        singleRev.files.find((f) => f.path === "src/app/globals.css")?.content,
        cssPinned,
        "mismatched raw file falls back to immutable /git/blobs/{sha} and preserves exact pinned revision bytes",
      );
      assert.deepEqual(
        blobHits,
        [cssSha],
        "ONLY the drifted file hits /git/blobs/{sha}; matching files use 0 REST blob calls",
      );
      assert.ok(
        rawHits.includes("package.json") && rawHits.includes("src/components/Card.tsx"),
        "unchanged files continue using raw.githubusercontent.com even after a single-file SHA mismatch",
      );

      // 19b. Finding #2: Keep real web apps at workspace roots in the picker
      assert.equal(
        hasRootWebAppMarker(["package.json", "pnpm-workspace.yaml", "app/(marketing)/layout.tsx"]),
        true,
        "recognizes root Next.js route-group layout",
      );
      assert.equal(
        hasRootWebAppMarker(["package.json", "src/app/(site)/page.tsx"]),
        true,
        "recognizes src/app route-group page",
      );
      assert.equal(
        hasRootWebAppMarker(["package.json", "apps/web/app/(marketing)/layout.tsx"]),
        false,
        "does NOT falsely match nested apps/web/app/(marketing)/layout.tsx as a root marker",
      );
      assert.equal(
        hasWebFrameworkDependency(JSON.stringify({ name: "root-app", devDependencies: { vite: "6.0.0" } })),
        true,
        "inspects devDependencies for web framework dependencies",
      );
      assert.equal(
        isWorkspaceContainerPackageJson(
          JSON.stringify({
            name: "root-app",
            workspaces: ["packages/*"],
            devDependencies: { vite: "6.0.0" },
            scripts: { dev: "vite" },
          }),
        ),
        false,
        "root package.json with workspaces + devDependencies.vite + dev:vite script is NOT a pure workspace container",
      );
      assert.equal(
        isWorkspaceContainerPackageJson(
          JSON.stringify({
            name: "mono-root",
            workspaces: ["apps/*"],
            devDependencies: { vite: "^6.0.0", vitest: "^3.0.0" },
            scripts: { test: "vitest" },
          }),
        ),
        true,
        "workspace root with vite + vitest test tooling only (no web-app script) IS a workspace container",
      );
      assert.deepEqual(
        listAppRoots([
          "package.json",
          "pnpm-workspace.yaml",
          "app/(marketing)/layout.tsx",
          "docs/package.json",
          "docs/next.config.ts",
        ]),
        ["", "docs"],
        "root Next.js app with route-group layout + pnpm-workspace.yaml + docs/ stays in picker",
      );
      assert.deepEqual(
        listAppRoots(
          ["package.json", "turbo.json", "docs/package.json", "docs/next.config.ts"],
          { rootPackageJson: JSON.stringify({ name: "main-app", dependencies: { next: "15.0.0", "react-dom": "19.0.0" } }) },
        ),
        ["", "docs"],
        "root package.json depending on next stays in picker even when turbo.json is present",
      );
      // End-to-end analyzeGithubRepo with root package.json depending on next + pnpm-workspace.yaml + docs/
      clearGithubTreeCache();
      const wsRootAppPkg = JSON.stringify({ name: "site-root", dependencies: { next: "15.0.0", react: "19.0.0" } });
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/root-next-with-docs") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T15:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/root-next-with-docs/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/root-next-with-docs/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(wsRootAppPkg)), size: Buffer.byteLength(wsRootAppPkg) },
              { path: "pnpm-workspace.yaml", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("packages:\n  - docs\n")), size: 18 },
              { path: "docs/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(wsRootAppPkg)), size: Buffer.byteLength(wsRootAppPkg) },
              { path: "docs/next.config.ts", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("export default {};")), size: 18 },
            ],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/root-next-with-docs/${COMMIT_SHA}/package.json`) {
          return new Response(wsRootAppPkg, { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const rootNextPick = await analyzeGithubRepo({ fullName: "acme/root-next-with-docs" });
      assert.deepEqual(
        rootNextPick.appRoots,
        ["", "docs"],
        "analyzeGithubRepo keeps workspace-root Next.js app in picker alongside docs/",
      );
      assert.equal(rootNextPick.analysis, null, "prompts picker instead of silently auto-importing docs/");

      // 19c. Finding #4 Part A: Truncated root tree fetches selected subfolder subtree separately & clears warning when complete
      clearGithubTreeCache();
      const subPkg = JSON.stringify({ name: "web-sub", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const subCss = ":root { --accent: #7c3aed; }";
      const subPage = "export default function PricingPage() { return <main>Pricing</main>; }";
      const subComp = "export function PricingCard() { return <article>Pro</article>; }";
      const subtreeUrls: string[] = [];

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/huge-mono") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T16:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/huge-mono/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/huge-mono/git/trees/${TREE_SHA}?recursive=1`) {
          // Root tree is truncated and omits apps/web/src/app/pricing/page.tsx and apps/web/src/components/PricingCard.tsx!
          return jsonRes({
            sha: TREE_SHA,
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("{}")), size: 2 },
              { path: "apps/web", mode: "040000", type: "tree", sha: "sub-tree-sha-apps-web" },
              { path: "apps/web/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subPkg)), size: Buffer.byteLength(subPkg) },
            ],
          });
        }
        if (url === "https://api.github.com/repos/acme/huge-mono/git/trees/sub-tree-sha-apps-web?recursive=1") {
          subtreeUrls.push(url);
          return jsonRes({
            sha: "sub-tree-sha-apps-web",
            truncated: false,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subPkg)), size: Buffer.byteLength(subPkg) },
              { path: "src/app/globals.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subCss)), size: Buffer.byteLength(subCss) },
              { path: "src/app/pricing/page.tsx", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subPage)), size: Buffer.byteLength(subPage) },
              { path: "src/components/PricingCard.tsx", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subComp)), size: Buffer.byteLength(subComp) },
              { path: "src/components/LinkTrap.tsx", mode: "120000", type: "blob", sha: computeGitBlobSha(Buffer.from("../.env")), size: 7 },
            ],
          });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/huge-mono/${COMMIT_SHA}/apps/web/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/huge-mono/${COMMIT_SHA}/apps/web/`, "");
          if (rel === "package.json") return new Response(subPkg, { status: 200 });
          if (rel === "src/app/globals.css") return new Response(subCss, { status: 200 });
          if (rel === "src/app/pricing/page.tsx") return new Response(subPage, { status: 200 });
          if (rel === "src/components/PricingCard.tsx") return new Response(subComp, { status: 200 });
          throw new Error(`Unexpected raw path in subtree: ${rel}`);
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const completeSubtree = await analyzeGithubRepo({ fullName: "acme/huge-mono", rootPath: "apps/web" });
      assert.equal(subtreeUrls.length, 1, "fetches apps/web subtree separately when root tree is truncated");
      assert.equal(completeSubtree.treeTruncated, undefined, "clears treeTruncated when selected subtree is complete");
      assert.equal(completeSubtree.warnings, undefined, "emits no truncated warning when selected subtree is complete");
      assert.ok(
        completeSubtree.analysis?.routes.some((r) => r.path === "/pricing"),
        "indexes routes recovered from separate apps/web subtree fetch",
      );
      assert.ok(
        completeSubtree.analysis?.components.some((c) => c.name === "PricingCard"),
        "indexes components recovered from separate apps/web subtree fetch",
      );
      assert.ok(
        !completeSubtree.analysis?.components.some((c) => c.name === "LinkTrap"),
        "excludes git symlinks inside the fetched subtree",
      );

      // 19d. Finding #4 Part A immutable walk + Part B warning propagation when subtree is STILL truncated
      clearGithubTreeCache();
      const walkedUrls: string[] = [];
      let mutableRefColonHit = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("%3A") || url.includes("main:apps")) {
          mutableRefColonHit = true;
        }
        if (url === "https://api.github.com/repos/acme/still-truncated") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-08T16:30:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/still-truncated/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/still-truncated/git/trees/${TREE_SHA}?recursive=1`) {
          // Root tree omits both apps and apps/web tree entries -> must walk immutable still-trunc-root
          return jsonRes({
            sha: TREE_SHA,
            truncated: true,
            tree: [{ path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("{}")), size: 2 }],
          });
        }
        if (url === `https://api.github.com/repos/acme/still-truncated/git/trees/${TREE_SHA}`) {
          walkedUrls.push(url);
          return jsonRes({
            sha: TREE_SHA,
            tree: [{ path: "apps", mode: "040000", type: "tree", sha: "still-trunc-apps" }],
          });
        }
        if (url === "https://api.github.com/repos/acme/still-truncated/git/trees/still-trunc-apps") {
          walkedUrls.push(url);
          return jsonRes({
            sha: "still-trunc-apps",
            tree: [{ path: "web", mode: "040000", type: "tree", sha: "still-trunc-web" }],
          });
        }
        if (url === "https://api.github.com/repos/acme/still-truncated/git/trees/still-trunc-web?recursive=1") {
          walkedUrls.push(url);
          return jsonRes({
            sha: "still-trunc-web",
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subPkg)), size: Buffer.byteLength(subPkg) },
              { path: "src/app/globals.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(subCss)), size: Buffer.byteLength(subCss) },
            ],
          });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/still-truncated/${COMMIT_SHA}/apps/web/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/still-truncated/${COMMIT_SHA}/apps/web/`, "");
          if (rel === "package.json") return new Response(subPkg, { status: 200 });
          if (rel === "src/app/globals.css") return new Response(subCss, { status: 200 });
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const stillTrunc = await analyzeGithubRepo({ fullName: "acme/still-truncated", rootPath: "apps/web" });
      assert.equal(mutableRefColonHit, false, "never queries mutable branch:rootPath tree spec");
      assert.deepEqual(
        walkedUrls,
        [
          `https://api.github.com/repos/acme/still-truncated/git/trees/${TREE_SHA}`,
          "https://api.github.com/repos/acme/still-truncated/git/trees/still-trunc-apps",
          "https://api.github.com/repos/acme/still-truncated/git/trees/still-trunc-web?recursive=1",
        ],
        "walks immutable root tree SHA segment-by-segment before fetching recursive folder subtree",
      );
      assert.equal(stillTrunc.treeTruncated, true, "keeps treeTruncated: true when subtree itself is truncated");
      assert.ok(stillTrunc.warnings?.some((w) => /truncated/i.test(w)), "emits truncated warning when subtree is still truncated");

      // Verify setup-requests.ts (`analyzeTarget`) & setup-steps.ts (`applyWarnings`) preserve treeTruncated + warnings
      globalThis.fetch = (async () =>
        jsonRes({
          analysis: stillTrunc.analysis,
          appRoots: stillTrunc.appRoots,
          previewUrl: null,
          treeTruncated: stillTrunc.treeTruncated,
          warnings: stillTrunc.warnings,
        })) as typeof fetch;

      const targetRes = await analyzeTarget(
        { kind: "public", fullName: "acme/still-truncated", githubConnected: false, githubConfigured: true },
        "apps/web",
        new AbortController().signal,
        true,
      );
      assert.equal(targetRes.treeTruncated, true, "analyzeTarget preserves treeTruncated from /api/projects/analyze-repo");
      assert.deepEqual(targetRes.warnings, stillTrunc.warnings, "analyzeTarget preserves warnings from /api/projects/analyze-repo");

      const warnedState = applyWarnings(initialSetupState(), targetRes.warnings, targetRes.treeTruncated);
      assert.equal(warnedState.treeTruncated, true, "applyWarnings stores treeTruncated on SetupState");
      assert.deepEqual(warnedState.warnings, stillTrunc.warnings, "applyWarnings stores warnings on SetupState");

      const progressSrc = readRepoFile("components/new-project/RepoSetupProgress.tsx");
      const setupHookSrc = readRepoFile("components/new-project/useRepoSetup.ts");
      assert.ok(setupHookSrc.includes("applyWarnings("), "useRepoSetup threads analysis warnings into SetupState");
      assert.ok(
        progressSrc.includes("AnalysisWarningsBanner") && progressSrc.includes("state.warnings"),
        "RepoSetupProgress renders non-blocking warnings banner from SetupState",
      );
    } finally {
      clearGithubTreeCache();
      globalThis.fetch = originalFetch;
    }
  });

  await check("20. PR #147 Round 2 fixes: immutable tree walk, release+stable raw ref + blob fallback, Vite/Vitest workspace root", async () => {
    const originalFetch = globalThis.fetch;
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    try {
      // 20a. Finding #1: Truncated root tree with known prefix `apps` walks from `apps` SHA (never mutable `main:apps/web`),
      //      and symlink / missing root SHA stops cleanly keeping truncated: true.
      clearGithubTreeCache();
      const webPkg = JSON.stringify({ name: "web-app", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const webCss = ":root { --accent: #0ea5e9; }";
      const webPage = "export default function HomePage() { return <main>Immutable</main>; }";
      const prefixWalkCalls: string[] = [];
      let sawMutableBranchPath = false;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("%3A") || url.includes("main:apps")) {
          sawMutableBranchPath = true;
        }
        if (url === "https://api.github.com/repos/acme/prefix-walk") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-09T01:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/prefix-walk/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/prefix-walk/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("{}")), size: 2 },
              // Known prefix `apps` tree SHA, while `apps/web` itself was truncated out
              { path: "apps", mode: "040000", type: "tree", sha: "immutable-apps-sha" },
            ],
          });
        }
        if (url === "https://api.github.com/repos/acme/prefix-walk/git/trees/immutable-apps-sha") {
          prefixWalkCalls.push(url);
          return jsonRes({
            sha: "immutable-apps-sha",
            tree: [{ path: "web", mode: "040000", type: "tree", sha: "immutable-web-sha" }],
          });
        }
        if (url === "https://api.github.com/repos/acme/prefix-walk/git/trees/immutable-web-sha?recursive=1") {
          prefixWalkCalls.push(url);
          return jsonRes({
            sha: "immutable-web-sha",
            truncated: false,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(webPkg)), size: Buffer.byteLength(webPkg) },
              { path: "src/app/globals.css", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(webCss)), size: Buffer.byteLength(webCss) },
              { path: "src/app/page.tsx", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(webPage)), size: Buffer.byteLength(webPage) },
            ],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/prefix-walk/${COMMIT_SHA}/package.json`) {
          return new Response("{}", { status: 200 });
        }
        if (url.startsWith(`https://raw.githubusercontent.com/acme/prefix-walk/${COMMIT_SHA}/apps/web/`)) {
          const rel = url.replace(`https://raw.githubusercontent.com/acme/prefix-walk/${COMMIT_SHA}/apps/web/`, "");
          if (rel === "package.json") return new Response(webPkg, { status: 200 });
          if (rel === "src/app/globals.css") return new Response(webCss, { status: 200 });
          if (rel === "src/app/page.tsx") return new Response(webPage, { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const prefixRecovered = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/prefix-walk",
        rootPath: "apps/web",
      });
      assert.equal(sawMutableBranchPath, false, "prefix walk never queries mutable branch:path spec");
      assert.deepEqual(
        prefixWalkCalls,
        [
          "https://api.github.com/repos/acme/prefix-walk/git/trees/immutable-apps-sha",
          "https://api.github.com/repos/acme/prefix-walk/git/trees/immutable-web-sha?recursive=1",
        ],
        "reuses already-known `apps` tree SHA to walk directly to `web` without re-fetching root tree",
      );
      assert.equal(prefixRecovered.resolvedRef, COMMIT_SHA, "subtree walks preserve the selected commit");
      assert.equal(prefixRecovered.truncated, false, "clears truncated once immutable subfolder tree is complete");
      assert.ok(
        prefixRecovered.allPaths.includes("apps/web/src/app/page.tsx"),
        "recovers route paths from immutable subfolder tree",
      );
      assert.ok(
        prefixRecovered.files.some((f) => f.path === "apps/web/package.json") &&
          prefixRecovered.files.some((f) => f.path === "apps/web/src/app/globals.css"),
        "reads allowlisted files recovered from immutable subfolder tree",
      );

      // Symlink encountered during immutable walk stops immediately and keeps truncated: true
      clearGithubTreeCache();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/symlink-walk") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-09T01:05:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/symlink-walk/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/symlink-walk/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("{}")), size: 2 },
            ],
          });
        }
        if (url === `https://api.github.com/repos/acme/symlink-walk/git/trees/${TREE_SHA}`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [{ path: "apps", mode: "120000", type: "blob", sha: "sym-apps-blob" }],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/symlink-walk/${COMMIT_SHA}/package.json`) {
          return new Response("{}", { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const symResult = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/symlink-walk",
        rootPath: "apps/web",
      });
      assert.equal(symResult.truncated, true, "symlink ancestor during walk keeps truncated: true");

      // Missing treeData.sha never queries mutable branch ref and keeps truncated: true
      clearGithubTreeCache();
      let extraTreeFetched = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/no-root-sha") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-09T01:10:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/no-root-sha/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/no-root-sha/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            truncated: true,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("{}")), size: 2 },
            ],
          });
        }
        if (url.includes("/git/trees/")) {
          extraTreeFetched = true;
        }
        if (url === `https://raw.githubusercontent.com/acme/no-root-sha/${COMMIT_SHA}/package.json`) {
          return new Response("{}", { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const noShaResult = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/no-root-sha",
        rootPath: "apps/web",
      });
      assert.equal(extraTreeFetched, false, "does not query mutable branch ref when treeData.sha is absent");
      assert.equal(noShaResult.truncated, true, "keeps truncated: true when treeData.sha is absent");

      // 20b. Finding #2: Valid branch like `release+stable` works via raw.githubusercontent.com (`release%2Bstable`),
      //      and unencodable refs return null (never throw) and cleanly fall back to `/git/blobs/{sha}`.
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "release+stable", "package.json"),
        "https://raw.githubusercontent.com/acme/web/release%2Bstable/package.json",
        "buildRawGithubFileUrl encodes release+stable as release%2Bstable",
      );
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "feat/user@org,a=b", "src/app/page.tsx"),
        "https://raw.githubusercontent.com/acme/web/feat/user%40org%2Ca%3Db/src/app/page.tsx",
        "buildRawGithubFileUrl encodes valid git ref characters per segment",
      );
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "bad?ref=1", "package.json"),
        null,
        "buildRawGithubFileUrl returns null (never throws) on query character",
      );
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "bad#frag", "package.json"),
        null,
        "buildRawGithubFileUrl returns null (never throws) on fragment character",
      );
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "main..dev", "package.json"),
        null,
        "buildRawGithubFileUrl returns null (never throws) on double-dot ref",
      );
      assert.equal(
        buildRawGithubFileUrl("acme", "web", "a//b", "package.json"),
        null,
        "buildRawGithubFileUrl returns null (never throws) on empty segment",
      );

      // End-to-end public import on default branch `release+stable`
      clearGithubTreeCache();
      const plusPkg = JSON.stringify({ name: "plus-branch", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const plusPkgSha = computeGitBlobSha(Buffer.from(plusPkg, "utf8"));
      let plusRawHit = false;
      let plusBlobHit = false;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/plus-branch") {
          return jsonRes({ default_branch: "release+stable", homepage: null, pushed_at: "2026-12-09T01:20:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/plus-branch/commits?sha=release%2Bstable&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/plus-branch/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: plusPkgSha, size: Buffer.byteLength(plusPkg) },
            ],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/plus-branch/${COMMIT_SHA}/package.json`) {
          plusRawHit = true;
          return new Response(plusPkg, { status: 200 });
        }
        if (url.includes("/git/blobs/")) {
          plusBlobHit = true;
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const plusImport = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/plus-branch",
      });
      assert.equal(plusRawHit, true, "public import resolves release+stable before fetching raw files");
      assert.equal(plusBlobHit, false, "release+stable succeeds without falling back to /git/blobs");
      assert.equal(plusImport.files.length, 1, "release+stable returns package.json cleanly");

      // Deliberately unencodable default branch falls back to /git/blobs/{sha} instead of throwing INVALID_GIT_REF
      clearGithubTreeCache();
      let unencodableRawHit = false;
      let unencodableBlobHit = false;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/odd-ref") {
          return jsonRes({ default_branch: "odd?branch", homepage: null, pushed_at: "2026-12-09T01:25:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/odd-ref/commits?sha=odd%3Fbranch&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/odd-ref/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: plusPkgSha, size: Buffer.byteLength(plusPkg) },
            ],
          });
        }
        if (url.startsWith("https://raw.githubusercontent.com/")) {
          unencodableRawHit = true;
        }
        if (url === `https://api.github.com/repos/acme/odd-ref/git/blobs/${plusPkgSha}`) {
          unencodableBlobHit = true;
          return jsonRes({
            encoding: "base64",
            content: Buffer.from(plusPkg, "utf8").toString("base64"),
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const oddRefImport = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/odd-ref",
      });
      assert.equal(unencodableRawHit, false, "unencodable ref never calls raw.githubusercontent.com");
      assert.equal(unencodableBlobHit, true, "unencodable ref falls back cleanly to immutable /git/blobs/{sha}");
      assert.equal(oddRefImport.files[0]?.content, plusPkg, "unencodable ref import succeeds with exact file contents");

      // 20c. Finding #5: Workspace root with test-only Vite/Vitest auto-resolves to apps/web,
      //      while root Vite app (dev:vite or index.html) and root Next.js app stay in picker.
      const vitestRootPkg = JSON.stringify({
        name: "workspace-root",
        private: true,
        workspaces: ["apps/*", "packages/*"],
        devDependencies: { vite: "^6.0.0", vitest: "^3.0.0" },
        scripts: { test: "vitest", build: "turbo run build" },
      });
      assert.deepEqual(
        listAppRoots(
          ["package.json", "vitest.config.ts", "apps/web/package.json", "apps/web/next.config.ts"],
          { rootPackageJson: vitestRootPkg },
        ),
        ["apps/web"],
        "workspace root with vite + vitest test tooling only auto-resolves to apps/web",
      );
      assert.deepEqual(
        listAppRoots(
          ["package.json", "apps/web/package.json", "apps/web/next.config.ts"],
          {
            rootPackageJson: JSON.stringify({
              name: "root-vite-app",
              workspaces: ["apps/*"],
              devDependencies: { vite: "^6.0.0", vitest: "^3.0.0" },
              scripts: { dev: "vite", test: "vitest" },
            }),
          },
        ),
        ["", "apps/web"],
        "workspace root with dev:vite script stays in picker alongside apps/web",
      );
      assert.deepEqual(
        listAppRoots(
          ["package.json", "index.html", "apps/web/package.json", "apps/web/next.config.ts"],
          { rootPackageJson: vitestRootPkg },
        ),
        ["", "apps/web"],
        "workspace root with index.html stays in picker alongside apps/web",
      );
      assert.deepEqual(
        listAppRoots(
          ["package.json", "app/(marketing)/page.tsx", "apps/web/package.json", "apps/web/next.config.ts"],
          { rootPackageJson: vitestRootPkg },
        ),
        ["", "apps/web"],
        "workspace root with Next.js route-group page stays in picker alongside apps/web",
      );

      // End-to-end analyzeGithubRepo auto-resolves test-only Vite/Vitest workspace root to apps/web
      clearGithubTreeCache();
      const nestedAppPkg = JSON.stringify({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const nestedAppPage = "export default function Page() { return <main>App</main>; }";
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/vitest-mono") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-09T01:30:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/vitest-mono/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/vitest-mono/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(vitestRootPkg)), size: Buffer.byteLength(vitestRootPkg) },
              { path: "vitest.config.ts", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("export default {};")), size: 18 },
              { path: "apps/web/package.json", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(nestedAppPkg)), size: Buffer.byteLength(nestedAppPkg) },
              { path: "apps/web/next.config.ts", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from("export default {};")), size: 18 },
              { path: "apps/web/src/app/page.tsx", mode: "100644", type: "blob", sha: computeGitBlobSha(Buffer.from(nestedAppPage)), size: Buffer.byteLength(nestedAppPage) },
            ],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/vitest-mono/${COMMIT_SHA}/package.json`) {
          return new Response(vitestRootPkg, { status: 200 });
        }
        if (url === `https://raw.githubusercontent.com/acme/vitest-mono/${COMMIT_SHA}/apps/web/package.json`) {
          return new Response(nestedAppPkg, { status: 200 });
        }
        if (url === `https://raw.githubusercontent.com/acme/vitest-mono/${COMMIT_SHA}/apps/web/next.config.ts`) {
          return new Response("export default {};", { status: 200 });
        }
        if (url === `https://raw.githubusercontent.com/acme/vitest-mono/${COMMIT_SHA}/apps/web/src/app/page.tsx`) {
          return new Response(nestedAppPage, { status: 200 });
        }
        if (url.includes("/deployments")) return jsonRes([]);
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const vitestMonoResult = await analyzeGithubRepo({ fullName: "acme/vitest-mono" });
      assert.deepEqual(
        vitestMonoResult.appRoots,
        ["apps/web"],
        "analyzeGithubRepo treats Vite+Vitest test-only workspace root as container (only apps/web)",
      );
      assert.ok(vitestMonoResult.analysis !== null, "auto-resolves directly to apps/web without showing nonexistent root app");
      assert.equal(vitestMonoResult.analysis?.linkedRepo.rootPath, "apps/web", "analyzed rootPath is apps/web");
    } finally {
      clearGithubTreeCache();
      globalThis.fetch = originalFetch;
    }
  });

  await check("21. PR #147 Round 3 P3: interrupted HTTP 200 raw.githubusercontent.com body stream falls back to immutable /git/blobs/{sha}", async () => {
    const originalFetch = globalThis.fetch;
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    try {
      clearGithubTreeCache();
      const pkg = JSON.stringify({ name: "stream-fallback", dependencies: { next: "15.0.0", react: "19.0.0" } });
      const css = ":root { --color-primary: #2563eb; }";
      const pkgSha = computeGitBlobSha(Buffer.from(pkg, "utf8"));
      const cssSha = computeGitBlobSha(Buffer.from(css, "utf8"));

      let pkgRawAttempted = false;
      let pkgBlobFallbackHit = false;
      let cssRawSucceeded = false;
      let cssBlobCalled = false;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/acme/stream-abort") {
          return jsonRes({ default_branch: "main", homepage: null, pushed_at: "2026-12-09T02:00:00Z" });
        }
        if (url === "https://api.github.com/repos/acme/stream-abort/commits?sha=main&per_page=1") return jsonRes([COMMIT]);
        if (url === `https://api.github.com/repos/acme/stream-abort/git/trees/${TREE_SHA}?recursive=1`) {
          return jsonRes({
            sha: TREE_SHA,
            tree: [
              { path: "package.json", mode: "100644", type: "blob", sha: pkgSha, size: Buffer.byteLength(pkg) },
              { path: "src/app/globals.css", mode: "100644", type: "blob", sha: cssSha, size: Buffer.byteLength(css) },
            ],
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/stream-abort/${COMMIT_SHA}/package.json`) {
          pkgRawAttempted = true;
          // Simulate HTTP 200 headers arriving, followed by body stream abort on arrayBuffer().
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-length": String(Buffer.byteLength(pkg)) }),
            arrayBuffer: async () => {
              throw new TypeError("terminated: raw response body stream interrupted");
            },
          } as unknown as Response;
        }
        if (url === `https://api.github.com/repos/acme/stream-abort/git/blobs/${pkgSha}`) {
          pkgBlobFallbackHit = true;
          return jsonRes({
            encoding: "base64",
            content: Buffer.from(pkg, "utf8").toString("base64"),
          });
        }
        if (url === `https://raw.githubusercontent.com/acme/stream-abort/${COMMIT_SHA}/src/app/globals.css`) {
          cssRawSucceeded = true;
          return new Response(css, { status: 200 });
        }
        if (url === `https://api.github.com/repos/acme/stream-abort/git/blobs/${cssSha}`) {
          cssBlobCalled = true;
          return jsonRes({
            encoding: "base64",
            content: Buffer.from(css, "utf8").toString("base64"),
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const imported = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName: "acme/stream-abort",
      });

      assert.equal(pkgRawAttempted, true, "attempts raw.githubusercontent.com first for package.json");
      assert.equal(pkgBlobFallbackHit, true, "falls back to immutable /git/blobs/{sha} when HTTP 200 raw arrayBuffer() rejects");
      assert.equal(cssRawSucceeded, true, "isolated stream interruption keeps raw fetch enabled (disableRaw: false) for other files");
      assert.equal(cssBlobCalled, false, "subsequent unaffected file succeeds via raw without hitting /git/blobs");
      assert.equal(
        imported.files.find((f) => f.path === "package.json")?.content,
        pkg,
        "recovered package.json content matches expected blob",
      );
      assert.equal(
        imported.files.find((f) => f.path === "src/app/globals.css")?.content,
        css,
        "globals.css content matches raw response",
      );
    } finally {
      clearGithubTreeCache();
      globalThis.fetch = originalFetch;
    }
  });

  await check("22. P1 Bug #18: onboarding recovery (unknown-error retry, RepoPicker retry, popup-aware callback errors, abort signal cleanup, repoVariableIds preservation)", async () => {
    // 22a. Unknown/unexpected setup errors map to retryable state (action: "retry") instead of null dead-end
    const netErr = setupErrorFrom(new TypeError("Failed to fetch"));
    assert.equal(netErr.action, "retry", "network TypeError maps to retryable action");
    assert.equal(netErr.message, "Studio couldn’t finish reading the project. Check your connection and try again.");
    assert.doesNotMatch(netErr.message, /fetch|convex/i);

    const plainErr = setupErrorFrom(new Error("Unexpected Convex error"));
    assert.equal(plainErr.action, "retry", "plain Error without .action maps to retryable action");

    const nonErr = setupErrorFrom("unexpected string failure");
    assert.equal(nonErr.action, "retry", "non-Error unknown maps to retryable action");
    assert.ok(nonErr.message.length > 0, "non-Error unknown produces fallback message");

    const authErr = setupErrorFrom(new Error("UNAUTHENTICATED"));
    assert.equal(authErr.action, null, "UNAUTHENTICATED remains non-retryable (paired with Sign in)");
    assert.equal(authErr.message, SIGN_IN_MESSAGE);

    const explicitNullErr = setupErrorFrom(Object.assign(new Error("Too large"), { action: null }));
    assert.equal(explicitNullErr.action, null, "explicit non-retryable action: null is preserved");

    const adjustAccessErr = setupErrorFrom(Object.assign(new Error("No access"), { action: "adjust_access" as const }));
    assert.equal(adjustAccessErr.action, "adjust_access", "explicit adjust_access action is preserved");

    // 22b. RepoPicker surfaces both statusFailed and listError inline with working Retry buttons
    const repoPickerSource = readRepoFile("components/new-project/RepoPicker.tsx");
    assert.ok(
      repoPickerSource.includes("statusFailed && !status") &&
        repoPickerSource.includes("onClick={() => void refreshStatus()}"),
      "RepoPicker renders inline error + Retry button calling refreshStatus() when status fetch fails",
    );
    assert.ok(
      repoPickerSource.includes("connected && listError") &&
        repoPickerSource.includes("onClick={() => void loadRepos()}"),
      "RepoPicker renders inline error + Retry button calling loadRepos() when repos fetch fails",
    );
    assert.ok(
      repoPickerSource.includes('role="alert"'),
      "RepoPicker marks fetch failure banners with role='alert'",
    );
    assert.ok(
      repoPickerSource.includes("reposReqIdRef") &&
        repoPickerSource.includes("statusReqIdRef") &&
        repoPickerSource.includes("reposAbortRef") &&
        repoPickerSource.includes("statusAbortRef") &&
        repoPickerSource.includes("reqId !== reposReqIdRef.current") &&
        repoPickerSource.includes("reqId !== statusReqIdRef.current") &&
        repoPickerSource.includes("if (reqId === reposReqIdRef.current)") &&
        repoPickerSource.includes("reposAbortRef.current?.abort()") &&
        repoPickerSource.includes("statusAbortRef.current?.abort()"),
      "RepoPicker guards loadRepos and refreshStatus against stale out-of-order responses and aborts in-flight requests on re-call/unmount",
    );

    // 22c. GitHub callback invalid/missing/expired state renders popup-aware HTML with strict targetOrigin + non-popup redirect fallback
    const prevAppId = process.env.GITHUB_APP_ID;
    const prevSlug = process.env.GITHUB_APP_SLUG;
    const prevClientId = process.env.GITHUB_APP_CLIENT_ID;
    const prevClientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
    const prevPrivateKey = process.env.GITHUB_APP_PRIVATE_KEY;
    const prevSecret = process.env.GITHUB_OAUTH_STATE_SECRET;
    const prevOrigin = process.env.NEXT_PUBLIC_APP_URL;
    try {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.GITHUB_APP_ID = "12345";
      process.env.GITHUB_APP_SLUG = "studio-os-app";
      process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
      process.env.GITHUB_APP_CLIENT_SECRET = "test-client-secret";
      process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      process.env.GITHUB_OAUTH_STATE_SECRET = "test-oauth-state-secret-bug18";
      process.env.NEXT_PUBLIC_APP_URL = "https://studio-os.example";

      const assertPopupAwareErrorResponse = async (res: Response, label: string) => {
        assert.equal(res.status, 200, `${label}: returns 200 HTML instead of bare 307 redirect`);
        assert.ok(
          (res.headers.get("content-type") ?? "").includes("text/html"),
          `${label}: serves text/html`,
        );
        const html = await res.text();
        assert.ok(
          html.includes("window.opener && !window.opener.closed"),
          `${label}: checks window.opener && !window.opener.closed`,
        );
        assert.ok(
          html.includes('const targetOrigin = "https://studio-os.example"'),
          `${label}: binds strict verified appOrigin (never '*')`,
        );
        assert.ok(
          html.includes("window.opener.postMessage(payload, targetOrigin)"),
          `${label}: posts message to opener using targetOrigin`,
        );
        assert.ok(
          !html.includes('postMessage(payload, "*")'),
          `${label}: never uses wildcard '*' targetOrigin`,
        );
        assert.ok(
          html.includes('"type":"studio-os:github-auth"') && html.includes('"status":"error"'),
          `${label}: sends studio-os:github-auth error payload matching useGithubConnect`,
        );
        assert.ok(
          html.includes("window.close()"),
          `${label}: closes popup window`,
        );
        assert.ok(
          html.includes('const fallbackUrl = "https://studio-os.example/home?github=error"') &&
            html.includes("window.location.replace(fallbackUrl)"),
          `${label}: falls back to full-page redirect with ?github=error when not opened as a popup`,
        );
      };

      // Missing state & cookie
      const missingRes = await githubCallbackGET(
        new NextRequest("https://studio-os.example/api/auth/github/callback"),
      );
      await assertPopupAwareErrorResponse(missingRes, "missing state");

      // Mismatched state vs cookie
      const mismatchRes = await githubCallbackGET(
        new NextRequest("https://studio-os.example/api/auth/github/callback?state=state-a", {
          headers: { cookie: `${GITHUB_OAUTH_STATE_COOKIE}=state-b` },
        }),
      );
      await assertPopupAwareErrorResponse(mismatchRes, "mismatched state");

      // Invalid/tampered/expired state (cookie matches query, fails signature verification)
      const invalidState = "invalid.tampered.state";
      const invalidRes = await githubCallbackGET(
        new NextRequest(
          `https://studio-os.example/api/auth/github/callback?state=${encodeURIComponent(invalidState)}`,
          { headers: { cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${invalidState}` } },
        ),
      );
      await assertPopupAwareErrorResponse(invalidRes, "invalid/expired state");
    } finally {
      const restore = (k: string, v: string | undefined) => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      };
      restore("GITHUB_APP_ID", prevAppId);
      restore("GITHUB_APP_SLUG", prevSlug);
      restore("GITHUB_APP_CLIENT_ID", prevClientId);
      restore("GITHUB_APP_CLIENT_SECRET", prevClientSecret);
      restore("GITHUB_APP_PRIVATE_KEY", prevPrivateKey);
      restore("GITHUB_OAUTH_STATE_SECRET", prevSecret);
      restore("NEXT_PUBLIC_APP_URL", prevOrigin);
    }

    // 22d. createProjectFromAnalysis honors pre-aborted and mid-flight aborted signal without ghost projects
    const sampleAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/abort-test",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "abort-test", dependencies: { react: "19.0.0" } }) },
        { path: "src/globals.css", content: ":root { --color-accent: #4b57db; }" },
      ],
    });

    // Case 1: Pre-aborted signal -> zero mutations, throws AbortError
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortCalls: string[] = [];
    const preAbortConvex = {
      mutation: async (ref: unknown) => {
        preAbortCalls.push(String(ref));
        return "proj_should_not_exist";
      },
    };
    await assert.rejects(
      () =>
        createProjectFromAnalysis(sampleAnalysis, {
          convex: preAbortConvex as never,
          signal: preAborted.signal,
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "pre-aborted signal rejects with AbortError",
    );
    assert.equal(preAbortCalls.length, 0, "pre-aborted signal triggers zero Convex mutations");

    // Case 2: Aborted during projects.upsertBySlug -> deletes ghost project, skips bootstrap & capturedItems
    const midAborted = new AbortController();
    const midCalls: string[] = [];
    let deletedGhostId: string | null = null;
    let capturedItemsCalled = false;
    const midAbortConvex = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") {
          midCalls.push("users.storeCurrent");
          return "user_1";
        }
        if (fnName === "projects:upsertBySlug") {
          midCalls.push("projects.upsertBySlug");
          midAborted.abort();
          return "proj_ghost_1";
        }
        if (fnName === "githubRepos:saveProjectRepoBootstrap") {
          midCalls.push("githubRepos.saveProjectRepoBootstrap");
          return { ok: true };
        }
        if (fnName === "projects:deleteProject") {
          midCalls.push("projects.deleteProject");
          deletedGhostId = String(args.projectId);
          return { deleted: true };
        }
        midCalls.push(`other:${fnName}`);
        return null;
      },
    };
    await assert.rejects(
      () =>
        createProjectFromAnalysis(sampleAnalysis, {
          convex: midAbortConvex as never,
          signal: midAborted.signal,
          capturedItems: async () => {
            capturedItemsCalled = true;
            return { references: [], artboards: [] };
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "mid-flight abort during upsertBySlug rejects with AbortError",
    );
    assert.deepEqual(
      midCalls,
      ["users.storeCurrent", "projects.upsertBySlug", "projects.deleteProject"],
      "mid-flight abort deletes the ghost project and skips saveProjectRepoBootstrap",
    );
    assert.equal(deletedGhostId, "proj_ghost_1", "cleanup deletes the exact created ghost project id");
    assert.equal(capturedItemsCalled, false, "capturedItems is not called after mid-flight abort");

    // Case 3: Aborted during capturedItems -> deletes ghost project and stops before remote canvas merge
    const captureAborted = new AbortController();
    const captureCalls: string[] = [];
    const captureAbortConvex = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") {
          captureCalls.push("users.storeCurrent");
          return "user_1";
        }
        if (fnName === "projects:upsertBySlug") {
          captureCalls.push("projects.upsertBySlug");
          return "proj_ghost_2";
        }
        if (fnName === "githubRepos:saveProjectRepoBootstrap") {
          captureCalls.push("githubRepos.saveProjectRepoBootstrap");
          return { ok: true };
        }
        if (fnName === "projects:deleteProject") {
          captureCalls.push(`projects.deleteProject:${String(args.projectId)}`);
          return { deleted: true };
        }
        captureCalls.push(`unexpected_mutation:${fnName}`);
        return null;
      },
      query: async () => {
        captureCalls.push("unexpected_query");
        return null;
      },
    };
    await assert.rejects(
      () =>
        createProjectFromAnalysis(sampleAnalysis, {
          convex: captureAbortConvex as never,
          signal: captureAborted.signal,
          capturedItems: async () => {
            captureAborted.abort();
            return { references: [], artboards: [] };
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "mid-flight abort during capturedItems rejects with AbortError",
    );
    assert.deepEqual(
      captureCalls,
      [
        "users.storeCurrent",
        "projects.upsertBySlug",
        "githubRepos.saveProjectRepoBootstrap",
        "projects.deleteProject:proj_ghost_2",
      ],
      "abort during capturedItems deletes ghost project and never merges into remote canvas",
    );

    // Case 4: capturedItems aborts signal AND throws AbortError (e.g. fetch rejecting mid-upload) -> cleanup STILL deletes ghost project
    const throwAborted = new AbortController();
    const throwCalls: string[] = [];
    const throwAbortConvex = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") {
          throwCalls.push("users.storeCurrent");
          return "user_1";
        }
        if (fnName === "projects:upsertBySlug") {
          throwCalls.push("projects.upsertBySlug");
          return "proj_ghost_3";
        }
        if (fnName === "githubRepos:saveProjectRepoBootstrap") {
          throwCalls.push("githubRepos.saveProjectRepoBootstrap");
          return { ok: true };
        }
        if (fnName === "projects:deleteProject") {
          throwCalls.push(`projects.deleteProject:${String(args.projectId)}`);
          return { deleted: true };
        }
        throwCalls.push(`unexpected_mutation:${fnName}`);
        return null;
      },
      query: async () => {
        throwCalls.push("unexpected_query");
        return null;
      },
    };
    await assert.rejects(
      () =>
        createProjectFromAnalysis(sampleAnalysis, {
          convex: throwAbortConvex as never,
          signal: throwAborted.signal,
          capturedItems: async () => {
            throwAborted.abort();
            const abortErr = new Error("The operation was aborted.");
            abortErr.name = "AbortError";
            throw abortErr;
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "throwing AbortError during capturedItems after signal.abort() rejects with AbortError",
    );
    assert.deepEqual(
      throwCalls,
      [
        "users.storeCurrent",
        "projects.upsertBySlug",
        "githubRepos.saveProjectRepoBootstrap",
        "projects.deleteProject:proj_ghost_3",
      ],
      "throwing mid-flight abort during capturedItems still runs deleteProject cleanup (no ghost project)",
    );

    // 22e. sanitizeVariableStoreForStorage preserves valid repoVariableIds and drops invalid/non-string entries
    const db = new FakeConvex();
    const owner = seedOwner(db, "repo-var-ids-owner");
    db.as(owner.userId);
    const ghRepos = await import("../convex/githubRepos");
    await db.run(ghRepos.saveProjectRepoBootstrap, {
      projectId: owner.projectId,
      linkedRepo: sampleAnalysis.linkedRepo,
      analysis: {
        analyzerVersion: sampleAnalysis.analyzerVersion,
        ref: "main",
        framework: sampleAnalysis.framework,
        tailwindVersion: sampleAnalysis.tailwindVersion,
        fonts: sampleAnalysis.fonts,
        routes: sampleAnalysis.routes,
        components: sampleAnalysis.components,
        extractedCssVars: sampleAnalysis.extractedCssVars,
        designTokens: sampleAnalysis.designTokens,
        variableStore: {
          ...sampleAnalysis.variableStore,
          repoVariableIds: [
            "color-accent",
            "color-primary",
            "color-accent", // duplicate
            123, // non-string
            null, // null
            "", // empty
            "bad id with spaces", // unsafe chars
            "../traversal", // unsafe chars
          ],
        },
        dtcg: "{}",
        tasteProfile: sampleAnalysis.tasteProfile,
        summary: { uiLibraries: [], stats: sampleAnalysis.stats },
      },
    });

    const tokenSets = db.rows("tokenSets") as Array<{ modes?: { repoVariableIds?: unknown } }>;
    assert.equal(tokenSets.length, 1, "tokenSets row saved");
    assert.deepEqual(
      tokenSets[0]?.modes?.repoVariableIds,
      ["color-accent", "color-primary"],
      "tokenSets preserves deduped valid repoVariableIds and drops invalid/non-string entries",
    );

    const canvasDocs = db.rows("canvasDocuments") as Array<{ state?: unknown }>;
    assert.equal(canvasDocs.length, 1, "starter canvasDocuments row saved");
    const decodedCanvas = decodeStoredCanvasState(canvasDocs[0]?.state) as {
      variables?: { repoVariableIds?: unknown };
    };
    assert.deepEqual(
      decodedCanvas?.variables?.repoVariableIds,
      ["color-accent", "color-primary"],
      "starter canvas document preserves repoVariableIds",
    );

    // Empty repoVariableIds: [] is preserved as [] (distinguishing 'tracked empty' from 'never tracked')
    await db.run(ghRepos.saveProjectRepoBootstrap, {
      projectId: owner.projectId,
      linkedRepo: sampleAnalysis.linkedRepo,
      analysis: {
        analyzerVersion: sampleAnalysis.analyzerVersion,
        ref: "main",
        framework: sampleAnalysis.framework,
        tailwindVersion: sampleAnalysis.tailwindVersion,
        fonts: sampleAnalysis.fonts,
        routes: sampleAnalysis.routes,
        components: sampleAnalysis.components,
        extractedCssVars: sampleAnalysis.extractedCssVars,
        designTokens: sampleAnalysis.designTokens,
        variableStore: {
          ...sampleAnalysis.variableStore,
          repoVariableIds: [],
        },
        dtcg: "{}",
        tasteProfile: sampleAnalysis.tasteProfile,
        summary: { uiLibraries: [], stats: sampleAnalysis.stats },
      },
    });
    const updatedTokenSets = db.rows("tokenSets") as Array<{ modes?: { repoVariableIds?: unknown } }>;
    assert.deepEqual(
      updatedTokenSets[0]?.modes?.repoVariableIds,
      [],
      "empty repoVariableIds array is preserved as []",
    );
  });

  await check("23. PR #149 Codex findings: P1 slug-collision abort safety (real Convex handlers) & P2 RepoPicker 502 Retry (happy-dom)", async () => {
    // 23a. P1: Real Convex mutation handlers — existing project in Convex (absent from localStorage)
    // is NEVER reused or deleted when a repo import collides on slug and is aborted mid-flight.
    const projectsMod = await import("../convex/projects");
    const ghReposMod = await import("../convex/githubRepos");
    const db = new FakeConvex();
    const owner = seedOwner(db, "codex-p1-owner");
    db.as(owner.userId);

    const existingProjectId = await db.run<string>(projectsMod.upsertBySlug, {
      slug: "abort-test",
      name: "Existing Pre-Import Project",
    });
    const existingCanvasState = JSON.stringify({ items: [{ id: "existing-card", kind: "reference" }] });
    await db.run(projectsMod.saveCanvas, {
      projectId: existingProjectId,
      state: existingCanvasState,
    });

    const p1Analysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/abort-test",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "abort-test", dependencies: { react: "19.0.0" } }) },
        { path: "src/globals.css", content: ":root { --color-accent: #4b57db; }" },
      ],
    });

    const createdIds: string[] = [];
    const deletedIds: string[] = [];
    const realConvexClient = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") return owner.userId;
        if (fnName === "projects:upsertBySlug") {
          const id = await db.run<string>(projectsMod.upsertBySlug, args);
          createdIds.push(id);
          return id;
        }
        if (fnName === "projects:deleteProject") {
          deletedIds.push(String(args.projectId));
          return await db.run(projectsMod.deleteProject, args);
        }
        if (fnName === "githubRepos:saveProjectRepoBootstrap") {
          return await db.run(ghReposMod.saveProjectRepoBootstrap, args);
        }
        if (fnName === "projects:saveCanvas") {
          return await db.run(projectsMod.saveCanvas, args);
        }
        throw new Error(`Unexpected mutation: ${fnName}`);
      },
      query: async (ref: FunctionReference<"query">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "projects:loadCanvas") {
          return await db.run(projectsMod.loadCanvas, args);
        }
        throw new Error(`Unexpected query: ${fnName}`);
      },
    };

    // Abort mid-flight during capturedItems: must delete ONLY the newly allocated abort-test-2 project.
    const abortCtrl = new AbortController();
    await assert.rejects(
      () =>
        createProjectFromAnalysis(p1Analysis, {
          convex: realConvexClient as never,
          signal: abortCtrl.signal,
          capturedItems: async () => {
            abortCtrl.abort();
            return { references: [], artboards: [] };
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "aborted import with colliding Convex slug rejects with AbortError",
    );

    assert.equal(createdIds.length, 1, "exactly one new project created after slug collision retry");
    assert.notEqual(createdIds[0], existingProjectId, "newly created project has a distinct Convex ID");
    assert.deepEqual(deletedIds, [createdIds[0]], "abort cleanup deletes ONLY the newly created project");

    const survivingExisting = await db.run<{ _id: string; name: string; slug: string } | null>(
      projectsMod.getBySlug,
      { slug: "abort-test" },
    );
    assert.ok(survivingExisting, "pre-existing Convex project 'abort-test' still exists after abort");
    assert.equal(survivingExisting._id, existingProjectId, "pre-existing project _id is unchanged");
    assert.equal(survivingExisting.name, "Existing Pre-Import Project", "pre-existing project name is unchanged");

    const survivingCanvas = await db.run<{ state: unknown } | null>(projectsMod.loadCanvas, {
      projectId: existingProjectId,
    });
    assert.equal(
      survivingCanvas?.state,
      existingCanvasState,
      "pre-existing project canvas document is completely intact",
    );

    const abortedProjectStillThere = await db.run(projectsMod.getBySlug, { slug: "abort-test-2" });
    assert.equal(abortedProjectStillThere, null, "aborted ghost project 'abort-test-2' was deleted");

    // Non-aborted import with existing 'abort-test' allocates 'abort-test-2' without touching 'abort-test'.
    const { projectId: allocatedSlug } = await createProjectFromAnalysis(p1Analysis, {
      convex: realConvexClient as never,
    });
    assert.equal(allocatedSlug, "abort-test-2", "non-aborted import allocates suffixed slug 'abort-test-2'");
    const stillIntact = await db.run<{ name: string } | null>(projectsMod.getBySlug, { slug: "abort-test" });
    assert.equal(stillIntact?.name, "Existing Pre-Import Project", "pre-existing project remains untouched");

    // 23b. P2: RepoPicker renders inline role="alert" + working Retry button when status refresh
    // fails with 502 after an initial status response (e.g. post-connect refresh).
    const { Window } = await import("happy-dom");
    const happyWindow = new Window({ url: "http://localhost:3000/home" });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      Node: globalThis.Node,
      Element: globalThis.Element,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT,
      NEXT_PUBLIC_CONVEX_URL: process.env.NEXT_PUBLIC_CONVEX_URL,
    };

    Object.assign(globalThis, {
      window: happyWindow,
      document: happyWindow.document,
      HTMLElement: happyWindow.HTMLElement,
      Node: happyWindow.Node,
      Element: happyWindow.Element,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    delete process.env.NEXT_PUBLIC_CONVEX_URL;

    let statusCallCount = 0;
    const fakePopup = { closed: false };
    (happyWindow as unknown as { open: () => unknown }).open = () => {
      setTimeout(() => {
        fakePopup.closed = true;
      }, 10);
      return fakePopup;
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/integrations/github/status")) {
        statusCallCount += 1;
        if (statusCallCount === 1) {
          return new Response(JSON.stringify({ configured: true, connected: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (statusCallCount === 2) {
          return new Response(JSON.stringify({ error: "GitHub status upstream 502" }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            configured: true,
            connected: true,
            accountLogin: "acme",
            installations: [{ accountLogin: "acme" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/auth/github/install")) {
        return new Response(JSON.stringify({ authorizeUrl: "https://github.com/apps/studio-os/installations/new" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/integrations/github/repos")) {
        return new Response(
          JSON.stringify({
            repos: [
              {
                id: 1,
                installationId: 10,
                accountLogin: "acme",
                fullName: "acme/design-app",
                name: "design-app",
                owner: "acme",
                private: false,
                defaultBranch: "main",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
    }) as typeof fetch;

    const { createRequire } = await import("node:module");
    const requireCjs = createRequire(import.meta.url);
    const React = requireCjs("react") as typeof import("react");
    const { act } = React;
    const { createRoot } = requireCjs("react-dom/client") as typeof import("react-dom/client");
    const { ConvexProvider } = requireCjs("convex/react") as typeof import("convex/react");
    const { RepoPicker } = await import("../components/new-project/RepoPicker");

    const container = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(container);
    const rootNode = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        rootNode.render(
          React.createElement(
            ConvexProvider,
            { client: {} as never },
            React.createElement(RepoPicker, {
              onPick: () => {},
              onStartBlank: () => {},
              onUploadFolder: () => {},
            }),
          ),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const connectBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Continue with GitHub"),
      );
      assert.ok(connectBtn, "initial unconnected render shows Continue with GitHub");

      // Click Connect -> popup opens and closes -> triggers refreshStatus() which returns 502.
      await act(async () => {
        connectBtn.click();
        await new Promise((r) => setTimeout(r, 700));
      });

      assert.equal(statusCallCount, 2, "post-connect refreshStatus fetched /api/integrations/github/status");
      const alertEl = container.querySelector('[role="alert"]');
      assert.ok(alertEl, "502 status refresh displays role='alert' even when prior status existed");
      assert.ok(
        alertEl.textContent?.includes("Studio couldn’t check your GitHub connection. Try again in a moment."),
        "the 502 alert identifies which connection failed and gives the next step",
      );
      assert.doesNotMatch(container.textContent ?? "", /upstream|502/i, "keep provider diagnostics out of the picker");
      const retryBtn = Array.from(alertEl.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Retry",
      );
      assert.ok(retryBtn, "502 status refresh displays a Retry button inside the alert");

      // Click Retry -> 3rd status fetch returns 200 connected -> loads repos and clears alert.
      await act(async () => {
        retryBtn.click();
        await new Promise((r) => setTimeout(r, 50));
      });

      assert.equal(statusCallCount, 3, "clicking Retry re-fetches /api/integrations/github/status");
      assert.equal(container.querySelector('[role="alert"]'), null, "alert clears after successful Retry");
      assert.ok(
        container.textContent?.includes("acme/design-app"),
        "repos render after Retry recovers the GitHub connection",
      );
    } finally {
      await act(async () => {
        rootNode.unmount();
      });
      await happyWindow.close();
      Object.assign(globalThis, {
        window: prevGlobals.window,
        document: prevGlobals.document,
        HTMLElement: prevGlobals.HTMLElement,
        Node: prevGlobals.Node,
        Element: prevGlobals.Element,
        fetch: prevGlobals.fetch,
        IS_REACT_ACT_ENVIRONMENT: prevGlobals.IS_REACT_ACT_ENVIRONMENT,
      });
      if (prevGlobals.NEXT_PUBLIC_CONVEX_URL === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
      else process.env.NEXT_PUBLIC_CONVEX_URL = prevGlobals.NEXT_PUBLIC_CONVEX_URL;
    }
  });

  await check("24. PR #149 pre-merge audit: legacy Convex failIfExists fallback & RepoPicker disconnect in-flight loadRepos abort", async () => {
    // 24a. P1: Legacy pre-deploy Convex server rejects extra field `failIfExists` on upsertBySlug.
    // createProjectFromAnalysis must fall back to getBySlug collision avoidance, create "acme-app-2"
    // without passing failIfExists, honor abort inside the fallback loop, and NEVER delete a
    // pre-existing project on abort along the legacy path.
    const projectsMod = await import("../convex/projects");
    const ghReposMod = await import("../convex/githubRepos");
    const db = new FakeConvex();
    const owner = seedOwner(db, "legacy-skew-owner");
    db.as(owner.userId);

    const existingAcmeId = await db.run<string>(projectsMod.upsertBySlug, {
      slug: "acme-app",
      name: "Existing Acme App",
    });

    const acmeAnalysis = analyzeRepoFiles({
      source: "github",
      fullName: "acme/acme-app",
      files: [
        { path: "package.json", content: JSON.stringify({ name: "acme-app", dependencies: { react: "19.0.0" } }) },
        { path: "src/globals.css", content: ":root { --color-accent: #4b57db; }" },
      ],
    });

    const lookedUpSlugs: string[] = [];
    const upsertCalls: Array<{ slug: string; hadFailIfExists: boolean }> = [];
    const deletedIds: string[] = [];
    const legacyConvexClient = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") return owner.userId;
        if (fnName === "projects:upsertBySlug") {
          const hadFailIfExists = "failIfExists" in args;
          upsertCalls.push({ slug: String(args.slug), hadFailIfExists });
          if (hadFailIfExists) {
            throw new Error(
              "[CONVEX M(projects:upsertBySlug)] Server Error\nArgumentValidationError: Object contains extra field `failIfExists` that is not in the validator.",
            );
          }
          return await db.run<string>(projectsMod.upsertBySlug, args);
        }
        if (fnName === "projects:deleteProject") {
          deletedIds.push(String(args.projectId));
          return await db.run(projectsMod.deleteProject, args);
        }
        if (fnName === "githubRepos:saveProjectRepoBootstrap") {
          return await db.run(ghReposMod.saveProjectRepoBootstrap, args);
        }
        if (fnName === "projects:saveCanvas") {
          return await db.run(projectsMod.saveCanvas, args);
        }
        throw new Error(`Unexpected mutation: ${fnName}`);
      },
      query: async (ref: FunctionReference<"query">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "projects:getBySlug") {
          lookedUpSlugs.push(String(args.slug));
          return await db.run(projectsMod.getBySlug, args);
        }
        if (fnName === "projects:loadCanvas") {
          return await db.run(projectsMod.loadCanvas, args);
        }
        throw new Error(`Unexpected query: ${fnName}`);
      },
    };

    // Case 1: Normal completion against legacy Convex -> falls back to getBySlug, allocates "acme-app-2".
    const { projectId: createdSlug } = await createProjectFromAnalysis(acmeAnalysis, {
      convex: legacyConvexClient as never,
    });
    assert.equal(createdSlug, "acme-app-2", "legacy fallback allocates 'acme-app-2' via getBySlug");
    assert.deepEqual(lookedUpSlugs, ["acme-app", "acme-app-2"], "legacy fallback checks 'acme-app' then 'acme-app-2'");
    assert.deepEqual(
      upsertCalls,
      [
        { slug: "acme-app", hadFailIfExists: true },
        { slug: "acme-app-2", hadFailIfExists: false },
      ],
      "primary attempt sends failIfExists, legacy fallback omits failIfExists",
    );
    const existingStillIntact = await db.run<{ _id: string; name: string } | null>(projectsMod.getBySlug, {
      slug: "acme-app",
    });
    assert.equal(existingStillIntact?._id, existingAcmeId, "pre-existing 'acme-app' row is untouched");
    assert.equal(existingStillIntact?.name, "Existing Acme App", "pre-existing 'acme-app' name is untouched");

    // Case 2: Abort after legacy upsertBySlug (e.g., during capturedItems) -> createdConvexProject stays false,
    // so deleteProject is NEVER called on the legacy fallback path (cannot delete a raced pre-existing project).
    lookedUpSlugs.length = 0;
    upsertCalls.length = 0;
    deletedIds.length = 0;
    const legacyAbort = new AbortController();
    await assert.rejects(
      () =>
        createProjectFromAnalysis(acmeAnalysis, {
          convex: legacyConvexClient as never,
          signal: legacyAbort.signal,
          capturedItems: async () => {
            legacyAbort.abort();
            return { references: [], artboards: [] };
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "aborted legacy fallback import rejects with AbortError",
    );
    assert.deepEqual(
      lookedUpSlugs,
      ["acme-app", "acme-app-2", "acme-app-3"],
      "legacy fallback skips both 'acme-app' and 'acme-app-2' before picking 'acme-app-3'",
    );
    assert.equal(deletedIds.length, 0, "legacy fallback path never calls deleteProject on abort");
    const acmeAfterAbort = await db.run<{ _id: string; name: string } | null>(projectsMod.getBySlug, {
      slug: "acme-app",
    });
    assert.equal(acmeAfterAbort?._id, existingAcmeId, "pre-existing 'acme-app' still exists after legacy abort");

    // Case 3: Abort during legacy getBySlug loop stops immediately before upsertBySlug without failIfExists.
    const midLoopAbort = new AbortController();
    let legacyUpsertAfterAbort = false;
    const midLoopConvex = {
      mutation: async (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref);
        if (fnName === "users:storeCurrent") return owner.userId;
        if (fnName === "projects:upsertBySlug") {
          if ("failIfExists" in args) {
            throw new Error("ArgumentValidationError: Object contains extra field 'failIfExists'");
          }
          legacyUpsertAfterAbort = true;
          return "proj_should_not_create";
        }
        throw new Error(`Unexpected mutation: ${fnName}`);
      },
      query: async (ref: FunctionReference<"query">) => {
        if (getFunctionName(ref) === "projects:getBySlug") {
          midLoopAbort.abort();
          return null;
        }
        return null;
      },
    };
    await assert.rejects(
      () =>
        createProjectFromAnalysis(acmeAnalysis, {
          convex: midLoopConvex as never,
          signal: midLoopAbort.signal,
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
      "abort during legacy getBySlug loop rejects with AbortError",
    );
    assert.equal(legacyUpsertAfterAbort, false, "abort during legacy getBySlug stops before calling upsertBySlug");

    // 24b. P3: RepoPicker disconnect aborts in-flight loadRepos() and prevents stale repos/errors
    // from clobbering the disconnected state.
    const { Window } = await import("happy-dom");
    const happyWindow = new Window({ url: "http://localhost:3000/home" });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      Node: globalThis.Node,
      Element: globalThis.Element,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT,
      NEXT_PUBLIC_CONVEX_URL: process.env.NEXT_PUBLIC_CONVEX_URL,
    };

    Object.assign(globalThis, {
      window: happyWindow,
      document: happyWindow.document,
      HTMLElement: happyWindow.HTMLElement,
      Node: happyWindow.Node,
      Element: happyWindow.Element,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    delete process.env.NEXT_PUBLIC_CONVEX_URL;

    let statusCall = 0;
    let capturedReposSignal: AbortSignal | undefined;
    let resolveSlowRepos!: (res: Response) => void;
    const slowReposPromise = new Promise<Response>((resolve) => {
      resolveSlowRepos = resolve;
    });
    const fakePopup = { closed: false };
    (happyWindow as unknown as { open: () => unknown }).open = () => {
      setTimeout(() => {
        fakePopup.closed = true;
      }, 10);
      return fakePopup;
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/integrations/github/status")) {
        statusCall += 1;
        if (statusCall === 1) {
          return new Response(
            JSON.stringify({
              configured: true,
              connected: true,
              accountLogin: "acme",
              installations: [{ accountLogin: "acme" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            configured: true,
            connected: false,
            accountLogin: null,
            installations: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/auth/github/install")) {
        return new Response(JSON.stringify({ authorizeUrl: "https://github.com/apps/studio-os/installations/new" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/integrations/github/repos")) {
        capturedReposSignal = init?.signal ?? undefined;
        return await slowReposPromise;
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
    }) as typeof fetch;

    const { createRequire } = await import("node:module");
    const requireCjs = createRequire(import.meta.url);
    const React = requireCjs("react") as typeof import("react");
    const { act } = React;
    const { createRoot } = requireCjs("react-dom/client") as typeof import("react-dom/client");
    const { ConvexProvider } = requireCjs("convex/react") as typeof import("convex/react");
    const { RepoPicker } = await import("../components/new-project/RepoPicker");

    const container = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(container);
    const rootNode = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        rootNode.render(
          React.createElement(
            ConvexProvider,
            { client: {} as never },
            React.createElement(RepoPicker, {
              onPick: () => {},
              onStartBlank: () => {},
              onUploadFolder: () => {},
            }),
          ),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      assert.ok(capturedReposSignal, "initial connected status started in-flight loadRepos()");
      assert.equal(capturedReposSignal.aborted, false, "in-flight loadRepos signal is active before disconnect");
      assert.ok(container.textContent?.includes("Loading your repos"), "picker is loading repos while in-flight");

      // Click "Adjust GitHub access" -> popup closes -> refreshStatus() returns connected: false.
      const adjustBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Adjust GitHub access"),
      );
      assert.ok(adjustBtn, "Adjust GitHub access button is present while connected");

      await act(async () => {
        adjustBtn.click();
        await new Promise((r) => setTimeout(r, 700));
      });

      assert.equal(statusCall, 2, "disconnect triggered second /api/integrations/github/status fetch");
      assert.equal(capturedReposSignal.aborted, true, "disconnect aborted the in-flight loadRepos() request");
      assert.ok(
        container.textContent?.includes("Continue with GitHub"),
        "picker immediately reflects disconnected state",
      );

      // Even if the stale slowReposPromise resolves afterwards with stale repos (or error), disconnected state stays clean.
      await act(async () => {
        resolveSlowRepos(
          new Response(
            JSON.stringify({
              repos: [
                {
                  id: 99,
                  installationId: 10,
                  accountLogin: "acme",
                  fullName: "acme/stale-repo",
                  name: "stale-repo",
                  owner: "acme",
                  private: true,
                  defaultBranch: "main",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
        await new Promise((r) => setTimeout(r, 30));
      });

      assert.ok(
        !container.textContent?.includes("acme/stale-repo"),
        "stale loadRepos() response never clobbers disconnected state",
      );
      assert.equal(container.querySelector('[role="alert"]'), null, "no stale error alert appears after disconnect");
      assert.ok(
        container.textContent?.includes("Continue with GitHub"),
        "disconnected Continue with GitHub CTA remains rendered",
      );
    } finally {
      await act(async () => {
        rootNode.unmount();
      });
      await happyWindow.close();
      Object.assign(globalThis, {
        window: prevGlobals.window,
        document: prevGlobals.document,
        HTMLElement: prevGlobals.HTMLElement,
        Node: prevGlobals.Node,
        Element: prevGlobals.Element,
        fetch: prevGlobals.fetch,
        IS_REACT_ACT_ENVIRONMENT: prevGlobals.IS_REACT_ACT_ENVIRONMENT,
      });
      if (prevGlobals.NEXT_PUBLIC_CONVEX_URL === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
      else process.env.NEXT_PUBLIC_CONVEX_URL = prevGlobals.NEXT_PUBLIC_CONVEX_URL;
    }
  });

  // A public repo whose branch `release/v2` moves from `before` to `after` when a push lands.
  // `pushed_at` never changes: GitHub can answer with the old value just after a push.
  const BEFORE = {
    commit: "1".repeat(40),
    tree: "2".repeat(40),
    files: {
      "package.json": JSON.stringify({ name: "before", dependencies: { next: "16.0.0" } }),
      "src/app/globals.css": ":root { --accent: #111111; }",
      "src/components/Card.tsx": "export function Card() { return <div>before</div>; }",
    } as Record<string, string>,
  };
  const AFTER = {
    commit: "3".repeat(40),
    tree: "4".repeat(40),
    files: {
      "package.json": BEFORE.files["package.json"]!,
      "src/app/globals.css": ":root { --accent: #999999; }",
      "src/components/Panel.tsx": "export function Panel() { return <div>after</div>; }",
    } as Record<string, string>,
  };
  const withPushedRepo = async (
    opts: { revisions?: Array<typeof BEFORE>; pushAfter?: string; commitStatus?: number },
    run: (repo: { calls: string[]; push: () => void }) => Promise<void>,
  ) => {
    const revisions = opts.revisions ?? [BEFORE, AFTER];
    const api = "https://api.github.com/repos/acme/pushed";
    const raw = "https://raw.githubusercontent.com/acme/pushed/";
    const calls: string[] = [];
    let head = revisions[0]!;
    const push = () => {
      head = revisions[1]!;
    };
    const at = (ref: string) =>
      ref === "release/v2" ? head : revisions.find((r) => r.commit === ref || r.tree === ref);
    const answer = (url: string): Response => {
      const notFound = () => Response.json({ message: "Not Found" }, { status: 404 });
      if (url === api) return Response.json({ default_branch: "main", pushed_at: "2026-12-09T02:00:00Z" });
      const commits = url.startsWith(`${api}/commits?`) ? new URL(url).searchParams : null;
      if (commits) {
        if (opts.commitStatus) return Response.json({}, { status: opts.commitStatus });
        const revision = at(commits.get("sha")!);
        return revision
          ? Response.json([{ sha: revision.commit, commit: { tree: { sha: revision.tree } } }])
          : notFound();
      }
      const tree = url.match(/\/git\/trees\/([^?]+)/);
      if (tree) {
        const revision = at(decodeURIComponent(tree[1]!));
        if (!revision) return notFound();
        return Response.json({
          sha: revision.tree,
          tree: Object.entries(revision.files).map(([p, text]) => ({
            path: p,
            mode: "100644",
            type: "blob",
            sha: computeGitBlobSha(Buffer.from(text)),
            size: Buffer.byteLength(text),
          })),
        });
      }
      const blob = url.match(/\/git\/blobs\/(\w+)/);
      if (blob) {
        const text = revisions.flatMap((r) => Object.values(r.files)).find((t) => computeGitBlobSha(Buffer.from(t)) === blob[1]);
        return text === undefined
          ? notFound()
          : Response.json({ encoding: "base64", content: Buffer.from(text).toString("base64") });
      }
      if (url.startsWith(raw)) {
        const rest = url.slice(raw.length);
        const ref = ["release/v2", ...revisions.map((r) => r.commit)].find((r) => rest.startsWith(`${r}/`));
        const text = ref ? at(ref)?.files[rest.slice(ref.length + 1)] : undefined;
        if (text !== undefined) return new Response(text);
      }
      return notFound();
    };
    const originalFetch = globalThis.fetch;
    clearGithubTreeCache();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      const response = answer(url);
      if (opts.pushAfter && url.includes(opts.pushAfter)) push();
      return response;
    }) as typeof fetch;
    try {
      await run({ calls, push });
    } finally {
      globalThis.fetch = originalFetch;
      clearGithubTreeCache();
    }
  };
  const pushedRequest = { token: null, fullName: "acme/pushed", branch: "release/v2" };
  const byPath = (files: Array<{ path: string; content: string }>) =>
    Object.fromEntries(files.map((f) => [f.path, f.content]));

  await check("25a. A push landing mid-import leaves every file on the commit the import started from", async () => {
    await withPushedRepo({ pushAfter: "/git/trees/" }, async ({ calls }) => {
      const imported = await fetchGitHubRepoFilesWithToken(pushedRequest);
      assert.deepEqual(byPath(imported.files), BEFORE.files);
      assert.equal(
        calls.filter((u) => u.includes("/git/blobs/")).length,
        0,
        "a push that deletes a file must not move the import onto GitHub's metered API",
      );
      assert.equal(imported.resolvedRef, BEFORE.commit, "the import records the commit it read");
    });
    await withPushedRepo({ pushAfter: "/commits?" }, async () => {
      const imported = await fetchGitHubRepoFilesWithToken(pushedRequest);
      assert.deepEqual(byPath(imported.files), BEFORE.files, "a push right after the commit lookup is left for the next sync");
      assert.equal(imported.resolvedRef, BEFORE.commit);
    });
  });

  await check("25b. A stale file listing, prefetched or cached, never stands in for the current commit", async () => {
    const prefetchedTree = {
      sha: BEFORE.tree,
      allPaths: Object.keys(BEFORE.files),
      blobs: Object.entries(BEFORE.files).map(([p, text]) => ({
        path: p,
        sha: computeGitBlobSha(Buffer.from(text)),
        size: Buffer.byteLength(text),
      })),
    };
    await withPushedRepo({}, async ({ calls, push }) => {
      await fetchGitHubRepoFilesWithToken({ ...pushedRequest, prefetchedTree });
      assert.equal(calls.filter((u) => u.includes("/git/trees/")).length, 0, "a current prefetched tree is reused");
      push();
      const imported = await fetchGitHubRepoFilesWithToken({ ...pushedRequest, prefetchedTree });
      assert.deepEqual(byPath(imported.files), AFTER.files, "a stale prefetched tree is ignored");
    });
    await withPushedRepo({}, async ({ push }) => {
      await fetchGitHubRepoFilesWithToken(pushedRequest);
      push();
      const imported = await fetchGitHubRepoFilesWithToken(pushedRequest);
      assert.deepEqual(byPath(imported.files), AFTER.files, "an unchanged pushed_at cannot serve the old cached tree");
    });
  });

  await check("25c. The synced ref is a commit, and a tree ID stored by an older import still reads", async () => {
    const revert = { ...BEFORE, commit: "5".repeat(40) };
    await withPushedRepo({ revisions: [BEFORE, revert] }, async ({ calls, push }) => {
      assert.equal((await fetchGitHubRepoFilesWithToken(pushedRequest)).resolvedRef, BEFORE.commit);
      push();
      assert.equal((await fetchGitHubRepoFilesWithToken(pushedRequest)).resolvedRef, revert.commit);
      assert.equal(calls.filter((u) => u.includes("/git/trees/")).length, 1, "commits with the same tree share one listing");
    });
    const sha256 = { ...BEFORE, commit: "6".repeat(64), tree: "7".repeat(64) };
    await withPushedRepo({ revisions: [sha256] }, async () => {
      assert.equal((await fetchGitHubRepoFilesWithToken(pushedRequest)).resolvedRef, sha256.commit, "SHA-256 repos import");
    });
    await withPushedRepo({}, async () => {
      for (const ref of [BEFORE.commit, BEFORE.tree]) {
        const listing = await fetchGitHubRepoTreeWithToken({ token: null, fullName: "acme/pushed", ref });
        assert.deepEqual(listing.paths, Object.keys(BEFORE.files));
        assert.equal(listing.resolvedRef, ref, "the agent's file listing names the ref the project stored");
        const read = await fetchGitHubRepoFileContentsWithToken({
          token: null,
          fullName: "acme/pushed",
          ref,
          paths: ["package.json"],
        });
        assert.equal(read.files[0]?.content, BEFORE.files["package.json"]);
      }
    });
  });

  await check("25d. A failed commit lookup stops the import instead of reading the branch", async () => {
    const failures = [
      { request: { ...pushedRequest, branch: "deleted" }, error: /^Error: GITHUB_COMMIT_FETCH_FAILED:404$/ },
      { request: pushedRequest, commitStatus: 409, error: /^Error: GITHUB_COMMIT_FETCH_FAILED:409$/ },
      { request: pushedRequest, commitStatus: 429, error: /^Error: GITHUB_RATE_LIMITED:429$/ },
      { request: pushedRequest, commitStatus: 200, error: /^Error: GITHUB_COMMIT_INVALID:502$/ },
    ];
    for (const { request, commitStatus, error } of failures) {
      await withPushedRepo({ commitStatus }, async ({ calls }) => {
        await assert.rejects(() => fetchGitHubRepoFilesWithToken(request), error);
        assert.equal(calls.length, 2, "nothing is read after the failed lookup");
      });
    }
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nconnect-repo-proof: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

void main();
