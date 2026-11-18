// lib/render/public-fetch.ts
// Server-only: fetches one file for the render browser, which has no network of its own.

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress, isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

export type PublicFetchResult =
  | { ok: true; status: number; contentType: string; body: Buffer }
  | { ok: true; status: number; location: string }
  | { ok: false; reason: "refused" | "failed" | "too-large" };

const DEFAULT_TIMEOUT_MS = 8_000;

const systemLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/** Rejects when `signal` aborts, so a slow address check shares the call's one deadline. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * True when the URL's host is an IP literal or a name that resolves, now, to public addresses only.
 * `isPublicHttpsUrl` lets an unresolvable name through when HTTPS_PROXY is set, trusting the proxy
 * to resolve and police it. Node's `fetch` does not use that proxy, so here such a name is refused.
 */
async function resolvesToPublic(url: string, lookup: AddressLookup): Promise<boolean> {
  const host = new URL(url).hostname.replace(/\.+$/, "");
  if (isIP(host.replace(/^\[|\]$/g, ""))) return true;
  try {
    const addresses = await lookup(host);
    return addresses.length > 0 && addresses.every((address) => !isPrivateAddress(address));
  } catch {
    return false;
  }
}

/**
 * Fetch one image, font or stylesheet for the render browser, from a public https address.
 *
 * - One request, no redirect following: a 3xx comes back as `{ status, location }` and the
 *   browser follows it, so the next hop goes through the request filter and this check again.
 * - Sends only `user-agent` and `accept`; never cookies, a referer or credentials.
 * - One deadline covers the address check, the request and the body.
 * - The body is counted as it arrives (decoded bytes, so a compressed bomb stops at the cap too).
 *
 * Known limit (DNS rebinding, finding S-18): the name is resolved by the check and again by
 * `fetch`, so a name that answers with a public address and then a private one is not stopped.
 * That is no worse than before, when the browser did the second lookup. This function is the one
 * place to pin the connection later: `https.request` with a `lookup` that returns only the
 * checked address.
 */
export async function fetchPublicResource(
  url: string,
  options: {
    userAgent?: string;
    accept?: string;
    /** Bytes this resource may use; the caller passes what is left of the page's budget. */
    maxBytes: number;
    /** One deadline for the address check, the request and the body. Default 8,000 ms. */
    timeoutMs?: number;
    /** Name resolution for the address check. Proofs pass a stub. */
    lookup?: AddressLookup;
    /**
     * Called with the size of each chunk as it arrives, so a caller can count bytes against a
     * budget shared with other fetches. Returning false stops the read with `too-large`.
     */
    takeBytes?: (bytes: number) => boolean;
  },
): Promise<PublicFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const { signal } = controller;
  const lookup = options.lookup ?? systemLookup;
  try {
    let allowed: boolean;
    try {
      allowed =
        (await untilAborted(isPublicHttpsUrl(url, lookup), signal)) &&
        (await untilAborted(resolvesToPublic(url, lookup), signal));
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (!allowed) return { ok: false, reason: "refused" };

    const headers: Record<string, string> = {};
    if (options.userAgent) headers["user-agent"] = options.userAgent;
    if (options.accept) headers.accept = options.accept;

    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", cache: "no-store", credentials: "omit", signal, headers });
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
          const { done, value } = await untilAborted(reader.read(), signal);
          if (done) break;
          total += value.byteLength;
          if (total > options.maxBytes || (options.takeBytes && !options.takeBytes(value.byteLength))) {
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
