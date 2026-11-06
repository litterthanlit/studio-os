import { NextRequest, NextResponse } from "next/server";
import { guardRequest } from "@/lib/security/api-guard";
import { renderDesignTree } from "@/lib/render/render";
import type { DesignNode } from "@/lib/canvas/design-node";

export const maxDuration = 60;

const PROBE_TREE: DesignNode = {
  id: "probe-root",
  type: "frame",
  name: "Render probe",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 48, right: 48, bottom: 48, left: 48 }, background: "#FFFFFF", width: 1440 },
  children: [
    {
      id: "probe-heading",
      type: "text",
      name: "Heading",
      style: { fontFamily: "Instrument Serif", fontSize: 64, foreground: "#1A1A1A" },
      content: { text: "Renderer probe" },
    },
    {
      id: "probe-body",
      type: "text",
      name: "Body",
      style: { fontFamily: "Geist", fontSize: 16, foreground: "#6B6B6B" },
      content: { text: "Server-side Chromium is rendering this tree." },
    },
  ],
};

/** Signed-in health check for server-side rendering: renders a fixture and reports the exact failure. */
export async function GET(req: NextRequest) {
  const guarded = await guardRequest(req, { requireAuth: true });
  if (!guarded.ok) return guarded.response;

  const started = Date.now();
  const runtime = {
    node: process.versions.node,
    vercel: Boolean(process.env.VERCEL),
    awsExecutionEnv: process.env.AWS_EXECUTION_ENV ?? null,
    screenshotsDisabled: process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true",
  };
  // Parallel renders in one invocation, as generation does for variants on a cold instance.
  const concurrency = Math.min(4, Math.max(1, Number(req.nextUrl.searchParams.get("concurrency")) || 1));
  try {
    const settled = await Promise.allSettled(
      Array.from({ length: concurrency }, (_, index) => renderDesignTree({ ...PROBE_TREE, id: `probe-root-${index}` }, { width: 1440, height: 400 })),
    );
    const failures = settled.flatMap((entry) => (entry.status === "rejected" ? [String(entry.reason?.message ?? entry.reason)] : []));
    if (failures.length > 0) throw new Error(`${failures.length}/${concurrency} renders failed: ${failures[0]}`);
    const result = (settled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof renderDesignTree>>>).value;
    const includeImage = req.nextUrl.searchParams.get("image") === "1";
    return NextResponse.json({
      ok: true,
      ms: Date.now() - started,
      concurrency,
      runtime,
      fonts: result.fonts,
      pngBytes: Math.round((result.png.length - "data:image/png;base64,".length) * 0.75),
      nodes: Object.keys(result.nodes).length,
      ...(includeImage ? { dataUrl: result.png } : {}),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, ms: Date.now() - started, runtime, error: error instanceof Error ? error.message : String(error) },
      { status: 503 },
    );
  }
}
