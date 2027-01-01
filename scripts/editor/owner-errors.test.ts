/** Browser-facing editor failures. No account, project, network or sandbox required. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextRequest } from "next/server";
import { ownerRequest, OwnerRequestError, signIn } from "../../app/cloud/editor/request";
import { HAND_CHANGED, SOURCE_CHANGED, TARGET_CHANGED } from "../../lib/editor/host";

const sensitive = "const caption = secret_token; at /tmp/workshop.tsx:10:21";
const technical = /sandbox|npm|lockfile|Turbopack|PostCSS|token|workshop|stack|const caption|__internal|[<>]/i;

test("Only the owner endpoint replaces internal errors before sending a response", async () => {
  const { editorRoute } = await import("../../lib/editor/http");
  const enabled = process.env.STUDIO_EDITOR_ENABLED;
  const req = new Request("https://studio.invalid/api/cloud/editor", { method: "POST" }) as NextRequest;
  const never = async () => assert.fail("A disabled editor cannot run any project code");
  try {
    process.env.STUDIO_EDITOR_ENABLED = "0";
    const owner = await editorRoute(req, { head: never, source: never, build: never });
    assert.equal(owner.status, 404);
    assert.equal(owner.headers.get("Cache-Control"), "private, no-store");
    assert.match((await owner.json()).error, /private previews.*Try again/i);
    const agent = await editorRoute(req);
    assert.equal(agent.status, 404);
    assert.equal((await agent.json()).error, "The design editor is disabled.");
  } finally {
    if (enabled === undefined) delete process.env.STUDIO_EDITOR_ENABLED;
    else process.env.STUDIO_EDITOR_ENABLED = enabled;
  }
});

for (const [status, message, expected] of [
  [403, "Reconnect this repository.", /GitHub.*Settings/i],
  [403, "Project not found or access denied", /owner.*account/i],
  [409, "Sync this repository before previewing it.", /renamed on GitHub.*Re-sync/i],
  [409, "The linked project changed. Open the component again.", /different code.*Open the page again/i],
  [409, "Pinned source is unavailable.", /newer code.*edits are saved.*Open it again/i],
  [422, "Link this project to your GitHub repository and re-sync it first.", /linked.*GitHub.*Re-sync/i],
  [409, "Studio is already preparing this change. Try Keep again when it finishes or in four minutes.", /preparing.*Keep.*four minutes/i],
  [410, "That page is gone. Load it again.", /page.*open.*again/i],
  [413, "App source exceeds the preview limit.", /too large.*smaller/i],
  [413, "Pinned source exceeds the preview limit.", /too large.*smaller/i],
  [422, "This app needs an up-to-date npm lockfile with only public packages.", /public.*ask/i],
  [422, "Tailwind styles are missing. Studio couldn’t run this Turbopack CSS rule offline.", /styles.*choose/i],
  [422, "Couldn’t bundle this component offline. Check its imports, path aliases and PostCSS configuration. Studio left out " + sensitive, /offline.*choose/i],
  [429, "Hourly preview limit reached. Try again next hour.", /limit.*next hour/i],
  [503, "Install failed. Check the app’s npm lockfile.", /prepare.*try again/i],
  [503, "The sandbox expired. Try again.", /preview expired.*Try again/i],
  [503, "Could not confirm private sandbox isolation.", /private.*try again/i],
  [504, "The sandbox timed out.", /too long.*try again/i],
  [500, sensitive, /Studio.*try again/i],
  [400, "entry.file: Invalid input __internal", /Studio.*reopen/i],
] as const) {
  test("Guide the owner after " + status + " " + message.split(".")[0], async context => {
    context.mock.method(globalThis, "fetch", async () => Response.json({ error: message }, { status }));
    await assert.rejects(ownerRequest({ action: "build" }, "test"), error => {
      assert(error instanceof OwnerRequestError);
      assert.equal(error.status, status);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, technical);
      return true;
    });
  });
}

test("Preserve sign-in and edit conflict signals exactly", async context => {
  for (const [status, message] of [[401, signIn], [409, HAND_CHANGED], [409, SOURCE_CHANGED], [409, TARGET_CHANGED]] as const) {
    const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ error: message }, { status }));
    await assert.rejects(ownerRequest({ action: "sync" }, "test"), { message, status });
    fetch.mock.restore();
  }
});

test("A failed network request explains recovery without exposing rejected data", async context => {
  for (const [failure, expected] of [
    [new TypeError(sensitive), /Connection lost.*try again/i],
    [new Error(sensitive), /couldn’t confirm the save.*Keep this tab open.*try again/i],
    [sensitive, /couldn’t confirm the save.*Keep this tab open.*try again/i],
  ] as const) {
    const fetch = context.mock.method(globalThis, "fetch", async () => { throw failure; });
    await assert.rejects(ownerRequest({ action: "sync" }, "test"), error => {
      assert(error instanceof Error);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, technical);
      return true;
    });
    fetch.mock.restore();
  }
});

test("Losing the response body does not turn a picture refresh into an access refusal", async context => {
  for (const status of [200, 401, 403]) {
    const fetch = context.mock.method(globalThis, "fetch", async () =>
      new Response(new ReadableStream({ start(controller) { controller.error(new TypeError(sensitive)); } }), { status }));
    await assert.rejects(ownerRequest({ action: "recent" }, "test"), error => {
      assert(error instanceof OwnerRequestError);
      assert.equal(error.status, status === 200 ? 0 : status);
      assert.doesNotMatch(error.message, technical);
      return true;
    });
    fetch.mock.restore();
  }
});

test("The caller's own cancellation is still a cancellation", async context => {
  const stop = new AbortController();
  context.mock.method(globalThis, "fetch", async () => { stop.abort(); throw stop.signal.reason; });
  await assert.rejects(ownerRequest({ action: "sync" }, "test", stop.signal), error => error === stop.signal.reason);
});

test("Sanitize failures inside successful replies and preserve the authorized result", async context => {
  const request = async (action: string, value: object) => {
    const fetch = context.mock.method(globalThis, "fetch", async () => Response.json(value));
    try { return await ownerRequest({ action }, "test"); } finally { fetch.mock.restore(); }
  };
  const page = { ok: true, text: "compiled preview", page: "123" };
  const { drawn } = await request("draw", { drawn: [page, { ok: false, why: sensitive }] });
  assert.deepEqual(drawn[0], page);
  assert.doesNotMatch(drawn[1].why, technical);
  assert.match(drawn[1].why, /try again/i);
  const { kept } = await request("keep", { kept: { ok: false, why: "No editable source changes to keep yet." } });
  assert.match(kept.why, /choose.*Keep/i);
  const catalog = { install: "npm ci --ignore-scripts", prepare: ["prepare.mjs"], omitted: ["config/private.json"],
    candidates: [{ file: "Panel.tsx", problem: "This export has no editable JSX. Choose the component that draws the visible elements." }] };
  const shown = await request("catalog", catalog);
  assert.doesNotMatch(shown.candidates[0].problem, /JSX|export/);
  assert.match(shown.candidates[0].problem, /choose/i);
  assert.deepEqual({ ...shown, candidates: catalog.candidates }, catalog, "Do not change any permission details");
});
