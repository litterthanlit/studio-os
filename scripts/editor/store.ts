import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { designStore } from "../../lib/editor/http";

const db = convexTest(schema, {
  "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "/convex/editorDesigns.ts": () => import("../../convex/editorDesigns"),
});
const serviceSecret = (process.env.CONVEX_INTERNAL_API_SECRET = crypto.randomUUID());

/** A new project on the real Convex functions, run in memory. */
export async function testDesigns() {
  const seeded = await db.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { status: "active" });
    const otherId = await ctx.db.insert("users", { status: "active" });
    const projectId = await ctx.db.insert("projects", {
      ownerId, name: "Test", slug: "test", color: "#123", visibility: "private", status: "active", createdAt: 1, updatedAt: 1,
    });
    return { ownerId, otherId, projectId };
  });
  const as = (actingUserId: typeof seeded.ownerId, secret = serviceSecret) =>
    designStore(db as never, { projectId: seeded.projectId, serviceSecret: secret, actingUserId });
  return { ...seeded, as, store: as(seeded.ownerId) };
}
