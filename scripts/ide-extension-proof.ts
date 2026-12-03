/**
 * Proof gate — Phase 2 (Tasks 2.1, 2.2, 2.3 extension): VS Code-Compatible IDE Extension.
 *
 * Verifies:
 * 1. Manifest validity (`packages/ide-extension/package.json` commands/config/activationEvents) & files.
 * 2. Valid PNG icon (`packages/ide-extension/assets/icon.png`, >= 128x128).
 * 3. `.studio-os.json` schema, secret/token rejection, origin validation, and multi-root support.
 * 4. PKCE S256 (cross-checked with `lib/oauth/pkce.ts`), loopback callback server (zero untrusted echo),
 *    token persistence, refresh token rotation, embed session minting, and sign-out revocation.
 * 5. Strict CSP, zero ticket in iframe `src`, host detection, `https://` external link guard,
 *    and webview inline bridge `postMessage` origin enforcement.
 * 6. Successful `tsc -p packages/ide-extension/tsconfig.json --noEmit` and `node packages/ide-extension/build.mjs`.
 *
 * Run: npx tsx scripts/ide-extension-proof.ts
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import sharp from "sharp";
import { verifyPkceS256 } from "../lib/oauth/pkce";
import {
  StudioOsAuthManager,
  generatePkcePair,
  startLoopbackCallbackServer,
  type SecretStorageLike,
} from "../packages/ide-extension/src/auth";
import {
  buildEmbedIframeSrc,
  buildStrictCsp,
  buildWebviewHtml,
  detectHostKind,
  isValidExternalHttpsUrl,
  parseWebviewBridgeMessage,
} from "../packages/ide-extension/src/webview-bridge";
import {
  parseStudioOsConfigText,
  resolveWorkspaceStudioOsConfig,
  validateStudioOsConfig,
  validateStudioOsOrigin,
  writeStudioOsConfigFile,
} from "../packages/ide-extension/src/workspace-config";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extDir = path.join(root, "packages", "ide-extension");

function createMemorySecretStorage(): SecretStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async get(key: string) {
      return map.get(key);
    },
    async store(key: string, value: string) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
  };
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

  await check("1. Manifest validity (package.json commands, config, activationEvents) & assets", () => {
    const pkg = JSON.parse(readFileSync(path.join(extDir, "package.json"), "utf8")) as {
      name: string;
      displayName: string;
      description: string;
      publisher: string;
      version: string;
      license: string;
      engines: Record<string, string>;
      main: string;
      icon: string;
      categories: string[];
      activationEvents: string[];
      contributes: {
        commands: Array<{ command: string; title: string }>;
        configuration: {
          properties: Record<string, { type: string; default: string; description: string }>;
        };
      };
    };

    assert.equal(pkg.name, "studio-os-canvas");
    assert.equal(pkg.displayName, "Studio OS Canvas");
    assert.equal(pkg.publisher, "studio-os");
    assert.equal(pkg.version, "0.1.0");
    assert.equal(pkg.license, "MIT");
    assert.equal(pkg.engines.vscode, "^1.93.0");
    assert.equal(pkg.main, "./dist/extension.js");
    assert.equal(pkg.icon, "assets/icon.png");
    assert.ok(pkg.categories.includes("Other"));

    const expectedEvents = [
      "workspaceContains:.studio-os.json",
      "onCommand:studioOs.openCanvas",
      "onCommand:studioOs.bindProject",
      "onCommand:studioOs.signIn",
      "onCommand:studioOs.signOut",
    ];
    for (const evt of expectedEvents) {
      assert.ok(pkg.activationEvents.includes(evt), `missing activationEvent ${evt}`);
    }

    const expectedCommands = [
      { command: "studioOs.openCanvas", title: "Studio OS: Open Canvas" },
      { command: "studioOs.bindProject", title: "Studio OS: Bind Project" },
      { command: "studioOs.signIn", title: "Studio OS: Sign In" },
      { command: "studioOs.signOut", title: "Studio OS: Sign Out" },
    ];
    assert.deepEqual(pkg.contributes.commands, expectedCommands);

    const originProp = pkg.contributes.configuration.properties["studioOs.origin"];
    assert.ok(originProp, "studioOs.origin configuration must exist");
    assert.equal(originProp.type, "string");
    assert.equal(originProp.default, "https://studio-os.io");

    for (const rel of ["README.md", "LICENSE", ".gitignore", "build.mjs", "tsconfig.json"]) {
      assert.ok(existsSync(path.join(extDir, rel)), `missing packages/ide-extension/${rel}`);
    }
  });

  await check("2. PNG icon exists and is >= 128x128", async () => {
    const iconPath = path.join(extDir, "assets", "icon.png");
    assert.ok(existsSync(iconPath), "assets/icon.png must exist");
    const meta = await sharp(iconPath).metadata();
    assert.equal(meta.format, "png");
    assert.ok((meta.width ?? 0) >= 128, `icon width ${meta.width} must be >= 128`);
    assert.ok((meta.height ?? 0) >= 128, `icon height ${meta.height} must be >= 128`);
  });

  await check("3. .studio-os.json schema, secret rejection, origin validation & multi-root", async () => {
    assert.deepEqual(validateStudioOsConfig({ projectId: "proj_123" }), {
      projectId: "proj_123",
    });
    assert.deepEqual(
      validateStudioOsConfig({ projectId: "proj_123", origin: "https://studio-os.io/" }),
      { projectId: "proj_123", origin: "https://studio-os.io" },
    );
    assert.equal(validateStudioOsOrigin("http://localhost:3000/"), "http://localhost:3000");
    assert.equal(validateStudioOsOrigin("http://127.0.0.1:4100"), "http://127.0.0.1:4100");

    // Secret / token field rejections
    for (const bad of [
      { projectId: "proj_123", token: "abc" },
      { projectId: "proj_123", secret: "xyz" },
      { projectId: "proj_123", authorization: "Bearer abc" },
      { projectId: "proj_123", apiKey: "12345" },
      { projectId: "sos_live_secret123" },
      { projectId: "sos_oat_secret123" },
      { projectId: "sos_ort_secret123" },
      { projectId: "sos_et_secret123" },
      { projectId: "proj_123", origin: "https://studio-os.io", extra: "sos_live_abc" },
    ]) {
      assert.throws(() => validateStudioOsConfig(bad), /Refusing|Unexpected/);
    }

    // Origin / schema rejections
    for (const badOrigin of [
      "http://studio-os.io",
      "http://example.com:3000",
      "javascript:alert(1)",
      "https://user:pass@studio-os.io",
      "https://studio-os.io/canvas",
      "",
    ]) {
      assert.throws(() => validateStudioOsOrigin(badOrigin));
    }

    assert.throws(() => parseStudioOsConfigText("[]"));
    assert.throws(() => parseStudioOsConfigText('{"projectId":"   "}'));
    assert.throws(() => parseStudioOsConfigText('{"projectId":"p1","extraField":1}'));

    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "studio-os-ide-test-"));
    try {
      const folderA = path.join(tmpRoot, "app-a");
      const folderB = path.join(tmpRoot, "app-b");
      mkdirSync(folderA);
      mkdirSync(folderB);

      const noneRes = await resolveWorkspaceStudioOsConfig([
        { name: "app-a", fsPath: folderA },
        { name: "app-b", fsPath: folderB },
      ]);
      assert.equal(noneRes.status, "none");

      await writeStudioOsConfigFile(folderA, { projectId: "proj_a" });
      const singleRes = await resolveWorkspaceStudioOsConfig([
        { name: "app-a", fsPath: folderA },
        { name: "app-b", fsPath: folderB },
      ]);
      assert.equal(singleRes.status, "found");
      if (singleRes.status === "found") {
        assert.equal(singleRes.entry.config.projectId, "proj_a");
      }

      await writeStudioOsConfigFile(folderB, {
        projectId: "proj_b",
        origin: "http://localhost:3000",
      });
      let pickerCalled = false;
      const multiRes = await resolveWorkspaceStudioOsConfig(
        [
          { name: "app-a", fsPath: folderA },
          { name: "app-b", fsPath: folderB },
        ],
        async (entries) => {
          pickerCalled = true;
          assert.equal(entries.length, 2);
          return entries[1];
        },
      );
      assert.equal(pickerCalled, true);
      assert.equal(multiRes.status, "found");
      if (multiRes.status === "found") {
        assert.equal(multiRes.entry.config.projectId, "proj_b");
        assert.equal(multiRes.entry.config.origin, "http://localhost:3000");
      }

      await assert.rejects(() =>
        writeStudioOsConfigFile(folderA, {
          projectId: "proj_a",
          token: "sos_live_bad",
        } as unknown as { projectId: string }),
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await check("4. PKCE S256, loopback callback (zero echo), OAuth refresh rotation & /api/embed/session", async () => {
    const pkce = generatePkcePair();
    assert.equal(pkce.codeChallengeMethod, "S256");
    assert.equal(await verifyPkceS256(pkce.codeVerifier, pkce.codeChallenge), true);

    // Loopback server: state mismatch & zero XSS echo
    {
      const server = await startLoopbackCallbackServer("expected-state-123", 5000);
      const favRes = await fetch(server.redirectUri.replace("/callback", "/favicon.ico"));
      assert.equal(favRes.status, 404);

      const xssProbe = "<script>alert(1)</script>";
      const badRes = await fetch(
        `${server.redirectUri}?state=wrong-state&error=access_denied&error_description=${encodeURIComponent(xssProbe)}`,
      );
      assert.equal(badRes.status, 400);
      const badHtml = await badRes.text();
      assert.ok(!badHtml.includes(xssProbe), "callback HTML must never echo query params");
      assert.ok(!badHtml.includes("wrong-state"), "callback HTML must never echo state");
      await assert.rejects(() => server.waitForCode(), /state mismatch/i);
    }

    // Loopback server: timeout auto-close
    {
      const timeoutServer = await startLoopbackCallbackServer("timeout-state", 60);
      await assert.rejects(() => timeoutServer.waitForCode(), /timed out/i);
    }

    // Full OAuth + refresh rotation + embed session + signOut against local mock HTTP server
    let tokenCalls = 0;
    let revokeCalled = false;
    let lastCodeChallenge = "";
    const mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const bodyStr = Buffer.concat(chunks).toString("utf8");

      if (req.method === "POST" && url.pathname === "/api/oauth/register") {
        const parsed = JSON.parse(bodyStr) as {
          token_endpoint_auth_method: string;
          redirect_uris: string[];
        };
        assert.equal(parsed.token_endpoint_auth_method, "none");
        assert.ok(parsed.redirect_uris[0]?.startsWith("http://127.0.0.1:"));
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ client_id: "soc_test_client_1" }));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/oauth/token") {
        tokenCalls += 1;
        const form = new URLSearchParams(bodyStr);
        if (form.get("grant_type") === "authorization_code") {
          const verifier = form.get("code_verifier") ?? "";
          assert.equal(await verifyPkceS256(verifier, lastCodeChallenge), true);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "sos_oat_access_1",
              refresh_token: "sos_ort_refresh_1",
              expires_in: 3600,
              token_type: "Bearer",
            }),
          );
          return;
        }
        if (form.get("grant_type") === "refresh_token") {
          assert.equal(form.get("refresh_token"), "sos_ort_refresh_1");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "sos_oat_access_2",
              refresh_token: "sos_ort_refresh_2",
              expires_in: 3600,
              token_type: "Bearer",
            }),
          );
          return;
        }
      }

      if (req.method === "POST" && url.pathname === "/api/embed/session") {
        const authHeader = req.headers.authorization;
        const payload = JSON.parse(bodyStr) as { projectId: string; hostKind: string };
        assert.equal(payload.projectId, "proj_99");
        assert.equal(payload.hostKind, "cursor");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ticket: authHeader === "Bearer sos_oat_access_2" ? "sos_et_ticket_2" : "sos_et_ticket_1",
            expiresAt: Date.now() + 60_000,
            projectId: payload.projectId,
            embedUrl: `${mockOrigin}/embed/canvas?project=${payload.projectId}&host=${payload.hostKind}`,
          }),
        );
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/oauth/revoke") {
        revokeCalled = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
    const mockAddr = mockServer.address();
    assert.ok(mockAddr && typeof mockAddr !== "string");
    const mockOrigin = `http://127.0.0.1:${mockAddr.port}`;

    try {
      const secrets = createMemorySecretStorage();
      const auth = new StudioOsAuthManager({
        secrets,
        callbackTimeoutMs: 5000,
        openExternal: async (urlStr) => {
          const authUrl = new URL(urlStr);
          assert.equal(authUrl.pathname, "/oauth/authorize");
          assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
          lastCodeChallenge = authUrl.searchParams.get("code_challenge") ?? "";
          const redirectUri = authUrl.searchParams.get("redirect_uri") ?? "";
          const state = authUrl.searchParams.get("state") ?? "";
          const cbRes = await fetch(`${redirectUri}?code=sos_oac_mock&state=${encodeURIComponent(state)}`);
          assert.equal(cbRes.status, 200);
          return true;
        },
      });

      const session = await auth.signIn(mockOrigin);
      assert.equal(session.accessToken, "sos_oat_access_1");
      assert.equal(session.refreshToken, "sos_ort_refresh_1");

      const firstTicket = await auth.mintEmbedSession(mockOrigin, "proj_99", "cursor");
      assert.equal(firstTicket.ticket, "sos_et_ticket_1");
      assert.equal(firstTicket.embedUrl.includes("ticket="), false);

      // Force stored session near expiry to test refresh token rotation
      const storageKey = `studioOs.oauth.session.${mockOrigin}`;
      const expiredSession = {
        ...session,
        expiresAt: Date.now() + 5_000,
      };
      await secrets.store(storageKey, JSON.stringify(expiredSession));

      const rotatedTicket = await auth.mintEmbedSession(mockOrigin, "proj_99", "cursor");
      assert.equal(rotatedTicket.ticket, "sos_et_ticket_2");
      assert.equal(tokenCalls, 2);

      const storedAfterRefresh = await auth.getStoredSession(mockOrigin);
      assert.equal(storedAfterRefresh?.accessToken, "sos_oat_access_2");
      assert.equal(storedAfterRefresh?.refreshToken, "sos_ort_refresh_2");

      const signedOut = await auth.signOut(mockOrigin);
      assert.equal(signedOut, true);
      assert.equal(revokeCalled, true);
      assert.equal(await auth.getStoredSession(mockOrigin), null);
    } finally {
      mockServer.closeAllConnections?.();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  await check("5. Strict CSP, zero ticket in iframe src, host detection & postMessage origin guard", () => {
    assert.equal(detectHostKind("Cursor"), "cursor");
    assert.equal(detectHostKind("Google Antigravity"), "antigravity");
    assert.equal(detectHostKind("Visual Studio Code"), "vscode");

    const iframeSrc = buildEmbedIframeSrc("https://studio-os.io", "proj_1", "cursor");
    assert.equal(iframeSrc, "https://studio-os.io/embed/canvas?project=proj_1&host=cursor");
    assert.equal(iframeSrc.includes("ticket"), false);

    const csp = buildStrictCsp("https://studio-os.io", "nonce_abc1234567890123");
    assert.equal(
      csp,
      "default-src 'none'; frame-src https://studio-os.io; script-src 'nonce-nonce_abc1234567890123'; style-src 'unsafe-inline';",
    );

    const html = buildWebviewHtml({
      origin: "https://studio-os.io",
      projectId: "proj_1",
      hostKind: "antigravity",
      nonce: "nonce_abc1234567890123",
    });
    assert.ok(html.includes(csp));
    assert.ok(
      html.includes(
        'src="https://studio-os.io/embed/canvas?project=proj_1&amp;host=antigravity"',
      ),
    );
    assert.ok(html.includes('allow="clipboard-read; clipboard-write"'));
    assert.equal(html.includes("sos_et_"), false);

    assert.equal(isValidExternalHttpsUrl("https://studio-os.io/docs"), "https://studio-os.io/docs");
    assert.equal(isValidExternalHttpsUrl("http://studio-os.io/docs"), null);
    assert.equal(isValidExternalHttpsUrl("javascript:alert(1)"), null);
    assert.equal(isValidExternalHttpsUrl("command:workbench.action.open"), null);

    // Bridge envelope validation
    assert.deepEqual(
      parseWebviewBridgeMessage(
        {
          sourceOrigin: "https://studio-os.io",
          payload: { type: "studio-os:embed-ready", projectId: "proj_1" },
        },
        "https://studio-os.io",
      ),
      { type: "studio-os:embed-ready", projectId: "proj_1" },
    );
    assert.equal(
      parseWebviewBridgeMessage(
        {
          sourceOrigin: "https://evil.example",
          payload: { type: "studio-os:embed-ready", projectId: "proj_1" },
        },
        "https://studio-os.io",
      ),
      null,
    );
    assert.equal(
      parseWebviewBridgeMessage(
        {
          sourceOrigin: "https://studio-os.io",
          payload: { type: "studio-os:open-external", url: "http://evil.example" },
        },
        "https://studio-os.io",
      ),
      null,
    );
    assert.deepEqual(
      parseWebviewBridgeMessage(
        {
          sourceOrigin: "https://studio-os.io",
          payload: { type: "studio-os:signed-out" },
        },
        "https://studio-os.io",
      ),
      { type: "studio-os:signed-out" },
    );
    assert.equal(
      parseWebviewBridgeMessage(
        {
          sourceOrigin: "https://evil.example",
          payload: { type: "studio-os:signed-out" },
        },
        "https://studio-os.io",
      ),
      null,
    );

    // Execute generated webview <script> in isolated vm to verify runtime origin checks
    const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch?.[1], "webview HTML must contain inline bridge script");

    const postedToExtension: unknown[] = [];
    const postedToIframe: Array<{ msg: unknown; targetOrigin: string }> = [];
    const listeners: Array<(event: unknown) => void> = [];

    const mockIframeWindow = {
      postMessage(msg: unknown, targetOrigin: string) {
        postedToIframe.push({ msg, targetOrigin });
      },
    };

    const sandbox = {
      acquireVsCodeApi: () => ({
        postMessage(msg: unknown) {
          postedToExtension.push(msg);
        },
      }),
      document: {
        getElementById: (id: string) =>
          id === "studio-os-frame" ? { contentWindow: mockIframeWindow } : null,
      },
      window: {
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          if (type === "message") listeners.push(fn);
        },
      },
    };

    vm.runInNewContext(scriptMatch[1], sandbox);
    assert.equal(listeners.length, 1);
    const onMessage = listeners[0]!;

    // Spoofed origin from iframe is dropped
    onMessage({
      source: mockIframeWindow,
      origin: "https://evil.example",
      data: { type: "studio-os:embed-ready", projectId: "proj_1" },
    });
    assert.equal(postedToExtension.length, 0);

    // Valid origin from iframe is forwarded
    onMessage({
      source: mockIframeWindow,
      origin: "https://studio-os.io",
      data: { type: "studio-os:embed-ready", projectId: "proj_1" },
    });
    assert.equal(postedToExtension.length, 1);

    // Host bridge forwards embed-init ONLY with exact targetOrigin
    onMessage({
      source: {},
      origin: "vscode-webview://123",
      data: {
        __hostBridge: true,
        payload: {
          type: "studio-os:embed-init",
          ticket: "sos_et_ticket_live",
          theme: "dark",
          hostKind: "antigravity",
        },
      },
    });
    assert.equal(postedToIframe.length, 1);
    assert.equal(postedToIframe[0]?.targetOrigin, "https://studio-os.io");
    assert.deepEqual(postedToIframe[0]?.msg, {
      type: "studio-os:embed-init",
      ticket: "sos_et_ticket_live",
      theme: "dark",
      hostKind: "antigravity",
    });

    // Host bridge forwards sign-out ONLY with exact targetOrigin, and iframe signed-out ack forwards to extension
    onMessage({
      source: {},
      origin: "vscode-webview://123",
      data: {
        __hostBridge: true,
        payload: { type: "studio-os:sign-out" },
      },
    });
    assert.equal(postedToIframe.length, 2);
    assert.equal(postedToIframe[1]?.targetOrigin, "https://studio-os.io");
    assert.deepEqual(JSON.parse(JSON.stringify(postedToIframe[1]?.msg)), {
      type: "studio-os:sign-out",
    });

    onMessage({
      source: mockIframeWindow,
      origin: "https://studio-os.io",
      data: { type: "studio-os:signed-out" },
    });
    assert.equal(postedToExtension.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(postedToExtension[1])), {
      sourceOrigin: "https://studio-os.io",
      payload: { type: "studio-os:signed-out" },
    });
  });

  await check("6. CanvasPanelManager.signOutAndClose and extension.ts signOut panel disposal", async () => {
    const requireCjs = createRequire(import.meta.url);
    const Module = requireCjs("node:module") as {
      _load: (request: string, parent: unknown, isMain: boolean) => unknown;
    };

    type MockPanel = {
      title: string;
      disposed: boolean;
      postedMessages: unknown[];
      webview: {
        html: string;
        postMessage: (msg: unknown) => Promise<boolean>;
        onDidReceiveMessage: (cb: (msg: unknown) => void) => { dispose: () => void };
      };
      onDidDispose: (cb: () => void) => { dispose: () => void };
      reveal: () => void;
      dispose: () => void;
      emitMessage: (msg: unknown) => void;
    };

    const createdPanels: MockPanel[] = [];
    const registeredCommands = new Map<string, (...args: unknown[]) => Promise<unknown> | unknown>();
    const infoMessages: string[] = [];

    const mockVscode = {
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      StatusBarAlignment: { Left: 1, Right: 2 },
      ViewColumn: { One: 1, Beside: -2 },
      env: {
        appName: "Visual Studio Code",
        openExternal: async () => true,
      },
      Uri: {
        parse: (value: string) => ({ toString: () => value }),
      },
      workspace: {
        workspaceFolders: undefined,
        getConfiguration: () => ({
          get: (_key: string, fallback?: string) => fallback ?? "https://studio-os.io",
        }),
        createFileSystemWatcher: () => ({
          onDidCreate: () => ({ dispose: () => {} }),
          onDidChange: () => ({ dispose: () => {} }),
          onDidDelete: () => ({ dispose: () => {} }),
          dispose: () => {},
        }),
        onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
        onDidChangeConfiguration: () => ({ dispose: () => {} }),
      },
      commands: {
        registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
          registeredCommands.set(id, cb);
          return { dispose: () => {} };
        },
        executeCommand: async () => undefined,
      },
      window: {
        activeColorTheme: { kind: 2 },
        onDidChangeActiveColorTheme: () => ({ dispose: () => {} }),
        createStatusBarItem: () => ({
          text: "",
          tooltip: "",
          command: "",
          name: "",
          show: () => {},
          dispose: () => {},
        }),
        showInformationMessage: async (msg: string) => {
          infoMessages.push(msg);
          return undefined;
        },
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        withProgress: async (_opts: unknown, task: () => Promise<unknown>) => task(),
        createWebviewPanel: (_viewType: string, title: string) => {
          let messageHandler: ((msg: unknown) => void) | undefined;
          let disposeHandler: (() => void) | undefined;
          const panel: MockPanel = {
            title,
            disposed: false,
            postedMessages: [],
            webview: {
              html: "",
              postMessage: async (msg: unknown) => {
                panel.postedMessages.push(msg);
                return true;
              },
              onDidReceiveMessage: (cb) => {
                messageHandler = cb;
                return { dispose: () => {} };
              },
            },
            onDidDispose: (cb) => {
              disposeHandler = cb;
              return { dispose: () => {} };
            },
            reveal: () => {},
            dispose: () => {
              if (panel.disposed) return;
              panel.disposed = true;
              disposeHandler?.();
            },
            emitMessage: (msg: unknown) => {
              messageHandler?.(msg);
            },
          };
          createdPanels.push(panel);
          return panel;
        },
      },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
      if (request === "vscode") {
        return mockVscode;
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const { CanvasPanelManager } = requireCjs(path.join(extDir, "src", "canvas-panel")) as {
        CanvasPanelManager: new (
          authManager: StudioOsAuthManager,
          onSignInRequested: (origin: string) => Promise<boolean>,
        ) => {
          open: (params: { origin: string; projectId: string }) => Promise<void>;
          signOutAndClose: (origin: string, ackTimeoutMs?: number) => Promise<boolean>;
          dispose: () => void;
        };
      };
      const { activate } = requireCjs(path.join(extDir, "src", "extension")) as {
        activate: (context: unknown) => void;
      };

      const secrets = createMemorySecretStorage();
      const auth = new StudioOsAuthManager({
        secrets,
        openExternal: async () => true,
      });
      const manager = new CanvasPanelManager(auth, async () => true);

      // No panel open -> returns false
      assert.equal(await manager.signOutAndClose("https://studio-os.io"), false);

      // Open panel for https://studio-os.io
      await manager.open({ origin: "https://studio-os.io", projectId: "proj_1" });
      assert.equal(createdPanels.length, 1);
      const panel1 = createdPanels[0]!;

      // Origin mismatch -> does not touch panel, returns false
      assert.equal(await manager.signOutAndClose("https://other.studio-os.io"), false);
      assert.equal(panel1.disposed, false);

      // Matching origin -> posts studio-os:sign-out, awaits ack, disposes panel
      const signOutPromise = manager.signOutAndClose("https://studio-os.io", 500);
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(panel1.postedMessages, [
        { __hostBridge: true, payload: { type: "studio-os:sign-out" } },
      ]);
      assert.equal(panel1.disposed, false);
      panel1.emitMessage({
        sourceOrigin: "https://studio-os.io",
        payload: { type: "studio-os:signed-out" },
      });
      assert.equal(await signOutPromise, true);
      assert.equal(panel1.disposed, true);

      // Timeout fallback when webview does not ack
      await manager.open({ origin: "https://studio-os.io", projectId: "proj_2" });
      assert.equal(createdPanels.length, 2);
      const panel2 = createdPanels[1]!;
      assert.equal(await manager.signOutAndClose("https://studio-os.io", 40), true);
      assert.equal(panel2.disposed, true);
      manager.dispose();

      // Verify extension.ts signOut command wires signOutAndClose + authManager.signOut
      const extSrc = readFileSync(path.join(extDir, "src", "extension.ts"), "utf8");
      assert.match(extSrc, /panelManager\.signOutAndClose\(origin\)/);
      assert.match(extSrc, /authManager\.signOut\(origin\)/);

      const globalMap = new Map<string, unknown>();
      activate({
        subscriptions: [],
        secrets,
        globalState: {
          get: <T>(k: string) => globalMap.get(k) as T | undefined,
          update: async (k: string, v: unknown) => {
            globalMap.set(k, v);
          },
        },
      });
      const signOutHandler = registeredCommands.get("studioOs.signOut");
      assert.ok(signOutHandler, "studioOs.signOut must be registered");
      await signOutHandler();
      assert.ok(infoMessages.some((m) => m.includes("https://studio-os.io")));
    } finally {
      Module._load = originalLoad;
    }
  });

  await check("7. tsc --noEmit and build.mjs bundle verification", () => {
    execFileSync(
      process.platform === "win32" ? "npx.cmd" : "npx",
      ["tsc", "-p", path.join(extDir, "tsconfig.json"), "--noEmit"],
      { cwd: root, stdio: "pipe" },
    );
    execFileSync(process.execPath, [path.join(extDir, "build.mjs")], {
      cwd: root,
      stdio: "pipe",
    });

    const bundlePath = path.join(extDir, "dist", "extension.js");
    assert.ok(existsSync(bundlePath), "dist/extension.js must be produced");
    assert.ok(statSync(bundlePath).size > 1000, "dist/extension.js must be non-empty");
    const bundleText = readFileSync(bundlePath, "utf8");
    assert.ok(bundleText.includes('require("vscode")'), "vscode must remain external");
    for (const cmd of [
      "studioOs.openCanvas",
      "studioOs.bindProject",
      "studioOs.signIn",
      "studioOs.signOut",
    ]) {
      assert.ok(bundleText.includes(cmd), `bundle missing command ${cmd}`);
    }
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
