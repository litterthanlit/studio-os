"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasStateGetter } from "@/lib/canvas/canvas-store";
import {
  CODE_CONTENT_MAX_CHARS,
  CODE_ITEM_MIN_HEIGHT,
  CODE_ITEM_MIN_WIDTH,
  CODE_LANGUAGES,
  getCodePreviewState,
  sanitizePreviewUrl,
  type CodeItem,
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

export function CodeItemInspector({ item }: { item: CodeItem }) {
  const dispatch = useCanvasDispatch();
  const getState = useCanvasStateGetter();
  const [name, setName] = React.useState(item.name);
  const [content, setContent] = React.useState(item.content);
  const [urlDraft, setUrlDraft] = React.useState(item.previewUrl ?? "");
  const [urlError, setUrlError] = React.useState<string | null>(null);
  const [widthDraft, setWidthDraft] = React.useState(String(Math.round(item.width)));
  const [heightDraft, setHeightDraft] = React.useState(String(Math.round(item.height)));
  const [previousItem, setPreviousItem] = React.useState(item);
  const pendingContent = React.useRef<{ content: string; previous: string; timeout: number } | null>(null);

  if (item !== previousItem) {
    setPreviousItem(item);
    if (item.name !== previousItem.name) setName(item.name);
    if (item.content !== previousItem.content) setContent(item.content);
    if (item.width !== previousItem.width) setWidthDraft(String(Math.round(item.width)));
    if (item.height !== previousItem.height) setHeightDraft(String(Math.round(item.height)));
    if (item.previewUrl !== previousItem.previewUrl) {
      setUrlDraft(item.previewUrl ?? "");
      setUrlError(null);
    }
  }

  const { mode, available: canPreview } = getCodePreviewState(item);
  const flushContent = React.useCallback(() => {
    const pending = pendingContent.current;
    if (!pending) return;
    window.clearTimeout(pending.timeout);
    pendingContent.current = null;
    const current = getState().items.find((entry) => entry.id === item.id);
    if (current?.kind !== "code" || current.content !== pending.previous || current.content === pending.content) return;
    dispatch({ type: "PUSH_HISTORY", description: "Edit code" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { content: pending.content },
    });
  }, [dispatch, getState, item.id]);

  React.useEffect(() => flushContent, [flushContent]);

  const commitSize = (nextW: number, nextH: number, label = "Resize preview") => {
    const clampedW = Math.max(CODE_ITEM_MIN_WIDTH, Math.round(nextW));
    const clampedH = Math.max(CODE_ITEM_MIN_HEIGHT, Math.round(nextH));
    setWidthDraft(String(clampedW));
    setHeightDraft(String(clampedH));
    if (clampedW === item.width && clampedH === item.height) return;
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
      setUrlDraft("");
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
      setUrlError("Enter an HTTPS URL or a loopback HTTP URL.");
      return;
    }
    setUrlDraft(sanitized);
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
    <div className="px-4 pb-4">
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
                changes: { language: nextLanguage },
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
                  aria-pressed={active}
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
                    "cursor-pointer rounded-[3px] text-[11px] font-medium capitalize transition-colors disabled:cursor-not-allowed disabled:opacity-40",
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
            const active = item.width === preset.width && item.height === preset.height;
            return (
              <button
                key={preset.label}
                type="button"
                aria-pressed={active}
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
              min={CODE_ITEM_MIN_WIDTH}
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
              min={CODE_ITEM_MIN_HEIGHT}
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
          aria-invalid={urlError !== null}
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
        <InspectorTextarea
          aria-label="Code content"
          value={content}
          maxLength={CODE_CONTENT_MAX_CHARS}
          rows={10}
          spellCheck={false}
          className="min-h-[160px] font-mono"
          placeholder="Paste HTML, TSX, SVG, CSS, or spec…"
          onChange={(e) => {
            const next = e.target.value;
            setContent(next);
            if (pendingContent.current) window.clearTimeout(pendingContent.current.timeout);
            pendingContent.current = {
              content: next,
              previous: item.content,
              timeout: window.setTimeout(flushContent, 400),
            };
          }}
          onBlur={flushContent}
        />
      </InspectorSection>
    </div>
  );
}
