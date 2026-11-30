"use client";

import * as React from "react";
import { Plus, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { useProjectDesignState } from "@/lib/canvas/use-project-design-state";
import {
  MAX_DESIGN_VARIABLES,
  MAX_NUMBER_VARIABLE_VALUE,
  MIN_NUMBER_VARIABLE_VALUE,
  createDefaultVariableStore,
  findVariableById,
  isSafeVariableColor,
  normalizeCssVarName,
  resolveVariableValue,
  slugifyVariableId,
  syncVariableStoreFromTaste,
  type DesignVariable,
  type DesignVariableScope,
} from "@/lib/canvas/design-variables";
import { ColorPickerPopover } from "./ColorPickerPopover";

type VariablesPanelProps = {
  projectId: string;
};

const CHECKER_BG =
  "repeating-conic-gradient(var(--inspector-border) 0% 25%, transparent 0% 50%)";

const SCOPE_OPTIONS: ReadonlyArray<{ id: DesignVariableScope; label: string }> = [
  { id: "color", label: "Color" },
  { id: "spacing", label: "Spacing" },
  { id: "radius", label: "Radius" },
];

const SECTIONS: ReadonlyArray<{
  scope: DesignVariableScope;
  title: string;
  emptyLabel: string;
}> = [
  { scope: "color", title: "Colors", emptyLabel: "No color tokens" },
  { scope: "spacing", title: "Spacing", emptyLabel: "No spacing tokens" },
  { scope: "radius", title: "Radius", emptyLabel: "No radius tokens" },
];

function clampNumber(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Math.max(MIN_NUMBER_VARIABLE_VALUE, Math.min(MAX_NUMBER_VARIABLE_VALUE, rounded));
}

function isValidColorDraft(raw: string): boolean {
  return isSafeVariableColor(raw);
}

function formatColorDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return trimmed.toUpperCase();
  return trimmed;
}

function uniqueVariableIdentifiers(
  rawName: string,
  scope: DesignVariableScope,
  existing: DesignVariable[],
): { id: string; cssVar: string } {
  const baseId = slugifyVariableId(rawName, scope);
  const baseCssVar = normalizeCssVarName(rawName, scope);
  const existingIds = new Set(existing.map((v) => v.id));
  const existingCssVars = new Set(existing.map((v) => v.cssVar));

  if (!existingIds.has(baseId) && !existingCssVars.has(baseCssVar)) {
    return { id: baseId, cssVar: baseCssVar };
  }

  for (let i = 2; i < 1000; i += 1) {
    const suffix = `-${i}`;
    const candidateId = `${baseId.slice(0, 64 - suffix.length)}${suffix}`;
    const candidateCssVar = normalizeCssVarName(
      `${baseCssVar.slice(2, 63 - suffix.length)}${suffix}`,
      scope,
    );
    if (!existingIds.has(candidateId) && !existingCssVars.has(candidateCssVar)) {
      return { id: candidateId, cssVar: candidateCssVar };
    }
  }

  const fallbackSuffix = `-${Date.now().toString(36).slice(-4)}`;
  return {
    id: `${baseId.slice(0, 56)}${fallbackSuffix}`,
    cssVar: normalizeCssVarName(`${baseCssVar.slice(2, 55)}${fallbackSuffix}`, scope),
  };
}

function TokenNameCell({
  variable,
  onRename,
}: {
  variable: DesignVariable;
  onRename: (variable: DesignVariable, nextName: string) => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(variable.name);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const settledRef = React.useRef(false);

  React.useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editing]);

  const startEdit = React.useCallback(() => {
    settledRef.current = false;
    setDraft(variable.name);
    setEditing(true);
  }, [variable.name]);

  const commit = React.useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    const trimmed = draft.trim().slice(0, 64);
    setEditing(false);
    if (trimmed && trimmed !== variable.name) {
      onRename(variable, trimmed);
    } else {
      setDraft(variable.name);
    }
  }, [draft, onRename, variable]);

  const cancel = React.useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    setDraft(variable.name);
    setEditing(false);
  }, [variable.name]);

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        value={draft}
        aria-label={`Rename ${variable.name}`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
        }}
        className="h-5 min-w-0 flex-1 rounded-[4px] border border-[var(--accent)] bg-[var(--inspector-control-bg)] px-1 text-[11.5px] font-medium text-[var(--inspector-control-text)] outline-none"
      />
    );
  }

  return (
    <button
      type="button"
      title={`${variable.cssVar} — double-click to rename`}
      onDoubleClick={startEdit}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "F2") {
          e.preventDefault();
          startEdit();
        }
      }}
      className="min-w-0 flex-1 cursor-text truncate rounded-[4px] bg-transparent px-0.5 text-left text-[11.5px] font-medium text-[var(--text-primary)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
    >
      {variable.name}
    </button>
  );
}

function NumberTokenInput({
  variable,
  value,
  onLiveChange,
  onResetBurst,
}: {
  variable: DesignVariable;
  value: number;
  onLiveChange: (variable: DesignVariable, nextValue: number) => void;
  onResetBurst: (variableId: string) => void;
}) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const displayValue = draft !== null ? draft : String(value);

  const commitDraft = React.useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (trimmed === "") {
        setDraft(null);
        onResetBurst(variable.id);
        return;
      }
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        const clamped = clampNumber(parsed);
        if (clamped !== value) {
          onLiveChange(variable, clamped);
        }
      }
      setDraft(null);
      onResetBurst(variable.id);
    },
    [onLiveChange, onResetBurst, value, variable],
  );

  return (
    <div className="flex h-6 w-[62px] shrink-0 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent)]/25">
      <input
        type="text"
        inputMode="decimal"
        aria-label={`${variable.name} value`}
        value={displayValue}
        onFocus={(e) => {
          setDraft(String(value));
          e.currentTarget.select();
        }}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          if (next.trim() !== "") {
            const parsed = Number(next);
            if (Number.isFinite(parsed)) {
              const clamped = clampNumber(parsed);
              if (clamped !== value) {
                onLiveChange(variable, clamped);
              }
            }
          }
        }}
        onBlur={(e) => commitDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commitDraft(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(null);
            onResetBurst(variable.id);
            e.currentTarget.blur();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const delta = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 8 : 1);
            const base = Number.isFinite(Number(displayValue)) ? Number(displayValue) : value;
            const next = clampNumber(base + delta);
            setDraft(String(next));
            if (next !== value) {
              onLiveChange(variable, next);
            }
          }
        }}
        className="w-full min-w-0 bg-transparent text-right font-mono text-[10.5px] tabular-nums text-[var(--inspector-control-text)] outline-none"
      />
      <span className="ml-0.5 shrink-0 select-none font-mono text-[9.5px] text-[var(--text-muted)]">
        px
      </span>
    </div>
  );
}

export function VariablesPanel({ projectId }: VariablesPanelProps) {
  const { state, dispatch } = useCanvas();
  const { designTokens, tasteProfile } = useProjectDesignState(projectId);

  const store = React.useMemo(
    () => state.variables ?? createDefaultVariableStore(designTokens, tasteProfile),
    [state.variables, designTokens, tasteProfile],
  );

  // Refs prevent duplicate initialization or stale closures during continuous drag edits.
  const storeRef = React.useRef(store);
  const storeInitializedRef = React.useRef(Boolean(state.variables));
  React.useLayoutEffect(() => {
    storeRef.current = store;
    storeInitializedRef.current = Boolean(state.variables);
  });

  const colorHistoryBurstRef = React.useRef(false);
  const numberHistoryBurstVarIdRef = React.useRef<string | null>(null);

  const [colorPicker, setColorPicker] = React.useState<{
    variableId: string;
    anchorEl: HTMLElement;
  } | null>(null);

  const [composerOpen, setComposerOpen] = React.useState(false);
  const [newScope, setNewScope] = React.useState<DesignVariableScope>("color");
  const [newName, setNewName] = React.useState("");
  const [newValue, setNewValue] = React.useState("#4B57DB");
  const [composerError, setComposerError] = React.useState<string | null>(null);
  const newNameInputRef = React.useRef<HTMLInputElement>(null);

  const ensureStoreInitialized = React.useCallback(() => {
    if (!storeInitializedRef.current) {
      storeInitializedRef.current = true;
      dispatch({ type: "SET_VARIABLE_STORE", store: storeRef.current });
    }
  }, [dispatch]);

  const canSyncTaste = Boolean(tasteProfile || designTokens);
  const atVariableCap = store.variables.length >= MAX_DESIGN_VARIABLES;
  const canDelete = store.variables.length > 1;

  const handleModeSwitch = React.useCallback(
    (modeId: string) => {
      const current = storeRef.current;
      if (modeId === current.activeModeId) return;
      dispatch({ type: "PUSH_HISTORY", description: "Switched token mode" });
      ensureStoreInitialized();
      dispatch({ type: "SET_ACTIVE_VARIABLE_MODE", modeId });
    },
    [dispatch, ensureStoreInitialized],
  );

  const handleSyncTaste = React.useCallback(() => {
    if (!tasteProfile && !designTokens) return;
    const synced = syncVariableStoreFromTaste(storeRef.current, designTokens, tasteProfile);
    dispatch({ type: "PUSH_HISTORY", description: "Synced tokens from taste" });
    storeInitializedRef.current = true;
    dispatch({ type: "SET_VARIABLE_STORE", store: synced });
  }, [designTokens, dispatch, tasteProfile]);

  const handleScopeDraftChange = React.useCallback((scope: DesignVariableScope) => {
    setNewScope(scope);
    setComposerError(null);
    setNewValue((prev) => {
      if (scope === "color") {
        return prev.startsWith("#") ? prev : "#4B57DB";
      }
      return /^\d+(?:\.\d+)?$/.test(prev.trim()) ? prev : scope === "spacing" ? "16" : "8";
    });
  }, []);

  const handleToggleComposer = React.useCallback(() => {
    setComposerError(null);
    setComposerOpen((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => newNameInputRef.current?.focus());
      }
      return next;
    });
  }, []);

  const handleCreateVariable = React.useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const current = storeRef.current;
      if (current.variables.length >= MAX_DESIGN_VARIABLES) {
        setComposerError(`Maximum of ${MAX_DESIGN_VARIABLES} tokens reached.`);
        return;
      }

      const trimmedName = newName.trim().slice(0, 64);
      if (!trimmedName) {
        setComposerError("Enter a token name.");
        return;
      }

      let resolvedValue: string | number;
      if (newScope === "color") {
        const trimmedColor = newValue.trim();
        if (!isValidColorDraft(trimmedColor)) {
          setComposerError("Enter a valid CSS color.");
          return;
        }
        resolvedValue = trimmedColor;
      } else {
        const parsed = Number(newValue.trim());
        if (!Number.isFinite(parsed)) {
          setComposerError("Enter a number between 0 and 512.");
          return;
        }
        resolvedValue = clampNumber(parsed);
      }

      const { id, cssVar } = uniqueVariableIdentifiers(trimmedName, newScope, current.variables);
      const values: Record<string, string | number> = {};
      for (const mode of current.modes) {
        values[mode.id] = resolvedValue;
      }

      const nextVariable: DesignVariable = {
        id,
        name: trimmedName,
        cssVar,
        type: newScope === "color" ? "color" : "number",
        scope: newScope,
        values,
      };

      dispatch({ type: "PUSH_HISTORY", description: `Added ${trimmedName} token` });
      ensureStoreInitialized();
      dispatch({ type: "UPSERT_DESIGN_VARIABLE", variable: nextVariable });

      setNewName("");
      setComposerError(null);
      setComposerOpen(false);
    },
    [dispatch, ensureStoreInitialized, newName, newScope, newValue],
  );

  const handleRenameVariable = React.useCallback(
    (variable: DesignVariable, nextName: string) => {
      dispatch({ type: "PUSH_HISTORY", description: `Renamed ${variable.name} token` });
      ensureStoreInitialized();
      dispatch({
        type: "UPSERT_DESIGN_VARIABLE",
        variable: { ...variable, name: nextName },
      });
    },
    [dispatch, ensureStoreInitialized],
  );

  const handleDeleteVariable = React.useCallback(
    (variable: DesignVariable) => {
      if (storeRef.current.variables.length <= 1) return;
      if (colorPicker?.variableId === variable.id) {
        colorHistoryBurstRef.current = false;
        setColorPicker(null);
      }
      dispatch({ type: "PUSH_HISTORY", description: `Deleted ${variable.name} token` });
      ensureStoreInitialized();
      dispatch({ type: "DELETE_DESIGN_VARIABLE", variableId: variable.id });
    },
    [colorPicker?.variableId, dispatch, ensureStoreInitialized],
  );

  const handleColorPickerSelect = React.useCallback(
    (nextColor: string) => {
      if (!colorPicker) return;
      const current = storeRef.current;
      const variable = findVariableById(current, colorPicker.variableId);
      if (!variable || variable.type !== "color") return;
      const currentValue = resolveVariableValue(current, variable.id);
      if (currentValue === nextColor) return;

      if (!colorHistoryBurstRef.current) {
        colorHistoryBurstRef.current = true;
        dispatch({ type: "PUSH_HISTORY", description: `Updated ${variable.name} token` });
        ensureStoreInitialized();
      }

      dispatch({
        type: "UPSERT_DESIGN_VARIABLE",
        variable: {
          ...variable,
          values: {
            ...variable.values,
            [current.activeModeId]: nextColor,
          },
        },
      });
    },
    [colorPicker, dispatch, ensureStoreInitialized],
  );

  const handleColorPickerClose = React.useCallback(() => {
    colorHistoryBurstRef.current = false;
    setColorPicker(null);
  }, []);

  const handleNumberLiveChange = React.useCallback(
    (variable: DesignVariable, nextValue: number) => {
      const current = storeRef.current;
      const latest = findVariableById(current, variable.id) ?? variable;
      if (numberHistoryBurstVarIdRef.current !== latest.id) {
        numberHistoryBurstVarIdRef.current = latest.id;
        dispatch({ type: "PUSH_HISTORY", description: `Updated ${latest.name} token` });
        ensureStoreInitialized();
      }
      dispatch({
        type: "UPSERT_DESIGN_VARIABLE",
        variable: {
          ...latest,
          values: {
            ...latest.values,
            [current.activeModeId]: nextValue,
          },
        },
      });
    },
    [dispatch, ensureStoreInitialized],
  );

  const handleResetNumberBurst = React.useCallback((variableId: string) => {
    if (numberHistoryBurstVarIdRef.current === variableId) {
      numberHistoryBurstVarIdRef.current = null;
    }
  }, []);

  const groupedVariables = React.useMemo(() => {
    const byScope: Record<DesignVariableScope, DesignVariable[]> = {
      color: [],
      spacing: [],
      radius: [],
    };
    for (const variable of store.variables) {
      byScope[variable.scope].push(variable);
    }
    return byScope;
  }, [store.variables]);

  const activeColorSwatches = React.useMemo(() => {
    const out: string[] = [];
    for (const variable of groupedVariables.color) {
      const val = resolveVariableValue(store, variable.id);
      if (typeof val === "string" && val.startsWith("#")) {
        out.push(val);
      }
    }
    return out;
  }, [groupedVariables.color, store]);

  const pickerVariable = colorPicker
    ? findVariableById(store, colorPicker.variableId) ?? null
    : null;
  const pickerColorValue = pickerVariable
    ? String(resolveVariableValue(store, pickerVariable.id) ?? "#000000")
    : "#000000";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Sticky controls header: Mode switcher + Sync taste / + Add */}
      <div className="shrink-0 space-y-2 border-b border-[var(--inspector-border)] p-2">
        <div
          className="grid gap-[2px] rounded-[6px] bg-[var(--inspector-control-bg)] p-[2px]"
          style={{
            gridTemplateColumns: `repeat(${Math.max(1, store.modes.length)}, minmax(0, 1fr))`,
          }}
          role="tablist"
          aria-label="Token mode"
        >
          {store.modes.map((mode) => {
            const isActive = store.activeModeId === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleModeSwitch(mode.id)}
                className={cn(
                  "flex h-6 min-w-0 cursor-pointer items-center justify-center rounded-[4px] px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
                  isActive
                    ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.16)]"
                    : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
              >
                <span className="truncate">{mode.name}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSyncTaste}
            disabled={!canSyncTaste}
            title="Sync core tokens from Taste profile"
            className="flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--inspector-control-text)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Sparkles size={12} strokeWidth={1.6} className="shrink-0 text-[var(--accent-text)]" />
            <span className="truncate">Sync taste</span>
          </button>

          <button
            type="button"
            aria-label="Add token"
            aria-expanded={composerOpen}
            disabled={atVariableCap}
            onClick={handleToggleComposer}
            className={cn(
              "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 disabled:cursor-not-allowed disabled:opacity-45",
              composerOpen
                ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--inspector-control-text)] hover:bg-[var(--surface-hover)]",
            )}
          >
            <Plus size={12} strokeWidth={1.7} />
            <span>Add</span>
          </button>
        </div>

        {/* Compact inline new-token composer */}
        {composerOpen && (
          <form
            onSubmit={handleCreateVariable}
            className="space-y-2 rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] p-2"
          >
            <div
              className="grid grid-cols-3 gap-[2px] rounded-[4px] bg-[var(--inspector-control-bg)] p-[2px]"
              role="radiogroup"
              aria-label="New token scope"
            >
              {SCOPE_OPTIONS.map((option) => {
                const selected = newScope === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => handleScopeDraftChange(option.id)}
                    className={cn(
                      "flex h-5 cursor-pointer items-center justify-center rounded-[4px] px-1 text-[10.5px] font-medium transition-colors",
                      selected
                        ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            <input
              ref={newNameInputRef}
              type="text"
              aria-label="New token name"
              placeholder={
                newScope === "color"
                  ? "Brand Accent"
                  : newScope === "spacing"
                    ? "Space 2XL"
                    : "Radius Pill"
              }
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (composerError) setComposerError(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") {
                  e.preventDefault();
                  setComposerOpen(false);
                }
              }}
              className="h-6 w-full rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11.5px] text-[var(--inspector-control-text)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
            />

            <div className="flex items-center gap-1.5">
              {newScope === "color" && (
                <span
                  aria-hidden="true"
                  className="size-6 shrink-0 rounded-[4px] border border-[var(--inspector-control-border)]"
                  style={{
                    backgroundColor: isValidColorDraft(newValue) ? newValue.trim() : "transparent",
                  }}
                />
              )}
              <div className="flex h-6 min-w-0 flex-1 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 focus-within:border-[var(--accent)]">
                <input
                  type="text"
                  inputMode={newScope === "color" ? "text" : "decimal"}
                  aria-label="New token value"
                  placeholder={newScope === "color" ? "#4B57DB" : "16"}
                  value={newValue}
                  onChange={(e) => {
                    setNewValue(e.target.value);
                    if (composerError) setComposerError(null);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setComposerOpen(false);
                    }
                  }}
                  className="w-full min-w-0 bg-transparent font-mono text-[11px] tabular-nums text-[var(--inspector-control-text)] outline-none"
                />
                {newScope !== "color" && (
                  <span className="ml-0.5 shrink-0 font-mono text-[9.5px] text-[var(--text-muted)]">
                    px
                  </span>
                )}
              </div>
              <button
                type="submit"
                className="flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-[var(--accent)] px-2 text-[11px] font-medium text-[var(--button-primary-text,#FFFFFF)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                Add
              </button>
            </div>

            {composerError && (
              <p role="alert" className="text-[10.5px] leading-snug text-[var(--destructive)]">
                {composerError}
              </p>
            )}
          </form>
        )}
      </div>

      {/* Grouped Token Lists */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <div className="space-y-3">
          {SECTIONS.map((section) => {
            const variables = groupedVariables[section.scope];
            return (
              <section key={section.scope} aria-label={section.title}>
                <div className="mb-1 flex items-center justify-between px-1">
                  <h3 className="mono-kicker font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {section.title}
                  </h3>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {variables.length}
                  </span>
                </div>

                {variables.length === 0 ? (
                  <p className="px-1 py-1 text-[11px] text-[var(--text-muted)]">
                    {section.emptyLabel}
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    {variables.map((variable) => {
                      const activeValue = resolveVariableValue(store, variable.id);

                      if (variable.scope === "color") {
                        const colorString =
                          typeof activeValue === "string" ? activeValue : "#000000";
                        const isPickerOpen = colorPicker?.variableId === variable.id;
                        return (
                          <div
                            key={variable.id}
                            className={cn(
                              "group flex h-7 items-center gap-1.5 rounded-[4px] px-1 transition-colors hover:bg-[var(--surface-hover)]",
                              isPickerOpen && "bg-[var(--surface-hover)]",
                            )}
                          >
                            <button
                              type="button"
                              aria-label={`Edit ${variable.name} color`}
                              title={`${variable.cssVar}: ${colorString}`}
                              onClick={(e) => {
                                const anchorEl = e.currentTarget;
                                colorHistoryBurstRef.current = false;
                                setColorPicker((prev) =>
                                  prev?.variableId === variable.id
                                    ? null
                                    : { variableId: variable.id, anchorEl },
                                );
                              }}
                              className="relative size-4 shrink-0 cursor-pointer overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                              style={{ backgroundImage: CHECKER_BG, backgroundSize: "6px 6px" }}
                            >
                              <span
                                className="absolute inset-0 block"
                                style={{ backgroundColor: colorString }}
                              />
                            </button>

                            <TokenNameCell
                              variable={variable}
                              onRename={handleRenameVariable}
                            />

                            <span className="max-w-[70px] shrink-0 truncate font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                              {formatColorDisplay(colorString)}
                            </span>

                            {canDelete && (
                              <button
                                type="button"
                                aria-label={`Delete ${variable.name}`}
                                title={`Delete ${variable.name}`}
                                onClick={() => handleDeleteVariable(variable)}
                                className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--inspector-control-bg)] hover:text-[var(--destructive)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] group-hover:opacity-100 group-focus-within:opacity-100"
                              >
                                <X size={11} strokeWidth={1.7} />
                              </button>
                            )}
                          </div>
                        );
                      }

                      const numericValue =
                        typeof activeValue === "number" && Number.isFinite(activeValue)
                          ? activeValue
                          : 0;

                      return (
                        <div
                          key={variable.id}
                          className="group flex h-7 items-center gap-1.5 rounded-[4px] px-1 transition-colors hover:bg-[var(--surface-hover)]"
                        >
                          <TokenNameCell
                            variable={variable}
                            onRename={handleRenameVariable}
                          />

                          <NumberTokenInput
                            variable={variable}
                            value={numericValue}
                            onLiveChange={handleNumberLiveChange}
                            onResetBurst={handleResetNumberBurst}
                          />

                          {canDelete && (
                            <button
                              type="button"
                              aria-label={`Delete ${variable.name}`}
                              title={`Delete ${variable.name}`}
                              onClick={() => handleDeleteVariable(variable)}
                              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--inspector-control-bg)] hover:text-[var(--destructive)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] group-hover:opacity-100 group-focus-within:opacity-100"
                            >
                              <X size={11} strokeWidth={1.7} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>

      <ColorPickerPopover
        open={Boolean(colorPicker && pickerVariable)}
        value={pickerColorValue}
        anchorEl={colorPicker?.anchorEl ?? null}
        documentColors={activeColorSwatches}
        onSelect={handleColorPickerSelect}
        onClose={handleColorPickerClose}
      />
    </div>
  );
}
