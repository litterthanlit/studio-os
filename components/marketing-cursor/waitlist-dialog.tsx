"use client";

import type { FormEvent, ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Check, X } from "lucide-react";

const WaitlistContext = createContext<(() => void) | null>(null);

export function useOpenWaitlist() {
  const openWaitlist = useContext(WaitlistContext);
  if (!openWaitlist) throw new Error("useOpenWaitlist must be used inside <WaitlistProvider>");
  return openWaitlist;
}

export function WaitlistProvider({ children }: { children: ReactNode }) {
  // Mount the portal on first interaction, then keep it for exit animations.
  const [dialog, setDialog] = useState<"unmounted" | "open" | "closed">("unmounted");
  const openWaitlist = useCallback(() => setDialog("open"), []);
  const closeWaitlist = useCallback(() => setDialog("closed"), []);

  return (
    <WaitlistContext.Provider value={openWaitlist}>
      {children}
      {dialog !== "unmounted" && <WaitlistDialog open={dialog === "open"} onClose={closeWaitlist} />}
    </WaitlistContext.Provider>
  );
}

type SubmitState =
  | { status: "idle" | "loading" }
  | { status: "success"; alreadyRegistered: boolean }
  | { status: "error"; message: string };

const submitError = "Something went wrong. Please try again.";

async function joinWaitlist(email: string, signal: AbortSignal) {
  const response = await fetch("/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
    signal,
  });

  if (response.status === 429) throw new Error("Too many attempts — please try again later.");
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : submitError);
  if (data?.ok !== true || typeof data.alreadyRegistered !== "boolean") {
    throw new Error(submitError);
  }
  return data.alreadyRegistered;
}

function WaitlistDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<SubmitState>({ status: "idle" });
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const pendingRequest = useRef<AbortController | null>(null);
  const titleId = useId();
  const descId = useId();
  const errorId = useId();

  useEffect(() => {
    return () => pendingRequest.current?.abort();
  }, []);

  const close = useCallback(() => {
    pendingRequest.current?.abort();
    pendingRequest.current = null;
    setState({ status: "idle" });
    onClose();
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const previousFocus = document.activeElement;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== "Tab") return;
      // The submit button can be disabled or replaced by Done while open.
      const controls = dialog.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!dialog.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (!dialog.contains(e.target as Node)) (inputRef.current ?? doneRef.current)?.focus();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
      document.body.style.overflow = prevOverflow;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    if (state.status === "success") doneRef.current?.focus();
    const active = document.activeElement;
    if (
      state.status === "loading" &&
      (!dialogRef.current?.contains(active) || active?.matches(":disabled"))
    ) {
      inputRef.current?.focus();
    }
  }, [open, state.status]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || pendingRequest.current) return;
    const request = new AbortController();
    pendingRequest.current = request;
    setState({ status: "loading" });

    try {
      const alreadyRegistered = await joinWaitlist(email, request.signal);
      if (request.signal.aborted) return;
      setEmail("");
      setState({ status: "success", alreadyRegistered });
    } catch (err) {
      if (request.signal.aborted) return;
      setState({ status: "error", message: err instanceof Error ? err.message : submitError });
    } finally {
      if (pendingRequest.current === request) pendingRequest.current = null;
    }
  }

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="waitlist"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#010206]/60 px-4"
          onClick={close}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descId}
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative w-full max-w-[420px] rounded-[6px] border border-[#E5E5E0] bg-white p-6 text-[#1A1A1A] shadow-[0_24px_64px_-16px_rgba(1,2,6,0.45)] md:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="absolute right-3 top-3 rounded-[4px] p-1.5 text-text-muted transition-colors hover:bg-[#F5F5F0] hover:text-[#1A1A1A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]"
            >
              <X size={16} strokeWidth={1.5} />
            </button>

            {state.status === "success" ? (
              <div className="flex flex-col items-start" aria-live="polite">
                <span className="mb-5 inline-flex h-9 w-9 items-center justify-center rounded-[4px] bg-[#EDF1FE] text-[#4B57DB]">
                  <Check size={16} strokeWidth={1.5} />
                </span>
                <h2 id={titleId} className="mb-2 text-[20px] font-semibold tracking-[-0.01em]">
                  {state.alreadyRegistered ? "You’re already on the list." : "You’re on the list."}
                </h2>
                <p id={descId} className="mb-6 text-[14px] leading-relaxed text-[#6B6B6B]">
                  {state.alreadyRegistered
                    ? "We already have your email — we’ll reach out when your spot is ready."
                    : "Check your inbox for a confirmation. We’ll reach out personally when your spot is ready."}
                </p>
                <button
                  ref={doneRef}
                  type="button"
                  onClick={close}
                  className="rounded-[4px] bg-[#4B57DB] px-5 py-2.5 text-[14px] font-medium text-white transition-colors hover:bg-[#3D49C7]"
                >
                  Done
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} noValidate>
                <p className="mb-3 font-mono text-[10px] uppercase tracking-[1px] text-text-muted">Early access</p>
                <h2 id={titleId} className="mb-2 text-[20px] font-semibold tracking-[-0.01em]">
                  Join the Studio OS waitlist
                </h2>
                <p id={descId} className="mb-6 text-[14px] leading-relaxed text-[#6B6B6B]">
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
                  readOnly={state.status === "loading"}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (state.status === "error") setState({ status: "idle" });
                  }}
                  aria-invalid={state.status === "error"}
                  aria-describedby={state.status === "error" ? errorId : undefined}
                  className="mb-3 w-full rounded-[2px] border border-[#E5E5E0] bg-white px-3 py-2.5 text-[14px] outline-none transition-shadow placeholder:text-[#A0A0A0] focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
                />
                {state.status === "error" && (
                  <p id={errorId} role="alert" className="mb-3 text-[13px] text-red-500">
                    {state.message}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={state.status === "loading" || !email.trim()}
                  className="w-full rounded-[4px] bg-[#4B57DB] py-2.5 text-[14px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {state.status === "loading" ? "Joining…" : "Join waitlist"}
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
