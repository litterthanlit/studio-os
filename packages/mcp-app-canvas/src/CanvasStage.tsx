/* eslint-disable @next/next/no-img-element */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  buildSmoothPathD,
  RedlineOverlay,
  type CommentCommitInput,
  type SketchCommitInput,
} from "./RedlineOverlay";
import { hasSavedPickFields, type SavedOptionPick } from "./option-picks";
import type {
  BrainstormOptionModel,
  CanvasCommentPin,
  CanvasItemModel,
  CanvasSketchLayer,
  DesignNodeSnapshot,
  SelectionState,
  ToolMode,
} from "./types";

export type LiveFrameSpec = {
  embedUrl: string;
  ticket: string;
};

export type LiveFrameNavigateTarget = {
  projectId: string;
  seq: number;
  itemId?: string | null;
  nodeId?: string | null;
  directionId?: string | null;
};

export type LiveFrameOptionPick = SavedOptionPick;

export type CanvasStageProps = {
  items: readonly CanvasItemModel[];
  comments: readonly CanvasCommentPin[];
  sketches: readonly CanvasSketchLayer[];
  selection: SelectionState;
  mode: ToolMode;
  pan: { x: number; y: number };
  zoom: number;
  stageRef: React.RefObject<HTMLDivElement | null>;
  liveFrame?: LiveFrameSpec | null;
  liveFrameTheme?: "light" | "dark";
  liveFrameNavigate?: LiveFrameNavigateTarget | null;
  isSubmittingAnnotation: boolean;
  pickingOptionId: string | null;
  onPanZoomChange: (nextPan: { x: number; y: number }, nextZoom: number) => void;
  onFitView: () => void;
  onSelect: (itemId: string, nodeId?: string | null) => void;
  onPickOption: (option: BrainstormOptionModel) => void;
  onCommitSketch: (input: SketchCommitInput) => Promise<void>;
  onCommitComment: (input: CommentCommitInput) => Promise<void>;
  onExitOverlayMode: () => void;
  onLiveFrameReady?: () => void;
  onLiveFrameFallback?: (reason: "timeout" | "invalid-url" | "auth-error") => void;
  onLiveFrameSelectionChange?: (selection: {
    activeItemId: string | null;
    selectedNodeId: string | null;
  }) => void;
  onLiveFrameOptionPicked?: (pick: LiveFrameOptionPick) => void;
  onLiveFrameOpenExternal?: (url: string) => void;
};

const MIN_ZOOM = 0.12;
const MAX_ZOOM = 3;
const LIVE_FRAME_READY_TIMEOUT_MS = 5000;

function parseSafeEmbedOrigin(embedUrl: string): string | null {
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
    return parsed.origin;
  } catch {
    return null;
  }
}

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

function readStyleString(style: Record<string, unknown> | undefined, key: string): string | undefined {
  const val = style?.[key];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

function readStyleNumber(style: Record<string, unknown> | undefined, key: string): number | undefined {
  const val = style?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function nodeBoxStyle(node: DesignNodeSnapshot, isRoot: boolean): CSSProperties {
  const s = node.style;
  const bg =
    readStyleString(s, "backgroundColor") ??
    readStyleString(s, "background") ??
    (node.type === "button" ? "#4B57DB" : undefined);
  const fg =
    readStyleString(s, "color") ??
    (node.type === "button" ? "#FFFFFF" : undefined);
  const borderColor = readStyleString(s, "borderColor");
  const borderWidth = readStyleNumber(s, "borderWidth");
  const radius = readStyleNumber(s, "borderRadius");
  const padding = readStyleNumber(s, "padding");
  const gap = readStyleNumber(s, "gap");
  const direction = readStyleString(s, "flexDirection");
  const display = readStyleString(s, "display");
  const fontSize = readStyleNumber(s, "fontSize");
  const fontWeight = readStyleNumber(s, "fontWeight");

  return {
    display: display === "grid" ? "grid" : "flex",
    flexDirection: direction === "row" ? "row" : "column",
    gap: gap !== undefined ? `${Math.min(gap, 32)}px` : "6px",
    padding:
      padding !== undefined
        ? `${Math.min(padding, 36)}px`
        : isRoot
          ? "16px"
          : node.type === "button"
            ? "6px 12px"
            : "6px",
    background: bg,
    color: fg,
    border:
      borderColor || borderWidth
        ? `${borderWidth ?? 1}px solid ${borderColor ?? "rgba(0,0,0,0.12)"}`
        : node.children && node.children.length > 0 && !isRoot
          ? "1px solid rgba(0,0,0,0.06)"
          : undefined,
    borderRadius:
      radius !== undefined
        ? `${Math.min(radius, 24)}px`
        : node.type === "button" || node.type === "input"
          ? "6px"
          : "4px",
    fontSize: fontSize !== undefined ? `${Math.max(10, Math.min(fontSize, 28))}px` : undefined,
    fontWeight: fontWeight !== undefined ? fontWeight : undefined,
    minHeight: node.type === "divider" ? "1px" : undefined,
    flex: isRoot ? "1 1 auto" : undefined,
    overflow: "hidden",
  };
}

function DesignNodeBox({
  node,
  itemId,
  selectedNodeId,
  depth,
  onSelect,
}: {
  node: DesignNodeSnapshot;
  itemId: string;
  selectedNodeId: string | null;
  depth: number;
  onSelect: (itemId: string, nodeId: string) => void;
}) {
  const isSelected = selectedNodeId === node.id;
  const label =
    node.content?.text ||
    node.content?.label ||
    node.content?.placeholder ||
    null;

  if (node.type === "divider") {
    return (
      <div
        className="sos-node-box"
        data-node-id={node.id}
        data-node-selected={isSelected ? "true" : "false"}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(itemId, node.id);
        }}
        style={{
          height: 1,
          background: readStyleString(node.style, "backgroundColor") ?? "rgba(0,0,0,0.12)",
          margin: "4px 0",
        }}
      />
    );
  }

  return (
    <div
      className="sos-node-box"
      data-node-id={node.id}
      data-node-selected={isSelected ? "true" : "false"}
      style={nodeBoxStyle(node, depth === 0)}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(itemId, node.id);
      }}
      title={`${node.name || node.type} (${node.id})`}
    >
      {label && (
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
            lineHeight: 1.35,
          }}
        >
          {label}
        </span>
      )}
      {!label && (!node.children || node.children.length === 0) && (
        <span style={{ fontSize: 10, opacity: 0.55 }}>
          {node.name || node.type}
        </span>
      )}
      {depth < 6 &&
        node.children?.slice(0, 24).map((child) => (
          <DesignNodeBox
            key={child.id}
            node={child}
            itemId={itemId}
            selectedNodeId={selectedNodeId}
            depth={depth + 1}
            onSelect={onSelect}
          />
        ))}
    </div>
  );
}

function ReferenceCard({ item }: { item: CanvasItemModel }) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className="sos-item-body sos-item-body-dark"
      style={{ display: "flex", flexDirection: "column" }}
    >
      {item.imageUrl && !imgFailed ? (
        <img
          src={item.imageUrl}
          alt={item.name}
          className="sos-render-img"
          style={{ flex: 1, minHeight: 0, objectFit: "cover" }}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 14,
            textAlign: "center",
            gap: 4,
            color: "var(--sos-text-muted)",
          }}
        >
          <span style={{ fontWeight: 600, color: "var(--sos-text-primary)" }}>
            {item.name}
          </span>
          {item.weight && <span>Weight: {item.weight}</span>}
          {item.roles && item.roles.length > 0 && (
            <span>Roles: {item.roles.join(", ")}</span>
          )}
        </div>
      )}
      {item.annotation && (
        <div
          style={{
            padding: "6px 10px",
            fontSize: 11,
            borderTop: "1px solid var(--sos-divider)",
            color: "var(--sos-text-secondary)",
            background: "var(--sos-surface)",
          }}
        >
          {item.annotation}
        </div>
      )}
    </div>
  );
}

export function CanvasStage({
  items,
  comments,
  sketches,
  selection,
  mode,
  pan,
  zoom,
  stageRef,
  liveFrame = null,
  liveFrameTheme,
  liveFrameNavigate = null,
  isSubmittingAnnotation,
  pickingOptionId,
  onPanZoomChange,
  onFitView,
  onSelect,
  onPickOption,
  onCommitSketch,
  onCommitComment,
  onExitOverlayMode,
  onLiveFrameReady,
  onLiveFrameFallback,
  onLiveFrameSelectionChange,
  onLiveFrameOptionPicked,
  onLiveFrameOpenExternal,
}: CanvasStageProps) {
  const [isPanning, setIsPanning] = useState(false);
  const [openCommentId, setOpenCommentId] = useState<string | null>(null);
  const [readyFrameUrl, setReadyFrameUrl] = useState<string | null>(null);
  const liveIframeRef = useRef<HTMLIFrameElement | null>(null);
  const liveReadyReceivedRef = useRef<boolean>(false);
  const lastDispatchedNavSeqRef = useRef<number>(0);
  const liveThemeRef = useRef<"light" | "dark" | undefined>(liveFrameTheme);
  const liveCallbacksRef = useRef({
    onLiveFrameReady,
    onLiveFrameFallback,
    onLiveFrameSelectionChange,
    onLiveFrameOptionPicked,
    onLiveFrameOpenExternal,
  });

  useEffect(() => {
    liveThemeRef.current = liveFrameTheme;
  }, [liveFrameTheme]);

  useEffect(() => {
    liveCallbacksRef.current = {
      onLiveFrameReady,
      onLiveFrameFallback,
      onLiveFrameSelectionChange,
      onLiveFrameOptionPicked,
      onLiveFrameOpenExternal,
    };
  }, [
    onLiveFrameFallback,
    onLiveFrameOpenExternal,
    onLiveFrameOptionPicked,
    onLiveFrameReady,
    onLiveFrameSelectionChange,
  ]);

  const liveEmbedOrigin = useMemo(
    () => (liveFrame ? parseSafeEmbedOrigin(liveFrame.embedUrl) : null),
    [liveFrame],
  );
  const isLiveFrameReady = Boolean(
    liveFrame && liveEmbedOrigin && readyFrameUrl === liveFrame.embedUrl,
  );

  const postEmbedInitToLiveFrame = useCallback(() => {
    if (!liveFrame || !liveEmbedOrigin) return;
    const frameWindow = liveIframeRef.current?.contentWindow;
    if (!frameWindow) return;
    frameWindow.postMessage(
      {
        type: "studio-os:embed-init",
        ...(liveFrame.ticket ? { ticket: liveFrame.ticket } : {}),
        ...(liveThemeRef.current ? { theme: liveThemeRef.current } : {}),
        hostKind: "mcp-app",
      },
      liveEmbedOrigin,
    );
  }, [liveEmbedOrigin, liveFrame]);

  useEffect(() => {
    liveReadyReceivedRef.current = false;
    lastDispatchedNavSeqRef.current = 0;
    if (!liveFrame) {
      return;
    }
    if (!liveEmbedOrigin) {
      liveCallbacksRef.current.onLiveFrameFallback?.("invalid-url");
      return;
    }

    let settled = false;
    let ticketSentAfterReady = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      liveCallbacksRef.current.onLiveFrameFallback?.("timeout");
    }, LIVE_FRAME_READY_TIMEOUT_MS);

    const handleMessage = (event: MessageEvent) => {
      const frameWindow = liveIframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      if (event.origin !== liveEmbedOrigin) return;
      const data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const record = data as Record<string, unknown>;

      if (record.type === "studio-os:embed-ready") {
        liveReadyReceivedRef.current = true;
        // Hand over the single-use ticket once; keep the fallback timer active until
        // the child confirms sign-in succeeded and the canvas mounted (`canvas-ready`).
        if (!ticketSentAfterReady) {
          ticketSentAfterReady = true;
          postEmbedInitToLiveFrame();
        }
        return;
      }

      if (record.type === "studio-os:canvas-ready") {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          setReadyFrameUrl(liveFrame.embedUrl);
          liveCallbacksRef.current.onLiveFrameReady?.();
        }
        return;
      }

      if (record.type === "studio-os:embed-error") {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          liveCallbacksRef.current.onLiveFrameFallback?.("auth-error");
        }
        return;
      }

      if (record.type === "studio-os:selection-changed") {
        const activeItemId =
          typeof record.activeItemId === "string" ? record.activeItemId : null;
        const selectedNodeId =
          typeof record.selectedNodeId === "string" ? record.selectedNodeId : null;
        liveCallbacksRef.current.onLiveFrameSelectionChange?.({
          activeItemId,
          selectedNodeId,
        });
        return;
      }

      if (record.type === "studio-os:option-picked") {
        if (hasSavedPickFields(record)) {
          liveCallbacksRef.current.onLiveFrameOptionPicked?.({
            directionId: record.directionId,
            optionId: record.optionId,
            pickedOptionMessageId: record.pickedOptionMessageId,
            revision: record.revision,
            ...(typeof record.label === "string" ? { label: record.label } : {}),
            ...(typeof record.title === "string" ? { title: record.title } : {}),
          });
        }
        return;
      }

      if (record.type === "studio-os:open-external" && typeof record.url === "string") {
        try {
          const parsed = new URL(record.url);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            liveCallbacksRef.current.onLiveFrameOpenExternal?.(parsed.toString());
          }
        } catch {
          // Ignore malformed external URLs
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener("message", handleMessage);
    };
  }, [liveEmbedOrigin, liveFrame, postEmbedInitToLiveFrame]);

  useEffect(() => {
    if (!isLiveFrameReady || !liveEmbedOrigin || !liveFrameTheme) return;
    const frameWindow = liveIframeRef.current?.contentWindow;
    if (!frameWindow) return;
    frameWindow.postMessage(
      {
        type: "studio-os:theme-change",
        theme: liveFrameTheme,
      },
      liveEmbedOrigin,
    );
  }, [isLiveFrameReady, liveEmbedOrigin, liveFrameTheme]);

  useEffect(() => {
    if (!isLiveFrameReady || !liveEmbedOrigin || !liveFrameNavigate) return;
    if (liveFrameNavigate.seq === lastDispatchedNavSeqRef.current) return;
    const frameWindow = liveIframeRef.current?.contentWindow;
    if (!frameWindow) return;
    lastDispatchedNavSeqRef.current = liveFrameNavigate.seq;
    const payload: Record<string, unknown> = { type: "studio-os:navigate" };
    if (liveFrameNavigate.itemId) payload.itemId = liveFrameNavigate.itemId;
    if (liveFrameNavigate.nodeId) payload.nodeId = liveFrameNavigate.nodeId;
    if (liveFrameNavigate.directionId) payload.directionId = liveFrameNavigate.directionId;
    if (Object.keys(payload).length > 1) {
      frameWindow.postMessage(payload, liveEmbedOrigin);
    }
  }, [isLiveFrameReady, liveEmbedOrigin, liveFrameNavigate]);
  const panOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  const itemById = useMemo(() => {
    const map = new Map<string, CanvasItemModel>();
    for (const item of items) map.set(item.id, item);
    return map;
  }, [items]);

  const invZoom = 1 / Math.max(zoom, 0.2);

  // Attach native non-passive wheel listener for smooth cursor-anchored zoom
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0022);
      const nextZoom = clampZoom(zoom * factor);
      const scaleRatio = nextZoom / zoom;
      const nextPan = {
        x: cx - (cx - pan.x) * scaleRatio,
        y: cy - (cy - pan.y) * scaleRatio,
      };
      onPanZoomChange(nextPan, nextZoom);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onPanZoomChange, pan.x, pan.y, stageRef, zoom]);

  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (mode !== "select" && e.button !== 1) return;
      if (e.button !== 0 && e.button !== 1) return;
      setOpenCommentId(null);
      e.currentTarget.setPointerCapture(e.pointerId);
      panOriginRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        panX: pan.x,
        panY: pan.y,
        moved: false,
      };
      setIsPanning(true);
    },
    [mode, pan.x, pan.y],
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = panOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      const dx = e.clientX - origin.startX;
      const dy = e.clientY - origin.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        origin.moved = true;
      }
      onPanZoomChange({ x: origin.panX + dx, y: origin.panY + dy }, zoom);
    },
    [onPanZoomChange, zoom],
  );

  const handleStagePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = panOriginRef.current;
    if (origin && origin.pointerId === e.pointerId) {
      panOriginRef.current = null;
      setIsPanning(false);
    }
  }, []);

  const stepZoom = useCallback(
    (multiplier: number) => {
      const rect = stageRef.current?.getBoundingClientRect();
      const cx = (rect?.width ?? 640) / 2;
      const cy = (rect?.height ?? 420) / 2;
      const nextZoom = clampZoom(zoom * multiplier);
      const ratio = nextZoom / zoom;
      onPanZoomChange(
        {
          x: cx - (cx - pan.x) * ratio,
          y: cy - (cy - pan.y) * ratio,
        },
        nextZoom,
      );
    },
    [onPanZoomChange, pan.x, pan.y, stageRef, zoom],
  );

  const hasContent =
    items.length > 0 || comments.length > 0 || sketches.length > 0;

  return (
    <div
      ref={stageRef}
      className="sos-stage"
      data-mode={mode}
      data-panning={isPanning ? "true" : "false"}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
    >
      {!hasContent ? (
        <div className="sos-empty-state">
          <div className="sos-empty-title">Studio OS Canvas Ready</div>
          <div className="sos-empty-sub">
            Waiting for tool results. Artboards, live previews, brainstorm
            options, pinned comments, and redlines appear here interactively.
          </div>
        </div>
      ) : (
        <div
          className="sos-world"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {items.map((item) => {
            const isSelected = selection.itemId === item.id;
            const opt = item.option;
            return (
              <div
                key={item.id}
                className="sos-item"
                data-item-id={item.id}
                data-selected={isSelected ? "true" : "false"}
                data-dimmed={opt?.isDimmed ? "true" : "false"}
                style={{
                  left: item.x,
                  top: item.y,
                  width: item.width,
                  height: item.height,
                }}
                onPointerDown={(e) => {
                  if (mode === "select" && e.button === 0) {
                    e.stopPropagation();
                  }
                }}
                onClick={(e) => {
                  if (mode !== "select") return;
                  e.stopPropagation();
                  onSelect(item.id, null);
                }}
              >
                <div
                  className="sos-item-header"
                  style={{ transform: `scale(${invZoom})` }}
                >
                  {opt ? (
                    <div
                      className="sos-option-bar"
                      data-picked={opt.isPicked ? "true" : "false"}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="sos-option-label">{opt.label}</span>
                      <span className="sos-item-title" title={opt.summary}>
                        {opt.title}
                      </span>
                      <button
                        type="button"
                        className="sos-pick-btn"
                        data-picked={opt.isPicked ? "true" : "false"}
                        disabled={pickingOptionId !== null || !opt.optionMessageId || opt.isPicked}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPickOption(opt);
                        }}
                      >
                        {opt.isPicked ? "Picked" : "Pick this"}
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="sos-item-title">{item.name}</span>
                      <span className="sos-item-meta">
                        {item.breakpoint ?? item.kind}
                      </span>
                    </>
                  )}
                </div>

                {item.kind === "option" && opt ? (
                  <div className="sos-item-body sos-item-body-dark">
                    <div className="sos-option-card">
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                          <span className="sos-option-label">{opt.label}</span>
                          <h3 className="sos-option-card-title">{opt.title}</h3>
                        </div>
                        <p className="sos-option-card-summary">{opt.summary}</p>
                      </div>
                      <div>
                        {opt.tradeoffs && (
                          <p className="sos-option-card-tradeoffs">{opt.tradeoffs}</p>
                        )}
                        <div style={{ marginTop: 10 }}>
                          <button
                            type="button"
                            className="sos-pick-btn"
                            data-picked={opt.isPicked ? "true" : "false"}
                            disabled={pickingOptionId !== null || !opt.optionMessageId || opt.isPicked}
                            onClick={(e) => {
                              e.stopPropagation();
                              onPickOption(opt);
                            }}
                          >
                            {opt.isPicked ? "Picked" : "Pick this"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : item.kind === "reference" ? (
                  <ReferenceCard item={item} />
                ) : item.kind === "text" ? (
                  <div
                    className="sos-item-body sos-item-body-dark"
                    style={{ padding: 12, color: "var(--sos-text-primary)" }}
                  >
                    {item.textContent || item.name}
                  </div>
                ) : item.renderDataUri ? (
                  <div className="sos-item-body">
                    <img
                      src={item.renderDataUri}
                      alt={item.name}
                      className="sos-render-img"
                    />
                  </div>
                ) : item.previewHtml ? (
                  <div className="sos-item-body">
                    <iframe
                      className="sos-preview-iframe"
                      sandbox="allow-scripts"
                      title={item.name}
                      srcDoc={item.previewHtml}
                      style={{ pointerEvents: mode === "select" ? "auto" : "none" }}
                    />
                  </div>
                ) : item.kind === "code" ? (
                  <div className="sos-item-body">
                    <div className="sos-code-preview">
                      <div className="sos-code-bar">
                        <span>{item.name}</span>
                        <span>{item.language || "code"}</span>
                      </div>
                      <pre className="sos-code-pre">
                        <code>
                          {item.codeContent ||
                            item.previewUrl ||
                            "Live preview snapshot"}
                        </code>
                      </pre>
                    </div>
                  </div>
                ) : item.pageTree ? (
                  <div className="sos-item-body">
                    <div className="sos-tree-root">
                      <DesignNodeBox
                        node={item.pageTree}
                        itemId={item.id}
                        selectedNodeId={isSelected ? selection.nodeId : null}
                        depth={0}
                        onSelect={(id, nodeId) => onSelect(id, nodeId)}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="sos-item-body sos-item-body-dark">
                    <div className="sos-section-wireframe">
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{item.name}</div>
                      {(item.sectionNames && item.sectionNames.length > 0
                        ? item.sectionNames
                        : ["Artboard frame"]
                      ).map((sec, idx) => (
                        <div key={`${item.id}-sec-${idx}`} className="sos-section-pill">
                          <span>{sec}</span>
                          <span className="sos-item-meta">#{idx + 1}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Existing SVG redline strokes */}
          {sketches.map((sketch) => {
            if (sketch.visible === false || sketch.strokes.length === 0) return null;
            const target = sketch.targetItemId ? itemById.get(sketch.targetItemId) : null;
            const worldX = target ? target.x + sketch.x : sketch.x;
            const worldY = target ? target.y + sketch.y : sketch.y;
            return (
              <svg
                key={sketch.id}
                className="sos-sketch-svg"
                style={{ left: worldX, top: worldY, width: sketch.width, height: sketch.height }}
              >
                {sketch.strokes.map((stroke) => {
                  const d = buildSmoothPathD(stroke.points);
                  if (!d) return null;
                  return (
                    <path
                      key={stroke.id}
                      d={d}
                      fill="none"
                      stroke={stroke.color}
                      strokeWidth={stroke.strokeWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={stroke.style === "highlighter" ? 0.35 : 1}
                    />
                  );
                })}
              </svg>
            );
          })}

          {/* Existing pinned comments */}
          {comments.map((comment, idx) => {
            const isOpen = openCommentId === comment.id;
            return (
              <div
                key={comment.id}
                style={{
                  position: "absolute",
                  left: comment.x,
                  top: comment.y,
                  transform: `scale(${invZoom})`,
                  transformOrigin: "bottom center",
                  zIndex: isOpen ? 28 : 15,
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="sos-comment-pin"
                  data-resolved={comment.resolved ? "true" : "false"}
                  title={comment.text}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenCommentId(isOpen ? null : comment.id);
                    if (comment.targetItemId) {
                      onSelect(comment.targetItemId, comment.targetNodeId ?? null);
                    }
                  }}
                >
                  #{idx + 1}
                </button>
                {isOpen && (
                  <div className="sos-comment-popover" onClick={(e) => e.stopPropagation()}>
                    <div className="sos-comment-author">
                      {comment.author || "Comment"}
                      {comment.resolved ? " · Resolved" : ""}
                    </div>
                    <div className="sos-comment-text">{comment.text}</div>
                    {comment.replies && comment.replies.length > 0 && (
                      <div className="sos-comment-replies">
                        {comment.replies.map((reply, rIdx) => (
                          <div key={reply.id || rIdx} className="sos-comment-reply">
                            <strong>{reply.author}:</strong> {reply.text}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <RedlineOverlay
        key={mode}
        mode={mode}
        pan={pan}
        zoom={zoom}
        items={items}
        stageRef={stageRef}
        isSubmitting={isSubmittingAnnotation}
        onCommitSketch={onCommitSketch}
        onCommitComment={onCommitComment}
        onExitMode={onExitOverlayMode}
      />

      {hasContent && !isLiveFrameReady && (
        <div
          className="sos-hud-bottom-right"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="sos-btn"
            onClick={() => stepZoom(1 / 1.25)}
            aria-label="Zoom out"
            title="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className="sos-btn"
            onClick={() => stepZoom(1.25)}
            aria-label="Zoom in"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className="sos-btn"
            onClick={onFitView}
            title="Fit canvas to viewport"
          >
            Fit
          </button>
        </div>
      )}

      {liveFrame && liveEmbedOrigin && (
        <iframe
          key={liveFrame.embedUrl}
          ref={liveIframeRef}
          className="sos-live-frame"
          data-ready={isLiveFrameReady ? "true" : "false"}
          src={liveFrame.embedUrl}
          title="Studio OS live canvas"
          allow="clipboard-read; clipboard-write"
          onLoad={() => {
            if (!liveReadyReceivedRef.current) {
              postEmbedInitToLiveFrame();
            }
          }}
        />
      )}
    </div>
  );
}
