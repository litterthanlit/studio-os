"use client";

import * as React from "react";
import { useConvexAuth } from "convex/react";
import { useAuthActions, type ConvexAuthActionsContext } from "@convex-dev/auth/react";
import { UnifiedCanvasPage } from "@/app/canvas-v1/canvas-client";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import {
  inferEmbedParentOrigin,
  isAllowedEmbedParentOrigin,
  parseEmbedHostMessage,
  postToEmbedHost,
  type CanvasEmbedConfig,
  type EmbedHostKind,
  type EmbedThemeMode,
} from "@/lib/embed/embed-bridge";

type EmbedCanvasShellProps = {
  projectId: string;
  initialFocusItemId?: string | null;
  initialFocusNodeId?: string | null;
  initialFocusDirectionId?: string | null;
  initialDecisionId?: string | null;
  initialHost?: EmbedHostKind | string;
  initialTheme?: EmbedThemeMode | null;
  devAuthBypass?: boolean;
};

type EmbedCanvasShellInnerProps = EmbedCanvasShellProps & {
  convexConfigured: boolean;
  isAuthLoading: boolean;
  isAuthenticated: boolean;
  signIn: ConvexAuthActionsContext["signIn"] | null;
  signOut: ConvexAuthActionsContext["signOut"] | null;
};

export function EmbedCanvasShell(props: EmbedCanvasShellProps) {
  if (!isConvexConfigured()) {
    return (
      <EmbedCanvasShellInner
        {...props}
        convexConfigured={false}
        isAuthLoading={false}
        isAuthenticated={false}
        signIn={null}
        signOut={null}
      />
    );
  }
  return <ConvexBackedEmbedCanvasShell {...props} />;
}

function ConvexBackedEmbedCanvasShell(props: EmbedCanvasShellProps) {
  const { isLoading: isAuthLoading, isAuthenticated } = useConvexAuth();
  const authActions = useAuthActions();

  return (
    <EmbedCanvasShellInner
      {...props}
      convexConfigured={true}
      isAuthLoading={isAuthLoading}
      isAuthenticated={isAuthenticated}
      signIn={authActions?.signIn ?? null}
      signOut={authActions?.signOut ?? null}
    />
  );
}

function EmbedCanvasShellInner({
  projectId,
  initialFocusItemId = null,
  initialFocusNodeId = null,
  initialFocusDirectionId = null,
  initialDecisionId = null,
  initialHost = "vscode",
  initialTheme = null,
  devAuthBypass = false,
  convexConfigured,
  isAuthLoading,
  isAuthenticated,
  signIn,
  signOut,
}: EmbedCanvasShellInnerProps) {
  const [host, setHost] = React.useState<EmbedHostKind | string>(initialHost);
  const [forcedTheme, setForcedTheme] = React.useState<EmbedThemeMode | null>(initialTheme);
  const [focusItemId, setFocusItemId] = React.useState<string | null>(initialFocusItemId);
  const [focusNodeId, setFocusNodeId] = React.useState<string | null>(initialFocusNodeId);
  const [focusDirectionId, setFocusDirectionId] = React.useState<string | null>(
    initialFocusDirectionId,
  );
  const [navigateSeq, setNavigateSeq] = React.useState(0);
  const [parentOrigin, setParentOrigin] = React.useState<string | null>(() => inferEmbedParentOrigin());
  const [pendingTicket, setPendingTicket] = React.useState<string | null>(null);
  const [authStatus, setAuthStatus] = React.useState<"idle" | "signing-in" | "error">("idle");
  const [authError, setAuthError] = React.useState<string | null>(null);
  const [initReceived, setInitReceived] = React.useState(false);
  const [signedOutByHost, setSignedOutByHost] = React.useState(false);

  const consumedTicketsRef = React.useRef<Set<string>>(new Set());
  const mountedRef = React.useRef(true);
  const signOutRef = React.useRef(signOut);
  React.useEffect(() => {
    signOutRef.current = signOut;
  }, [signOut]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (window.parent !== window) {
      const inferred = inferEmbedParentOrigin();
      postToEmbedHost({ type: "studio-os:embed-ready", projectId }, inferred ?? "*");
    }

    const handleMessage = (event: MessageEvent) => {
      if (!isAllowedEmbedParentOrigin(event.origin, undefined, window.location.origin)) {
        return;
      }
      const message = parseEmbedHostMessage(event.data);
      if (!message) return;

      setParentOrigin(event.origin);

      if (message.type === "studio-os:embed-init") {
        setInitReceived(true);
        if (message.hostKind) {
          setHost(message.hostKind);
        }
        if (message.theme) {
          setForcedTheme(message.theme);
        }
        if (message.ticket && !consumedTicketsRef.current.has(message.ticket)) {
          setSignedOutByHost(false);
          setPendingTicket(message.ticket);
        }
        return;
      }

      if (message.type === "studio-os:sign-out") {
        setSignedOutByHost(true);
        setPendingTicket(null);
        setAuthStatus("idle");
        setAuthError(null);
        const ackOrigin = event.origin;
        const doSignOut = signOutRef.current;
        void Promise.resolve()
          .then(() => doSignOut?.())
          .catch(() => {
            // Best-effort revocation; still acknowledge so host can close panel.
          })
          .finally(() => {
            postToEmbedHost({ type: "studio-os:signed-out" }, ackOrigin);
          });
        return;
      }

      if (message.type === "studio-os:theme-change") {
        setForcedTheme(message.theme);
        return;
      }

      if (message.type === "studio-os:navigate") {
        if (message.itemId !== undefined) {
          setFocusItemId(message.itemId);
          setFocusNodeId(message.nodeId ?? null);
        } else if (message.nodeId !== undefined) {
          setFocusNodeId(message.nodeId);
        }
        if (message.directionId !== undefined) {
          setFocusDirectionId(message.directionId);
        }
        setNavigateSeq((seq) => seq + 1);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [projectId]);

  React.useEffect(() => {
    if (!pendingTicket) return;
    if (!convexConfigured || isAuthLoading) return;
    if (!signIn) return;
    if (consumedTicketsRef.current.has(pendingTicket)) {
      return;
    }

    const ticket = pendingTicket;
    consumedTicketsRef.current.add(ticket);

    void Promise.resolve()
      .then(() => {
        if (!mountedRef.current) return null;
        setAuthStatus("signing-in");
        setAuthError(null);
        return signIn("embed-ticket", { ticket });
      })
      .then((result) => {
        if (!mountedRef.current || result === null) return;
        setPendingTicket(null);
        if (result && "signingIn" in result && !result.signingIn) {
          setAuthStatus("error");
          setAuthError("Embed session ticket was rejected or expired.");
          return;
        }
        setAuthStatus("idle");
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) return;
        setPendingTicket(null);
        setAuthStatus("error");
        setAuthError(
          error instanceof Error && error.message
            ? error.message
            : "Could not establish an embedded session.",
        );
      });
  }, [convexConfigured, isAuthLoading, pendingTicket, signIn]);

  const embedConfig = React.useMemo<CanvasEmbedConfig>(
    () => ({
      host,
      forcedTheme,
      hideHomeLink: true,
      hideAgentConnect: true,
      compactBreakpoints: true,
      parentOrigin,
      navigateSeq,
    }),
    [forcedTheme, host, navigateSeq, parentOrigin],
  );

  const missingAuthProvider = Boolean(
    pendingTicket && convexConfigured && !isAuthLoading && !signIn,
  );
  const effectiveAuthStatus = missingAuthProvider ? "error" : authStatus;
  const effectiveAuthError = missingAuthProvider
    ? "Authentication provider is unavailable."
    : authError;

  const isSigningIn = effectiveAuthStatus === "signing-in";
  const canMountCanvas =
    !signedOutByHost &&
    !isSigningIn &&
    !missingAuthProvider &&
    (!convexConfigured ||
      (!isAuthLoading &&
        !pendingTicket &&
        effectiveAuthStatus !== "error" &&
        (isAuthenticated || devAuthBypass)));

  const canvasReadyPostedRef = React.useRef(false);
  React.useEffect(() => {
    if (!canMountCanvas || !initReceived) {
      canvasReadyPostedRef.current = false;
      return;
    }
    if (canvasReadyPostedRef.current) return;
    canvasReadyPostedRef.current = true;
    postToEmbedHost(
      { type: "studio-os:canvas-ready", projectId },
      parentOrigin ?? inferEmbedParentOrigin() ?? "*",
    );
  }, [canMountCanvas, initReceived, parentOrigin, projectId]);

  const lastReportedErrorRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (signedOutByHost || effectiveAuthStatus !== "error") {
      lastReportedErrorRef.current = null;
      return;
    }
    const errText = effectiveAuthError ?? "Embed session unavailable";
    if (lastReportedErrorRef.current === errText) return;
    lastReportedErrorRef.current = errText;
    postToEmbedHost(
      { type: "studio-os:embed-error", error: errText },
      parentOrigin ?? inferEmbedParentOrigin() ?? "*",
    );
  }, [effectiveAuthError, effectiveAuthStatus, parentOrigin, signedOutByHost]);

  if (canMountCanvas) {
    return (
      <UnifiedCanvasPage
        projectId={projectId}
        initialFocusItemId={focusItemId}
        initialFocusNodeId={focusNodeId}
        initialFocusDirectionId={focusDirectionId}
        initialDecisionId={initialDecisionId}
        embedConfig={embedConfig}
      />
    );
  }

  const statusHeading = signedOutByHost
    ? "Signed out of Studio OS"
    : effectiveAuthStatus === "error"
      ? "Embed session unavailable"
      : isSigningIn || (convexConfigured && pendingTicket)
        ? "Authorizing embedded session"
        : initReceived && !isAuthenticated
          ? "Sign-in required"
          : "Connecting Studio OS canvas";

  const statusBody = signedOutByHost
    ? "Your IDE session was signed out. Reopen the canvas from Studio OS to sign back in."
    : effectiveAuthStatus === "error"
      ? effectiveAuthError ||
        "The host embed ticket could not be verified. Reopen the canvas from your IDE."
      : isSigningIn || (convexConfigured && pendingTicket)
        ? "Verifying host session ticket..."
        : initReceived && !isAuthenticated
          ? "No active session or embed ticket was provided by the host."
          : "Waiting for host handshake...";

  return (
    <div
      data-theme={forcedTheme ?? undefined}
      className="editor-shell flex h-full w-full items-center justify-center bg-[var(--canvas-workspace)] px-6 text-[var(--text-primary)]"
    >
      <div className="w-full max-w-[360px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-5">
        <div className="mb-2.5 flex items-center gap-2">
          <span
            className={
              signedOutByHost
                ? "inline-block size-2 rounded-full bg-[var(--text-muted)]"
                : effectiveAuthStatus === "error"
                  ? "inline-block size-2 rounded-full bg-red-500"
                  : "inline-block size-2 animate-pulse rounded-full bg-[#4B57DB]"
            }
            aria-hidden="true"
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
            {String(host)}
          </span>
        </div>
        <h1 className="text-[14px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
          {statusHeading}
        </h1>
        <p className="mt-1.5 text-[12.5px] leading-[1.45] text-[var(--text-muted)]">
          {statusBody}
        </p>
        {!signedOutByHost && effectiveAuthStatus === "error" && (
          <button
            type="button"
            onClick={() => {
              setAuthStatus("idle");
              setAuthError(null);
              postToEmbedHost(
                { type: "studio-os:embed-ready", projectId },
                parentOrigin ?? "*",
              );
            }}
            className="mt-4 inline-flex h-8 cursor-pointer items-center justify-center rounded-[4px] bg-[#4B57DB] px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
          >
            Retry handshake
          </button>
        )}
      </div>
    </div>
  );
}
