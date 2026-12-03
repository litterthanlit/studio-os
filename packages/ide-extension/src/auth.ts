import crypto from "node:crypto";
import http from "node:http";
import { validateStudioOsOrigin } from "./workspace-config";

export const OAUTH_AUTHORIZE_PATH = "/oauth/authorize";
export const OAUTH_TOKEN_PATH = "/api/oauth/token";
export const OAUTH_REGISTER_PATH = "/api/oauth/register";
export const OAUTH_REVOKE_PATH = "/api/oauth/revoke";
export const MCP_RESOURCE_PATH = "/api/mcp";
export const EMBED_SESSION_PATH = "/api/embed/session";
export const OAUTH_SCOPE = "studio-os";
export const DEFAULT_CALLBACK_TIMEOUT_MS = 2 * 60 * 1000;

export type EmbedHostKind = "vscode" | "cursor" | "antigravity";

export interface SecretStorageLike {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export type StoredOAuthSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  clientId: string;
};

export type EmbedSessionResponse = {
  ticket: string | null;
  expiresAt: number | null;
  projectId: string;
  embedUrl: string;
  devBypass?: boolean;
};

export class AuthRequiredError extends Error {
  constructor(message = "Sign in to Studio OS is required.") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export type FetchLike = typeof fetch;

export type AuthManagerDeps = {
  secrets: SecretStorageLike;
  openExternal: (url: string) => PromiseLike<boolean>;
  fetchImpl?: FetchLike;
  callbackTimeoutMs?: number;
};

export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
} {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const CALLBACK_SUCCESS_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Studio OS</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #141416;
      color: #f4f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .card {
      max-width: 380px;
      padding: 24px 28px;
      border-radius: 6px;
      border: 1px solid #2b2b30;
      background: #1b1b1f;
    }
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #4B57DB;
      margin-right: 8px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: #a6a7b0;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1><span class="dot" aria-hidden="true"></span>Connected to Studio OS</h1>
    <p>Authentication succeeded. You can close this browser tab and return to your editor.</p>
  </main>
</body>
</html>`;

const CALLBACK_ERROR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Studio OS</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #141416;
      color: #f4f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .card {
      max-width: 380px;
      padding: 24px 28px;
      border-radius: 6px;
      border: 1px solid #2b2b30;
      background: #1b1b1f;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 15px;
      font-weight: 600;
    }
    p {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: #a6a7b0;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>Studio OS sign-in did not complete</h1>
    <p>Return to your editor and try signing in again.</p>
  </main>
</body>
</html>`;

function writeCallbackHtml(res: http.ServerResponse, statusCode: number, html: string): void {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(html);
}

export type LoopbackCallbackServer = {
  redirectUri: string;
  waitForCode: () => Promise<string>;
  close: () => Promise<void>;
};

/**
 * Starts an ephemeral 127.0.0.1 HTTP server on port 0 for the OAuth PKCE callback.
 * Auto-closes after receiving the callback or after `timeoutMs` (default 2 minutes).
 * Never echoes untrusted query parameters in its HTML response.
 */
export async function startLoopbackCallbackServer(
  expectedState: string,
  timeoutMs = DEFAULT_CALLBACK_TIMEOUT_MS,
): Promise<LoopbackCallbackServer> {
  let settled = false;
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;

  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Prevent unhandledRejection if callback/timeout fires before caller awaits waitForCode().
  codePromise.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;

  const server = http.createServer((req, res) => {
    const method = req.method ?? "GET";
    if (method !== "GET") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }

    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (requestUrl.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    if (settled) {
      writeCallbackHtml(res, 200, CALLBACK_SUCCESS_HTML);
      return;
    }

    const receivedState = requestUrl.searchParams.get("state") ?? "";
    if (!receivedState || !timingSafeStringEqual(receivedState, expectedState)) {
      writeCallbackHtml(res, 400, CALLBACK_ERROR_HTML);
      settled = true;
      if (timer) clearTimeout(timer);
      rejectCode(new Error("OAuth state mismatch. Please retry sign-in."));
      void closeServer();
      return;
    }

    const oauthErr = requestUrl.searchParams.get("error");
    if (oauthErr) {
      writeCallbackHtml(res, 400, CALLBACK_ERROR_HTML);
      settled = true;
      if (timer) clearTimeout(timer);
      rejectCode(
        new Error(
          oauthErr === "access_denied"
            ? "Studio OS sign-in was cancelled."
            : "Studio OS sign-in was rejected by the authorization server.",
        ),
      );
      void closeServer();
      return;
    }

    const code = requestUrl.searchParams.get("code")?.trim() ?? "";
    if (!code) {
      writeCallbackHtml(res, 400, CALLBACK_ERROR_HTML);
      settled = true;
      if (timer) clearTimeout(timer);
      rejectCode(new Error("Authorization callback did not include a code."));
      void closeServer();
      return;
    }

    writeCallbackHtml(res, 200, CALLBACK_SUCCESS_HTML);
    settled = true;
    if (timer) clearTimeout(timer);
    resolveCode(code);
    void closeServer();
  });

  const closeServer = (): Promise<void> =>
    new Promise((resolve) => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (!server.listening) {
        resolve();
        return;
      }
      server.closeAllConnections?.();
      server.close(() => resolve());
    });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await closeServer();
    throw new Error("Could not bind loopback OAuth callback server.");
  }

  const redirectUri = `http://127.0.0.1:${address.port}/callback`;

  timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectCode(new Error("Studio OS sign-in timed out. Please try again."));
      void closeServer();
    }
  }, timeoutMs);
  timer.unref?.();

  return {
    redirectUri,
    waitForCode: () => codePromise,
    close: async () => {
      if (!settled) {
        settled = true;
        rejectCode(new Error("Studio OS sign-in was closed."));
      }
      await closeServer();
    },
  };
}

function sessionStorageKey(origin: string): string {
  return `studioOs.oauth.session.${origin}`;
}

function clientStorageKey(origin: string): string {
  return `studioOs.oauth.client.${origin}`;
}

export class StudioOsAuthManager {
  private readonly secrets: SecretStorageLike;
  private readonly openExternal: (url: string) => PromiseLike<boolean>;
  private readonly fetchImpl: FetchLike;
  private readonly callbackTimeoutMs: number;
  private readonly inFlightRefreshes = new Map<string, Promise<StoredOAuthSession | null>>();

  constructor(deps: AuthManagerDeps) {
    this.secrets = deps.secrets;
    this.openExternal = deps.openExternal;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.callbackTimeoutMs = deps.callbackTimeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS;
  }

  async getStoredSession(rawOrigin: string): Promise<StoredOAuthSession | null> {
    const origin = validateStudioOsOrigin(rawOrigin);
    const raw = await this.secrets.get(sessionStorageKey(origin));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredOAuthSession>;
      if (
        typeof parsed.accessToken === "string" &&
        typeof parsed.refreshToken === "string" &&
        typeof parsed.expiresAt === "number" &&
        typeof parsed.clientId === "string"
      ) {
        return {
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken,
          expiresAt: parsed.expiresAt,
          clientId: parsed.clientId,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private async saveSession(origin: string, session: StoredOAuthSession): Promise<void> {
    await this.secrets.store(sessionStorageKey(origin), JSON.stringify(session));
  }

  private async registerOrLoadClientId(origin: string, redirectUri: string): Promise<string> {
    const existingClientId = await this.secrets.get(clientStorageKey(origin));
    if (existingClientId && existingClientId.trim()) {
      return existingClientId.trim();
    }

    const res = await this.fetchImpl(`${origin}${OAUTH_REGISTER_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Studio OS Canvas",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: OAUTH_SCOPE,
      }),
    });

    if (!res.ok) {
      const detail = await safeReadErrorText(res);
      throw new Error(`OAuth client registration failed (${res.status})${detail ? `: ${detail}` : ""}`);
    }

    const data = (await res.json()) as { client_id?: unknown };
    if (typeof data.client_id !== "string" || !data.client_id.trim()) {
      throw new Error("OAuth registration response did not include client_id.");
    }

    const clientId = data.client_id.trim();
    await this.secrets.store(clientStorageKey(origin), clientId);
    return clientId;
  }

  async signIn(rawOrigin: string): Promise<StoredOAuthSession> {
    const origin = validateStudioOsOrigin(rawOrigin);
    const state = crypto.randomBytes(24).toString("base64url");
    const pkce = generatePkcePair();
    const callback = await startLoopbackCallbackServer(state, this.callbackTimeoutMs);

    try {
      const clientId = await this.registerOrLoadClientId(origin, callback.redirectUri);

      const authorizeUrl = new URL(`${origin}${OAUTH_AUTHORIZE_PATH}`);
      authorizeUrl.searchParams.set("client_id", clientId);
      authorizeUrl.searchParams.set("redirect_uri", callback.redirectUri);
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set("code_challenge", pkce.codeChallenge);
      authorizeUrl.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);
      authorizeUrl.searchParams.set("state", state);
      authorizeUrl.searchParams.set("scope", OAUTH_SCOPE);
      authorizeUrl.searchParams.set("resource", `${origin}${MCP_RESOURCE_PATH}`);

      const opened = await this.openExternal(authorizeUrl.toString());
      if (!opened) {
        throw new Error("Could not open browser for Studio OS sign-in.");
      }

      const code = await callback.waitForCode();

      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callback.redirectUri,
        client_id: clientId,
        code_verifier: pkce.codeVerifier,
        resource: `${origin}${MCP_RESOURCE_PATH}`,
      });

      const tokenRes = await this.fetchImpl(`${origin}${OAUTH_TOKEN_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      if (!tokenRes.ok) {
        const detail = await safeReadErrorText(tokenRes);
        if (tokenRes.status === 400 && detail?.includes("invalid_client")) {
          await this.secrets.delete(clientStorageKey(origin));
        }
        throw new Error(`OAuth token exchange failed (${tokenRes.status})${detail ? `: ${detail}` : ""}`);
      }

      const tokenJson = (await tokenRes.json()) as {
        access_token?: unknown;
        refresh_token?: unknown;
        expires_in?: unknown;
      };

      if (typeof tokenJson.access_token !== "string" || typeof tokenJson.refresh_token !== "string") {
        throw new Error("OAuth token response was missing access_token or refresh_token.");
      }

      const expiresInSec =
        typeof tokenJson.expires_in === "number" && Number.isFinite(tokenJson.expires_in)
          ? tokenJson.expires_in
          : 3600;

      const session: StoredOAuthSession = {
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        expiresAt: Date.now() + expiresInSec * 1000,
        clientId,
      };
      await this.saveSession(origin, session);
      return session;
    } finally {
      await callback.close().catch(() => {});
    }
  }

  private async refreshSession(
    origin: string,
    session: StoredOAuthSession,
  ): Promise<StoredOAuthSession | null> {
    const existing = this.inFlightRefreshes.get(origin);
    if (existing) {
      return existing;
    }

    const promise = (async (): Promise<StoredOAuthSession | null> => {
      try {
        const body = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: session.refreshToken,
          client_id: session.clientId,
          resource: `${origin}${MCP_RESOURCE_PATH}`,
        });

        const res = await this.fetchImpl(`${origin}${OAUTH_TOKEN_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
        });

        if (res.status === 400 || res.status === 401) {
          await this.secrets.delete(sessionStorageKey(origin));
          return null;
        }

        if (!res.ok) {
          const detail = await safeReadErrorText(res);
          throw new Error(`OAuth token refresh failed (${res.status})${detail ? `: ${detail}` : ""}`);
        }

        const data = (await res.json()) as {
          access_token?: unknown;
          refresh_token?: unknown;
          expires_in?: unknown;
        };

        if (typeof data.access_token !== "string") {
          await this.secrets.delete(sessionStorageKey(origin));
          return null;
        }

        const expiresInSec =
          typeof data.expires_in === "number" && Number.isFinite(data.expires_in)
            ? data.expires_in
            : 3600;

        const rotated: StoredOAuthSession = {
          accessToken: data.access_token,
          refreshToken:
            typeof data.refresh_token === "string" ? data.refresh_token : session.refreshToken,
          expiresAt: Date.now() + expiresInSec * 1000,
          clientId: session.clientId,
        };
        await this.saveSession(origin, rotated);
        return rotated;
      } finally {
        this.inFlightRefreshes.delete(origin);
      }
    })();

    this.inFlightRefreshes.set(origin, promise);
    return promise;
  }

  async getValidAccessToken(rawOrigin: string): Promise<string | null> {
    const origin = validateStudioOsOrigin(rawOrigin);
    const session = await this.getStoredSession(origin);
    if (!session) return null;

    if (Date.now() < session.expiresAt - 60_000) {
      return session.accessToken;
    }

    const refreshed = await this.refreshSession(origin, session);
    return refreshed?.accessToken ?? null;
  }

  async forceRefreshAccessToken(rawOrigin: string): Promise<string | null> {
    const origin = validateStudioOsOrigin(rawOrigin);
    const session = await this.getStoredSession(origin);
    if (!session) return null;

    const refreshed = await this.refreshSession(origin, session);
    return refreshed?.accessToken ?? null;
  }

  async mintEmbedSession(
    rawOrigin: string,
    projectId: string,
    hostKind: EmbedHostKind,
  ): Promise<EmbedSessionResponse> {
    const origin = validateStudioOsOrigin(rawOrigin);
    let accessToken = await this.getValidAccessToken(origin);
    if (!accessToken) {
      throw new AuthRequiredError();
    }

    const callEmbedSession = (token: string) =>
      this.fetchImpl(`${origin}${EMBED_SESSION_PATH}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ projectId, hostKind }),
      });

    let res = await callEmbedSession(accessToken);
    if (res.status === 401) {
      const refreshedToken = await this.forceRefreshAccessToken(origin);
      if (!refreshedToken) {
        throw new AuthRequiredError("Your Studio OS session expired. Please sign in again.");
      }
      accessToken = refreshedToken;
      res = await callEmbedSession(accessToken);
    }

    if (res.status === 401) {
      await this.secrets.delete(sessionStorageKey(origin));
      throw new AuthRequiredError("Your Studio OS session is no longer valid. Please sign in again.");
    }

    if (!res.ok) {
      const detail = await safeReadErrorText(res);
      throw new Error(`Failed to mint embed session (${res.status})${detail ? `: ${detail}` : ""}`);
    }

    const json = (await res.json()) as Partial<EmbedSessionResponse>;
    if (
      (json.ticket !== null && typeof json.ticket !== "string") ||
      typeof json.embedUrl !== "string" ||
      typeof json.projectId !== "string"
    ) {
      throw new Error("Invalid embed session response from Studio OS.");
    }

    return {
      ticket: json.ticket ?? null,
      expiresAt: typeof json.expiresAt === "number" ? json.expiresAt : null,
      projectId: json.projectId,
      embedUrl: json.embedUrl,
      ...(json.devBypass ? { devBypass: true } : {}),
    };
  }

  async signOut(rawOrigin: string): Promise<boolean> {
    const origin = validateStudioOsOrigin(rawOrigin);
    const session = await this.getStoredSession(origin);
    await this.secrets.delete(sessionStorageKey(origin));

    if (!session) {
      return false;
    }

    // Best-effort revocation (RFC 7009); local session is already cleared.
    try {
      const body = new URLSearchParams({
        token: session.refreshToken,
        client_id: session.clientId,
      });
      await this.fetchImpl(`${origin}${OAUTH_REVOKE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      // Ignore network errors during sign-out cleanup.
    }

    return true;
  }
}

async function safeReadErrorText(res: Response): Promise<string | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    try {
      const parsed = JSON.parse(text) as { error_description?: string; error?: string };
      return parsed.error_description ?? parsed.error ?? text.slice(0, 160);
    } catch {
      return text.slice(0, 160);
    }
  } catch {
    return null;
  }
}
