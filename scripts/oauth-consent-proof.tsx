/** Drives the mounted consent page: what the person sees after Allow and Deny, by kind of return address. */
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React, { act } from "react";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

process.env.NEXT_PUBLIC_CONVEX_URL = "https://oauth-consent-proof.convex.cloud";

const CURSOR = "cursor://anysphere.cursor-mcp/oauth/callback";

async function main() {
  const { default: Page } = await import("../app/oauth/authorize/page");
  const window = new Window({ url: "http://localhost:3000/oauth/authorize" });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import("react-dom/client");

  const opened: string[] = [];
  Object.defineProperty(window.location, "assign", { configurable: true, value: (url: string) => opened.push(url) });
  Object.defineProperty(window.location, "replace", { configurable: true, value: (url: string) => opened.push(url) });
  let now = 0;
  Object.defineProperty(globalThis.performance, "now", { configurable: true, value: () => now });
  const timers: Array<{ run: () => void; ms: number }> = [];
  window.setTimeout = ((run: () => void, ms: number) => timers.push({ run, ms })) as unknown as typeof window.setTimeout;
  window.clearTimeout = () => {};

  let redirectUri = CURSOR;
  const client = {
    mutation: async () => ({ code: "sos_oac_proof" }),
    watchQuery: (query: FunctionReference<"query">) => ({
      onUpdate: () => () => {},
      localQueryResult: () => ({
        "users:current": { email: "designer@example.test" },
        "oauth:getClient": { clientName: "Cursor", redirectUris: [redirectUri] },
        "projects:listMine": [{ _id: "p", name: "Billing" }],
      } as Record<string, unknown>)[getFunctionName(query)],
    }),
  } as unknown as ConvexReactClient;

  const mount = document.createElement("div");
  document.body.append(mount);
  let root = createRoot(mount);
  const open = async (uri: string, extra: Record<string, string> = {}) => {
    await act(async () => root.unmount());
    root = createRoot(mount);
    redirectUri = uri;
    opened.length = 0;
    timers.length = 0;
    const params = new URLSearchParams({
      client_id: "soc_proof",
      redirect_uri: uri,
      response_type: "code",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      state: "s1",
      ...extra,
    });
    await act(async () => root.render(
      <AppRouterContext.Provider value={{ replace() {} } as unknown as React.ContextType<typeof AppRouterContext>}>
        <SearchParamsContext.Provider value={params}>
          <ConvexProvider client={client}><Page /></ConvexProvider>
        </SearchParamsContext.Provider>
      </AppRouterContext.Provider>,
    ));
  };
  const text = () => mount.textContent!;
  const press = async (label: string) => {
    const button = Array.from(mount.querySelectorAll("button")).find((b) => b.textContent === label);
    assert.ok(button, `button ${label}`);
    now += 1000;
    await act(async () => button.click());
  };
  const link = () => mount.querySelector("a");

  await open(CURSOR);
  assert.match(text(), /Returns to the Cursor app on this computer/);
  assert.match(text(), /Unverified app/);
  await press("Allow");
  assert.equal(opened.length, 1);
  assert.match(opened[0]!, /^cursor:\/\/anysphere\.cursor-mcp\/oauth\/callback\?code=sos_oac_proof&state=s1&iss=/);
  assert.equal(mount.querySelector("button"), null, "no button is left waiting");
  assert.equal(mount.querySelector("h1")!.textContent, "Go back to Cursor");
  assert.equal(document.activeElement, mount.querySelector("h1"), "focus moves to the message");
  assert.ok(mount.querySelector('[role="status"]')!.contains(mount.querySelector("h1")));
  assert.equal(link()!.getAttribute("href"), opened[0], "the link opens the same address");
  assert.doesNotMatch(text(), /You're connected/);
  const expiry = timers.find((timer) => timer.ms === 60_000);
  assert.ok(expiry, "the link lasts as long as the code");
  await act(async () => expiry.run());
  assert.equal(link(), null, "no link to an expired code");
  assert.match(text(), /expired/);

  await open(CURSOR);
  await press("Deny");
  assert.match(opened[0]!, /^cursor:.*error=access_denied/);
  assert.match(text(), /Nothing was connected/);
  assert.equal(link(), null);

  await open(CURSOR, { response_type: "token" });
  assert.match(opened[0]!, /^cursor:.*error=unsupported_response_type/);
  assert.match(text(), /Nothing was connected\. Start again from Cursor\./);

  // A web address leaves the page, so nothing on it changes.
  for (const web of ["https://www.cursor.com/agents/mcp/oauth/callback", "http://localhost:8787/callback"]) {
    await open(web);
    assert.match(text(), new RegExp(`Returns to ${new URL(web).host}`));
    await press("Allow");
    assert.ok(opened[0]!.startsWith(`${web}?code=`));
    assert.match(text(), /wants to use Studio OS/);
    assert.match(text(), /Allowing…/);
    await open(web);
    await press("Deny");
    assert.match(text(), /wants to use Studio OS/);
  }

  await act(async () => root.unmount());
  await window.happyDOM.close();
  console.log("[proof:oauth] consent page: an app address ends on a finished screen, a web address is unchanged");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
