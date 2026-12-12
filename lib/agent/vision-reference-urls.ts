// lib/agent/vision-reference-urls.ts
// Validates and bounds reference image URLs before forwarding them to vision judge models.
// Allows only verified public HTTPS URLs (SSRF-checked via isPublicHttpsUrl) and bounded
// base64 raster image data URLs (png/jpeg/gif/webp), with count, dedupe, and byte caps.

import { lookup as dnsLookup } from "node:dns/promises";
import { API_LIMITS } from "@/lib/security/api-guard";
import { isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

const defaultLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

export const MAX_VISION_REFERENCE_URLS = API_LIMITS.maxReferenceUrls;
export const MAX_REFERENCE_HTTPS_URL_LENGTH = 4096;
export const MAX_REFERENCE_DATA_URL_BYTES = 1_500_000;
export const MAX_TOTAL_REFERENCE_BYTES = 4 * 1024 * 1024;

const ALLOWED_IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i;
const STRICT_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export type SanitizeVisionReferenceOptions = {
  /** Maximum number of accepted reference URLs (defaults to API_LIMITS.maxReferenceUrls = 8). */
  maxCount?: number;
  /** Maximum string length for an https:// reference URL. */
  maxHttpsUrlLength?: number;
  /** Maximum decoded byte length for a single base64 image data URL. */
  maxDataUrlBytes?: number;
  /** Maximum combined byte budget across all accepted reference URLs. */
  maxTotalBytes?: number;
  /** Maximum candidate entries inspected from an untrusted input array. */
  maxCandidates?: number;
  /** Injectable DNS lookup seam for offline proofs. */
  lookup?: AddressLookup;
};

export type SanitizeVisionReferenceResult = {
  urls: string[];
  rejectedCount: number;
  cappedCount: number;
  totalBytes: number;
};

function normalizeImageDataUrl(
  raw: string,
  maxBytes: number,
): { ok: true; url: string; bytes: number } | { ok: false } {
  const maxRawLength = Math.ceil((maxBytes * 4) / 3) * 2 + 256;
  if (raw.length > maxRawLength) return { ok: false };
  const match = ALLOWED_IMAGE_DATA_URL.exec(raw);
  if (!match) return { ok: false };
  const rawMime = match[1]!.toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const base64 = match[2]!.replace(/\s+/g, "");
  if (!base64 || base64.length % 4 === 1 || !STRICT_BASE64.test(base64)) {
    return { ok: false };
  }
  const rawPadding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  if (rawPadding > 0 && base64.length % 4 !== 0) return { ok: false };
  const rem = base64.length % 4;
  const canonicalBase64 = rem === 0 ? base64 : `${base64}${"=".repeat(4 - rem)}`;
  const padding = canonicalBase64.endsWith("==") ? 2 : canonicalBase64.endsWith("=") ? 1 : 0;
  const decodedBytes = (canonicalBase64.length * 3) / 4 - padding;
  if (decodedBytes <= 0 || decodedBytes > maxBytes) return { ok: false };
  return {
    ok: true,
    url: `data:${mime};base64,${canonicalBase64}`,
    bytes: decodedBytes,
  };
}

/**
 * Validate a single image URL intended for a vision model:
 * - Bounded base64 raster `data:image/(png|jpeg|gif|webp);base64,...` URL, OR
 * - Public `https://` URL without credentials, private/loopback IPs, or blocked local hosts
 *   (unless `allowHttps` is false).
 */
export async function sanitizeVisionReferenceUrl(
  value: unknown,
  options: Pick<
    SanitizeVisionReferenceOptions,
    "maxHttpsUrlLength" | "maxDataUrlBytes" | "lookup"
  > & { allowHttps?: boolean } = {},
): Promise<{ ok: true; url: string; bytes: number } | { ok: false }> {
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: false };

  const maxDataUrlBytes = options.maxDataUrlBytes ?? MAX_REFERENCE_DATA_URL_BYTES;
  if (/^data:/i.test(trimmed)) {
    return normalizeImageDataUrl(trimmed, maxDataUrlBytes);
  }
  if (options.allowHttps === false) {
    return { ok: false };
  }

  const maxHttpsUrlLength = options.maxHttpsUrlLength ?? MAX_REFERENCE_HTTPS_URL_LENGTH;
  if (trimmed.length > maxHttpsUrlLength || CONTROL_CHARS.test(trimmed)) {
    return { ok: false };
  }

  const isPublic = await isPublicHttpsUrl(trimmed, options.lookup);
  if (!isPublic) return { ok: false };

  return {
    ok: true,
    url: trimmed,
    bytes: Buffer.byteLength(trimmed, "utf8"),
  };
}

/**
 * Filter, validate, deduplicate, and cap a list of reference URLs before passing them
 * to a vision judge model (`scoreDesignBenchmarkFidelity`, pairwise `compare`, etc.).
 */
export async function sanitizeVisionReferenceUrls(
  values: unknown,
  options: SanitizeVisionReferenceOptions = {},
): Promise<SanitizeVisionReferenceResult> {
  if (!Array.isArray(values) || values.length === 0) {
    return { urls: [], rejectedCount: 0, cappedCount: 0, totalBytes: 0 };
  }

  const requestedMaxCount =
    typeof options.maxCount === "number" && Number.isFinite(options.maxCount)
      ? Math.floor(options.maxCount)
      : MAX_VISION_REFERENCE_URLS;
  const maxCount = Math.max(1, Math.min(API_LIMITS.maxReferenceUrls, requestedMaxCount));
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_REFERENCE_BYTES;
  const maxCandidates = Math.max(maxCount, options.maxCandidates ?? Math.max(maxCount * 4, 32));
  const maxDnsLookups = Math.max(maxCount * 4, 16);

  const urls: string[] = [];
  const seen = new Set<string>();
  let rejectedCount = 0;
  let cappedCount = 0;
  let totalBytes = 0;
  let dnsLookups = 0;

  const baseLookup = options.lookup ?? defaultLookup;
  const hostCache = new Map<string, Promise<string[]>>();
  const countedLookup: AddressLookup = (hostname: string) => {
    const key = hostname.toLowerCase();
    const cached = hostCache.get(key);
    if (cached) return cached;
    if (dnsLookups >= maxDnsLookups) {
      // Fail closed (empty address list) even if HTTPS_PROXY is configured.
      return Promise.resolve([]);
    }
    dnsLookups += 1;
    const pending = baseLookup(hostname);
    hostCache.set(key, pending);
    return pending;
  };

  const limit = Math.min(values.length, maxCandidates);
  if (values.length > limit) {
    cappedCount += values.length - limit;
  }

  for (let i = 0; i < limit; i++) {
    const raw = values[i];
    if (urls.length >= maxCount) {
      cappedCount += limit - i;
      break;
    }

    if (typeof raw !== "string") {
      rejectedCount += 1;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      rejectedCount += 1;
      continue;
    }
    if (seen.has(trimmed)) {
      continue;
    }

    const isData = /^data:/i.test(trimmed);
    if (!isData) {
      if (
        trimmed.length > (options.maxHttpsUrlLength ?? MAX_REFERENCE_HTTPS_URL_LENGTH) ||
        CONTROL_CHARS.test(trimmed) ||
        !/^https:\/\//i.test(trimmed)
      ) {
        rejectedCount += 1;
        continue;
      }
    }

    const checked = await sanitizeVisionReferenceUrl(trimmed, {
      maxHttpsUrlLength: options.maxHttpsUrlLength,
      maxDataUrlBytes: options.maxDataUrlBytes,
      lookup: countedLookup,
    });
    if (!checked.ok) {
      rejectedCount += 1;
      continue;
    }

    if (seen.has(checked.url)) {
      continue;
    }

    if (totalBytes + checked.bytes > maxTotalBytes) {
      rejectedCount += 1;
      continue;
    }

    seen.add(checked.url);
    urls.push(checked.url);
    totalBytes += checked.bytes;
  }

  return { urls, rejectedCount, cappedCount, totalBytes };
}
