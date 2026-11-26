// lib/engine/continuation.ts
// A run that needs more than one serverless invocation (screen sets: one screen
// per invocation) asks its own route to continue it. The request carries the
// caller's own credentials, so the next invocation acts as the same user.

import type { NextRequest } from "next/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

/** Headers the next invocation needs to pass auth and Vercel deployment protection. */
function forwardedHeaders(req: NextRequest): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-studio-continuation": "1" };
  for (const name of ["authorization", "cookie", "x-vercel-protection-bypass"]) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypass && !headers["x-vercel-protection-bypass"]) headers["x-vercel-protection-bypass"] = bypass;
  return headers;
}

/**
 * Hand-off for `executePipeline`: POST /api/engine/runs/:id { action: "continue", token } on the
 * canonical origin. Resolves once the next invocation has accepted the run (202).
 */
export function continuationFor(req: NextRequest, projectId: string) {
  const origin = canonicalOriginFromRequest(req);
  const headers = forwardedHeaders(req);
  return (runId: string) => async (token: string) => {
    const url = `${origin}/api/engine/runs/${encodeURIComponent(runId)}?projectId=${encodeURIComponent(projectId)}`;
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ action: "continue", token }) });
    if (res.status !== 202) {
      const body = await res.text().catch(() => "");
      throw new Error(`continue answered ${res.status}${body ? `: ${body.slice(0, 160)}` : ""}`);
    }
  };
}
