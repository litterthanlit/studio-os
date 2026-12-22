/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import { getPublicConvexUrl } from "@/lib/convex/is-configured";

export function getConvexClient() {
  const url = getPublicConvexUrl();
  if (!url) return null;
  return new ConvexHttpClient(url);
}

export function getConvexInternalApiSecret(): string | null {
  const secret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  return secret ? secret : null;
}

/** For a call refused with `unavailable`: no limit was reached. */
export const BUSY_MESSAGE = "Studio is busy. Try again in a few seconds.";

const COUNT_ATTEMPTS = 5;
const COUNT_RETRY_MS = 5_000;

/** Convex gave up on a row that parallel calls kept changing. Nothing was written. */
function isWriteConflict(error: unknown): boolean {
  return error instanceof Error && error.message.includes("OptimisticConcurrencyControlFailure");
}

/**
 * Counts one call. Never throws: a call that cannot be counted is refused with `unavailable` and
 * a short wait, so callers answer 429 or 503 with Retry-After.
 */
export async function consumeServerRouteLimit(input: {
  namespace: string;
  subjectKey: string;
  limit: number;
  windowMs: number;
  provider: "openrouter" | "openai" | "lummi" | "arena" | "pinterest" | "resend" | "internal";
  route: string;
  costCategory: "free" | "standard" | "expensive";
  costUnits?: number;
}) {
  const client = getConvexClient();
  const serviceSecret = getConvexInternalApiSecret();
  if (!client || !serviceSecret) {
    return {
      configured: false,
      allowed: process.env.NODE_ENV !== "production",
      retryAfterMs: 0,
      remaining: 0,
    };
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await client.mutation(api.providerSecurity.consumeServerRoute, {
        serviceSecret,
        ...input,
      });
      return { configured: true, ...result };
    } catch (error) {
      if (!isWriteConflict(error) || attempt === COUNT_ATTEMPTS) {
        console.error(`[rate-limit] could not count a ${input.route} call`, error);
        return { configured: true, allowed: false, unavailable: true, retryAfterMs: COUNT_RETRY_MS, remaining: 0 };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 100 * attempt));
    }
  }
}

export async function convexQuery<T>(queryRef: unknown, args: Record<string, unknown>): Promise<T | null> {
  const client = getConvexClient();
  if (!client) return null;
  return (await client.query(queryRef as any, args)) as T;
}
