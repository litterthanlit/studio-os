import { cloudTarget } from "./approval-target";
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
import { cloudResult } from "./response";
import type { LiveSurface } from "./live";
import { suggestInstrument } from "./instrument";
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
    if (role === "owner" && input.action === "status" && input.sessionId && input.revision !== undefined
        && await db.query(api.cloudSessions.unchanged, {
          ...creds, sessionId: input.sessionId, revision: input.revision,
          ...(input.observedError ? { observedError: true } : {}),
        })) {
      return new NextResponse(null, { status: 204, headers });
    }
    const store: CloudStore = {
      async recent() {
        return db.query(api.cloudSessions.recent, creds);
      },
      matching(args) {
        return db.query(api.cloudSessions.matching, { ...creds, ...args });
      },
      async read(key, byTask = false, includeFrame = false, includeChoices = false, captureId) {
        const { state, frame, choices, ...rest } = await db.query(api.cloudSessions.read, {
          ...creds,
          key,
          byTask, includeChoices, ...(captureId ? { captureId } : {}),
          includeFrame,
        });
        return {
          ...rest,
          ...(choices ? { choices: JSON.parse(choices) } : {}),
          ...(state ? { record: JSON.parse(state) } : {}),
          ...(frame ? { frame: JSON.parse(frame) } : {}),
        };
      },
      async write({ record, frame, ...args }) {
        const targetCaptureId = record.session.approval && frame
          ? await db.action(api.captures.save, {
              projectId: creds.projectId, ...await cloudTarget(record.session.sessionId, frame),
            })
          : undefined;
        await db.mutation(api.cloudSessions.commit, {
          ...(targetCaptureId ? {targetCaptureId} : {}),
          ...creds,
          ...args,
          state: JSON.stringify(record),
          ...(frame === undefined ? {} : { frame: frame === null ? null : JSON.stringify(frame) }),
        });
      },
    };
    const play = role === "owner" && input.action === "play";
    let live: LiveSurface | undefined;
    const result = await cloudSession(
      {
        role,
        projectId: input.projectId,
        store,
        source,
        head,
        publisherFor: role === "owner" ? link => publisher(link, creds.projectId) : undefined,
        origin: canonicalOriginFromRequest(req),
        runner: sandboxRunner(auth.userId, serviceSecret, play ? surface => { live = surface; } : undefined),
        ...(role === "owner" ? { suggestInstrument } : {}),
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
      (!result.session.error || input.observedError) &&
      input.revision === result.session.revision
    ) {
      return new NextResponse(null, { status: 204, headers });
    }
    if (play && live && "sessionUrl" in result && result.session?.activeId && !result.session.draft) {
      return cloudResult({ ...result, live });
    }
    return cloudResult(result);
  } catch (error) {
    if (error instanceof CloudError) return fail(error.message, error.status);
    switch (getConvexErrorCode(error)) {
      case "FORBIDDEN":
      case "UNAUTHORIZED":
        return fail("Access to this project was revoked.", 403);
      case "RECONNECT_REQUIRED":
        return fail("Reconnect your own GitHub installation.", 403);
      case "SYNC_REQUIRED":
        return fail("Play needs a connected personal GitHub repository. Open this project in Studio to connect GitHub and re-sync the app.", 422);
      case "LINK_CHANGED":
      case "REVISION_CONFLICT":
        return fail("The repo or design changed. Refresh before continuing.", 409);
      case "APPROVAL_UNAVAILABLE":
        return fail("This approval is no longer current. Review a new draft before publishing.", 409);
      case "START_LIMIT":
        return fail("Hourly preview limit reached. Try again next hour.", 429);
      case "SESSION_LIMIT":
        return fail("Session too large. Start another direction.", 413);
      case "CAPTURE_UNAVAILABLE":
        return fail("Original image unavailable.", 404);
      default:
        return fail("Could not reach the workspace. Check the repository and service configuration.", 503);
    }
  }
}
