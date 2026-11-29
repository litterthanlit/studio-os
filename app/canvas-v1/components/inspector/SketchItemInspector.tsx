"use client";

import * as React from "react";
import { ArrowRight, Eye, EyeOff, Trash2, Unlink } from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import type { CanvasItem, SketchItem } from "@/lib/canvas/unified-canvas-state";
import { isValidSketchTarget } from "@/lib/canvas/sketch-path";
import { IconSketchBrush } from "../EditorIcons";
import {
  InspectorDivider,
  InspectorLabel,
  InspectorRow,
  InspectorSection,
  InspectorTextarea,
} from "./InspectorField";

function targetDisplayName(item: CanvasItem): string {
  if ("name" in item && typeof item.name === "string" && item.name.trim()) {
    return item.name.trim();
  }
  if (item.kind === "reference" && item.title?.trim()) {
    return item.title.trim();
  }
  return item.kind.charAt(0).toUpperCase() + item.kind.slice(1);
}

type SketchItemInspectorProps = {
  item: SketchItem;
  onContinueSketching?: (sketchId: string) => void;
  onOpenBrainstorm?: (sketchId: string) => void;
};

export function SketchItemInspector({
  item,
  onContinueSketching,
  onOpenBrainstorm,
}: SketchItemInspectorProps) {
  const { state, dispatch } = useCanvas();
  const [labelDraft, setLabelDraft] = React.useState(item.label ?? "");
  const [syncedLabel, setSyncedLabel] = React.useState(item.label ?? "");
  const debounceTimerRef = React.useRef<number | null>(null);

  const incomingLabel = item.label ?? "";
  if (syncedLabel !== incomingLabel) {
    setSyncedLabel(incomingLabel);
    setLabelDraft(incomingLabel);
  }

  React.useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const attachedTarget = React.useMemo(() => {
    if (!item.targetItemId) return null;
    return (
      state.items.find(
        (candidate) =>
          candidate.id === item.targetItemId &&
          candidate.id !== item.id &&
          isValidSketchTarget(candidate),
      ) ?? null
    );
  }, [item.id, item.targetItemId, state.items]);

  const isVisible = item.visible !== false;

  const commitLabel = React.useCallback(
    (nextValue: string) => {
      const normalized = nextValue.trim();
      const prev = (item.label ?? "").trim();
      if (normalized === prev) return;
      dispatch({ type: "PUSH_HISTORY", description: "Updated sketch caption" });
      dispatch({
        type: "UPDATE_SKETCH",
        sketchId: item.id,
        patch: { label: normalized || undefined },
      });
    },
    [dispatch, item.id, item.label],
  );

  const handleLabelChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    setLabelDraft(next);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      commitLabel(next);
    }, 350);
  };

  const handleLabelBlur = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    commitLabel(labelDraft);
  };

  const handleDetach = () => {
    dispatch({ type: "PUSH_HISTORY", description: "Detached sketch" });
    dispatch({
      type: "UPDATE_SKETCH",
      sketchId: item.id,
      patch: { targetItemId: null },
    });
  };

  const handleToggleVisible = () => {
    dispatch({
      type: "PUSH_HISTORY",
      description: isVisible ? "Hid sketch" : "Showed sketch",
    });
    dispatch({
      type: "UPDATE_SKETCH",
      sketchId: item.id,
      patch: { visible: !isVisible },
    });
  };

  const handleClear = () => {
    dispatch({ type: "PUSH_HISTORY", description: "Cleared sketch" });
    dispatch({
      type: "CLEAR_SKETCH",
      sketchId: item.id,
    });
  };

  return (
    <div className="px-3 pb-3 pt-1">
      <InspectorSection label="Attachment">
        {attachedTarget ? (
          <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
              <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                {targetDisplayName(attachedTarget)}
              </span>
            </div>
            <button
              type="button"
              onClick={handleDetach}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Unlink size={11} strokeWidth={1.5} />
              <span>Detach</span>
            </button>
          </div>
        ) : (
          <div className="rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5 text-[11.5px] text-[var(--text-muted)]">
            Free-floating on canvas
          </div>
        )}
      </InspectorSection>

      <InspectorSection label="Strokes">
        <InspectorRow>
          <div className="flex h-7 items-center rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
            {item.strokes.length} {item.strokes.length === 1 ? "stroke" : "strokes"}
          </div>
          <button
            type="button"
            aria-pressed={isVisible}
            onClick={handleToggleVisible}
            className="inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
          >
            {isVisible ? (
              <>
                <Eye size={12} strokeWidth={1.5} />
                <span>Visible</span>
              </>
            ) : (
              <>
                <EyeOff size={12} strokeWidth={1.5} />
                <span>Hidden</span>
              </>
            )}
          </button>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection label="Caption">
        <InspectorLabel>Note or intent</InspectorLabel>
        <InspectorTextarea
          aria-label="Sketch caption"
          value={labelDraft}
          onChange={handleLabelChange}
          onBlur={handleLabelBlur}
          placeholder="Add context for this sketch or redline..."
          rows={3}
        />
      </InspectorSection>

      <InspectorDivider />

      <InspectorSection label="Actions" className="mt-2">
        <div className="flex flex-col gap-1.5">
          {onContinueSketching && (
            <button
              type="button"
              onClick={() => onContinueSketching(item.id)}
              className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              <IconSketchBrush size={13} strokeWidth={1.1} />
              <span>Continue sketching (B)</span>
            </button>
          )}
          {onOpenBrainstorm && (
            <button
              type="button"
              onClick={() => onOpenBrainstorm(item.id)}
              className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 text-[12px] font-medium text-[var(--accent-text)] transition-colors hover:border-[#4B57DB] hover:bg-[var(--accent-subtle)]"
            >
              <span>Brainstorm</span>
              <ArrowRight size={12} strokeWidth={1.5} />
            </button>
          )}
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--destructive)]/40 hover:bg-[var(--destructive)]/10 hover:text-[var(--destructive)]"
          >
            <Trash2 size={12} strokeWidth={1.5} />
            <span>Clear sketch</span>
          </button>
        </div>
      </InspectorSection>
    </div>
  );
}
