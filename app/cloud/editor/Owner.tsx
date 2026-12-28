"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth, useQuery } from "convex/react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { api } from "@/convex/_generated/api";
import { Workshop, Status } from "./Workshop";

export function Owner({ query }: { query: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const token = useAuthToken();
  const user = useQuery(api.users.current, isAuthenticated ? {} : "skip");
  // A token refresh should not restart the frame or lose an in-flight edit.
  const auth = useRef(token);
  useLayoutEffect(() => { auth.current = token; }, [token]);
  const post = useCallback(async (body: object) => {
    if (!auth.current) throw new Error("Sign in again to continue.");
    const response = await fetch("/api/cloud/editor", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.current },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error ?? "Studio couldn’t reach the workspace. Try again.");
    return data;
  }, []);
  if (isLoading || (isAuthenticated && user === undefined)) return <Status>Connecting to Studio…</Status>;
  if (!token || !user) return <Status>
    <a href={"/auth/login?next=" + encodeURIComponent("/cloud/editor?" + query)}>Sign in to open Studio</a>
  </Status>;
  return <Workshop key={JSON.stringify([user._id, query])} query={query} post={post} />;
}
