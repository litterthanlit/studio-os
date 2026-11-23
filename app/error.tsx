"use client";

import * as React from "react";
import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("[AppErrorBoundary]", error);
  }, [error]);

  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-[#FAFAF8] px-6 py-16 text-[#1A1A1A]">
      <div className="w-full max-w-[420px] rounded-[4px] border border-[#E5E5E0] bg-white p-7 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#6E6E68]">
          Studio OS · Error
        </p>
        <h1 className="mt-2.5 text-[18px] font-medium tracking-[-0.02em] text-[#1A1A1A]">
          Something went wrong
        </h1>
        <p className="mt-2 text-[13px] leading-[1.55] text-[#6B6B6B]">
          An unexpected error interrupted this page. Try reloading the view, or
          return home to continue working.
        </p>
        {error.digest && (
          <p className="mt-3 font-mono text-[10.5px] text-[#6E6E68]">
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
            href="/home"
            className="inline-flex h-8 items-center justify-center rounded-[4px] border border-[#E5E5E0] bg-transparent px-3.5 text-[12px] font-medium text-[#1A1A1A] transition-colors hover:bg-[#F5F5F0] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4B57DB]"
          >
            Back to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
