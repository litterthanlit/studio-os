// lib/render/public-fetch.ts
// Server-only: fetches one file for the render browser, which has no network of its own.

import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { isPrivateAddress, isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

export type PublicFetchResult =
  | { ok: true; status: number; contentType: string; body: Buffer }
  | { ok: true; status: number; location: string }
  | { ok: false; reason: "refused" | "failed" | "too-large" };

const DEFAULT_TIMEOUT_MS = 8_000;

const systemLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/** Thrown by `pinnedLookup` when a name resolves to a private address at connect time. */
const PRIVATE_AT_CONNECT = "EPRIVATEADDRESS";

/**
 * A `lookup` for `https.request`: resolves the name with `lookup` and fails the connection when
 * there is no address or ANY address is private. The socket connects to an address this function
 * returned, so the address checked is the address dialled (DNS rebinding, finding S-18).
 * Handles both callback forms Node uses: one address, or every address with `all: true`.
 */
export function pinnedLookup(lookup: AddressLookup): LookupFunction {
  return (hostname, options, callback) => {
    const done = callback as (error: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;
    lookup(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((address) => isPrivateAddress(address))) {
          const error: NodeJS.ErrnoException = new Error(`${hostname} resolves to a private address`);
          error.code = PRIVATE_AT_CONNECT;
          done(error, "", 4);
          return;
        }
        const entries = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
        const wanted = typeof options === "object" && options?.family ? Number(options.family) : 0;
        const usable = wanted === 4 || wanted === 6 ? entries.filter((entry) => entry.family === wanted) : entries;
        if (usable.length === 0) {
          const error: NodeJS.ErrnoException = new Error(`${hostname} has no IPv${wanted} address`);
          error.code = "ENOTFOUND";
          done(error, "", 4);
          return;
        }
        if (typeof options === "object" && options?.all) done(null, usable);
        else done(null, usable[0]!.address, usable[0]!.family);
      },
      (error: NodeJS.ErrnoException) => done(error, "", 4),
    );
  };
}

/** One GET for `fetchPublicResource`. Proofs pass a stub; production uses `pinnedHttpsTransport`. */
export type PublicTransport = (
  url: string,
  init: { redirect: "manual"; cache: "no-store"; credentials: "omit"; signal: AbortSignal; headers: Record<string, string> },
) => Promise<Response>;

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

/**
 * GET over `node:https`, connecting only to addresses `pinnedLookup` allows. No redirect is
 * followed, no cookie or cache is used. The certificate is checked for the URL's host name (SNI).
 * The body is decoded (gzip, deflate, br) so callers count decoded bytes.
 */
export function pinnedHttpsTransport(lookup: AddressLookup): PublicTransport {
  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const target = new URL(url);
      if (target.protocol !== "https:") {
        reject(new Error("https only"));
        return;
      }
      const host = target.hostname.replace(/^\[|\]$/g, "");
      const request = https.request(target, {
        method: "GET",
        headers: { ...init.headers, "accept-encoding": "gzip, deflate, br" },
        lookup: pinnedLookup(lookup),
        // SNI and certificate check against the name, never the dialled address. Not for IP literals.
        ...(isIP(host) ? {} : { servername: host }),
        signal: init.signal,
        agent: false,
      });
      request.on("error", reject);
      request.on("response", (response) => {
        try {
          resolve(decodedResponse(response));
        } catch (error) {
          response.destroy();
          reject(error);
        }
      });
      request.end();
    });
}

/**
 * A web `Response` over an https response, its body decoded (gzip, deflate, br). Cancelling or
 * failing the body destroys `response` and so its socket, decoded or not: a cancelled
 * `pipe(decoder)` alone would close only the decoder and leave the connection open.
 */
export function decodedResponse(response: IncomingMessage): Response {
  const status = response.statusCode ?? 0;
  const headers = new Headers();
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder =
    encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip()
    : encoding === "deflate" ? zlib.createInflate()
    : encoding === "br" ? zlib.createBrotliDecompress()
    : null;
  for (const [name, value] of Object.entries(response.headers)) {
    if (value === undefined) continue;
    // A decoded body has neither its encoding nor its encoded length.
    if (decoder && (name === "content-encoding" || name === "content-length")) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  if (NULL_BODY_STATUS.has(status)) {
    response.resume();
    return new Response(null, { status, headers });
  }
  let body: Readable = response;
  if (decoder) {
    response.once("error", (error) => decoder.destroy(error));
    // The decoder closes when it ends, fails or is cancelled: the connection goes with it.
    decoder.once("close", () => response.destroy());
    body = response.pipe(decoder);
  }
  return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers });
}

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
 * DNS rebinding (finding S-18): the name is checked up front, and checked again at connect
 * time by `pinnedHttpsTransport`, whose `lookup` refuses the connection when any address is
 * private. A name that answers public to the check and private at connect gets no socket.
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
    /** Name resolution for the address check and the connection. Proofs pass a stub. */
    lookup?: AddressLookup;
    /** The GET itself. Default `pinnedHttpsTransport(lookup)`. Proofs pass a stub. */
    transport?: PublicTransport;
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
      const transport = options.transport ?? pinnedHttpsTransport(lookup);
      res = await transport(url, { redirect: "manual", cache: "no-store", credentials: "omit", signal, headers });
    } catch (error) {
      return { ok: false, reason: (error as NodeJS.ErrnoException)?.code === PRIVATE_AT_CONNECT ? "refused" : "failed" };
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
    // Ends the request and its socket on every early return (too-large, refused bytes, a redirect,
    // a read error); after a whole body has been read it changes nothing.
    controller.abort(new Error("done"));
  }
}
