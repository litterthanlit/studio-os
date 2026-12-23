import { NextResponse, type NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { authorizeAgentProjectAccess, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { CloudError, parseCloudRequest } from "./edits";
import { head, publisher, source } from "./github";
import { preparePlan, sandboxRunner } from "./runner";
import { cloudSession } from "./session";
import type { CloudStore } from "./store";

const headers = { "Cache-Control": "private, no-store" };
function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers });
}

export async function cloudRoute(req: NextRequest, role: "owner" | "agent") {
  if (process.env.STUDIO_CLOUD_ENABLED !== "1") return fail("Cloud editing is disabled.", 404);
  try {
    const auth = await authorizeAgentRequest(req);
    if (!auth.ok) return fail(auth.error, auth.status);
    if (
      auth.devBypass ||
      !auth.userId ||
      !auth.bearerToken ||
      (role === "owner" && (auth.serviceSecret || auth.boundProjectId))
    )
      return fail("Sign in to Studio as the project owner.", 403);
    const guarded = await readGuardedJson<unknown>(req, {
      requireAuth: false,
      maxBytes: 128 * 1024,
      rateLimit: {
        namespace: "cloud-edit",
        subjectKey: "user:" + auth.userId,
        limit: 3000,
        windowMs: 3600_000,
      },
    });
    if (!guarded.ok) return guarded.response;
    const input = parseCloudRequest(guarded.body);
    const access = await authorizeAgentProjectAccess(req, input.projectId, auth);
    if (!access.ok) return fail(access.error, access.status);
    const db = getConvexClient(),
      serviceSecret = getConvexInternalApiSecret();
    if (!db || !serviceSecret) return fail("Studio storage is unavailable.", 503);
    if (role === "owner") db.setAuth(auth.bearerToken);
    const creds = {
      projectId: input.projectId as Id<"projects">,
      serviceSecret,
      ...(role === "agent" ? { actingUserId: auth.userId as Id<"users"> } : {}),
    };
    const store: CloudStore = {
      async recent() {
        return db.query(api.cloudSessions.recent, creds);
      },
      async read(key, byTask = false, includeFrame = false) {
        const { state, frame, ...rest } = await db.query(api.cloudSessions.read, {
          ...creds,
          key,
          byTask,
          includeFrame: role === "owner" || includeFrame,
        });
        return {
          ...rest,
          ...(state ? { record: JSON.parse(state) } : {}),
          ...(frame ? { frame: JSON.parse(frame) } : {}),
        };
      },
      async write({ record, frame, ...args }) {
        await db.mutation(api.cloudSessions.commit, {
          ...creds,
          ...args,
          state: JSON.stringify(record),
          ...(frame === undefined ? {} : { frame: frame === null ? null : JSON.stringify(frame) }),
        });
      },
    };
    const publish =
      role === "owner" && process.env.STUDIO_CLOUD_PUBLISH_ENABLED === "1"
        ? publisher((await store.read(input.sessionId ?? "")).link)
        : undefined;
    const result = await cloudSession(
      {
        role,
        projectId: input.projectId,
        store,
        source,
        head,
        publish,
        origin: canonicalOriginFromRequest(req),
        runner: sandboxRunner,
        plan: preparePlan,
        signal: req.signal,
      },
      input,
    );
    if (
      role === "owner" &&
      input.action === "status" &&
      "sessionUrl" in result &&
      result.session &&
      !result.session.error &&
      input.revision === result.session.revision
    ) {
      return new NextResponse(null, { status: 204, headers });
    }
    return NextResponse.json(result, { headers });
  } catch (error) {
    if (error instanceof CloudError) return fail(error.message, error.status);
    switch (getConvexErrorCode(error)) {
      case "FORBIDDEN":
      case "UNAUTHORIZED":
        return fail("Access to this project was revoked.", 403);
      case "RECONNECT_REQUIRED":
        return fail("Reconnect your own GitHub installation.", 403);
      case "SYNC_REQUIRED":
        return fail("Sync a personal GitHub repository at a pinned commit first.", 422);
      case "LINK_CHANGED":
      case "REVISION_CONFLICT":
        return fail("The repo or design changed. Refresh before continuing.", 409);
      case "START_LIMIT":
        return fail("Hourly preview limit reached. Try again next hour.", 429);
      case "SESSION_LIMIT":
        return fail("Session too large. Start another direction.", 413);
      default:
        return fail("Could not reach the workspace. Check the repository and service configuration.", 503);
    }
  }
}
