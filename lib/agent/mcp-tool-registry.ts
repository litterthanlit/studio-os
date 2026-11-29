import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { MAX_AGENT_DIRECTION_LABEL_CHARS, MAX_AGENT_DIRECTION_NOTE_CHARS } from "@/lib/canvas/agent-direction";
import { authoringSubsetText } from "@/lib/import/authoring-subset";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

export type McpToolExtra = {
  authInfo?: AuthInfo;
};

export type StudioOsMcpContext = {
  apiBase: string;
  headers: Record<string, string>;
  defaultProjectId?: string;
  dispatch?: (
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ) => Promise<Response>;
};

export const STUDIO_OS_MCP_INSTRUCTIONS = [
  "Studio OS is a shared web-native design canvas for co-editing with the designer.",
  "Follow this workflow:",
  "1. Project discovery: omit projectId when your token is already bound to a project; otherwise call list_projects first.",
  "2. Read taste, constraints, and visual references first: call get_design_brief (or check_taste with targetsOnly: true) and, when the project has references, call get_references so you see the actual reference pixels, weights, roles, and designer annotations before designing. Also check get_directions (or pendingDirections in get_canvas / get_design_brief) for designer instructions queued from the canvas Direction (K) drawer, and call update_direction (in_progress -> done with agentNote and optional resolveComments: true) as you work.",
  "3. Author or update designs: submit complete IR v7 DesignNode screens with submit_design, or make surgical co-edits with patch_node (supports breakpoint: \"mobile\", null style clears, and hidden), insert_node, delete_node, move_node, or write_canvas.",
  "4. Run critique_design for deterministic checks. Pass the design author's actual model or provider in authorModel to request a visual critique from a different model family. Inspect visually with get_render (automatically overlays visible redline sketches on artboards, and accepts sketchId or region to inspect freehand sketches, redlined references, and spatial Eyes context) and verify taste rules with check_taste (re-checking with previousIssueIds until clean).",
  "5. Code handoff and co-editing: export React + Tailwind TSX via get_screen_design(format: \"tsx\", nodeIds: true), and pull designer canvas edits back into code with get_selection and get_canvas_changes.",
].join("\n");

type JsonRecord = Record<string, unknown>;

function textResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
    isError: true as const,
  };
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
    throw new Error(message);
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

export function registerStudioOsMcpTools(
  server: McpServer,
  resolveContext: (extra: McpToolExtra) => StudioOsMcpContext,
) {
  const withContext = async <T>(
    extra: McpToolExtra,
    fn: (context: StudioOsMcpContext) => Promise<T>,
  ) => {
    try {
      const result = await fn(resolveContext(extra));
      return textResult(result);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : "Tool failed");
    }
  };

  server.registerTool(
    "list_projects",
    {
      description: "List Convex projects for the authenticated user.",
      inputSchema: {},
    },
    async (_args, extra) => withContext(extra, (context) => callStudioApi(context, "/api/agent/projects", {})),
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
        });
        if (args.includeState) return result;
        const { canvasState: _canvasState, ...rest } = result;
        return rest;
      }),
  );

  server.registerTool(
    "get_node",
    {
      description: "Read one DesignNode from the canvas without loading the full tree.",
      inputSchema: {
        projectId: z.string().optional(),
        itemId: z.string(),
        nodeId: z.string(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "get_node",
          projectId: resolveProjectId(context, args.projectId),
          itemId: args.itemId,
          nodeId: args.nodeId,
        }),
      ),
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
        "Get a screen artboard as DesignNode JSON, rendered HTML, or React + Tailwind TSX. Set nodeIds true to get data-node-id on every element, so changes from get_canvas_changes can be matched to this code. The result carries the revision to pass as sinceRevision.",
      inputSchema: {
        projectId: z.string().optional(),
        artboardId: z.string(),
        format: z.enum(["designnode", "html", "tsx"]).optional(),
        nodeIds: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/screen-design", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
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

  server.registerTool(
    "get_run",
    {
      description:
        "Poll an async generation run from generate_screen / generate_screen_set. status: queued | running | complete | partial | failed. progress lists steps; result holds the artboard ids and summary when done.",
      inputSchema: {
        runId: z.string(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, `/api/agent/runs/${encodeURIComponent(args.runId)}`, {}),
      ),
  );

  server.registerTool(
    "review_implementation",
    {
      description:
        "Review an implementation screenshot against the approved artboard: pixel and per-control diff at the screenshot's viewport, an independent judge on design intent, and a stale flag. Returns implementationReview.verdict (pass | fail), issues (missing-control, drift, intent, stale) and approvedHash; send approvedHash back as expectedArtboardHash on the next review. A failure during the review comes back as HTTP 200 with ok: false and an error message (the response streams keep-alive bytes first), so check ok, not the status code.",
      inputSchema: {
        projectId: z.string().optional(),
        artboardId: z.string(),
        screenshotDataUrl: z.string(),
        viewportWidth: z.number().int().min(320).max(2560).optional(),
        expectedArtboardHash: z.string().optional(),
        projectName: z.string().optional(),
        tasteProfile: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/review-implementation", {
          ...args,
          projectId: resolveProjectId(context, args.projectId),
        }),
      ),
  );

  server.registerTool(
    "write_canvas",
    {
      description:
        "Apply validated canvas operations (patch_node, insert_node, delete_node, move_node, patch_code, add_code_item, move_item, set_selection, delete_item, rename_item, add_artboard, replace_artboard_tree, add_reference). Surgical-only writes omit the full canvas summary unless includeSummary is true.",
      inputSchema: {
        projectId: z.string().optional(),
        operations: z.array(z.record(z.string(), z.unknown())),
        expectedRevision: z.number().optional(),
        includeSummary: z.boolean().optional(),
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
        }),
      ),
  );

  server.registerTool(
    "patch_node",
    {
      description:
        "Surgically update style, text/primitive content, visibility (hidden), and/or name on one DesignNode inside an artboard, frame, or text item. Set breakpoint to \"mobile\" to write node.responsiveOverrides.mobile without mutating desktop style (default \"desktop\"). Pass null for any style key (e.g. { maxWidth: null, gradient: null } or { padding: { top: null } }) to clear it: on \"desktop\", null deletes the key from node.style; on \"mobile\", null clears an inherited desktop property using Studio OS's breakpoint clear sentinel (or drops a mobile-only key). Pass unsetStyleKeys (e.g. [\"background\"]) to delete keys directly (on \"mobile\", reverting them to desktop). Pass hidden ({ desktop?: boolean, mobile?: boolean } or null) to toggle per-breakpoint visibility.",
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
        "Highlight an item or node(s) on the designer's open canvas via live presence (dashed #4B57DB outline + label). Pass null/empty ids to clear. Does not modify the canvas document or bump revision. Reports selection.persisted: true and returns a canvasUrl deep link.",
      inputSchema: {
        projectId: z.string().optional(),
        activeItemId: z.string().nullable().optional(),
        selectedNodeId: z.string().nullable().optional(),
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
          activeItemId: args.activeItemId,
          selectedNodeId: args.selectedNodeId,
          selectedNodeIds: args.selectedNodeIds,
          selectedItemIds: args.selectedItemIds,
          actorLabel: args.actorLabel,
        }),
      ),
  );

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

  server.registerTool(
    "get_code",
    {
      description: "Read one code/spec canvas item (name, language, content) without loading the full canvas.",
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

  server.registerTool(
    "get_design_brief",
    {
      description:
        "Load the project's compiled design brief before authoring a screen: taste summary, HARD/SOFT/AVOID directives, measurable taste targets, design tokens, reference, artboard, and sketch summaries, and the IR v7 DesignNode authoring guide.",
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

  server.registerTool(
    "get_directions",
    {
      description:
        "Read designer instructions queued in the Studio OS Direction (K) drawer, including active selection target and linked canvas comment threads. Defaults to open (pending and in_progress) directions.",
      inputSchema: {
        projectId: z.string().optional(),
        status: z.enum(["open", "all", "pending", "in_progress", "done", "dismissed"]).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "get_directions",
          projectId: resolveProjectId(context, args.projectId),
          ...(args.status ? { status: args.status } : {}),
        }),
      ),
  );

  server.registerTool(
    "update_direction",
    {
      description:
        "Update the status (in_progress, done, dismissed, or pending) and optional response note of a queued designer direction from the Direction (K) drawer. Set resolveComments: true when marking done to also resolve linked pinned comments.",
      inputSchema: {
        projectId: z.string().optional(),
        directionId: z.string(),
        status: z.enum(["pending", "in_progress", "done", "dismissed"]),
        agentNote: z.string().trim().max(MAX_AGENT_DIRECTION_NOTE_CHARS).nullable().optional(),
        actorLabel: z.string().trim().max(MAX_AGENT_DIRECTION_LABEL_CHARS).nullable().optional(),
        resolveComments: z.boolean().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId: resolveProjectId(context, args.projectId),
          ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
          operations: [
            {
              type: "update_direction",
              directionId: args.directionId,
              status: args.status,
              ...(args.agentNote !== undefined ? { agentNote: args.agentNote } : {}),
              ...(args.actorLabel !== undefined ? { actorLabel: args.actorLabel } : {}),
              ...(args.resolveComments !== undefined ? { resolveComments: args.resolveComments } : {}),
            },
          ],
        }),
      ),
  );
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
