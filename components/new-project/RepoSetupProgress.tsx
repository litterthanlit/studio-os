"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { AlertTriangle, Boxes, Camera, FileText, GitBranch, LayoutTemplate, Palette, Sparkles, type LucideIcon } from "lucide-react";
import { AnalysisPreview } from "@/components/new-project/AnalysisPreview";
import type { SetupError, SetupPhase } from "@/components/new-project/useRepoSetup";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  SETUP_STEP_IDS,
  activeStepLabel,
  estimateSecondsLeft,
  setupProgress,
  stepLabel,
  type SetupPage,
  type SetupState,
  type SetupStepId,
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
const QUIET_BUTTON = cn("flex h-11 w-full items-center justify-center rounded-panel bg-shell-input text-[14px] text-shell-text transition-opacity hover:opacity-80", FOCUS);
const LINK_BUTTON = cn("flex min-h-11 items-center self-start rounded-panel px-1 text-[13px] font-medium text-accent-text hover:underline", FOCUS);

const STATUS_NAMES: Record<SetupStepStatus, string> = { done: "Done", active: "In progress", todo: "Not started", skipped: "Skipped" };
const STEP_ICONS: Record<SetupStepId, LucideIcon> = {
  read: FileText,
  tokens: Palette,
  pages: LayoutTemplate,
  components: Boxes,
  capture: Camera,
  taste: Sparkles,
};

function Spinner({ className }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={cn("shrink-0 animate-spin [animation-duration:1s] motion-reduce:animate-none", className)}>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--shell-hairline)" strokeWidth="1.5" />
      <path d="M8 1.5a6.5 6.5 0 016.5 6.5" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

const PAGE_STATE: Record<SetupPage["status"], string> = { pending: "capturing…", captured: "captured", failed: "not captured", skipped: "skipped" };
const FAILURE: Record<NonNullable<SetupPage["reason"]>, string> = { login_wall: "behind a login", http_error: "didn’t load", timeout: "timed out" };

function PageTile({ page }: { page: SetupPage }) {
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div
        className={cn(
          "h-[118px] overflow-hidden rounded-panel bg-shell-input",
          page.status === "pending" && "opacity-60",
          (page.status === "failed" || page.status === "skipped") && "opacity-50",
        )}
      >
        {page.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data URL thumbnail, not an optimizable asset
          <img src={page.imageUrl} alt={`Screenshot of ${page.path}`} className="h-full w-full object-cover object-top" />
        ) : (
          <div className="flex h-full flex-col gap-1.5 p-2.5" aria-hidden="true">
            <div className="h-1.5 w-2/5 rounded-[4px] bg-shell-hairline" />
            <div className="h-4 w-3/4 rounded-[4px] bg-shell-hairline" />
            <div className="h-1.5 w-5/6 rounded-[4px] bg-shell-hairline" />
            <div className="h-1.5 w-3/5 rounded-[4px] bg-shell-hairline" />
          </div>
        )}
      </div>
      <span className="truncate text-[13px] text-shell-secondary">
        <span className="text-shell-text">{page.path}</span> ·{" "}
        {page.status === "failed" && page.reason ? FAILURE[page.reason] : PAGE_STATE[page.status]}
      </span>
    </li>
  );
}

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
  repoHost,
  onCancel,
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
  /** "github.com/" for a repo, null for a folder. */
  repoHost: string | null;
  onCancel: () => void;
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
  const ticking = phase === "progress" && estimateSecondsLeft(state, 0, captureWaitMs) !== null;
  const connectToggleRef = React.useRef<HTMLButtonElement>(null);
  const now = useNow(ticking);
  const secondsLeft = estimateSecondsLeft(state, Math.max(0, now - stepStartedAt), captureWaitMs);
  const active = activeStepLabel(state);
  // One line per step change, so screen readers hear progress without the ticking seconds.
  const announcement = phase !== "progress" ? "" : readyProjectId ? "Your canvas is ready." : active ? `${active}…` : "";
  const signInRequired = error?.message === SIGN_IN_MESSAGE;

  if (phase === "choose") {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          {heading}
          <p className="text-[14px] text-shell-secondary">This repo holds more than one app. Pick the one you want to design.</p>
        </div>
        <AnalysisWarningsBanner warnings={state.warnings} treeTruncated={state.treeTruncated} />
        <ul className="flex flex-col overflow-hidden rounded-card bg-shell-input">
          {(state.appRoots ?? []).map((root) => (
            <li key={root || "."} className="border-b border-shell-hairline last:border-b-0">
              <button
                type="button"
                onClick={() => onChooseRoot(root)}
                className={cn("flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-shell-hover", FOCUS)}
              >
                <span className="truncate font-mono text-[13px]">{root || "Repository root"}</span>
                <span className="shrink-0 text-[13px] font-medium text-accent-text">Start</span>
              </button>
            </li>
          ))}
        </ul>
        {back}
      </div>
    );
  }

  const scanning = phase === "progress" && !readyProjectId;

  return (
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-5 p-6 pb-24 sm:p-8 sm:pb-24 md:border-r md:border-shell-hairline md:pb-8">
        <div className="flex flex-col gap-1.5">
          {heading}
          {phase === "progress" ? (
            <>
              <p className="text-[14px] text-shell-secondary">
                {readyProjectId
                  ? "Your canvas is ready."
                  : secondsLeft !== null
                    ? `About ${secondsLeft} s left. Nothing is written back.`
                    : "Opening the canvas…"}
              </p>
              <div
                role="progressbar"
                aria-label="Reading your repo"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(setupProgress(state) * 100)}
                className="mt-2 h-[3px] overflow-hidden rounded-[2px] bg-shell-input"
              >
                <div
                  className="h-full rounded-[2px] bg-accent transition-[width] duration-300 motion-reduce:transition-none"
                  style={{ width: `${Math.max(4, Math.round(setupProgress(state) * 100))}%` }}
                />
              </div>
            </>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="setup-repo" className="text-[13px] font-medium text-shell-text">
            Repository
          </label>
          <div className="shell-field flex h-11 items-center gap-2 px-3 text-[14px]">
            <GitBranch size={14} strokeWidth={1.5} className="shrink-0 text-shell-secondary" aria-hidden="true" />
            {repoHost ? <span className="shrink-0 text-shell-secondary">{repoHost}</span> : null}
            <input
              id="setup-repo"
              readOnly
              value={repoLabel}
              className="min-w-0 flex-1 truncate bg-transparent text-shell-text outline-none"
            />
          </div>
        </div>

        <ol className="flex flex-col gap-1" aria-label="Steps">
          {SETUP_STEP_IDS.map((id) => {
            const step = state.steps[id];
            const Icon = STEP_ICONS[id];
            const active = step.status === "active";
            const todo = step.status === "todo";
            return (
              <li key={id} className="flex min-h-8 items-center gap-3 text-[14px]">
                <Icon size={16} strokeWidth={1.5} aria-hidden="true" className={cn("shrink-0", todo ? "text-shell-disabled" : "text-shell-secondary")} />
                <span className={cn("flex-1", active && "text-accent-text", todo && "text-shell-disabled")}>
                  <span className="sr-only">{STATUS_NAMES[step.status]}: </span>
                  {step.label ?? stepLabel(id)}
                </span>
                {active ? <Spinner /> : null}
                {step.count ? (
                  <span className={cn("text-[13px]", active ? "text-accent-text" : "text-shell-secondary")}>{step.count}</span>
                ) : null}
              </li>
            );
          })}
        </ol>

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
          <button type="button" className={PRIMARY_BUTTON} onClick={onOpenCanvas}>
            Open the canvas
          </button>
        ) : (
          <div className="flex flex-col gap-1.5 rounded-card bg-shell-input p-4">
            <span className="text-[14px] font-medium text-shell-text">While you wait, connect Claude</span>
            <span className="text-[13px] leading-normal text-shell-secondary">
              Your agent finds this project from the repo. No config file.
              {connectOpen ? " The canvas waits while this is open." : null}
            </span>
            <button
              ref={connectToggleRef}
              type="button"
              aria-expanded={connectOpen}
              aria-controls="setup-connect-sheet"
              onClick={onToggleConnect}
              className={LINK_BUTTON}
            >
              {connectOpen ? "Hide agent setup" : "Connect an agent →"}
            </button>
          </div>
        )}

        <button type="button" onClick={onCancel} className={cn(QUIET_BUTTON, "mt-auto")}>
          {error ? "Back to repos" : "Cancel"}
        </button>
      </div>

      <div className="flex min-w-0 flex-col bg-shell-page p-4 sm:p-8">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-shell-surface shadow-shell-panel">
          <div className="flex h-10 shrink-0 items-center gap-3 border-b border-shell-hairline px-4" aria-hidden="true">
            <span className="flex gap-1.5">
              <span className="h-2 w-2 rounded-[4px] bg-shell-input" />
              <span className="h-2 w-2 rounded-[4px] bg-shell-input" />
              <span className="h-2 w-2 rounded-[4px] bg-shell-input" />
            </span>
            <span className="truncate text-[12px] text-shell-secondary">{state.previewUrl ? hostOf(state.previewUrl) : repoLabel}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-5 p-4 sm:p-6">
            {connectOpen ? (
              <section id="setup-connect-sheet" aria-label="Connect an agent" className="flex flex-col gap-3">
                <AgentConnectPanel
                  projectId={readyProjectId ?? undefined}
                  onClose={() => {
                    onToggleConnect();
                    connectToggleRef.current?.focus({ preventScroll: true });
                  }}
                />
              </section>
            ) : analysis ? (
              <>
                <AnalysisPreview analysis={analysis} />
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[14px] font-medium text-shell-text">Your pages</span>
                  <span className="truncate text-[13px] text-shell-secondary">
                    {state.previewUrl ? `Captured from ${hostOf(state.previewUrl)}` : "No deployed site found"}
                  </span>
                </div>
                {state.pages.length > 0 ? (
                  <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Your pages">
                    {state.pages.map((page) => (
                      <PageTile key={page.path} page={page} />
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-shell-secondary">
                    {state.previewUrl ? "No static pages to capture." : "The canvas opens with your tokens and components."}
                  </p>
                )}
              </>
            ) : phase === "progress" ? (
              <>
                <p className="text-[13px] text-shell-secondary">Your stack, colors, fonts and pages appear here as they’re found.</p>
                <div className="flex flex-col gap-3" aria-hidden="true">
                  <div className="h-24 rounded-panel bg-shell-input" />
                  <div className="grid grid-cols-3 gap-3">
                    <div className="h-20 rounded-panel bg-shell-input" />
                    <div className="h-20 rounded-panel bg-shell-input" />
                    <div className="h-20 rounded-panel bg-shell-input" />
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {phase === "progress" ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-4 bottom-3 z-10 mx-auto flex max-w-[400px] items-start gap-3 rounded-card bg-shell-surface px-4 py-3 shadow-shell-panel"
        >
          {scanning ? <Spinner className="mt-0.5" /> : null}
          <div className="min-w-0">
            <p className="truncate text-[14px] font-medium text-shell-text">{scanning ? `Scanning ${repoLabel}` : "Ready"}</p>
            <p className="text-[13px] text-shell-secondary">{announcement}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
