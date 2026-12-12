import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const SAFE_REDIRECT_BASE = "https://studio-os.local";

/**
 * Validates redirect path to prevent open redirects and CRLF injection.
 * Only allows relative paths on the same origin starting with a single `/`.
 * Allows URLs inside query parameters (e.g. `/oauth/authorize?client_id=https%3A%2F%2F...`).
 */
export function safeRedirectPath(
  next: string | null | undefined,
  fallback = "/home"
): string {
  if (!next || typeof next !== "string") return fallback;
  if (/[\u0000-\u001F\u007F]/.test(next)) return fallback;
  const trimmed = next.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;

  const queryOrHashIndex = trimmed.search(/[?#]/);
  const rawPathname = queryOrHashIndex === -1 ? trimmed : trimmed.slice(0, queryOrHashIndex);
  if (rawPathname.includes("\\")) return fallback;

  try {
    const parsed = new URL(trimmed, SAFE_REDIRECT_BASE);
    if (parsed.origin !== SAFE_REDIRECT_BASE) return fallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return fallback;
    if (parsed.pathname.includes("\\")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

