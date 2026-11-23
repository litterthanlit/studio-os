"use client";

import * as React from "react";
import Link from "next/link";

export default function CanvasError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("[CanvasErrorBoundary]", error);
  }, [error]);

  return (
    <main className="canvas-boundary-shell flex min-h-dvh w-full items-center justify-center px-6 py-16">
      <style>{`
        .canvas-boundary-shell {
          --cb-bg: #FAFAF8;
          --cb-card: #FFFFFF;
          --cb-border: #E5E5E0;
          --cb-text: #1A1A1A;
          --cb-secondary: #5C5C5C;
          --cb-muted: #6E6E68;
          --cb-btn-hover: #F5F5F0;
          background-color: var(--cb-bg);
          color: var(--cb-text);
        }
        @media (prefers-color-scheme: dark) {
          .canvas-boundary-shell {
            --cb-bg: #18181B;
            --cb-card: #111113;
            --cb-border: #232328;
            --cb-text: #ECECEE;
            --cb-secondary: #9B9BA6;
            --cb-muted: #858592;
            --cb-btn-hover: #26262C;
          }
        }
      `}</style>
      <div
        className="w-full max-w-[440px] rounded-[4px] border p-7"
        style={{
          backgroundColor: "var(--cb-card)",
          borderColor: "var(--cb-border)",
        }}
      >
        <p
          className="font-mono text-[10px] uppercase tracking-[0.14em]"
          style={{ color: "var(--cb-muted)" }}
        >
          Canvas · Recovery
        </p>
        <h1
          className="mt-2.5 text-[18px] font-medium tracking-[-0.02em]"
          style={{ color: "var(--cb-text)" }}
        >
          The editor hit an unexpected error
        </h1>
        <p
          className="mt-2 text-[13px] leading-[1.55]"
          style={{ color: "var(--cb-secondary)" }}
        >
          Your saved Convex canvas document is safe and unaffected. Retry
          mounting the workspace, or return to your projects list.
        </p>
        {error.digest && (
          <p
            className="mt-3 font-mono text-[10.5px]"
            style={{ color: "var(--cb-muted)" }}
          >
            Ref: {error.digest}
          </p>
        )}
        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[4px] bg-[#4B57DB] px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4B57DB]"
          >
            Try again
          </button>
          <Link
            href="/projects"
            className="inline-flex h-8 items-center justify-center rounded-[4px] border px-3.5 text-[12px] font-medium transition-colors hover:bg-[var(--cb-btn-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4B57DB]"
            style={{
              borderColor: "var(--cb-border)",
              color: "var(--cb-text)",
            }}
          >
            Back to Projects
          </Link>
        </div>
      </div>
    </main>
  );
}
