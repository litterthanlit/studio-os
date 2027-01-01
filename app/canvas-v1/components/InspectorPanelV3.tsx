"use client";

/**
 * V3 Inspector Panel — pure right-rail Design inspector.
 */

import * as React from "react";
import { useRailResize } from "../hooks/useRailResize";
import { AnimatePresence } from "framer-motion";
import { Code, StickyNote } from "lucide-react";
import {
  IconArtboardFrame,
  IconButtonCapsule,
  IconCursorArrow,
  IconDesktopDevice,
  IconDividerLine,
  IconGrid4,
  IconImageHorizon,
  IconInputField,
  IconMobileDevice,
  IconPrompt,
  IconSketchBrush,
  IconStackH,
  IconStackV,
  IconTextSerif,
  IconVectorPen,
} from "./EditorIcons";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { findNodeById, BREAKPOINT_WIDTHS, isDesignNodeTree } from "@/lib/canvas/compose";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { resolveEffectiveStyle } from "@/lib/canvas/breakpoint-override";
import { artboardBreakpoint as resolveArtboardBreakpoint } from "@/lib/canvas/responsive-tree";
import { useProjectDesignState } from "@/lib/canvas/use-project-design-state";
import type { TasteProfile } from "@/types/taste-profile";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { DesignNode } from "@/lib/canvas/design-node";
import { DesignNodeInspector } from "./inspector/DesignNodeInspector";
import { InspectDevPanel } from "./inspector/InspectDevPanel";
import { STARTER_CANVAS_PROJECT_ID } from "@/lib/canvas/starter-canvas";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { getProjectById, PROJECTS_UPDATED_EVENT } from "@/lib/project-store";
import {
  InspectorSection,
  InspectorLabel,
  InspectorTextarea,
  InspectorNumberInput,
  InspectorRow,
  InspectorDivider,
} from "./inspector/InspectorField";
import { AIPreviewBar } from "./AIPreviewBar";
import { BreakpointBadge } from "./inspector/BreakpointBadge";
import { InspectorSkeleton } from "./inspector/InspectorSkeleton";
import { MultiSelectActionBar } from "./MultiSelectActionBar";
import { CodeItemInspector } from "./inspector/CodeItemInspector";
import { SketchItemInspector } from "./inspector/SketchItemInspector";
import type {
  CanvasItem,
  ReferenceItem,
  ArtboardItem,
  FrameItem,
  TextItem,
} from "@/lib/canvas/unified-canvas-state";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import { getCanvasItemDisplayBounds } from "@/lib/canvas/multi-select-helpers";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { EditScreen } from "./LiveScreens";
import { isEditableVectorFrame } from "@/lib/canvas/pen-path";
import { STUDIO_INSPECTOR_ROOT_PROPS } from "../hooks/canvas-keyboard-scope";
import type { PageNode } from "@/lib/canvas/compose";

// ─── Shared classes ──────────────────────────────────────────────────────────

const ghostBtnCls =
  "h-7 inline-flex items-center justify-center cursor-pointer border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] rounded-[4px] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors";

type SummaryIcon = React.ComponentType<{
  size?: number;
  strokeWidth?: number;
  className?: string;
}>;

function getSelectionSummaryIcon(
  kind?: string,
  style?: Pick<DesignNode["style"], "display" | "flexDirection">,
  item?: CanvasItem | null
): SummaryIcon {
  if (isEditableVectorFrame(item)) {
    return IconVectorPen;
  }
  switch (kind) {
    case "frame":
      if (style?.display === "grid") return IconGrid4;
      if (style?.display === "flex" || Boolean(style?.flexDirection)) {
        return style?.flexDirection === "row" ? IconStackH : IconStackV;
      }
      return IconArtboardFrame;
    case "text":
      return IconTextSerif;
    case "image":
    case "reference":
      return IconImageHorizon;
    case "button":
      return IconButtonCapsule;
    case "divider":
      return IconDividerLine;
    case "icon":
    case "svg":
      return IconVectorPen;
    case "input":
      return IconInputField;
    case "note":
      return StickyNote;
    case "code":
      return Code;
    case "sketch":
      return IconSketchBrush;
    case "artboard":
      return item?.kind === "artboard" && item.breakpoint === "mobile" ? IconMobileDevice : IconDesktopDevice;
    default:
      return IconCursorArrow;
  }
}

type InspectorSelectionSummaryProps = {
  title: string;
  meta: string;
  icon: SummaryIcon;
  showTasteAction: boolean;
  onRefineWithTaste: () => void;
  onRename?: (nextName: string) => void;
};

function sentenceCase(text: string): string {
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function InspectorSelectionSummary({
  title,
  meta,
  icon: Icon,
  showTasteAction,
  onRefineWithTaste,
  onRename,
}: InspectorSelectionSummaryProps) {
  const [isEditing, setIsEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(title);
  const [syncedTitle, setSyncedTitle] = React.useState(title);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = React.useRef(false);

  if (syncedTitle !== title) {
    setSyncedTitle(title);
    setIsEditing(false);
    setDraft(title);
  }

  React.useEffect(() => {
    if (!isEditing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [isEditing]);

  const startEdit = () => {
    if (!onRename) return;
    skipBlurCommitRef.current = false;
    setDraft(title);
    setIsEditing(true);
  };

  const commitRename = () => {
    if (skipBlurCommitRef.current) {
      skipBlurCommitRef.current = false;
      return;
    }
    const trimmed = draft.trim();
    setIsEditing(false);
    if (trimmed && trimmed !== title) {
      onRename?.(trimmed);
    } else {
      setDraft(title);
    }
  };

  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5 pt-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="editor-chip flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12.5px]">
          <Icon size={14} strokeWidth={1.15} className="shrink-0 text-[var(--ed-icon)]" />
          <span className="truncate">{sentenceCase(meta)}</span>
        </span>
        <div className="min-w-0 flex-1">
          {isEditing && onRename ? (
            <input
              ref={inputRef}
              type="text"
              aria-label="Rename selection"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  commitRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  skipBlurCommitRef.current = true;
                  setDraft(title);
                  setIsEditing(false);
                }
              }}
              className="h-7 w-full min-w-0 rounded-full border border-[var(--accent)] bg-[var(--ed-field)] px-2.5 text-[12.5px] leading-tight text-[var(--text-primary)] outline-none"
            />
          ) : onRename ? (
            <button
              type="button"
              onClick={startEdit}
              onDoubleClick={startEdit}
              title="Click to rename"
              className="editor-chip block h-7 max-w-full cursor-text truncate px-2.5 text-left text-[12.5px] leading-tight transition-colors hover:bg-[var(--ed-group)]"
            >
              {title}
            </button>
          ) : (
            <div className="editor-chip flex h-7 max-w-full items-center truncate px-2.5 text-[12.5px] leading-tight">
              {title}
            </div>
          )}
        </div>
      </div>

      {showTasteAction && (
        <button
          type="button"
          onClick={onRefineWithTaste}
          className="editor-chip flex h-7 shrink-0 cursor-pointer items-center gap-1 px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]"
        >
          <IconPrompt
            size={10}
            strokeWidth={1.1}
            className="text-[var(--ed-icon)]"
          />
          Refine
        </button>
      )}
    </div>
  );
}

// ─── Debounce hook ───────────────────────────────────────────────────────────

function useDebouncedCallback<T extends (...args: unknown[]) => void>(
  callback: T,
  delay: number
): T {
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const callbackRef = React.useRef(callback);

  React.useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  return React.useCallback(
    (...args: unknown[]) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => callbackRef.current(...args), delay);
    },
    [delay]
  ) as T;
}

function normalizeHexColor(color: string): string | null {
  const value = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(value)) return null;

  const expanded =
    value.length === 3
      ? value
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : value;

  return `#${expanded.toUpperCase()}`;
}

function dedupeDocumentColors(colors: string[]): string[] {
  const uniqueColors = new Map<string, string>();

  for (const color of colors) {
    const normalized = normalizeHexColor(color);
    if (!normalized || uniqueColors.has(normalized)) continue;
    uniqueColors.set(normalized, normalized);
  }

  return [...uniqueColors.values()];
}

function deriveOverviewSwatches(
  tasteProfile: TasteProfile | null | undefined,
  documentColors: string[]
): string[] {
  const candidates: string[] = [];

  if (tasteProfile?.userOverrides?.palette?.length) {
    candidates.push(...tasteProfile.userOverrides.palette);
  }
  const suggested = tasteProfile?.colorBehavior?.suggestedColors;
  if (suggested) {
    if (suggested.text) candidates.push(suggested.text);
    if (suggested.background) candidates.push(suggested.background);
    if (suggested.surface) candidates.push(suggested.surface);
    if (suggested.accent) candidates.push(suggested.accent);
    if (suggested.secondary) candidates.push(suggested.secondary);
  }
  if (documentColors.length > 0) {
    candidates.push(...documentColors);
  }

  const deduped = dedupeDocumentColors(candidates);
  return deduped.slice(0, 4);
}


// ─── Inspector Sub-panels ────────────────────────────────────────────────────

function EmptySelection({
  projectId,
  tasteProfile,
  documentColors,
}: {
  projectId?: string;
  tasteProfile?: TasteProfile | null;
  documentColors: string[];
}) {
  const { state, dispatch, savedCanvasLoaded = true } = useCanvas();
  const { projects, loading: projectsLoading } = useStudioProjects();
  const [localProjectName, setLocalProjectName] = React.useState<string | null>(null);
  const refCount = state.items.filter((i) => i.kind === "reference").length;
  const artboardCount = state.items.filter((i) => i.kind === "artboard").length;

  React.useEffect(() => {
    const syncName = () => {
      setLocalProjectName(projectId ? (getProjectById(projectId)?.name ?? null) : null);
    };
    syncName();
    window.addEventListener(PROJECTS_UPDATED_EVENT, syncName);
    window.addEventListener("storage", syncName);
    return () => {
      window.removeEventListener(PROJECTS_UPDATED_EVENT, syncName);
      window.removeEventListener("storage", syncName);
    };
  }, [projectId]);

  const projectName = React.useMemo(() => {
    if (!projectId) return "Untitled";
    if (localProjectName?.trim()) return localProjectName.trim();
    if (projectId === STARTER_CANVAS_PROJECT_ID) return "Studio OS Demo";
    const remoteMatch = projects.find(
      (p) => p.id === projectId || p.convexProjectId === projectId,
    );
    return remoteMatch?.name?.trim() || (projectsLoading || !savedCanvasLoaded ? "Not open yet" : "Untitled");
  }, [localProjectName, projectId, projects, projectsLoading, savedCanvasLoaded]);

  const paletteSwatches = React.useMemo(
    () => deriveOverviewSwatches(tasteProfile, documentColors),
    [tasteProfile, documentColors]
  );

  return (
    <div className="space-y-3.5 p-3">
      <div>
        <div className="mb-1.5 text-[12px] text-[var(--text-muted)]">
          Canvas
        </div>
        <div className="space-y-1.5 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] p-2.5">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="truncate font-medium text-[var(--text-primary)]">
              {projectName}
            </span>
            {(savedCanvasLoaded || state.items.length > 0) && (
              <span className="shrink-0 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                {artboardCount} {artboardCount === 1 ? "screen" : "screens"} · {refCount}{" "}
                {refCount === 1 ? "ref" : "refs"}
              </span>
            )}
          </div>
          {paletteSwatches.length > 0 && (
            <div className="flex items-center gap-1 pt-1">
              {paletteSwatches.map((swatch, idx) => (
                <span
                  key={`${swatch}-${idx}`}
                  title={swatch}
                  className="h-3 flex-1 rounded-[2px] border border-[var(--inspector-border)]"
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {tasteProfile?.summary && (
        <div>
          <div className="mb-1.5 text-[12px] text-[var(--text-muted)]">
            Taste Profile
          </div>
          <p className="text-[12px] leading-[1.5] text-[var(--text-secondary)]">
            {tasteProfile.summary}
          </p>
        </div>
      )}

      {state.items.length > 0 && (
        <div className="pt-0.5">
          <button
            type="button"
            className={ghostBtnCls + " w-full"}
            onClick={() => {
              dispatch({
                type: "SET_VIEWPORT",
                pan: { x: 0, y: 0 },
                zoom: 1,
              });
            }}
          >
            Fit view
          </button>
        </div>
      )}
    </div>
  );
}

function ReferenceInspector({ item }: { item: ReferenceItem }) {
  const { dispatch } = useCanvas();
  const [annotation, setAnnotation] = React.useState(item.annotation || "");
  const [locked, setLocked] = React.useState(true);
  const aspectRatio = item.width / (item.height || 1);
  const isScreen = isCapturedPageReference(item);

  const debouncedSave = useDebouncedCallback((...args: unknown[]) => {
    const text = args[0] as string;
    dispatch({ type: "PUSH_HISTORY", description: "Updated annotation" });
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { annotation: text } as Partial<ReferenceItem> });
  }, 400);

  return (
    <div className="px-3 pb-3">
      <InspectorSection label={isScreen ? "Screen" : "Reference"}>
        {/* Image preview */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.imageUrl}
          alt={item.title || "Reference"}
          className="w-full rounded-[2px] border border-[var(--border-subtle)] object-cover"
          style={{ maxHeight: 160 }}
        />
        {isScreen && <EditScreen item={item} className="mt-2 w-full" />}
      </InspectorSection>

      <InspectorSection label="Annotation">
        <InspectorTextarea
          value={annotation}
          onChange={(e) => {
            setAnnotation(e.target.value);
            debouncedSave(e.target.value);
          }}
          placeholder="Add notes..."
          rows={2}
        />
      </InspectorSection>

      {/* Extracted data */}
      {item.extracted && (
        <InspectorSection label="Extracted">
          {item.extracted.colors.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {item.extracted.colors.map((color, i) => (
                <div
                  key={`${color}-${i}`}
                  className="size-4 rounded-[2px] border border-[var(--border-subtle)]"
                  style={{ backgroundColor: color }}
                  title={color}
                />
              ))}
            </div>
          )}
          {item.extracted.fonts.length > 0 && (
            <div className="mb-1 font-mono text-[11px] text-[var(--text-secondary)]">
              {item.extracted.fonts.join(" · ")}
            </div>
          )}
          {item.extracted.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {item.extracted.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-[2px] bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </InspectorSection>
      )}

      <InspectorSection label="Position">
        <InspectorRow>
          <div>
            <InspectorLabel>X</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.x)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved reference" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: Number((e.target as HTMLInputElement).value), y: item.y });
              }}
            />
          </div>
          <div>
            <InspectorLabel>Y</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.y)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved reference" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: item.x, y: Number((e.target as HTMLInputElement).value) });
              }}
            />
          </div>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection label="Size">
        <div className="flex items-end gap-1">
          <div className="flex-1">
            <InspectorLabel>W</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.width)}
              className="w-full"
              onChange={(e) => {
                const newW = Number((e.target as HTMLInputElement).value);
                dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
                if (locked) {
                  const newH = Math.round(newW / aspectRatio);
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW, height: newH } });
                } else {
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW } });
                }
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => setLocked((v) => !v)}
            className="mb-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--accent)]"
            title={locked ? "Unlock aspect ratio" : "Lock aspect ratio"}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
              {locked ? (
                <>
                  <path d="M2 5.5V3a4 4 0 0 1 8 0v2.5" />
                  <rect x="1" y="5.5" width="10" height="5.5" rx="1" />
                </>
              ) : (
                <>
                  <path d="M2 5.5V3a4 4 0 0 1 8 0" />
                  <rect x="1" y="5.5" width="10" height="5.5" rx="1" />
                </>
              )}
            </svg>
          </button>
          <div className="flex-1">
            <InspectorLabel>H</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.height)}
              className="w-full"
              onChange={(e) => {
                const newH = Number((e.target as HTMLInputElement).value);
                dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
                if (locked) {
                  const newW = Math.round(newH * aspectRatio);
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW, height: newH } });
                } else {
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { height: newH } });
                }
              }}
            />
          </div>
        </div>
      </InspectorSection>

      {/* Actions */}
      <InspectorDivider />
      <div className="space-y-1.5">
        <button
          type="button"
          className={
            ghostBtnCls +
            " w-full" +
            (item.isStyleRef ? " border-[var(--accent)] text-[var(--accent)]" : "")
          }
          onClick={() => {
            dispatch({
              type: "UPDATE_ITEM",
              itemId: item.id,
              changes: { isStyleRef: !item.isStyleRef } as Partial<ReferenceItem>,
            });
          }}
        >
          {item.isStyleRef ? "Remove style reference" : "Use as style reference"}
        </button>
        <button
          type="button"
          className="h-7 w-full cursor-pointer rounded-[4px] text-[12px] font-medium text-[var(--destructive)] transition-colors hover:bg-[var(--surface-hover)]"
          onClick={() => {
            dispatch({ type: "PUSH_HISTORY", description: "Removed reference" });
            dispatch({ type: "REMOVE_ITEM", itemId: item.id });
          }}
        >
          Remove from canvas
        </button>
      </div>
    </div>
  );
}

function ArtboardInspector({
  item,
}: {
  item: ArtboardItem;
}) {
  const { dispatch } = useCanvas();

  return (
    <div className="px-3 pb-3">
      <InspectorSection label={`Artboard · ${item.breakpoint.charAt(0).toUpperCase() + item.breakpoint.slice(1)}`}>
        <div className="text-[12px] text-[var(--text-primary)]">{item.name}</div>
      </InspectorSection>

      <InspectorSection label="Position">
        <InspectorRow>
          <div>
            <InspectorLabel>X</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.x)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved artboard" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: Number((e.target as HTMLInputElement).value), y: item.y });
              }}
            />
          </div>
          <div>
            <InspectorLabel>Y</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.y)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved artboard" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: item.x, y: Number((e.target as HTMLInputElement).value) });
              }}
            />
          </div>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection label="Size">
        <InspectorRow>
          <div>
            <InspectorLabel>Width</InspectorLabel>
            <InspectorNumberInput
              value={item.width > 0 ? Math.round(item.width) : BREAKPOINT_WIDTHS[item.breakpoint]}
              className="w-full"
              readOnly
            />
          </div>
          <div />
        </InspectorRow>
      </InspectorSection>
    </div>
  );
}


function getCanvasItemDisplayName(item: CanvasItem): string {
  if ("name" in item && item.name) return item.name;
  if (item.kind === "reference" && item.title) return item.title;
  return formatNodeType(item.kind);
}

function MultiItemSelectionList({ items }: { items: CanvasItem[] }) {
  const { state, dispatch } = useCanvas();
  const activeBreakpoint = state.activeBreakpoint ?? "desktop";

  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="mono-kicker text-[10.5px] tracking-[0.1em] text-[var(--text-muted)]">
          Selected items
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
          {items.length}
        </span>
      </div>
      <ul
        aria-label="Selected canvas items"
        className="max-h-56 space-y-1 overflow-y-auto"
      >
        {items.map((item) => {
          const Icon = getSelectionSummaryIcon(item.kind, undefined, item);
          const name = getCanvasItemDisplayName(item);
          const bounds = getCanvasItemDisplayBounds(item, activeBreakpoint);
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => dispatch({ type: "SELECT_ITEM", itemId: item.id })}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5 text-left transition-colors hover:border-[var(--inspector-control-border)] hover:bg-[var(--inspector-surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Icon
                    size={12}
                    strokeWidth={1.3}
                    className="shrink-0 text-[var(--text-muted)]"
                  />
                  <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                    {name}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                  {item.locked
                    ? "Locked"
                    : `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}


// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatNodeType(type: string): string {
  return type
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// ─── Main Panel ──────────────────────────────────────────────────────────────

type InspectorPanelV3Props = {
  projectId?: string;
  inspectMode?: boolean;
  onExitInspect?: () => void;
  onOpenExport?: (trigger: HTMLButtonElement) => void;
  onOpenGenerate?: () => void;
  /** Bumps PromptComposerV2 vary signal in the Direction drawer (AI preview vary). */
  onBumpPromptVary?: () => void;
  onContinueSketching?: (sketchId: string) => void;
  onOpenBrainstorm?: (sketchId: string) => void;
  onEditVector?: (itemId: string) => void;
};

export function InspectorPanelV3({
  projectId,
  inspectMode = false,
  onExitInspect,
  onOpenGenerate,
  onBumpPromptVary,
  onContinueSketching,
  onOpenBrainstorm,
  onEditVector,
}: InspectorPanelV3Props) {
  const { state, dispatch } = useCanvas();
  const { selection, items, prompt } = state;
  const { tasteProfile: projectTasteProfile, designTokens: projectTokens } =
    useProjectDesignState(projectId);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const { width: panelWidth, resizing: isResizing, handleProps: resizeHandleProps } = useRailResize({
    side: "right",
    storageKey: "studio-os:right-panel-width",
    defaultWidth: 268,
    minWidth: 240,
    maxWidth: 380,
  });

  // ── Inspector content logic ────────────────────────────────────────

  const documentColors = React.useMemo(() => {
    const colors: string[] = [];
    for (const item of items) {
      if (item.kind === "reference" && item.extracted?.colors) {
        colors.push(...item.extracted.colors);
      }
    }
    if (projectTokens) {
      colors.push(...Object.values(projectTokens.colors));
    }
    return dedupeDocumentColors(colors);
  }, [items, projectTokens]);

  const selectedItems = React.useMemo(
    () => items.filter((item) => selection.selectedItemIds.includes(item.id)),
    [items, selection.selectedItemIds]
  );
  const singleSelected: CanvasItem | null =
    selectedItems.length === 1 ? selectedItems[0] : null;
  const activeNodeItem: CanvasItem | null = React.useMemo(() => {
    if (singleSelected) return singleSelected;
    if (
      selectedItems.length === 0 &&
      selection.selectedNodeIds.length > 0 &&
      selection.activeItemId
    ) {
      return items.find((item) => item.id === selection.activeItemId) ?? null;
    }
    return null;
  }, [singleSelected, selectedItems.length, selection.selectedNodeIds.length, selection.activeItemId, items]);

  // For canvas-level frame/text items, synthesize a minimal ArtboardItem so
  // DesignNodeInspector can handle them without any changes to that component.
  const activeArtboard: ArtboardItem | null = React.useMemo(() => {
    if (activeNodeItem?.kind === "artboard") return activeNodeItem as ArtboardItem;
    if (activeNodeItem?.kind === "frame" || activeNodeItem?.kind === "text") {
      const item = activeNodeItem as FrameItem | TextItem;
      const designNode = canvasItemToDesignNode(item);
      return {
        id: item.id,
        kind: "artboard" as const,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        zIndex: item.zIndex,
        locked: item.locked,
        siteId: item.id,
        breakpoint: "desktop" as const,
        name: item.name,
        pageTree: designNode,
        compiledCode: null,
      } as ArtboardItem;
    }
    return null;
  }, [activeNodeItem]);

  const isV6Tree = activeArtboard ? isDesignNodeTree(activeArtboard.pageTree) : false;

  const selectedNode: PageNode | null =
    activeArtboard && selection.selectedNodeId && !isV6Tree
      ? findNodeById(activeArtboard.pageTree as PageNode, selection.selectedNodeId)
      : null;

  // Get all selected DesignNodes for multi-select support (including component instance children).
  // For canvas-level frame/text items with no inner node selected, show the item root.
  const selectedDesignNodes: DesignNode[] = React.useMemo(() => {
    if (!activeArtboard || !isV6Tree) return [];
    const tree = activeArtboard.pageTree as unknown as DesignNode;
    let resolvedTreeCache: DesignNode | null = null;
    const getResolvedTree = () => {
      if (!resolvedTreeCache) {
        resolvedTreeCache = resolveTree(tree, state.components ?? []);
      }
      return resolvedTreeCache;
    };
    const lookupNode = (id: string): DesignNode | null => {
      if (!id.includes("::")) {
        const direct = findDesignNodeById(tree, id);
        if (direct) return direct;
      }
      if (id.includes("::") || (state.components?.length ?? 0) > 0) {
        return findDesignNodeById(getResolvedTree(), id);
      }
      return null;
    };

    // If an inner node is selected, resolve it; otherwise show the root node itself.
    if (selection.selectedNodeIds.length > 0) {
      const resolved = selection.selectedNodeIds
        .map(lookupNode)
        .filter((n): n is DesignNode => n !== null);
      if (resolved.length > 0) return resolved;
    }
    // Primary id without multi-select ids (or stale ids above) — still resolve single selection.
    if (selection.selectedNodeId) {
      const one = lookupNode(selection.selectedNodeId);
      if (one) return [one];
    }
    // No inner selection — show the item root node (frame/text canvas items)
    const isCanvasFrameOrText =
      singleSelected?.kind === "frame" || singleSelected?.kind === "text";
    if (isCanvasFrameOrText) {
      return [tree];
    }
    return [];
  }, [activeArtboard, isV6Tree, selection.selectedNodeIds, selection.selectedNodeId, singleSelected, state.components]);

  // ── Breakpoint badge ───────────────────────────────────────────────
  const artboardBreakpoint = resolveArtboardBreakpoint(activeArtboard, state.activeBreakpoint);
  const showBreakpointBadge = artboardBreakpoint !== "desktop";
  const breakpointBadgeWidth =
    activeArtboard &&
    (activeArtboard.breakpoint ?? "desktop") === artboardBreakpoint &&
    activeArtboard.width > 0 &&
    (artboardBreakpoint === "desktop" || activeArtboard.width !== BREAKPOINT_WIDTHS.desktop)
      ? Math.round(activeArtboard.width)
      : BREAKPOINT_WIDTHS[artboardBreakpoint];

  const isCanvasRootItem =
    singleSelected?.kind === "frame" || singleSelected?.kind === "text";

  const isBlankCanvasFrame =
    singleSelected?.kind === "frame" && (singleSelected.children?.length ?? 0) === 0;

  const handleMoveCanvasItem = React.useCallback(
    (x: number, y: number) => {
      if (!singleSelected) return;
      dispatch({ type: "MOVE_ITEM", itemId: singleSelected.id, x, y });
    },
    [dispatch, singleSelected]
  );

  const selectionSummary = React.useMemo(() => {
    if (selectedDesignNodes.length > 1) {
      const firstNode = selectedDesignNodes[0];
      const firstEffectiveStyle = firstNode
        ? resolveEffectiveStyle(firstNode, artboardBreakpoint)
        : undefined;
      return {
        title: `${selectedDesignNodes.length} layers`,
        meta: activeArtboard ? `MULTI · ${artboardBreakpoint.toUpperCase()}` : "MULTI-EDIT",
        icon: getSelectionSummaryIcon(firstNode?.type, firstEffectiveStyle),
        canRefine: true,
        onRename: undefined,
      };
    }

    if (selectedDesignNodes.length === 1) {
      const node = selectedDesignNodes[0];
      const effectiveNodeStyle = resolveEffectiveStyle(node, artboardBreakpoint);
      const nodeTitle = node.name || formatNodeType(node.type);
      const isSelectedVectorFrame = Boolean(
        singleSelected &&
          node.id === singleSelected.id &&
          isEditableVectorFrame(singleSelected)
      );
      const kindMeta = isSelectedVectorFrame
        ? "VECTOR"
        : node.type === "frame"
          ? effectiveNodeStyle.display === "grid"
            ? "GRID"
            : effectiveNodeStyle.display === "flex" || Boolean(effectiveNodeStyle.flexDirection)
              ? "STACK"
              : "FRAME"
          : formatNodeType(node.type).toUpperCase();
      const onRename =
        isCanvasRootItem && singleSelected && node.id === singleSelected.id
          ? (nextName: string) => {
              dispatch({ type: "PUSH_HISTORY", description: "Renamed item" });
              dispatch({
                type: "UPDATE_ITEM",
                itemId: singleSelected.id,
                changes: { name: nextName } as Partial<FrameItem | TextItem>,
              });
            }
          : activeArtboard && !node.id.includes("::")
            ? (nextName: string) => {
                dispatch({ type: "PUSH_HISTORY", description: "Renamed layer" });
                dispatch({
                  type: "UPDATE_NODE",
                  itemId: activeArtboard.id,
                  nodeId: node.id,
                  changes: { name: nextName },
                });
              }
            : undefined;
      return {
        title: nodeTitle,
        meta: `${kindMeta} · ${artboardBreakpoint.toUpperCase()}`,
        icon: getSelectionSummaryIcon(
          node.type,
          effectiveNodeStyle,
          isSelectedVectorFrame ? singleSelected : undefined
        ),
        canRefine: !isBlankCanvasFrame && node.type !== "text" && singleSelected?.kind !== "text",
        onRename,
      };
    }

    if (selectedNode) {
      const nodeTitle = selectedNode.name || formatNodeType(selectedNode.type);
      return {
        title: nodeTitle,
        meta: `${formatNodeType(selectedNode.type).toUpperCase()} · ${artboardBreakpoint.toUpperCase()}`,
        icon: getSelectionSummaryIcon(selectedNode.type),
        canRefine: selectedNode.type !== "heading" && selectedNode.type !== "paragraph",
        onRename: activeArtboard
          ? (nextName: string) => {
              dispatch({ type: "PUSH_HISTORY", description: "Renamed layer" });
              dispatch({
                type: "UPDATE_NODE",
                itemId: activeArtboard.id,
                nodeId: selectedNode.id,
                changes: { name: nextName },
              });
            }
          : undefined,
      };
    }

    if (singleSelected) {
      const kindLabel = isEditableVectorFrame(singleSelected)
        ? "VECTOR"
        : singleSelected.kind === "reference" && isCapturedPageReference(singleSelected) ? "SCREEN"
        : formatNodeType(singleSelected.kind).toUpperCase();
      const onRename =
        singleSelected.kind === "reference"
          ? (nextName: string) => {
              dispatch({ type: "PUSH_HISTORY", description: "Renamed reference" });
              dispatch({
                type: "UPDATE_ITEM",
                itemId: singleSelected.id,
                changes: { title: nextName } as Partial<ReferenceItem>,
              });
            }
          : singleSelected.kind === "sketch"
            ? (nextName: string) => {
                dispatch({ type: "PUSH_HISTORY", description: "Renamed sketch" });
                dispatch({
                  type: "UPDATE_SKETCH",
                  sketchId: singleSelected.id,
                  patch: { name: nextName },
                });
              }
            : "name" in singleSelected
              ? (nextName: string) => {
                  dispatch({ type: "PUSH_HISTORY", description: "Renamed item" });
                  dispatch({
                    type: "UPDATE_ITEM",
                    itemId: singleSelected.id,
                    changes: { name: nextName } as Partial<CanvasItem>,
                  });
                }
              : undefined;
      return {
        title:
          "name" in singleSelected && singleSelected.name
            ? singleSelected.name
            : singleSelected.kind === "reference" && singleSelected.title
              ? singleSelected.title
              : formatNodeType(singleSelected.kind),
        meta:
          singleSelected.kind === "sketch"
            ? `${kindLabel} · ${singleSelected.strokes.length} ${singleSelected.strokes.length === 1 ? "STROKE" : "STROKES"}`
            : `${kindLabel} · ${Math.round(singleSelected.width)} × ${Math.round(singleSelected.height)}`,
        icon: getSelectionSummaryIcon(singleSelected.kind, undefined, singleSelected),
        canRefine:
          !isBlankCanvasFrame &&
          (singleSelected.kind === "artboard" ||
            singleSelected.kind === "frame"),
        onRename,
      };
    }

    if (selectedItems.length > 1) {
      return {
        title: `${selectedItems.length} items`,
        meta: "CANVAS SELECTION",
        icon: IconGrid4,
        canRefine: false,
        onRename: undefined,
      };
    }

    return null;
  }, [
    activeArtboard,
    artboardBreakpoint,
    dispatch,
    isBlankCanvasFrame,
    isCanvasRootItem,
    selectedDesignNodes,
    selectedItems.length,
    selectedNode,
    singleSelected,
  ]);

  const handleRefineWithTaste = React.useCallback(() => {
    const target = selectionSummary?.title ?? "the current canvas";
    if (!prompt.value.trim()) {
      dispatch({
        type: "SET_PROMPT",
        value: `Refine ${target} with the active taste profile. Preserve the intent, tighten hierarchy, improve spacing, and make the result feel more Studio OS: precise, editorial, and production-ready.`,
      });
    }
    onOpenGenerate?.();
  }, [dispatch, onOpenGenerate, prompt.value, selectionSummary?.title]);

  let inspectorContent: React.ReactNode;

  if (inspectMode) {
    const inspectNode = selectedDesignNodes[0] ?? null;
    const inspectEffectiveStyle = inspectNode
      ? resolveEffectiveStyle(inspectNode, artboardBreakpoint)
      : null;
    inspectorContent = (
      <InspectDevPanel
        node={inspectNode}
        effectiveStyle={inspectEffectiveStyle}
        canvasItem={singleSelected}
        measuredSize={
          singleSelected ? { width: singleSelected.width, height: singleSelected.height } : null
        }
        onExit={() => onExitInspect?.()}
      />
    );
  } else if (selectedDesignNodes.length > 0 && activeArtboard) {
    inspectorContent = (
      <>
        {selection.selectedNodeIds.length > 1 && <MultiSelectActionBar />}
        <DesignNodeInspector
          artboard={activeArtboard}
          nodes={selectedDesignNodes}
          documentColors={documentColors}
          tasteProfile={projectTasteProfile}
          designTokens={projectTokens}
          isCanvasRootItem={isCanvasRootItem}
          canvasPosition={
            singleSelected ? { x: singleSelected.x, y: singleSelected.y } : undefined
          }
          onMoveCanvasItem={isCanvasRootItem ? handleMoveCanvasItem : undefined}
          onEditVector={onEditVector}
        />
      </>
    );
  } else if (selectedNode && activeArtboard) {
    inspectorContent = (
      <InspectorSkeleton
        artboard={activeArtboard}
        node={selectedNode}
        documentColors={documentColors}
      />
    );
  } else if (singleSelected?.kind === "reference") {
    inspectorContent = <ReferenceInspector key={singleSelected.id} item={singleSelected} />;
  } else if (singleSelected?.kind === "code") {
    inspectorContent = <CodeItemInspector key={singleSelected.id} item={singleSelected} />;
  } else if (singleSelected?.kind === "sketch") {
    inspectorContent = (
      <SketchItemInspector
        key={singleSelected.id}
        item={singleSelected}
        onContinueSketching={onContinueSketching}
        onOpenBrainstorm={onOpenBrainstorm}
      />
    );
  } else if (singleSelected?.kind === "artboard") {
    inspectorContent = (
      <ArtboardInspector item={singleSelected} />
    );
  } else if (selectedItems.length > 1) {
    inspectorContent = (
      <>
        <MultiSelectActionBar />
        <MultiItemSelectionList items={selectedItems} />
      </>
    );
  } else {
    inspectorContent = (
      <EmptySelection
        projectId={projectId}
        tasteProfile={projectTasteProfile}
        documentColors={documentColors}
      />
    );
  }

  // ── Scroll-to on node selection ──────────────────────────────────────
  const inspectorScrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!selection.selectedNodeId) return;
    const scrollEl = inspectorScrollRef.current;
    if (!scrollEl) return;
    const target = scrollEl.querySelector("[data-inspector-first-section]");
    if (target) {
      // Use block:"nearest" to prevent scroll from escaping the
      // inspector panel and shifting the page/canvas shell.
      target.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [selection.selectedNodeId]);

  const handleAcceptPreview = React.useCallback(() => {
    dispatch({ type: "ACCEPT_AI_PREVIEW" });
  }, [dispatch]);

  const handleRejectPreview = React.useCallback(() => {
    dispatch({ type: "RESTORE_AI_PREVIEW" });
  }, [dispatch]);

  const handleVaryPreview = React.useCallback(() => {
    const aiPrompt = state.aiPreview?.prompt ?? "";
    dispatch({ type: "RESTORE_AI_PREVIEW" });
    dispatch({ type: "SET_PROMPT", value: aiPrompt });
    onBumpPromptVary?.();
  }, [dispatch, state.aiPreview?.prompt, onBumpPromptVary]);

  // ── Render ─────────────────────────────────────────────────────────

  return (
    <aside
      ref={containerRef}
      {...STUDIO_INSPECTOR_ROOT_PROPS}
      className="editor-inspector editor-panel absolute top-[68px] right-3 z-20 flex max-h-[calc(100%-80px)] flex-col overflow-hidden"
      style={{ width: panelWidth }}
    >
      {/* Left-edge resize handle */}
      <div
        {...resizeHandleProps}
        aria-label="Resize inspector panel"
        className="group absolute top-0 bottom-0 left-0 z-30 w-1.5 cursor-col-resize touch-none select-none"
      >
        <span
          className={`pointer-events-none absolute top-0 bottom-0 left-0 w-px transition-colors ${
            isResizing ? "bg-[var(--accent)]" : "bg-transparent group-hover:bg-[var(--accent)]/60 group-focus-visible:bg-[var(--accent)]"
          }`}
        />
      </div>
      {selectionSummary && (
        <InspectorSelectionSummary
          title={selectionSummary.title}
          meta={selectionSummary.meta}
          icon={selectionSummary.icon}
          showTasteAction={selectionSummary.canRefine}
          onRefineWithTaste={handleRefineWithTaste}
          onRename={selectionSummary.onRename}
        />
      )}

      {/* Breakpoint badge (below header, non-desktop only) — shrink-0 */}
      {showBreakpointBadge && activeArtboard && (
        <div className="shrink-0">
          <BreakpointBadge
            breakpoint={artboardBreakpoint as "mobile"}
            width={breakpointBadgeWidth}
          />
        </div>
      )}

      {/* Content area: hugs its content; scrolls once the panel hits its max height. */}
      <div
        ref={inspectorScrollRef}
        className="min-h-0 flex-initial overflow-y-auto overscroll-contain"
      >
        {/* AI Preview bar */}
        <AnimatePresence>
          {state.aiPreview?.active && !prompt.isGenerating && (
            <AIPreviewBar
              onAccept={handleAcceptPreview}
              onReject={handleRejectPreview}
              onVary={handleVaryPreview}
            />
          )}
        </AnimatePresence>

        <div>{inspectorContent}</div>
      </div>
    </aside>
  );
}
