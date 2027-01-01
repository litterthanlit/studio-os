import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { consumeServerRouteLimit } from "@/lib/convex/server";
import { readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { errors, reasons, screens, tracePattern, type Screen } from "./feedback";

// Do not log request data, response bodies, query strings, account or project IDs.
// A tester's browser only receives the random reference to this line.
export function traceFailure<T extends Response>(response: T, screen: Screen): T {
  if (!response.ok) {
    const trace = "err_" + crypto.randomUUID();
    response.headers.set("X-Studio-Error-Id", trace);
    console.error(JSON.stringify({ event: "studio_error", screen, status: response.status, trace }));
  }
  return response;
}

const keys = <T extends object>(labels: T) => Object.keys(labels) as [keyof T & string, ...(keyof T & string)[]];
const report = z.strictObject({
  screen: z.enum(keys(screens)), reason: z.enum(keys(reasons)), error: z.enum(keys(errors)),
  trace: z.string().regex(tracePattern).optional(),
});

export async function receiveReport(req: NextRequest, limiter?: typeof consumeServerRouteLimit) {
  const headers = { "Cache-Control": "no-store" };
  if (req.headers.get("origin") !== canonicalOriginFromRequest(req) ||
      req.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    return new NextResponse(null, { status: 403, headers });
  // This includes reports of a broken sign-in. No account or cookie is needed.
  const input = await readGuardedJson<unknown>(req, {
    requireAuth: false, maxBytes: 512, limiter,
    rateLimit: { namespace: "feedback", limit: 10, windowMs: 3600_000 },
  });
  if (!input.ok) return input.response;
  const parsed = report.safeParse(input.body);
  if (!parsed.success) return new NextResponse(null, { status: 400, headers });
  const id = crypto.randomUUID();
  console.info(JSON.stringify({ event: "studio_feedback", id, ...parsed.data }));
  return NextResponse.json({ id }, { headers });
}
