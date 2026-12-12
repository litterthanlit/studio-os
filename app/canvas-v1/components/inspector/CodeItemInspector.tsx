"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  CODE_LANGUAGES,
  defaultCodeViewMode,
  isPreviewableCodeLanguage,
  sanitizePreviewUrl,
  type CodeItem,
  type CodeViewMode,
} from "@/lib/canvas/unified-canvas-state";
import {
  InspectorSection,
  InspectorTextInput,
  InspectorTextarea,
  InspectorSelect,
  InspectorNumberInput,
} from "./InspectorField";

const VIEWPORT_PRESETS = [
  { label: "Mobile", width: 390, height: 680 },
  { label: "Card", width: 640, height: 420 },
  { label: "Desktop", width: 1280, height: 800 },
] as const;

// Keep keystrokes local so typing doesn't re-render the preview controls.
function CodeContentField({ item }: { item: CodeItem }) {
  const { dispatch } = useCanvas();
  const [draft, setDraft] = React.useState<{ base: string; value: string } | null>(null);
  const pendingEdit = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Undo and remote edits supersede the draft. A selection change unmounts the field.
  if (draft && draft.base !== item.content) setDraft(null);
  React.useLayoutEffect(() => {
    return () => {
      clearTimeout(pendingEdit.current);
      pendingEdit.current = undefined;
    };
  }, [item.id, item.content]);

  function commit(next: string) {
    if (pendingEdit.current === undefined) return;
    clearTimeout(pendingEdit.current);
    pendingEdit.current = undefined;
    if (next === item.content) return;
    dispatch({ type: "PUSH_HISTORY", description: "Edit code" });
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { content: next } });
  }

  return (
    <InspectorTextarea
      aria-label="Code content"
      value={draft?.value ?? item.content}
      rows={10}
      spellCheck={false}
      className="min-h-[160px] font-mono"
      placeholder="Paste HTML, TSX, SVG, CSS, or spec…"
      onChange={(e) => {
        const next = e.target.value;
        setDraft({ base: item.content, value: next });
        clearTimeout(pendingEdit.current);
        pendingEdit.current = setTimeout(() => commit(next), 400);
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );
}

export function CodeItemInspector({ item }: { item: CodeItem }) {
  const { dispatch } = useCanvas();
  const inspector = React.useRef<HTMLDivElement>(null);
  const [name, setName] = React.useState(item.name);
  const [urlDraft, setUrlDraft] = React.useState(item.previewUrl ?? "");
  const [urlError, setUrlError] = React.useState<string | null>(null);
  const [widthDraft, setWidthDraft] = React.useState(String(Math.round(item.width)));
  const [heightDraft, setHeightDraft] = React.useState(String(Math.round(item.height)));

  // Canvas drags prevent native blur and may unmount the inspector on pointerdown.
  // Commit the active field before the selection changes.
  React.useEffect(() => {
    function blurOnOutsidePress(event: PointerEvent) {
      if (event.button !== 0 || !(event.target instanceof Node)) return;
      const root = inspector.current;
      if (!root || root.contains(event.target)) return;
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      if (root.contains(field)) field.blur();
    }
    document.addEventListener("pointerdown", blurOnOutsidePress, true);
    return () => document.removeEventListener("pointerdown", blurOnOutsidePress, true);
  }, []);

  React.useEffect(() => {
    setName(item.name);
    setUrlDraft(item.previewUrl ?? "");
    setUrlError(null);
    setWidthDraft(String(Math.round(item.width)));
    setHeightDraft(String(Math.round(item.height)));
  }, [item.id, item.name, item.previewUrl, item.width, item.height]);

  const safeUrl = sanitizePreviewUrl(item.previewUrl);
  const canPreview = Boolean(safeUrl) || isPreviewableCodeLanguage(item.language);
  const mode: CodeViewMode =
    canPreview &&
    (item.viewMode === "preview" ||
      (item.viewMode === undefined && defaultCodeViewMode(item.language, safeUrl) === "preview"))
      ? "preview"
      : "code";

  const commitSize = (nextW: number, nextH: number, label = "Resize preview") => {
    const clampedW = Math.max(120, Math.round(nextW));
    const clampedH = Math.max(80, Math.round(nextH));
    if (clampedW === Math.round(item.width) && clampedH === Math.round(item.height)) return;
    dispatch({ type: "PUSH_HISTORY", description: label });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { width: clampedW, height: clampedH } as Partial<CodeItem>,
    });
  };

  const commitPreviewUrl = () => {
    const trimmed = urlDraft.trim();
    if (!trimmed) {
      setUrlError(null);
      if (!item.previewUrl) return;
      dispatch({ type: "PUSH_HISTORY", description: "Clear preview URL" });
      dispatch({
        type: "UPDATE_ITEM",
        itemId: item.id,
        changes: { previewUrl: undefined } as Partial<CodeItem>,
      });
      return;
    }
    const sanitized = sanitizePreviewUrl(trimmed);
    if (!sanitized) {
      setUrlError("Enter an https:// URL or http://localhost URL");
      return;
    }
    setUrlError(null);
    if (sanitized === item.previewUrl) return;
    dispatch({ type: "PUSH_HISTORY", description: "Set preview URL" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { previewUrl: sanitized, viewMode: "preview" } as Partial<CodeItem>,
    });
  };

  return (
    <div ref={inspector} className="px-3 pb-4">
      <InspectorSection label="Surface">
        <InspectorTextInput
          aria-label="Code item name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const next = name.trim() || "Code";
            setName(next);
            if (next === item.name) return;
            dispatch({ type: "PUSH_HISTORY", description: "Rename code" });
            dispatch({
              type: "UPDATE_ITEM",
              itemId: item.id,
              changes: { name: next } as Partial<CodeItem>,
            });
          }}
          placeholder="Label"
        />

        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <InspectorSelect
            aria-label="Code language"
            value={item.language}
            onChange={(e) => {
              const nextLanguage = e.target.value;
              dispatch({ type: "PUSH_HISTORY", description: "Set code language" });
              dispatch({
                type: "UPDATE_ITEM",
                itemId: item.id,
                changes: {
                  language: nextLanguage,
                  ...(item.viewMode === undefined &&
                  defaultCodeViewMode(nextLanguage, item.previewUrl) === "preview"
                    ? { viewMode: "preview" }
                    : {}),
                } as Partial<CodeItem>,
              });
            }}
          >
            {!CODE_LANGUAGES.includes(item.language as (typeof CODE_LANGUAGES)[number]) && (
              <option value={item.language}>{item.language}</option>
            )}
            {CODE_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {language}
              </option>
            ))}
          </InspectorSelect>

          <div
            role="group"
            aria-label="View mode"
            className="grid h-7 grid-cols-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-0.5"
          >
            {(["preview", "code"] as const).map((tab) => {
              const active = mode === tab;
              const disabled = tab === "preview" && !canPreview;
              return (
                <button
                  key={tab}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    if (active) return;
                    dispatch({ type: "PUSH_HISTORY", description: `Switch to ${tab} mode` });
                    dispatch({
                      type: "UPDATE_ITEM",
                      itemId: item.id,
                      changes: { viewMode: tab } as Partial<CodeItem>,
                    });
                  }}
                  className={cn(
                    "cursor-pointer rounded-[4px] text-[11px] font-medium capitalize transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                    active
                      ? "bg-[var(--card-bg)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>
      </InspectorSection>

      <InspectorSection label="Viewport">
        <div className="grid grid-cols-3 gap-1">
          {VIEWPORT_PRESETS.map((preset) => {
            const active = Math.round(item.width) === preset.width;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => commitSize(preset.width, preset.height, `Set ${preset.label} preview size`)}
                className={cn(
                  "h-6 cursor-pointer rounded-[4px] border text-[10.5px] font-medium transition-colors",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                    : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                {preset.label} {preset.width}
              </button>
            );
          })}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span className="w-3 shrink-0 font-mono">W</span>
            <InspectorNumberInput
              aria-label="Preview width"
              min={120}
              value={widthDraft}
              onChange={(e) => setWidthDraft(e.target.value)}
              onBlur={() => {
                const parsed = Number(widthDraft);
                if (Number.isFinite(parsed) && parsed > 0) commitSize(parsed, item.height);
                else setWidthDraft(String(Math.round(item.width)));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span className="w-3 shrink-0 font-mono">H</span>
            <InspectorNumberInput
              aria-label="Preview height"
              min={80}
              value={heightDraft}
              onChange={(e) => setHeightDraft(e.target.value)}
              onBlur={() => {
                const parsed = Number(heightDraft);
                if (Number.isFinite(parsed) && parsed > 0) commitSize(item.width, parsed);
                else setHeightDraft(String(Math.round(item.height)));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        </div>
      </InspectorSection>

      <InspectorSection label="Live URL">
        <InspectorTextInput
          aria-label="Preview URL"
          value={urlDraft}
          onChange={(e) => {
            setUrlDraft(e.target.value);
            if (urlError) setUrlError(null);
          }}
          onBlur={commitPreviewUrl}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          placeholder="http://localhost:3000 or https://…"
        />
        {urlError && (
          <p role="alert" className="mt-1 text-[10.5px] leading-snug text-[var(--destructive)]">
            {urlError}
          </p>
        )}
      </InspectorSection>

      <InspectorSection label="Content">
        <CodeContentField item={item} />
      </InspectorSection>
    </div>
  );
}
