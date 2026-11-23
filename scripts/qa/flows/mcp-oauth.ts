import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { InvalidGrantError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { QaFlow } from "../types";
import { createProject } from "../editor";

const REDIRECT = "http://127.0.0.1:33418/callback";

class QaOAuthProvider implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  saved?: OAuthTokens;
  verifier = "";
  authorizationUrl?: URL;
  readonly redirectUrl = REDIRECT;
  readonly clientMetadata = {
    client_name: "Studio OS QA",
    redirect_uris: [REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

/**
 * The MCP SDK client signs in the way Claude Code does: discovery, registration, the consent page
 * in the signed-in browser, code exchange, tool calls, then revocation ends access.
 */
export const mcpOauth: QaFlow = {
  name: "mcp-oauth",
  async run(session, check) {
    const { page, context, baseUrl } = session;
    await createProject(session, `QA OAuth ${new Date().toISOString().slice(11, 19)}`);

    const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim() ?? "";
    const bypassFetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const headers = new Headers(init?.headers);
      if (url.origin === baseUrl && secret) headers.set("x-vercel-protection-bypass", secret);
      return fetch(input, { ...init, headers });
    };
    const mcpUrl = new URL(`${baseUrl}/api/mcp`);
    const provider = new QaOAuthProvider();
    const connect = async () => {
      const client = new Client({ name: "studio-os-qa", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider, fetch: bypassFetch }));
      return client;
    };

    const first = await connect().then(
      () => "connected",
      (error) => (error instanceof UnauthorizedError ? "unauthorized" : String(error)),
    );
    check(first === "unauthorized" && Boolean(provider.authorizationUrl), `client is sent to sign in (${first})`);
    if (!provider.authorizationUrl) return;

    await context.route(`${REDIRECT}**`, (route) => route.fulfill({ status: 200, body: "ok" }));
    try {
      await page.goto(provider.authorizationUrl.toString(), { waitUntil: "domcontentloaded" });
      const allow = page.getByRole("button", { name: "Allow" });
      await allow.waitFor({ state: "visible", timeout: 30_000 });
      await session.shot("mcp-oauth-consent");
      // ConsentCard ignores Allow for ALLOW_ARMING_MS (500 ms) after mount or becoming visible.
      await page.waitForTimeout(750);
      await allow.click();
      await page.waitForURL((url) => url.href.startsWith(REDIRECT), { timeout: 30_000 });
    } finally {
      await context.unroute(`${REDIRECT}**`);
    }
    const code = new URL(page.url()).searchParams.get("code");
    check(Boolean(code), "Allow returns a code to the redirect URI");
    if (!code) return;
    await new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider, fetch: bypassFetch }).finishAuth(code);
    check(Boolean(provider.saved?.access_token?.startsWith("sos_oat_")), "code exchanges for an access token");

    const client = await connect();
    const projects = await client.callTool({ name: "list_projects", arguments: {} });
    check(projects.isError !== true, "list_projects works with the access token");
    const selection = await client.callTool({ name: "get_selection", arguments: {} });
    check(selection.isError !== true, "get_selection works on the bound project");
    await client.close();

    const revoked = await bypassFetch(`${baseUrl}/api/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: provider.saved!.access_token }).toString(),
    });
    check(revoked.status === 200, "revocation answers 200");
    const afterRevoke = await connect().then(
      () => "connected",
      // The provider still holds a refresh token, so the SDK may try it first and get invalid_grant.
      (error) => (error instanceof UnauthorizedError || error instanceof InvalidGrantError ? "unauthorized" : String(error)),
    );
    check(afterRevoke === "unauthorized", `a revoked grant cannot connect (${afterRevoke})`);
  },
};
