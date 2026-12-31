import { traceFailure } from "@/lib/feedback-server";
import { NextRequest, NextResponse } from "next/server";
import {
  captureDeadlineMs,
  captureMode,
  capturePages,
  capturePageUrl,
  claimCaptureSlot,
  MAX_CAPTURE_PATHS,
  MAX_FALLBACK_CAPTURE_PATHS,
} from "@/lib/repo/capture-pages";
import { readGuardedJson } from "@/lib/security/api-guard";
import { isPublicHttpsUrl } from "@/lib/security/public-address";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Screenshots up to 6 pages of a public https site for the canvas. `deadlineMs` (clamped to
 * 5-45 s) is when the reply must go out: pages not reached by then come back as `timeout`, the
 * rest as taken. A client disconnect closes the browser and frees the slot.
 */
export async function POST(req: NextRequest) {
  return traceFailure(await capture(req), "import");
}

async function capture(req: NextRequest) {
  const guarded = await readGuardedJson<unknown>(req, {
    requireAuth: true,
    maxBytes: 16 * 1024,
    rateLimit: { namespace: "capture-pages", limit: 20, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body as {
    baseUrl?: unknown;
    paths?: unknown;
    fallbackPaths?: unknown;
    discoverNavigation?: unknown;
    deadlineMs?: unknown;
    mode?: unknown;
    opens?: unknown;
  } | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { baseUrl, paths, fallbackPaths, discoverNavigation, mode: rawMode } = body;
  if (rawMode !== undefined && rawMode !== "image" && rawMode !== "image+design") {
    return NextResponse.json({ error: 'mode must be "image" or "image+design"' }, { status: 400 });
  }
  if (discoverNavigation !== undefined && typeof discoverNavigation !== "boolean") {
    return NextResponse.json({ error: "discoverNavigation must be a boolean" }, { status: 400 });
  }
  const mode = captureMode(rawMode, body.opens === true);
  if (!Array.isArray(paths) || paths.length > MAX_CAPTURE_PATHS) {
    return NextResponse.json({ error: `paths must be an array of at most ${MAX_CAPTURE_PATHS} paths` }, { status: 400 });
  }
  if (
    fallbackPaths !== undefined &&
    (!Array.isArray(fallbackPaths) || fallbackPaths.length > MAX_FALLBACK_CAPTURE_PATHS)
  ) {
    return NextResponse.json(
      { error: `fallbackPaths must be an array of at most ${MAX_FALLBACK_CAPTURE_PATHS} paths` },
      { status: 400 },
    );
  }
  if (typeof baseUrl !== "string" || !(await isPublicHttpsUrl(baseUrl))) {
    return NextResponse.json({ error: "baseUrl must be a public https address" }, { status: 400 });
  }
  if (!paths.every((path) => capturePageUrl(baseUrl, path) !== null)) {
    return NextResponse.json({ error: "Each path must start with / and stay on the site" }, { status: 400 });
  }
  if (
    Array.isArray(fallbackPaths) &&
    !fallbackPaths.every((path) => capturePageUrl(baseUrl, path) !== null)
  ) {
    return NextResponse.json({ error: "Each fallback path must start with / and stay on the site" }, { status: 400 });
  }
  if (paths.length === 0) return NextResponse.json({ pages: [] });

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    return NextResponse.json({ error: "Page capture is unavailable on this deployment" }, { status: 503 });
  }
  // One capture per user, and a few per instance: each holds a browser for up to a minute.
  const slot = claimCaptureSlot(guarded.userId ?? "dev");
  if (!slot.ok) return NextResponse.json({ error: slot.error }, { status: slot.status, headers: { "Retry-After": "60" } });
  try {
    const pages = await capturePages({
      baseUrl,
      paths: paths as string[],
      ...(Array.isArray(fallbackPaths) ? { fallbackPaths: fallbackPaths as string[] } : {}),
      ...(discoverNavigation ? { discoverNavigation: true } : {}),
      mode,
      deadlineMs: captureDeadlineMs(body.deadlineMs),
      signal: req.signal,
      onCleanupPending: slot.holdUntil,
    });
    return NextResponse.json({ pages });
  } catch (error) {
    console.warn("[capture-pages] capture failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Could not start the page capture" }, { status: 503 });
  } finally {
    slot.release();
  }
}
