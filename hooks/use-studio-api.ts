"use client";

import { useMemo } from "react";
import { useAuthToken } from "@convex-dev/auth/react";

// Next route handlers authenticate separately from Convex React subscriptions.
export function createStudioApi(token: string | null) {
  return (path: `/api/${string}`, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(path, { ...init, headers, mode: "same-origin" });
  };
}

export function useStudioApi() {
  const token = useAuthToken();
  return useMemo(() => createStudioApi(token), [token]);
}
