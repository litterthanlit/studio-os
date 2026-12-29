"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Workshop, Status } from "./Workshop";

function SignIn() {
  // The workshop replaces the initial link with the saved design after a build.
  const next = "/cloud/editor?" + useSearchParams().toString();
  return <Status>
    <h1>Sign in to open Studio</h1>
    <p>Use the account that owns this project.</p>
    <a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in</a>
  </Status>;
}

export function Owner({ query }: { query: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const token = useAuthToken();
  const user = useQuery(api.users.current, isAuthenticated ? {} : "skip");
  if (isLoading || (isAuthenticated && user === undefined)) return <Status>
    <h1>Connecting to Studio…</h1>
    <a href="/home">View my projects</a>
  </Status>;
  if (!isAuthenticated || !token || !user) return <SignIn />;
  return <SignedIn key={JSON.stringify([user._id, query])} query={query} token={token} />;
}

function SignedIn({ query, token }: { query: string; token: string }) {
  const [failure, setFailure] = useState<{ status: number; message: string }>();
  // A token refresh should not restart the frame or lose an in-flight edit.
  const auth = useRef(token);
  useLayoutEffect(() => { auth.current = token; }, [token]);
  const post = useCallback(async (body: object, signal?: AbortSignal) => {
    const send = () => fetch("/api/cloud/editor", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.current },
      body: JSON.stringify(body),
    });
    const sent = auth.current;
    let response = await send();
    if (response.status === 401 && sent !== auth.current) response = await send();
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const message = data?.error ?? "Studio couldn’t reach the workspace. Try again.";
      if (!signal?.aborted && (response.status === 401 || response.status === 403))
        setFailure({ status: response.status, message });
      throw new Error(message);
    }
    return data;
  }, []);
  if (failure?.status === 401) return <SignIn />;
  if (failure) return <Status alert>
    <h1>Project unavailable</h1>
    <p>{failure.message}</p>
    <a href="/home">View my projects</a>
  </Status>;
  return <Workshop query={query} post={post} />;
}
