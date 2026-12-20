import { defineTable } from "convex/server";
import { v } from "convex/values";

// A component key covers the selected source, export and compiler version.
// Keep the original link alongside it so changes to the project fence old jobs.
export const preparationIdentity = {
  projectId: v.id("projects"),
  ownerId: v.id("users"),
  installationId: v.optional(v.number()),
  repoKey: v.string(),
  rootPath: v.string(),
  baseSha: v.string(),
  key: v.string(),
  lease: v.string(),
};

export const preparationResult = v.union(
  v.object({
    status: v.literal("pending"),
    phase: v.union(
      v.literal("fetching"),
      v.literal("discovering"),
      v.literal("downloading"),
      v.literal("building"),
    ),
  }),
  v.object({
    status: v.literal("ready"),
    payload: v.bytes(),
    lockSha256: v.string(),
  }),
  v.object({
    status: v.literal("blocked"),
    code: v.string(),
    retryable: v.boolean(),
  }),
);

export const componentPreparationsTable = defineTable({
  ...preparationIdentity,
  leaseUntil: v.number(),
  expiresAt: v.number(),
  result: preparationResult,
})
  .index("by_project_and_key", ["projectId", "key"])
  .index("by_owner_and_lease_until", ["ownerId", "leaseUntil"]);
