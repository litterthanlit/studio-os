import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { isCanvasWriteAborted, writeCanvasWithRebase } from "@/lib/agent/canvas-write-rebase";
import { agentLoadCanvas, agentSaveCanvas } from "@/lib/agent/convex-agent-client";
import { isConvexErrorCode } from "@/lib/convex/convex-error";
import { importHtml } from "@/lib/import/import-html";
import { logSafe, readGuardedJson } from "@/lib/security/api-guard";

/** The MCP route's own 60 seconds wraps this call, and a cold browser start counts against it. */
export const maxDuration = 60;

/** JSON escaping can inflate a valid 1 MB page past 1.2 MB; Vercel's body limit is 4.5 MB. */
const MAX_BODY_BYTES = 2.5 * 1024 * 1024;

/**
 * At most one import in flight per caller, keyed by the rate-limit subject (the caller's IP when
 * there is none). A module-level set: it holds per server instance only, and every caller using
 * the service secret shares the one "service:internal" slot.
 */
const inFlight = new Set<string>();

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip") || "local";
}

/**
 * POST /api/agent/import-html
 * Body: { projectId, html, rootSelector?, artboardName?, write?, includeImage? }
 *
 * Converts a page written in the authoring subset into a DesignNode tree (`lib/import`). A
 * finished import is returned with HTTP 200 whether `ok` is true or false: `callStudioApi` throws
 * on any non-2xx and drops the body, so a refusal sent as a 4xx would reach the agent without its
 * losses. 4xx and 5xx are only for auth, limits, bad input and crashes.
 *
 * This route spends no model call, so it does not consume the daily generation caps
 * (`consumeAgentDailyCaps`). The submitted HTML is never stored, logged or echoed.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    html?: unknown;
    rootSelector?: unknown;
    artboardName?: unknown;
    write?: unknown;
    includeImage?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: MAX_BODY_BYTES,
    rateLimit: {
      namespace: "agent-import-html",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, html, rootSelector, artboardName, write, includeImage } = guarded.body ?? {};
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (typeof html !== "string") {
    return NextResponse.json({ error: "html must be a string" }, { status: 400 });
  }
  if (rootSelector !== undefined && typeof rootSelector !== "string") {
    return NextResponse.json({ error: "rootSelector must be a string" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const slot = agentRateLimitSubject(preAuth) ?? `ip:${clientIp(req)}`;
  if (inFlight.has(slot)) {
    return NextResponse.json({ error: "An import is already running for this caller; wait for it to finish" }, { status: 429 });
  }
  inFlight.add(slot);
  const started = Date.now();
  try {
    const result = await importHtml({ html, rootSelector, includeImage: includeImage === true });
    logSafe("[import-html]", {
      htmlBytes: Buffer.byteLength(html, "utf8"),
      ms: Date.now() - started,
      verdict: result.ok ? result.fidelity : "refused",
      losses: result.losses.length,
      nodes: result.ok ? result.treeQuality.nodes : null,
    });

    if (!result.ok || write !== true) {
      return NextResponse.json({ projectId, ...result }, { status: 200 });
    }

    const name = typeof artboardName === "string" && artboardName.trim() ? artboardName.trim().slice(0, 120) : "Imported page";
    const convexAuth = agentConvexAuthFromResult(auth);
    // The one write path: add_artboard validates and sanitises the tree again.
    const written = await writeCanvasWithRebase({
      load: () => agentLoadCanvas(convexAuth, auth.projectId!),
      save: (payload) => agentSaveCanvas(convexAuth, { projectId: auth.projectId!, ...payload }),
      buildOperations: () => [{ type: "add_artboard", name, breakpoint: "desktop", tree: result.tree }],
      signal: req.signal,
    });
    const added = written.applied.find((entry) => entry.startsWith("add_artboard:"));
    if (!added || !written.save) {
      return NextResponse.json({ error: "The design could not be added to the canvas", details: written.errors }, { status: 400 });
    }
    return NextResponse.json(
      {
        projectId,
        ...result,
        artboardId: added.slice("add_artboard:".length),
        revision: written.save.revision,
      },
      { status: 200 },
    );
  } catch (error) {
    if (isCanvasWriteAborted(error)) {
      return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    }
    // Never a slice of the HTML or of the converter's output: only the error's own class of failure.
    const conflict = isConvexErrorCode(error, "CANVAS_REVISION_CONFLICT");
    const tooLarge = !conflict && isConvexErrorCode(error, "CANVAS_TOO_LARGE");
    logSafe("[import-html] failed", { ms: Date.now() - started, conflict, tooLarge });
    return NextResponse.json(
      {
        error: conflict
          ? "The canvas changed during the write; try again"
          : tooLarge
            ? "Canvas exceeds the 950 KiB storage limit; remove or trim artboards before importing"
            : "The import could not run",
      },
      { status: conflict ? 409 : tooLarge ? 413 : 500 },
    );
  } finally {
    inFlight.delete(slot);
  }
}
