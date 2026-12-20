import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { componentResult, type ComponentResult } from "./mcp-component-result";
import { preparationDelay, preparationPhase } from "@/lib/components/component-preparation-client";
import {
  MAX_AGENT_DIRECTION_LABEL_CHARS,
  MAX_AGENT_DIRECTION_NOTE_CHARS,
  MAX_AGENT_DIRECTION_PROMPT_CHARS,
  MAX_BRAINSTORM_OPTIONS,
  MAX_DIRECTION_ARTIFACTS,
  MAX_DIRECTION_LINKED_IDS,
  MAX_DIRECTION_QUESTION_CHARS,
  MAX_DIRECTION_QUESTIONS,
  MAX_DIRECTION_UNDERSTANDING_CHARS,
  MAX_OPTION_SUMMARY_CHARS,
  MAX_OPTION_TITLE_CHARS,
} from "@/lib/canvas/agent-direction";
import { authoringSubsetText } from "@/lib/import/authoring-subset";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import {
  buildProjectGalleryResult,
  buildOpenCanvasResult,
  buildPresentVisualOptionsMcpResult,
  registerStudioOsMcpAppTools,
  STUDIO_CANVAS_OPEN_UI_META,
  STUDIO_CANVAS_UI_META,
  type OpenCanvasProjectSummary,
} from "@/lib/agent/mcp-app-tools";

export type McpToolExtra = {
  authInfo?: AuthInfo;
};

export type StudioOsMcpContext = {
  apiBase: string;
  headers: Record<string, string>;
  defaultProjectId?: string;
  dispatch?: (
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => Promise<Response>;
};

export const STUDIO_OS_MCP_INSTRUCTIONS = [
  "Studio OS is a shared web-native design canvas for co-editing with the designer.",
  "Follow this workflow:",
  "For real components, use list_component_decisions to continue a saved edit in a fresh chat. Resume with open_component(projectId, decisionId). If multiple decisions match, confirm the component, context and revision with the user. For a new component, get_repo_index then open_component with the modulePath, exportName and user intent. Share the returned resumeUrl if inline UI is unavailable. Use save_experiment only with current binding IDs, revision and inventoryHash. On conflict reopen and compare before saving. Saving never approves or runs a job.",
  "When the user asks to browse, use open_canvas(mode: 'gallery'). Use create_project only on explicit request and reuse its requestId for retries. Share canvasUrl when the host cannot show the interactive canvas.",
  "1. Start in one call: call get_workspace_context (omit projectId if your token is bound, or pass repo/rootPath; call list_projects if you need to pick among projects). It returns the matched project, canvas summary, open directions, frozen approvals, selection, comments, and compiled design brief with zero model calls. Call open_canvas at any time to open the interactive canvas (or get a deep-linked canvasUrl with itemId/nodeId/directionId).",
  "2. Visual references & directions: when the project has references, call get_references to inspect the actual pixels, weights, roles, and annotations before designing. Use get_directions for filtered threads or fresh approval state, and update_direction (in_progress -> options_ready / done with reply or agentNote and optional resolveComments: true) as you work.",
  "3. Visual brainstorming: after reading workspace context, references, and any sketches (get_render with sketchId), call present_visual_options to place 2-4 taste-calibrated visual options side-by-side on the canvas. Immediately open (when an open/browser tool is available) and print the returned canvasUrl (&direction=...) so the designer can compare, pick, or sketch over.",
  "4. Author, generate, or edit designs: submit complete IR v7 DesignNode screens with submit_design (or import_html for HTML/CSS), generate async screens with generate_screen + get_run(waitSeconds: 20), make single-node edits with patch_node (supports breakpoint: \"mobile\", null clears, hidden), and batch multi-node/structural/code/reference edits with write_canvas(atomic: true). Inspect 1-32 layers at once with get_node(nodeIds, maxDepth) or read live previews with get_code.",
  "5. Inspect & check taste: inspect visually with get_render (overlays redline sketches; supports sketchId or region) and verify taste rules with check_taste (re-checking with previousIssueIds until clean).",
  "6. Linked repository source: call get_repo_index (filterable by query/group, optional includeTree: true) and get_repo_file to inspect exact components, routes, and CSS tokens at Studio OS's synced commit (lastSyncedRef) instead of guessing from a local working tree.",
  "A pick is only a selection. Use get_directions for the current approval and notes. Request its frozen target with get_screen_design(approvalId, approvalHash). If unavailable, stop and ask the builder to grant this connection access. Never substitute a live artboard. Record acknowledged using update_direction. After implementing, ask the builder to upload the running result. Refresh get_directions and use that approval’s pendingImplementationCaptureId as implementationCaptureId for the implemented event. Never guess IDs. Call review_implementation with approvalId, approvalHash and implementationCaptureId. Only a passing approval review verifies the visual result.",
  "7. Code handoff & co-editing: export React + Tailwind TSX via get_screen_design(format: \"tsx\", nodeIds: true), read live designer selection with get_selection, and pull designer canvas edits back into code with get_canvas_changes. Advanced/compatibility tools (critique_design, generate_screen_set, single-op canvas wrappers, and legacy endpoints) are available by connecting to /api/mcp?tools=full.",
].join("\n");

export type McpToolProfile = "compact" | "full";

export const DEFAULT_MCP_TOOL_PROFILE: McpToolProfile = "compact";

export function parseMcpToolProfile(raw: string | null | undefined): McpToolProfile {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "full" || normalized === "all" || normalized === "compat") {
    return "full";
  }
  return "compact";
}

export function mcpToolProfileFromRequest(req: Request): McpToolProfile {
  try {
    const url = new URL(req.url);
    const param = url.searchParams.get("tools") ?? url.searchParams.get("profile");
    if (param) return parseMcpToolProfile(param);
  } catch {
    // Ignore malformed URLs and fall back to header/default
  }
  return parseMcpToolProfile(req.headers.get("x-studio-os-tools"));
}

export const COMPACT_MCP_MODEL_TOOLS: ReadonlySet<string> = new Set([
  "list_projects",
  "create_project",
  "get_workspace_context",
  "get_canvas",
  "get_node",
  "get_code",
  "get_selection",
  "select_on_canvas",
  "get_canvas_changes",
  "get_references",
  "get_repo_index",
  "get_repo_file",
  "open_canvas",
  "present_visual_options",
  "get_directions",
  "update_direction",
  "write_canvas",
  "patch_node",
  "submit_design",
  "import_html",
  "generate_screen",
  "get_run",
  "get_screen_design",
  "get_render",
  "check_taste",
  "review_implementation",
  "list_component_decisions",
  "open_component",
  "save_experiment",
]);

export const FULL_ONLY_MCP_MODEL_TOOLS: ReadonlySet<string> = new Set([
  "generate_screen_set",
  "insert_node",
  "delete_node",
  "move_node",
  "move_item",
  "add_code_item",
  "patch_code",
  "delete_item",
  "get_design_contract",
  "get_design_brief",
  "critique_design",
  "request_design",
  "submit_screenshot_for_review",
]);

export const MCP_TOOL_COUNTS_BY_PROFILE = {
  compact: {
    total: 32,
    modelFacing: 29,
    appOnly: 3,
  },
  full: {
    total: 45,
    modelFacing: 42,
    appOnly: 3,
  },
} as const;

export const MCP_TOOL_COUNTS = MCP_TOOL_COUNTS_BY_PROFILE.compact;

type JsonRecord = Record<string, unknown>;

function textResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string, extra?: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message, ...(extra ?? {}) }, null, 2),
      },
    ],
    isError: true as const,
  };
}

class StudioApiError extends Error {
  readonly extra?: Record<string, unknown>;
  constructor(message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "StudioApiError";
    this.extra = extra;
  }
}

async function callStudioApi<T>(
  context: StudioOsMcpContext,
  path: string,
  body: unknown,
): Promise<T> {
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...context.headers,
    },
    body: JSON.stringify(body),
  };
  const response = context.dispatch
    ? await context.dispatch(path, init)
    : await fetch(`${context.apiBase}${path}`, init);
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    const message = typeof data?.error === "string" ? data.error : `HTTP ${response.status}`;
    const record = data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
    const extra: Record<string, unknown> = {};
    if (record) {
      if (path === "/api/agent/components" && response.status === 409 &&
          /DECISION_REVISION_CONFLICT|INVENTORY_HASH_MISMATCH/.test(message)) {
        extra.code = "COMPONENT_EDIT_CONFLICT";
        extra.nextAction = "Reopen the decision by ID and compare the latest changes before saving again.";
      }
      if (path === "/api/agent/components" && record.code === "COMPONENT_PREPARATION_BLOCKED") {
        extra.code = record.code;
        if (typeof record.reason === "string") extra.reason = record.reason;
        extra.retryable = record.retryable === true;
        if (extra.retryable) {
          extra.nextAction = "Retry open_component once with the same arguments and retryPreparation set to true.";
        }
      }
      for (const key of ["details", "availableItems", "availableTopLevelNodes", "atomicAborted", "appliedBeforeAbort"]) {
        if (record[key] !== undefined) extra[key] = record[key];
      }
    }
    throw new StudioApiError(message, Object.keys(extra).length > 0 ? extra : undefined);
  }
  return data;
}

function resolveProjectId(
  context: StudioOsMcpContext,
  projectId?: string | null,
): string {
  const resolved = projectId?.trim() || context.defaultProjectId?.trim() || "";
  if (!resolved) {
    throw new Error("projectId is required (or bind the token to a project)");
  }
  return resolved;
}

function normalizeOpenCanvasProjects(raw: unknown): OpenCanvasProjectSummary[] {
  if (!Array.isArray(raw)) return [];
  const projects: OpenCanvasProjectSummary[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
    if (!id) continue;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : `Project ${id.slice(0, 8)}`;
    const slug =
      typeof rec.slug === "string" && rec.slug.trim() ? rec.slug.trim() : undefined;
    const updatedAt =
      typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
        ? rec.updatedAt
        : undefined;
    projects.push({
      id,
      name,
      ...(slug ? { slug } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    });
  }
  return projects;
}

function pickMostRecentlyUpdatedProject(
  projects: readonly OpenCanvasProjectSummary[],
): OpenCanvasProjectSummary | null {
  if (projects.length === 0) return null;
  let best = projects[0]!;
  let bestUpdatedAt =
    typeof best.updatedAt === "number" ? best.updatedAt : Number.NEGATIVE_INFINITY;
  for (let i = 1; i < projects.length; i += 1) {
    const candidate = projects[i]!;
    const candidateUpdatedAt =
      typeof candidate.updatedAt === "number"
        ? candidate.updatedAt
        : Number.NEGATIVE_INFINITY;
    if (candidateUpdatedAt > bestUpdatedAt) {
      best = candidate;
      bestUpdatedAt = candidateUpdatedAt;
    }
  }
  return best;
}

async function fetchOpenCanvasProjectsBestEffort(
  context: StudioOsMcpContext,
): Promise<OpenCanvasProjectSummary[] | undefined> {
  try {
    const projectsResponse = await callStudioApi<JsonRecord>(
      context,
      "/api/agent/projects",
      {},
    );
    if (!Array.isArray(projectsResponse.projects)) {
      return undefined;
    }
    return normalizeOpenCanvasProjects(projectsResponse.projects);
  } catch {
    return undefined;
  }
}

const approvalIdentity = {
  approvalId: z.string().trim().min(1).max(128),
  approvalHash: z.string().regex(/^[a-f0-9]{64}$/),
};

export const approvedTargetRequest = z.object({
  projectId: z.string().trim().min(1),
  ...approvalIdentity,
}).strict();

// Share validation with the HTTP endpoint. Only builders can create or replace approvals.
export const approvalProgressSchema = z.discriminatedUnion("event", [
  z.object({ ...approvalIdentity, event: z.literal("acknowledged") }).strict(),
  z.object({
    ...approvalIdentity,
    event: z.literal("implemented"),
    codeRevision: z.string().trim().min(1).max(256),
    implementationCaptureId: z.string().trim().min(1).max(128),
  }).strict(),
]);

export type ApprovalProgress = z.infer<typeof approvalProgressSchema>;

export function registerStudioOsMcpTools(
  server: McpServer,
  resolveContext: (extra: McpToolExtra) => StudioOsMcpContext,
  options?: { resourceOrigin?: string; profile?: McpToolProfile },
) {
  const includeFullTools = (options?.profile ?? DEFAULT_MCP_TOOL_PROFILE) === "full";
  const withContext = async <T>(
    extra: McpToolExtra,
    fn: (context: StudioOsMcpContext) => Promise<T>,
  ) => {
    try {
      const result = await fn(resolveContext(extra));
      return textResult(result);
    } catch (error) {
      return errorResult(
        error instanceof Error ? error.message : "Tool failed",
        error instanceof StudioApiError ? error.extra : undefined,
      );
    }
  };

  server.registerTool(
    "list_projects",
    {
      description:
        "List Convex projects for the authenticated user. Optionally pass repo (owner/repo or git remote URL) and rootPath to auto-match a linked project.",
      inputSchema: {
        repo: z
          .string()
          .optional()
          .describe(
            "Optional repository identifier (e.g. owner/repo or git remote URL) to match a linked Studio OS project.",
          ),
        rootPath: z
          .string()
          .optional()
          .describe(
            "Optional monorepo subfolder path (e.g. apps/web) to break ties when multiple projects link the same repo.",
          ),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const payload: JsonRecord = {};
        if (typeof args.repo === "string" && args.repo.trim()) {
          payload.repo = args.repo.trim();
        }
        if (typeof args.rootPath === "string" && args.rootPath.trim()) {
          payload.rootPath = args.rootPath.trim();
        }
        const res = await callStudioApi<{
          projects?: Array<
            JsonRecord & {
              id?: string;
              linkedRepo?: { fullName?: string } | null;
            }
          >;
          matchedProjectId?: string | null;
          matchedRepoKey?: string | null;
          note?: string;
        }>(context, "/api/agent/projects", payload);

        const formattedProjects = Array.isArray(res.projects)
          ? res.projects.map((p) => ({
              ...p,
              ...(p.linkedRepo?.fullName ? { linkedRepoName: p.linkedRepo.fullName } : {}),
            }))
          : [];

        return {
          projects: formattedProjects,
          matchedProjectId: res.matchedProjectId ?? null,
          matchedRepoKey: res.matchedRepoKey ?? null,
          ...(res.matchedProjectId
            ? {
                matchedProject:
                  formattedProjects.find((p) => p.id === res.matchedProjectId) ?? null,
              }
            : {}),
          ...(res.note ? { note: res.note } : {}),
        };
      }),
  );

  server.registerTool(
    "get_workspace_context",
    {
      description:
        "Single-call bootstrap for a project session. Pass projectId or repo (owner/repo or git remote URL, plus optional rootPath) to get the matched project, canvas summary, open directions with current approval IDs/hashes, and compiled design brief (zero model calls) in one round-trip.",
      inputSchema: {
        projectId: z.string().optional(),
        repo: z
          .string()
          .optional()
          .describe("Optional owner/repo or git remote URL to auto-match a linked project."),
        rootPath: z
          .string()
          .optional()
          .describe("Optional monorepo subfolder path to break ties when multiple projects link the same repo."),
        fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
        appScreen: z.boolean().optional(),
        directionStatus: z
          .enum(["open", "all", "pending", "in_progress", "options_ready", "picked", "done", "dismissed"])
          .optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) => {
        const scopedProjectId = args.projectId?.trim() || context.defaultProjectId?.trim() || undefined;
        return callStudioApi(context, "/api/agent/workspace", {
          ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
          ...(args.repo ? { repo: args.repo } : {}),
          ...(args.rootPath ? { rootPath: args.rootPath } : {}),
          ...(args.fidelityMode ? { fidelityMode: args.fidelityMode } : {}),
          ...(args.appScreen !== undefined ? { appScreen: args.appScreen } : {}),
          ...(args.directionStatus ? { directionStatus: args.directionStatus } : {}),
        });
      }),
  );

  server.registerTool(
    "get_canvas",
    {
      description:
        "Load a project canvas. Returns a compact summary plus the project's stored taste profile and design tokens by default. Set includeState true for the full canvas JSON.",
      inputSchema: {
        projectId: z.string().optional(),
        includeState: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
          action: "get",
          projectId: resolveProjectId(context, args.projectId),
          includeState: args.includeState === true,
        });
        if (args.includeState) return result;
        const { canvasState: _canvasState, ...rest } = result;
        return rest;
      }),
  );

  server.registerTool(
    "get_node",
    {
      description:
        "Read one DesignNode (nodeId) or up to 32 nodes in one call (nodeIds) from the canvas without loading the full tree. Pass maxDepth (e.g. 1) for shallow inspection with childCount summaries instead of full subtrees.",
      inputSchema: {
        projectId: z.string().optional(),
        itemId: z.string(),
        nodeId: z.string().optional(),
        nodeIds: z.array(z.string()).min(1).max(32).optional(),
        maxDepth: z.number().int().min(0).max(10).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) => {
        if (!args.nodeId && (!args.nodeIds || args.nodeIds.length === 0)) {
          throw new Error("Provide nodeId or nodeIds");
        }
        return callStudioApi(context, "/api/agent/canvas", {
          action: "get_node",
          projectId: resolveProjectId(context, args.projectId),
          itemId: args.itemId,
          ...(args.nodeId ? { nodeId: args.nodeId } : {}),
          ...(args.nodeIds ? { nodeIds: args.nodeIds } : {}),
          ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
        });
      }),
  );

  server.registerTool(
    "get_canvas_changes",
    {
      description:
        "What changed on the canvas since a revision you were given by get_canvas, get_screen_design or the last get_canvas_changes call: a short list of CSS-level changes, each with the item name, the node's name path, its node id in square brackets, and the text it had. Use it after the designer edits, to make the same change in code without re-reading the whole design. After your own write, keep passing the revision from your last read (the answer then includes your own change): a write is applied on top of the latest canvas, so its revision can already contain designer edits you have not seen. If exact is false, the comparison started from an older stored state.",
      inputSchema: {
        projectId: z.string().optional(),
        sinceRevision: z.number().int().nonnegative(),
        includeJson: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
          action: "changes",
          projectId: resolveProjectId(context, args.projectId),
          sinceRevision: args.sinceRevision,
        });
        if (args.includeJson) return result;
        const { changes: _changes, ...rest } = result;
        return rest;
      }),
  );

  server.registerTool(
    "get_screen_design",
    {
      description:
        "For a frozen approval, send approvalId and approvalHash from get_directions together. Only the builder-authorized connection receives the target PNG. Stop if unavailable. For a mutable artboard, send artboardId instead and optionally request DesignNode JSON, rendered HTML or React + Tailwind TSX. Set nodeIds true for data-node-id attributes. Use the artboard revision with get_canvas_changes.",
      inputSchema: {
        projectId: z.string().optional(),
        approvalId: approvalIdentity.approvalId.optional(),
        approvalHash: approvalIdentity.approvalHash.optional(),
        artboardId: z.string().trim().min(1).optional(),
        format: z.enum(["designnode", "html", "tsx"]).optional(),
        nodeIds: z.boolean().optional(),
      },
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const projectId = resolveProjectId(context, args.projectId);
        if (args.approvalId === undefined && args.approvalHash === undefined) {
          if (!args.artboardId) return errorResult("Provide artboardId or the exact approvalId and approvalHash.");
          return textResult(await callStudioApi(context, "/api/agent/screen-design", { ...args, projectId }));
        }
        const target = approvedTargetRequest.safeParse({ ...args, projectId });
        if (!target.success) return errorResult("Send approvalId and approvalHash together without artboard inputs.");
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/screen-design", target.data);
        if (
          result.projectId !== projectId || result.approvalId !== args.approvalId ||
          result.approvalHash !== args.approvalHash || typeof result.imageBase64 !== "string" ||
          !result.imageBase64 || !result.metadata
        ) return errorResult("The approved target could not be confirmed.");
        return {
          content: [
            { type: "image" as const, data: result.imageBase64, mimeType: "image/png" as const },
            { type: "text" as const, text: JSON.stringify({ ...target.data, metadata: result.metadata }) },
          ],
        };
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Tool failed");
      }
    },
  );

  server.registerTool(
    "get_render",
    {
      description:
        "Render an artboard, frame, sketch, or arbitrary canvas region as a PNG image so you can visually inspect your work and designer redlines. Automatically overlays visible redline sketches on artboards (set includeSketches: false to hide them). Pass sketchId or region to inspect freehand sketches, redlined references/previews, and spatial Eyes context (references, comments, taste summary). Omit artboardId/itemId/sketchId/region to render the first artboard on the canvas. Pass nodeId to crop to one section or element. Also returns a canvasUrl deep link the designer can open.",
      inputSchema: {
        projectId: z.string().optional(),
        artboardId: z.string().optional(),
        itemId: z.string().optional(),
        nodeId: z.string().optional(),
        width: z.number().int().min(320).max(2560).optional(),
        sketchId: z.string().optional(),
        region: z
          .object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          })
          .optional(),
        includeSketches: z.boolean().optional(),
        includeEyesContext: z.boolean().optional(),
      },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const result = await callStudioApi<{
          imageBase64: string;
          mimeType?: string;
          [key: string]: unknown;
        }>(context, "/api/agent/render", {
          projectId: resolveProjectId(context, args.projectId),
          artboardId: args.artboardId,
          itemId: args.itemId,
          nodeId: args.nodeId,
          width: args.width,
          sketchId: args.sketchId,
          region: args.region,
          includeSketches: args.includeSketches,
          includeEyesContext: args.includeEyesContext,
        });
        const { imageBase64, ...meta } = result;
        return {
          content: [
            { type: "image" as const, data: imageBase64, mimeType: "image/png" as const },
            { type: "text" as const, text: JSON.stringify(meta, null, 2) },
          ],
        };
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Tool failed");
      }
    },
  );

  server.registerTool(
    "generate_screen",
    {
      description:
        "Generate a taste-calibrated screen from project context (stored taste profile, tokens and references) and write it to the canvas. Returns { runId, status: \"queued\" } immediately; poll get_run until status is complete or failed.",
      inputSchema: {
        projectId: z.string().optional(),
        prompt: z.string(),
        breakpoint: z.enum(["desktop", "mobile"]).optional(),
        name: z.string().optional(),
        fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
      },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/generate-screen", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
          async: true,
        }),
      ),
  );

  if (includeFullTools) {
    server.registerTool(
      "generate_screen_set",
      {
        description:
          "Plan and generate multiple app screens (settings, billing, etc.) with shared shell context. Returns { runId, status: \"queued\" } immediately; poll get_run until status is complete, partial (missingScreenIds lists what did not land) or failed.",
        inputSchema: {
          projectId: z.string().optional(),
          prompt: z.string(),
          breakpoint: z.enum(["desktop", "mobile"]).optional(),
          fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
        },
        _meta: STUDIO_CANVAS_UI_META,
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/generate-screen-set", {
            ...args,
            projectId: resolveProjectId(context, args.projectId),
            async: true,
          }),
        ),
    );
  }

  server.registerTool(
    "get_run",
    {
      description:
        "Poll an async generation run from generate_screen / generate_screen_set. Pass waitSeconds (e.g. 20) to long-poll server-side until complete/partial/failed instead of polling every turn. status: queued | running | complete | partial | failed. progress lists steps; result holds the artboard ids and summary when done.",
      inputSchema: {
        runId: z.string(),
        projectId: z.string().optional(),
        waitSeconds: z
          .number()
          .min(0)
          .max(25)
          .optional()
          .describe("Optional seconds (0-25) to wait server-side for the run to finish before returning."),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) => {
        const scopedProjectId =
          args.projectId?.trim() || context.defaultProjectId?.trim() || "";
        const params = new URLSearchParams();
        if (scopedProjectId) params.set("projectId", scopedProjectId);
        if (args.waitSeconds !== undefined) params.set("waitSeconds", String(args.waitSeconds));
        const query = params.size > 0 ? `?${params.toString()}` : "";
        return callStudioApi(
          context,
          `/api/agent/runs/${encodeURIComponent(args.runId)}${query}`,
          {
            ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
            ...(args.waitSeconds !== undefined ? { waitSeconds: args.waitSeconds } : {}),
          },
        );
      }),
  );

  server.registerTool(
    "review_implementation",
    {
      description:
        "Verify an implementation against frozen target pixels. Send approvalId, approvalHash and implementationCaptureId from get_directions together, without screenshots. Read implementationReview.verdict (pass, fail or inconclusive) and reason. Refresh the decision or recapture if inconclusive. For a diagnostic only, send artboardId and screenshotDataUrl with optional screenshotScope, viewportWidth and expectedArtboardHash. A diagnostic never verifies an approval. Visual review cannot establish functional correctness.",
      inputSchema: {
        projectId: z.string().optional(),
        approvalId: approvalIdentity.approvalId.optional(),
        approvalHash: approvalIdentity.approvalHash.optional(),
        implementationCaptureId: z.string().trim().min(1).max(128).optional(),
        artboardId: z.string().trim().min(1).optional(),
        screenshotDataUrl: z.string().min(1).optional(),
        screenshotScope: z.enum(["viewport", "full-page"]).optional(),
        viewportWidth: z.number().int().min(320).max(2560).optional(),
        expectedArtboardHash: z.string().optional(),
        projectName: z.string().optional(),
        tasteProfile: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const { approvalId, approvalHash, implementationCaptureId, projectId: requestedProject, ...diagnostic } = args;
        const projectId = resolveProjectId(context, requestedProject);
        const approval = approvalId !== undefined || approvalHash !== undefined || implementationCaptureId !== undefined;
        if (approval) {
          if (!approvalId || !approvalHash || !implementationCaptureId || Object.values(diagnostic).some((v) => v !== undefined)) {
            throw new Error("Send approvalId, approvalHash and implementationCaptureId together without diagnostic inputs.");
          }
        } else if (!diagnostic.artboardId || !diagnostic.screenshotDataUrl) {
          throw new Error("Provide an approval and implementation capture, or artboardId and screenshotDataUrl for diagnostics.");
        }
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/review-implementation", {
          projectId, ...(approval ? { approvalId, approvalHash, implementationCaptureId } : diagnostic),
        });
        // keepAliveJson starts HTTP 200 before the comparison or final write can fail.
        if (result?.ok !== true) throw new Error(typeof result?.error === "string" ? result.error : "Review did not complete.");
        if (result.projectId !== projectId || (approval
          ? result.mode !== "approval" || result.approvalId !== approvalId || result.approvalHash !== approvalHash ||
            result.implementationCaptureId !== implementationCaptureId
          : result.mode !== "diagnostic" || result.artboardId !== diagnostic.artboardId)) {
          throw new Error("Review response does not match the requested decision.");
        }
        return result;
      }),
  );

  server.registerTool(
    "write_canvas",
    {
      description:
        "Batch validated canvas ops in one save: patch_node({itemId,nodeId,style?,content?,name?,breakpoint?,unsetStyleKeys?,hidden?}), insert_node({itemId,parentId,node,index?}), delete_node({itemId,nodeId}), move_node({itemId,nodeId,newParentId,index?}), add_code_item({name?,language?,content?,viewMode?,previewUrl?,x?,y?,width?,height?}), patch_code({itemId,content?,language?,name?,viewMode?,previewUrl?,width?,height?}), move_item({itemId,x,y}), delete_item({itemId}), rename_item({itemId,name}), set_selection, add_artboard, replace_artboard_tree, add_reference({...,referenceKind?:'inspiration'|'current-screen'}). Pass atomic: true to abort without saving if any op fails.",
      inputSchema: {
        projectId: z.string().optional(),
        operations: z.array(z.record(z.string(), z.unknown())),
        expectedRevision: z.number().optional(),
        includeSummary: z.boolean().optional(),
        atomic: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId: resolveProjectId(context, args.projectId),
          operations: args.operations,
          expectedRevision: args.expectedRevision,
          includeSummary: args.includeSummary,
          ...(args.atomic !== undefined ? { atomic: args.atomic } : {}),
        }),
      ),
  );

  server.registerTool(
    "patch_node",
    {
      description:
        "Surgically update style, content, hidden, or name on one DesignNode. Use breakpoint: \"mobile\" for responsiveOverrides.mobile. Pass null for a style key to clear it (deletes on desktop; clears inherited value on mobile), or unsetStyleKeys to delete/revert keys. Pass hidden ({ desktop?, mobile? } | null) for visibility.",
      inputSchema: {
        projectId: z.string().optional(),
        itemId: z.string(),
        nodeId: z.string(),
        breakpoint: z.enum(["desktop", "mobile"]).optional(),
        style: z.record(z.string(), z.unknown()).optional(),
        unsetStyleKeys: z.array(z.string()).optional(),
        content: z.record(z.string(), z.unknown()).optional(),
        name: z.string().optional(),
        hidden: z
          .object({
            desktop: z.boolean().optional(),
            mobile: z.boolean().optional(),
          })
          .nullable()
          .optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId: resolveProjectId(context, args.projectId),
          operations: [
            {
              type: "patch_node",
              itemId: args.itemId,
              nodeId: args.nodeId,
              breakpoint: args.breakpoint,
              style: args.style,
              unsetStyleKeys: args.unsetStyleKeys,
              content: args.content,
              name: args.name,
              hidden: args.hidden,
            },
          ],
        }),
      ),
  );

  if (includeFullTools) {
    server.registerTool(
      "insert_node",
      {
        description:
          "Insert a validated IR v7 DesignNode (or subtree) into parentId.children inside an artboard or frame at index (appends when index is omitted). Sanitizes styles, enforces tree depth limits, deduplicates colliding node ids against the existing tree, and returns { insertedNodeId, warnings, revision, canvasUrl }.",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
          parentId: z.string(),
          index: z.number().int().nonnegative().optional(),
          node: z.record(z.string(), z.unknown()),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [
              {
                type: "insert_node",
                itemId: args.itemId,
                parentId: args.parentId,
                index: args.index,
                node: args.node,
              },
            ],
          }),
        ),
    );

    server.registerTool(
      "delete_node",
      {
        description:
          "Delete one non-root DesignNode (and its descendants) from an artboard or frame without resending the whole tree. Refuses to delete the root frame itself (use delete_item to remove an entire artboard or item).",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
          nodeId: z.string(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [
              {
                type: "delete_node",
                itemId: args.itemId,
                nodeId: args.nodeId,
              },
            ],
          }),
        ),
    );

    server.registerTool(
      "move_node",
      {
        description:
          "Move or reorder an existing non-root DesignNode to newParentId at index (appends when index is omitted). Refuses moving the root frame or moving a node into itself or its own descendant.",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
          nodeId: z.string(),
          newParentId: z.string(),
          index: z.number().int().nonnegative().optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [
              {
                type: "move_node",
                itemId: args.itemId,
                nodeId: args.nodeId,
                newParentId: args.newParentId,
                index: args.index,
              },
            ],
          }),
        ),
    );

    server.registerTool(
      "move_item",
      {
        description: "Set canvas x,y on any item.",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
          x: z.number(),
          y: z.number(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [{ type: "move_item", itemId: args.itemId, x: args.x, y: args.y }],
          }),
        ),
    );
  }

  server.registerTool(
    "get_selection",
    {
      description:
        "Read what the designer currently has selected on the open canvas (active item, selected node ids, compact item/node context, tree path, and canvasUrl). Call this when the designer says 'this' or 'the selected element'. Returns selection: null when no live editor selection is active.",
      inputSchema: {
        projectId: z.string().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/presence", {
          action: "get_selection",
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  server.registerTool(
    "select_on_canvas",
    {
      description:
        "Highlight an item or node(s) on the designer's open canvas via live presence (dashed #4B57DB outline + label). Pass null/empty ids to clear. Does not modify the canvas document or bump revision.",
      inputSchema: {
        projectId: z.string().optional(),
        activeItemId: z.string().nullable().optional(),
        selectedNodeId: z.string().nullable().optional(),
        itemId: z.string().nullable().optional(),
        nodeId: z.string().nullable().optional(),
        selectedNodeIds: z.array(z.string()).optional(),
        selectedItemIds: z.array(z.string()).optional(),
        actorLabel: z.string().max(80).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/presence", {
          action: "select_on_canvas",
          projectId: resolveProjectId(context, args.projectId),
          activeItemId: args.activeItemId !== undefined ? args.activeItemId : args.itemId,
          selectedNodeId: args.selectedNodeId !== undefined ? args.selectedNodeId : args.nodeId,
          selectedNodeIds: args.selectedNodeIds,
          selectedItemIds: args.selectedItemIds,
          actorLabel: args.actorLabel,
        }),
      ),
  );

  if (includeFullTools) {
    server.registerTool(
      "add_code_item",
      {
        description:
          "Create a live sandboxed preview or code/spec item on the canvas (no DesignNode tree). Supports viewMode='preview' for animated HTML/CSS/JS, React/TSX (Framer Motion / motion / Lucide / Tailwind / GSAP / Three.js / ESM packages), SVG, or a live https:// / localhost previewUrl.",
        inputSchema: {
          projectId: z.string().optional(),
          name: z.string().optional(),
          language: z.string().optional(),
          content: z.string().optional(),
          viewMode: z.enum(["preview", "code"]).optional(),
          previewUrl: z.string().optional(),
          x: z.number().optional(),
          y: z.number().optional(),
          width: z.number().optional(),
          height: z.number().optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [
              {
                type: "add_code_item",
                name: args.name,
                language: args.language,
                content: args.content,
                viewMode: args.viewMode,
                previewUrl: args.previewUrl,
                x: args.x,
                y: args.y,
                width: args.width,
                height: args.height,
              },
            ],
          }),
        ),
    );

    server.registerTool(
      "patch_code",
      {
        description:
          "Update content, language, label, viewMode ('preview'|'code'), live previewUrl, or viewport width/height on a canvas code/preview item.",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
          content: z.string().optional(),
          language: z.string().optional(),
          name: z.string().optional(),
          viewMode: z.enum(["preview", "code"]).optional(),
          previewUrl: z.string().nullable().optional(),
          width: z.number().optional(),
          height: z.number().optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [
              {
                type: "patch_code",
                itemId: args.itemId,
                content: args.content,
                language: args.language,
                name: args.name,
                viewMode: args.viewMode,
                previewUrl: args.previewUrl,
                width: args.width,
                height: args.height,
              },
            ],
          }),
        ),
    );
  }

  server.registerTool(
    "get_code",
    {
      description:
        "Read one code/spec or live preview canvas item (name, language, content, viewMode, previewUrl, bounds) without loading the full canvas.",
      inputSchema: {
        projectId: z.string().optional(),
        itemId: z.string(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "get_code",
          projectId: resolveProjectId(context, args.projectId),
          itemId: args.itemId,
        }),
      ),
  );

  if (includeFullTools) {
    server.registerTool(
      "delete_item",
      {
        description: "Remove a canvas item by id.",
        inputSchema: {
          projectId: z.string().optional(),
          itemId: z.string(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId: resolveProjectId(context, args.projectId),
            operations: [{ type: "delete_item", itemId: args.itemId }],
          }),
        ),
    );

    server.registerTool(
      "get_design_contract",
      {
        description:
          "Build a Design Contract (JSON + markdown) from canvas state, taste profile, and tokens.",
        inputSchema: {
          projectId: z.string().optional(),
          projectName: z.string(),
          canvasState: z.record(z.string(), z.unknown()),
          tasteProfile: z.record(z.string(), z.unknown()).optional(),
          designTokens: z.record(z.string(), z.unknown()).optional(),
          projectContext: z.record(z.string(), z.unknown()).optional(),
          format: z.enum(["json", "markdown", "both"]).optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/design-contract", {
            ...args,
            projectId: resolveProjectId(context, args.projectId),
          }),
        ),
    );
  }

  server.registerTool(
    "import_html",
    {
      description:
        "Turn a page you wrote into an editable Studio OS design. The page must follow the authoring rules (call with rulesOnly true to read them): one #root, flex or grid containers, gap and padding instead of margins, plain CSS, no scripts, svg, forms, tables or pseudo-elements. Desktop width only. Returns fidelity exact, with-losses, or a refusal. Every loss names the element and the rule that avoids it; a refusal also says where the result differs. Anything that moves layout when dropped gets the page refused, so remove it and call again until fidelity is exact. Set write true to add the result to the canvas as an artboard.",
      inputSchema: {
        projectId: z.string().optional(),
        html: z.string().optional(),
        rootSelector: z.string().optional(),
        artboardName: z.string().optional(),
        write: z.boolean().optional(),
        includeImage: z.boolean().optional(),
        rulesOnly: z.boolean().optional(),
      },
    },
    async (args, extra) => {
      // The rules need no route call.
      if (args.rulesOnly) return { content: [{ type: "text" as const, text: authoringSubsetText() }] };
      return withContext(extra, async (context) => {
        if (typeof args.html !== "string" || !args.html.trim()) {
          throw new Error("html is required (or set rulesOnly true to read the authoring rules)");
        }
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/import-html", {
          projectId: resolveProjectId(context, args.projectId),
          html: args.html,
          rootSelector: args.rootSelector,
          artboardName: args.artboardName,
          write: args.write,
          includeImage: args.includeImage,
        });
        // A written design is on the canvas: leave the tree out. The re-render only when asked for.
        const { tree, ...rest } = result;
        const answer: JsonRecord = args.write === true ? rest : { ...rest, ...(tree === undefined ? {} : { tree }) };
        if (!args.includeImage && answer.check && typeof answer.check === "object") {
          const { png: _png, ...check } = answer.check as JsonRecord;
          answer.check = check;
        }
        return answer;
      });
    },
  );

  server.registerTool(
    "check_taste",
    {
      description:
        "Check a page or a canvas design against this project's taste profile. Send html (a static page with its CSS inline; scripts do not run) or artboardId. Returns a verdict (on-taste, close or off-taste), one plain reading for each of colours, fonts, section spacing and shape, the problems in order of how much of the page each affects, the elements involved, and a fix for each: CSS for a page (change the rule that sets the value), a patch_node style for a canvas design. Apply the fixes and call again with previousIssueIds to see which are resolved. Call with targetsOnly true to read the palette, fonts, section spacing and corner radius before you design. The same input always gives the same answer. There is no numeric grade.",
      inputSchema: {
        projectId: z.string().optional(),
        html: z.string().optional(),
        artboardId: z.string().optional(),
        rootSelector: z.string().optional(),
        widths: z.array(z.number().int().min(320).max(2560)).min(1).max(4).optional(),
        previousIssueIds: z.array(z.string()).optional(),
        targetsOnly: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/check-taste", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  if (includeFullTools) {
    server.registerTool(
      "get_design_brief",
      {
        description:
          "Read the stored design brief without running analysis. Check referenceAnalysis for the taste source, freshness and active image coverage. Includes taste summary, HARD/SOFT/AVOID directives, measurable taste targets, design tokens, reference, artboard, and sketch summaries, linked repo summary (repoContext), and the IR v7 DesignNode authoring guide.",
        inputSchema: {
          projectId: z.string().optional(),
          fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
          appScreen: z.boolean().optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/design-brief", {
            ...args,
            projectId: resolveProjectId(context, args.projectId),
          }),
        ),
    );
  }

  server.registerTool(
    "get_repo_index",
    {
      description:
        "List the project's linked GitHub repository component catalog (with inferred group/world tags), routes, fonts, extracted CSS token variables, and linkedRepo metadata (rootPath, lastSyncedRef). Supports filtering by query and group/world, and optional includeTree: true to search non-secret file paths directly at the synced commit on GitHub. Surfaces a clear warning if the linked repo has 0 indexed routes and 0 indexed components.",
      inputSchema: {
        projectId: z.string().optional(),
        query: z.string().optional(),
        group: z.string().optional(),
        limit: z.number().int().positive().max(200).optional(),
        includeTree: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/repo-index", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  server.registerTool(
    "get_repo_file",
    {
      description:
        "Read up to 8 safe, non-secret source, token, or config files from the project's linked GitHub repository at Studio OS's synced commit (lastSyncedRef, or an explicit ref). Use this after get_repo_index to inspect exact component implementations and CSS tokens before placing them on the canvas with submit_design, import_html, or add_code_item.",
      inputSchema: {
        projectId: z.string().optional(),
        path: z.string().optional(),
        paths: z.array(z.string()).min(1).max(8).optional(),
        ref: z.string().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/repo-file", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  server.registerTool(
    "submit_design",
    {
      description:
        "Validate, sanitize, optionally resolve photo: media intents, and persist an agent-authored IR v7 DesignNode tree onto the canvas (creates a new artboard or replaces an existing artboardId). Returns { projectId, artboardId, revision, warnings, rebased, persisted, tasteCheck?, summary }.",
      inputSchema: {
        projectId: z.string().optional(),
        name: z.string().optional(),
        breakpoint: z.enum(["desktop", "mobile"]).optional(),
        tree: z.record(z.string(), z.unknown()),
        artboardId: z.string().optional(),
        resolveMedia: z.boolean().optional(),
        runTasteCheck: z.boolean().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        siteId: z.string().optional(),
        screenRole: z.string().optional(),
        screenPurpose: z.string().optional(),
      },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/submit-design", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  server.registerTool(
    "get_references",
    {
      description:
        "Visually inspect the project's moodboard reference images as native MCP image content (up to 4 non-muted references, primary first) with their labels, weights, roles, designer annotations, and optional X-ray lasso region crops. Call this alongside get_design_brief before designing so you see the actual reference pixels.",
      inputSchema: {
        projectId: z.string().optional(),
        referenceIds: z.array(z.string()).min(1).max(4).optional(),
        includeMuted: z.boolean().optional(),
        maxWidth: z.number().int().min(320).max(1280).optional(),
        includeRegions: z.boolean().optional(),
      },
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const result = await callStudioApi<{
          projectId: string;
          revision: number | null;
          totalReferences: number;
          returnedCount: number;
          canvasUrl: string;
          skipped: Array<{ id: string; reason: string }>;
          references: Array<{
            index: number;
            id: string;
            title: string | null;
            weight: string;
            referenceKind?: "inspiration" | "current-screen";
            roles: string[];
            annotation: string | null;
            width: number;
            height: number;
            mimeType: string;
            imageBase64: string;
            label: string;
            regionCount: number;
            regionCrops: Array<{
              regionIndex: number;
              role: string;
              bbox: [number, number, number, number];
              width: number;
              height: number;
              mimeType: string;
              imageBase64: string;
              label: string;
            }>;
          }>;
        }>(context, "/api/agent/references", {
          projectId: resolveProjectId(context, args.projectId),
          referenceIds: args.referenceIds,
          includeMuted: args.includeMuted,
          maxWidth: args.maxWidth,
          includeRegions: args.includeRegions,
        });

        const metadata = {
          projectId: result.projectId,
          revision: result.revision,
          totalReferences: result.totalReferences,
          returnedCount: result.returnedCount,
          skipped: result.skipped,
          canvasUrl: result.canvasUrl,
          references: result.references.map((ref) => ({
            index: ref.index,
            id: ref.id,
            title: ref.title,
            weight: ref.weight,
            ...(ref.referenceKind ? { referenceKind: ref.referenceKind } : {}),
            roles: ref.roles,
            annotation: ref.annotation,
            width: ref.width,
            height: ref.height,
            mimeType: ref.mimeType,
            label: ref.label,
            regionCount: ref.regionCount,
            regions: ref.regionCrops.map((crop) => ({
              regionIndex: crop.regionIndex,
              role: crop.role,
              bbox: crop.bbox,
              width: crop.width,
              height: crop.height,
              mimeType: crop.mimeType,
              label: crop.label,
            })),
          })),
        };

        const content: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        > = [{ type: "text", text: JSON.stringify(metadata, null, 2) }];

        for (const ref of result.references) {
          content.push({ type: "text", text: ref.label });
          content.push({
            type: "image",
            data: ref.imageBase64,
            mimeType: ref.mimeType || "image/jpeg",
          });
          for (const crop of ref.regionCrops) {
            content.push({ type: "text", text: crop.label });
            content.push({
              type: "image",
              data: crop.imageBase64,
              mimeType: crop.mimeType || "image/jpeg",
            });
          }
        }

        return { content };
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Tool failed");
      }
    },
  );

  if (includeFullTools) {
    server.registerTool(
      "critique_design",
      {
        description:
          "Render an artboard or frame and run deterministic layout, accessibility, and taste checks. Supply the design author's actual model or provider in authorModel (e.g. 'anthropic', 'openai', or 'google') to also request a visual critique from a different model family against project references and directives. Visual issues include mapped sectionIds and nodeIds. When authorModel is missing or unknown, only deterministic checks run.",
        inputSchema: {
          projectId: z.string().optional(),
          artboardId: z.string().optional(),
          itemId: z.string().optional(),
          prompt: z.string().optional(),
          authorModel: z.string().describe("The design author's model or provider, such as openai/gpt-5. Required for a cross-family visual critique.").optional(),
          width: z.number().int().min(320).max(2560).optional(),
          fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
          includeImage: z.boolean().optional(),
        },
      },
      async (args, extra) => {
        try {
          const context = resolveContext(extra);
          const result = await callStudioApi<{
            imageBase64?: string;
            mimeType?: string;
            [key: string]: unknown;
          }>(context, "/api/agent/critique-design", {
            projectId: resolveProjectId(context, args.projectId),
            artboardId: args.artboardId,
            itemId: args.itemId,
            prompt: args.prompt,
            authorModel: args.authorModel?.trim() || undefined,
            width: args.width,
            fidelityMode: args.fidelityMode,
            includeImage: args.includeImage,
          });

          const { imageBase64, mimeType, ...meta } = result;
          if (args.includeImage && typeof imageBase64 === "string" && imageBase64.length > 0) {
            return {
              content: [
                { type: "image" as const, data: imageBase64, mimeType: mimeType || "image/png" },
                { type: "text" as const, text: JSON.stringify(meta, null, 2) },
              ],
            };
          }
          return textResult(meta);
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : "Tool failed");
        }
      },
    );

    server.registerTool(
      "request_design",
      {
        description:
          "Request a taste-calibrated V6 design generation (returns DesignNode variant trees). With a projectId, the project's stored taste profile and tokens are used when not passed.",
        inputSchema: {
          projectId: z.string().optional(),
          prompt: z.string(),
          tokens: z.record(z.string(), z.unknown()).optional(),
          tasteProfile: z.record(z.string(), z.unknown()).optional(),
          referenceUrls: z.array(z.string()).optional(),
          siteType: z.string().optional(),
          siteName: z.string().optional(),
          fidelityMode: z.enum(["close", "balanced", "push"]).optional(),
          compositionContext: z.string().optional(),
          compositionData: z.array(z.record(z.string(), z.unknown())).optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/request-design", {
            ...args,
            projectId: args.projectId?.trim() || context.defaultProjectId?.trim() || undefined,
          }),
        ),
    );

    server.registerTool(
      "submit_screenshot_for_review",
      {
        description:
          "Score an implementation screenshot against references using the production visual benchmark scorer.",
        inputSchema: {
          projectId: z.string().optional(),
          projectName: z.string(),
          canvasState: z.record(z.string(), z.unknown()),
          tasteProfile: z.record(z.string(), z.unknown()).optional(),
          screenId: z.string(),
          screenshotDataUrl: z.string(),
          referenceUrls: z.array(z.string()),
          comparedAgainstArtboard: z.string().optional(),
          projectContext: z.record(z.string(), z.unknown()).optional(),
        },
      },
      async (args, extra) =>
        withContext(extra, (context) =>
          callStudioApi(context, "/api/agent/visual-review", {
            ...args,
            projectId: resolveProjectId(context, args.projectId),
          }),
        ),
    );
  }

  server.registerTool(
    "get_directions",
    {
      description:
        "Read designer instructions and visual brainstorm threads queued in the Studio OS Direction (K) drawer, including active selection target, linked sketches/references, multi-turn thread messages, picked options, and linked canvas comment threads. Defaults to open (pending, in_progress, options_ready, picked) directions. The top-level approvals array lists current project approvals independently of thread filters or message history. It contains metadata only. If approvals is null, stop and check access. Use the exact directionId, approvalId and approvalHash for progress. A builder upload adds pendingImplementationCaptureId to the matching approval. Pass it as implementationCaptureId for the implemented event.",
      inputSchema: {
        projectId: z.string().optional(),
        status: z
          .enum(["open", "all", "pending", "in_progress", "options_ready", "picked", "done", "dismissed"])
          .optional(),
        kind: z.enum(["direction", "brainstorm"]).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "get_directions",
          projectId: resolveProjectId(context, args.projectId),
          ...(args.status ? { status: args.status } : {}),
          ...(args.kind ? { kind: args.kind } : {}),
        }),
      ),
  );

  server.registerTool(
    "update_direction",
    {
      description:
        "Update the status (pending, in_progress, options_ready, picked, done, or dismissed), optional response note, and/or append a structured agent reply message on a queued designer direction or brainstorm thread from the Direction (K) drawer. Set resolveComments: true when marking done to also resolve linked pinned comments. For approval progress, send directionId and approval alone. Send event acknowledged once you understand the exact target. After the builder uploads the running result, send event implemented with codeRevision (commit or patch digest) and implementationCaptureId copied from that approval’s pendingImplementationCaptureId in get_directions. Never guess capture IDs.",
      inputSchema: {
        projectId: z.string().optional(),
        directionId: z.string().trim().min(1).max(MAX_AGENT_DIRECTION_LABEL_CHARS),
        status: z.enum(["pending", "in_progress", "options_ready", "picked", "done", "dismissed"]).optional(),
        approval: approvalProgressSchema.optional(),
        agentNote: z.string().trim().max(MAX_AGENT_DIRECTION_NOTE_CHARS).nullable().optional(),
        actorLabel: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).nullable().optional(),
        resolveComments: z.boolean().optional(),
        reply: z
          .object({
            id: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).optional(),
            text: z.string().trim().min(1).max(MAX_AGENT_DIRECTION_PROMPT_CHARS),
            understanding: z.string().trim().max(MAX_DIRECTION_UNDERSTANDING_CHARS).nullable().optional(),
            questions: z
              .array(z.string().trim().min(1).max(MAX_DIRECTION_QUESTION_CHARS))
              .max(MAX_DIRECTION_QUESTIONS)
              .optional(),
            artifacts: z
              .array(
                z.object({
                  itemId: z.string().trim().min(1).max(MAX_AGENT_DIRECTION_LABEL_CHARS),
                  kind: z.enum(["artboard", "frame", "code", "sketch", "reference"]),
                  label: z.string().trim().min(1).max(MAX_AGENT_DIRECTION_LABEL_CHARS),
                }),
              )
              .max(MAX_DIRECTION_ARTIFACTS)
              .optional(),
          })
          .optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) => {
        const { directionId, approval, status, expectedRevision } = args;
        const projectId = resolveProjectId(context, args.projectId);
        if (approval !== undefined) {
          if (
            [status, expectedRevision, args.agentNote, args.actorLabel, args.reply, args.resolveComments]
              .some((value) => value !== undefined)
          ) {
            throw new Error("Send approval progress separately from direction status or replies");
          }
          return callStudioApi(context, "/api/agent/canvas", {
            action: "approval_progress", projectId, directionId, approval,
          });
        }
        if (!status) throw new Error("Provide either status or approval");
        return callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          operations: [
            {
              type: "update_direction",
              directionId,
              status,
              ...(args.agentNote !== undefined ? { agentNote: args.agentNote } : {}),
              ...(args.actorLabel !== undefined ? { actorLabel: args.actorLabel } : {}),
              ...(args.resolveComments !== undefined ? { resolveComments: args.resolveComments } : {}),
              ...(args.reply !== undefined ? { reply: args.reply } : {}),
            },
          ],
        });
      }),
  );

  server.registerTool(
    "present_visual_options",
    {
      description:
        "Atomically place 1 to 4 (typically 2 to 4) taste-calibrated visual options side-by-side on the Studio OS canvas (each either a validated IR v7 DesignNode artboard tree or a live interactive CodeItem preview), create or update a brainstorm direction thread with status 'options_ready', and return { directionId, optionMessageId, status, optionItems, canvasUrl } where canvasUrl deep-links to &direction=<id>. Before calling this, inspect taste, references, and any sketches (get_design_brief, get_references, get_render). Immediately open (when an open/browser tool is available) and share canvasUrl so the designer can visually compare, pick, or sketch over.",
      inputSchema: {
        projectId: z.string().optional(),
        directionId: z.string().optional(),
        prompt: z.string().trim().max(MAX_AGENT_DIRECTION_PROMPT_CHARS).optional(),
        title: z.string().trim().max(MAX_OPTION_TITLE_CHARS).optional(),
        understanding: z.string().trim().max(MAX_DIRECTION_UNDERSTANDING_CHARS).optional(),
        summary: z.string().trim().max(MAX_AGENT_DIRECTION_PROMPT_CHARS).optional(),
        questions: z
          .array(z.string().trim().min(1).max(MAX_DIRECTION_QUESTION_CHARS))
          .max(MAX_DIRECTION_QUESTIONS)
          .optional(),
        actorLabel: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).optional(),
        sketchItemIds: z.array(z.string().trim().min(1)).max(MAX_DIRECTION_LINKED_IDS).optional(),
        referenceItemIds: z.array(z.string().trim().min(1)).max(MAX_DIRECTION_LINKED_IDS).optional(),
        options: z
          .array(
            z.object({
              id: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).optional(),
              label: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).optional(),
              title: z.string().trim().min(1).max(MAX_OPTION_TITLE_CHARS),
              summary: z.string().trim().min(1).max(MAX_OPTION_SUMMARY_CHARS),
              tradeoffs: z.string().trim().max(MAX_OPTION_SUMMARY_CHARS).optional(),
              targetOutput: z.enum(["designnode", "code-preview", "both"]).optional(),
              tree: z.record(z.string(), z.unknown()).optional(),
              breakpoint: z.enum(["desktop", "mobile"]).optional(),
              code: z
                .object({
                  language: z.string().optional(),
                  content: z.string(),
                  width: z.number().optional(),
                  height: z.number().optional(),
                  previewUrl: z.string().optional(),
                })
                .optional(),
            }),
          )
          .min(1)
          .max(MAX_BRAINSTORM_OPTIONS),
        expectedRevision: z.number().int().nonnegative().optional(),
      },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const resolvedProjectId = resolveProjectId(context, args.projectId);
        const apiResult = await callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
          action: "present_visual_options",
          projectId: resolvedProjectId,
          ...(args.directionId !== undefined ? { directionId: args.directionId } : {}),
          ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.understanding !== undefined ? { understanding: args.understanding } : {}),
          ...(args.summary !== undefined ? { summary: args.summary } : {}),
          ...(args.questions !== undefined ? { questions: args.questions } : {}),
          ...(args.actorLabel !== undefined ? { actorLabel: args.actorLabel } : {}),
          ...(args.sketchItemIds !== undefined ? { sketchItemIds: args.sketchItemIds } : {}),
          ...(args.referenceItemIds !== undefined ? { referenceItemIds: args.referenceItemIds } : {}),
          options: args.options,
          ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
        });
        return buildPresentVisualOptionsMcpResult({
          apiResult,
          options: args.options,
          prompt: args.prompt ?? args.title,
          resolvedProjectId,
        });
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Tool failed");
      }
    },
  );

  server.registerTool(
    "create_project",
    {
      description: "Create a blank Studio OS project and open its canvas, only on explicit user request. Requires All projects access. Generate a unique requestId per new project and reuse it for retries.",
      inputSchema: {
        name: z.string().trim().min(1).max(100),
        requestId: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/).describe("Stable UUID for this creation request"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const project = await callStudioApi<{
          projectId: string; name: string; slug: string; canvasUrl: string;
        }>(context, "/api/agent/projects/create", { name: args.name, requestId: args.requestId });
        // A replay can refer to an already edited project. Never present a blank
        // canvas on read failure or ask the user to repeat a successful write.
        const [canvas, projects] = await Promise.all([
          callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
            action: "get", projectId: project.projectId,
          }).catch(() => null),
          fetchOpenCanvasProjectsBestEffort(context),
        ]);
        if (!canvas) {
          return {
            content: [{ type: "text" as const, text: `Project saved. Open ${project.canvasUrl} or retry open_canvas with projectId ${project.projectId}.` }],
            structuredContent: { ...project, projectName: project.name, reloadRequired: true },
          };
        }
        const entries = projects ?? [];
        if (!entries.some((entry) => entry.id === project.projectId)) {
          entries.unshift({ id: project.projectId, name: project.name, slug: project.slug });
        }
        return buildOpenCanvasResult({
          canvasResponse: { ...canvas, canvasUrl: project.canvasUrl },
          resolvedProjectId: project.projectId, projectName: project.name, apiBase: context.apiBase,
          projects: entries, canCreateProject: true,
        });
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Could not create project");
      }
    },
  );

  server.registerTool(
    "open_canvas",
    {
      description:
        "Open or inspect the Studio OS visual canvas. Use mode gallery to choose or create a project. Loads current canvas items, active brainstorm options, pending directions, selection focus, and a deep-linked canvasUrl. In MCP Apps-capable hosts, renders the interactive Studio OS canvas inline; in text clients, returns a compact summary and canvasUrl.",
      inputSchema: {
        projectId: z.string().optional(),
        repo: z
          .string()
          .optional()
          .describe(
            "Optional repository identifier (e.g. owner/repo or git remote URL) to auto-select a linked project when projectId is omitted.",
          ),
        rootPath: z
          .string()
          .optional()
          .describe(
            "Optional monorepo subfolder path (e.g. apps/web) to break ties across projects linked to the same repo.",
          ),
        itemId: z.string().optional(),
        nodeId: z.string().optional(),
        directionId: z.string().optional(),
        mode: z.enum(["canvas", "brainstorm", "inspect", "gallery"]).optional(),
      },
      _meta: STUDIO_CANVAS_OPEN_UI_META,
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const explicitProjectId = args.projectId?.trim() || "";
        const boundProjectId = context.defaultProjectId?.trim() || "";
        const hasRepoArg = typeof args.repo === "string" && args.repo.trim().length > 0;
        const hasRootArg = typeof args.rootPath === "string" && args.rootPath.trim().length > 0;

        let resolvedProjectId = explicitProjectId || (hasRepoArg ? "" : boundProjectId);
        let projects: OpenCanvasProjectSummary[] | undefined;
        let canCreateProject = false;
        const rawLinkedRepoById = new Map<string, JsonRecord>();
        let canvasResponse: JsonRecord;

        const collectLinkedRepos = (raw: unknown) => {
          if (!Array.isArray(raw)) return;
          for (const entry of raw) {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
            const rec = entry as JsonRecord;
            const id = typeof rec.id === "string" ? rec.id.trim() : "";
            if (id && rec.linkedRepo && typeof rec.linkedRepo === "object" && !Array.isArray(rec.linkedRepo)) {
              rawLinkedRepoById.set(id, rec.linkedRepo as JsonRecord);
            }
          }
        };

        if (!resolvedProjectId || args.mode === "gallery") {
          const projectsPayload: JsonRecord = {};
          if (hasRepoArg) projectsPayload.repo = args.repo!.trim();
          if (hasRootArg) projectsPayload.rootPath = args.rootPath!.trim();

          const projectsResponse = await callStudioApi<JsonRecord>(
            context,
            "/api/agent/projects",
            projectsPayload,
          );
          canCreateProject = projectsResponse.canCreateProject === true;
          collectLinkedRepos(projectsResponse.projects);
          projects = normalizeOpenCanvasProjects(projectsResponse.projects);

          const matchedProjectId =
            typeof projectsResponse.matchedProjectId === "string" &&
            projectsResponse.matchedProjectId.trim()
              ? projectsResponse.matchedProjectId.trim()
              : "";
          const selectedProject = pickMostRecentlyUpdatedProject(projects);

          if (args.mode === "gallery" || (hasRepoArg && !matchedProjectId)) {
            return buildProjectGalleryResult(context.apiBase, projects, canCreateProject, hasRepoArg && !matchedProjectId);
          }
          if (matchedProjectId) {
            resolvedProjectId = matchedProjectId;
          } else if (boundProjectId) {
            resolvedProjectId = boundProjectId;
          } else if (selectedProject) {
            resolvedProjectId = selectedProject.id;
          } else {
            return buildProjectGalleryResult(context.apiBase, projects, canCreateProject);
          }

          canvasResponse = await callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
            action: "get",
            projectId: resolvedProjectId,
          });
        } else {
          let rawProjects: JsonRecord | undefined;
          [canvasResponse, rawProjects] = await Promise.all([
            callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
              action: "get",
              projectId: resolvedProjectId,
            }),
            callStudioApi<JsonRecord>(context, "/api/agent/projects", {}).catch(() => undefined),
          ]);
          if (rawProjects && Array.isArray(rawProjects.projects)) {
            canCreateProject = rawProjects.canCreateProject === true;
            collectLinkedRepos(rawProjects.projects);
            projects = normalizeOpenCanvasProjects(rawProjects.projects);
          } else {
            projects = await fetchOpenCanvasProjectsBestEffort(context);
          }
        }

        const matchedProject = projects?.find((p) => p.id === resolvedProjectId);
        const openResult = buildOpenCanvasResult({
          canvasResponse,
          resolvedProjectId,
          apiBase: context.apiBase,
          projectName: matchedProject?.name,
          projects,
          canCreateProject,
          itemId: args.itemId,
          nodeId: args.nodeId,
          directionId: args.directionId,
          mode: args.mode,
        });

        const linkedRepo =
          rawLinkedRepoById.get(resolvedProjectId) ??
          (canvasResponse.linkedRepo &&
          typeof canvasResponse.linkedRepo === "object" &&
          !Array.isArray(canvasResponse.linkedRepo)
            ? (canvasResponse.linkedRepo as JsonRecord)
            : undefined);

        if (linkedRepo) {
          openResult.structuredContent = {
            ...openResult.structuredContent,
            linkedRepo,
          };
        }

        return openResult;
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Tool failed");
      }
    },
  );

  server.registerTool(
    "list_component_decisions",
    {
      description:
        "Find the ten most recently updated component decisions for a project. Resume a specific decision with open_component(projectId, decisionId), or share its signed-in resumeUrl. Ask which one to resume when there are multiple matches.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        projectId: z.string().optional().describe("Studio OS project ID (optional when bound)."),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => callStudioApi(context, "/api/agent/components", {
        action: "recent",
        projectId: resolveProjectId(context, args.projectId),
      })),
  );

  server.registerTool(
    "open_component",
    {
      description:
        "Open or resume a durable live component decision across ChatGPT, Claude, Antigravity, or web Studio. Returns verified controls (Suggested, All properties, Source), affected consumers by scope, host compatibility matrix, and a secure resumeUrl fallback. Use modulePath and exportName from the linked repository for new previews, or decisionId for a saved edit. If preparation is pending, the embedded app polls automatically. In a tools-only host, wait retryAfterMs and repeat with the returned baseSha, omitting retryPreparation. Never approves or modifies repository code.",
      inputSchema: {
        projectId: z.string().optional().describe("Studio OS project ID (optional when bound)."),
        decisionId: z
          .string()
          .optional()
          .describe("Existing durable decisionId to resume in any host."),
        componentId: z.string().optional().describe("Repo-independent component identifier."),
        exampleId: z.string().optional().describe("Component example/story identifier."),
        repoKey: z.string().optional().describe("Repository identifier (owner/repo)."),
        baseSha: z.string().optional().describe("Pinned git commit SHA."),
        packageRoot: z.string().optional().describe("Package root directory inside the repo."),
        modulePath: z.string().optional().describe("Component module file path."),
        exportName: z.string().optional().describe("Exported React symbol name."),
        context: z.record(z.string(), z.string()).optional().describe("Discovered context dimensions for this component."),
        retryPreparation: z.boolean().optional().describe("Set once only after a retryable preparation failure."),
        stack: z
          .enum(["react-storybook", "react-vite", "react-next", "react-generic", "unsupported"])
          .optional()
          .describe("Detected repository stack."),
        adapterStatus: z
          .enum(["indexed", "live_preview", "needs_setup", "source_confirmed", "unsupported"])
          .optional()
          .describe("Current adapter mount status."),
        inventoryHash: z.string().optional().describe("SHA/fingerprint of verified BindingInventory."),
        inventory: z.record(z.string(), z.unknown()).optional().describe("Verified BindingInventory payload."),
        intent: z
          .string()
          .optional()
          .describe("Natural-language tuning goal (e.g. 'Let me play with how this button feels when pressed.')."),
        host: z
          .string()
          .optional()
          .describe("Calling host label (e.g. chatgpt, claude, antigravity)."),
      },
      _meta: STUDIO_CANVAS_UI_META,
    },
    async (args, extra) => {
      try {
        const context = resolveContext(extra);
        const resolvedProjectId = resolveProjectId(context, args.projectId);
        const res = await callStudioApi<
          | (ComponentResult & { code?: undefined })
          | {
              code: "COMPONENT_PREPARING";
              phase?: string;
              retryAfterMs?: number;
              baseSha?: string;
              repoKey?: string;
            }
        >(context, "/api/agent/components", {
          action: "open",
          projectId: resolvedProjectId,
          ...(args.decisionId ? { decisionId: args.decisionId } : {}),
          ...(args.componentId ? { componentId: args.componentId } : {}),
          ...(args.exampleId ? { exampleId: args.exampleId } : {}),
          ...(args.repoKey ? { repoKey: args.repoKey } : {}),
          ...(args.baseSha ? { baseSha: args.baseSha } : {}),
          ...(args.packageRoot ? { packageRoot: args.packageRoot } : {}),
          ...(args.modulePath ? { modulePath: args.modulePath } : {}),
          ...(args.exportName ? { exportName: args.exportName } : {}),
          ...(args.context ? { context: args.context } : {}),
          ...(args.retryPreparation ? { retryPreparation: true } : {}),
          ...(args.stack ? { stack: args.stack } : {}),
          ...(args.adapterStatus ? { adapterStatus: args.adapterStatus } : {}),
          ...(args.inventoryHash ? { inventoryHash: args.inventoryHash } : {}),
          ...(args.inventory ? { inventory: args.inventory } : {}),
          ...(args.intent ? { intent: args.intent } : {}),
          ...(args.host ? { host: args.host } : {}),
        });
        if (res.code === "COMPONENT_PREPARING") {
          const baseSha = res.baseSha ?? args.baseSha;
          const repoKey = res.repoKey ?? args.repoKey;
          const result = {
            ok: false,
            code: res.code,
            projectId: resolvedProjectId,
            ...(repoKey ? { repoKey } : {}),
            baseSha,
            phase: preparationPhase(res.phase),
            retryAfterMs: preparationDelay(res.retryAfterMs),
            nextAction: "The embedded app checks progress. Without an app, wait retryAfterMs and repeat open_component with this baseSha and no retryPreparation.",
          };
          // Hand the widget only the selectors needed to poll this pinned build.
          // An explicit retry is a one-shot action, never a polling option.
          return {
            ...textResult(result),
            structuredContent: result,
            _meta: {
              componentRequest: {
                projectId: resolvedProjectId, baseSha,
                decisionId: args.decisionId, modulePath: args.modulePath, exportName: args.exportName,
                repoKey, packageRoot: args.packageRoot, componentId: args.componentId,
                exampleId: args.exampleId, context: args.context, host: args.host, intent: args.intent,
              },
            },
          };
        }
        const result = componentResult(res, resolvedProjectId, args.decisionId);
        return { ...textResult(result), structuredContent: result };
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : "open_component failed",
          error instanceof StudioApiError ? error.extra : undefined,
        );
      }
    },
  );

  server.registerTool(
    "save_experiment",
    {
      description:
        "Save a verified live component experiment, fork a named alternative (e.g. 'B'), or pin an annotation against an exact expectedRevision and inventoryHash. Never approves targets or enqueues cloud implementation jobs.",
      inputSchema: {
        projectId: z.string().optional().describe("Studio OS project ID (optional when bound)."),
        decisionId: z.string().describe("Durable decisionId returned by open_component."),
        expectedRevision: z.number().int().min(0).describe("Expected current decision revision."),
        inventoryHash: z.string().describe("Exact inventoryHash from open_component."),
        values: z
          .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
          .describe("Map of verified bindingId -> scalar value."),
        scope: z
          .enum(["this-use", "this-context", "shared-token", "all-uses"])
          .describe("Target change scope."),
        alternativeId: z.string().optional().describe("Optional alternative ID to create or update."),
        alternativeLabel: z.string().optional().describe("Optional alternative display label (e.g. 'B')."),
        annotation: z
          .object({
            text: z.string().min(1).max(1000),
            state: z.string().optional(),
          })
          .optional()
          .describe("Optional pinned feedback note."),
        requestId: z.string().optional().describe("Idempotency key for safe retries."),
        host: z.string().optional().describe("Calling host label."),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const resolvedProjectId = resolveProjectId(context, args.projectId);
        const result = await callStudioApi<ComponentResult>(context, "/api/agent/components", {
          action: "save_experiment",
          projectId: resolvedProjectId,
          decisionId: args.decisionId,
          expectedRevision: args.expectedRevision,
          inventoryHash: args.inventoryHash,
          values: args.values,
          scope: args.scope,
          ...(args.alternativeId ? { alternativeId: args.alternativeId } : {}),
          ...(args.alternativeLabel ? { alternativeLabel: args.alternativeLabel } : {}),
          ...(args.annotation ? { annotation: args.annotation } : {}),
          ...(args.requestId ? { requestId: args.requestId } : {}),
          ...(args.host ? { host: args.host } : {}),
        });
        return componentResult(result, resolvedProjectId, args.decisionId);
      }),
  );

  let resolvedResourceOrigin = options?.resourceOrigin;
  if (!resolvedResourceOrigin) {
    try {
      resolvedResourceOrigin = resolveContext({}).apiBase;
    } catch {
      resolvedResourceOrigin = undefined;
    }
  }

  registerStudioOsMcpAppTools(server, {
    callStudioApi,
    resolveProjectId,
    resourceOrigin: resolvedResourceOrigin,
    withContext,
  });
}

export function studioOsMcpContextFromEnv(): StudioOsMcpContext {
  const apiBase = (process.env.STUDIO_OS_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const token = process.env.STUDIO_OS_API_TOKEN?.trim() ?? "";
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim() ?? "";
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (serviceSecret) headers["x-studio-os-service-secret"] = serviceSecret;
  return {
    apiBase,
    headers,
    defaultProjectId: process.env.STUDIO_OS_PROJECT_ID?.trim() || undefined,
  };
}

export function originFromRequest(req: Request): string {
  return canonicalOriginFromRequest(req);
}

export function studioOsMcpContextFromAuth(
  extra: McpToolExtra,
  fallbackOrigin: string,
  dispatch?: StudioOsMcpContext["dispatch"],
): StudioOsMcpContext {
  const auth = extra.authInfo;
  const extraData = (auth?.extra ?? {}) as {
    apiBase?: string;
    boundProjectId?: string;
  };
  const token = auth?.token?.trim() ?? "";
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return {
    apiBase: extraData.apiBase || fallbackOrigin,
    headers,
    defaultProjectId: extraData.boundProjectId,
    ...(dispatch ? { dispatch } : {}),
  };
}
