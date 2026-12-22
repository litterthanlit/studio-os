// lib/agent/agent-repo-context.ts
// Shared helpers for exposing linked repository component catalogs, routes, tokens,
// and read-only source files to MCP agents (`get_design_brief`, `get_repo_index`, `get_repo_file`).

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AgentRepoSnapshotRow } from "@/lib/agent/convex-agent-client";
import { getConvexClient } from "@/lib/convex/server";
import {
  getGithubAuthMode,
  mintReadOnlyInstallationToken,
  type StoredGithubInstallation,
} from "@/lib/repo/github-app";
import { INSTALLATION_BLOCK_MESSAGE, installationBlock } from "@/lib/repo/installation-access";
import {
  countComponentSources,
  filesReadText,
  normalizeRootPath,
  type LinkedRepoInfo,
  type RepoComponentSummary,
} from "@/lib/repo/repo-types";

export type IndexedComponentWithGroup = {
  name: string;
  importPath: string;
  filePath: string;
  group: string;
  world?: string;
  props?: string[];
  source?: RepoComponentSummary["source"];
};

export type RepoGroupSummary = {
  group: string;
  world?: string;
  count: number;
};

export function classifyRepoComponentGroup(
  filePath: string,
  rootPath?: string | null,
): { group: string; world?: string } {
  const normRoot = normalizeRootPath(rootPath);
  let rel = filePath.replace(/^\/+/, "");
  if (normRoot && rel.startsWith(`${normRoot}/`)) {
    rel = rel.slice(normRoot.length + 1);
  }
  if (rel.startsWith("src/")) {
    rel = rel.slice(4);
  }

  const worldMatch = rel.match(/^worlds\/([^/]+)\//i);
  if (worldMatch) {
    const world = worldMatch[1]!.toLowerCase();
    return { group: `worlds/${world}`, world };
  }

  const compSubdirMatch = rel.match(/^components\/([^/]+)\/[^/]+/i);
  if (compSubdirMatch) {
    return { group: `components/${compSubdirMatch[1]!}` };
  }

  if (/^components\//i.test(rel)) return { group: "components" };
  if (/^ui\//i.test(rel)) return { group: "ui" };
  if (/^primitives\//i.test(rel)) return { group: "primitives" };

  const first = rel.split("/")[0];
  return { group: first || "root" };
}

export function buildRepoUnindexedWarning(
  linkedRepo: Pick<LinkedRepoInfo, "fullName" | "rootPath"> | null | undefined,
  routeCount: number,
  componentCount: number,
): string | null {
  if (!linkedRepo?.fullName) return null;
  if (routeCount > 0 || componentCount > 0) return null;
  const rootHint = linkedRepo.rootPath
    ? ` (rootPath: "${linkedRepo.rootPath}")`
    : linkedRepo.rootPath === ""
      ? ' (rootPath: "" — repo root)'
      : " (no rootPath set — if the web app lives in a subfolder like gallery/ or apps/web/, re-sync to detect it)";
  return `Linked repository ${linkedRepo.fullName} currently has 0 routes and 0 components indexed${rootHint}. Re-sync the project in Studio OS so components, routes, and design tokens are indexed; do not assume the repository is empty.`;
}

/** What an agent may rely on in the component list, in one line. */
export function describeComponentSources(
  components: ReadonlyArray<Pick<RepoComponentSummary, "source">>,
  summary: unknown,
): string | null {
  if (components.length === 0) return null;
  const { read, inferred, unknown } = countComponentSources(components);
  const files = filesReadText(summary);
  return [
    ...(files ? [`${files}.`] : []),
    ...(unknown > 0
      ? ["This sync did not record which files were read, so any component name may be a guess from a file name. Re-sync the project to see which."]
      : [`Component names read from source: ${read}.`]),
    ...(inferred > 0
      ? [`Guessed from file names: ${inferred} (source: "inferred"). Open the file with get_repo_file before using a guessed name.`]
      : []),
  ].join(" ");
}

export function summarizeComponentGroups(
  components: IndexedComponentWithGroup[],
): RepoGroupSummary[] {
  const map = new Map<string, RepoGroupSummary>();
  for (const c of components) {
    const existing = map.get(c.group);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(c.group, {
        group: c.group,
        ...(c.world ? { world: c.world } : {}),
        count: 1,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
}

export function buildAgentRepoIndexPayload(input: {
  projectId: string;
  snapshot: AgentRepoSnapshotRow;
  linkedRepoFallback?: LinkedRepoInfo | null;
  query?: string;
  group?: string;
  limit?: number;
  treePaths?: string[] | null;
  treeRef?: string | null;
}) {
  const linkedRepo = input.snapshot?.linkedRepo ?? input.linkedRepoFallback ?? null;
  const rootPath = linkedRepo?.rootPath ?? null;
  const ref = input.snapshot?.ref ?? linkedRepo?.lastSyncedRef ?? linkedRepo?.defaultBranch ?? null;
  const queryLower = input.query?.trim().toLowerCase() ?? "";
  const groupLower = input.group?.trim().toLowerCase() ?? "";
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 80)));

  const rawComponents = Array.isArray(input.snapshot?.components) ? input.snapshot.components : [];
  const allComponents: IndexedComponentWithGroup[] = rawComponents
    .filter(
      (c): c is RepoComponentSummary =>
        Boolean(c && typeof c.name === "string" && typeof c.filePath === "string"),
    )
    .map((c) => {
      const classified = classifyRepoComponentGroup(c.filePath, rootPath);
      return {
        name: c.name,
        importPath: c.importPath,
        filePath: c.filePath,
        group: classified.group,
        ...(classified.world ? { world: classified.world } : {}),
        ...(Array.isArray(c.props) && c.props.length > 0 ? { props: c.props } : {}),
        ...(c.source ? { source: c.source } : {}),
      };
    });

  const groups = summarizeComponentGroups(allComponents);

  const filteredComponents = allComponents
    .filter((c) => {
      if (groupLower) {
        const matchesGroup =
          c.group.toLowerCase() === groupLower ||
          (c.world && c.world.toLowerCase() === groupLower) ||
          c.group.toLowerCase().includes(groupLower);
        if (!matchesGroup) return false;
      }
      if (queryLower) {
        const haystack = `${c.name} ${c.filePath} ${c.importPath} ${c.group} ${c.world ?? ""}`.toLowerCase();
        if (!haystack.includes(queryLower)) return false;
      }
      return true;
    })
    .slice(0, limit);

  const rawRoutes = Array.isArray(input.snapshot?.routes) ? input.snapshot.routes : [];
  const filteredRoutes = rawRoutes
    .filter((r) => {
      if (!queryLower) return true;
      return `${r.path} ${r.filePath} ${r.kind}`.toLowerCase().includes(queryLower);
    })
    .slice(0, limit);

  const fonts = Array.isArray(input.snapshot?.fonts) ? input.snapshot.fonts : [];
  const extractedVarsObj =
    input.snapshot?.extractedCssVars && typeof input.snapshot.extractedCssVars === "object"
      ? (input.snapshot.extractedCssVars as { light?: Record<string, string>; dark?: Record<string, string> })
      : null;
  const lightVarKeys = extractedVarsObj?.light ? Object.keys(extractedVarsObj.light) : [];
  const darkVarKeys = extractedVarsObj?.dark ? Object.keys(extractedVarsObj.dark) : [];

  const warning = buildRepoUnindexedWarning(linkedRepo, rawRoutes.length, allComponents.length);
  const componentNote = describeComponentSources(allComponents, input.snapshot?.summary);

  let treeMatches: string[] | undefined;
  if (Array.isArray(input.treePaths)) {
    const matched = input.treePaths.filter((p) => {
      const lower = p.toLowerCase();
      if (groupLower && !lower.includes(groupLower)) return false;
      if (queryLower && !lower.includes(queryLower)) return false;
      return true;
    });
    treeMatches = matched.slice(0, limit);
  }

  return {
    projectId: input.projectId,
    linkedRepo: linkedRepo
      ? {
          source: linkedRepo.source,
          fullName: linkedRepo.fullName,
          defaultBranch: linkedRepo.defaultBranch ?? null,
          rootPath: linkedRepo.rootPath ?? null,
          lastSyncedRef: linkedRepo.lastSyncedRef ?? null,
          lastAnalyzedAt: linkedRepo.lastAnalyzedAt ?? null,
        }
      : null,
    ref: input.treeRef ?? ref,
    framework: input.snapshot?.framework ?? null,
    tailwindVersion: input.snapshot?.tailwindVersion ?? null,
    ...(warning ? { warning } : {}),
    ...(componentNote ? { componentNote } : {}),
    counts: {
      components: allComponents.length,
      routes: rawRoutes.length,
      fonts: fonts.length,
      lightCssVars: lightVarKeys.length,
      darkCssVars: darkVarKeys.length,
    },
    groups,
    fonts,
    routes: filteredRoutes,
    components: filteredComponents,
    cssVars: {
      light: extractedVarsObj?.light ?? {},
      dark: extractedVarsObj?.dark ?? {},
    },
    ...(treeMatches !== undefined ? { treeMatches, treeTotalCount: input.treePaths?.length ?? 0 } : {}),
  };
}

/**
 * Resolves a read-only GitHub App installation token for a project's linked repository
 * after verifying the project owner may still read that installation.
 * Returns `null` for public GitHub repositories without an `installationId`.
 */
export async function resolveReadOnlyRepoTokenForProject(input: {
  ownerId?: string | null;
  installationId?: number | null;
}): Promise<string | null> {
  if (!input.installationId) return null;

  if (getGithubAuthMode() === "none") {
    throw new Error("GITHUB_APP_NOT_CONFIGURED");
  }
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const client = getConvexClient();
  if (!serviceSecret || !client || !input.ownerId) {
    throw new Error("GITHUB_INSTALLATION_UNAVAILABLE");
  }

  const installations = (await client.query(api.githubRepos.listInstallationsForServer, {
    serviceSecret,
    userId: input.ownerId as Id<"users">,
  })) as StoredGithubInstallation[];

  const owned = installations.find((row) => row.installationId === input.installationId);
  if (!owned) {
    throw new Error("GITHUB_INSTALLATION_NOT_FOUND");
  }
  const block = installationBlock(owned);
  if (block) {
    throw new Error(`GITHUB_INSTALLATION_${block.toUpperCase()}: ${INSTALLATION_BLOCK_MESSAGE[block]}`);
  }

  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  return token;
}
