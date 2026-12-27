import { NextResponse, type NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { authorizeAgentProjectAccess, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { readGuardedJson } from "@/lib/security/api-guard";
import { DesignError, designRequest, designSession, type DesignHead, type DesignState, type DesignStore } from "./session";

const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

type Client = Pick<NonNullable<ReturnType<typeof getConvexClient>>, "query" | "mutation">;
type Access = { projectId: Id<"projects">; serviceSecret: string; actingUserId: Id<"users"> };
export function designStore(db: Client, access: Access): DesignStore {
  return {
    latest: async () => (await db.query(api.editorDesigns.head, access))?.designId,
    head: async (designId) => (await db.query(api.editorDesigns.head, { ...access, designId })) as DesignHead | null ?? undefined,
    async read(designId) {
      const row = await db.query(api.editorDesigns.read, { ...access, designId });
      if (!row) return undefined;
      const { state, ...head } = row;
      return { ...(head as DesignHead), ...(JSON.parse(state) as DesignState) };
    },
    write: ({ designId, kind, revision, doc, hand, agent, notes }, expected) =>
      db.mutation(api.editorDesigns.write, { ...access, designId, kind, revision, expected, state: JSON.stringify({ doc, hand, agent, notes }) }),
    async select(designId, selection) {
      await db.mutation(api.editorDesigns.select, { ...access, designId, selection });
    },
  };
}

export async function editorRoute(req: NextRequest) {
  if (process.env.STUDIO_EDITOR_ENABLED !== "1") return fail("The design editor is disabled.", 404);
  try {
    const auth = await authorizeAgentRequest(req);
    if (!auth.ok) return fail(auth.error, auth.status);
    if (auth.devBypass || !auth.userId || !auth.bearerToken) return fail("Sign in to Studio as the project owner.", 403);
    const guarded = await readGuardedJson<unknown>(req, {
      requireAuth: false,
      maxBytes: 256 * 1024,
      // An open panel asks for changes every second or two while someone is working.
      rateLimit: { namespace: "editor", subjectKey: "user:" + auth.userId, limit: 6000, windowMs: 3600_000 },
    });
    if (!guarded.ok) return guarded.response;
    const parsed = designRequest.safeParse(guarded.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return fail(`${issue?.path.join(".") || "Request"}: ${issue?.message ?? "not valid"}`, 400);
    }
    const input = parsed.data;
    const access = await authorizeAgentProjectAccess(req, input.projectId, auth);
    if (!access.ok) return fail(access.error, access.status);
    const db = getConvexClient(), serviceSecret = getConvexInternalApiSecret();
    if (!db || !serviceSecret) return fail("Studio storage is unavailable.", 503);
    const creds = { projectId: input.projectId as Id<"projects">, serviceSecret, actingUserId: auth.userId as Id<"users"> };
    return NextResponse.json(await designSession(designStore(db, creds), input), { headers });
  } catch (error) {
    if (error instanceof DesignError) return fail(error.message, error.status);
    switch (getConvexErrorCode(error)) {
      case "FORBIDDEN": return fail("Access to this project was revoked.", 403);
      case "DESIGN_LIMIT": return fail("There’s no room for more in this project. Open an existing design.", 413);
      default:
        console.error("[editor]", error);
        return fail("Couldn’t save or open the design. Try again.", 500);
    }
  }
}
