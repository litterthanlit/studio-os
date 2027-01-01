import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { makeFunctionReference } from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { answerFetch } from "../cloud/test-store";

/** Studio's database functions in memory. The app reaches them through its own client. */
export function feedbackStore(t: TestContext) {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, NEXT_PUBLIC_CONVEX_URL: "https://store.invalid", CONVEX_INTERNAL_API_SECRET: "test-only" };
  const db = convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/feedback.ts": () => import("../../convex/feedback"),
    "/convex/providerSecurity.ts": () => import("../../convex/providerSecurity"),
  });
  const http = answerFetch(t, async (url: string, init: RequestInit) => {
    assert.equal(url, "https://store.invalid/api/mutation");
    const { path, args } = JSON.parse(String(init.body));
    const value = await db.mutation(makeFunctionReference<"mutation">(path), jsonToConvex(args[0]) as Record<string, Value>);
    return Response.json({ status: "success", value: convexToJson(value) });
  });
  const saved = async () => (await db.run(ctx => ctx.db.query("feedbackReports").collect()))
    .map(row => Object.fromEntries(Object.entries(row).filter(([field]) => !field.startsWith("_"))));
  return { db, http, saved };
}
