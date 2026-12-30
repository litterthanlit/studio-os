"use client";

import { useAuthToken, useConvexAuth as useTokenProvider } from "@convex-dev/auth/react";
import { ConvexHttpClient } from "convex/browser";
import { useConvex, useConvexAuth, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { OwnerRequestError, ownerRequest } from "./request";
import { Workshop, Status, type Post } from "./Workshop";

function SignIn() {
  // The workshop replaces the initial link with the saved design after a build.
  const next = "/cloud/editor?" + useSearchParams().toString();
  return <Status>
    <h1>Sign in to open Studio</h1>
    <p>Use the account that owns this project.</p>
    <a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in</a>
  </Status>;
}

const current = { user: { query: api.users.current, args: {} } };
const skip = {};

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
  const checking = !!session && session.checked !== token;
  const [failure, setFailure] = useState<{ status: number; message: string }>();
  // Signing in from a second tab can replace the token while the live
  // subscription still reports the previous user. Check the new token itself.
  const { url } = useConvex();
  useEffect(() => {
    if (!session || !token || !checking) return;
    let active = true;
    const client = new ConvexHttpClient(url, { auth: token });
    void client.query(api.users.current, {}).then(account => {
      if (!active) return;
      if (!account) throw new Error("No signed-in account");
      setSession({ openedBy: session.openedBy, checked: token, signedInAs: account._id });
    }).catch(() => {
      // Sync still enforces ownership. Its next result retries the lookup.
      if (active) setFailure(previous => previous ?? { status: 503, message: "Couldn’t check your account. Try again." });
    });
    return () => { active = false; };
  }, [session, token, url, failure, checking]);
  const accountId = session?.signedInAs ?? userId;
  const differentAccount = !!session && !!accountId && session.openedBy !== accountId;
  // Keep the host and its pending changes alive across token rotation.
  const auth = useRef({ token, fetchAccessToken, differentAccount, checking });
  useLayoutEffect(() => { auth.current = { token, fetchAccessToken, differentAccount, checking }; },
    [token, fetchAccessToken, differentAccount, checking]);
  const onOpened = useCallback(() => {
    if (ownerId) setSession({ openedBy: ownerId, checked: auth.current.token });
  }, [ownerId]);
  const post = useCallback<Post>(async (body, signal) => {
    const sent = auth.current.token;
    if (!sent || auth.current.differentAccount) {
      const message = "Sign in with the account that opened this design.";
      // If checking a replacement login failed, let the host retry that
      // lookup without sending the pending edits under the wrong account.
      if (sent && auth.current.checking) setFailure({ status: 403, message });
      throw new Error(message);
    }
    try {
      const data = await ownerRequest(body, sent, signal).catch(async (error: unknown) => {
        if (!(error instanceof OwnerRequestError) || error.status !== 401 || signal?.aborted || auth.current.differentAccount)
          throw error;
        // The first request after sleep can beat the provider's refresh.
        const next = sent === auth.current.token
          ? await auth.current.fetchAccessToken({ forceRefreshToken: true })
          : auth.current.token;
        if (!next || signal?.aborted || auth.current.differentAccount) throw error;
        return ownerRequest(body, next, signal);
      });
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
  }, []);
  if (!session) {
    if (isLoading || (isAuthenticated && user === undefined)) return <Status>
      <h1>Connecting to Studio…</h1>
      <a href="/home">View my projects</a>
    </Status>;
    if (!isAuthenticated || !token || !user || failure?.status === 401) return <SignIn />;
    if (failure || user instanceof Error) return <Status alert>
      <h1>Project unavailable</h1>
      <p>{failure?.message ?? "Couldn’t check your account. Try again."}</p>
      <a href="/home">View my projects</a>
    </Status>;
  }
  const notice = differentAccount ? "account" : !token || failure?.status === 401 ? "signin" :
    failure || user instanceof Error ? "retry" : undefined;
  return <Workshop key={ownerId} ownerId={ownerId!} {...{ query, post, onOpened, notice, checking }} />;
}
