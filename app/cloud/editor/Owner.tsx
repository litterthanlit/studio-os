"use client";

import { useAuthToken, useConvexAuth as useTokenProvider } from "@convex-dev/auth/react";
import { ConvexHttpClient } from "convex/browser";
import { useConvex, useConvexAuth, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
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
  const [openedBy, setOpenedBy] = useState<string>();
  const ownerId = openedBy ?? userId;
  const onOpened = useCallback(() => setOpenedBy(ownerId), [ownerId]);
  const [failure, setFailure] = useState<{ status: number; message: string }>();
  // Signing in from a second tab can replace the token while the live
  // subscription still reports the previous user. Check the new token itself.
  const { url } = useConvex();
  const checked = useRef(token);
  const [signedInAs, setSignedInAs] = useState<string>();
  useEffect(() => {
    if (!openedBy || !token) { checked.current = token; return; }
    if (token === checked.current) return;
    let active = true;
    const client = new ConvexHttpClient(url, { auth: token });
    void client.query(api.users.current, {}).then(account => {
      if (!active || !account) return;
      checked.current = token;
      setSignedInAs(account._id);
    }).catch(() => {
      // Sync still enforces ownership. Another refusal retries this lookup.
    });
    return () => { active = false; };
  }, [openedBy, token, url, failure]);
  const accountId = signedInAs ?? userId;
  const differentAccount = !!openedBy && !!accountId && openedBy !== accountId;
  // Keep the host and its pending changes alive across token rotation.
  const auth = useRef({ token, fetchAccessToken, differentAccount });
  useLayoutEffect(() => { auth.current = { token, fetchAccessToken, differentAccount }; },
    [token, fetchAccessToken, differentAccount]);
  const post = useCallback<Post>(async (body, signal) => {
    const send = (bearer: string) => fetch("/api/cloud/editor", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + bearer },
      body: JSON.stringify(body),
    });
    const sent = auth.current.token;
    if (!sent || auth.current.differentAccount) {
      const message = "Sign in with the account that opened this design.";
      // If checking a replacement login failed, let the host retry that
      // lookup without sending the pending edits under the wrong account.
      if (sent && sent !== checked.current) setFailure({ status: 403, message });
      throw new Error(message);
    }
    let response = await send(sent);
    if (response.status === 401 && !signal?.aborted && !auth.current.differentAccount) {
      // The first request after sleep can beat the provider's refresh.
      const next = sent === auth.current.token
        ? await auth.current.fetchAccessToken({ forceRefreshToken: true })
        : auth.current.token;
      if (next && !auth.current.differentAccount) response = await send(next);
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const message = data?.error ?? "Studio couldn’t reach the workspace. Try again.";
      // A repository 403 belongs to the catalog, build or Keep that requested
      // GitHub. The independent storage calls check project access themselves.
      const storage = body.action === "recent" || body.action === "page" || body.action === "sync";
      if (!signal?.aborted && (response.status === 401 || (response.status === 403 && storage)))
        setFailure({ status: response.status, message });
      throw new Error(message);
    }
    if (body.action === "sync") setFailure(undefined);
    return data;
  }, []);
  if (!openedBy) {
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
  return <Workshop key={ownerId} {...{ query, post, onOpened, notice }} />;
}
