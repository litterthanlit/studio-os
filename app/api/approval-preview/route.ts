import { renderApprovalViewport } from "@/lib/verify/approval-preview";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import { readGuardedJson } from "@/lib/security/api-guard";
import { MAX_CAPTURE_BYTES, validViewport } from "@/lib/verify/approval";

export const maxDuration = 60;

const input = z.object({
  projectId: z.string().min(1), itemId: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
  width: z.number(), height: z.number(),
}).refine(({ width, height }) => validViewport(width, height));

export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<unknown>(req, {
    requireAuth: true, maxBytes: 4096,
    rateLimit: { namespace: "approval-preview", limit: 30, windowMs: 60_000 },
  });
  if (!guarded.ok) return guarded.response;
  const parsed = input.safeParse(guarded.body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid viewport or selection" }, { status: 400 });
  const { projectId, itemId, expectedRevision, width, height } = parsed.data;
  const client = getConvexClient();
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!client || !token) return NextResponse.json({ error: "Sign in to preview" }, { status: 401 });
  client.setAuth(token);
  const doc = await client.query(api.projects.loadCanvas, { projectId: projectId as Id<"projects"> }).catch(() => null);
  if (!doc) return NextResponse.json({ error: "Canvas unavailable" }, { status: 404 });
  if (doc.revision !== expectedRevision) {
    return NextResponse.json({ error: "Canvas changed. Review the latest selection." }, { status: 409 });
  }
  const png = await renderApprovalViewport(doc.state, itemId, width, height);
  if (!png) return NextResponse.json({ error: "Import a local capture for this preview." }, { status: 422 });
  if (png.length > MAX_CAPTURE_BYTES) return NextResponse.json({ error: "Choose a smaller viewport." }, { status: 413 });
  return NextResponse.json({ png: "data:image/png;base64," + png.toString("base64") },
    { headers: { "Cache-Control": "private, no-store" } });
}
