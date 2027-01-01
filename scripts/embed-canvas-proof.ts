/**
 * Proof gate — Task 1.2: `/embed/canvas` Route, CSP Headers & Responsive Embedded Chrome.
 *
 * Verifies:
 * 1. `next.config.ts` keeps all 5 baseline headers, scopes `X-Frame-Options: DENY` away from `/embed/*`,
 *    scopes `frame-ancestors 'none'` away from `/published/*` and `/embed/*`, and sets the strict
 *    `frame-ancestors` allowlist on `/embed/:path*` (including localhost ONLY in non-production).
 * 2. `lib/embed/embed-bridge.ts` strictly validates parent origins and host messages, and guards `postToEmbedHost`.
 * 3. `app/embed/canvas/page.tsx` and `EmbedCanvasShell.tsx` have zero ticket query-string handling,
 *    no un-Suspensed `useSearchParams()`, and follow Studio OS design tokens.
 * 4. `app/canvas-v1/canvas-client.tsx` exports `UnifiedCanvasPage` only and forwards `embedConfig`.
 * 5. `UnifiedCanvasView.tsx` supports `forcedTheme` (without calling `writeEditorThemePreference`),
 *    `compactBreakpoints` (<1100px left, <860px right), native IDE chords (`Cmd+Shift+P`, `Cmd+P`, `Cmd+W`),
 *    and `studio-os:selection-changed` postMessage.
 * 6. `MiniRail.tsx` renders without `<Link href="/home">` when `hideHomeLink` is true and omits
 *    Connect agent when `hideAgentConnect` is true while keeping Breakpoint, Zoom, Panels, Shortcuts, and Export.
 *
 * Run: npx tsx scripts/embed-canvas-proof.ts
 */

import { PHASE_PRODUCTION_SERVER } from "next/constants";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";

const requireCjs = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relPath: string): string {
  return readFileSync(path.join(root, relPath), "utf8");
}

function setupHappyDom() {
  const happyWindow = new Window({ url: "http://localhost:3000/embed/canvas?project=demo" });
  const keys = [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLAnchorElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const;

  for (const key of keys) {
    const val = key === "window" ? happyWindow : (happyWindow as unknown as Record<string, unknown>)[key];
    if (val !== undefined) {
      Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
    }
  }
  Object.defineProperty(globalThis, "self", {
    value: happyWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: happyWindow.navigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });

  return happyWindow;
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

  await check("1. next.config.ts header separation (dev vs production)", async () => {
    const src = readSource("next.config.ts");
    for (const header of [
      "X-Content-Type-Options",
      "X-Frame-Options",
      "Referrer-Policy",
      "Permissions-Policy",
      "Strict-Transport-Security",
    ]) {
      assert.ok(src.includes(header), `next.config.ts missing ${header}`);
    }

    const { default: config } = await import("../next.config");
    const nextConfig = await config(PHASE_PRODUCTION_SERVER);
    assert.ok(typeof nextConfig.headers === "function", "nextConfig.headers must be a function");

    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    try {
      env.NODE_ENV = "production";
      const prodHeaders = await nextConfig.headers!();

      const xfoRule = prodHeaders.find((r) =>
        r.headers.some((h) => h.key === "X-Frame-Options" && h.value === "DENY"),
      );
      assert.ok(xfoRule, "X-Frame-Options: DENY rule must exist");
      assert.equal(xfoRule.source, "/((?!embed/|embed$).*)");

      const xfoRegex = new RegExp(`^${xfoRule.source}$`);
      assert.ok(xfoRegex.test("/canvas"), "/canvas must match X-Frame-Options: DENY");
      assert.ok(xfoRegex.test("/home"), "/home must match X-Frame-Options: DENY");
      assert.ok(xfoRegex.test("/embedded"), "/embedded must match X-Frame-Options: DENY");
      assert.ok(!xfoRegex.test("/embed"), "/embed must NOT match X-Frame-Options: DENY");
      assert.ok(!xfoRegex.test("/embed/canvas"), "/embed/canvas must NOT match X-Frame-Options: DENY");

      const cspNoneRule = prodHeaders.find((r) =>
        r.headers.some(
          (h) => h.key === "Content-Security-Policy" && h.value === "frame-ancestors 'none'",
        ),
      );
      assert.ok(cspNoneRule, "frame-ancestors 'none' rule must exist");
      assert.equal(cspNoneRule.source, "/((?!published/|published$|embed/|embed$).*)");
      const cspNoneRegex = new RegExp(`^${cspNoneRule.source}$`);
      assert.ok(cspNoneRegex.test("/canvas"), "/canvas must stay frame-ancestors 'none'");
      assert.ok(!cspNoneRegex.test("/embed/canvas"), "/embed/canvas must omit frame-ancestors 'none'");
      assert.ok(!cspNoneRegex.test("/published/123"), "/published/123 must omit frame-ancestors 'none'");

      // Next applies the last matching header. Only this document can
      // overlay the canvas. Its own sealed preview still cannot navigate.
      const editorHeaders = prodHeaders.find(r => r.source === "/cloud/editor")!.headers;
      assert.equal(editorHeaders.find(h => h.key === "X-Frame-Options")?.value, "SAMEORIGIN");
      assert.equal(editorHeaders.find(h => h.key === "Content-Security-Policy")?.value,
        "frame-ancestors 'self'; frame-src 'none'");
      assert.ok(xfoRegex.test("/cloud/editor/other") && cspNoneRegex.test("/cloud/editor/other"));

      const embedRuleProd = prodHeaders.find((r) => r.source === "/embed/:path*");
      assert.ok(embedRuleProd, "/embed/:path* rule must exist in production");
      const embedCspProd = embedRuleProd.headers.find(
        (h) => h.key === "Content-Security-Policy",
      )?.value;
      assert.ok(embedCspProd, "/embed/:path* must emit Content-Security-Policy");
      for (const ancestor of [
        "vscode-webview:",
        "vscode-file:",
        "https://*.vscode-cdn.net",
        "https://*.cursor.sh",
        "https://*.antigravity.google",
        "https://claude.ai",
        "https://*.claudemcpcontent.com",
        "https://chatgpt.com",
        "https://*.web-sandbox.oaiusercontent.com",
      ]) {
        assert.ok(embedCspProd.includes(ancestor), `prod CSP missing ${ancestor}`);
      }
      assert.ok(
        !embedCspProd.includes("localhost") && !embedCspProd.includes("127.0.0.1"),
        "production /embed/:path* CSP must NOT allow localhost or 127.0.0.1",
      );

      env.NODE_ENV = "development";
      const devHeaders = await nextConfig.headers!();
      const embedRuleDev = devHeaders.find((r) => r.source === "/embed/:path*");
      const embedCspDev = embedRuleDev?.headers.find(
        (h) => h.key === "Content-Security-Policy",
      )?.value;
      assert.ok(embedCspDev, "/embed/:path* must emit Content-Security-Policy in dev");
      assert.ok(
        embedCspDev.includes("vscode-webview:") && embedCspDev.includes("vscode-file:"),
        "development /embed/:path* CSP must include vscode-webview: and vscode-file:",
      );
      assert.ok(
        embedCspDev.includes("http://localhost:*") && embedCspDev.includes("http://127.0.0.1:*"),
        "development /embed/:path* CSP must include localhost and 127.0.0.1",
      );
    } finally {
      env.NODE_ENV = prevNodeEnv;
    }
  });

  await check("2. lib/embed/embed-bridge.ts origin validation and message parsing", async () => {
    const bridge = await import("../lib/embed/embed-bridge");

    // Allowed in both prod and dev
    for (const origin of [
      "vscode-webview://1a2b3c4d",
      "https://abc123.vscode-cdn.net",
      "https://app.cursor.sh",
      "https://ide.antigravity.google",
      "https://claude.ai",
      "https://abc123.claudemcpcontent.com",
      "https://chatgpt.com",
      "https://abc123.web-sandbox.oaiusercontent.com",
    ]) {
      assert.equal(bridge.isAllowedEmbedParentOrigin(origin, false), true, `prod allow ${origin}`);
      assert.equal(bridge.isAllowedEmbedParentOrigin(origin, true), true, `dev allow ${origin}`);
    }

    // Localhost allowed ONLY in dev
    assert.equal(bridge.isAllowedEmbedParentOrigin("http://localhost:3000", true), true);
    assert.equal(bridge.isAllowedEmbedParentOrigin("http://127.0.0.1:5173", true), true);
    assert.equal(bridge.isAllowedEmbedParentOrigin("http://localhost:3000", false), false);
    assert.equal(bridge.isAllowedEmbedParentOrigin("http://127.0.0.1:5173", false), false);

    // Same-origin windowOrigin allowed when passed
    assert.equal(
      bridge.isAllowedEmbedParentOrigin("https://studio-os.io", false, "https://studio-os.io"),
      true,
    );

    // Malformed / disallowed origins rejected
    for (const bad of [
      "",
      "null",
      "javascript:alert(1)",
      "http://app.cursor.sh",
      "https://evil-cursor.sh",
      "https://cursor.sh.evil.com",
      "https://claude.ai/chat",
      "https://claude.ai:8443",
      "vscode-webview://",
      "vscode-webview://foo/bar",
      "https://user:pass@claude.ai",
      "https://cursor.sh/",
    ]) {
      assert.equal(bridge.isAllowedEmbedParentOrigin(bad, true), false, `reject ${bad}`);
      assert.equal(bridge.isAllowedEmbedParentOrigin(bad, false), false, `reject prod ${bad}`);
    }

    // parseEmbedHostMessage
    assert.deepEqual(
      bridge.parseEmbedHostMessage({
        type: "studio-os:embed-init",
        ticket: "sos_et_abc",
        theme: "dark",
        hostKind: "cursor",
      }),
      {
        type: "studio-os:embed-init",
        ticket: "sos_et_abc",
        theme: "dark",
        hostKind: "cursor",
      },
    );
    assert.deepEqual(
      bridge.parseEmbedHostMessage({ type: "studio-os:theme-change", theme: "light" }),
      { type: "studio-os:theme-change", theme: "light" },
    );
    assert.deepEqual(
      bridge.parseEmbedHostMessage({
        type: "studio-os:navigate",
        itemId: "artboard-1",
        nodeId: "node-2",
        directionId: "dir-3",
      }),
      {
        type: "studio-os:navigate",
        itemId: "artboard-1",
        nodeId: "node-2",
        directionId: "dir-3",
      },
    );
    assert.deepEqual(
      bridge.parseEmbedHostMessage({ type: "studio-os:sign-out" }),
      { type: "studio-os:sign-out" },
    );

    assert.equal(bridge.parseEmbedHostMessage(null), null);
    assert.equal(bridge.parseEmbedHostMessage({ type: "unknown" }), null);
    assert.equal(bridge.parseEmbedHostMessage({ type: "studio-os:theme-change", theme: "sepia" }), null);
    assert.equal(
      bridge.parseEmbedHostMessage({ type: "studio-os:embed-init", hostKind: "evil" }),
      null,
    );
    assert.equal(
      bridge.parseEmbedHostMessage({ type: "studio-os:navigate", itemId: "../bad/path" }),
      null,
    );
  });

  await check("3. EmbedCanvasShell & page.tsx have zero ticket URL query handling and follow Studio OS tokens", () => {
    const pageSrc = readSource("app/embed/canvas/page.tsx");
    const shellSrc = readSource("app/embed/canvas/EmbedCanvasShell.tsx");
    const layoutSrc = readSource("app/embed/layout.tsx");

    assert.doesNotMatch(pageSrc, /useSearchParams/);
    assert.doesNotMatch(pageSrc, /ticket/i);
    assert.match(pageSrc, /searchParams/);

    assert.doesNotMatch(shellSrc, /useSearchParams/);
    assert.doesNotMatch(shellSrc, /window\.location\.search/);
    assert.doesNotMatch(shellSrc, /URLSearchParams/);
    assert.doesNotMatch(shellSrc, /params\.get\(["']ticket["']\)/);
    assert.match(shellSrc, /signIn\("embed-ticket",\s*\{\s*ticket\s*\}\)/);
    assert.match(shellSrc, /studio-os:embed-ready/);
    assert.match(shellSrc, /studio-os:canvas-ready/);
    assert.match(shellSrc, /studio-os:embed-error/);
    assert.match(shellSrc, /studio-os:sign-out/);
    assert.match(shellSrc, /studio-os:signed-out/);
    assert.match(shellSrc, /Signed out of Studio OS/);
    assert.match(shellSrc, /ConvexBackedEmbedCanvasShell/);
    assert.doesNotMatch(shellSrc, /if\s*\(\s*isAuthenticated\s*\)\s*return;/);
    assert.doesNotMatch(shellSrc, /isAuthenticatedRef/);
    assert.match(shellSrc, /isAllowedEmbedParentOrigin/);
    assert.match(shellSrc, /parseEmbedHostMessage/);
    assert.match(shellSrc, /#4B57DB/);
    assert.doesNotMatch(shellSrc, /\brounded-xl\b/);
    assert.doesNotMatch(pageSrc, /\brounded-xl\b/);
    assert.ok(layoutSrc.includes("NewProjectModalProvider"));
  });

  await check("4. UnifiedCanvasPage & UnifiedCanvasView embedConfig wiring", async () => {
    const clientSrc = readSource("app/canvas-v1/canvas-client.tsx");
    assert.match(clientSrc, /export function UnifiedCanvasPage/);
    assert.doesNotMatch(clientSrc, /export function CanvasPage/);
    assert.match(clientSrc, /embedConfig\?: CanvasEmbedConfig/);
    assert.match(clientSrc, /embedConfig=\{embedConfig\}/);

    const viewSrc = readSource("app/canvas-v1/components/UnifiedCanvasView.tsx");
    assert.match(viewSrc, /embedConfig\?: CanvasEmbedConfig/);
    assert.match(viewSrc, /forcedEmbedTheme\s*\?\?\s*editorEffectiveTheme/);
    assert.doesNotMatch(viewSrc, /writeEditorThemePreference/);
    assert.match(viewSrc, /EMBED_COMPACT_LEFT_THRESHOLD = 1100/);
    assert.match(viewSrc, /EMBED_COMPACT_RIGHT_THRESHOLD = 860/);
    assert.match(viewSrc, /studio-os:selection-changed/);
    assert.match(viewSrc, /EmbedLocalOptionPickContext/);
    assert.match(viewSrc, /hideHomeLink=\{embedConfig\?\.hideHomeLink\}/);
    assert.match(viewSrc, /hideAgentConnect=\{embedConfig\?\.hideAgentConnect\}/);
    assert.match(viewSrc, /handleEmbedIdeChords/);
    assert.doesNotMatch(viewSrc, /stopImmediatePropagation/);

    // Verify per-instance isolated memory auth storage for /embed routes
    const providerMod = await import("../app/convex-provider");
    assert.equal(providerMod.isEmbedAuthRoute("/embed"), true);
    assert.equal(providerMod.isEmbedAuthRoute("/embed/canvas"), true);
    assert.equal(providerMod.isEmbedAuthRoute("/canvas"), false);
    assert.equal(providerMod.isEmbedAuthRoute("/embedded"), false);
    const storeA = providerMod.createMemoryTokenStorage();
    const storeB = providerMod.createMemoryTokenStorage();
    storeA.setItem("__convexAuthJWT", "token-project-a");
    storeB.setItem("__convexAuthJWT", "token-project-b");
    assert.equal(storeA.getItem("__convexAuthJWT"), "token-project-a");
    assert.equal(storeB.getItem("__convexAuthJWT"), "token-project-b");
    storeA.removeItem("__convexAuthJWT");
    assert.equal(storeA.getItem("__convexAuthJWT"), null);
    assert.equal(storeB.getItem("__convexAuthJWT"), "token-project-b");
    const providerSrc = readSource("app/convex-provider.tsx");
    assert.match(providerSrc, /storage=\{isEmbed \? embedIsolation\.storage : undefined\}/);
    assert.match(providerSrc, /storageNamespace=\{isEmbed \? embedIsolation\.storageNamespace : undefined\}/);
  });

  await check("5. MiniRail hideHomeLink & hideAgentConnect DOM proof under happy-dom", async () => {
    const happyWindow = setupHappyDom();
    const React = requireCjs("react") as typeof import("react");
    const { act } = React;
    const { createRoot } = requireCjs("react-dom/client") as typeof import("react-dom/client");
    const { ConvexProvider } = requireCjs("convex/react") as typeof import("convex/react");
    const { CanvasContext } = await import("../lib/canvas/canvas-context");
    const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
    const { MiniRail } = await import("../app/canvas-v1/components/MiniRail");

    const prevConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
    delete process.env.NEXT_PUBLIC_CONVEX_URL;

    const container = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(container);
    const rootNode = createRoot(container as unknown as Element);
    const client = {} as unknown as import("convex/react").ConvexReactClient;
    const canvasCtxValue = {
      state: createEmptyCanvas(),
      dispatch: () => {},
      canUndo: false,
      canRedo: false,
      agentPresence: null,
      isHydrated: true,
      initialReconcileDone: true,
    };

    try {
      // Standard MiniRail renders /home link and Connect agent
      await act(async () => {
        rootNode.render(
          React.createElement(
            ConvexProvider,
            { client },
            React.createElement(
              CanvasContext.Provider,
              { value: canvasCtxValue },
              React.createElement(MiniRail, {
                projectId: "demo-project",
                layersVisible: true,
                onToggleLayers: () => {},
                inspectorVisible: true,
                onToggleInspector: () => {},
                hasArtboards: true,
                activeBreakpoint: "desktop",
                onBreakpointChange: () => {},
                zoom: 1,
                onOpenShortcuts: () => {},
              }),
            ),
          ),
        );
      });

      assert.ok(
        container.querySelector('a[href="/home"]') !== null,
        "standard MiniRail must render <Link href='/home'>",
      );
      assert.ok(
        container.querySelector('button[aria-label="Connect agent"]') !== null,
        "standard MiniRail must render Connect agent button",
      );

      // Connected MiniRail renders green dot, "Connected" label, and aria-label/title
      await act(async () => {
        rootNode.render(
          React.createElement(
            ConvexProvider,
            { client },
            React.createElement(
              CanvasContext.Provider,
              { value: canvasCtxValue },
              React.createElement(MiniRail, {
                projectId: "demo-project",
                layersVisible: true,
                onToggleLayers: () => {},
                inspectorVisible: true,
                onToggleInspector: () => {},
                hasArtboards: true,
                activeBreakpoint: "desktop",
                onBreakpointChange: () => {},
                zoom: 1,
                onOpenShortcuts: () => {},
                connectedAgentLabel: "Connected · Antigravity",
              }),
            ),
          ),
        );
      });

      const connectedBtn = container.querySelector(
        'button[aria-label="Connected · Antigravity"]',
      );
      assert.ok(
        connectedBtn !== null,
        "connected MiniRail must render button with aria-label='Connected · Antigravity'",
      );
      assert.equal(
        connectedBtn.getAttribute("title"),
        "Connected · Antigravity",
        "connected MiniRail button title must match connectedAgentLabel",
      );
      assert.ok(
        connectedBtn.querySelector(".bg-emerald-500") !== null,
        "connected MiniRail button must render green .bg-emerald-500 dot",
      );
      assert.ok(
        connectedBtn.textContent?.includes("Connected") &&
          !connectedBtn.textContent?.includes("Connect agent"),
        "connected MiniRail button must show 'Connected' instead of 'Connect agent'",
      );

      // Embedded MiniRail omits /home link and Connect agent while keeping core controls
      await act(async () => {
        rootNode.render(
          React.createElement(
            ConvexProvider,
            { client },
            React.createElement(
              CanvasContext.Provider,
              { value: canvasCtxValue },
              React.createElement(MiniRail, {
                projectId: "demo-project",
                layersVisible: false,
                onToggleLayers: () => {},
                inspectorVisible: false,
                onToggleInspector: () => {},
                hasArtboards: true,
                activeBreakpoint: "desktop",
                onBreakpointChange: () => {},
                zoom: 1,
                onOpenShortcuts: () => {},
                hideHomeLink: true,
                hideAgentConnect: true,
              }),
            ),
          ),
        );
      });

      assert.equal(
        container.querySelector('a[href="/home"]'),
        null,
        "embedded MiniRail must NOT render <Link href='/home'>",
      );
      assert.equal(
        container.querySelector('button[aria-label="Connect agent"]'),
        null,
        "embedded MiniRail must NOT render Connect agent button",
      );
      assert.ok(
        container.querySelector('button[aria-label="Toggle Layers (L)"]') !== null,
        "embedded MiniRail keeps Layers toggle",
      );
      assert.ok(
        container.querySelector('button[aria-label="Toggle Inspector (I)"]') !== null,
        "embedded MiniRail keeps Inspector toggle",
      );
      assert.ok(
        container.querySelector('button[aria-label="Desktop breakpoint"]') !== null,
        "embedded MiniRail keeps Breakpoint toggle",
      );
      assert.ok(
        container.textContent?.includes("100%"),
        "embedded MiniRail keeps Zoom control",
      );
      assert.ok(
        container.querySelector('button[aria-label="Export"]') !== null,
        "embedded MiniRail keeps Export button",
      );
      assert.ok(
        container.querySelector('button[aria-label="Keyboard shortcuts (?)"]') !== null,
        "embedded MiniRail keeps Shortcuts button",
      );
    } finally {
      await act(async () => {
        rootNode.unmount();
      });
      if (prevConvexUrl !== undefined) {
        process.env.NEXT_PUBLIC_CONVEX_URL = prevConvexUrl;
      }
    }
  });

  await check("6. postToEmbedHost enforces targetOrigin validation", async () => {
    const happyWindow = setupHappyDom();
    const { postToEmbedHost } = await import("../lib/embed/embed-bridge");

    const posted: Array<{ msg: unknown; origin: string }> = [];
    const mockParent = {
      postMessage(msg: unknown, origin: string) {
        posted.push({ msg, origin });
      },
    };
    Object.defineProperty(happyWindow, "parent", {
      value: mockParent,
      configurable: true,
    });

    assert.equal(
      postToEmbedHost({ type: "studio-os:embed-ready", projectId: "p1" }, "https://evil.example"),
      false,
    );
    assert.equal(posted.length, 0);

    assert.equal(
      postToEmbedHost({ type: "studio-os:embed-ready", projectId: "p1" }, "https://app.cursor.sh"),
      true,
    );
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.origin, "https://app.cursor.sh");

    const saved = {
      type: "studio-os:option-picked",
      directionId: "checkout",
      pickedOptionMessageId: "round-1",
      optionId: "B",
      revision: 3,
      label: "B",
      title: "Checkout",
    } as const;
    assert.equal(postToEmbedHost(saved, "*"), false);
    assert.equal(postToEmbedHost(saved), false);
    assert.equal(postToEmbedHost(saved, "https://evil.example"), false);
    assert.equal(posted.length, 1, "never send a decision to an unknown parent");
    assert.equal(postToEmbedHost(saved, "https://app.cursor.sh"), true);
    assert.deepEqual(posted[1], { msg: saved, origin: "https://app.cursor.sh" });
    Object.defineProperty(happyWindow, "parent", { value: happyWindow, configurable: true });
    assert.equal(postToEmbedHost(saved, "https://app.cursor.sh"), false);
    assert.equal(posted.length, 2, "no host available");
  });

  await check("7. EmbedCanvasShell renders under plain ConvexProvider when NEXT_PUBLIC_CONVEX_URL is unset", async () => {
    const React = requireCjs("react") as typeof import("react");
    const { renderToStaticMarkup } = requireCjs("react-dom/server") as typeof import("react-dom/server");
    const { ConvexProvider, ConvexReactClient } = requireCjs("convex/react") as typeof import("convex/react");
    const { EmbedCanvasShell } = await import("../app/embed/canvas/EmbedCanvasShell");

    const prevConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
    delete process.env.NEXT_PUBLIC_CONVEX_URL;

    try {
      const client = new ConvexReactClient("https://placeholder.convex.cloud");
      const html = renderToStaticMarkup(
        React.createElement(
          ConvexProvider,
          { client },
          React.createElement(EmbedCanvasShell, { projectId: "proj-local" }),
        ),
      );
      assert.ok(html.length > 0, "EmbedCanvasShell must render markup when Convex is unconfigured");
    } finally {
      if (prevConvexUrl !== undefined) {
        process.env.NEXT_PUBLIC_CONVEX_URL = prevConvexUrl;
      }
    }
  });

  await check("8. summarizeAgentConnections normalizes, deduplicates, and filters grants/tokens", async () => {
    const { normalizeConnectionName, summarizeAgentConnections } = await import(
      "../lib/agent/agent-connection-summary"
    );

    assert.equal(normalizeConnectionName("Google Antigravity"), "Antigravity");
    assert.equal(normalizeConnectionName("   "), "Agent");

    const nowMs = 1_700_000_000_000;

    assert.equal(
      summarizeAgentConnections({ grants: [], tokens: [], convexProjectId: "proj-1", nowMs }),
      null,
    );

    const antigravityOnly = summarizeAgentConnections({
      grants: [{ clientName: "Google Antigravity", projectId: "proj-1" }],
      tokens: [{ name: "Antigravity", projectId: null, expiresAt: null }],
      convexProjectId: "proj-1",
      nowMs,
    });
    assert.deepEqual(antigravityOnly, {
      count: 1,
      names: ["Antigravity"],
      label: "Connected · Antigravity",
    });

    const multiAgent = summarizeAgentConnections({
      grants: [
        { clientName: "Google Antigravity", projectId: "proj-1" },
        { clientName: "Other Agent", projectId: "proj-other" },
      ],
      tokens: [
        { name: "Cursor", projectId: null, expiresAt: nowMs + 60_000 },
        { name: "Expired Agent", projectId: "proj-1", expiresAt: nowMs - 1 },
        { name: "At-Expiry Agent", projectId: "proj-1", expiresAt: nowMs },
        { name: "Other Project Token", projectId: "proj-other", expiresAt: nowMs + 60_000 },
      ],
      convexProjectId: "proj-1",
      nowMs,
    });
    assert.deepEqual(multiAgent, {
      count: 2,
      names: ["Antigravity", "Cursor"],
      label: "2 agents connected",
    });

    // When convexProjectId is null, project-scoped grants/tokens are excluded while account-wide ones remain
    const noProjectMatch = summarizeAgentConnections({
      grants: [{ clientName: "Google Antigravity", projectId: "proj-1" }],
      tokens: [{ name: "Expired", projectId: null, expiresAt: nowMs - 10 }],
      convexProjectId: null,
      nowMs,
    });
    assert.equal(noProjectMatch, null);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
