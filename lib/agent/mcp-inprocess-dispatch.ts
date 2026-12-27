import { NextRequest, NextResponse } from "next/server";
import {
  attachInProcessPreAuthContext,
  type InProcessPreAuthContext,
} from "@/lib/agent/agent-api-auth";

export type StudioOsMcpDispatchInit = {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

export type StudioOsMcpDispatch = (
  path: string,
  init: StudioOsMcpDispatchInit,
) => Promise<Response>;

type PostRouteModule = {
  POST: (req: NextRequest) => Promise<Response> | Response;
};

const STATIC_POST_ROUTES: Record<string, () => Promise<PostRouteModule>> = {
  "/api/agent/projects/create": () => import("@/app/api/agent/projects/create/route"),
  "/api/agent/projects": () => import("@/app/api/agent/projects/route"),
  "/api/agent/cloud/build": () => import("@/app/api/agent/cloud/build/route"),
  "/api/agent/cloud": () => import("@/app/api/agent/cloud/route"),
  "/api/agent/canvas": () => import("@/app/api/agent/canvas/route"),
  "/api/agent/screen-design": () => import("@/app/api/agent/screen-design/route"),
  "/api/agent/render": () => import("@/app/api/agent/render/route"),
  "/api/agent/generate-screen": () => import("@/app/api/agent/generate-screen/route"),
  "/api/agent/generate-screen-set": () => import("@/app/api/agent/generate-screen-set/route"),
  "/api/agent/review-implementation": () => import("@/app/api/agent/review-implementation/route"),
  "/api/agent/presence": () => import("@/app/api/agent/presence/route"),
  "/api/agent/design-contract": () => import("@/app/api/agent/design-contract/route"),
  "/api/agent/import-html": () => import("@/app/api/agent/import-html/route"),
  "/api/agent/check-taste": () => import("@/app/api/agent/check-taste/route"),
  "/api/agent/design-brief": () => import("@/app/api/agent/design-brief/route"),
  "/api/agent/submit-design": () => import("@/app/api/agent/submit-design/route"),
  "/api/agent/references": () => import("@/app/api/agent/references/route"),
  "/api/agent/critique-design": () => import("@/app/api/agent/critique-design/route"),
  "/api/agent/request-design": () => import("@/app/api/agent/request-design/route"),
  "/api/agent/visual-review": () => import("@/app/api/agent/visual-review/route"),
  "/api/agent/repo-index": () => import("@/app/api/agent/repo-index/route"),
  "/api/agent/repo-file": () => import("@/app/api/agent/repo-file/route"),
  "/api/agent/workspace": () => import("@/app/api/agent/workspace/route"),
  "/api/embed/session": () => import("@/app/api/embed/session/route"),
};

/**
 * Invokes Studio OS `/api/agent/*` Next.js App Router handlers directly in-process
 * without making an outbound network `fetch()` (zero SSRF / bearer-token leak surface).
 */
export async function dispatchStudioAgentRoute(
  canonicalOrigin: string,
  path: string,
  init: StudioOsMcpDispatchInit,
  sourceRequest?: Request,
  preAuthContext?: InProcessPreAuthContext,
): Promise<Response> {
  const baseOrigin = new URL(canonicalOrigin).origin;
  const targetUrl = new URL(path, baseOrigin);
  if (
    targetUrl.origin !== baseOrigin ||
    (!targetUrl.pathname.startsWith("/api/agent/") &&
      targetUrl.pathname !== "/api/embed/session")
  ) {
    return NextResponse.json({ error: "Forbidden MCP dispatch target" }, { status: 403 });
  }

  const headers = new Headers(init.headers);
  if (sourceRequest) {
    for (const ipHeader of ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"]) {
      const val = sourceRequest.headers.get(ipHeader);
      if (val && !headers.has(ipHeader)) {
        headers.set(ipHeader, val);
      }
    }
  }

  const effectiveSignal = init.signal ?? sourceRequest?.signal;
  if (effectiveSignal?.aborted) {
    return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
  }

  const method = init.method.toUpperCase();
  const nextReq = new NextRequest(targetUrl, {
    method,
    headers,
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    ...(method !== "GET" && method !== "HEAD" && init.body !== undefined ? { body: init.body } : {}),
  });

  if (preAuthContext) {
    attachInProcessPreAuthContext(nextReq, preAuthContext);
  }

  const staticLoader = STATIC_POST_ROUTES[targetUrl.pathname];
  if (staticLoader) {
    if (method !== "POST") {
      return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
    }
    const mod = await staticLoader();
    return await mod.POST(nextReq);
  }

  const runsMatch = /^\/api\/agent\/runs\/([^/]+)$/.exec(targetUrl.pathname);
  if (runsMatch) {
    let id: string;
    try {
      id = decodeURIComponent(runsMatch[1]!);
    } catch {
      return NextResponse.json({ error: "Invalid run id" }, { status: 400 });
    }
    const mod = await import("@/app/api/agent/runs/[id]/route");
    if (method === "GET") {
      return await mod.GET(nextReq, { params: Promise.resolve({ id }) });
    }
    if (method === "POST") {
      return await mod.POST(nextReq, { params: Promise.resolve({ id }) });
    }
    return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
  }

  return NextResponse.json({ error: `Unknown agent route: ${targetUrl.pathname}` }, { status: 404 });
}

export function createInProcessMcpDispatch(
  canonicalOrigin: string,
  sourceRequest?: Request,
  preAuthContext?: InProcessPreAuthContext,
): StudioOsMcpDispatch {
  return (path, init) =>
    dispatchStudioAgentRoute(canonicalOrigin, path, init, sourceRequest, preAuthContext);
}
