"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";

export const PROFILE_STORAGE_KEY = "studio-os:profile";
export const PROFILE_UPDATED_EVENT = "studio-os:profile-updated";

export type UserProfile = {
  name: string;
};

export type DisplayProfileUser = {
  name?: string | null;
  email?: string | null;
};

export function readStoredProfile(): UserProfile {
  if (typeof window === "undefined") return { name: "" };
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return { name: "" };
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    return { name: typeof parsed?.name === "string" ? parsed.name.trim() : "" };
  } catch {
    return { name: "" };
  }
}

export function writeStoredProfile(profile: UserProfile) {
  if (typeof window === "undefined") return;
  const normalized: UserProfile = { name: profile.name.trim() };
  window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(normalized));
  window.dispatchEvent(new CustomEvent(PROFILE_UPDATED_EVENT, { detail: normalized }));
}

export function resolveDisplayProfile(
  storedName: string,
  user?: DisplayProfileUser | null,
): { name: string; initials: string } {
  const emailPrefix = user?.email?.split("@")[0]?.trim() ?? "";
  const name =
    storedName.trim() ||
    user?.name?.trim() ||
    emailPrefix ||
    "Designer";

  const parts = name
    .split(/[\s._-]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const initials =
    parts
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "D";

  return { name, initials };
}

export function useUserDisplayProfile(): {
  name: string;
  initials: string;
  storedName: string;
  user: DisplayProfileUser | null | undefined;
} {
  const configured = isConvexConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const [storedName, setStoredName] = useState("");

  useEffect(() => {
    const sync = () => setStoredName(readStoredProfile().name);
    sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === PROFILE_STORAGE_KEY) sync();
    };
    window.addEventListener(PROFILE_UPDATED_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(PROFILE_UPDATED_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const resolved = useMemo(
    () => resolveDisplayProfile(storedName, currentUser),
    [storedName, currentUser],
  );

  return {
    ...resolved,
    storedName,
    user: currentUser,
  };
}
