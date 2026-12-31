"use client";

import { useState } from "react";

export function CopyText({ text, label = "Copy message", className, onCopied }: {
  text: string; label?: string; className: string; onCopied?: () => void;
}) {
  const [copied, setCopied] = useState<string>();
  const [failed, setFailed] = useState<string>();
  if (failed === text) {
    return (
      <label className="block w-full text-xs">Your browser didn’t copy it. Select and copy it here.
        <textarea readOnly autoFocus rows={4} value={text} onFocus={(e) => e.currentTarget.select()}
          className="mt-1 block w-full min-w-64 rounded-[4px] bg-[var(--ed-group)] px-2.5 py-2 text-[13px] placeholder:text-[var(--ed-text-muted)] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]" />
      </label>
    );
  }
  return (
    <button type="button" className={className} onClick={() =>
      void navigator.clipboard.writeText(text).then(() => { setCopied(text); onCopied?.(); }, () => setFailed(text))}>
      <span aria-live="polite">{copied === text ? "Copied" : label}</span>
    </button>
  );
}
