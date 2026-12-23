"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { authorizePathForSignIn, buildAuthorizeRedirect, checkAuthorizeRequest } from "@/lib/oauth/authorize";
import { ANTIGRAVITY_OAUTH_REDIRECT_URI, getKnownOAuthClient } from "@/lib/oauth/known-clients";
import { CURSOR_APP_REDIRECT_URI, isAppRedirectUri, redirectUriHost } from "@/lib/oauth/redirect-uri";
import { ALL_PROJECTS, ConsentCard, ConsentMessage, type ConsentProject } from "./ConsentCard";

function isLoopbackRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export default function OAuthAuthorizePage() {
  return (
    <React.Suspense>
      {isConvexConfigured() ? (
        <AuthorizeContent />
      ) : (
        <ConsentMessage title="Sign-in is not configured" body="This Studio OS deployment has no Convex backend, so agents cannot sign in here." />
      )}
    </React.Suspense>
  );
}

function AuthorizeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientId = searchParams.get("client_id") ?? "";
  const { isLoading: signInLoading, isAuthenticated } = useConvexAuth();
  const currentUser = useQuery(api.users.current, {});
  const client = useQuery(api.oauth.getClient, clientId ? { clientId } : "skip");
  const projects = useQuery(api.projects.listMine, currentUser ? {} : "skip");
  const approve = useMutation(api.oauth.approve);

  const [chosenProjectId, setChosenProjectId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Set once an app address has been opened. A web redirect leaves the page, so it never needs this.
  const [handedOver, setHandedOver] = React.useState<"allowed" | "denied" | null>(null);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const check = React.useMemo(
    () => (client === undefined && clientId ? null : checkAuthorizeRequest(searchParams, client ?? null, origin)),
    [client, clientId, searchParams, origin],
  );

  const sortedProjects: ConsentProject[] = React.useMemo(
    () =>
      [...((projects ?? []) as Array<{ _id: string; name: string; updatedAt?: number }>)]
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .map((project) => ({ _id: project._id, name: project.name })),
    [projects],
  );
  const projectId = chosenProjectId ?? sortedProjects[0]?._id ?? ALL_PROJECTS;

  React.useEffect(() => {
    if (check?.kind === "redirect-error") {
      window.location.replace(
        buildAuthorizeRedirect(check.redirectUri, {
          error: check.error,
          error_description: check.description,
          state: check.state,
          iss: origin,
        }),
      );
    }
  }, [check, origin]);

  React.useEffect(() => {
    // Until the saved sign-in has loaded, currentUser is null for someone who is signed in too.
    if (check?.kind === "ok" && !signInLoading && !isAuthenticated) {
      router.replace(`/auth/login?next=${encodeURIComponent(authorizePathForSignIn(searchParams))}`);
    }
  }, [check, signInLoading, isAuthenticated, router, searchParams]);

  const request = check?.kind === "ok" ? check.request : null;

  const handleDeny = React.useCallback(() => {
    if (!request) return;
    window.location.assign(
      buildAuthorizeRedirect(request.redirectUri, { error: "access_denied", state: request.state, iss: origin }),
    );
    if (isAppRedirectUri(request.redirectUri)) setHandedOver("denied");
  }, [request, origin]);

  async function handleAllow() {
    if (!request || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { code } = await approve({
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        projectId: projectId ? (projectId as Id<"projects">) : undefined,
        resource: request.resource,
      });
      window.location.assign(buildAuthorizeRedirect(request.redirectUri, { code, state: request.state, iss: origin }));
      if (isAppRedirectUri(request.redirectUri)) setHandedOver("allowed");
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      setError(
        message.includes("PROJECT_")
          ? "You cannot connect that project. Pick another one."
          : "Could not approve the connection. Try again.",
      );
      setBusy(false);
    }
  }

  const clientName = client?.clientName ?? "An app";
  // The code works once, and using it twice ends the connection. So there is no link to open the app again,
  // and nothing here claims that the app took it.
  if (handedOver === "allowed") {
    return (
      <ConsentMessage
        announce
        title={`Go back to ${clientName}`}
        body={`You allowed access. You can close this tab. If ${clientName} did not connect, start again from there.`}
      />
    );
  }
  if (handedOver === "denied") {
    return <ConsentMessage announce title="Nothing was connected" body="You can close this tab." />;
  }
  if (check?.kind === "redirect-error" && isAppRedirectUri(check.redirectUri)) {
    return <ConsentMessage announce title="This connection cannot continue" body={`Nothing was connected. Start again from ${clientName}.`} />;
  }
  if (check?.kind === "show-error") {
    return <ConsentMessage title="This connection cannot continue" body={check.message} />;
  }
  if (!request || currentUser === undefined || currentUser === null || projects === undefined) {
    return <ConsentMessage title="Checking the connection" body="One moment." />;
  }

  return (
    <ConsentCard
      clientName={clientName}
      redirectHost={redirectUriHost(request.redirectUri)}
      cursorApp={request.redirectUri === CURSOR_APP_REDIRECT_URI}
      verified={
        Boolean(getKnownOAuthClient(request.clientId)) ||
        request.redirectUri === ANTIGRAVITY_OAUTH_REDIRECT_URI ||
        isLoopbackRedirectUri(request.redirectUri)
      }
      accountLabel={currentUser.email ?? currentUser.name ?? undefined}
      projects={sortedProjects}
      projectId={projectId}
      onProjectChange={setChosenProjectId}
      onAllow={() => void handleAllow()}
      onDeny={handleDeny}
      busy={busy}
      error={error}
    />
  );
}
