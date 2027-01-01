import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { testStore } from "../cloud/test-store";
import { cloudStore } from "../../lib/editor/cloud/store";
import { savedPageFor } from "../../lib/editor/cloud/pages";
import { hostedSession, type Catalog } from "../../lib/editor/cloud/session";
import { componentsIn, passedOn } from "../../lib/editor/source/exports";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { PIECE, unpack } from "../../lib/editor/workshop";
import { extractRoutesFromPaths } from "../../lib/repo/analyze-repo";

for (const root of ["", "web", "apps/shop"]) test("a partial route list never puts unrelated edits on a capture in " + (root || "the root app"), () => {
  const prefix = root && root + "/";
  const detail = { route: "/orders/[id]" };
  const fixed = { route: "/orders/new" };
  const summary = (count: number) => extractRoutesFromPaths([
    ...Array.from({ length: count }, (_, i) => prefix + "app/a" + i + "/page.tsx"),
    prefix + "app/orders/[id]/page.tsx", prefix + "app/orders/new/page.mdx",
    "other/app/orders/42/page.tsx",
  ], root, "nextjs-app").map(it => it.path);
  const complete = summary(0);
  assert.equal(savedPageFor([detail], "/orders/42", complete), detail);
  assert.equal(savedPageFor([detail], fixed.route, complete), undefined);
  const limited = summary(99);
  assert(limited.includes(detail.route) && !limited.includes(fixed.route));
  assert.equal(savedPageFor([detail], fixed.route, limited), undefined);
  assert.equal(savedPageFor([detail, fixed], fixed.route, limited), fixed);
  assert.equal(savedPageFor([detail, fixed], fixed.route + "/", limited), fixed);
});

test("inline declarations and aliases count as exports, examples in strings or comments do not", () => {
  assert.deepEqual(componentsIn("'use client'; export default function New() { return <h1>New</h1> }"), ["default"]);
  assert.deepEqual(componentsIn("import React from 'react'; export const Card = () => <div/>; export { Card as default };"), ["default", "Card"]);
  assert.deepEqual(passedOn("'use client'; export { Form as default } from './form';"), { name: "Form", from: "./form" });
  assert.deepEqual(componentsIn('const help = "; export default Page"; // example; export const Sample = 1;'), []);
  assert.equal(passedOn('// example; export { default } from "./help";'), undefined);
});

for (const extra of [0, 110]) test("the requested static Next.js page wins among " + (extra + 2) + " routes", async () => {
  const { auth, project, projectId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project);
  const files = Object.fromEntries(["package.json", "package-lock.json"].map(p => [p, readFileSync("scripts/editor/fresh-next/" + p)]));
  const normal = Buffer.from("export default function Detail() { return <h1>Order</h1> }");
  for (let i = 0; i < extra; i++) files[`app/a${i}/page.tsx`] = normal;
  files["app/orders/[id]/page.tsx"] = normal;
  const file = "app/orders/new/page.tsx";
  files[file] = Buffer.from(extra ? "export default function New() { return <h1>New</h1> }"
    : "'use client'; export default function New() { return <h1>New</h1> }");
  const denied = async (): Promise<never> => assert.fail("Finding a page must never start a build");
  const result = await hostedSession({
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha, source: async () => files, build: denied,
  }, { action: "catalog", projectId, words: "", route: "/orders/new" }) as Catalog;
  const page = result.candidates.find(it => it.route === "/orders/new");
  assert.equal(page?.file, file);
  assert.equal(page?.label, "New");
  assert.equal(page?.name, "default");
  assert.equal(result.more, extra > 0);
});

test("the owner reopens a large page with one consistent read, chat keeps bounded pieces", async () => {
  const { db, auth, project, projectId, otherId } = await testStore("a".repeat(40));
  const owner = cloudStore(auth as never, project);
  const pin = await owner.link();
  const file = "src/App.tsx";
  const doc = newDoc({ entry: { file, name: "default" }, files: { [file]: "b".repeat(64) }, look: NO_LOOK,
    repo: pin.repoKey, commit: pin.baseSha, root: pin.rootPath },
  { heading: { name: "Heading", file, tag: "h1", line: 12, parent: null } });
  const html = "<h1>" + randomBytes(270_000).toString("base64") + "</h1>";
  const { designId } = await owner.create({ doc, html }, pin);
  const ownerId = (await db.run(ctx => ctx.db.get(projectId)))!.ownerId;
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const piece = await agent.page(designId);
  assert.equal(piece.next, PIECE);
  await assert.rejects(agent.page(designId, undefined, 0, true), /FORBIDDEN/);
  await assert.rejects(owner.page(designId, undefined, PIECE, true), /DESIGN_MISSING/);
  assert.equal(piece.text.length, PIECE);
  assert.equal("handHistory" in piece, false);
  const unavailable = async (): Promise<never> => { throw new Error("Opening saved work must not touch GitHub or run a build"); };
  const page = async (store: typeof owner) => hostedSession({
    store, origin: "https://studio.invalid", role: "owner", head: unavailable, source: unavailable, build: unavailable,
  }, { action: "page", designId, projectId, at: 0 }) as Promise<{ text: string; next?: number; handHistory?: unknown }>;
  const visitor = cloudStore(db.withIdentity({ subject: otherId }) as never, project);
  await assert.rejects(page(visitor), /FORBIDDEN/);
  let queries = 0;
  const counted = new Proxy(auth, { get(target, key, receiver) {
    if (key !== "query") return Reflect.get(target, key, receiver);
    return (...args: Parameters<typeof auth.query>) => { queries++; return Reflect.apply(target.query, target, args); };
  } });
  const full = await page(cloudStore(counted as never, project));
  assert.equal(full.next, undefined);
  assert("handHistory" in full);
  assert.equal(await unpack([full.text]), html);
  assert.equal(queries, 1, "Each saved piece added a network round trip to reopen");
  await db.run(async ctx => {
    const second = await ctx.db.query("editorPages").withIndex("by_project_and_design", q =>
      q.eq("projectId", projectId).eq("designId", designId).eq("page", piece.page).eq("part", 1)).unique();
    await ctx.db.delete(second!._id);
  });
  await assert.rejects(page(owner), /DESIGN_MISSING/, "A truncated page is never drawn");
});
