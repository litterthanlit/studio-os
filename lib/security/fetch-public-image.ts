// lib/security/fetch-public-image.ts
// Server-only: fetches an image from a data: URL or a verified public HTTPS address
// (re-checking every redirect hop and enforcing timeout + byte caps) to prevent SSRF.

import { fetchPublicResource } from "@/lib/render/public-fetch";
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

/**
 * Decode an inline `data:` image URL or fetch a remote image over public HTTPS.
 * Refuses private IPs, loopback, `.internal`, non-HTTPS URLs, oversized payloads,
 * and redirect hops targeting private/non-HTTPS addresses.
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
    const body = isBase64
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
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

    const res = await fetchPublicResource(currentUrl, {
      accept: "image/*,*/*;q=0.8",
      maxBytes,
      timeoutMs: remainingMs,
      lookup: options.lookup,
    });

    if (!res.ok) {
      throw new Error(`Image fetch ${res.reason}`);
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
