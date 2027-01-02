import type { CSSProperties } from "react";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { ProjectPreviewRect } from "@/lib/canvas/canvas-preview-summary";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";

export type PreviewCanvasRect = {
  id: string;
  kind: "artboard" | "frame" | "reference" | "text" | "code";
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  fill: string | null;
  imageUrl?: string;
  hasChildren?: boolean;
};

const PREVIEW_VIEW_W = 320;
const PREVIEW_VIEW_H = 200;
const PREVIEW_PAD = 20;

export function fromSummaryRects(rects: ProjectPreviewRect[] | undefined): PreviewCanvasRect[] {
  if (!rects?.length) return [];
  return rects.map((rect, index) => ({
    id: `summary-${index}`,
    kind: rect.kind,
    leftPct: rect.leftPct,
    topPct: rect.topPct,
    widthPct: rect.widthPct,
    heightPct: rect.heightPct,
    fill: rect.fill ?? null,
    hasChildren: rect.hasChildren,
  }));
}

function extractSurfaceFill(background: unknown): string | null {
  if (typeof background !== "string") return null;
  const trimmed = background.trim();
  if (!trimmed || trimmed.toLowerCase() === "transparent") return null;
  return trimmed;
}

export function buildCanvasPreviewRects(items: CanvasItem[]): PreviewCanvasRect[] {
  const candidates = items
    .filter(
      (
        item,
      ): item is Extract<
        CanvasItem,
        { kind: "artboard" | "frame" | "reference" | "text" | "code" }
      > =>
        (item.kind === "artboard" ||
          item.kind === "frame" ||
          item.kind === "reference" ||
          item.kind === "text" ||
          item.kind === "code") &&
        Number.isFinite(item.x) &&
        Number.isFinite(item.y),
    )
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
    .slice(0, 32);

  if (candidates.length === 0) return [];

  const normalized = candidates.map((item) => {
    const fallbackW = item.kind === "text" ? 180 : 320;
    const fallbackH = item.kind === "text" ? 36 : 200;
    const w = Number.isFinite(item.width) && item.width > 0 ? item.width : fallbackW;
    const h = Number.isFinite(item.height) && item.height > 0 ? item.height : fallbackH;
    return { item, x: item.x, y: item.y, w, h };
  });

  const minX = Math.min(...normalized.map((r) => r.x));
  const minY = Math.min(...normalized.map((r) => r.y));
  const maxX = Math.max(...normalized.map((r) => r.x + r.w));
  const maxY = Math.max(...normalized.map((r) => r.y + r.h));

  const bboxW = Math.max(maxX - minX, 1);
  const bboxH = Math.max(maxY - minY, 1);
  const availW = PREVIEW_VIEW_W - PREVIEW_PAD * 2;
  const availH = PREVIEW_VIEW_H - PREVIEW_PAD * 2;
  const scale = Math.min(availW / bboxW, availH / bboxH, 1);

  const offsetX = (PREVIEW_VIEW_W - bboxW * scale) / 2;
  const offsetY = (PREVIEW_VIEW_H - bboxH * scale) / 2;

  return normalized.map(({ item, x, y, w, h }) => {
    const leftPct = ((offsetX + (x - minX) * scale) / PREVIEW_VIEW_W) * 100;
    const topPct = ((offsetY + (y - minY) * scale) / PREVIEW_VIEW_H) * 100;
    const widthPct = Math.max(((w * scale) / PREVIEW_VIEW_W) * 100, 1.5);
    const heightPct = Math.max(((h * scale) / PREVIEW_VIEW_H) * 100, 1.5);

    if (item.kind === "artboard") {
      const tree = getNodeTree(item);
      return {
        id: item.id,
        kind: "artboard",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: extractSurfaceFill(tree?.style?.background),
        hasChildren: Boolean(tree?.children?.length),
      };
    }

    if (item.kind === "frame") {
      return {
        id: item.id,
        kind: "frame",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: extractSurfaceFill(item.style?.background),
        hasChildren: Boolean(item.children?.length),
      };
    }

    if (item.kind === "reference") {
      return {
        id: item.id,
        kind: "reference",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: null,
        imageUrl: item.imageUrl,
      };
    }

    if (item.kind === "code") {
      return {
        id: item.id,
        kind: "code",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: null,
        hasChildren: true,
      };
    }

    return {
      id: item.id,
      kind: "text",
      leftPct,
      topPct,
      widthPct,
      heightPct,
      fill: null,
    };
  });
}

/** A small map of a canvas that has no picture to show. */
export function CanvasFace({ name, color, palette, rects: previewRects }: { name: string; color?: string; palette: string[]; rects: PreviewCanvasRect[] }) {
  const initial = name.trim().charAt(0).toUpperCase() || "P";
  if (previewRects.length > 0) return (
    <div className="relative h-full w-full overflow-hidden">
      {previewRects.map((rect) => {
        const boxStyle: CSSProperties = {
          left: `${rect.leftPct}%`,
          top: `${rect.topPct}%`,
          width: `${rect.widthPct}%`,
          height: `${rect.heightPct}%`,
          ...(rect.fill ? { backgroundColor: rect.fill } : {}),
        };

        if (rect.kind === "reference") {
          return (
            <div
              key={rect.id}
              style={boxStyle}
              className="absolute overflow-hidden rounded-[2px] border border-border bg-card-bg shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
            >
              {rect.imageUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={rect.imageUrl}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                  className="h-full w-full object-cover opacity-90"
                />
              ) : null}
            </div>
          );
        }

        if (rect.kind === "text") {
          return (
            <div
              key={rect.id}
              style={boxStyle}
              className="absolute flex flex-col justify-center gap-[2px] rounded-[2px] px-[3%]"
            >
              <div className="h-[2px] w-4/5 rounded-[2px] bg-text-muted/45" />
              <div className="h-[2px] w-1/2 rounded-[2px] bg-text-muted/25" />
            </div>
          );
        }

        return (
          <div
            key={rect.id}
            style={boxStyle}
            className={`absolute overflow-hidden rounded-[4px] shadow-[0_1px_2px_rgba(0,0,0,0.08)] ${
              rect.fill ? "" : "bg-card-bg"
            }`}
          >
            {rect.kind === "artboard" || rect.kind === "code" || rect.hasChildren ? (
              <div className="flex h-full w-full flex-col gap-[8%] p-[9%]">
                <div
                  className="h-[10%] min-h-[2px] w-2/5 rounded-[2px]"
                  style={{
                    backgroundColor: "rgba(128, 128, 128, 0.24)",
                  }}
                />
                <div
                  className="h-[18%] min-h-[3px] w-full rounded-[2px]"
                  style={{
                    backgroundColor: "rgba(128, 128, 128, 0.14)",
                  }}
                />
                <div className="grid flex-1 grid-cols-2 gap-[8%]">
                  <div
                    className="rounded-[2px]"
                    style={{
                      backgroundColor: "rgba(128, 128, 128, 0.12)",
                    }}
                  />
                  <div
                    className="rounded-[2px]"
                    style={{
                      backgroundColor: "rgba(128, 128, 128, 0.12)",
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
  if (palette.length > 0) return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-6">
      <div className="flex items-center gap-2 rounded-panel bg-shell-surface px-3 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: palette[0] || color || "#4B57DB" }}
        />
        <span className="text-[13px] font-medium text-shell-secondary select-none">
          {initial}
        </span>
      </div>
      <div className="flex items-center gap-1.5" aria-hidden="true">
        {palette.slice(0, 5).map((swatch, idx) => (
          <span
            key={`${swatch}-${idx}`}
            className="h-3.5 w-7 rounded-[4px] border border-border/60 shadow-[0_1px_1px_rgba(0,0,0,0.04)]"
            style={{ backgroundColor: swatch }}
          />
        ))}
      </div>
    </div>
  );
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div className="flex items-center gap-2 rounded-panel bg-shell-surface px-3 py-1.5">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: color || "#4B57DB" }}
        />
        <span className="text-[13px] font-medium text-shell-secondary select-none">
          {initial}
        </span>
      </div>
    </div>
  );
}
