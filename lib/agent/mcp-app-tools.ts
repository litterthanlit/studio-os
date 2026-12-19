import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { buildCanvasUrl } from "@/lib/agent/canvas-url";
import {
  STUDIO_CANVAS_APP_HTML,
  STUDIO_CANVAS_APP_MIME_TYPE,
  STUDIO_CANVAS_APP_URI,
} from "@/lib/mcp-apps/studio-canvas-app-html";
import type { DesignNode } from "@/lib/canvas/design-node";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import {
  computeWorldBoundsForPoints,
  enforceCanvasSketchByteBudget,
  quantizeSketchPoints,
  sanitizeSketchItem,
  simplifySketchPoints,
} from "@/lib/canvas/sketch-path";
import type { SketchItem } from "@/lib/canvas/unified-canvas-state";

type JsonRecord = Record<string, unknown>;

export type McpAppToolHelpers<TContext> = {
  callStudioApi: <T>(context: TContext, path: string, body: unknown) => Promise<T>;
  resolveProjectId: (context: TContext, projectId?: string | null) => string;
  resourceOrigin?: string;
  withContext: <T>(
    extra: { authInfo?: AuthInfo },
    fn: (context: TContext) => Promise<T>,
  ) => Promise<{
    content: Array<{ type: "text"; text: string }>;
    isError?: true;
  }>;
};

export type OpenCanvasProjectSummary = {
  id: string;
  name: string;
  slug?: string;
  updatedAt?: number;
};

export const STUDIO_CANVAS_UI_META = {
  "openai/outputTemplate": STUDIO_CANVAS_APP_URI,
  "openai/widgetAccessible": true,
  ui: {
    resourceUri: STUDIO_CANVAS_APP_URI,
  },
} as const;

export const STUDIO_CANVAS_OPEN_UI_META = {
  ...STUDIO_CANVAS_UI_META,
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Studio OS Canvas" },
      { type: "global", title: "Studio OS Canvas" },
    ],
  },
} as const;

function normalizeFrameOrigin(origin: string): string | null {
  const trimmed = origin.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function studioCanvasResourceMeta(origin: string) {
  const normalizedOrigin = normalizeFrameOrigin(origin);
  const frames = normalizedOrigin ? [normalizedOrigin] : [];
  return {
    "openai/widgetPrefersBorder": true,
    "openai/widgetCSP": {
      connect_domains: [],
      resource_domains: [],
      frame_domains: frames,
    },
    ui: {
      csp: {
        connectDomains: [] as string[],
        resourceDomains: [] as string[],
        frameDomains: frames,
      },
      prefersBorder: true,
    },
  };
}

const OPEN_DIRECTION_STATUSES = new Set([
  "pending",
  "in_progress",
  "options_ready",
  "picked",
]);

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function escapeHtmlText(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizePreviewHtml(raw: string): string {
  return raw
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/<meta[^>]*http-equiv=["']?refresh["']?[^>]*>/gi, "")
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*>[\s\S]*?<\/script>/gi, "");
}

function normalizeNodeForHtmlPreview(raw: unknown, depth = 0): DesignNode | null {
  if (!isRecord(raw) || depth > 12) return null;
  const id = readString(raw.id);
  const type = readString(raw.type) ?? "frame";
  if (!id) return null;
  const children = Array.isArray(raw.children)
    ? raw.children
        .map((child) => normalizeNodeForHtmlPreview(child, depth + 1))
        .filter((child): child is DesignNode => child !== null)
    : undefined;
  return {
    ...(raw as Record<string, unknown>),
    id,
    type: type as DesignNode["type"],
    style: isRecord(raw.style) ? (raw.style as DesignNode["style"]) : {},
    ...(children && children.length > 0 ? { children } : {}),
  } as DesignNode;
}

function buildFallbackArtboardPreviewHtml(args: {
  title: string;
  summary: string;
  tree: unknown;
}): string {
  const nodeLabels: string[] = [];
  const collectLabels = (raw: unknown, depth = 0) => {
    if (!isRecord(raw) || depth > 4 || nodeLabels.length >= 12) return;
    const content = isRecord(raw.content) ? raw.content : null;
    const text =
      readString(content?.text) ??
      readString(content?.label) ??
      readString(raw.name) ??
      readString(raw.type);
    if (text) nodeLabels.push(text);
    if (Array.isArray(raw.children)) {
      for (const child of raw.children) {
        collectLabels(child, depth + 1);
      }
    }
  };
  collectLabels(args.tree);
  const itemsHtml = nodeLabels
    .map(
      (label) =>
        `<div style="padding:10px 12px;border-radius:8px;border:1px solid #e5e7eb;background:#f9fafb;font-size:13px;color:#111827;">${escapeHtmlText(label)}</div>`,
    )
    .join("");
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtmlText(args.title)}</title>`,
    "<style>html,body{margin:0;padding:0;background:#ffffff;color:#111827;font-family:system-ui,-apple-system,sans-serif;}</style>",
    "</head><body>",
    '<div style="padding:24px;display:flex;flex-direction:column;gap:12px;">',
    `<div style="font-size:18px;font-weight:600;">${escapeHtmlText(args.title)}</div>`,
    args.summary
      ? `<div style="font-size:13px;color:#4b5563;line-height:1.5;">${escapeHtmlText(args.summary)}</div>`
      : "",
    itemsHtml
      ? `<div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">${itemsHtml}</div>`
      : "",
    "</div></body></html>",
  ].join("");
}

function renderArtboardPreviewHtml(args: {
  title: string;
  summary: string;
  tree: unknown;
}): string {
  const normalizedTree = normalizeNodeForHtmlPreview(args.tree);
  if (normalizedTree) {
    try {
      const rendered = designNodeToHTML(normalizedTree, {
        outputMode: "document",
      });
      if (rendered.trim().length > 0) {
        return sanitizePreviewHtml(rendered);
      }
    } catch {
      // Fall back to static preview if designNodeToHTML throws on a partial/invalid node
    }
  }
  return sanitizePreviewHtml(buildFallbackArtboardPreviewHtml(args));
}

function compactDesignNodeSnippet(raw: unknown, depth = 0): JsonRecord | null {
  if (!isRecord(raw) || depth > 6) return null;
  const id = readString(raw.id);
  const type = readString(raw.type) ?? "frame";
  if (!id) return null;
  const snippet: JsonRecord = {
    id,
    type,
    ...(readString(raw.name) ? { name: readString(raw.name) } : {}),
    ...(isRecord(raw.style) ? { style: raw.style } : {}),
    ...(isRecord(raw.content) ? { content: raw.content } : {}),
  };
  if (Array.isArray(raw.children) && depth < 6) {
    const children = raw.children
      .slice(0, 24)
      .map((child) => compactDesignNodeSnippet(child, depth + 1))
      .filter((child): child is JsonRecord => child !== null);
    if (children.length > 0) {
      snippet.children = children;
    }
  }
  return snippet;
}

function compactCanvasItemForApp(raw: unknown): JsonRecord | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw.id);
  const kind = readString(raw.kind);
  if (!id || !kind) return null;

  const base: JsonRecord = {
    id,
    kind,
    x: readNumber(raw.x, 0),
    y: readNumber(raw.y, 0),
    width: readNumber(raw.width, 0),
    height: readNumber(raw.height, 0),
  };

  if (kind === "artboard") {
    const pageTree = compactDesignNodeSnippet(raw.pageTree, 0);
    const rawChildren = isRecord(raw.pageTree) && Array.isArray(raw.pageTree.children)
      ? raw.pageTree.children
      : [];
    const sectionNames = rawChildren
      .map((child) =>
        isRecord(child) ? readString(child.name) ?? readString(child.id) : null,
      )
      .filter((s): s is string => s !== null);
    return {
      ...base,
      name: readString(raw.name) ?? "Artboard",
      breakpoint: raw.breakpoint === "mobile" ? "mobile" : "desktop",
      ...(sectionNames.length > 0 ? { sectionNames } : {}),
      ...(pageTree ? { pageTree } : {}),
    };
  }

  if (kind === "frame") {
    const children = Array.isArray(raw.children)
      ? raw.children
          .slice(0, 24)
          .map((child) => compactDesignNodeSnippet(child, 1))
          .filter((child): child is JsonRecord => child !== null)
      : [];
    return {
      ...base,
      name: readString(raw.name) ?? "Frame",
      ...(isRecord(raw.style) ? { style: raw.style } : {}),
      ...(children.length > 0 ? { children } : {}),
    };
  }

  if (kind === "code") {
    const content = typeof raw.content === "string" ? raw.content.slice(0, 16_000) : "";
    return {
      ...base,
      name: readString(raw.name) ?? "Code preview",
      language: readString(raw.language) ?? "html",
      content,
      ...(readString(raw.viewMode) ? { viewMode: readString(raw.viewMode) } : {}),
      ...(readString(raw.previewUrl) ? { previewUrl: readString(raw.previewUrl) } : {}),
    };
  }

  if (kind === "text") {
    return {
      ...base,
      name: readString(raw.name) ?? "Text",
      ...(isRecord(raw.content) ? { content: raw.content } : {}),
    };
  }

  if (kind === "reference") {
    const rawUrl = readString(raw.imageUrl);
    const includeImageUrl =
      rawUrl && (!rawUrl.startsWith("data:") || rawUrl.length <= 65_536)
        ? rawUrl
        : undefined;
    return {
      ...base,
      title: readString(raw.title) ?? "Reference",
      ...(readString(raw.weight) ? { weight: readString(raw.weight) } : {}),
      ...(Array.isArray(raw.roles) ? { roles: raw.roles } : {}),
      ...(readString(raw.annotation) ? { annotation: readString(raw.annotation) } : {}),
      ...(includeImageUrl ? { imageUrl: includeImageUrl } : {}),
    };
  }

  if (kind === "note") {
    return {
      ...base,
      variant: raw.variant === "comment" ? "comment" : "sticky",
      text: typeof raw.text === "string" ? raw.text : "",
      ...(readString(raw.author) ? { author: readString(raw.author) } : {}),
      ...(raw.resolved === true ? { resolved: true } : {}),
      ...(readString(raw.targetItemId) ? { targetItemId: readString(raw.targetItemId) } : {}),
      ...(readString(raw.targetNodeId) ? { targetNodeId: readString(raw.targetNodeId) } : {}),
      ...(Array.isArray(raw.replies) ? { replies: raw.replies } : {}),
    };
  }

  if (kind === "sketch") {
    return {
      ...base,
      name: readString(raw.name) ?? "Sketch",
      ...(readString(raw.targetItemId) ? { targetItemId: readString(raw.targetItemId) } : {}),
      ...(readString(raw.label) ? { label: readString(raw.label) } : {}),
      visible: raw.visible !== false,
      strokes: Array.isArray(raw.strokes) ? raw.strokes : [],
    };
  }

  return {
    ...base,
    ...(readString(raw.name) ? { name: readString(raw.name) } : {}),
  };
}

function latestOptionRound(dir: JsonRecord) {
  if (Array.isArray(dir.messages)) {
    for (let i = dir.messages.length - 1; i >= 0; i -= 1) {
      const msg = dir.messages[i];
      if (isRecord(msg) && Array.isArray(msg.options) && msg.options.length > 0) {
        return { optionMessageId: readString(msg.id), options: msg.options.filter(isRecord) };
      }
    }
  }
  return {
    optionMessageId: readString(dir.optionMessageId),
    options: Array.isArray(dir.options) ? dir.options.filter(isRecord) : [],
  };
}

export function buildOpenCanvasResult(args: {
  canvasResponse: JsonRecord;
  resolvedProjectId: string;
  apiBase: string;
  projectName?: string;
  projects?: OpenCanvasProjectSummary[];
  canCreateProject?: boolean;
  itemId?: string;
  nodeId?: string;
  directionId?: string;
  mode?: "canvas" | "brainstorm" | "inspect";
}) {
  const { canvasResponse, resolvedProjectId, apiBase } = args;
  const summary = isRecord(canvasResponse.summary) ? canvasResponse.summary : null;
  const canvasState = isRecord(canvasResponse.canvasState) ? canvasResponse.canvasState : null;

  let urlOrigin = apiBase;
  let urlProjectParam = resolvedProjectId;
  if (typeof canvasResponse.canvasUrl === "string" && canvasResponse.canvasUrl.trim()) {
    try {
      const parsed = new URL(canvasResponse.canvasUrl);
      urlOrigin = parsed.origin;
      urlProjectParam = parsed.searchParams.get("project") || resolvedProjectId;
    } catch {
      // Keep fallback origin and projectId
    }
  }

  const canvasUrl = buildCanvasUrl(urlOrigin, {
    projectId: urlProjectParam,
    itemId: args.itemId ?? null,
    nodeId: args.nodeId ?? null,
    directionId: args.directionId ?? null,
  });

  const revision =
    typeof canvasResponse.revision === "number" ? canvasResponse.revision : null;
  const projectName =
    readString(args.projectName) ??
    readString(canvasResponse.projectName) ??
    readString(summary?.projectName) ??
    `Project ${resolvedProjectId.slice(0, 8)}`;
  const mode = args.mode ?? "canvas";

  const items: JsonRecord[] = Array.isArray(canvasState?.items)
    ? canvasState.items
        .map(compactCanvasItemForApp)
        .filter((item): item is JsonRecord => item !== null)
    : Array.isArray(summary?.items)
      ? summary.items.filter(isRecord)
      : [];

  const rawDirections: JsonRecord[] = Array.isArray(canvasState?.agentDirections)
    ? canvasState.agentDirections.filter(isRecord)
    : Array.isArray(summary?.pendingDirections)
      ? summary.pendingDirections.filter(isRecord)
      : [];

  const openDirections = rawDirections.filter((dir) => {
    const status = readString(dir.status);
    return status ? OPEN_DIRECTION_STATUSES.has(status) : false;
  });

  const pendingDirections = Array.isArray(summary?.pendingDirections)
    ? summary.pendingDirections.filter(isRecord)
    : openDirections.map((dir) => ({
        id: dir.id,
        prompt: dir.prompt,
        status: dir.status,
        createdAt: dir.createdAt,
        ...(dir.kind ? { kind: dir.kind } : {}),
        ...(dir.pickedOptionId ? { pickedOptionId: dir.pickedOptionId } : {}),
        ...(dir.pickedOptionMessageId
          ? { pickedOptionMessageId: dir.pickedOptionMessageId }
          : {}),
      }));

  const targetDirection =
    (args.directionId
      ? rawDirections.find((d) => readString(d.id) === args.directionId)
      : undefined) ??
    openDirections.find(
      (d) =>
        d.kind === "brainstorm" ||
        d.status === "options_ready" ||
        d.status === "picked" ||
        latestOptionRound(d).options.length > 0,
    ) ??
    null;

  const activeBrainstorm = targetDirection
    ? {
        id: readString(targetDirection.id),
        prompt: readString(targetDirection.prompt),
        status: readString(targetDirection.status),
        pickedOptionId: readString(targetDirection.pickedOptionId),
        pickedOptionMessageId: readString(targetDirection.pickedOptionMessageId),
        ...latestOptionRound(targetDirection),
      }
    : null;

  const rawSel = isRecord(canvasState?.selection)
    ? canvasState.selection
    : isRecord(summary?.selection)
      ? summary.selection
      : null;

  const focusItemId = args.itemId ?? readString(rawSel?.activeItemId) ?? null;
  const focusNodeId = focusItemId
    ? (args.nodeId ?? readString(rawSel?.selectedNodeId) ?? null)
    : null;
  const focusDirectionId = args.directionId ?? activeBrainstorm?.id ?? null;

  const focus = {
    itemId: focusItemId,
    nodeId: focusNodeId,
    directionId: focusDirectionId,
  };

  const selection = {
    activeItemId: focusItemId,
    selectedNodeId: focusNodeId,
    selectedNodeIds: Array.isArray(rawSel?.selectedNodeIds)
      ? rawSel.selectedNodeIds
      : focusNodeId
        ? [focusNodeId]
        : [],
    selectedItemIds: Array.isArray(rawSel?.selectedItemIds)
      ? rawSel.selectedItemIds
      : focusItemId
        ? [focusItemId]
        : [],
  };

  const activeBreakpoint =
    canvasState?.activeBreakpoint === "mobile" || summary?.activeBreakpoint === "mobile"
      ? "mobile"
      : "desktop";

  const structuredContent: JsonRecord = {
    projectId: resolvedProjectId,
    projectName,
    revision,
    mode,
    canvasUrl,
    activeBreakpoint,
    focus,
    selection,
    items,
    ...(args.projects !== undefined ? { projects: args.projects } : {}),
    canCreateProject: args.canCreateProject === true,
    activeBrainstorm,
    pendingDirections,
    agentDirections: openDirections,
    ...(summary ? { summary } : {}),
  };

  const itemCount = items.length;
  const openDirCount = openDirections.length;
  const summaryLines = [
    `Opened Studio OS canvas "${projectName}" (${resolvedProjectId})`,
    `Revision: ${revision ?? "none"} | Mode: ${mode} | Items: ${itemCount} | Open directions: ${openDirCount}`,
    ...(activeBrainstorm
      ? [
          `Active brainstorm (${activeBrainstorm.id ?? "unknown"}): ${activeBrainstorm.prompt ?? ""} [${activeBrainstorm.status ?? "open"}, ${activeBrainstorm.options.length} option(s)]`,
        ]
      : []),
    `canvasUrl: ${canvasUrl}`,
  ];

  return {
    content: [{ type: "text" as const, text: summaryLines.join("\n") }],
    structuredContent,
  };
}

export function buildProjectGalleryResult(
  apiBase: string,
  projects: OpenCanvasProjectSummary[],
  canCreateProject: boolean,
  unmatchedRepo = false,
) {
  const normalizedBase = apiBase.replace(/\/+$/, "");
  const homeUrl = `${normalizedBase}/home`;
  const message = [
    ...(unmatchedRepo ? ["No unique project matched this repository. Ask the user to choose."] : []),
    projects.length ? "Choose a Studio OS project with open_canvas(projectId)." : "No Studio OS projects found.",
    ...projects.slice(0, 12).map(({ name, id }) => JSON.stringify({ name, projectId: id })),
    ...(projects.length > 12 ? ["Use list_projects for the full list."] : []),
    ...(canCreateProject ? ["Choose New project or call create_project only on explicit request."] : []),
    `Open in browser: ${homeUrl}`,
  ].join("\n");
  return {
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
    structuredContent: {
      projectId: null,
      projectName: "Studio OS Canvas",
      revision: null,
      mode: "canvas",
      canvasUrl: homeUrl,
      activeBreakpoint: "desktop",
      focus: { itemId: null, nodeId: null, directionId: null },
      selection: {
        activeItemId: null,
        selectedNodeId: null,
        selectedNodeIds: [],
        selectedItemIds: [],
      },
      items: [],
      projects,
      canCreateProject,
      activeBrainstorm: null,
      pendingDirections: [],
      agentDirections: [],
    },
  };
}

export function buildPresentVisualOptionsMcpResult(args: {
  apiResult: JsonRecord;
  options: ReadonlyArray<Record<string, unknown>>;
  prompt?: string;
  resolvedProjectId: string;
}) {
  const { apiResult, options, resolvedProjectId } = args;
  const projectId = readString(apiResult.projectId) ?? resolvedProjectId;
  const revision = typeof apiResult.revision === "number" ? apiResult.revision : null;
  const directionId = readString(apiResult.directionId) ?? null;
  const optionMessageId = readString(apiResult.optionMessageId);
  const status = readString(apiResult.status) ?? "options_ready";
  const canvasUrl = readString(apiResult.canvasUrl) ?? null;
  const prompt = readString(args.prompt) ?? readString(apiResult.prompt) ?? null;

  const rawOptionItems = Array.isArray(apiResult.optionItems)
    ? apiResult.optionItems.filter(isRecord)
    : [];

  const brainstormOptions: JsonRecord[] = [];
  const items: JsonRecord[] = [];

  for (let idx = 0; idx < rawOptionItems.length; idx += 1) {
    const optItem = rawOptionItems[idx]!;
    const optItemOptionId = readString(optItem.optionId);
    const matchedById = optItemOptionId
      ? options.find((opt) => isRecord(opt) && readString(opt.id) === optItemOptionId)
      : undefined;
    const inputOpt = matchedById ?? (isRecord(options[idx]) ? options[idx] : undefined);

    const optionId =
      optItemOptionId ?? readString(inputOpt?.id) ?? `option-${idx + 1}`;
    const label =
      readString(optItem.label) ??
      readString(inputOpt?.label) ??
      `Option ${String.fromCharCode(65 + idx)}`;
    const title = readString(optItem.title) ?? readString(inputOpt?.title) ?? label;
    const summary = readString(inputOpt?.summary) ?? "";
    const tradeoffs = readString(inputOpt?.tradeoffs);
    const itemId = readString(optItem.itemId) ?? `option-item-${idx + 1}`;

    brainstormOptions.push({
      id: optionId,
      label,
      title,
      summary,
      ...(tradeoffs ? { tradeoffs } : {}),
      artifactItemId: itemId,
    });

    const explicitKind = readString(optItem.kind);
    const codeObj = isRecord(inputOpt?.code) ? inputOpt.code : null;
    const hasTree = isRecord(inputOpt?.tree);
    const isCode =
      explicitKind === "code" || (explicitKind !== "artboard" && codeObj !== null && !hasTree);

    if (isCode) {
      const language = readString(codeObj?.language) ?? "html";
      const content =
        typeof codeObj?.content === "string" ? codeObj.content.slice(0, 32_000) : "";
      const previewUrl = readString(codeObj?.previewUrl);
      items.push({
        id: itemId,
        kind: "code",
        name: `${label} · ${title}`,
        x: readNumber(optItem.x, idx * 712),
        y: readNumber(optItem.y, 120),
        width: readNumber(optItem.width, readNumber(codeObj?.width, 640)),
        height: readNumber(optItem.height, readNumber(codeObj?.height, 460)),
        language,
        content,
        ...(previewUrl ? { previewUrl } : {}),
      });
    } else {
      const breakpoint = inputOpt?.breakpoint === "mobile" ? "mobile" : "desktop";
      const pageTree = compactDesignNodeSnippet(inputOpt?.tree, 0);
      const previewHtml = renderArtboardPreviewHtml({
        title,
        summary,
        tree: inputOpt?.tree,
      });
      items.push({
        id: itemId,
        kind: "artboard",
        name: `${label} · ${title}`,
        x: readNumber(optItem.x, idx * 1512),
        y: readNumber(optItem.y, 120),
        width: readNumber(optItem.width, breakpoint === "mobile" ? 390 : 1440),
        height: readNumber(optItem.height, 900),
        breakpoint,
        previewHtml,
        ...(pageTree ? { pageTree } : {}),
      });
    }
  }

  const activeBrainstorm = directionId
    ? {
        id: directionId,
        prompt,
        status,
        optionMessageId,
        options: brainstormOptions,
      }
    : null;

  const structuredContent: JsonRecord = {
    projectId,
    revision,
    directionId,
    status,
    canvasUrl,
    optionMessageId,
    optionItems: rawOptionItems,
    activeBrainstorm,
    // Populate agentDirections so normalizeToolPayload attaches full option metadata (summary/tradeoffs) to items.
    ...(activeBrainstorm
      ? {
          agentDirections: [
            {
              ...activeBrainstorm,
              kind: "brainstorm",
            },
          ],
        }
      : {}),
    items,
  };

  return {
    content: [{ type: "text" as const, text: JSON.stringify(apiResult, null, 2) }],
    structuredContent,
  };
}

export function registerStudioOsMcpAppTools<TContext extends { apiBase: string }>(
  server: McpServer,
  helpers: McpAppToolHelpers<TContext>,
): void {
  const { callStudioApi, resolveProjectId, withContext, resourceOrigin } = helpers;
  const resourceMeta = studioCanvasResourceMeta(resourceOrigin ?? "https://studio-os.io");
  // Trust only the deployment selected by the server, never a URL supplied in a tool result.
  const frameOrigin = resourceMeta.ui.csp.frameDomains[0] ?? "";
  const resourceHtml = STUDIO_CANVAS_APP_HTML.replace(
    '<meta name="studio-os-origin" content="https://studio-os.io">',
    () => `<meta name="studio-os-origin" content="${frameOrigin}">`,
  );

  // Mock McpServer objects in older proof scripts only implement `registerTool`.
  if (typeof server.registerResource === "function") {
    server.registerResource(
      "studio-os-canvas",
      STUDIO_CANVAS_APP_URI,
      {
        title: "Studio OS Canvas",
        description:
          "Interactive Studio OS canvas UI for visual brainstorming, DesignNode inspection, and redline annotations.",
        mimeType: STUDIO_CANVAS_APP_MIME_TYPE,
        _meta: resourceMeta,
      },
      async () => ({
        contents: [
          {
            uri: STUDIO_CANVAS_APP_URI,
            mimeType: STUDIO_CANVAS_APP_MIME_TYPE,
            text: resourceHtml,
            _meta: resourceMeta,
          },
        ],
      }),
    );
  }

  server.registerTool(
    "app_create_embed_ticket",
    {
      description:
        "App-only tool invoked by the Studio OS Canvas MCP App to mint a short-lived, single-use embed session ticket for /embed/canvas.",
      inputSchema: {
        projectId: z.string().min(1),
        itemId: z.string().optional(),
        nodeId: z.string().optional(),
        directionId: z.string().optional(),
        decisionId: z.string().optional(),
      },
      _meta: {
        "openai/widgetAccessible": true,
        "openai/visibility": "private",
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args, extra) => {
      // Only the app receives _meta. Neither model-facing content nor links
      // should carry the credential, even if a host exposes private tools.
      let ticket: string | null = null;
      const result = await withContext(extra, async (context) => {
        const projectId = resolveProjectId(context, args.projectId);
        const session = await callStudioApi<{
          projectId: string;
          ticket: string | null;
          expiresAt: number | null;
          embedUrl: string;
          projectSlug?: string;
          decisionId?: string;
          devBypass?: boolean;
        }>(context, "/api/embed/session", {
          projectId,
          hostKind: "mcp-app",
          ...(args.itemId ? { itemId: args.itemId } : {}),
          ...(args.nodeId ? { nodeId: args.nodeId } : {}),
          ...(args.directionId ? { directionId: args.directionId } : {}),
          ...(args.decisionId ? { decisionId: args.decisionId } : {}),
        });
        const url = new URL(session.embedUrl);
        const expected = session.projectSlug || projectId;
        if (
          session.projectId !== projectId || session.decisionId !== args.decisionId ||
          url.origin !== frameOrigin || url.username || url.password || url.hash ||
          url.pathname !== "/embed/canvas" || url.searchParams.get("host") !== "mcp-app" ||
          url.searchParams.get("project") !== expected ||
          url.searchParams.get("decision") !== (args.decisionId ?? null) ||
          url.searchParams.has("ticket")
        ) throw new Error("The embed session does not match the requested Studio project.");
        ticket = session.ticket;
        return {
          projectId,
          expiresAt: session.expiresAt,
          embedUrl: url.href,
          ...(session.projectSlug ? { projectSlug: session.projectSlug } : {}),
          ...(session.decisionId ? { decisionId: session.decisionId } : {}),
          ...(session.devBypass ? { devBypass: true } : {}),
        };
      });
      return ticket && !result.isError ? { ...result, _meta: { ticket } } : result;
    },
  );

  server.registerTool(
    "app_pick_brainstorm_option",
    {
      description:
        "App-only tool invoked by the Studio OS Canvas MCP App when the user picks a visual brainstorm option.",
      inputSchema: {
        projectId: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        directionId: z.string().min(1),
        optionId: z.string().min(1),
        pickedOptionMessageId: z.string().trim().min(1).optional(),
        actorLabel: z.string().max(120).optional(),
      },
      _meta: {
        "openai/widgetAccessible": true,
        "openai/visibility": "private",
        ui: {
          visibility: ["app"],
        },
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
              status: "picked",
              pickedOptionId: args.optionId,
              ...(args.pickedOptionMessageId !== undefined
                ? { pickedOptionMessageId: args.pickedOptionMessageId }
                : {}),
              ...(args.actorLabel !== undefined ? { actorLabel: args.actorLabel } : {}),
            },
          ],
        }),
      ),
  );

  server.registerTool(
    "app_add_canvas_annotation",
    {
      description:
        "App-only tool invoked by the Studio OS Canvas MCP App to persist a pinned comment or redline sketch annotation.",
      inputSchema: {
        projectId: z.string().optional(),
        kind: z.enum(["comment", "sketch"]),
        targetItemId: z.string().optional(),
        targetNodeId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        text: z.string().optional(),
        author: z.string().max(80).optional(),
        name: z.string().max(120).optional(),
        label: z.string().max(200).optional(),
        color: z.string().max(32).optional(),
        strokeWidth: z.number().optional(),
        style: z.enum(["pen", "marker", "highlighter"]).optional(),
        stroke: z
          .object({
            id: z.string().optional(),
            points: z.array(z.number()),
            color: z.string(),
            strokeWidth: z.number(),
            style: z.enum(["pen", "marker", "highlighter"]).optional(),
            createdAt: z.number().optional(),
          })
          .optional(),
        strokes: z.array(z.record(z.string(), z.unknown())).optional(),
        points: z
          .array(
            z.object({
              x: z.number(),
              y: z.number(),
            }),
          )
          .optional(),
      },
      _meta: {
        "openai/widgetAccessible": true,
        "openai/visibility": "private",
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args, extra) =>
      withContext(extra, (context) => {
        const projectId = resolveProjectId(context, args.projectId);

        if (args.kind === "comment") {
          const text = typeof args.text === "string" ? args.text.trim() : "";
          if (!text) {
            throw new Error("text is required for comment annotations");
          }
          if (
            typeof args.x !== "number" ||
            !Number.isFinite(args.x) ||
            typeof args.y !== "number" ||
            !Number.isFinite(args.y)
          ) {
            throw new Error("x and y must be finite numbers for comment annotations");
          }
          return callStudioApi(context, "/api/agent/canvas", {
            action: "write",
            projectId,
            operations: [
              {
                type: "add_item",
                item: {
                  kind: "note",
                  variant: "comment",
                  text,
                  x: args.x,
                  y: args.y,
                  ...(args.color ? { color: args.color } : {}),
                  ...(args.author ? { author: args.author } : {}),
                  ...(args.targetItemId ? { targetItemId: args.targetItemId } : {}),
                  ...(args.targetNodeId ? { targetNodeId: args.targetNodeId } : {}),
                },
              },
            ],
          });
        }

        // Sketch annotation: normalize either raw world points or quantized stroke(s)
        let x = args.x;
        let y = args.y;
        let width = args.width;
        let height = args.height;
        let normalizedStrokes: SketchItem["strokes"] = [];

        if (Array.isArray(args.points) && args.points.length > 0 && !args.stroke && !args.strokes) {
          const simplified = simplifySketchPoints(args.points);
          const strokeWidth = args.strokeWidth ?? 2.5;
          const bounds = computeWorldBoundsForPoints(simplified, Math.max(12, Math.ceil(strokeWidth / 2) + 4));
          const quantized = quantizeSketchPoints(simplified, { x: bounds.x, y: bounds.y });
          if (quantized.length < 2) {
            throw new Error("sketch points produced no valid quantized points");
          }
          x = args.x ?? bounds.x;
          y = args.y ?? bounds.y;
          width = args.width ?? bounds.width;
          height = args.height ?? bounds.height;
          normalizedStrokes = [
            {
              id: `stroke-${Date.now().toString(36)}`,
              points: quantized,
              color: args.color ?? "#DC2626",
              strokeWidth,
              style: args.style ?? "pen",
              createdAt: Date.now(),
            },
          ];
        } else {
          const rawList = Array.isArray(args.strokes)
            ? args.strokes
            : args.stroke
              ? [
                  {
                    ...args.stroke,
                    id: args.stroke.id?.trim() || `stroke-${Date.now().toString(36)}`,
                  },
                ]
              : [];
          if (rawList.length === 0) {
            throw new Error("sketch annotation requires stroke, strokes, or points");
          }
          if (
            typeof x !== "number" ||
            !Number.isFinite(x) ||
            typeof y !== "number" ||
            !Number.isFinite(y)
          ) {
            throw new Error("x and y must be finite numbers for sketch annotations");
          }
          normalizedStrokes = rawList as SketchItem["strokes"];
        }

        const candidate = sanitizeSketchItem({
          id: `sketch-preview-${Date.now().toString(36)}`,
          kind: "sketch",
          x: x ?? 0,
          y: y ?? 0,
          width: width ?? 120,
          height: height ?? 120,
          zIndex: 1,
          locked: false,
          name: args.name?.trim() || "Redline",
          ...(args.label?.trim() ? { label: args.label.trim() } : {}),
          targetItemId: args.targetItemId ?? null,
          visible: true,
          strokes: normalizedStrokes,
        });
        const budgeted = enforceCanvasSketchByteBudget([candidate]);
        const finalSketch = budgeted.find((it): it is SketchItem => it.kind === "sketch");
        if (!finalSketch || finalSketch.strokes.length === 0) {
          throw new Error("sketch annotation contained zero valid strokes");
        }

        return callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId,
          operations: [
            {
              type: "add_item",
              item: {
                kind: "sketch",
                name: finalSketch.name,
                ...(finalSketch.label ? { label: finalSketch.label } : {}),
                ...(finalSketch.targetItemId ? { targetItemId: finalSketch.targetItemId } : {}),
                x: finalSketch.x,
                y: finalSketch.y,
                width: finalSketch.width,
                height: finalSketch.height,
                strokes: finalSketch.strokes,
              },
            },
          ],
        });
      }),
  );
}
