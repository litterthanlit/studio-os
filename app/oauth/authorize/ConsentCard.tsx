"use client";

import * as React from "react";

export type ConsentProject = { _id: string; name: string };

export const ALL_PROJECTS = "";

/** Guard Allow against accidental keypresses right after mount or tab focus. */
const ALLOW_ARMING_MS = 500;
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function ConsentShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg-primary px-4 py-10">
      <div className="w-full max-w-[400px] rounded-[6px] border border-border bg-card-bg p-6">{children}</div>
    </main>
  );
}

export function ConsentMessage({
  title,
  body,
  announce,
  children,
}: {
  title: string;
  body: string;
  /** For a message that replaces what the person was using: takes focus and is read out. */
  announce?: boolean;
  children?: React.ReactNode;
}) {
  const heading = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => {
    if (announce) heading.current?.focus();
  }, [announce]);

  return (
    <ConsentShell>
      <div role={announce ? "status" : undefined}>
        <p className="mono-kicker">Connect an agent</p>
        <h1 ref={heading} tabIndex={announce ? -1 : undefined} className="mt-3 break-words text-[17px] font-medium tracking-[-0.01em] text-text-primary outline-none">
          {title}
        </h1>
        <p className="mt-2 break-words text-[13px] leading-relaxed text-text-secondary">{body}</p>
      </div>
      {children}
    </ConsentShell>
  );
}

/** Shown once the code has gone to an app. Whether the app took it is not known here. */
export function ConsentSentToApp({ clientName, url, expiresInMs }: { clientName: string; url: string; expiresInMs: number }) {
  const [expired, setExpired] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), expiresInMs);
    return () => window.clearTimeout(timer);
  }, [expiresInMs]);

  return (
    <ConsentMessage
      announce
      title={`Go back to ${clientName}`}
      body={
        expired
          ? `This sign-in link has expired. If ${clientName} did not connect, start again from there.`
          : `You allowed access. Finish in ${clientName}, then close this tab.`
      }
    >
      {!expired && (
        <a
          href={url}
          className="mt-5 flex min-h-11 items-center justify-center break-words rounded-[4px] border border-border bg-card-bg px-3 py-2 text-center text-[13px] font-medium text-text-primary transition-colors hover:border-border-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4B57DB]"
        >
          Nothing happened? Open {clientName} again
        </a>
      )}
    </ConsentMessage>
  );
}

export function ConsentCard({
  clientName,
  redirectHost,
  cursorApp,
  verified,
  accountLabel,
  projects,
  projectId,
  onProjectChange,
  onAllow,
  onDeny,
  busy,
  error,
}: {
  clientName: string;
  redirectHost: string;
  /** The redirect is Cursor's own app address, exactly. */
  cursorApp?: boolean;
  verified?: boolean;
  accountLabel?: string;
  projects: ConsentProject[];
  projectId: string;
  onProjectChange: (projectId: string) => void;
  onAllow: () => void;
  onDeny: () => void;
  busy: boolean;
  error?: string | null;
}) {
  const armedAt = React.useRef(0);
  React.useEffect(() => {
    armedAt.current = performance.now() + ALLOW_ARMING_MS;
    const onVisibility = () => {
      if (document.visibilityState === "visible") armedAt.current = performance.now() + ALLOW_ARMING_MS;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onDeny();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onDeny]);

  const selected = projects.find((project) => project._id === projectId);
  const showUnverifiedWarning = !verified && Boolean(redirectHost) && !LOOPBACK_HOST_RE.test(redirectHost);

  return (
    <ConsentShell>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && performance.now() >= armedAt.current) onAllow();
        }}
      >
        <p className="mono-kicker">Connect an agent</p>
        <h1 className="mt-3 break-words text-[17px] font-medium tracking-[-0.01em] text-text-primary">
          {clientName} wants to use Studio OS
        </h1>
        <p className="mt-1.5 break-all text-[12px] text-text-secondary">
          {cursorApp ? "Returns to the Cursor app on this computer" : <>Returns to <span className="font-mono">{redirectHost}</span></>}
        </p>
        {showUnverifiedWarning && (
          <p className="mt-2 rounded-[4px] border border-border bg-bg-primary px-2.5 py-2 text-[12px] leading-relaxed text-text-primary">
            {cursorApp
              ? "Unverified app. Allow only if you just started this from Cursor."
              : "Unverified external app — double-check the return domain before allowing"}
          </p>
        )}

        <label htmlFor="oauth-project" className="mt-5 block text-[12px] font-medium text-text-secondary">
          Project
        </label>
        <select
          id="oauth-project"
          value={projectId}
          onChange={(event) => onProjectChange(event.target.value)}
          disabled={busy}
          className="mt-1.5 w-full rounded-[2px] border border-border bg-bg-input px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
        >
          {projects.map((project) => (
            <option key={project._id} value={project._id}>
              {project.name}
            </option>
          ))}
          <option value={ALL_PROJECTS}>All my projects</option>
        </select>

        <p className="mt-3 text-[12px] leading-relaxed text-text-secondary">
          {selected ? (
            <>This agent can read, edit and generate designs in <span className="text-text-primary">{selected.name}</span> only. Creating or switching projects requires “All my projects”.</>
          ) : (
            <>This agent can create projects and read, edit and generate designs in all your current and future projects.</>
          )}{" "}
          Revoke access anytime in Settings.
        </p>

        {error && <p className="mt-3 text-[12px] text-destructive">{error}</p>}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onDeny}
            disabled={busy}
            className="h-9 flex-1 cursor-pointer rounded-[4px] border border-border bg-card-bg text-[13px] font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary disabled:opacity-50"
          >
            Deny
          </button>
          <button
            type="submit"
            disabled={busy}
            className="h-9 flex-1 cursor-pointer rounded-[4px] bg-button-primary-bg text-[13px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            {busy ? "Allowing…" : "Allow"}
          </button>
        </div>

        {accountLabel && <p className="mt-4 text-[11px] text-text-muted">Signed in as {accountLabel}</p>}
      </form>
    </ConsentShell>
  );
}
