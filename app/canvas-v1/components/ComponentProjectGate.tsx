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
      <aside role="alert" className="fixed top-14 right-4 z-40 rounded-panel bg-white p-4 text-sm text-neutral-800 shadow-lg">
        This component is unavailable in this project.{" "}
        <button type="button" className="underline" onClick={this.props.onClose}>Close</button>
      </aside>
    );
  }
}

function Status({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="fixed top-14 right-4 z-40 rounded-panel bg-white p-4 text-sm text-neutral-800 shadow-lg">
      {children}
    </p>
  );
}

export function ComponentProjectGate(props: ProjectGateProps) {
  if (!isConvexConfigured()) return <Status>Cloud component sessions are unavailable.</Status>;
  return <AuthenticatedProject {...props} />;
}

function AuthenticatedProject({ projectId, loginDecisionId, children }: ProjectGateProps) {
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

  if (isLoading || lookup.isLoading) return <Status>Checking project access…</Status>;
  if (!isAuthenticated) return <Status>Sign in to resume this component.</Status>;
  if (!lookup.projectId) return <Status>Project unavailable for this account.</Status>;
  return children(lookup.projectId);
}
