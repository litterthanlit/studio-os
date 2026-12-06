import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import {
  CanvasStage,
  type LiveFrameNavigateTarget,
  type LiveFrameOptionPick,
  type LiveFrameSpec,
} from "./CanvasStage";
import type { CommentCommitInput, SketchCommitInput } from "./RedlineOverlay";
import { Toolbar } from "./Toolbar";
import {
  normalizeToolPayload,
  type BrainstormOptionModel,
  type CanvasCommentPin,
  type CanvasSketchLayer,
  type NormalizedCanvasPayload,
  type SelectionState,
  type ToolMode,
} from "./types";
import "./styles.css";

const EMPTY_PAYLOAD: NormalizedCanvasPayload = {
  projectId: null,
  projectName: "Studio OS Canvas",
  projects: [],
  canvasUrl: null,
  activeBreakpoint: "desktop",
  items: [],
  comments: [],
  sketches: [],
  options: [],
  selection: { itemId: null, nodeId: null },
  directionPrompt: null,
  activeDirectionId: null,
};

function computeFitViewport(
  payload: NormalizedCanvasPayload,
  stageWidth: number,
  stageHeight: number,
): { pan: { x: number; y: number }; zoom: number } {
  if (payload.items.length === 0) {
    return { pan: { x: 24, y: 24 }, zoom: 1 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const item of payload.items) {
    if (item.x < minX) minX = item.x;
    if (item.y < minY) minY = item.y;
    if (item.x + item.width > maxX) maxX = item.x + item.width;
    if (item.y + item.height > maxY) maxY = item.y + item.height;
  }
  const pad = 44;
  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(120, maxY - minY);
  const availW = Math.max(200, stageWidth - pad * 2);
  const availH = Math.max(200, stageHeight - pad * 2);
  const zoom = Math.max(0.14, Math.min(1, Math.min(availW / contentW, availH / contentH)));
  const panX = (stageWidth - contentW * zoom) / 2 - minX * zoom;
  const panY = (stageHeight - contentH * zoom) / 2 - minY * zoom;
  return { pan: { x: panX, y: panY }, zoom };
}

function parseEmbedTicketResult(raw: unknown): LiveFrameSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const res = raw as Record<string, unknown>;
  if (res.isError === true) return null;

  let record: Record<string, unknown> | null = null;
  if (
    res.structuredContent &&
    typeof res.structuredContent === "object" &&
    !Array.isArray(res.structuredContent)
  ) {
    record = res.structuredContent as Record<string, unknown>;
  } else if (Array.isArray(res.content)) {
    for (const block of res.content) {
      if (
        block &&
        typeof block === "object" &&
        !Array.isArray(block) &&
        (block as Record<string, unknown>).type === "text" &&
        typeof (block as Record<string, unknown>).text === "string"
      ) {
        try {
          const parsed: unknown = JSON.parse((block as Record<string, unknown>).text as string);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            record = parsed as Record<string, unknown>;
            break;
          }
        } catch {
          // Ignore non-JSON text blocks
        }
      }
    }
  }

  if (!record) return null;
  const embedUrl = typeof record.embedUrl === "string" ? record.embedUrl.trim() : "";
  if (!embedUrl) return null;

  try {
    const parsed = new URL(embedUrl);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/embed/canvas" ||
      parsed.searchParams.has("ticket")
    ) {
      return null;
    }
  } catch {
    return null;
  }

  const rawTicket = typeof record.ticket === "string" ? record.ticket.trim() : "";
  const devBypass = record.devBypass === true;
  if (!rawTicket && !devBypass) {
    return null;
  }

  return {
    embedUrl,
    ticket: rawTicket,
  };
}

function deriveFullEditorUrl(
  canvasUrl: string | null,
  liveFrame: LiveFrameSpec | null,
  projectId: string | null,
): string | null {
  if (canvasUrl) return canvasUrl;
  if (liveFrame && projectId) {
    try {
      const parsed = new URL(liveFrame.embedUrl);
      const projectParam = parsed.searchParams.get("project") || projectId;
      return `${parsed.origin}/canvas?project=${encodeURIComponent(projectParam)}`;
    } catch {
      return null;
    }
  }
  return null;
}

function StudioCanvasApp() {
  const appRef = useRef<App | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const didInitialFitRef = useRef(false);
  const liveProjectIdRef = useRef<string | null>(null);
  const liveRequestSeqRef = useRef(0);

  const [payload, setPayload] = useState<NormalizedCanvasPayload>(EMPTY_PAYLOAD);
  const [selection, setSelection] = useState<SelectionState>({ itemId: null, nodeId: null });
  const [localComments, setLocalComments] = useState<CanvasCommentPin[]>([]);
  const [localSketches, setLocalSketches] = useState<CanvasSketchLayer[]>([]);
  const [pickedOptionIds, setPickedOptionIds] = useState<Record<string, string>>({});

  const [hostConnected, setHostConnected] = useState<boolean>(false);
  const [hostTheme, setHostTheme] = useState<"light" | "dark">(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  );
  const [liveFrameState, setLiveFrameState] = useState<{
    projectId: string;
    frame: LiveFrameSpec;
  } | null>(null);
  const [liveReadyProjectId, setLiveReadyProjectId] = useState<string | null>(null);
  const [liveFrameNavigate, setLiveFrameNavigate] = useState<LiveFrameNavigateTarget | null>(null);

  const liveFrame =
    liveFrameState && payload.projectId && liveFrameState.projectId === payload.projectId
      ? liveFrameState.frame
      : null;
  const isLiveFrameReady = Boolean(
    liveFrame && payload.projectId && liveReadyProjectId === payload.projectId,
  );

  const [mode, setMode] = useState<ToolMode>("select");
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 32, y: 40 });
  const [zoom, setZoom] = useState<number>(0.5);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [canToggleFullscreen, setCanToggleFullscreen] = useState<boolean>(true);
  const [isSubmittingAnnotation, setIsSubmittingAnnotation] = useState<boolean>(false);
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [isSwitchingProject, setIsSwitchingProject] = useState<boolean>(false);
  const [status, setStatus] = useState<{ text: string; tone: "info" | "error" } | null>(null);

  const fitPayloadInView = useCallback((targetPayload: NormalizedCanvasPayload) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const w = rect?.width && rect.width > 0 ? rect.width : 680;
    const h = rect?.height && rect.height > 0 ? rect.height : 460;
    const next = computeFitViewport(targetPayload, w, h);
    setPan(next.pan);
    setZoom(next.zoom);
  }, []);

  useEffect(() => {
    const app = new App({ name: "studio-os-canvas", version: "1.0.0" }, {});
    appRef.current = app;

    const applyHostCtx = (ctx: ReturnType<App["getHostContext"]> | undefined) => {
      if (!ctx) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        setHostTheme(ctx.theme === "dark" ? "dark" : "light");
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
      if (ctx.displayMode) {
        setIsFullscreen(ctx.displayMode === "fullscreen");
      }
      if (Array.isArray(ctx.availableDisplayModes)) {
        setCanToggleFullscreen(ctx.availableDisplayModes.includes("fullscreen"));
      }
    };

    app.ontoolinput = () => {
      setStatus({ text: "Loading canvas...", tone: "info" });
    };

    app.ontoolresult = (result) => {
      const normalized = normalizeToolPayload(result);
      setPayload((prev) => ({
        ...normalized,
        projects:
          normalized.projects.length > 0 || normalized.projectId === null
            ? normalized.projects
            : prev.projects,
      }));
      setSelection(normalized.selection);
      setLocalComments([]);
      setLocalSketches([]);
      setPickedOptionIds({});
      setStatus(null);
      if (normalized.projectId && normalized.projectId === liveProjectIdRef.current) {
        if (
          normalized.selection.itemId ||
          normalized.selection.nodeId ||
          normalized.activeDirectionId
        ) {
          setLiveFrameNavigate((prev) => ({
            projectId: normalized.projectId!,
            seq: (prev?.seq ?? 0) + 1,
            itemId: normalized.selection.itemId,
            nodeId: normalized.selection.nodeId,
            directionId: normalized.activeDirectionId,
          }));
        }
      } else {
        setLiveFrameNavigate(null);
      }
      if (!didInitialFitRef.current && normalized.items.length > 0) {
        didInitialFitRef.current = true;
        requestAnimationFrame(() => fitPayloadInView(normalized));
      }
    };

    app.ontoolcancelled = (params) => {
      setStatus({
        text: params.reason ? `Cancelled: ${params.reason}` : "Cancelled",
        tone: "info",
      });
    };

    app.onhostcontextchanged = (ctx) => {
      applyHostCtx(ctx);
    };

    let active = true;
    app
      .connect()
      .then(() => {
        if (!active) return;
        applyHostCtx(app.getHostContext());
        setHostConnected(true);
      })
      .catch(() => {
        // Standalone browser preview or non-MCP parent: keep responsive with system theme
      });

    return () => {
      active = false;
      void app.close().catch(() => undefined);
    };
  }, [fitPayloadInView]);

  useEffect(() => {
    const projectId = payload.projectId;
    if (!projectId) {
      liveProjectIdRef.current = null;
      liveRequestSeqRef.current += 1;
      return;
    }
    if (!hostConnected) return;
    if (liveProjectIdRef.current === projectId) return;

    const app = appRef.current;
    if (!app || app.getHostCapabilities()?.serverTools === undefined) {
      liveProjectIdRef.current = projectId;
      return;
    }

    const requestSeq = ++liveRequestSeqRef.current;
    liveProjectIdRef.current = projectId;

    const args: Record<string, unknown> = { projectId };
    if (payload.selection.itemId) args.itemId = payload.selection.itemId;
    if (payload.selection.nodeId) args.nodeId = payload.selection.nodeId;
    if (payload.activeDirectionId) args.directionId = payload.activeDirectionId;

    void app
      .callServerTool({
        name: "app_create_embed_ticket",
        arguments: args,
      })
      .then((res) => {
        if (requestSeq !== liveRequestSeqRef.current) return;
        const parsed = parseEmbedTicketResult(res);
        if (!parsed) {
          setLiveFrameState(null);
          setLiveReadyProjectId(null);
          return;
        }
        setLiveReadyProjectId(null);
        setLiveFrameState({ projectId, frame: parsed });
      })
      .catch(() => {
        if (requestSeq !== liveRequestSeqRef.current) return;
        setLiveFrameState(null);
        setLiveReadyProjectId(null);
      });
  }, [
    hostConnected,
    payload.activeDirectionId,
    payload.projectId,
    payload.selection.itemId,
    payload.selection.nodeId,
  ]);

  const effectiveItems = useMemo(() => {
    if (Object.keys(pickedOptionIds).length === 0) return payload.items;
    return payload.items.map((item) => {
      if (!item.option) return item;
      const pickedForDir = pickedOptionIds[item.option.directionId];
      if (!pickedForDir) return item;
      const isPicked = item.option.id === pickedForDir;
      return {
        ...item,
        option: {
          ...item.option,
          isPicked,
          isDimmed: !isPicked,
        },
      };
    });
  }, [payload.items, pickedOptionIds]);

  const effectiveComments = useMemo(
    () => [...payload.comments, ...localComments],
    [localComments, payload.comments],
  );

  const effectiveSketches = useMemo(
    () => [...payload.sketches, ...localSketches],
    [localSketches, payload.sketches],
  );

  const handleSelect = useCallback(
    async (itemId: string, nodeId: string | null = null) => {
      setSelection({ itemId, nodeId });
      const app = appRef.current;
      const projectId = payload.projectId;
      const caps = app?.getHostCapabilities();
      if (!app || !projectId || !caps) return;

      const selectedItem = payload.items.find((it) => it.id === itemId);

      try {
        if (caps.serverTools !== undefined) {
          const res = await app.callServerTool({
            name: "select_on_canvas",
            arguments: {
              projectId,
              itemId,
              ...(nodeId ? { nodeId } : {}),
            },
          });
          if (res.isError) {
            setStatus({ text: "Could not sync selection", tone: "error" });
          }
        }
      } catch {
        // Host may reject or tool may be unavailable
      }

      try {
        if (caps.updateModelContext) {
          const label = selectedItem?.name || itemId;
          const contextText = nodeId
            ? `Selected node ${nodeId} inside ${label} (${itemId}) on Studio OS canvas (project ${projectId}).`
            : `Selected item ${label} (${itemId}) on Studio OS canvas (project ${projectId}).`;
          await app.updateModelContext({
            content: [{ type: "text", text: contextText }],
          });
        }
      } catch {
        // Ignore if host rejects or lacks updateModelContext
      }
    },
    [payload.items, payload.projectId],
  );

  const handlePickOption = useCallback(
    async (option: BrainstormOptionModel) => {
      const app = appRef.current;
      const projectId = payload.projectId;
      setPickingOptionId(option.id);
      setPickedOptionIds((prev) => ({ ...prev, [option.directionId]: option.id }));
      setStatus({ text: `Picked ${option.label}: ${option.title}`, tone: "info" });

      try {
        if (app && projectId && app.getHostCapabilities()) {
          const res = await app.callServerTool({
            name: "app_pick_brainstorm_option",
            arguments: {
              projectId,
              directionId: option.directionId,
              optionId: option.id,
            },
          });
          if (res.isError) {
            setStatus({ text: "Failed to save picked option", tone: "error" });
          }
        }
      } catch {
        setStatus({ text: "Failed to save picked option", tone: "error" });
      } finally {
        setPickingOptionId(null);
      }

      try {
        if (app && app.getHostCapabilities()?.message) {
          await app.sendMessage({
            role: "user",
            content: [
              {
                type: "text",
                text: `I picked brainstorm option ${option.label} (${option.title}) for direction ${option.directionId}.`,
              },
            ],
          });
        }
      } catch {
        // Ignore if message capability is unavailable (e.g. global view)
      }
    },
    [payload.projectId],
  );

  const handleCommitSketch = useCallback(
    async (input: SketchCommitInput) => {
      const optimistic: CanvasSketchLayer = {
        id: `local-sketch-${Date.now().toString(36)}`,
        name: "Redline",
        x: input.x,
        y: input.y,
        width: input.width,
        height: input.height,
        targetItemId: input.targetItemId,
        visible: true,
        strokes: [input.stroke],
      };
      setLocalSketches((prev) => [...prev, optimistic]);

      const app = appRef.current;
      const projectId = payload.projectId;
      if (!app || !projectId || !app.getHostCapabilities()) return;

      setIsSubmittingAnnotation(true);
      try {
        const res = await app.callServerTool({
          name: "app_add_canvas_annotation",
          arguments: {
            projectId,
            kind: "sketch",
            ...(input.targetItemId ? { targetItemId: input.targetItemId } : {}),
            x: input.x,
            y: input.y,
            width: input.width,
            height: input.height,
            stroke: input.stroke,
          },
        });
        if (res.isError) {
          setStatus({ text: "Failed to save redline sketch", tone: "error" });
        } else {
          setStatus({ text: "Redline saved to canvas", tone: "info" });
        }
      } catch {
        setStatus({ text: "Failed to save redline sketch", tone: "error" });
      } finally {
        setIsSubmittingAnnotation(false);
      }
    },
    [payload.projectId],
  );

  const handleCommitComment = useCallback(
    async (input: CommentCommitInput) => {
      const optimistic: CanvasCommentPin = {
        id: `local-comment-${Date.now().toString(36)}`,
        text: input.text,
        x: input.x,
        y: input.y,
        author: "You",
        targetItemId: input.targetItemId,
      };
      setLocalComments((prev) => [...prev, optimistic]);

      const app = appRef.current;
      const projectId = payload.projectId;
      if (!app || !projectId || !app.getHostCapabilities()) return;

      setIsSubmittingAnnotation(true);
      try {
        const res = await app.callServerTool({
          name: "app_add_canvas_annotation",
          arguments: {
            projectId,
            kind: "comment",
            x: input.x,
            y: input.y,
            text: input.text,
            ...(input.targetItemId ? { targetItemId: input.targetItemId } : {}),
          },
        });
        if (res.isError) {
          setStatus({ text: "Failed to post comment", tone: "error" });
        } else {
          setStatus({ text: "Comment pinned to canvas", tone: "info" });
        }
      } catch {
        setStatus({ text: "Failed to post comment", tone: "error" });
      } finally {
        setIsSubmittingAnnotation(false);
      }
    },
    [payload.projectId],
  );

  const handleSelectProject = useCallback(
    async (nextProjectId: string) => {
      if (!nextProjectId || nextProjectId === payload.projectId) return;
      const app = appRef.current;
      if (!app || app.getHostCapabilities()?.serverTools === undefined) {
        return;
      }

      setIsSwitchingProject(true);
      setStatus({ text: "Switching project...", tone: "info" });
      try {
        const res = await app.callServerTool({
          name: "open_canvas",
          arguments: { projectId: nextProjectId },
        });
        if (res.isError) {
          setStatus({ text: "Failed to switch project", tone: "error" });
          return;
        }
        const normalized = normalizeToolPayload(res);
        const next: NormalizedCanvasPayload =
          normalized.projects.length > 0
            ? normalized
            : { ...normalized, projects: payload.projects };
        liveProjectIdRef.current = null;
        liveRequestSeqRef.current += 1;
        setLiveFrameState(null);
        setLiveReadyProjectId(null);
        setLiveFrameNavigate(null);
        setPayload(next);
        setSelection(next.selection);
        setLocalComments([]);
        setLocalSketches([]);
        setPickedOptionIds({});
        setStatus(null);
        didInitialFitRef.current = true;
        requestAnimationFrame(() => fitPayloadInView(next));
      } catch {
        setStatus({ text: "Failed to switch project", tone: "error" });
      } finally {
        setIsSwitchingProject(false);
      }
    },
    [fitPayloadInView, payload.projectId, payload.projects],
  );

  const handleToggleFullscreen = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    const requested = isFullscreen ? "inline" : "fullscreen";
    try {
      const result = await app.requestDisplayMode({ mode: requested });
      setIsFullscreen(result.mode === "fullscreen");
    } catch {
      setStatus({ text: "Display mode change not supported by host", tone: "info" });
    }
  }, [isFullscreen]);

  const fullEditorUrl = useMemo(
    () => deriveFullEditorUrl(payload.canvasUrl, liveFrame, payload.projectId),
    [liveFrame, payload.canvasUrl, payload.projectId],
  );

  const openExternalUrl = useCallback(async (url: string) => {
    const app = appRef.current;
    if (app && app.getHostCapabilities()) {
      try {
        const result = await app.openLink({ url });
        if (result.isError) {
          setStatus({ text: "Host blocked opening external editor link", tone: "error" });
        }
        return;
      } catch {
        setStatus({ text: "Could not open external editor link", tone: "error" });
        return;
      }
    }
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }, []);

  const handleOpenFullEditor = useCallback(async () => {
    if (!fullEditorUrl) return;
    await openExternalUrl(fullEditorUrl);
  }, [fullEditorUrl, openExternalUrl]);

  const handleLiveFrameReady = useCallback(() => {
    setLiveReadyProjectId(payload.projectId);
    setStatus(null);
  }, [payload.projectId]);

  const handleLiveFrameFallback = useCallback(() => {
    setLiveFrameState(null);
    setLiveReadyProjectId(null);
  }, []);

  const handleLiveFrameSelectionChange = useCallback(
    async ({
      activeItemId,
      selectedNodeId,
    }: {
      activeItemId: string | null;
      selectedNodeId: string | null;
    }) => {
      setSelection({ itemId: activeItemId, nodeId: selectedNodeId });
      const app = appRef.current;
      const projectId = payload.projectId;
      if (!app || !projectId) return;
      if (!app.getHostCapabilities()?.updateModelContext) return;
      try {
        const contextText = !activeItemId
          ? `Selection cleared on Studio OS canvas (project ${projectId}).`
          : selectedNodeId
            ? `Selected node ${selectedNodeId} inside ${activeItemId} on Studio OS canvas (project ${projectId}).`
            : `Selected item ${activeItemId} on Studio OS canvas (project ${projectId}).`;
        await app.updateModelContext({
          content: [{ type: "text", text: contextText }],
        });
      } catch {
        // Ignore if host rejects model context updates
      }
    },
    [payload.projectId],
  );

  const handleLiveFrameOptionPicked = useCallback(async (pick: LiveFrameOptionPick) => {
    const app = appRef.current;
    if (!app || !app.getHostCapabilities()?.message) return;
    const summary =
      pick.label && pick.title
        ? `${pick.label} (${pick.title})`
        : pick.title || pick.label || pick.optionId;
    try {
      await app.sendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: `I picked brainstorm option ${summary} for direction ${pick.directionId}.`,
          },
        ],
      });
    } catch {
      // Ignore if message capability is unavailable
    }
  }, []);

  return (
    <div
      className="sos-app-shell"
      data-display-mode={isFullscreen ? "fullscreen" : "inline"}
    >
      <Toolbar
        projectName={payload.projectName}
        projects={payload.projects}
        currentProjectId={payload.projectId}
        isSwitchingProject={isSwitchingProject}
        isLiveCanvasActive={isLiveFrameReady}
        zoom={zoom}
        mode={mode}
        isFullscreen={isFullscreen}
        canToggleFullscreen={canToggleFullscreen}
        canvasUrl={fullEditorUrl}
        onSelectProject={(nextId) => void handleSelectProject(nextId)}
        onModeChange={setMode}
        onFitView={() => fitPayloadInView(payload)}
        onToggleFullscreen={() => void handleToggleFullscreen()}
        onOpenFullEditor={() => void handleOpenFullEditor()}
      />

      <CanvasStage
        items={effectiveItems}
        comments={effectiveComments}
        sketches={effectiveSketches}
        selection={selection}
        mode={mode}
        pan={pan}
        zoom={zoom}
        stageRef={stageRef}
        liveFrame={liveFrame}
        liveFrameTheme={hostTheme}
        liveFrameNavigate={
          liveFrameNavigate &&
          payload.projectId &&
          liveFrameNavigate.projectId === payload.projectId
            ? liveFrameNavigate
            : null
        }
        isSubmittingAnnotation={isSubmittingAnnotation}
        pickingOptionId={pickingOptionId}
        onPanZoomChange={(nextPan, nextZoom) => {
          setPan(nextPan);
          setZoom(nextZoom);
        }}
        onFitView={() => fitPayloadInView(payload)}
        onSelect={(itemId, nodeId) => void handleSelect(itemId, nodeId ?? null)}
        onPickOption={(opt) => void handlePickOption(opt)}
        onCommitSketch={handleCommitSketch}
        onCommitComment={handleCommitComment}
        onExitOverlayMode={() => setMode("select")}
        onLiveFrameReady={handleLiveFrameReady}
        onLiveFrameFallback={handleLiveFrameFallback}
        onLiveFrameSelectionChange={(sel) => void handleLiveFrameSelectionChange(sel)}
        onLiveFrameOptionPicked={(pick) => void handleLiveFrameOptionPicked(pick)}
        onLiveFrameOpenExternal={(url) => void openExternalUrl(url)}
      />

      {status && (
        <div
          className="sos-status-pill"
          data-tone={status.tone}
          role="status"
          aria-live="polite"
        >
          <span>{status.text}</span>
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <StudioCanvasApp />
    </StrictMode>,
  );
}
