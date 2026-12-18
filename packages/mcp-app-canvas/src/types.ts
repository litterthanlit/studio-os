export type ToolMode = "select" | "comment" | "sketch";

export type HostTheme = "light" | "dark";

export type SketchPoint = {
  x: number;
  y: number;
};

export type SketchStroke = {
  id: string;
  points: number[];
  color: string;
  strokeWidth: number;
  style?: "pen" | "marker" | "highlighter";
  createdAt?: number;
};

export type DesignNodeSnapshot = {
  id: string;
  type: string;
  name?: string;
  style?: Record<string, unknown>;
  content?: {
    text?: string;
    label?: string;
    placeholder?: string;
    src?: string;
  };
  children?: DesignNodeSnapshot[];
};

export type CommentReply = {
  id?: string;
  author: string;
  text: string;
  createdAt?: number;
};

export type CanvasCommentPin = {
  id: string;
  text: string;
  x: number;
  y: number;
  author?: string;
  resolved?: boolean;
  targetItemId?: string;
  targetNodeId?: string;
  replies?: CommentReply[];
};

export type CanvasSketchLayer = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  targetItemId?: string | null;
  label?: string | null;
  visible?: boolean;
  strokes: SketchStroke[];
};

export type BrainstormOptionModel = {
  id: string;
  label: string;
  title: string;
  summary: string;
  tradeoffs?: string;
  artifactItemId?: string | null;
  directionId: string;
  optionMessageId: string | null;
  isPicked: boolean;
  isDimmed: boolean;
};

export type CanvasItemKind =
  | "artboard"
  | "frame"
  | "code"
  | "text"
  | "reference"
  | "note"
  | "sketch"
  | "arrow"
  | "option";

export type CanvasItemModel = {
  id: string;
  kind: CanvasItemKind;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  breakpoint?: "desktop" | "mobile";
  language?: string;
  codeContent?: string;
  previewHtml?: string;
  previewUrl?: string;
  renderDataUri?: string;
  pageTree?: DesignNodeSnapshot | null;
  sectionNames?: string[];
  textContent?: string;
  imageUrl?: string;
  weight?: string;
  roles?: string[];
  annotation?: string;
  option?: BrainstormOptionModel;
};

export type SelectionState = {
  itemId: string | null;
  nodeId: string | null;
};

export type CanvasProjectSummary = {
  id: string;
  name: string;
  slug?: string;
  updatedAt?: number;
};

export type NormalizedCanvasPayload = {
  revision: number | null;
  projectId: string | null;
  projectName: string;
  projects: CanvasProjectSummary[];
  canCreateProject: boolean;
  reloadProjectId?: string;
  canvasUrl: string | null;
  activeBreakpoint: "desktop" | "mobile";
  items: CanvasItemModel[];
  comments: CanvasCommentPin[];
  sketches: CanvasSketchLayer[];
  options: BrainstormOptionModel[];
  selection: SelectionState;
  directionPrompt: string | null;
  activeDirectionId: string | null;
  decisionId: string | null;
};

type AnyRecord = Record<string, unknown>;

function isRecord(value: unknown): value is AnyRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function isSafeDataImageUri(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(value.trim());
}

export function isSafeExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** Never open credentials or non-web schemes from a tool result or embedded frame. */
export function isEditorUrl(value: unknown): value is string {
  if (!isSafeExternalUrl(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password &&
    (url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

export function sanitizePreviewHtml(raw: string): string {
  // Strip base tags, meta-refresh redirects, and external script tags before mounting in sandbox="allow-scripts"
  return raw
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/<meta[^>]*http-equiv=["']?refresh["']?[^>]*>/gi, "")
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*>[\s\S]*?<\/script>/gi, "");
}

function buildHtmlPreviewDoc(language: string, content: string): string | undefined {
  const norm = language.trim().toLowerCase();
  if (norm === "svg") {
    return [
      "<!doctype html><html><head><meta charset=\"utf-8\">",
      "<style>html,body{margin:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#fff;overflow:hidden;}svg{max-width:100%;max-height:100%;}</style>",
      "</head><body>",
      sanitizePreviewHtml(content),
      "</body></html>",
    ].join("");
  }
  if (norm === "html") {
    return sanitizePreviewHtml(content);
  }
  return undefined;
}

export function extractPayloadRecord(raw: unknown): {
  data: AnyRecord;
  inlineImages: string[];
} {
  const inlineImages: string[] = [];
  if (!isRecord(raw)) {
    return { data: {}, inlineImages };
  }

  // Handle MCP CallToolResult shape ({ structuredContent, content })
  if (Array.isArray(raw.content)) {
    for (const block of raw.content) {
      if (!isRecord(block)) continue;
      if (block.type === "image" && typeof block.data === "string") {
        const mime = readString(block.mimeType) || "image/png";
        const uri = `data:${mime};base64,${block.data}`;
        if (isSafeDataImageUri(uri)) {
          inlineImages.push(uri);
        }
      }
    }
  }

  if (isRecord(raw.structuredContent)) {
    return { data: raw.structuredContent, inlineImages };
  }

  if (Array.isArray(raw.content)) {
    for (const block of raw.content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        const trimmed = block.text.trim();
        if (trimmed.startsWith("{")) {
          try {
            const parsed = JSON.parse(trimmed);
            if (isRecord(parsed)) {
              return { data: parsed, inlineImages };
            }
          } catch {
            // ignore non-JSON text block
          }
        }
      }
    }
  }

  return { data: raw, inlineImages };
}

function normalizeNode(raw: unknown): DesignNodeSnapshot | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw.id);
  const type = readString(raw.type) || "frame";
  if (!id) return null;
  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children: DesignNodeSnapshot[] = [];
  for (const child of rawChildren) {
    const parsed = normalizeNode(child);
    if (parsed) children.push(parsed);
  }
  return {
    id,
    type,
    name: readString(raw.name) || undefined,
    style: isRecord(raw.style) ? raw.style : undefined,
    content: isRecord(raw.content)
      ? {
          text: readString(raw.content.text) || undefined,
          label: readString(raw.content.label) || undefined,
          placeholder: readString(raw.content.placeholder) || undefined,
          src: readString(raw.content.src) || undefined,
        }
      : undefined,
    ...(children.length > 0 ? { children } : {}),
  };
}

function normalizeStroke(raw: unknown, idx: number): SketchStroke | null {
  if (!isRecord(raw) || !Array.isArray(raw.points)) return null;
  const points = raw.points.filter(
    (n): n is number => typeof n === "number" && Number.isFinite(n),
  );
  if (points.length < 2) return null;
  const color = readString(raw.color) || "#DC2626";
  const strokeWidth = readNumber(raw.strokeWidth, 2.5);
  const styleRaw = readString(raw.style);
  const style =
    styleRaw === "pen" || styleRaw === "marker" || styleRaw === "highlighter"
      ? styleRaw
      : "pen";
  return {
    id: readString(raw.id) || `stroke-${idx}`,
    points,
    color,
    strokeWidth,
    style,
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : undefined,
  };
}

export function normalizeToolPayload(raw: unknown): NormalizedCanvasPayload {
  const { data, inlineImages } = extractPayloadRecord(raw);
  const summary = isRecord(data.summary) ? data.summary : data;
  const decision = isRecord(data.decision) ? data.decision : null;
  const canvasState = isRecord(data.canvasState) ? data.canvasState : null;

  const projectId =
    readString(data.projectId) ||
    readString(summary.projectId) ||
    readString(decision?.projectId) ||
    null;
  const projectName =
    readString(data.projectName) ||
    readString(summary.projectName) ||
    readString(decision?.exportName) ||
    (projectId ? `Project ${projectId.slice(0, 8)}` : "Studio OS Canvas");

  const projects: CanvasProjectSummary[] = [];
  const seenProjectIds = new Set<string>();
  const rawProjects = Array.isArray(data.projects) ? data.projects : [];
  for (const rawProj of rawProjects) {
    if (!isRecord(rawProj)) continue;
    const id = readString(rawProj.id);
    if (!id || seenProjectIds.has(id)) continue;
    seenProjectIds.add(id);
    const slug = readString(rawProj.slug);
    projects.push({
      id,
      name: readString(rawProj.name) || `Project ${id.slice(0, 8)}`,
      ...(slug ? { slug } : {}),
      ...(typeof rawProj.updatedAt === "number" && Number.isFinite(rawProj.updatedAt)
        ? { updatedAt: rawProj.updatedAt }
        : {}),
    });
  }

  const canvasUrl =
    (isEditorUrl(data.canvasUrl) ? data.canvasUrl : null) ||
    (isEditorUrl(summary.canvasUrl) ? summary.canvasUrl : null) ||
    (isEditorUrl(data.resumeUrl) ? data.resumeUrl : null);

  const bpRaw =
    readString(canvasState?.activeBreakpoint) ||
    readString(summary.activeBreakpoint) ||
    readString(data.activeBreakpoint);
  const activeBreakpoint: "desktop" | "mobile" =
    bpRaw === "mobile" ? "mobile" : "desktop";

  const rendersMap = isRecord(data.renders) ? data.renders : {};
  const previewHtmlMap = isRecord(data.previewHtmlByItemId)
    ? data.previewHtmlByItemId
    : {};

  // Collect brainstorm directions & options
  const rawDirections: AnyRecord[] = [];
  const dirSources = [
    canvasState?.agentDirections,
    data.agentDirections,
    data.pendingDirections,
    data.directions,
    summary.pendingDirections,
  ];
  for (const src of dirSources) {
    if (Array.isArray(src)) {
      for (const d of src) {
        if (isRecord(d)) rawDirections.push(d);
      }
    }
  }

  const options: BrainstormOptionModel[] = [];
  const optionByArtifactId = new Map<string, BrainstormOptionModel>();
  let directionPrompt: string | null = readString(data.prompt);
  let activeDirectionId: string | null = readString(data.directionId);

  for (const dir of rawDirections) {
    const dirId = readString(dir.id);
    if (!dirId) continue;
    const pickedId = readString(dir.pickedOptionId);
    const status = readString(dir.status);
    if (dir.kind === "brainstorm" || status === "options_ready" || status === "picked") {
      if (!activeDirectionId) activeDirectionId = dirId;
      if (!directionPrompt) directionPrompt = readString(dir.prompt);
    }

    // Keep the latest round and a previously pinned round distinct, even when both offer B.
    const rounds = Array.isArray(dir.messages)
      ? dir.messages.filter(isRecord).filter((msg) => Array.isArray(msg.options) && msg.options.length)
      : [];
    if (!rounds.length && Array.isArray(dir.options)) {
      rounds.push({ id: dir.optionMessageId, options: dir.options });
    }
    const pickedMessageId = readString(dir.pickedOptionMessageId);
    const matches = pickedId ? rounds.filter((msg) =>
      (!pickedMessageId || readString(msg.id) === pickedMessageId) &&
      Array.isArray(msg.options) && msg.options.some((opt) => isRecord(opt) && opt.id === pickedId),
    ) : [];
    const pickedRound = matches.length === 1 ? matches[0] : null;
    const visible = rounds.filter((msg, index) => msg === pickedRound || index === rounds.length - 1);
    for (const msg of visible) {
      if (!Array.isArray(msg.options)) continue;
      const optionMessageId = readString(msg.id);
      for (const opt of msg.options) {
        if (!isRecord(opt)) continue;
        const id = readString(opt.id);
        const title = readString(opt.title);
        if (!id || !title) continue;
        const label = readString(opt.label) || id;
        const summaryText = readString(opt.summary) || "";
        const tradeoffs = readString(opt.tradeoffs) || undefined;
        const artifactItemId = readString(opt.artifactItemId);
        const isPicked = msg === pickedRound && pickedId === id;
        const isDimmed = msg === pickedRound && pickedId !== id;
        const model: BrainstormOptionModel = {
          id,
          label,
          title,
          summary: summaryText,
          tradeoffs,
          artifactItemId,
          directionId: dirId,
          optionMessageId,
          isPicked,
          isDimmed,
        };
        options.push(model);
        if (artifactItemId) {
          optionByArtifactId.set(artifactItemId, model);
        }
      }
    }
  }

  // Also support top-level `present_visual_options` payload (`optionItems` + `options`)
  if (Array.isArray(data.optionItems) && activeDirectionId) {
    for (const rawOptItem of data.optionItems) {
      if (!isRecord(rawOptItem)) continue;
      const optionId = readString(rawOptItem.optionId);
      const itemId = readString(rawOptItem.itemId);
      if (!optionId || !itemId || optionByArtifactId.has(itemId)) continue;
      const model: BrainstormOptionModel = {
        id: optionId,
        label: readString(rawOptItem.label) || optionId,
        title: readString(rawOptItem.title) || optionId,
        summary: readString(rawOptItem.summary) || "",
        artifactItemId: itemId,
        directionId: activeDirectionId,
        optionMessageId: readString(data.optionMessageId),
        isPicked: false,
        isDimmed: false,
      };
      options.push(model);
      optionByArtifactId.set(itemId, model);
    }
  }

  const items: CanvasItemModel[] = [];
  const comments: CanvasCommentPin[] = [];
  const sketches: CanvasSketchLayer[] = [];

  const rawFullItems = Array.isArray(canvasState?.items)
    ? canvasState.items
    : Array.isArray(data.items)
      ? data.items
      : null;

  if (rawFullItems) {
    for (const rawItem of rawFullItems) {
      if (!isRecord(rawItem)) continue;
      const id = readString(rawItem.id);
      const kind = readString(rawItem.kind);
      if (!id || !kind) continue;

      const x = readNumber(rawItem.x, 0);
      const y = readNumber(rawItem.y, 0);

      if (kind === "note") {
        if (rawItem.variant === "comment" || readString(rawItem.text)) {
          const text = readString(rawItem.text) || "";
          if (text) {
            comments.push({
              id,
              text,
              x,
              y,
              author: readString(rawItem.author) || undefined,
              resolved: rawItem.resolved === true,
              targetItemId: readString(rawItem.targetItemId) || undefined,
              targetNodeId: readString(rawItem.targetNodeId) || undefined,
              replies: Array.isArray(rawItem.replies)
                ? rawItem.replies
                    .filter(isRecord)
                    .map((r) => ({
                      id: readString(r.id) || undefined,
                      author: readString(r.author) || "Designer",
                      text: readString(r.text) || "",
                    }))
                    .filter((r) => r.text.length > 0)
                : undefined,
            });
          }
        }
        continue;
      }

      if (kind === "sketch") {
        const rawStrokes = Array.isArray(rawItem.strokes) ? rawItem.strokes : [];
        const strokes = rawStrokes
          .map((s, idx) => normalizeStroke(s, idx))
          .filter((s): s is SketchStroke => s !== null);
        sketches.push({
          id,
          name: readString(rawItem.name) || "Sketch",
          x,
          y,
          width: readNumber(rawItem.width, 120),
          height: readNumber(rawItem.height, 120),
          targetItemId: readString(rawItem.targetItemId),
          label: readString(rawItem.label),
          visible: rawItem.visible !== false,
          strokes,
        });
        continue;
      }

      if (kind === "arrow") continue;

      const renderUriCandidate = rendersMap[id] ?? rawItem.renderDataUri;
      const renderDataUri = isSafeDataImageUri(renderUriCandidate)
        ? renderUriCandidate
        : undefined;
      const previewHtmlRaw =
        typeof previewHtmlMap[id] === "string"
          ? previewHtmlMap[id]
          : typeof rawItem.previewHtml === "string"
            ? rawItem.previewHtml
            : undefined;

      if (kind === "artboard" || kind === "frame") {
        const bp = rawItem.breakpoint === "mobile" ? "mobile" : "desktop";
        const defaultW = bp === "mobile" ? 390 : 1280;
        const width = readNumber(rawItem.width, defaultW);
        const height = readNumber(rawItem.height, 800);
        const pageTree =
          kind === "artboard"
            ? normalizeNode(rawItem.pageTree)
            : normalizeNode({
                id,
                type: "frame",
                name: readString(rawItem.name) || "Frame",
                style: rawItem.style,
                children: rawItem.children,
              });
        items.push({
          id,
          kind,
          name: readString(rawItem.name) || (kind === "artboard" ? "Artboard" : "Frame"),
          x,
          y,
          width,
          height,
          breakpoint: bp,
          renderDataUri,
          previewHtml: previewHtmlRaw ? sanitizePreviewHtml(previewHtmlRaw) : undefined,
          pageTree,
          option: optionByArtifactId.get(id),
        });
        continue;
      }

      if (kind === "code") {
        const language = readString(rawItem.language) || "html";
        const codeContent = typeof rawItem.content === "string" ? rawItem.content : "";
        const previewHtml =
          previewHtmlRaw
            ? sanitizePreviewHtml(previewHtmlRaw)
            : buildHtmlPreviewDoc(language, codeContent);
        items.push({
          id,
          kind: "code",
          name: readString(rawItem.name) || "Code preview",
          x,
          y,
          width: readNumber(rawItem.width, 640),
          height: readNumber(rawItem.height, 420),
          language,
          codeContent,
          previewHtml,
          previewUrl: readString(rawItem.previewUrl) || undefined,
          renderDataUri,
          option: optionByArtifactId.get(id),
        });
        continue;
      }

      if (kind === "text") {
        const contentObj = isRecord(rawItem.content) ? rawItem.content : null;
        const textContent =
          readString(contentObj?.text) || readString(rawItem.name) || "Text";
        items.push({
          id,
          kind: "text",
          name: readString(rawItem.name) || "Text",
          x,
          y,
          width: readNumber(rawItem.width, 280),
          height: readNumber(rawItem.height, 64),
          textContent,
        });
        continue;
      }

      if (kind === "reference") {
        const rawImg = readString(rawItem.imageUrl);
        items.push({
          id,
          kind: "reference",
          name: readString(rawItem.title) || "Reference",
          x,
          y,
          width: readNumber(rawItem.width, 320),
          height: readNumber(rawItem.height, 240),
          imageUrl:
            isSafeDataImageUri(rawImg) || isSafeExternalUrl(rawImg)
              ? rawImg
              : undefined,
          weight: readString(rawItem.weight) || undefined,
          roles: Array.isArray(rawItem.roles)
            ? rawItem.roles.filter((r): r is string => typeof r === "string")
            : undefined,
          annotation: readString(rawItem.annotation) || undefined,
        });
      }
    }
  } else {
    // Summary-only payload fallback (e.g. buildCanvasSummary or present_visual_options)
    let cursorX = 0;
    const itemPosById = new Map<string, { x: number; y: number }>();
    if (Array.isArray(summary.items)) {
      for (const it of summary.items) {
        if (isRecord(it) && readString(it.id)) {
          itemPosById.set(String(it.id), {
            x: readNumber(it.x, 0),
            y: readNumber(it.y, 0),
          });
        }
      }
    }

    if (Array.isArray(summary.artboards)) {
      for (const ab of summary.artboards) {
        if (!isRecord(ab)) continue;
        const id = readString(ab.id);
        if (!id) continue;
        const bp = ab.breakpoint === "mobile" ? "mobile" : "desktop";
        const width = readNumber(ab.width, bp === "mobile" ? 390 : 1280);
        const height = readNumber(ab.height, 760);
        const pos = itemPosById.get(id) ?? { x: cursorX, y: 0 };
        cursorX = Math.max(cursorX, pos.x + width + 60);
        const renderUriCandidate = rendersMap[id] ?? ab.renderDataUri;
        items.push({
          id,
          kind: "artboard",
          name: readString(ab.name) || "Artboard",
          x: pos.x,
          y: pos.y,
          width,
          height,
          breakpoint: bp,
          renderDataUri: isSafeDataImageUri(renderUriCandidate)
            ? renderUriCandidate
            : undefined,
          previewHtml:
            typeof previewHtmlMap[id] === "string"
              ? sanitizePreviewHtml(previewHtmlMap[id] as string)
              : undefined,
          sectionNames: Array.isArray(ab.sectionNames)
            ? ab.sectionNames.filter((s): s is string => typeof s === "string")
            : undefined,
          option: optionByArtifactId.get(id),
        });
      }
    }

    if (Array.isArray(summary.codeItems)) {
      for (const code of summary.codeItems) {
        if (!isRecord(code)) continue;
        const id = readString(code.id);
        if (!id) continue;
        const width = readNumber(code.width, 640);
        const height = readNumber(code.height, 420);
        const pos = itemPosById.get(id) ?? { x: cursorX, y: 0 };
        cursorX = Math.max(cursorX, pos.x + width + 60);
        const language = readString(code.language) || "html";
        const content = typeof code.content === "string" ? code.content : "";
        items.push({
          id,
          kind: "code",
          name: readString(code.name) || "Code preview",
          x: pos.x,
          y: pos.y,
          width,
          height,
          language,
          codeContent: content,
          previewHtml:
            typeof previewHtmlMap[id] === "string"
              ? sanitizePreviewHtml(previewHtmlMap[id] as string)
              : content
                ? buildHtmlPreviewDoc(language, content)
                : undefined,
          previewUrl: readString(code.previewUrl) || undefined,
          renderDataUri: isSafeDataImageUri(rendersMap[id])
            ? (rendersMap[id] as string)
            : undefined,
          option: optionByArtifactId.get(id),
        });
      }
    }

    if (Array.isArray(data.optionItems)) {
      for (const optItem of data.optionItems) {
        if (!isRecord(optItem)) continue;
        const itemId = readString(optItem.itemId);
        if (!itemId || items.some((existing) => existing.id === itemId)) continue;
        const kind = optItem.kind === "code" ? "code" : "artboard";
        const width = readNumber(optItem.width, kind === "code" ? 640 : 1280);
        const height = readNumber(optItem.height, kind === "code" ? 420 : 800);
        items.push({
          id: itemId,
          kind,
          name: readString(optItem.title) || "Option",
          x: readNumber(optItem.x, cursorX),
          y: readNumber(optItem.y, 0),
          width,
          height,
          renderDataUri: isSafeDataImageUri(rendersMap[itemId])
            ? (rendersMap[itemId] as string)
            : undefined,
          previewHtml:
            typeof previewHtmlMap[itemId] === "string"
              ? sanitizePreviewHtml(previewHtmlMap[itemId] as string)
              : undefined,
          option: optionByArtifactId.get(itemId),
        });
      }
    }

    if (Array.isArray(summary.comments)) {
      for (const c of summary.comments) {
        if (!isRecord(c)) continue;
        const id = readString(c.id);
        const text = readString(c.text);
        if (!id || !text) continue;
        comments.push({
          id,
          text,
          x: readNumber(c.x, 40),
          y: readNumber(c.y, 40),
          author: readString(c.author) || undefined,
          resolved: c.resolved === true,
          targetItemId: readString(c.targetItemId) || undefined,
          targetNodeId: readString(c.targetNodeId) || undefined,
          replies: Array.isArray(c.replies)
            ? c.replies
                .filter(isRecord)
                .map((r) => ({
                  author: readString(r.author) || "Designer",
                  text: readString(r.text) || "",
                }))
                .filter((r) => r.text.length > 0)
            : undefined,
        });
      }
    }
  }

  // Handle single `get_render` snapshot response if no items were discovered
  if (items.length === 0) {
    const directUri =
      (isSafeDataImageUri(data.renderDataUri) ? data.renderDataUri : null) ||
      (isSafeDataImageUri(data.imageDataUri) ? data.imageDataUri : null) ||
      (typeof data.imageBase64 === "string"
        ? `data:${readString(data.mimeType) || "image/png"};base64,${data.imageBase64}`
        : null) ||
      inlineImages[0] ||
      null;
    if (directUri && isSafeDataImageUri(directUri)) {
      const targetId =
        readString(data.itemId) || readString(data.artboardId) || "render-snapshot";
      items.push({
        id: targetId,
        kind: "artboard",
        name: readString(data.name) || "Rendered Canvas",
        x: 0,
        y: 0,
        width: readNumber(data.width, 960),
        height: readNumber(data.height, 640),
        renderDataUri: directUri,
      });
    }
  }

  // Place any unattached brainstorm options as clean cards on the canvas
  const renderedIds = new Set(items.map((i) => i.id));
  let orphanX = items.reduce((max, it) => Math.max(max, it.x + it.width + 48), 0);
  for (const opt of options) {
    if (opt.artifactItemId && renderedIds.has(opt.artifactItemId)) continue;
    items.push({
      id: `option-card-${opt.directionId}-${opt.optionMessageId}-${opt.id}`,
      kind: "option",
      name: opt.title,
      x: orphanX,
      y: 0,
      width: 300,
      height: 210,
      option: opt,
    });
    orphanX += 332;
  }

  const rawSel = isRecord(data.selection)
    ? data.selection
    : isRecord(summary.selection)
      ? summary.selection
      : isRecord(canvasState?.selection)
        ? canvasState.selection
        : null;

  const decisionId =
    readString(data.decisionId) ||
    readString(summary.decisionId) ||
    readString(decision?.decisionId) ||
    null;

  return {
    revision: typeof data.revision === "number" && Number.isSafeInteger(data.revision) && data.revision >= 0
      ? data.revision : null,
    ...(data.reloadRequired === true && projectId
      ? { projectId: null, reloadProjectId: projectId }
      : { projectId }),
    projectName,
    projects,
    canCreateProject: data.canCreateProject === true,
    canvasUrl,
    activeBreakpoint,
    items,
    comments,
    sketches,
    options,
    selection: {
      itemId: readString(rawSel?.activeItemId) || null,
      nodeId: readString(rawSel?.selectedNodeId) || null,
    },
    directionPrompt,
    activeDirectionId,
    decisionId,
  };
}
