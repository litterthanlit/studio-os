import { NextResponse, type NextRequest } from "next/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { CloudError } from "@/lib/cloud/edits";
import { hostedEditorEnabled } from "./cloud/enabled";
import { ownerMessage, ownerResult } from "./cloud/owner-errors";
import { hostedRequest, hostedSession, type WorkshopServices } from "./cloud/session";
import { cloudStore, designStore, installStore } from "./cloud/store";
import type { Id } from "@/convex/_generated/dataModel";
import { authorizeAgentProjectAccess, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { traceFailure } from "@/lib/feedback-server";
import { readGuardedJson } from "@/lib/security/api-guard";
import { DesignError, designRequest, designSession } from "./session";

const headers = { "Cache-Control": "private, no-store" };

export { designStore };

// Only the browser endpoints supply a runner. A field in an MCP call cannot
// turn an agent request into an owner request, even with an unbound token.
type Runner = Partial<Pick<WorkshopServices, "head" | "source" | "build">> & {
  pictures?(owner: string): NonNullable<WorkshopServices["pictures"]>;
};
async function noRun(): Promise<never> {
  throw new DesignError("Open this component in Studio to run it.", 403);
}

/** An open panel asks for changes every second or two while someone is working. */
const WORKING = { namespace: "editor", limit: 6000 };
/** A new project has its pages pictured in a few requests, and one more when newer code of a page is opened. */
const PICTURING = { namespace: "editor-pictures", limit: 60 };

export async function editorRoute(req: NextRequest, runner?: Runner) {
  const hosted = hostedEditorEnabled();
  let action: string | undefined;
  const fail = (message: string, status: number) => {
    if (!runner) return NextResponse.json({ error: message }, { status, headers });
    const error = ownerMessage(message, status, action);
    return traceFailure(NextResponse.json({ error }, { status, headers }), "editor", { action, said: error });
  };
  if (process.env.STUDIO_EDITOR_ENABLED !== "1" || (runner && !hosted)) return fail("The design editor is disabled.", 404);
  try {
    const auth = await authorizeAgentRequest(req);
    if (!auth.ok) return fail(auth.error, auth.status);
    if (auth.devBypass || !auth.userId || !auth.bearerToken || (runner && (auth.serviceSecret || auth.boundProjectId))) return fail("Sign in to Studio as the project owner.", 403);
    const guarded = await readGuardedJson<unknown>(req, {
      requireAuth: false,
      maxBytes: 256 * 1024,
      rateLimit: { ...(runner?.pictures ? PICTURING : WORKING), subjectKey: "user:" + auth.userId, windowMs: 3600_000 },
    });
    if (!guarded.ok) {
      if (!runner) return guarded.response;
      const response = fail("", guarded.response.status);
      const retryAfter = guarded.response.headers.get("Retry-After");
      if (retryAfter) response.headers.set("Retry-After", retryAfter);
      return response;
    }
    const parsed = (hosted ? hostedRequest : designRequest).safeParse(guarded.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return fail(`${issue?.path.join(".") || "Request"}: ${issue?.message ?? "not valid"}`, 400);
    }
    const input = parsed.data;
    action = input.action;
    const access = await authorizeAgentProjectAccess(req, input.projectId, auth);
    if (!access.ok) return fail(runner && access.status === 403
      ? "Only the owner can edit this project. Check that you’re using the right account."
      : access.error, access.status);
    const db = getConvexClient(), serviceSecret = getConvexInternalApiSecret();
    if (!db || !serviceSecret) return fail("Studio storage is unavailable.", 503);
    const creds = { projectId: input.projectId as Id<"projects">, serviceSecret, actingUserId: auth.userId as Id<"users"> };
    if (hosted) {
      if (runner) db.setAuth(auth.bearerToken);
      const store = cloudStore(db, runner ? { projectId: creds.projectId, serviceSecret } : creds);
      const result = await hostedSession({
        store, role: runner ? "owner" : "agent", origin: canonicalOriginFromRequest(req), signal: req.signal,
        installs: runner ? pin => installStore(db, creds, creds.actingUserId, pin) : undefined,
        head: noRun, source: noRun, build: noRun, ...runner, pictures: runner?.pictures?.(auth.userId),
      }, input);
      return NextResponse.json(runner ? ownerResult(action, result) : result, { headers });
    }
    if (input.action === "recent" || input.action === "screens" || input.action === "newer" || input.action === "allow" || input.action === "catalog" || input.action === "build" || input.action === "picture" || input.action === "seen" || (input.action === "open" && input.words))
      return fail("Hosted components are disabled.", 404);
    return NextResponse.json(await designSession(designStore(db, creds), input), { headers });
  } catch (error) {
    if (error instanceof DesignError || error instanceof CloudError) return fail(error.message, error.status);
    switch (getConvexErrorCode(error)) {
      case "START_LIMIT": return fail("Hourly preview limit reached. Try again next hour.", 429);
      case "REVISION_CONFLICT": return fail("The design changed. Review it before keeping.", 409);
      case "LINK_CHANGED": return fail("The linked project changed. Open the component again.", 409);
      case "DESIGN_MISSING": return fail("That version is unavailable. Reopen this component.", 404);
      case "RECONNECT_REQUIRED": return fail("Reconnect your own GitHub installation to open this project.", 403);
      case "SYNC_REQUIRED": return fail("Link this project to your GitHub repository and re-sync it first.", 422);
      case "UNAUTHENTICATED":
      case "UNAUTHORIZED": return fail("Sign in again to continue.", 401);
      case "FORBIDDEN": return fail("Access to this project was revoked.", 403);
      case "DESIGN_LIMIT": return fail("There’s no room for more in this project. Open an existing design.", 413);
      case "SAMPLE_DESIGN": return fail("That design is the sample screen. This Studio opens your project’s own components.", 409);
      default:
        // Even a stack or an error code can contain the app’s source or a token.
        console.error("[editor] unexpected", runner ? "owner" : "agent", action ?? "access");
        return fail("Couldn’t save or open the design. Try again.", 500);
    }
  }
}
