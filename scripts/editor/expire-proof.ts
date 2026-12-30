import assert from "node:assert/strict";
import { test } from "node:test";
import { Drive, DriveAPIError } from "@vercel/sandbox";
import { POST } from "../../app/api/cloud/editor/expire/route";
import { deletionHeader } from "../../lib/editor/cloud/install";

test("the cleanup endpoint accepts only a recent authorization for one install", async t => {
  const secret = process.env.CONVEX_INTERNAL_API_SECRET = "service-test";
  const drive = "studio-deps-" + "0".repeat(32);
  const remove = (authorization: string) => POST(new Request("https://studio.invalid/api/cloud/editor/expire",
    { method: "POST", headers: { authorization } }));
  const header = await deletionHeader(drive, Date.now(), secret);
  let attempts = 0, deletes = 0;
  t.mock.method(Drive, "get", async ({ name }: { name: string }) => {
    assert.equal(name, drive);
    if (++attempts === 1) throw new Error("Writer still mounted");
    if (deletes) throw new DriveAPIError(new Response(null, { status: 404 }));
    return { name, delete: async () => { deletes++; } };
  });
  for (const bad of ["", header.replace(drive, "studio-deps-" + "1".repeat(32)),
    await deletionHeader("other", Date.now(), secret), await deletionHeader(drive, Date.now() - 600_000, secret)])
    assert.equal((await remove(bad)).status, 403);
  assert.equal(attempts, 0);
  assert.equal((await remove(header)).status, 503);
  assert.equal((await remove(header)).status, 204);
  assert.equal((await remove(header)).status, 204, "An already missing drive is a successful cleanup");
  assert.equal(deletes, 1);
});
