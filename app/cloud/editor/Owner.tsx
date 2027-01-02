"use client";

import { useAuthToken, useConvexAuth as useTokenProvider } from "@convex-dev/auth/react";
import { ConvexHttpClient } from "convex/browser";
import { useConvex, useConvexAuth, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { watchProjectRemoval } from "@/lib/project-deletion";
import { SESSION_CLEARED_KEY } from "@/lib/project-store";
import { ACCOUNT_WAIT, accountCheck, accountIssue, OwnerRequestError, ownerRequest } from "./request";
import { canvasPath, opensPage, visitIn } from "./visit";
import { Opening } from "./Opening";
import { Workshop, Status, type Post } from "./Workshop";

function Back({ query }: { query: string }) {
  const visit = visitIn(new URLSearchParams(query));
  return visit.canvas ? <a href={canvasPath(visit)}>Back to canvas</a> : <a href="/home">View my projects</a>;
}

function Connecting({ query, issue }: { query: string; issue?: string }) {
  const [expired, expire] = useState(false);
  useEffect(() => {
    if (issue) return;
    const timer = setTimeout(() => expire(true), ACCOUNT_WAIT);
    return () => clearTimeout(timer);
  }, [issue]);
  if (issue || expired) return <Status alert>
    <h1>Project unavailable</h1>
    <p>{issue ?? accountIssue}</p>
    <button onClick={() => location.reload()}>Try again</button>
    <Back query={query} />
  </Status>;
  // A page on its way looks the same from the press until it draws, whatever Studio is waiting for.
  return opensPage(new URLSearchParams(query)) ? <Opening query={query} /> : <Status>
    <h1>Connecting to Studio…</h1>
    <Back query={query} />
  </Status>;
}

function SignIn({ query }: { query: string }) {
  // The workshop replaces the initial link with the saved design after a build.
  const next = "/cloud/editor?" + useSearchParams().toString();
  return <Status>
    <h1>Sign in to open Studio</h1>
    <p>Use the account that owns this project.</p>
    <a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in</a>
    <Back query={query} />
  </Status>;
}

const current = { user: { query: api.users.current, args: {} } };
const skip = {};

/** Every login names its account. The server still checks it on each request. */
function accountIn(token: string): string | undefined {
  try { return JSON.parse(atob(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"))).sub.split("|")[0]; }
  catch { return undefined; }
}

function accountFor(url: string, token: string, caller?: AbortSignal) {
  return accountCheck(async signal => {
    const client = new ConvexHttpClient(url, {
      auth: token, fetch: (input, init) => fetch(input, { ...init, signal }),
    });
    return (await client.query(api.users.current, {}))?._id;
  }, caller);
}

export function Owner({ query }: { query: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { fetchAccessToken } = useTokenProvider();
  const token = useAuthToken();
  // useQueries returns a failed account lookup as a value instead of throwing
  // through the route error boundary and tearing down a live editor.
  const user: FunctionReturnType<typeof api.users.current> | Error | undefined =
    useQueries(isAuthenticated ? current : skip).user;
  const userId = user instanceof Error ? undefined : user?._id;
  // The key for this tab's draft stays with the opener. A later sign-in
  // changes only who is looking at it, never which backup we read or write.
  const [session, setSession] = useState<{ openedBy: string; checked: typeof token; signedInAs?: string }>();
  const ownerId = session?.openedBy ?? userId;
  const projectId = visitIn(new URLSearchParams(query)).projectId;
  const [removed, setRemoved] = useState<{ ownerId: string; projectId: string }>();
  useEffect(() => {
    if (ownerId && projectId) return watchProjectRemoval(ownerId, projectId, () => setRemoved({ ownerId, projectId }));
  }, [ownerId, projectId]);
  // An intentional sign-out must hide the draft even before the provider
  // clears its token. A temporary expiry alone leaves offline work visible.
  const [signedOut, setSignedOut] = useState<{ token: typeof token }>();
  // A login renews about once an hour, and whenever another Studio tab opens.
  // Hiding the editor for that would take the field from under someone typing.
  const sameOwner = !!session && !!token && !signedOut && accountIn(token) === session.openedBy;
  const checking = !!session && !!token && !sameOwner && (signedOut ? signedOut.token !== token : session.checked !== token);
  const [unconfirmed, setUnconfirmed] = useState<string>();
  const stopped = checking && unconfirmed === token;
  const [failure, setFailure] = useState<{ status: number; message: string }>();
  // Signing in from a second tab can replace the token while the live
  // subscription still reports the previous user. Check the new token itself.
  const { url } = useConvex();
  const verification = useRef<{ token: string; account: Promise<string | undefined> } | null>(null);
  useLayoutEffect(() => {
    if (!session || !token || !checking || stopped) return;
    const controller = new AbortController();
    const account = accountFor(url, token, controller.signal).catch(() => undefined);
    verification.current = { token, account };
    void account.then(signedInAs => {
      if (controller.signal.aborted) return;
      if (!signedInAs) return setUnconfirmed(token);
      setUnconfirmed(undefined);
      setSignedOut(undefined);
      setSession({ openedBy: session.openedBy, checked: token, signedInAs });
    });
    return () => {
      controller.abort();
      verification.current = null;
    };
  }, [session, token, url, checking, stopped]);
  const accountId = sameOwner ? session.openedBy : session?.signedInAs ?? userId;
  const differentAccount = !!signedOut || (!!session && !!accountId && session.openedBy !== accountId);
  // Keep the host and its pending changes alive across token rotation.
  const auth = useRef({ token, fetchAccessToken, differentAccount, checking, ownerId });
  useLayoutEffect(() => { auth.current = { token, fetchAccessToken, differentAccount, checking, ownerId }; },
    [token, fetchAccessToken, differentAccount, checking, ownerId]);
  const lockDraft = useCallback(() => {
    auth.current.differentAccount = true;
    setSignedOut({ token: auth.current.token });
  }, []);
  // The parent can see a change of account first, even when storage events
  // aren't available. Stop writes before acknowledging the lock.
  useLayoutEffect(() => {
    if (!session) return;
    const lock = (event: Event) => {
      lockDraft();
      event.preventDefault();
    };
    const verify = (event: Event) => {
      const { token, differentAccount, checking } = auth.current;
      if (token && !differentAccount && !checking) event.preventDefault();
    };
    document.addEventListener("studio:lock-draft", lock);
    document.addEventListener("studio:check-owner", verify);
    return () => {
      document.removeEventListener("studio:lock-draft", lock);
      document.removeEventListener("studio:check-owner", verify);
    };
  }, [session, lockDraft]);
  useLayoutEffect(() => {
    let marker: string | null;
    try { marker = localStorage.getItem(SESSION_CLEARED_KEY); }
    catch { return; }
    const check = () => {
      let next: string | null;
      try { next = localStorage.getItem(SESSION_CLEARED_KEY); }
      catch { return; }
      if (next === marker) return;
      marker = next;
      lockDraft();
    };
    const changed = (event: StorageEvent) => {
      if (event.key === SESSION_CLEARED_KEY || event.key === null) check();
    };
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [lockDraft]);
  const openedWith = useRef<string | null>(null);
  const onOpened = useCallback(() => {
    if (ownerId) setSession({ openedBy: ownerId, checked: openedWith.current ?? auth.current.token });
  }, [ownerId]);
  const post = useCallback<Post>(async (body, signal) => {
    const { token: sent, ownerId: owner } = auth.current;
    if (!sent || !owner || auth.current.differentAccount) throw new OwnerRequestError(401, "Sign in with the account that opened this design.");
    if (auth.current.checking) {
      // A reopened design asks where its edits appear while the provider can
      // still be rotating credentials. Share the bounded identity check for
      // that read only. Never queue a write across an account change.
      const pending = verification.current;
      if (body.action !== "reach" || pending?.token !== sent) throw new OwnerRequestError(503, accountIssue);
      const verified = await pending.account;
      signal?.throwIfAborted();
      if (!verified) throw new OwnerRequestError(503, accountIssue);
      if (verified !== owner || auth.current.ownerId !== owner || auth.current.token !== sent || auth.current.differentAccount)
        throw new OwnerRequestError(401, "Sign in with the account that opened this design.");
    }
    let used = sent;
    try {
      const data = await ownerRequest(body, sent, signal).catch(async (error: unknown) => {
        if (!(error instanceof OwnerRequestError) || error.status !== 401 || signal?.aborted || auth.current.differentAccount)
          throw error;
        // The first request after sleep can beat the provider's refresh.
        const next = sent === auth.current.token
          ? await accountCheck(() => auth.current.fetchAccessToken({ forceRefreshToken: true }), signal)
          : auth.current.token;
        if (!next || signal?.aborted || auth.current.differentAccount) throw error;
        // A refresh can pick up a login from another tab, even before
        // React has rendered the new token. Never send edits to find out.
        if (next !== sent && await accountFor(url, next, signal) !== owner) throw error;
        if (signal?.aborted || auth.current.ownerId !== owner || auth.current.differentAccount ||
            (auth.current.token !== sent && auth.current.token !== next))
          throw error;
        used = next;
        return ownerRequest(body, next, signal);
      });
      if (body.action === "page" || body.action === "build") openedWith.current = used;
      if (body.action === "sync") setFailure(undefined);
      return data;
    } catch (error) {
      // A repository 403 belongs to the catalog, build or Keep that requested
      // GitHub. The independent storage calls check project access themselves.
      const storage = body.action === "recent" || body.action === "page" || body.action === "sync";
      if (!signal?.aborted && error instanceof OwnerRequestError && (error.status === 401 || (error.status === 403 && storage)))
        setFailure(error);
      throw error;
    }
  }, [url]);
  if (removed && removed.ownerId === ownerId && removed.projectId === projectId) return <Status alert>
    <h1>This project was deleted</h1>
    <a href="/home">View my projects</a>
  </Status>;
  if (!session) {
    if (signedOut) return <SignIn query={query} />;
    if (isLoading || (isAuthenticated && user === undefined)) return <Connecting query={query} />;
    if (!isAuthenticated || !token || !user || failure?.status === 401) return <SignIn query={query} />;
    if (failure || user instanceof Error) return <Connecting query={query} issue={failure?.message ?? accountIssue} />;
  }
  const notice = differentAccount ? "account" : !token || failure?.status === 401 ? "signin" :
    failure || user instanceof Error ? "retry" : undefined;
  return <>
    <div hidden={checking || differentAccount}>
      <Workshop key={ownerId} ownerId={ownerId!} {...{ query, post, onOpened, notice, checking }} />
    </div>
    {!checking && differentAccount && <Status alert>
      <h1>Sign in to return to this design</h1>
      <p>Use the account that opened this design.</p>
      <p>Keep this tab open to recover pending edits.</p>
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">Sign in</a>
      <Back query={query} />
    </Status>}
    {checking && (stopped ? <Status alert>
      <h1>Studio couldn’t check your account</h1>
      <p>Keep this tab open. Check your connection and try again, or sign in with the account that opened this design.</p>
      <button onClick={() => setUnconfirmed(undefined)}>Try again</button>
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer">Sign in</a>
    </Status> : <Status>Checking your account…</Status>)}
  </>;
}
