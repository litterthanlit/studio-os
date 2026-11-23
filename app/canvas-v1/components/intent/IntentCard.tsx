"use client";

// Intent Card (master plan 1.8): what the last run understood — measured facts
// and the reference each came from, assigned / ignored roles — plus at most one
// open question whose answer re-runs generation.

import * as React from "react";
import type { IntentCardModel } from "@/lib/intent/reference-actions";

type IntentCardProps = {
  model: IntentCardModel;
  disabled?: boolean;
  onAnswer: (questionId: string, option: string) => void;
};

export function IntentCard({ model, disabled, onAnswer }: IntentCardProps) {
  const headingId = React.useId();
  if (model.rows.length === 0 && !model.question) return null;
  return (
    <section aria-labelledby={headingId} className="border-b border-[var(--inspector-border)] px-3 py-2">
      <h3 id={headingId} className="mono-kicker mb-1">
        Understood
      </h3>
      <ul className="flex flex-col">
        {model.rows.map((row) => (
          <li
            key={row.id}
            className="flex min-h-[40px] items-center justify-between gap-2 border-b border-[var(--border-subtle)] py-1 last:border-b-0"
          >
            <span className="text-[11.5px] leading-[16px] text-[var(--text-primary)]">{row.text}</span>
            <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-[0.05em] text-[var(--text-muted)]">
              {row.source}
            </span>
          </li>
        ))}
      </ul>
      {model.question && (
        <div
          className="mt-2 rounded-[4px] border border-[#4B57DB]/30 bg-[var(--accent-subtle)] p-2"
          role="group"
          aria-label="Question"
        >
          <p className="mb-1.5 text-[11.5px] leading-[16px] text-[var(--text-primary)]">{model.question.prompt}</p>
          <div className="flex flex-wrap gap-1.5">
            {model.question.options.map((option) => (
              <button
                key={option}
                type="button"
                disabled={disabled}
                onClick={() => onAnswer(model.question!.id, option)}
                className="cursor-pointer rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1 text-[11px] font-medium capitalize text-[var(--text-primary)] outline-none transition-colors hover:border-[#4B57DB] hover:bg-[var(--inspector-surface-hover)] focus-visible:ring-2 focus-visible:ring-[#D1E4FC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
