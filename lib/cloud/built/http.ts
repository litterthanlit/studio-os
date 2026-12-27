import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { authorizeAgentProjectAccess, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { readGuardedJson } from "@/lib/security/api-guard";
import { CloudError } from "../edits";
import { checkBuild } from "./check";
import { pinBuild, readBuild, type BuiltLink } from "./github";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const open = z.object({ projectId, repo: z.string().min(1).max(200), ref: z.string(), path: z.string() }).strict();
const view = z.object({ projectId, sessionId: z.string().max(2400).regex(/^[\w-]+$/) }).strict();

// A session URL identifies a commit and entry. It grants no access. Each read
// must recheck the owner, installation and repo. Branch advances don't expire it.
function sessionCodec(secret: string, user: string, project: string, link: BuiltLink) {
  const key = Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "studio-os/built-preview/v1", 32));
  const identity = Buffer.from(JSON.stringify([
    user, project, link.repoKey, link.rootPath, link.installationId, link.repoId,
  ]));
  return {
    seal({ sha, entry }: { sha: string; entry: string }) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(identity);
      const bytes = Buffer.concat([cipher.update(JSON.stringify([sha, entry]), "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
    },
    unseal(id: string) {
      try {
        const bytes = Buffer.from(id, "base64url");
        if (bytes.length <= 28 || bytes.toString("base64url") !== id) throw new Error();
        const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        cipher.setAAD(identity);
        cipher.setAuthTag(bytes.subarray(12, 28));
        const plain = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
        const [sha, entry] = z.tuple([z.string(), z.string()]).parse(JSON.parse(plain.toString("utf8")));
        return { sha, entry };
      } catch {
        throw new CloudError("This preview is unavailable. Reopen it from the linked project.", 404);
      }
    },
  };
}

async function readFiles(link: BuiltLink, pin: { sha: string; entry: string }) {
  return (await readBuild(link, pin.sha, pin.entry))
    .map(({ path, data }) => ({ path, data: data.toString("base64") }));
}

export async function builtRoute(req: NextRequest, role: "owner" | "agent") {
  if (process.env.STUDIO_CLOUD_ENABLED !== "1") return fail("Cloud editing is disabled.", 404);
  try {
    const auth = await authorizeAgentRequest(req);
    if (!auth.ok) return fail(auth.error, auth.status);
    if (auth.devBypass || !auth.userId || !auth.bearerToken ||
        (role === "owner" && (auth.serviceSecret || auth.boundProjectId)))
      return fail("Sign in to Studio as the project owner.", 403);
    const guarded = await readGuardedJson<unknown>(req, {
      requireAuth: false, maxBytes: 8192,
      // Each agent call opens a browser. An owner's visit only reads the build.
      rateLimit: {
        namespace: role === "agent" ? "cloud-build-open" : "cloud-build", subjectKey: "user:" + auth.userId,
        limit: role === "agent" ? 60 : 300, windowMs: 3600_000,
      },
    });
    if (!guarded.ok) {
      guarded.response.headers.set("Cache-Control", headers["Cache-Control"]);
      return guarded.response;
    }
    const input = (role === "agent" ? open : view).safeParse(guarded.body);
    if (!input.success) return fail("Invalid preview request. Check the project and build details.", 400);
    const body = input.data;
    const access = await authorizeAgentProjectAccess(req, body.projectId, auth);
    if (!access.ok) return fail(access.error, access.status);
    const db = getConvexClient(), serviceSecret = getConvexInternalApiSecret();
    if (!db || !serviceSecret) return fail("Studio storage is unavailable.", 503);
    if (role === "owner") db.setAuth(auth.bearerToken);
    const { link } = await db.query(api.cloudSessions.read, {
      projectId: body.projectId as Id<"projects">, serviceSecret,
      ...(role === "agent" ? { actingUserId: auth.userId as Id<"users"> } : {}),
      key: "built-view", byTask: false, includeFrame: false,
    });
    const codec = sessionCodec(serviceSecret, auth.userId, body.projectId, link);
    const repo = link.repoKey;
    if ("ref" in body) {
      if (body.repo.toLowerCase() !== repo) return fail("This project is linked to a different repository.", 409);
      const { omitted, ...pin } = await pinBuild(link, body.ref, body.path);
      const check = await checkBuild(await readFiles(link, pin), omitted);
      return NextResponse.json({
        projectId: body.projectId, sessionId: codec.seal(pin), repo, ...pin,
        checked: !!check, problems: check?.problems ?? [], notes: check?.notes ?? [],
      }, { headers });
    }
    const pin = codec.unseal(body.sessionId);
    const files = await readFiles(link, pin);
    return NextResponse.json({ repo, ...pin, files }, { headers });
  } catch (error) {
    if (error instanceof CloudError) return fail(error.message, error.status);
    switch (getConvexErrorCode(error)) {
      case "FORBIDDEN":
      case "UNAUTHORIZED":
        return fail("Access to this project was revoked.", 403);
      case "RECONNECT_REQUIRED":
      case "SYNC_REQUIRED":
        return fail("Connect your personal GitHub installation and sync this project.", 422);
      default:
        return fail("Studio couldn't load this preview. Try again.", 503);
    }
  }
}
