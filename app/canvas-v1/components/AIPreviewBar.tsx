"use client";

import { motion } from "framer-motion";
import { Sparkles } from "lucide-react";

type AIPreviewBarProps = {
  onAccept: () => void;
  onReject: () => void;
  onVary: () => void;
};

export function AIPreviewBar({ onAccept, onReject, onVary }: AIPreviewBarProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.15 }}
      className="mx-3 mt-3 mb-2 rounded-[4px] border border-[#4B57DB]/35 bg-[var(--accent-subtle)] p-3 text-[var(--text-primary)]"
    >
      <div className="mb-2 flex items-center gap-2">
        <Sparkles size={14} className="shrink-0 text-[var(--accent-text)]" strokeWidth={1.5} />
        <span className="text-[12px] font-medium text-[var(--text-primary)]">AI made changes</span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="cursor-pointer rounded-[4px] bg-[#4B57DB] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          onClick={onAccept}
        >
          Accept
        </button>
        <button
          type="button"
          className="cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          onClick={onReject}
        >
          Reject
        </button>
        <button
          type="button"
          className="cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          onClick={onVary}
        >
          Vary
        </button>
      </div>
    </motion.div>
  );
}
