import { after, NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import { BUSY_MESSAGE, consumeServerRouteLimit, getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { getClientIp, readGuardedJson } from "@/lib/security/api-guard";
import { notifyWaitlistSignup } from "./notifications";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const guarded = await readGuardedJson<{ email?: unknown }>(req, {
      requireAuth: false,
      maxBytes: 8 * 1024,
    });
    if (!guarded.ok) return guarded.response;
    const { email } = guarded.body ?? {};

    if (!email || typeof email !== "string") {
      return NextResponse.json({ error: "Email is required" }, { status: 400 });
    }

    const normalised = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(normalised)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }

    const convex = getConvexClient();
    const serviceSecret = getConvexInternalApiSecret();
    if (!convex || !serviceSecret) {
      return NextResponse.json({ error: "Waitlist storage is not configured" }, { status: 503 });
    }

    const subjectKey = `ip:${getClientIp(req)}`;
    const limited = await consumeServerRouteLimit({
      namespace: "waitlist",
      subjectKey,
      limit: 10,
      windowMs: 60 * 60 * 1000,
      provider: "resend",
      route: "waitlist",
      costCategory: "free",
    });
    if (!limited.allowed) {
      return NextResponse.json(
        { error: limited.unavailable ? BUSY_MESSAGE : "Too many requests" },
        { status: limited.unavailable ? 503 : 429, headers: { "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)) } }
      );
    }

    const stored = await convex.mutation(api.waitlist.add, {
      serviceSecret,
      email: normalised,
      source: "next-api",
      ipHash: subjectKey,
    });

    if (stored.ok && !stored.alreadyRegistered) {
      after(() => notifyWaitlistSignup(normalised));
    }

    return NextResponse.json(stored);
  } catch {
    console.error("[waitlist] Signup failed");
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

// ─── GET /api/waitlist — count only ─────────────────────────────────────────
export async function GET() {
  const convex = getConvexClient();
  if (!convex) return NextResponse.json({ count: 0 });
  const count = await convex.query(api.waitlist.count, {});
  return NextResponse.json({ count });
}
