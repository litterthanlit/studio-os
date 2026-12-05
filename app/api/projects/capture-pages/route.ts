import { NextRequest, NextResponse } from "next/server";
import { capturePages, capturePageUrl, MAX_CAPTURE_PATHS } from "@/lib/repo/capture-pages";
import { readGuardedJson } from "@/lib/security/api-guard";
import { isPublicHttpsUrl } from "@/lib/security/public-address";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** One capture run per caller at a time on this instance: each holds a browser for up to a minute. */
const inFlight = new Set<string>();

/** Screenshots up to 6 pages of a public https site for the canvas. */
export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<unknown>(req, {
    requireAuth: true,
    maxBytes: 16 * 1024,
    rateLimit: { namespace: "capture-pages", limit: 20, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body as { baseUrl?: unknown; paths?: unknown } | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { baseUrl, paths } = body;
  if (!Array.isArray(paths) || paths.length > MAX_CAPTURE_PATHS) {
    return NextResponse.json({ error: `paths must be an array of at most ${MAX_CAPTURE_PATHS} paths` }, { status: 400 });
  }
  if (typeof baseUrl !== "string" || !(await isPublicHttpsUrl(baseUrl))) {
    return NextResponse.json({ error: "baseUrl must be a public https address" }, { status: 400 });
  }
  if (!paths.every((path) => capturePageUrl(baseUrl, path) !== null)) {
    return NextResponse.json({ error: "Each path must start with / and stay on the site" }, { status: 400 });
  }
  if (paths.length === 0) return NextResponse.json({ pages: [] });

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    return NextResponse.json({ error: "Page capture is unavailable on this deployment" }, { status: 503 });
  }
  const slot = guarded.userId ?? "dev";
  if (inFlight.has(slot)) {
    return NextResponse.json({ error: "A capture is already running; wait for it to finish" }, { status: 429 });
  }
  inFlight.add(slot);
  try {
    return NextResponse.json({ pages: await capturePages({ baseUrl, paths: paths as string[] }) });
  } catch (error) {
    console.warn("[capture-pages] capture failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Could not start the page capture" }, { status: 503 });
  } finally {
    inFlight.delete(slot);
  }
}
