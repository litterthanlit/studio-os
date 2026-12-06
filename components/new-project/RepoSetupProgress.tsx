"use client";

import * as React from "react";
import dynamic from "next/dynamic";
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
  type SetupStepStatus,
} from "@/lib/repo/setup-steps";
import { cn } from "@/lib/utils";

// The agent panel is only loaded when the designer opens it.
const AgentConnectPanel = dynamic(
  () => import("@/app/canvas-v1/components/AgentConnectPanel").then((m) => m.AgentConnectPanel),
  { ssr: false, loading: () => <p className="text-[13px] text-text-muted">Loading…</p> },
);

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-light focus-visible:ring-offset-1";
const PRIMARY_BUTTON = cn(
  "inline-flex h-9 items-center gap-2 rounded-[4px] bg-accent px-4 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);
const LINK_BUTTON = cn("self-start rounded-[2px] text-[13px] font-medium text-accent hover:text-accent-hover", FOCUS);
const CARD = "rounded-[6px] border-[0.5px] border-border-subtle bg-surface";

const STATUS_NAMES: Record<SetupStepStatus, string> = { done: "Done", active: "In progress", todo: "Not started", skipped: "Skipped" };

function StepIcon({ status }: { status: SetupStepStatus }) {
  const common = { width: 20, height: 20, viewBox: "0 0 20 20", role: "img", "aria-label": STATUS_NAMES[status], className: "shrink-0" } as const;
  if (status === "done") {
    return (
      <svg {...common}>
        <circle cx="10" cy="10" r="9" fill="var(--text-primary)" />
        <path d="M6 10.2l2.6 2.6L14 7.5" fill="none" stroke="var(--bg-primary)" strokeWidth="1.6" />
      </svg>
    );
  }
  if (status === "active") {
    return (
      <svg {...common} className="shrink-0 animate-spin [animation-duration:1.2s] motion-reduce:animate-none">
        <circle cx="10" cy="10" r="8.5" fill="none" stroke="var(--accent-light)" strokeWidth="1.5" />
        <path d="M10 1.5a8.5 8.5 0 018.5 8.5" fill="none" stroke="var(--accent)" strokeWidth="1.5" />
      </svg>
    );
  }
  if (status === "skipped") {
    return (
      <svg {...common}>
        <circle cx="10" cy="10" r="8.5" fill="none" stroke="var(--border)" strokeWidth="1.5" />
        <path d="M6.5 10h7" stroke="var(--text-muted)" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="var(--text-muted)" strokeWidth="1" strokeDasharray="2.5 2.5" />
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
          "h-[118px] overflow-hidden rounded-[4px] border-[0.5px] border-border-subtle bg-surface",
          page.status === "pending" && "opacity-50",
          (page.status === "failed" || page.status === "skipped") && "opacity-40",
        )}
      >
        {page.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data URL thumbnail, not an optimizable asset
          <img src={page.imageUrl} alt={`Screenshot of ${page.path}`} className="h-full w-full object-cover object-top" />
        ) : (
          <div className="flex h-full flex-col gap-1.5 p-2.5" aria-hidden="true">
            <div className="h-1.5 w-2/5 rounded-[2px] bg-border" />
            <div className="h-4 w-3/4 rounded-[2px] bg-border-subtle" />
            <div className="h-1.5 w-5/6 rounded-[2px] bg-surface-hover" />
            <div className="h-1.5 w-3/5 rounded-[2px] bg-surface-hover" />
          </div>
        )}
      </div>
      <span className="truncate text-[12px] text-text-muted">
        <span className="font-mono text-text-primary">{page.path}</span> ·{" "}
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

/**
 * The setup view: "Which app?" when the repo holds several, then the reading-your-repo progress
 * (checklist, what was found, captured pages) or the error with its action.
 */
export function RepoSetupProgress({
  heading,
  kicker,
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
  kicker: string;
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
      <div className="mt-3 flex max-w-[560px] flex-col gap-5">
        <div className="flex flex-col gap-2.5">
          <span className="mono-kicker truncate text-text-muted">{kicker}</span>
          {heading}
          <p className="text-[14px] text-text-muted">This repo holds more than one app. Pick the one you want to design.</p>
        </div>
        <ul className={cn(CARD, "flex flex-col overflow-hidden")}>
          {(state.appRoots ?? []).map((root) => (
            <li key={root || "."} className="border-b-[0.5px] border-border-subtle last:border-b-0">
              <button
                type="button"
                onClick={() => onChooseRoot(root)}
                className={cn("flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover", FOCUS)}
              >
                <span className="truncate font-mono text-[13px]">{root || "Repository root"}</span>
                <span className="shrink-0 text-[13px] font-medium text-accent">Start</span>
              </button>
            </li>
          ))}
        </ul>
        {back}
      </div>
    );
  }

  return (
    <div className="mt-3 grid grid-cols-1 gap-10 md:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-2.5">
          <span className="mono-kicker truncate text-text-muted">{kicker}</span>
          {heading}
          {phase === "progress" ? (
            <>
              <p className="text-[14px] text-text-muted">
                {readyProjectId
                  ? "Your canvas is ready."
                  : secondsLeft !== null
                    ? `About ${secondsLeft} s left. The canvas opens on its own.`
                    : "Opening the canvas…"}
              </p>
              <div
                role="progressbar"
                aria-label="Reading your repo"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(setupProgress(state) * 100)}
                className="mt-1.5 h-[3px] overflow-hidden rounded-[2px] bg-border-subtle"
              >
                <div
                  className="h-full rounded-[2px] bg-accent transition-[width] duration-300 motion-reduce:transition-none"
                  style={{ width: `${Math.max(4, Math.round(setupProgress(state) * 100))}%` }}
                />
              </div>
              <p className="sr-only" role="status" aria-live="polite">
                {announcement}
              </p>
            </>
          ) : null}
        </div>

        <ol className="flex flex-col gap-3.5" aria-label="Steps">
          {SETUP_STEP_IDS.map((id) => {
            const step = state.steps[id];
            return (
              <li key={id} className="flex items-center gap-3 text-[14px]">
                <StepIcon status={step.status} />
                <span className={cn("flex-1", step.status === "todo" && "text-text-muted")}>{step.label ?? stepLabel(id)}</span>
                {step.count ? <span className="font-mono text-[12px] text-text-muted">{step.count}</span> : null}
              </li>
            );
          })}
        </ol>

        {error ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-[13px] leading-relaxed text-text-primary">
              {error.message}{" "}
              {signInRequired ? (
                <a href="/auth/login?next=/home" className={cn("text-accent hover:text-accent-hover", FOCUS)}>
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
              <p role="alert" className="text-[13px] text-text-primary">
                {connectError}
              </p>
            ) : null}
            {notice ? (
              <p role="status" className="text-[13px] text-text-muted">
                {notice}
              </p>
            ) : null}
          </div>
        ) : readyProjectId ? (
          <button type="button" className={PRIMARY_BUTTON} onClick={onOpenCanvas}>
            Open the canvas
          </button>
        ) : (
          <div className={cn(CARD, "flex flex-col gap-2.5 p-4")}>
            <span className="text-[14px] font-medium">While you wait, connect Claude</span>
            <span className="text-[13px] leading-normal text-text-muted">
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
        {back}
      </div>

      <div className="flex min-w-0 flex-col gap-5">
        {connectOpen ? (
          <section id="setup-connect-sheet" aria-label="Connect an agent" className={cn(CARD, "flex flex-col gap-3 p-4")}>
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
              <span className="text-[14px] font-medium">Your pages</span>
              <span className="truncate text-[12px] text-text-muted">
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
              <p className="text-[13px] text-text-muted">
                {state.previewUrl ? "No static pages to capture." : "The canvas opens with your tokens and components."}
              </p>
            )}
          </>
        ) : phase === "progress" ? (
          <p className="text-[13px] text-text-muted">Your stack, colors, fonts and pages appear here as they’re found.</p>
        ) : null}
      </div>
    </div>
  );
}
