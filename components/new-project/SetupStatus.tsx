"use client";

import { Loader2 } from "lucide-react";
import { AnalysisPreview } from "@/components/new-project/AnalysisPreview";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import { cn } from "@/lib/utils";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC] focus-visible:ring-offset-1";
const PRIMARY_BUTTON = cn(
  "inline-flex h-9 items-center gap-2 rounded-[4px] bg-[#4B57DB] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);

/** Body of the setup view: reading, then the analysis preview while the project is created, or the error with its action. */
export function SetupStatus({
  label,
  analysis,
  error,
  signInRequired,
  onRetry,
  githubAction,
  notice,
  connectError,
}: {
  label: string;
  analysis: RepoAnalysisResult | null;
  error: string | null;
  signInRequired: boolean;
  onRetry: (() => void) | null;
  githubAction: { label: string; busy: boolean; onClick: () => void } | null;
  notice: string | null;
  connectError?: string | null;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-white p-5">
      <div className="flex items-center gap-2 text-[14px]">
        {error ? null : <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-[#4B57DB]" aria-hidden="true" />}
        <span className="truncate font-medium">{label}</span>
        {analysis?.linkedRepo.lastSyncedRef ? (
          <span className="rounded-[2px] border border-[#E5E5E0] px-1.5 py-0.5 font-mono text-[11px] text-[#6B6B6B]">
            {analysis.linkedRepo.lastSyncedRef}
          </span>
        ) : null}
      </div>
      {!analysis && !error ? (
        <p role="status" className="text-[13px] text-[#6B6B6B]">
          Reading tokens, fonts, pages and components…
        </p>
      ) : null}
      {analysis ? <AnalysisPreview analysis={analysis} /> : null}
      {error ? (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-[13px] leading-relaxed text-[#1A1A1A]">
            {error}{" "}
            {signInRequired ? (
              <a href="/auth/login?next=/home" className={cn("text-[#4B57DB] hover:text-[#3D49C7]", FOCUS)}>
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
            <p role="alert" className="text-[13px] text-[#1A1A1A]">
              {connectError}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="text-[13px] text-[#6B6B6B]">
              {notice}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
