import { NextRequest, NextResponse } from "next/server";
import { guardRequest } from "@/lib/security/api-guard";
import { renderDesignTree } from "@/lib/render/render";
import type { DesignNode } from "@/lib/canvas/design-node";
import { modelFor } from "@/lib/ai/model-router";
import { compare } from "@/lib/verify/judge";

export const maxDuration = 120;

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

const BROKEN_PROBE_TREE: DesignNode = {
  ...PROBE_TREE,
  id: "probe-broken",
  style: { ...PROBE_TREE.style, gap: 0, padding: { top: 6, right: 6, bottom: 6, left: 6 } },
  children: PROBE_TREE.children!.map((child) => ({ ...child, style: { ...child.style, foreground: "#E4E4E4" } })),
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
    if (req.nextUrl.searchParams.get("judge") === "1") return judgeProbe(result.png, runtime);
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

/**
 * ?judge=1: the pairwise judge compares the probe with a broken copy (low contrast, cramped).
 * The judge takes longer than idle-connection limits on some proxies, so the response streams a
 * space every 5 s and then the JSON (leading whitespace is valid JSON).
 */
function judgeProbe(probePng: string, runtime: Record<string, unknown>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const keepAlive = setInterval(() => controller.enqueue(encoder.encode(" ")), 5_000);
      const started = Date.now();
      let body: Record<string, unknown>;
      try {
        const broken = await renderDesignTree(BROKEN_PROBE_TREE, { width: 1440, height: 400 });
        const verdict = await compare(
          { id: "probe", image: probePng },
          { id: "broken", image: broken.png },
          { prompt: "A clean editorial heading block", generatorModel: modelFor("generate") },
        );
        body = { ok: true, runtime, judge: { ...verdict, ms: Date.now() - started } };
      } catch (error) {
        body = { ok: false, runtime, error: error instanceof Error ? error.message : String(error), ms: Date.now() - started };
      }
      clearInterval(keepAlive);
      controller.enqueue(encoder.encode(JSON.stringify(body)));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
