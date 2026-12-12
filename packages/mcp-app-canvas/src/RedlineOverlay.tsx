import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CanvasItemModel,
  SketchPoint,
  SketchStroke,
  ToolMode,
} from "./types";

const REDLINE_SWATCHES = [
  { id: "redline", label: "Redline", color: "#DC2626" },
  { id: "accent", label: "Accent", color: "#4B57DB" },
  { id: "ink", label: "Ink", color: "#1A1A1A" },
  { id: "amber", label: "Amber", color: "#D97706" },
] as const;

export function buildSmoothPathD(flatPoints: readonly number[]): string {
  const pts: SketchPoint[] = [];
  for (let i = 0; i + 1 < flatPoints.length; i += 2) {
    const x = flatPoints[i];
    const y = flatPoints[i + 1];
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
      pts.push({ x: x / 2, y: y / 2 });
    }
  }
  if (pts.length === 0) return "";
  const p0 = pts[0];
  if (pts.length === 1) {
    return `M ${p0.x} ${p0.y} L ${p0.x} ${p0.y}`;
  }
  if (pts.length === 2) {
    const p1 = pts[1];
    return `M ${p0.x} ${p0.y} L ${p1.x} ${p1.y}`;
  }
  const segs: string[] = [`M ${p0.x} ${p0.y}`];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const curr = pts[i];
    const next = pts[i + 1];
    if (i === pts.length - 2) {
      segs.push(`Q ${curr.x} ${curr.y} ${next.x} ${next.y}`);
    } else {
      const mx = Math.round(((curr.x + next.x) / 2) * 100) / 100;
      const my = Math.round(((curr.y + next.y) / 2) * 100) / 100;
      segs.push(`Q ${curr.x} ${curr.y} ${mx} ${my}`);
    }
  }
  return segs.join(" ");
}

function simplifyStrokePoints(raw: readonly SketchPoint[], minDist = 1.5): SketchPoint[] {
  const out: SketchPoint[] = [];
  for (const pt of raw) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= minDist) {
      out.push(pt);
    }
  }
  if (raw.length > 1 && out.length > 0) {
    const lastRaw = raw[raw.length - 1];
    const lastOut = out[out.length - 1];
    if (lastRaw.x !== lastOut.x || lastRaw.y !== lastOut.y) {
      out.push(lastRaw);
    }
  }
  if (out.length <= 200) return out;
  const downsampled: SketchPoint[] = [];
  for (let i = 0; i < 200; i += 1) {
    const idx = Math.round((i * (out.length - 1)) / 199);
    downsampled.push(out[idx]);
  }
  return downsampled;
}

function quantizeRelativePoints(points: readonly SketchPoint[], origin: SketchPoint): number[] {
  const flat: number[] = [];
  for (const pt of points) {
    flat.push(Math.round((pt.x - origin.x) * 2), Math.round((pt.y - origin.y) * 2));
  }
  return flat;
}

function findHitItem(items: readonly CanvasItemModel[], wx: number, wy: number): CanvasItemModel | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (
      wx >= item.x &&
      wx <= item.x + item.width &&
      wy >= item.y &&
      wy <= item.y + item.height
    ) {
      return item;
    }
  }
  return null;
}

export type SketchCommitInput = {
  targetItemId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  stroke: SketchStroke;
};

export type CommentCommitInput = {
  x: number;
  y: number;
  text: string;
  targetItemId?: string;
};

export type RedlineOverlayProps = {
  mode: ToolMode;
  pan: { x: number; y: number };
  zoom: number;
  items: readonly CanvasItemModel[];
  stageRef: React.RefObject<HTMLDivElement | null>;
  isSubmitting: boolean;
  onCommitSketch: (input: SketchCommitInput) => Promise<void>;
  onCommitComment: (input: CommentCommitInput) => Promise<void>;
  onExitMode: () => void;
};

export function RedlineOverlay({
  mode,
  pan,
  zoom,
  items,
  stageRef,
  isSubmitting,
  onCommitSketch,
  onCommitComment,
  onExitMode,
}: RedlineOverlayProps) {
  const [inkColor, setInkColor] = useState<string>("#DC2626");
  const [strokeWidth, setStrokeWidth] = useState<number>(2.5);
  const [draftPoints, setDraftPoints] = useState<SketchPoint[] | null>(null);
  const draftPointsRef = useRef<SketchPoint[] | null>(null);

  const [commentAnchor, setCommentAnchor] = useState<{
    screenX: number;
    screenY: number;
    worldX: number;
    worldY: number;
    targetItemId?: string;
  } | null>(null);
  const [commentText, setCommentText] = useState("");

  useEffect(() => {
    if (mode === "select") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (commentAnchor) {
        setCommentAnchor(null);
      } else {
        onExitMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commentAnchor, mode, onExitMode]);

  const toWorldPoint = useCallback(
    (clientX: number, clientY: number): { world: SketchPoint; screen: SketchPoint } | null => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return null;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        screen: { x: sx, y: sy },
        world: {
          x: (sx - pan.x) / zoom,
          y: (sy - pan.y) / zoom,
        },
      };
    },
    [pan.x, pan.y, stageRef, zoom],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const coords = toWorldPoint(e.clientX, e.clientY);
      if (!coords) return;

      if (mode === "comment") {
        const hit = findHitItem(items, coords.world.x, coords.world.y);
        const rect = stageRef.current?.getBoundingClientRect();
        const maxLeft = Math.max(12, (rect?.width ?? 400) - 256);
        const maxTop = Math.max(12, (rect?.height ?? 320) - 140);
        setCommentAnchor({
          screenX: Math.min(Math.max(12, coords.screen.x), maxLeft),
          screenY: Math.min(Math.max(12, coords.screen.y), maxTop),
          worldX: Math.round(coords.world.x),
          worldY: Math.round(coords.world.y),
          targetItemId: hit?.id,
        });
        setCommentText("");
        return;
      }

      if (mode === "sketch") {
        e.currentTarget.setPointerCapture(e.pointerId);
        const initial = [coords.world];
        draftPointsRef.current = initial;
        setDraftPoints(initial);
      }
    },
    [items, mode, stageRef, toWorldPoint],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (mode !== "sketch" || !draftPointsRef.current) return;
      const coords = toWorldPoint(e.clientX, e.clientY);
      if (!coords) return;
      const next = [...draftPointsRef.current, coords.world];
      draftPointsRef.current = next;
      setDraftPoints(next);
    },
    [mode, toWorldPoint],
  );

  const finishSketch = useCallback(async () => {
    const raw = draftPointsRef.current;
    draftPointsRef.current = null;
    setDraftPoints(null);
    if (!raw || raw.length === 0) return;

    const simplified = simplifyStrokePoints(raw);
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of simplified) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = 12;
    const worldX = Math.round(minX - pad);
    const worldY = Math.round(minY - pad);
    const width = Math.max(24, Math.round(maxX - minX + pad * 2));
    const height = Math.max(24, Math.round(maxY - minY + pad * 2));

    const centerPt = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    const hit = findHitItem(items, centerPt.x, centerPt.y) ?? findHitItem(items, simplified[0].x, simplified[0].y);
    const origin = { x: worldX, y: worldY };
    const localX = hit ? worldX - hit.x : worldX;
    const localY = hit ? worldY - hit.y : worldY;

    const stroke: SketchStroke = {
      id: `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      points: quantizeRelativePoints(simplified, origin),
      color: inkColor,
      strokeWidth,
      style: "pen",
      createdAt: Date.now(),
    };

    await onCommitSketch({
      targetItemId: hit ? hit.id : null,
      x: localX,
      y: localY,
      width,
      height,
      stroke,
    });
  }, [inkColor, items, onCommitSketch, strokeWidth]);

  const handleSubmitComment = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!commentAnchor) return;
      const trimmed = commentText.trim();
      if (!trimmed || isSubmitting) return;
      await onCommitComment({
        x: commentAnchor.worldX,
        y: commentAnchor.worldY,
        text: trimmed,
        targetItemId: commentAnchor.targetItemId,
      });
      setCommentAnchor(null);
      setCommentText("");
    },
    [commentAnchor, commentText, isSubmitting, onCommitComment],
  );

  if (mode === "select") return null;

  const livePathD = draftPoints
    ? buildSmoothPathD(quantizeRelativePoints(draftPoints, { x: 0, y: 0 }))
    : "";

  return (
    <>
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => {
          if (mode === "sketch" && draftPointsRef.current) {
            void finishSketch();
          }
        }}
        onPointerCancel={() => {
          draftPointsRef.current = null;
          setDraftPoints(null);
        }}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 20,
          cursor: "crosshair",
        }}
        aria-label={mode === "sketch" ? "Redline sketch overlay" : "Click-to-comment overlay"}
      >
        {mode === "sketch" && livePathD && (
          <svg
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              pointerEvents: "none",
              overflow: "visible",
            }}
          >
            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              <path
                d={livePathD}
                fill="none"
                stroke={inkColor}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          </svg>
        )}
      </div>

      {mode === "sketch" && (
        <div
          className="sos-redline-subbar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {REDLINE_SWATCHES.map((sw) => (
            <button
              key={sw.id}
              type="button"
              className="sos-swatch"
              style={{ backgroundColor: sw.color }}
              data-active={inkColor === sw.color ? "true" : "false"}
              title={sw.label}
              aria-label={`Ink color ${sw.label}`}
              onClick={() => setInkColor(sw.color)}
            />
          ))}
          <span className="sos-vbar" aria-hidden="true" />
          <button
            type="button"
            className="sos-seg-btn"
            data-active={strokeWidth === 2.5 ? "true" : "false"}
            onClick={() => setStrokeWidth(2.5)}
          >
            Fine
          </button>
          <button
            type="button"
            className="sos-seg-btn"
            data-active={strokeWidth === 5 ? "true" : "false"}
            onClick={() => setStrokeWidth(5)}
          >
            Bold
          </button>
          <span className="sos-vbar" aria-hidden="true" />
          <button type="button" className="sos-btn" onClick={onExitMode}>
            Done
          </button>
        </div>
      )}

      {mode === "comment" && !commentAnchor && (
        <div
          className="sos-redline-subbar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>Click anywhere on the canvas to pin a comment</span>
          <button type="button" className="sos-btn" onClick={onExitMode}>
            Done
          </button>
        </div>
      )}

      {mode === "comment" && commentAnchor && (
        <form
          className="sos-comment-composer"
          style={{ left: commentAnchor.screenX, top: commentAnchor.screenY }}
          onSubmit={(e) => void handleSubmitComment(e)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <textarea
            className="sos-textarea"
            placeholder="Leave a design note..."
            value={commentText}
            autoFocus
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCommentAnchor(null);
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                void handleSubmitComment();
              }
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button
              type="button"
              className="sos-btn"
              onClick={() => setCommentAnchor(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="sos-btn sos-btn-primary"
              disabled={isSubmitting || commentText.trim().length === 0}
            >
              {isSubmitting ? "Posting..." : "Post"}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
