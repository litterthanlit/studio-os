/**
 * Proof gate (plan 008): a reference marked "ignore" is treated as muted by
 * resolveAssets and excluded from downstream analysis and generation.
 *
 * Run: npm run proof:reference-ignore
 */
import assert from "node:assert/strict";
import { resolveAssets } from "../lib/engine/steps/resolveAssets";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";
import type { EngineReference } from "../lib/engine/types";

async function main() {
  const references: EngineReference[] = [
    { id: "a", url: "https://example.test/a.png", weight: "default", roles: ["layout"] },
    { id: "b", url: "https://example.test/b.png", weight: "primary", roles: ["ignore"] },
    { id: "c", url: "https://example.test/c.png", weight: "muted" },
    { id: "d", url: "https://example.test/d.png", weight: "primary" },
  ];

  const resolved = await resolveAssets.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);

  // 1. Order: primary (d), default (a), muted (b, c in original order)
  assert.deepEqual(
    resolved.assets.map((asset) => asset.id),
    ["d", "a", "b", "c"],
    "ignored references sort with muted assets at the end, keeping relative order",
  );

  // 2. Ignored asset b becomes weight "muted" while preserving roles: ["ignore"]
  const assetB = resolved.assets.find((asset) => asset.id === "b")!;
  assert.equal(assetB.weight, "muted", "ignored asset gets weight === muted");
  assert.deepEqual(assetB.roles, ["ignore"], "ignored asset keeps roles: [\"ignore\"]");

  // 3. Assets a and d keep their weights
  assert.equal(resolved.assets.find((asset) => asset.id === "a")?.weight, "default");
  assert.equal(resolved.assets.find((asset) => asset.id === "d")?.weight, "primary");

  // 4. Input array is not mutated
  assert.equal(references[1]?.weight, "primary", "input reference object is not mutated");

  // 5. analyzeReferences perceives only d and a, in that order
  const perceivedIds: string[] = [];
  await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references },
    checkpoints: { resolveAssets: resolved },
    deps: {
      perceiveReference: async (ref: { id: string }) => {
        perceivedIds.push(ref.id);
        return {
          assetId: ref.id,
          composition: null,
          qualities: [],
          measured: { grid: null, type: null },
          mode: "unknown",
          confidence: 0,
        };
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.deepEqual(perceivedIds, ["d", "a"], "analyzeReferences skips both ignored and muted references");

  console.log("[proof:reference-ignore] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
