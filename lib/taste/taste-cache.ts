import { createHash } from "node:crypto";
import type { TasteProfile } from "@/types/taste-profile";

export type TasteResult = { profile: TasteProfile; /** Generic fallback, never reusable. */ fallback?: boolean };
export type TasteCacheScope = { source: "engine" | "http"; userId?: string | null };
type Entry = { value: TasteResult | Promise<TasteResult>; expiresAt: number };

// Hash the normalized model inputs in request order. URLs can contain entire
// images, so never retain the request or use a raw signature as a map key.
export function tasteCacheKey(scope: TasteCacheScope, projectId: string, engineKey: string | undefined, signature: string) {
  return createHash("sha256")
    .update(JSON.stringify([scope.source, scope.userId, projectId, engineKey]))
    .update(signature)
    .digest("hex");
}

/** Per-process LRU. Identical concurrent requests share one extraction. */
export class TasteCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly capacity = 128,
    private readonly ttlMs = 15 * 60 * 1000,
  ) {}

  async getOrLoad(
    key: string,
    load: () => Promise<TasteResult>,
    forceRefresh = false,
  ): Promise<TasteResult & { cached: boolean }> {
    const cached = this.entries.get(key);
    this.entries.delete(key);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      this.entries.set(key, cached);
      const result = await cached.value;
      return { ...structuredClone(result), cached: !result.fallback };
    }

    const entry: Entry = { value: load(), expiresAt: Date.now() + this.ttlMs };
    this.entries.set(key, entry);
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }

    let result: TasteResult | undefined;
    try {
      result = await entry.value;
      return { ...structuredClone(result), cached: false };
    } finally {
      // A force refresh may have replaced this entry while the model ran.
      // Never overwrite the newer result or cache a transient fallback.
      if (result && !result.fallback) entry.value = result;
      else if (this.entries.get(key) === entry) this.entries.delete(key);
    }
  }
}
