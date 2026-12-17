"use client";

import React, { useMemo, useState } from "react";
import type {
  BindingCategory,
  BindingInventory,
  BindingScalarValue,
  ComponentBinding,
  EditScopeKind,
  HostCompatibilityEntry,
} from "@/lib/components/live-component-types";
import {
  computePreviewOverrides,
  defaultHostCompatibilityMatrix,
  formatBindingDisplayValue,
  generateScopedPatch,
  selectSuggestedControls,
} from "@/lib/components/live-component-controls";

export type LiveComponentPanelProps = {
  inventory: BindingInventory;
  sourceFiles: Record<string, string>;
  initialIntent?: string;
  initialScope?: EditScopeKind;
  initialValues?: Record<string, BindingScalarValue>;
  decisionId?: string;
  revision?: number;
  approvalHash?: string;
  jobState?: string;
  resumeUrl?: string;
  hostCompatibility?: HostCompatibilityEntry[];
  onSaveExperiment?: (payload: {
    values: Record<string, BindingScalarValue>;
    scope: EditScopeKind;
    alternativeLabel?: string;
    annotation?: string;
  }) => void;
  onApproveTarget?: (payload: {
    values: Record<string, BindingScalarValue>;
    scope: EditScopeKind;
    targetFiles: string[];
  }) => void;
  onAuthorizeCloudJob?: (executor: "studio-cloud" | "codex-cloud" | "claude-cloud") => void;
  onRevokeCloudJob?: () => void;
};

type InspectorTab = "suggested" | "all" | "source";

const CATEGORY_ORDER: BindingCategory[] = [
  "motion",
  "tokens",
  "styling",
  "layout",
  "props",
  "slots",
  "states",
  "breakpoints",
  "behavior",
];

const SCOPE_OPTIONS: Array<{ value: EditScopeKind; label: string }> = [
  { value: "this-use", label: "This use only" },
  { value: "this-context", label: "This context" },
  { value: "shared-token", label: "Shared token" },
  { value: "all-uses", label: "All uses" },
];

function initialDefaults(inventory: BindingInventory): Record<string, BindingScalarValue> {
  const out: Record<string, BindingScalarValue> = {};
  for (const b of inventory.bindings) {
    out[b.id] = b.effectiveValue;
  }
  return out;
}

export function LiveComponentPanel({
  inventory,
  sourceFiles,
  initialIntent = "Let me play with how this button feels when pressed.",
  initialScope = "this-use",
  initialValues,
  decisionId,
  revision = 0,
  approvalHash,
  jobState,
  resumeUrl,
  hostCompatibility,
  onSaveExperiment,
  onApproveTarget,
  onAuthorizeCloudJob,
  onRevokeCloudJob,
}: LiveComponentPanelProps) {
  const baseline = useMemo(() => initialDefaults(inventory), [inventory]);
  const [tab, setTab] = useState<InspectorTab>("suggested");
  const [intent, setIntent] = useState(initialIntent);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<BindingCategory | "all">("all");
  const [scope, setScope] = useState<EditScopeKind>(initialScope);
  const [values, setValues] = useState<Record<string, BindingScalarValue>>(() => ({
    ...baseline,
    ...(initialValues ?? {}),
  }));
  const [undoStack, setUndoStack] = useState<Array<Record<string, BindingScalarValue>>>([]);
  const [redoStack, setRedoStack] = useState<Array<Record<string, BindingScalarValue>>>([]);
  const [compareMode, setCompareMode] = useState<"B" | "Original">("B");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [annotationDraft, setAnnotationDraft] = useState("");

  const suggested = useMemo(
    () => selectSuggestedControls(inventory, intent),
    [inventory, intent],
  );

  const bindingById = useMemo(() => {
    const map = new Map<string, ComponentBinding>();
    for (const b of inventory.bindings) map.set(b.id, b);
    return map;
  }, [inventory.bindings]);

  const activeValues = compareMode === "Original" ? baseline : values;

  const previewOverrides = useMemo(
    () => computePreviewOverrides(inventory, activeValues, { reducedMotion }),
    [inventory, activeValues, reducedMotion],
  );

  const repoFiles = useMemo(
    () => Object.entries(sourceFiles).map(([path, content]) => ({ path, content })),
    [sourceFiles],
  );

  const patchPreview = useMemo(
    () =>
      generateScopedPatch({
        inventory,
        scope,
        values,
        files: repoFiles,
      }),
    [inventory, scope, values, repoFiles],
  );

  const targetFiles = useMemo(
    () => (patchPreview.ok ? patchPreview.changedFiles.map((f) => f.path) : []),
    [patchPreview],
  );

  const scopeConsumers = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ component: string; filePath: string; role: string; reason?: string }> = [];
    for (const b of inventory.bindings) {
      const match = b.scopes.find((s) => s.scope === scope);
      if (!match) continue;
      for (const c of match.affectedConsumers) {
        const key = `${c.filePath}:${c.component}:${c.role}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(c);
      }
    }
    return list;
  }, [inventory.bindings, scope]);

  const filteredBindings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inventory.bindings.filter((b) => {
      if (selectedCategory !== "all" && b.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        b.label.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q) ||
        (b.cssVar ?? "").toLowerCase().includes(q) ||
        (b.propName ?? "").toLowerCase().includes(q) ||
        b.sourceFile.toLowerCase().includes(q)
      );
    });
  }, [inventory.bindings, search, selectedCategory]);

  const hosts = hostCompatibility ?? defaultHostCompatibilityMatrix();

  function updateBinding(bindingId: string, nextValue: BindingScalarValue) {
    setUndoStack((prev) => [...prev.slice(-24), values]);
    setRedoStack([]);
    setCompareMode("B");
    setValues((prev) => ({ ...prev, [bindingId]: nextValue }));
  }

  function handleUndo() {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1]!;
    setRedoStack((prev) => [...prev, values]);
    setUndoStack((prev) => prev.slice(0, -1));
    setValues(previous);
  }

  function handleRedo() {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setUndoStack((prev) => [...prev, values]);
    setRedoStack((prev) => prev.slice(0, -1));
    setValues(next);
  }

  function handleReset() {
    setUndoStack((prev) => [...prev.slice(-24), values]);
    setRedoStack([]);
    setValues(baseline);
  }

  function renderControl(binding: ComponentBinding, rationale?: string) {
    const current = activeValues[binding.id] ?? binding.effectiveValue;
    const isReadOnly =
      compareMode === "Original" ||
      binding.status === "requires-code" ||
      binding.status === "unresolved";

    return (
      <div
        key={binding.id}
        className="rounded-md border border-neutral-200 bg-white p-3 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-neutral-900 truncate">{binding.label}</div>
            <div className="text-[11px] text-neutral-500 truncate">
              {binding.cssVar ?? binding.propName ?? binding.id} · {binding.sourceFile}
              {binding.sourceLine ? `:${binding.sourceLine}` : ""}
            </div>
          </div>
          <span className="shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700">
            {binding.status}
          </span>
        </div>

        {rationale ? (
          <p className="text-[11px] text-neutral-500">{rationale}</p>
        ) : null}

        {binding.widget === "range" || binding.widget === "number" ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-neutral-700">
              <span>{formatBindingDisplayValue(binding, current)}</span>
              {binding.inheritedFrom ? (
                <span className="text-[10px] text-neutral-400">
                  via {binding.inheritedFrom}
                </span>
              ) : null}
            </div>
            <input
              type="range"
              aria-label={binding.label}
              disabled={isReadOnly}
              min={binding.min ?? 0}
              max={binding.max ?? 100}
              step={binding.step ?? 1}
              value={typeof current === "number" ? current : Number(current) || 0}
              onChange={(e) => updateBinding(binding.id, Number(e.target.value))}
              className="w-full accent-neutral-900"
            />
          </div>
        ) : binding.widget === "toggle" ? (
          <label className="flex items-center gap-2 text-xs text-neutral-700">
            <input
              type="checkbox"
              disabled={isReadOnly}
              checked={Boolean(current)}
              onChange={(e) => updateBinding(binding.id, e.target.checked)}
            />
            <span>{Boolean(current) ? "Enabled" : "Disabled"}</span>
          </label>
        ) : binding.widget === "select" && binding.options ? (
          <select
            aria-label={binding.label}
            disabled={isReadOnly}
            value={String(current)}
            onChange={(e) => updateBinding(binding.id, e.target.value)}
            className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-900"
          >
            {binding.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            aria-label={binding.label}
            disabled={isReadOnly}
            value={String(current)}
            onChange={(e) => updateBinding(binding.id, e.target.value)}
            className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-900"
          />
        )}
      </div>
    );
  }

  const pressScaleRaw =
    previewOverrides.cssVars["--press-scale"] ??
    Object.entries(previewOverrides.cssVars).find(([k]) => k.includes("press-scale"))?.[1] ??
    "0.97";
  const pressDurRaw =
    previewOverrides.cssVars["--dur-instant"] ??
    Object.entries(previewOverrides.cssVars).find(([k]) => k.includes("dur"))?.[1] ??
    "160ms";
  const pressDepthRaw =
    previewOverrides.cssVars["--press-depth"] ??
    Object.entries(previewOverrides.cssVars).find(([k]) => k.includes("press-depth"))?.[1] ??
    "0px";

  return (
    <section
      aria-label="Edit live component"
      className="flex flex-col gap-3 rounded-panel border border-neutral-200 bg-neutral-50 p-4 text-neutral-900"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">Edit live component</h2>
          <p className="text-xs text-neutral-500">
            {inventory.componentId} · commit {inventory.commitSha.slice(0, 7)} · rev {revision}
            {decisionId ? ` · ${decisionId}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCompareMode(compareMode === "B" ? "Original" : "B")}
            className="rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-100"
          >
            Viewing: {compareMode}
          </button>
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700 disabled:opacity-40"
          >
            Undo
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700 disabled:opacity-40"
          >
            Redo
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700"
          >
            Reset
          </button>
        </div>
      </header>

      {/* Live interactive press preview stage */}
      <div className="rounded-md border border-neutral-200 bg-white p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <span className="text-xs font-medium text-neutral-700">
            Interactive preview (press and hold)
          </span>
          <label className="flex items-center gap-1.5 text-xs text-neutral-600">
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(e) => setReducedMotion(e.target.checked)}
            />
            <span>prefers-reduced-motion</span>
          </label>
        </div>
        <div className="flex items-center justify-center rounded-md border border-dashed border-neutral-200 bg-neutral-50 py-6">
          <button
            type="button"
            onPointerDown={() => setPressed(true)}
            onPointerUp={() => setPressed(false)}
            onPointerLeave={() => setPressed(false)}
            style={{
              transitionProperty: "transform",
              transitionDuration: reducedMotion ? "0ms" : pressDurRaw,
              transform: pressed
                ? reducedMotion
                  ? "scale(1) translateY(0px)"
                  : `scale(${pressScaleRaw}) translateY(${pressDepthRaw})`
                : "scale(1) translateY(0px)",
            }}
            className="rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white shadow-xs select-none"
          >
            Save changes ({compareMode})
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-neutral-500">
          <span>Active scale: {reducedMotion ? "1 (reduced motion)" : pressScaleRaw}</span>
          <span>Duration: {reducedMotion ? "0ms" : pressDurRaw}</span>
          <span>Scope: {scope}</span>
        </div>
      </div>

      {/* Three entry points: Suggested, All properties, Source */}
      <div className="flex items-center gap-1 rounded-md bg-neutral-200/70 p-1">
        {(
          [
            ["suggested", "Suggested"],
            ["all", `All properties (${inventory.bindings.length})`],
            ["source", "Source & Approval"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
              tab === key
                ? "bg-white text-neutral-900 shadow-xs"
                : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "suggested" ? (
        <div className="space-y-3">
          <div>
            <label className="block text-[11px] font-medium text-neutral-600 mb-1">
              Ask what you want to tune
            </label>
            <input
              type="text"
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              placeholder="e.g. Let me play with how this button feels when pressed."
              className="w-full rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900"
            />
          </div>

          {suggested.needsCodeAction ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              {suggested.needsCodeAction}
            </div>
          ) : null}

          <div className="space-y-2">
            {suggested.controls.map((ref) => {
              const binding = bindingById.get(ref.bindingId);
              return binding ? renderControl(binding, ref.rationale) : null;
            })}
          </div>
        </div>
      ) : null}

      {tab === "all" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search bindings, CSS vars, props, files..."
              className="flex-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900"
            />
            <select
              aria-label="Filter category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as BindingCategory | "all")}
              className="rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs text-neutral-800"
            >
              <option value="all">All categories</option>
              {CATEGORY_ORDER.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {filteredBindings.map((binding) => renderControl(binding))}
          </div>
        </div>
      ) : null}

      {tab === "source" ? (
        <div className="space-y-3">
          <div>
            <div className="text-[11px] font-medium text-neutral-600 mb-1">Change scope</div>
            <div className="grid grid-cols-2 gap-1.5">
              {SCOPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setScope(opt.value)}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-xs ${
                    scope === opt.value
                      ? "border-neutral-900 bg-neutral-900 text-white"
                      : "border-neutral-200 bg-white text-neutral-800"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-1.5">
            <div className="text-xs font-medium text-neutral-900">
              Affected consumers ({scopeConsumers.length})
            </div>
            {scopeConsumers.length === 0 ? (
              <p className="text-xs text-neutral-500">Only the targeted instance changes.</p>
            ) : (
              <ul className="space-y-1">
                {scopeConsumers.map((c) => (
                  <li
                    key={`${c.filePath}:${c.component}:${c.role}`}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate text-neutral-800">
                      {c.component} · <span className="text-neutral-500">{c.filePath}</span>
                    </span>
                    <span className="shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700">
                      {c.role}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-neutral-900">
              <span>Scoped diff preview</span>
              <span className="text-[11px] text-neutral-500">
                {targetFiles.length} file(s)
              </span>
            </div>
            <pre className="max-h-48 overflow-auto rounded-md bg-neutral-950 p-2.5 text-[11px] text-neutral-100">
              {patchPreview.ok
                ? patchPreview.unifiedDiff
                : `// ${patchPreview.error}`}
            </pre>
          </div>

          <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-2">
            <div className="text-xs font-medium text-neutral-900">Host & Resume Status</div>
            {resumeUrl ? (
              <div className="text-[11px] text-neutral-600 break-all">
                Secure link fallback: {resumeUrl}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-1.5">
              {hosts.map((h) => (
                <div
                  key={h.host}
                  className="rounded-md border border-neutral-200 px-2 py-1 text-[11px]"
                >
                  <div className="font-medium text-neutral-900">{h.host}</div>
                  <div className="text-neutral-500">
                    embed: {h.embeddedSupport} · link: {h.secureLinkFallback}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Experiment save + explicit separated Owner Approval & Cloud Job Authorization */}
      <footer className="space-y-2 border-t border-neutral-200 pt-3">
        <div className="flex gap-2">
          <input
            type="text"
            value={annotationDraft}
            onChange={(e) => setAnnotationDraft(e.target.value)}
            placeholder="Optional note or pin for alternative B..."
            className="flex-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900"
          />
          <button
            type="button"
            onClick={() =>
              onSaveExperiment?.({
                values,
                scope,
                alternativeLabel: "B",
                annotation: annotationDraft.trim() || undefined,
              })
            }
            className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100"
          >
            Save experiment B
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() =>
              onApproveTarget?.({
                values,
                scope,
                targetFiles,
              })
            }
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800"
          >
            Approve frozen target
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!approvalHash}
              onClick={() => onAuthorizeCloudJob?.("studio-cloud")}
              className="rounded-md border border-neutral-900 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 disabled:opacity-40"
            >
              Authorize cloud job
            </button>
            {jobState && jobState !== "cancelled" && jobState !== "ready_for_review" ? (
              <button
                type="button"
                onClick={() => onRevokeCloudJob?.()}
                className="rounded-md border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700"
              >
                Revoke ({jobState})
              </button>
            ) : null}
          </div>
        </div>
      </footer>
    </section>
  );
}
