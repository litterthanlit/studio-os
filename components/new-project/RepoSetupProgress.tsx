"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { AlertTriangle, ChevronDown, ChevronRight, Plug } from "lucide-react";
import { ProjectWave } from "./ProjectWave";
import { AnalysisPreview } from "@/components/new-project/AnalysisPreview";
import type { SetupError, SetupPhase } from "@/components/new-project/useRepoSetup";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  SETUP_STEP_IDS,
  estimateSecondsLeft,
  setupProgress,
  stepLabel,
  type SetupPage,
  type SetupState,
  type SetupStepStatus,
} from "@/lib/repo/setup-steps";
import { cn } from "@/lib/utils";

// The agent panel is only loaded when the designer opens it.
const AgentConnectPanel = dynamic(
  () => import("@/app/canvas-v1/components/AgentConnectPanel").then((m) => m.AgentConnectPanel),
  { ssr: false, loading: () => <p className="text-[13px] text-shell-secondary">Loading…</p> },
);

const FOCUS = "shell-focus";
const PRIMARY_BUTTON = "shell-button-primary inline-flex h-11 items-center justify-center gap-2 px-5 text-[14px]";
/** New text and actions rise into place. */
const ARRIVE = "transition-[opacity,translate] duration-300 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none";
const STATUS_NAMES: Record<SetupStepStatus, string> = { done: "Done", active: "In progress", todo: "Not started", skipped: "Skipped" };

export function appTitle(path: string) {
  const name = path.split("/").filter(Boolean).pop() || path;
  return name.replace(/[-_]+/g, " ").trim().replace(/(^| )\p{Ll}/gu, (c) => c.toUpperCase()) || name;
}

function Spinner() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 animate-spin [animation-duration:1s] motion-reduce:animate-none">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--shell-hairline)" strokeWidth="1.5" />
      <path d="M8 1.5a6.5 6.5 0 016.5 6.5" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

const PAGE_STATE: Record<SetupPage["status"], string> = { pending: "capturing…", captured: "captured", failed: "not captured", skipped: "skipped" };
const FAILURE: Record<NonNullable<SetupPage["reason"]>, string> = { login_wall: "behind a login", http_error: "didn’t load", timeout: "timed out" };

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Re-renders every second while `on`, for the seconds-left line. */
function useNow(on: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return now;
}

function AnalysisWarningsBanner({
  warnings,
  treeTruncated,
}: {
  warnings?: string[];
  treeTruncated?: boolean;
}) {
  const items =
    warnings && warnings.length > 0
      ? warnings
      : treeTruncated
        ? [
            "GitHub truncated this repository's file tree because it exceeds GitHub's recursive tree limit. Some routes or components may be omitted.",
          ]
        : [];
  if (items.length === 0) return null;
  return (
    <div
      role="status"
      aria-label="Repository analysis warnings"
      className="flex items-start gap-2.5 rounded-panel border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[13px] leading-snug text-shell-text"
    >
      <AlertTriangle size={15} strokeWidth={1.6} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <ul className="flex min-w-0 flex-1 flex-col gap-1">
        {items.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The setup view: "Which app?" when the repo holds several, then the reading-your-repo progress
 * (checklist, what was found, captured pages) or the error with its action.
 */
export function RepoSetupProgress({
  heading,
  repoLabel,
  rootPath,
  onCancel,
  onClose,
  phase,
  state,
  analysis,
  stepStartedAt,
  captureWaitMs,
  readyProjectId,
  onOpenCanvas,
  onChooseRoot,
  connectOpen,
  onToggleConnect,
  error,
  onRetry,
  githubAction,
  notice,
  connectError,
  back,
}: {
  heading: React.ReactNode;
  /** The repo (owner/name) or folder being read. */
  repoLabel: string;
  rootPath?: string;
  onCancel: () => void;
  onClose: () => void;
  phase: SetupPhase;
  state: SetupState;
  analysis: RepoAnalysisResult | null;
  stepStartedAt: number;
  captureWaitMs: number;
  readyProjectId: string | null;
  onOpenCanvas: () => void;
  onChooseRoot: (root: string) => void;
  connectOpen: boolean;
  onToggleConnect: () => void;
  error: SetupError | null;
  onRetry: (() => void) | null;
  githubAction: { label: string; busy: boolean; onClick: () => void } | null;
  notice: string | null;
  connectError?: string | null;
  back: React.ReactNode;
}) {
  const ticking = phase === "progress" && state.steps.capture.status === "active";
  const connectToggleRef = React.useRef<HTMLButtonElement>(null);
  const now = useNow(ticking);
  const secondsLeft = estimateSecondsLeft(state, Math.max(0, now - stepStartedAt), captureWaitMs);
  const [expanded, setExpanded] = React.useState(false);
  const active = state.steps.read.status === "active" ? "Reading project files…"
    : state.steps.capture.status === "active" ? "Looking for a preview…"
    : "Preparing your canvas…";
  const identity = [repoLabel, rootPath].filter(Boolean).join("/");
  // One line per step change, so screen readers hear progress without the ticking seconds.
  const announcement = phase !== "progress" ? "" : readyProjectId ? "Your canvas is ready." : active;
  const signInRequired = error?.message === SIGN_IN_MESSAGE;

  if (phase === "choose") {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          {heading}
          <p className="text-[14px] text-shell-secondary [overflow-wrap:anywhere]">Pick a project in {repoLabel}.</p>
        </div>
        <AnalysisWarningsBanner warnings={state.warnings} treeTruncated={state.treeTruncated} />
        <ul className="flex flex-col">
          {(state.appRoots ?? []).map((root) => (
            <li key={root || "."} className="border-b border-shell-hairline last:border-b-0">
              <button
                type="button"
                onClick={() => onChooseRoot(root)}
                className={cn("flex min-h-12 w-full items-center justify-between gap-3 rounded-panel px-2 py-2.5 text-left transition-colors hover:bg-shell-hover", FOCUS)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium">{root ? appTitle(root) : "Repository root"}</span>
                  {root && <span className="block truncate text-[12px] text-shell-secondary">{root}</span>}
                </span>
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-shell-secondary" />
              </button>
            </li>
          ))}
        </ul>
        {back}
      </div>
    );
  }

  const progress = readyProjectId ? 100 : Math.round(setupProgress(state) * 100);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="min-w-0 text-center [overflow-wrap:anywhere]">
        {heading}
        <p className="mt-1.5 truncate text-[13px] text-shell-secondary" title={identity}>{identity}</p>
      </div>
      {!error && !connectOpen && <ProjectWave identity={identity} playing={!readyProjectId} progress={progress} />}
      {!error && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 text-[14px]">
            <span role="status" aria-live="polite" className="flex items-center gap-2">
              {!readyProjectId && <Spinner />}
              <span key={announcement} className={ARRIVE}>{announcement}</span>
            </span>
            {ticking && secondsLeft !== null && (
              <span className="shrink-0 text-[12px] tabular-nums text-shell-secondary">About {secondsLeft}s</span>
            )}
          </div>
          <div role="progressbar" aria-label="Project setup" aria-valuenow={progress}
            className="relative h-[3px] overflow-hidden rounded-[2px] bg-shell-input">
            {!readyProjectId && <div className="setup-sweep absolute inset-y-0 left-0 w-1/3 bg-accent opacity-30" />}
            <div className="relative h-full origin-left bg-accent transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              style={{ transform: `scaleX(${progress / 100})` }} />
          </div>
        </div>
      )}
      <AnalysisWarningsBanner warnings={state.warnings} treeTruncated={state.treeTruncated} />
      {error ? (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-[13px] leading-relaxed text-shell-text">
            {error.message}{" "}
            {signInRequired ? (
              <a href="/auth/login?next=/home" className={cn("text-accent-text hover:underline", FOCUS)}>
                Sign in
              </a>
            ) : null}
          </p>
          {onRetry ? (
            <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
              Try again
            </button>
          ) : githubAction ? (
            <button type="button" className={PRIMARY_BUTTON} disabled={githubAction.busy} onClick={githubAction.onClick}>
              {githubAction.busy ? "Connecting to GitHub…" : githubAction.label}
            </button>
          ) : null}
          {connectError ? (
            <p role="alert" className="text-[13px] text-shell-text">
              {connectError}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="text-[13px] text-shell-secondary">
              {notice}
            </p>
          ) : null}
        </div>
      ) : readyProjectId ? (
        <button type="button" className={cn(PRIMARY_BUTTON, ARRIVE)} onClick={onOpenCanvas}>Open the canvas</button>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-3 text-[13px] text-shell-secondary">
        <button type="button" className="shell-focus flex min-h-11 items-center gap-1 hover:text-shell-text"
          aria-expanded={expanded} aria-controls="setup-details" onClick={() => setExpanded(!expanded)}>
          Details <ChevronDown size={14} aria-hidden="true" className={cn("transition-transform duration-200 motion-reduce:transition-none", expanded && "rotate-180")} />
        </button>
        {!error && (
          <button ref={connectToggleRef} type="button" aria-expanded={connectOpen} aria-controls="setup-connect-sheet"
            onClick={onToggleConnect} className="shell-focus flex min-h-11 items-center gap-1.5 hover:text-shell-text">
            <Plug size={14} aria-hidden="true" />{connectOpen ? "Hide agent setup" : "Connect agent"}
          </button>
        )}
        <button type="button" onClick={!error && readyProjectId ? onClose : onCancel} className="shell-focus min-h-11 hover:text-shell-text">
          {error ? "Back to repos" : readyProjectId ? "Close" : "Cancel"}
        </button>
      </div>
      {connectOpen && (
        <section id="setup-connect-sheet" aria-label="Connect an agent" className="flex flex-col gap-3">
          <AgentConnectPanel
            projectId={readyProjectId ?? undefined}
            onClose={() => {
              onToggleConnect();
              connectToggleRef.current?.focus({ preventScroll: true });
            }}
          />
        </section>
      )}
      <section id="setup-details" hidden={!expanded} className="space-y-4 border-t border-shell-hairline pt-4 text-[13px]">
        <ol className="space-y-2" aria-label="Steps">
          {SETUP_STEP_IDS.map((id) => {
            const step = state.steps[id];
            const stepCount = step.count;
            return (
              <li key={id} className="flex items-center justify-between gap-3">
                <span>{id === "taste" ? "Preparing your canvas" : step.label ?? stepLabel(id)}</span>
                <span className="text-right text-shell-secondary">{stepCount ?? STATUS_NAMES[step.status]}</span>
              </li>
            );
          })}
        </ol>
        {analysis && <AnalysisPreview analysis={analysis} />}
        {state.previewUrl && <p className="break-all text-shell-secondary">Preview source · {hostOf(state.previewUrl)}</p>}
        <ul className="space-y-2" aria-label="Your pages">
          {state.pages.map(page => (
            <li key={page.path} className="flex items-center gap-2">
              {page.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- inline capture thumbnail
                <img src={page.imageUrl} alt={`Screenshot of ${page.path}`} className="h-10 w-16 rounded-[4px] object-cover object-top" />
              )}
              <span className="min-w-0 flex-1 truncate">{page.path}</span>
              <span className="text-shell-secondary">{page.status === "failed" && page.reason ? FAILURE[page.reason] : PAGE_STATE[page.status]}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
