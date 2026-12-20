"use client";

import { Component, useEffect, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import { useRouter } from "next/navigation";
import { useConvexProjectIdStatus } from "@/lib/canvas/use-convex-project-id";
import { isConvexConfigured } from "@/lib/convex/is-configured";

type ProjectGateProps = {
  projectId: string;
  // Only top-level browser links should start a new login. Embeds use tickets.
  loginDecisionId?: string;
  onClose?: () => void;
  children: (canonicalProjectId: string) => ReactNode;
};

// Convex throws for invalid, unavailable or cross-project decisions. Keep the
// rest of an open canvas usable without exposing the underlying server error.
export class ComponentSessionBoundary extends Component<{
  children: ReactNode;
  target: string;
  onClose: () => void;
}> {
  state = { failed: false, target: this.props.target };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: { target: string }, state: { target: string }) {
    return state.target !== props.target ? { failed: false, target: props.target } : null;
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Status onClose={this.props.onClose} error>
        This component is unavailable in this project.
      </Status>
    );
  }
}

function Status({ children, onClose, error }: {
  children: ReactNode;
  onClose?: () => void;
  error?: boolean;
}) {
  const actionClass = "editor-ink-button inline-flex h-8 shrink-0 cursor-pointer items-center px-3 text-[13px]";
  const message = <p role={error ? "alert" : "status"}>{children}</p>;
  if (onClose) {
    return (
      <aside className="editor-panel absolute top-[var(--rail-top,68px)] right-3 z-40 flex w-[340px] max-w-[calc(100%-24px)] items-center gap-3 p-3 text-[13px] text-[var(--ed-text)]">
        {message}
        <button type="button" className={actionClass} onClick={onClose}>Close</button>
      </aside>
    );
  }
  return (
    <div className="grid flex-1 place-items-center overflow-auto bg-[var(--canvas-workspace)] p-4">
      <section className="editor-panel w-full max-w-sm space-y-3 p-5 text-sm text-[var(--ed-text-secondary)]">
        <h1 className="text-base font-medium text-[var(--ed-text)]">Live component</h1>
        {message}
        {error && <a className={actionClass} href="/home">Back to projects</a>}
      </section>
    </div>
  );
}

export function ComponentProjectGate(props: ProjectGateProps) {
  if (!isConvexConfigured()) {
    return <Status onClose={props.onClose} error>Cloud component sessions are unavailable.</Status>;
  }
  return <AuthenticatedProject {...props} />;
}

function AuthenticatedProject({ projectId, loginDecisionId, onClose, children }: ProjectGateProps) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const router = useRouter();
  const lookup = useConvexProjectIdStatus(projectId, !isLoading && isAuthenticated);

  useEffect(() => {
    if (isLoading || isAuthenticated || !loginDecisionId) return;
    // Return directly to the canvas so Convex Auth can consume its OAuth code
    // before any further server redirect. Never forward a ticket, code or next.
    const params = new URLSearchParams({ project: projectId, decision: loginDecisionId });
    const query = new URLSearchParams({ next: `/canvas?${params}` });
    router.replace(`/auth/login?${query}`);
  }, [isLoading, isAuthenticated, loginDecisionId, projectId, router]);

  if (isLoading || lookup.isLoading) return <Status onClose={onClose}>Checking project access…</Status>;
  if (!isAuthenticated) return <Status onClose={onClose}>Sign in to resume this component.</Status>;
  if (!lookup.projectId) return <Status onClose={onClose} error>Project unavailable for this account.</Status>;
  return children(lookup.projectId);
}
