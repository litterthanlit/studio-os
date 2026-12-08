"use client";

import type { FormEvent, ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Check, X } from "lucide-react";

type WaitlistContextValue = { openWaitlist: () => void };

const WaitlistContext = createContext<WaitlistContextValue | null>(null);

export function useWaitlist() {
  const ctx = useContext(WaitlistContext);
  if (!ctx) throw new Error("useWaitlist must be used inside <WaitlistProvider>");
  return ctx;
}

type SubmitState = "idle" | "loading" | "success" | "error";

export function WaitlistProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const openWaitlist = useCallback(() => setOpen(true), []);

  return (
    <WaitlistContext.Provider value={{ openWaitlist }}>
      {children}
      <WaitlistDialog open={open} onClose={() => setOpen(false)} />
    </WaitlistContext.Provider>
  );
}

function WaitlistDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mounted, setMounted] = useState(false);
  const [email, setEmail] = useState("");
  const [state, setState] = useState<SubmitState>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const errorId = useId();

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreFocusRef.current?.focus();
    };
  }, [open, onClose]);

  // Reset a finished submission so reopening shows a fresh form.
  useEffect(() => {
    if (open || state !== "success") return;
    setEmail("");
    setState("idle");
    setAlreadyRegistered(false);
  }, [open, state]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || state === "loading") return;
    setState("loading");
    setErrorMsg("");

    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          res.status === 429
            ? "Too many attempts — please try again later."
            : (data.error as string | undefined) ?? "Something went wrong. Please try again."
        );
      }
      setAlreadyRegistered(Boolean(data.alreadyRegistered));
      setState("success");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setState("error");
    }
  }

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="waitlist"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 backdrop-blur-[2px] px-4"
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descId}
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative w-full max-w-[420px] rounded-[20px] bg-[var(--ed-panel)] p-6 text-[var(--ed-text)] shadow-[var(--ed-shadow-panel)] md:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="absolute right-3 top-3 rounded-[6px] p-1.5 text-[var(--ed-icon)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
            >
              <X size={16} strokeWidth={1.5} />
            </button>

            {state === "success" ? (
              <div className="flex flex-col items-start" aria-live="polite">
                <span className="mb-5 inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--ed-accent-tint)] text-[#4B57DB]">
                  <Check size={16} strokeWidth={1.5} />
                </span>
                <h2 id={titleId} className="mb-2 text-[20px] font-semibold tracking-[-0.01em]">
                  {alreadyRegistered ? "You’re already on the list." : "You’re on the list."}
                </h2>
                <p id={descId} className="mb-6 text-[14px] leading-relaxed text-[var(--ed-text-muted)]">
                  {alreadyRegistered
                    ? "We already have your email — we’ll reach out when your spot is ready."
                    : "Check your inbox for a confirmation. We’ll reach out personally when your spot is ready."}
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-[8px] bg-[var(--ed-ink)] px-5 py-2.5 text-[14px] font-medium text-[var(--ed-ink-text)] transition-opacity hover:opacity-85"
                >
                  Done
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} noValidate>
                <p className="mb-3 text-[12px] text-[var(--ed-text-muted)]">Early access</p>
                <h2 id={titleId} className="mb-2 text-[20px] font-semibold tracking-[-0.01em]">
                  Join the Studio OS waitlist
                </h2>
                <p id={descId} className="mb-6 text-[14px] leading-relaxed text-[var(--ed-text-muted)]">
                  We’re onboarding designers in small batches. Leave your email and we’ll send an invite.
                </p>
                <label htmlFor="waitlist-email" className="mb-1.5 block text-[13px] font-medium">
                  Email
                </label>
                <input
                  ref={inputRef}
                  id="waitlist-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  required
                  placeholder="you@studio.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (state === "error") setState("idle");
                  }}
                  aria-invalid={state === "error"}
                  aria-describedby={state === "error" ? errorId : undefined}
                  className="mb-3 w-full rounded-[8px] border border-[var(--ed-chip-border)] bg-[var(--ed-field)] px-3 py-2.5 text-[14px] outline-none transition-shadow placeholder:text-[var(--ed-text-disabled)] focus:border-[#4B57DB] focus:ring-2 focus:ring-[var(--ed-focus-ring)]"
                />
                {state === "error" && (
                  <p id={errorId} role="alert" className="mb-3 text-[13px] text-red-500">
                    {errorMsg}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={state === "loading" || !email.trim()}
                  className="w-full rounded-[8px] bg-[var(--ed-ink)] py-2.5 text-[14px] font-medium text-[var(--ed-ink-text)] transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {state === "loading" ? "Joining…" : "Join waitlist"}
                </button>
              </form>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
