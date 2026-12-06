"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, Equal } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";

type Choice = "a" | "b" | "tie";
type QueuePair = { pairId: string; set: string; category: string; prompt: string; aImage: string; bImage: string };
type Queue = { forbidden?: boolean; total: number; labelled: number; pair: QueuePair | null };

/** Stable per pair, so a reload shows the same order, but A is not always on the left. */
function swapped(pairId: string): boolean {
  let hash = 0;
  for (const char of pairId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return (hash & 1) === 1;
}

export default function AdminEvalsPage() {
  const queue = useQuery(api.evals.nextPair, isConvexConfigured() ? {} : "skip") as Queue | undefined;
  const label = useMutation(api.evals.label);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = queue?.pair ?? null;
  const shown = useMemo(() => {
    if (!pair) return null;
    const left = { side: "a" as const, image: pair.aImage };
    const right = { side: "b" as const, image: pair.bImage };
    return swapped(pair.pairId) ? [right, left] : [left, right];
  }, [pair]);

  useEffect(() => {
    setReason("");
    setError(null);
  }, [pair?.pairId]);

  async function submit(position: 0 | 1 | "tie") {
    if (!pair || !shown || saving) return;
    if (!reason.trim()) {
      setError("Add a one-line reason first.");
      return;
    }
    const choice: Choice = position === "tie" ? "tie" : shown[position]!.side;
    setSaving(true);
    setError(null);
    try {
      await label({ pairId: pair.pairId, choice, reason });
    } catch (cause) {
      setError(String(cause).includes("ADMIN") ? "Admin access required." : "Could not save the label.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-[1200px] px-4 py-8 md:px-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-kicker">Judge calibration</p>
          <h1 className="mt-1 text-[20px] font-medium text-[#1A1A1A] dark:text-white">Which design is better?</h1>
          <p className="mt-1 max-w-[560px] text-[13px] text-[#6B6B6B]">
            Your labels measure how often the automated judge agrees with a designer. The side a design came from is hidden.
          </p>
        </div>
        {queue ? (
          <p className="font-mono text-[11px] uppercase tracking-[1px] text-text-muted" aria-live="polite">
            {queue.labelled} / {queue.total} labelled
          </p>
        ) : null}
      </header>

      {queue === undefined ? (
        <p className="text-[13px] text-[#6B6B6B]">Loading…</p>
      ) : queue.forbidden ? (
        <section className="rounded-[6px] border border-[#EFEFEC] bg-white p-6 text-[13px] text-[#6B6B6B]">
          Admin access required. Ask an admin to add your account.
        </section>
      ) : !pair || !shown ? (
        <section className="rounded-[6px] border border-[#EFEFEC] bg-white p-6 text-[13px] text-[#6B6B6B]">
          {queue.total === 0
            ? "No pairs yet. Benchmark v2 imports them (npm run benchmark:v2)."
            : "Every pair is labelled. The agreement report: npm run judge:agreement."}
        </section>
      ) : (
        <section aria-label={`Pair ${pair.pairId}`} className="space-y-4">
          <div className="rounded-[6px] border border-[#EFEFEC] bg-white px-4 py-3">
            <p className="mono-kicker">{pair.category}</p>
            <p className="mt-1 text-[13px] text-[#1A1A1A]">{pair.prompt}</p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {shown.map((entry, index) => (
              <figure key={entry.side} className="overflow-hidden rounded-[6px] border border-[#EFEFEC] bg-white">
                <figcaption className="border-b border-[#EFEFEC] px-3 py-2 font-mono text-[10px] uppercase tracking-[1px] text-text-muted">
                  Design {index + 1}
                </figcaption>
                <div className="max-h-[640px] overflow-y-auto">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={entry.image} alt={`Design ${index + 1}`} className="block w-full" loading="lazy" />
                </div>
              </figure>
            ))}
          </div>

          <div className="rounded-[6px] border border-[#EFEFEC] bg-white p-4">
            <label htmlFor="eval-reason" className="mono-kicker">
              Reason
            </label>
            <textarea
              id="eval-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              placeholder="e.g. Design 2 follows the reference grid; Design 1's headline overlaps the photo."
              className="mt-2 w-full resize-none rounded-[2px] border border-[#E5E5E0] bg-white px-3 py-2 text-[13px] text-[#1A1A1A] outline-none focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
            />
            {error ? (
              <p role="alert" className="mt-2 text-[12px] text-[#EF4444]">
                {error}
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => void submit(0)}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#4B57DB] px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:opacity-50"
              >
                <Check size={16} strokeWidth={1.5} aria-hidden /> Design 1 is better
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submit("tie")}
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#E5E5E0] bg-white px-3 py-2 text-[13px] text-[#1A1A1A] transition-colors hover:border-[#4B57DB] disabled:opacity-50"
              >
                <Equal size={16} strokeWidth={1.5} aria-hidden /> Tie
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submit(1)}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#4B57DB] px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:opacity-50"
              >
                <Check size={16} strokeWidth={1.5} aria-hidden /> Design 2 is better
              </button>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
