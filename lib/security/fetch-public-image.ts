// lib/security/fetch-public-image.ts
// Server-only: fetches an image from a data: URL or a verified public HTTPS address
// (re-checking every redirect hop and enforcing timeout + byte caps) to prevent SSRF.
// The app's own Convex file storage is the one non-public origin allowed, because in local
// development it is served from http://127.0.0.1.

import { fetchPublicResource, type PublicFetchResult } from "@/lib/render/public-fetch";
import type { AddressLookup } from "@/lib/security/public-address";

const DEFAULT_MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_REDIRECTS = 3;

export type PublicImageFetchOptions = {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  lookup?: AddressLookup;
};

export type PublicImageResult = {
  body: Buffer;
  contentType: string;
};

const REFUSAL_MESSAGES: Record<"refused" | "failed" | "too-large", string> = {
  refused: "Image fetch refused (not a public https address)",
  "too-large": "Image fetch failed (image too large)",
  failed: "Image fetch failed",
};

/**
 * True for a file URL on the configured Convex deployment: the same origin as
 * NEXT_PUBLIC_CONVEX_URL and a path under /api/storage/. Storage URLs from `ctx.storage.getUrl`
 * are always on that deployment URL, never on the site (HTTP actions) URL.
 */
function isConvexStorageUrl(url: string): boolean {
  const configured = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!configured) return false;
  try {
    const deployment = new URL(configured);
    // Only an http(s) deployment URL has a real origin; any other scheme's origin is "null".
    if (deployment.protocol !== "http:" && deployment.protocol !== "https:") return false;
    const target = new URL(url);
    return (
      target.origin === deployment.origin &&
      target.pathname.startsWith("/api/storage/") &&
      !target.username &&
      !target.password
    );
  } catch {
    return false;
  }
}

/**
 * One request to the trusted Convex storage origin, with the same rules as fetchPublicResource
 * apart from the address check: no redirect following (a 3xx comes back as `location` and the
 * next hop is checked again), no credentials, one deadline, and the body counted against the cap.
 */
async function fetchConvexStorage(url: string, options: { accept: string; maxBytes: number; timeoutMs: number }): Promise<PublicFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), options.timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", cache: "no-store", credentials: "omit", signal: controller.signal, headers: { accept: options.accept } });
    } catch {
      return { ok: false, reason: "failed" };
    }

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => undefined);
      const raw = res.headers.get("location");
      if (!raw) return { ok: false, reason: "failed" };
      try {
        return { ok: true, status: res.status, location: new URL(raw, url).href };
      } catch {
        return { ok: false, reason: "failed" };
      }
    }

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      void res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "too-large" };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > options.maxBytes) {
            void reader.cancel().catch(() => undefined);
            return { ok: false, reason: "too-large" };
          }
          chunks.push(value);
        }
      } catch {
        void reader.cancel().catch(() => undefined);
        return { ok: false, reason: "failed" };
      }
    }
    return {
      ok: true,
      status: res.status,
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
      body: Buffer.concat(chunks, total),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decode an inline `data:` image URL or fetch a remote image over public HTTPS.
 * Refuses private IPs, loopback, `.internal`, non-HTTPS URLs, oversized payloads,
 * and redirect hops targeting private/non-HTTPS addresses. Files on the app's own Convex
 * deployment (/api/storage/ on NEXT_PUBLIC_CONVEX_URL's origin) are allowed.
 */
export async function fetchPublicImage(
  input: string,
  options: PublicImageFetchOptions = {},
): Promise<PublicImageResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  if (input.startsWith("data:")) {
    const comma = input.indexOf(",");
    if (comma < 0) throw new Error("Invalid data URL");
    const header = input.slice(5, comma);
    const mime = header.split(";")[0]?.trim() || "image/png";
    const isBase64 = /;base64$/i.test(header) || /;base64;/i.test(header);
    const payload = input.slice(comma + 1);
    let text: string | null = null;
    if (!isBase64) {
      try {
        text = decodeURIComponent(payload);
      } catch {
        throw new Error("Invalid data URL");
      }
    }
    const body = text === null ? Buffer.from(payload, "base64") : Buffer.from(text, "utf8");
    if (body.byteLength > maxBytes) {
      throw new Error("Image data URL exceeds size limit");
    }
    return { body, contentType: mime };
  }

  let currentUrl = input;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error("Image fetch failed (timeout)");
    }

    const accept = "image/*,*/*;q=0.8";
    const res = isConvexStorageUrl(currentUrl)
      ? await fetchConvexStorage(currentUrl, { accept, maxBytes, timeoutMs: remainingMs })
      : await fetchPublicResource(currentUrl, { accept, maxBytes, timeoutMs: remainingMs, lookup: options.lookup });

    if (!res.ok) {
      throw new Error(REFUSAL_MESSAGES[res.reason]);
    }

    if ("location" in res) {
      if (hop === maxRedirects) {
        throw new Error("Image fetch failed (too many redirects)");
      }
      currentUrl = res.location;
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Image fetch failed (${res.status})`);
    }

    const contentType = (res.contentType || "image/jpeg").split(";")[0]?.trim() || "image/jpeg";
    return { body: res.body, contentType };
  }

  throw new Error("Image fetch failed (too many redirects)");
}
