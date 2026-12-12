import { after, NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import { consumeServerRouteLimit, getConvexClient } from "@/lib/convex/server";
import { notifyWaitlistSignup } from "./notifications";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (typeof body?.email !== "string" || !body.email) {
    return NextResponse.json({ error: "Email is required" }, { status: 400 });
  }

  const email = body.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }

  try {
    const convex = getConvexClient();
    const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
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
        { error: "Too many requests" },
        { status: 429, headers: { "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)) } }
      );
    }

    const stored = await convex.mutation(api.waitlist.add, {
      serviceSecret,
      email,
      source: "next-api",
      ipHash: subjectKey,
    });

    if (stored.ok && !stored.alreadyRegistered) {
      after(() => notifyWaitlistSignup(email));
    }

    return NextResponse.json(stored);
  } catch {
    console.error("[waitlist] Signup failed");
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function GET() {
  const convex = getConvexClient();
  if (!convex) return NextResponse.json({ count: 0 });
  const count = await convex.query(api.waitlist.count, {});
  return NextResponse.json({ count });
}

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip") || "local";
}
