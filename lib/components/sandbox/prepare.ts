import { createHash, randomUUID } from "node:crypto";
import { NextResponse, after } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AgentRepoSnapshotRow } from "@/lib/agent/convex-agent-client";
import { resolveReadOnlyRepoTokenForProject } from "@/lib/agent/agent-repo-context";
import {
  getConvexClient,
  getConvexInternalApiSecret,
} from "@/lib/convex/server";
import type { PreparationPhase } from "../component-preparation-client";
import {
  buildHostedComponent,
  target,
  unpackPrepared,
  type BuiltComponent,
} from "./build";
import { withPreviewSandbox } from "./transport";

// A deployment must opt in to metered VM starts. Never run imported code on
// the Vercel function as a fallback if the isolated service isn't configured.
export function needsHostedWorkspace() {
  return (
    process.env.VERCEL === "1" || Boolean(process.env.STUDIO_COMPONENT_SANDBOX)
  );
}

const permanent: Record<string, string> = {
  REVISION_UNAVAILABLE:
    "The linked revision is unavailable. Re-sync this repository to pin a commit.",
  PREPARATION_LINK_CHANGED:
    "The linked repository changed. Reopen the component from the current revision.",
  INVALID_ARCHIVE:
    "The linked revision does not have a supported source archive.",
  INVALID_COMPONENT: "Choose a component from the project's linked package.",
  WORKSPACE_UNSUPPORTED:
    "This component needs a supported React export and a compatible npm or pnpm lockfile.",
  PACKAGE_UNSUPPORTED: "The locked dependencies could not be installed safely.",
  INTEGRITY_MISMATCH:
    "Downloaded package content did not match the repository lockfile.",
  PREVIEW_FAILED: "The isolated build could not compile this component.",
  RESULT_TOO_LARGE:
    "This source, dependency set or preview exceeds the supported size.",
  INVALID_RESULT:
    "The preview did not match its pinned source and dependency plan.",
};
const transient: Record<string, string> = {
  PREPARATION_BUSY:
    "Another preview is still being prepared. Try again shortly.",
  PREPARATION_LIMIT:
    "The hourly preview start limit was reached. Try again later.",
  PREPARATION_EXPIRED:
    "Preparation timed out. Retry to start a new isolated build.",
  NOT_CONFIGURED:
    "The hosted component builder needs to be enabled by the Studio administrator.",
  GITHUB_UNAVAILABLE:
    "Check that Studio still has read access to this repository.",
  ARCHIVE_UNAVAILABLE: "GitHub could not deliver this revision. Try again.",
  PACKAGE_UNAVAILABLE: "A required dependency is temporarily unavailable.",
  SANDBOX_UNAVAILABLE: "The isolated builder is temporarily unavailable.",
  SANDBOX_TOOLCHAIN_FAILED: "The isolated builder could not install its tools.",
  SANDBOX_IO_FAILED: "Transfer to the isolated builder failed.",
  SANDBOX_WORKER_FAILED:
    "The isolated builder stopped before completing the preview.",
  SANDBOX_ISOLATION_FAILED:
    "The builder could not confirm network isolation. Preparation stopped.",
};
function blocked(
  reason: string,
  retryable: boolean,
  status = retryable ? 503 : 422,
) {
  const messages = retryable ? transient : permanent;
  const error = Object.hasOwn(messages, reason)
    ? messages[reason]
    : "Component preparation is unavailable. Try again.";
  return NextResponse.json(
    {
      ok: false,
      code: "COMPONENT_PREPARATION_BLOCKED",
      reason,
      error,
      retryable,
    },
    { status },
  );
}
type PinnedIdentity = {
  repoKey: string;
  baseSha: string;
  rootPath: string;
  installationId: number | null;
};

function pending(phase: PreparationPhase, identity: PinnedIdentity) {
  return NextResponse.json(
    {
      ok: false,
      code: "COMPONENT_PREPARING",
      ...identity,
      phase,
      retryAfterMs: 5000,
      statusAction: "preparation_status",
    },
    {
      status: 202,
      headers: { "Cache-Control": "no-store", "Retry-After": "5" },
    },
  );
}

type Request = {
  snapshot: AgentRepoSnapshotRow;
  projectId: Id<"projects">;
  actingUserId?: string | null;
  body: {
    repoKey?: unknown;
    baseSha?: unknown;
    modulePath?: unknown;
    exportName?: unknown;
    packageRoot?: unknown;
    rootPath?: unknown;
    installationId?: unknown;
    retryPreparation?: unknown;
  };
};
const services = {
  client: getConvexClient,
  secret: getConvexInternalApiSecret,
  token: resolveReadOnlyRepoTokenForProject,
  schedule: (work: () => Promise<void>) => after(work),
  build: buildHostedComponent,
  withSandbox: withPreviewSandbox,
};

function validateHostedTarget({ snapshot, projectId, actingUserId, body }: Request) {
  const linked = snapshot?.linkedRepo;
  if (
    !actingUserId ||
    actingUserId !== snapshot?.ownerId ||
    snapshot.projectId !== projectId ||
    linked?.source !== "github"
  ) {
    return { ok: false as const, response: blocked("PREPARATION_LINK_CHANGED", false, 403) };
  }

  const rootPath = linked.rootPath ?? "";
  if (!linked.lastSyncedRef?.match(/^[0-9a-f]{40}$/)) {
    return { ok: false as const, response: blocked("REVISION_UNAVAILABLE", false) };
  }
  const parsed = target.safeParse({
    repoKey: linked.fullName,
    baseSha: linked.lastSyncedRef,
    packageRoot: rootPath,
    modulePath: body.modulePath,
    exportName: body.exportName,
  });
  if (
    !parsed.success ||
    (rootPath && !parsed.data.modulePath.startsWith(rootPath + "/"))
  ) {
    return { ok: false as const, response: blocked("INVALID_COMPONENT", false) };
  }
  const input = parsed.data;
  const reqRoot =
    typeof body.packageRoot === "string"
      ? body.packageRoot.trim().replace(/^\/+|\/+$/g, "")
      : undefined;
  const normalizedReqRoot = reqRoot === "." ? "" : reqRoot;
  const expectedInstallationId = linked.installationId ?? null;
  if (
    (body.repoKey !== undefined && body.repoKey !== input.repoKey) ||
    (body.baseSha !== undefined &&
      body.baseSha !== "HEAD" &&
      (typeof body.baseSha !== "string" ||
        !/^[0-9a-f]{40}$/.test(body.baseSha) ||
        body.baseSha !== input.baseSha)) ||
    (body.rootPath !== undefined && body.rootPath !== rootPath) ||
    (body.installationId !== undefined && body.installationId !== expectedInstallationId) ||
    (normalizedReqRoot !== undefined &&
      rootPath &&
      normalizedReqRoot !== rootPath) ||
    (normalizedReqRoot !== undefined &&
      !rootPath &&
      normalizedReqRoot.length > 0 &&
      !input.modulePath.startsWith(normalizedReqRoot + "/"))
  ) {
    return { ok: false as const, response: blocked("PREPARATION_LINK_CHANGED", false, 409) };
  }

  // An immutable commit pins the lockfile. Store its digest alongside the
  // result and check it on every read. No user props, files or host paths
  // participate in the sandbox build or the cache identity.
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        "component-preview-v2",
        process.env.VERCEL_GIT_COMMIT_SHA ?? "",
        actingUserId,
        projectId,
        linked.installationId ?? null,
        input,
      ]),
    )
    .digest("hex");

  const pinnedIdentity: PinnedIdentity = {
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    rootPath,
    installationId: expectedInstallationId,
  };

  return {
    ok: true as const,
    input,
    linked,
    rootPath,
    pinnedIdentity,
    key,
    ownerId: actingUserId as Id<"users">,
  };
}

/**
 * Read-only hosted preparation status query. Uses the exact same authorization
 * and artifact identity check as `prepareComponent`, and NEVER claims a lease
 * or starts external sandbox work.
 */
export async function getComponentPreparationStatus(
  req: Request,
  deps = services,
): Promise<NextResponse> {
  const validated = validateHostedTarget(req);
  if (!validated.ok) return validated.response;
  const { input, linked, rootPath, pinnedIdentity, key, ownerId } = validated;

  const client = deps.client(),
    serviceSecret = deps.secret();
  if (
    !client ||
    !serviceSecret ||
    process.env.STUDIO_COMPONENT_SANDBOX !== "vercel"
  ) {
    return blocked("NOT_CONFIGURED", true);
  }

  const readIdentity = {
    serviceSecret,
    projectId: req.projectId,
    ownerId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    rootPath,
    key,
    ...(linked.installationId != null
      ? { installationId: linked.installationId }
      : {}),
  };

  try {
    const current = await client.query(api.componentPreparations.status, readIdentity);
    if (current.status === "idle") {
      return NextResponse.json(
        { ok: true, status: "idle", ...pinnedIdentity },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (current.status === "pending") {
      return NextResponse.json(
        {
          ok: true,
          status: "pending",
          code: "COMPONENT_PREPARING",
          ...pinnedIdentity,
          phase: current.phase,
          retryAfterMs: 5000,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (current.status === "blocked") {
      return blocked(current.code, current.retryable);
    }
    const unpacked = unpackPrepared(input, current);
    if (req.body.packageRoot && req.body.packageRoot !== (unpacked.packageRoot || ".")) {
      return blocked("PREPARATION_LINK_CHANGED", false, 409);
    }
    return NextResponse.json(
      {
        ok: true,
        status: "ready",
        ...pinnedIdentity,
        lockSha256: unpacked.lockSha256,
        packageRoot: unpacked.packageRoot,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return blocked("SANDBOX_UNAVAILABLE", true);
  }
}

export async function prepareComponent(
  req: Request,
  deps = services,
): Promise<NextResponse | BuiltComponent> {
  const validated = validateHostedTarget(req);
  if (!validated.ok) return validated.response;
  const { input, linked, rootPath, pinnedIdentity, key, ownerId } = validated;
  const { projectId, actingUserId, body } = req;

  const client = deps.client(),
    serviceSecret = deps.secret();
  if (
    !client ||
    !serviceSecret ||
    process.env.STUDIO_COMPONENT_SANDBOX !== "vercel"
  )
    return blocked("NOT_CONFIGURED", true);

  const identity = {
    serviceSecret,
    projectId,
    ownerId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    rootPath,
    key,
    lease: randomUUID(),
    ...(linked.installationId != null
      ? { installationId: linked.installationId }
      : {}),
  };
  const endpoints = api.componentPreparations;
  try {
    const claim = await client.mutation(endpoints.claim, {
      ...identity,
      retry: body.retryPreparation === true,
    });
    if (claim.status === "pending") return pending(claim.phase, pinnedIdentity);
    if (claim.status === "blocked") return blocked(claim.code, claim.retryable);
    if (claim.status === "ready") {
      const result = unpackPrepared(input, claim);
      if (body.packageRoot && body.packageRoot !== (result.packageRoot || "."))
        return blocked("PREPARATION_LINK_CHANGED", false, 409);
      return result;
    }
    const work = async () => {
      try {
        const token = await deps
          .token({
            ownerId: actingUserId!,
            installationId: linked.installationId,
          })
          .catch(() => {
            throw new Error("GITHUB_UNAVAILABLE");
          });
        const data = await deps.build(input, token, {
          request: fetch,
          withSandbox: deps.withSandbox,
          progress: async (phase) => {
            const current = await client.mutation(endpoints.update, {
              ...identity,
              result: { status: "pending", phase },
            });
            if (!current) throw new Error("PREPARATION_LINK_CHANGED");
          },
        });
        await client.mutation(endpoints.update, {
          ...identity,
          result: { status: "ready", ...data },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        const fatal = Object.hasOwn(permanent, reason);
        const code =
          fatal || Object.hasOwn(transient, reason)
            ? reason
            : "SANDBOX_UNAVAILABLE";
        // Losing the lease or a transient Convex outage must never expose
        // provider responses, signed archive URLs or any repository contents.
        await client
          .mutation(endpoints.update, {
            ...identity,
            result: { status: "blocked", code, retryable: !fatal },
          })
          .catch(() => false);
      }
    };
    try {
      deps.schedule(work);
    } catch {
      await client.mutation(endpoints.update, {
        ...identity,
        result: { status: "blocked", code: "SANDBOX_UNAVAILABLE", retryable: true },
      });
      return blocked("SANDBOX_UNAVAILABLE", true);
    }
    return pending("fetching", pinnedIdentity);
  } catch {
    return blocked("SANDBOX_UNAVAILABLE", true);
  }
}
