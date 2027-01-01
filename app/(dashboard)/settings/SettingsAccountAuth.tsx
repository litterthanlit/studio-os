"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useConvexAuth, useQuery } from "convex/react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { clearUserSessionStorage } from "@/lib/project-store";

function getUserInitials(name?: string | null, email?: string | null): string {
  const source = (name ?? "").trim();
  if (source) {
    const parts = source.split(/\s+/);
    if (parts.length >= 2) {
      return parts.slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
    }
    return Array.from(source).slice(0, 2).join("").toUpperCase();
  }
  const emailPrefix = (email ?? "").split("@")[0]?.trim() ?? "";
  if (emailPrefix) {
    return Array.from(emailPrefix).slice(0, 2).join("").toUpperCase();
  }
  return "U";
}

export function SettingsAccountAuth() {
  if (!isConvexConfigured()) {
    return (
      <p className="text-[13px] text-text-secondary">
        Cloud auth is not configured on this deployment. Set{" "}
        <code className="font-mono text-[11.5px] text-text-primary">NEXT_PUBLIC_CONVEX_URL</code>{" "}
        and Convex Auth environment variables.
      </p>
    );
  }
  return <SettingsAccountAuthInner />;
}

function SettingsAccountAuthInner() {
  const { signOut } = useAuthActions();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const currentUser = useQuery(api.users.current, {});
  const ownerId = currentUser?._id;
  const pending = useRef<{ ownerId: string } | null>(null);

  // The signed-out view can appear before the provider finishes. After
  // leaving Settings this tab can no longer vouch for the current account.
  useLayoutEffect(() => () => { pending.current = null; }, []);
  useLayoutEffect(() => {
    if (ownerId && pending.current?.ownerId !== ownerId) pending.current = null;
  }, [ownerId]);

  if (isLoading || (isAuthenticated && currentUser === undefined)) {
    return (
      <div role="status">
        <span className="sr-only">Checking sign-in…</span>
        <div aria-hidden="true" className="flex items-center gap-3">
          <div className="size-8 animate-pulse rounded-full bg-surface-hover" />
          <div className="space-y-1.5">
            <div className="h-3.5 w-28 animate-pulse rounded-[2px] bg-surface-hover" />
            <div className="h-2.5 w-40 animate-pulse rounded-[2px] bg-surface-hover" />
          </div>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-text-primary">Not signed in</div>
          <p className="mt-0.5 text-[12px] text-text-muted">
            Sign in to sync projects, connect GitHub repositories, and mint agent tokens.
          </p>
        </div>
        <a
          href="/auth/login?next=/settings"
          className="inline-flex shrink-0 items-center rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
        >
          Sign in
        </a>
      </div>
    );
  }

  const initials = getUserInitials(currentUser.name, currentUser.email);
  const name = currentUser.name?.trim();
  const primaryLabel = name || "Signed in";
  const secondaryLabel = currentUser.email?.trim() || (name ? null : currentUser._id);

  const eraseAndSignOut = async () => {
    // Clear private copies before another account can open them. A second
    // pass catches writes from this session while the provider was pending.
    const marker = clearUserSessionStorage();
    const attempt = { ownerId: currentUser._id };
    pending.current = attempt;
    let problem = "";
    try {
      await signOut();
    } catch {
      problem = "Studio cleared the browser copies but couldn’t confirm sign-out. Check your connection and try again before leaving this device.";
    }
    if (pending.current !== attempt) return "";
    pending.current = null;
    const cleared = clearUserSessionStorage(marker);
    return cleared ? problem : "";
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <div
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-accent/25 bg-accent-subtle font-medium text-[11.5px] text-accent select-none"
        >
          {initials}
        </div>
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium text-text-primary">
            {primaryLabel}
          </div>
          {secondaryLabel ? (
            <p className="truncate font-mono text-[11px] text-text-muted">
              {secondaryLabel}
            </p>
          ) : null}
        </div>
      </div>
      <SignOut key={currentUser._id} onConfirm={eraseAndSignOut} />
    </div>
  );
}

const RECOVER_ONLINE_EDITS = "To recover online project edits waiting to sync, sign back in with the same account in this browser.";

function SignOut({ onConfirm }: { onConfirm: () => Promise<string> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const warning = useId();
  const title = useId();
  const description = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function confirmSignOut() {
    if (busy) return;
    dialog.current?.close();
    setBusy(true);
    setProblem("");
    try {
      setProblem(await onConfirm());
    } catch {
      setProblem("Studio couldn’t clear all browser copies for sign-out. Allow site data and try again before leaving this device.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-describedby={warning}
        disabled={busy} onClick={() => dialog.current?.showModal()}
        className="shell-focus min-h-11 shrink-0 rounded-panel bg-shell-input px-3 text-[13px] text-shell-text hover:underline">
        {busy ? "Signing out…" : "Sign out"}
      </button>
      <p id={warning} className="w-full text-[13px] text-shell-text-secondary">
        Signing out permanently erases browser-only canvas drafts, including starter canvas edits. {RECOVER_ONLINE_EDITS}
      </p>
      {problem && <p role="alert" className="w-full text-[13px] text-error">{problem}</p>}
      <dialog ref={dialog} aria-labelledby={title} aria-describedby={description}
        className="m-auto w-[min(400px,calc(100%-32px))] rounded-sheet bg-shell-surface p-6 text-[14px] text-shell-text shadow-shell-panel backdrop:bg-black/40">
        <h2 id={title} className="text-[20px] font-medium">Sign out and erase canvas drafts?</h2>
        <p id={description} className="mt-3 leading-relaxed">
          Studio immediately erases browser-only projects and canvas drafts, including starter canvas
          edits, even if sign-out fails. Projects saved to your account stay there. {RECOVER_ONLINE_EDITS}
        </p>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button type="button" className="shell-focus min-h-11 rounded-panel px-3 hover:bg-shell-hover"
            onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="button" className="shell-button-primary min-h-11 px-4"
            onClick={() => void confirmSignOut()}>Erase and sign out</button>
        </div>
      </dialog>
    </>
  );
}
