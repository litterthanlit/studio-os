"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ApproximateTheme } from "@/lib/components/component-preparation-client";
import type {
  BindingCategory,
  BindingInventory,
  BindingScalarValue,
  ComponentAdapterStatus,
  ComponentAnnotationPin,
  ComponentBinding,
  ComponentVerificationStatus,
  EditScopeKind,
  HostCompatibilityEntry,
  SuggestedInspector,
} from "@/lib/components/live-component-types";
import {
  computePreviewOverrides,
  defaultHostCompatibilityMatrix,
  formatBindingDisplayValue,
  generateScopedPatch,
  selectSuggestedControls,
} from "@/lib/components/live-component-controls";
import {
  extractIntendedEditableChanges,
  parseCallSiteInstance,
} from "@/lib/components/verification-contract";

export type LiveComponentPanelProps = {
  inventory: BindingInventory;
  sourceFiles: Record<string, string>;
  adapterStatus?: ComponentAdapterStatus;
  /** Isolated compiled HTML document mounting the ACTUAL repository component. */
  previewHtml?: string | null;
  previewError?: string | null;
  previewStatus?: string | null;
  approximateTheme?: ApproximateTheme;
  /** Explicit JSX call-site matcher for single-use ("this-use") scoped patching. */
  callSiteMatcher?: string;
  approvedCallSiteMatcher?: string;
  approvedScope?: EditScopeKind;
  approvedRevision?: number;
  initialIntent?: string;
  initialSuggested?: SuggestedInspector | null;
  initialScope?: EditScopeKind;
  initialValues?: Record<string, BindingScalarValue>;
  annotations?: ComponentAnnotationPin[];
  decisionId?: string;
  revision?: number;
  approvalId?: string;
  approvalHash?: string;
  approvalReady?: boolean;
  preparing?: boolean;
  approvalError?: string | null;
  jobState?: string;
  patchDigest?: string;
  verificationStatus?: ComponentVerificationStatus;
  resumeUrl?: string;
  embedded?: boolean;
  hostCompatibility?: HostCompatibilityEntry[];
  onRetryLoad?: () => void;
  onRequestAiControls?: (intent: string) => Promise<SuggestedInspector | null>;
  onSaveExperiment?: (payload: {
    values: Record<string, BindingScalarValue>;
    scope: EditScopeKind;
    callSiteMatcher?: string;
    alternativeLabel?: string;
    annotation?: string;
  }) => void | Promise<void>;
  onApproveTarget?: (payload: {
    values: Record<string, BindingScalarValue>;
    scope: EditScopeKind;
    targetFiles: string[];
    callSiteMatcher?: string;
    siblingCallSites?: string[];
  }) => void | Promise<void>;
  onAuthorizeCloudJob?: (executor: "studio-cloud" | "codex-cloud" | "claude-cloud") => void | Promise<void>;
  onRevokeCloudJob?: () => void | Promise<void>;
  onChangeContext?: (context: Record<string, string>) => void | Promise<void>;
  onClose?: () => void;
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

function componentLabelFromId(componentId: string): string {
  const parts = componentId.split("#");
  return parts[1] || componentId;
}

export function LiveComponentPanel({
  inventory,
  sourceFiles,
  adapterStatus = "source_confirmed",
  previewHtml = null,
  previewError = null,
  previewStatus = null,
  approximateTheme,
  callSiteMatcher,
  approvedCallSiteMatcher,
  approvedScope,
  approvedRevision,
  initialIntent = "",
  initialSuggested = null,
  initialScope = "this-use",
  initialValues,
  annotations = [],
  decisionId,
  revision = 0,
  approvalId,
  approvalHash,
  approvalReady,
  preparing,
  approvalError,
  jobState,
  patchDigest,
  verificationStatus = "unverified",
  resumeUrl,
  embedded = false,
  hostCompatibility,
  onRetryLoad,
  onRequestAiControls,
  onSaveExperiment,
  onApproveTarget,
  onAuthorizeCloudJob,
  onRevokeCloudJob,
  onChangeContext,
  onClose,
}: LiveComponentPanelProps) {
  const baseline = useMemo(() => initialDefaults(inventory), [inventory]);
  const savedSnapshot = useMemo(
    () => ({
      ...baseline,
      ...(initialValues ?? {}),
    }),
    [baseline, initialValues],
  );
  const componentName = useMemo(
    () => componentLabelFromId(inventory.componentId),
    [inventory.componentId],
  );
  const [tab, setTab] = useState<InspectorTab>("suggested");
  const [intent, setIntent] = useState(initialIntent);
  const [aiSuggested, setAiSuggested] = useState<SuggestedInspector | null>(initialSuggested);
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<BindingCategory | "all">("all");
  const [scope, setScope] = useState<EditScopeKind>(initialScope);
  const [values, setValues] = useState<Record<string, BindingScalarValue>>(() => ({
    ...savedSnapshot,
  }));
  const [selectedCallSite, setSelectedCallSite] = useState<string>(callSiteMatcher ?? "");
  const [undoStack, setUndoStack] = useState<Array<Record<string, BindingScalarValue>>>([]);
  const [redoStack, setRedoStack] = useState<Array<Record<string, BindingScalarValue>>>([]);
  const [compareMode, setCompareMode] = useState<"B" | "Original">("B");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [annotationDraft, setAnnotationDraft] = useState("");
  const [iframeStatusByHtml, setIframeStatusByHtml] = useState<{
    html: string | null;
    state: "mounting" | "ready" | "error";
    error: string | null;
  }>({ html: null, state: "mounting", error: null });
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  if (!previewHtml && iframeStatusByHtml.html) {
    // A retry can return byte-identical HTML. Wait for the new frame's own READY message.
    setIframeStatusByHtml({ html: null, state: "mounting", error: null });
  }
  const iframeMountState: "idle" | "mounting" | "ready" | "error" = !previewHtml
    ? "idle"
    : iframeStatusByHtml.html === previewHtml
      ? iframeStatusByHtml.state
      : "mounting";
  const iframeRuntimeError: string | null =
    previewHtml && iframeStatusByHtml.html === previewHtml ? iframeStatusByHtml.error : null;

  // Sync local working state when resuming a different decision, switching context, or committing a revision.
  const savedCallSite = (callSiteMatcher ?? "").trim();
  const syncedRevisionKey = `${decisionId ?? ""}::${revision}::${inventory.inventoryHash}::${savedCallSite}`;
  const [lastSyncedKey, setLastSyncedKey] = useState<string>(syncedRevisionKey);
  if (lastSyncedKey !== syncedRevisionKey) {
    setLastSyncedKey(syncedRevisionKey);
    setValues({ ...savedSnapshot });
    setScope(initialScope);
    setSelectedCallSite(savedCallSite);
    setUndoStack([]);
    setRedoStack([]);
  }

  const effectiveCallSiteMatcher = (selectedCallSite || savedCallSite).trim() || undefined;

  const hasUnsavedChanges = useMemo(() => {
    if (scope !== initialScope) return true;
    if (savedCallSite && selectedCallSite.trim() !== savedCallSite) return true;
    const keys = new Set([...Object.keys(savedSnapshot), ...Object.keys(values)]);
    for (const k of keys) {
      if (values[k] !== savedSnapshot[k]) return true;
    }
    return false;
  }, [scope, initialScope, savedCallSite, selectedCallSite, savedSnapshot, values]);

  const targetDivergedFromApproval = Boolean(
    approvalHash &&
      ((approvedCallSiteMatcher ?? "").trim() !== (effectiveCallSiteMatcher ?? "").trim() ||
        (approvedScope !== undefined && approvedScope !== scope) ||
        (approvedRevision !== undefined && approvedRevision !== revision)),
  );
  const approvalMatchesCurrentSelection = Boolean(
    approvalHash && approvalReady && !preparing && !approvalError && !hasUnsavedChanges && !targetDivergedFromApproval,
  );

  const dimensions = inventory.contextDimensions?.filter(
    (dim) => dim.options.length && dim.supportedByCurrentPreviewRenderer !== false,
  );
  const suggested = useMemo(() => {
    if (aiSuggested && aiSuggested.inventoryHash === inventory.inventoryHash) {
      return aiSuggested;
    }
    return selectSuggestedControls(
      inventory,
      intent,
      5,
      "Rules fallback active until AI control selection is requested.",
    );
  }, [aiSuggested, inventory, intent]);

  const bindingById = useMemo(() => {
    const map = new Map<string, ComponentBinding>();
    for (const b of inventory.bindings) map.set(b.id, b);
    return map;
  }, [inventory.bindings]);

  const activeValues = compareMode === "Original" ? baseline : values;
  const selectedInstance = useMemo(
    () => parseCallSiteInstance(effectiveCallSiteMatcher),
    [effectiveCallSiteMatcher],
  );

  const previewOverrides = useMemo(() => {
    const base = computePreviewOverrides(inventory, activeValues, { reducedMotion });
    const instanceProps: Record<string, BindingScalarValue> = {
      ...selectedInstance.props,
      ...(selectedInstance.childrenText ? { children: selectedInstance.childrenText } : {}),
    };
    if (compareMode === "Original") {
      return {
        ...base,
        props: {
          ...base.props,
          ...instanceProps,
        },
      };
    }
    // Proposed (B): start from selected instance props/children, then overlay only user-changed prop values.
    const changedProps: Record<string, BindingScalarValue> = {};
    for (const b of inventory.bindings) {
      if (!b.propName || b.status === "requires-code") continue;
      const cur = values[b.id];
      const baseVal = baseline[b.id];
      if (cur !== undefined && cur !== baseVal && cur !== "") {
        changedProps[b.propName] = cur;
      }
    }
    return {
      ...base,
      props: {
        ...base.props,
        ...instanceProps,
        ...changedProps,
      },
    };
  }, [inventory, activeValues, reducedMotion, selectedInstance, compareMode, values, baseline]);
  const latestOverridesRef = useRef({ previewOverrides, reducedMotion, context: inventory.context });
  useEffect(() => {
    latestOverridesRef.current = { previewOverrides, reducedMotion, context: inventory.context };
  }, [previewOverrides, reducedMotion, inventory.context]);

  // Listen for iframe STUDIO_LIVE_PREVIEW_READY / STUDIO_LIVE_PREVIEW_ERROR before claiming live.
  useEffect(() => {
    if (!previewHtml) return;
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "STUDIO_LIVE_PREVIEW_READY") {
        setIframeStatusByHtml({ html: previewHtml, state: "ready", error: null });
        const latest = latestOverridesRef.current;
        win.postMessage(
          {
            type: "STUDIO_LIVE_PREVIEW_UPDATE",
            context: latest.context,
            cssVars: latest.previewOverrides.cssVars,
            props: latest.previewOverrides.props,
            reducedMotion: latest.reducedMotion,
          },
          "*",
        );
      } else if (msg.type === "STUDIO_LIVE_PREVIEW_ERROR") {
        setIframeStatusByHtml({
          html: previewHtml,
          state: "error",
          error:
            typeof msg.error === "string" && msg.error.trim()
              ? msg.error
              : `Preview runtime error while mounting ${componentName}`,
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [previewHtml, componentName]);

  // Push instant (<16 ms) CSS var, prop, and reduced-motion updates into the confirmed iframe.
  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !previewHtml || iframeMountState !== "ready") return;
    win.postMessage(
      {
        type: "STUDIO_LIVE_PREVIEW_UPDATE",
        context: inventory.context,
        cssVars: previewOverrides.cssVars,
        props: previewOverrides.props,
        reducedMotion,
      },
      "*",
    );
  }, [previewHtml, iframeMountState, previewOverrides, reducedMotion, inventory.context]);

  const repoFiles = useMemo(
    () => Object.entries(sourceFiles).map(([path, content]) => ({ path, content })),
    [sourceFiles],
  );

  // Discover candidate JSX call sites in the `this-use` target file so the user can explicitly
  // disambiguate when multiple instances exist (never silently guessing a sibling!).
  const candidateCallSites = useMemo(() => {
    const scopeTargetFile = inventory.bindings
      .flatMap((b) => b.scopes)
      .find((s) => s.scope === "this-use")?.targetFile;
    if (!scopeTargetFile) return [] as Array<{ matcher: string; label: string }>;
    const fileText = sourceFiles[scopeTargetFile];
    if (!fileText) return [] as Array<{ matcher: string; label: string }>;

    const matches: Array<{ matcher: string; label: string }> = [];
    const seen = new Set<string>();
    const tagRe = new RegExp(`<${componentName}(?=[\\s/>])[^>]*>`, "g");
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(fileText)) !== null) {
      const opening = m[0]!;
      const lineNum = fileText.slice(0, m.index).split("\n").length;
      const after = fileText.slice(m.index + opening.length, m.index + opening.length + 60);
      const closeMatch = /^([^<\n]{1,40})<\/[A-Za-z0-9_]+>/.exec(after);
      const snippet = closeMatch ? `${opening}${closeMatch[0]}` : opening;
      const matcher = snippet.includes("\n") ? opening : snippet;
      if (seen.has(matcher)) continue;
      seen.add(matcher);
      const compact = matcher.replace(/\s+/g, " ").trim();
      matches.push({
        matcher,
        label: `L${lineNum}: ${compact.length > 56 ? `${compact.slice(0, 53)}…` : compact}`,
      });
    }
    return matches;
  }, [inventory.bindings, sourceFiles, componentName]);

  const intendedChanges = useMemo(
    () => extractIntendedEditableChanges(inventory, values, effectiveCallSiteMatcher),
    [inventory, values, effectiveCallSiteMatcher],
  );

  const patchPreview = useMemo(() => {
    if (!intendedChanges.ok) {
      return { ok: false as const, error: `${intendedChanges.code}: ${intendedChanges.error}` };
    }
    if (Object.keys(intendedChanges.changes).length === 0) {
      return { ok: false as const, error: "No editable binding values changed yet." };
    }
    return generateScopedPatch({
      inventory,
      scope,
      values: intendedChanges.changes,
      files: repoFiles,
      ...(effectiveCallSiteMatcher ? { callSiteMatcher: effectiveCallSiteMatcher } : {}),
    });
  }, [inventory, scope, intendedChanges, repoFiles, effectiveCallSiteMatcher]);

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

  async function handleAskAi() {
    if (!onRequestAiControls || !intent.trim()) return;
    setIsSuggesting(true);
    try {
      const next = await onRequestAiControls(intent.trim());
      if (next) setAiSuggested(next);
    } finally {
      setIsSuggesting(false);
    }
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

        {rationale ? <p className="text-[11px] text-neutral-500">{rationale}</p> : null}

        {binding.widget === "range" || binding.widget === "number" ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-neutral-700">
              <span>{formatBindingDisplayValue(binding, current)}</span>
              {binding.inheritedFrom ? (
                <span className="text-[10px] text-neutral-400">via {binding.inheritedFrom}</span>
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

  return (
    <section
      aria-label={`Edit live component ${componentName}`}
      className="@container flex flex-col gap-3 rounded-panel border border-neutral-200 bg-neutral-50 p-4 text-neutral-900"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-neutral-900 truncate">{componentName}</h2>
            <span className="rounded-md bg-neutral-200 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700">
              {previewHtml && iframeMountState === "ready"
                ? "live_preview"
                : iframeMountState === "error"
                  ? "mount_error"
                  : previewHtml
                    ? "mounting"
                    : adapterStatus}
            </span>
          </div>
          <p className="text-xs text-neutral-500 truncate">
            {inventory.componentId} · commit {inventory.commitSha.slice(0, 7)} · rev {revision}
            {decisionId ? ` · ${decisionId}` : ""}
          </p>
        </div>
        <div className={`flex flex-wrap items-center gap-1.5 @max-[360px]:grid @max-[360px]:w-full ${onClose ? "grid-cols-4" : "grid-cols-3"}`}>
          <button
            type="button"
            onClick={() => setCompareMode(compareMode === "B" ? "Original" : "B")}
            className="col-span-full rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-100"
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
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700"
            >
              Close
            </button>
          ) : null}
        </div>
      </header>

      {dimensions && dimensions.length > 0 ? (
        <div
          aria-label="Component context dimensions"
          className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-200 bg-white px-2.5 py-2"
        >
          {dimensions.map((dim) => {
            const currentVal = inventory.context?.[dim.key] ?? dim.options[0] ?? "";
            return (
              <label key={dim.key} className="flex min-w-0 max-w-full items-center gap-1.5 text-[11px] text-neutral-600">
                <span className="font-medium text-neutral-700">{dim.label}</span>
                <select
                  aria-label={`Context ${dim.label}`}
                  disabled={Boolean(previewStatus)}
                  value={currentVal}
                  onChange={(e) => {
                    const nextCtx = { ...(inventory.context ?? {}), [dim.key]: e.target.value };
                    void onChangeContext?.(nextCtx);
                  }}
                  className="min-w-0 rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[11px] text-neutral-900"
                >
                  {dim.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
      ) : null}

      {/* Real isolated component preview stage — ZERO hardcoded sample widgets */}
      <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="break-all text-xs font-medium text-neutral-700">
            {previewHtml && iframeMountState === "ready"
              ? `Isolated live mount · ${componentName} (${compareMode})`
              : iframeMountState === "error"
                ? `Mount failed · ${componentName}`
                : previewHtml
                  ? `Mounting isolated preview · ${componentName}...`
                  : `Source-confirmed inspection · ${componentName}`}
          </span>
          <label className="flex items-center gap-1.5 text-xs text-neutral-600">
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(e) => setReducedMotion(e.target.checked)}
            />
            <span>Reduce motion</span>
          </label>
        </div>

        {previewStatus ? (
          <p role="status" className="editor-group p-3 text-xs text-[var(--ed-text-secondary)]">
            {previewStatus}
          </p>
        ) : previewHtml ? (
          <div className="space-y-1.5">
            <iframe
              ref={iframeRef}
              title={`Live preview of ${componentName}`}
              sandbox="allow-scripts"
              srcDoc={previewHtml}
              className={`h-44 w-full rounded-md border border-neutral-200 ${
                inventory.context?.theme === "dark" ? "bg-neutral-900" : "bg-neutral-50"
              }`}
            />
            {approximateTheme ? (
              <p role="status" className="editor-group p-2 text-xs text-[var(--ed-text-secondary)] break-words">
                <strong>Approximate styles.</strong> The repository is missing {approximateTheme.missing}.
                Studio used {approximateTheme.inferred} for this preview.
              </p>
            ) : null}
            {iframeRuntimeError ? (
              <div
                data-testid="live-mount-runtime-error"
                className="rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-800 flex items-center justify-between gap-2"
              >
                <span>Runtime mount error: {iframeRuntimeError}</span>
                {onRetryLoad ? (
                  <button
                    type="button"
                    onClick={onRetryLoad}
                    className="shrink-0 rounded border border-red-300 bg-white px-2 py-0.5 text-[10px] font-medium text-red-700"
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            data-testid="live-mount-unavailable"
            className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-600 space-y-1.5"
          >
            <div className="font-medium text-neutral-800">
              Live isolated mount not loaded ({adapterStatus})
            </div>
            <p role={previewError ? "alert" : undefined} className="text-[11px] text-neutral-500">
              {previewError
                ? `Preview build unavailable: ${previewError}`
                : `Inspecting verified bindings for ${componentName} from source (${inventory.bindings.length} bindings discovered). Build a preview bundle to interact with the mounted component.`}
            </p>
            {previewError && onRetryLoad ? (
              <button
                type="button"
                onClick={onRetryLoad}
                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[11px] font-medium text-neutral-800 hover:bg-neutral-100"
              >
                Retry preview build
              </button>
            ) : null}
          </div>
        )}

        <div className="flex flex-wrap gap-3 text-[11px] text-neutral-500">
          <span>Scope: {scope}</span>
          <span>
            CSS overrides: {Object.keys(previewOverrides.cssVars).length} · Prop overrides:{" "}
            {Object.keys(previewOverrides.props).length}
          </span>
          {reducedMotion ? <span>Reduced motion: enforced</span> : null}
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
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors @max-[320px]:px-1 ${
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
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-neutral-600">
                Describe what you want to tune
              </label>
              <span className="rounded-md bg-neutral-200 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700">
                {suggested.mode === "ai"
                  ? `AI · ${suggested.model ?? "model"}`
                  : "Rules fallback"}
              </span>
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={intent}
                onChange={(e) => {
                  setIntent(e.target.value);
                  setAiSuggested(null);
                }}
                placeholder={`Ask to tune ${componentName}...`}
                className="min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900"
              />
              {onRequestAiControls ? (
                <button
                  type="button"
                  disabled={isSuggesting || !intent.trim()}
                  onClick={handleAskAi}
                  className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 disabled:opacity-40"
                >
                  {isSuggesting ? "Selecting..." : "Suggest"}
                </button>
              ) : null}
            </div>
            {suggested.fallbackReason && suggested.mode === "rules-fallback" ? (
              <p className="text-[10px] text-neutral-500">{suggested.fallbackReason}</p>
            ) : null}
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

          {scope === "this-use" && candidateCallSites.length > 1 ? (
            <div>
              <label
                htmlFor="live-comp-target-instance"
                className="block text-[11px] font-medium text-neutral-600 mb-1"
              >
                Target instance ({candidateCallSites.length} call sites in file)
              </label>
              <select
                id="live-comp-target-instance"
                aria-label="Target instance"
                value={selectedCallSite}
                onChange={(e) => setSelectedCallSite(e.target.value)}
                className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs text-neutral-900"
              >
                <option value="">Select exact instance to edit…</option>
                {candidateCallSites.map((cs) => (
                  <option key={cs.matcher} value={cs.matcher}>
                    {cs.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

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
              {patchPreview.ok ? patchPreview.unifiedDiff : `// ${patchPreview.error}`}
            </pre>
          </div>

          {annotations.length > 0 ? (
            <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-1">
              <div className="text-xs font-medium text-neutral-900">
                Saved notes ({annotations.length})
              </div>
              {annotations.map((pin) => (
                <div key={pin.id} className="text-[11px] text-neutral-600">
                  {pin.state ? `[${pin.state}] ` : ""}
                  {pin.text}
                </div>
              ))}
            </div>
          ) : null}

          <div className="rounded-md border border-neutral-200 bg-white p-3 space-y-2">
            <div className="text-xs font-medium text-neutral-900">
              Approval, Job & Host Status
            </div>
            {approvalHash ? (
              <div className="text-[11px] text-neutral-600 break-all">
                Frozen approval {approvalId} · hash {approvalHash.slice(0, 12)}… · job:{" "}
                {jobState ?? "none"}
                {patchDigest ? ` · patch ${patchDigest.slice(0, 12)}…` : ""} · verification:{" "}
                {verificationStatus}
              </div>
            ) : null}
            {resumeUrl ? (
              <div className="text-[11px] text-neutral-600 break-all">
                Resume link: {resumeUrl}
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
        <div className="flex gap-2 @max-[340px]:flex-col">
          <input
            type="text"
            value={annotationDraft}
            onChange={(e) => setAnnotationDraft(e.target.value)}
            aria-label="Experiment note"
            placeholder="Optional note or pin for this experiment..."
            className="min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900"
          />
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              setSaveError(false);
              try {
                await onSaveExperiment?.({
                  values,
                  scope,
                  ...(effectiveCallSiteMatcher ? { callSiteMatcher: effectiveCallSiteMatcher } : {}),
                  alternativeLabel: "B",
                  annotation: annotationDraft.trim() || undefined,
                });
                setAnnotationDraft("");
              } catch {
                setSaveError(true);
              } finally {
                setSaving(false);
              }
            }}
            className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100"
          >
            {saving ? "Saving…" : "Save experiment B"}
          </button>
        </div>

        {saveError && (
          <p role="alert" className="text-[11px] text-red-700">
            Save unconfirmed. Check the latest revision before retrying.
          </p>
        )}
        {approvalError ? (
          <p role="alert" className="text-[11px] text-red-700">
            Approval blocked. {approvalError}
          </p>
        ) : approvalHash && !approvalReady ? (
          <p className="text-[11px] text-amber-800">Approve this target again to prepare verification.</p>
        ) : null}
        {hasUnsavedChanges ? (
          <p data-testid="unsaved-approval-guard" className="text-[11px] text-amber-800">
            Unsaved edits — save experiment B before approving so the frozen target matches what you see.
          </p>
        ) : targetDivergedFromApproval ? (
          <p data-testid="stale-approval-guard" className="text-[11px] text-amber-800">
            Target selection changed — approve a fresh frozen target before authorizing a cloud job.
          </p>
        ) : null}

        {embedded ? (
          <p className="text-[11px] text-neutral-600">
            Open in Studio OS to approve this revision or manage cloud jobs.
          </p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={preparing || Boolean(previewStatus) || !patchPreview.ok || hasUnsavedChanges}
              onClick={() => {
                if (hasUnsavedChanges || !patchPreview.ok) return;
                const siblingCallSites = candidateCallSites
                  .map((c) => c.matcher)
                  .filter((m) => m !== effectiveCallSiteMatcher);
                onApproveTarget?.({
                  values,
                  scope,
                  targetFiles,
                  ...(effectiveCallSiteMatcher ? { callSiteMatcher: effectiveCallSiteMatcher } : {}),
                  ...(siblingCallSites.length > 0 ? { siblingCallSites } : {}),
                });
              }}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-40"
            >
              {preparing ? "Preparing verification…" : "Approve frozen target"}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!approvalMatchesCurrentSelection}
                onClick={() => {
                  if (!approvalMatchesCurrentSelection) return;
                  onAuthorizeCloudJob?.("studio-cloud");
                }}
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
        )}
      </footer>
    </section>
  );
}
