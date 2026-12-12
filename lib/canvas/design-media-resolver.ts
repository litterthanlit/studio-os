import type { DesignNode } from "./design-node";
import { walkDesignTree } from "./design-node";
import { applyCoverFallback, fallbackImageSrc, treeAccent } from "./media-fallback";
import { isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

const LUMMI_API = "https://api.lummi.ai/v1";

/**
 * Search Lummi for a stock photo matching the description.
 * Returns the best image URL, or null if no results.
 */
async function searchLummiImage(
  query: string,
  apiKey: string
): Promise<string | null> {
  try {
    const params = new URLSearchParams({
      query,
      perPage: "1",
      page: "1",
    });

    const res = await fetch(`${LUMMI_API}/images/search?${params}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) return null;

    const data = (await res.json()) as {
      images?: Array<{
        id: string;
        url?: string;
        urls?: { full?: string; regular?: string; small?: string };
      }>;
      data?: Array<{
        id: string;
        url?: string;
        urls?: { full?: string; regular?: string; small?: string };
      }>;
      results?: Array<{
        id: string;
        url?: string;
        urls?: { full?: string; regular?: string; small?: string };
      }>;
    };

    const images = data.images ?? data.data ?? data.results ?? [];
    const img = images[0];
    if (!img) return null;

    return img.urls?.regular ?? img.urls?.full ?? img.url ?? null;
  } catch {
    return null;
  }
}

type IntentTarget = { nodeId: string; field: "content.src" | "style.coverImage" };

/** Hosts whose images are known to serve: the stock provider; Convex storage is matched against NEXT_PUBLIC_CONVEX_URL. */
const TRUSTED_IMAGE_HOST = /(^|\.)lummi\.ai$/i;
const PROBE_TIMEOUT_MS = 3000;
const MAX_EXTERNAL_PROBES = 24;
const PROBE_BATCH_SIZE = 6;
/** Redirect hops a probe follows; each `Location` is checked like the first URL. */
const MAX_PROBE_REDIRECTS = 3;
/** Sources that render without a request to a host we would have to trust. */
const RENDERABLE_INLINE = /^(data:image\/|blob:)/i;

function isTrustedConvexStorageUrl(parsed: URL): boolean {
  const configured = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!configured) return false;
  try {
    const deployment = new URL(configured);
    if (deployment.protocol !== "https:" && deployment.protocol !== "http:") return false;
    return (
      parsed.hostname.toLowerCase() === deployment.hostname.toLowerCase() &&
      parsed.pathname.startsWith("/api/storage/")
    );
  } catch {
    return false;
  }
}

function isTrustedImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    return TRUSTED_IMAGE_HOST.test(parsed.hostname) || isTrustedConvexStorageUrl(parsed);
  } catch {
    return false;
  }
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** The server render's content policy allows only https and data: images, so only https is kept. */
function isHttpsUrl(value: string): boolean {
  return /^https:\/\//i.test(value);
}

export type MediaResolverOptions = {
  /** Name resolution for the address check. Proofs pass a stub; production uses the system resolver. */
  lookup?: AddressLookup;
};

function isPublicWithTimeout(url: string, lookup?: AddressLookup): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
  });
  return Promise.race([isPublicHttpsUrl(url, lookup), timeout]).finally(() => clearTimeout(timer));
}

/**
 * One probe request that only reaches public https addresses. Every URL, including each
 * redirect `Location`, passes `isPublicHttpsUrl` before a request is made; "refused" means
 * no request was made for the address that failed.
 *
 * Known limit: the name is resolved here and again by fetch, so a name that answers with a
 * public address and then a private one (DNS rebinding) is not stopped. Same as S-18 in
 * plans/README.md.
 */
async function fetchPublicImage(url: string, method: "HEAD" | "GET", lookup?: AddressLookup): Promise<Response | "refused" | "failed"> {
  let current = url;
  for (let hop = 0; hop <= MAX_PROBE_REDIRECTS; hop++) {
    if (!(await isPublicWithTimeout(current, lookup))) return "refused";
    let res: Response;
    try {
      res = await fetch(current, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        ...(method === "GET" ? { headers: { Range: "bytes=0-1023" } } : {}),
      });
    } catch {
      return "failed";
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    void res.body?.cancel().catch(() => undefined);
    try {
      current = new URL(location, current).href;
    } catch {
      return "refused";
    }
  }
  return "refused";
}

/** True when `url` answers with an image. Model-invented URLs (CR-1's hero) usually 404. */
async function imageUrlServes(url: string, lookup?: AddressLookup): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  if (TRUSTED_IMAGE_HOST.test(parsed.hostname) || isTrustedConvexStorageUrl(parsed)) return true;
  for (const method of ["HEAD", "GET"] as const) {
    const res = await fetchPublicImage(url, method, lookup);
    if (res === "refused") return false;
    if (res === "failed") {
      if (method === "GET") return false;
      continue;
    }
    void res.body?.cancel().catch(() => undefined);
    if (res.ok) return (res.headers.get("content-type") ?? "image/").startsWith("image/");
    // Some CDNs refuse HEAD; try a small GET before giving up.
    if (method === "HEAD" && (res.status === 403 || res.status === 405)) continue;
    return false;
  }
  return false;
}

/** What to search for when a node's image has to be found again. */
function describeNode(node: DesignNode): string {
  return (node.content?.alt?.trim() || node.name?.trim() || "editorial photograph").slice(0, 120);
}

/**
 * Resolve every image in a DesignNode tree to something that renders.
 *
 * - `photo:<description>` intents in `content.src` (image nodes) and `style.coverImage`
 *   (frames) resolve through the Lummi stock API (max 6 concurrent).
 * - External URLs the model wrote are probed; ones that do not serve an image are searched
 *   again from the node's alt text or name. Only public https addresses are probed (no request
 *   to loopback, private or link-local hosts, at any redirect hop); `http:` URLs are never kept.
 * - Anything still unresolved, including image nodes with no src, gets a deliberate fallback:
 *   a tinted SVG surface for image nodes, a gradient chosen against the text on it for cover
 *   images (lib/canvas/media-fallback.ts). No image is ever left empty or broken.
 *
 * Without LUMMI_API_KEY every photo intent takes the fallback.
 */
export async function resolveDesignMediaUrls(tree: DesignNode, options: MediaResolverOptions = {}): Promise<DesignNode> {
  const lummiKey = process.env.LUMMI_API_KEY;

  // description -> targets
  const intents = new Map<string, IntentTarget[]>();
  const addIntent = (desc: string, target: IntentTarget) => {
    if (!intents.has(desc)) intents.set(desc, []);
    intents.get(desc)!.push(target);
  };
  const external = new Map<string, IntentTarget[]>(); // url -> targets
  const addExternal = (url: string, target: IntentTarget) => {
    if (!external.has(url)) external.set(url, []);
    external.get(url)!.push(target);
  };

  const byId = new Map<string, DesignNode>();
  walkDesignTree(tree, (node) => {
    byId.set(node.id, node);
    const src = node.content?.src?.trim();
    if (src?.startsWith("photo:")) {
      addIntent(src.slice(6).trim() || describeNode(node), { nodeId: node.id, field: "content.src" });
    } else if (src && isHttpUrl(src)) {
      addExternal(src, { nodeId: node.id, field: "content.src" });
    } else if (node.type === "image" && src && !RENDERABLE_INLINE.test(src)) {
      // "hero.jpg", "/images/x.png": nothing serves these in the canvas or an export.
      addIntent(describeNode(node), { nodeId: node.id, field: "content.src" });
    }

    const coverImage = node.style?.coverImage?.trim();
    if (coverImage?.startsWith("photo:")) {
      addIntent(coverImage.slice(6).trim() || describeNode(node), { nodeId: node.id, field: "style.coverImage" });
    } else if (coverImage && isHttpUrl(coverImage)) {
      addExternal(coverImage, { nodeId: node.id, field: "style.coverImage" });
    } else if (coverImage && !RENDERABLE_INLINE.test(coverImage)) {
      addIntent(describeNode(node), { nodeId: node.id, field: "style.coverImage" });
    }
  });

  // Broken external URLs become intents searched from the node's own description.
  if (external.size > 0) {
    const urls = [...external.keys()];
    const servingByUrl = new Map<string, boolean>();
    const probeQueue: string[] = [];
    for (const url of urls) {
      if (isTrustedImageUrl(url)) {
        servingByUrl.set(url, true);
      } else if (probeQueue.length < MAX_EXTERNAL_PROBES) {
        probeQueue.push(url);
      } else {
        servingByUrl.set(url, false);
      }
    }
    for (let i = 0; i < probeQueue.length; i += PROBE_BATCH_SIZE) {
      const batch = probeQueue.slice(i, i + PROBE_BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map((url) => imageUrlServes(url, options.lookup)),
      );
      batch.forEach((url, idx) => {
        servingByUrl.set(url, batchResults[idx] ?? false);
      });
    }
    for (const url of urls) {
      if (servingByUrl.get(url)) continue;
      console.warn(`[MEDIA-V6] Image URL does not serve an image, searching again: ${url.slice(0, 80)}`);
      for (const target of external.get(url)!) addIntent(describeNode(byId.get(target.nodeId)!), target);
    }
  }

  const resolved = new Map<string, string>();
  if (intents.size > 0 && lummiKey) {
    console.log(`[MEDIA-V6] Resolving ${intents.size} unique image intents via Lummi...`);
    const entries = [...intents.keys()];
    const batchSize = 6;
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = entries.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map(async (desc) => {
          const url = await searchLummiImage(desc, lummiKey);
          if (url) resolved.set(desc, url);
        })
      );
      results.forEach((r, idx) => {
        if (r.status === "rejected") {
          console.warn(`[MEDIA-V6] Lummi search failed for "${batch[idx].slice(0, 40)}": ${r.reason}`);
        }
      });
    }
    console.log(`[MEDIA-V6] Resolved ${resolved.size}/${intents.size} images`);
  } else if (intents.size > 0) {
    console.log("[MEDIA-V6] No LUMMI_API_KEY — photo intents use the fallback surface");
  }

  const accent = treeAccent(tree);
  let fallbacks = 0;
  const unresolved = new Set<string>();
  for (const [desc, targets] of intents) {
    const url = resolved.get(desc);
    for (const target of targets) {
      const node = byId.get(target.nodeId)!;
      if (target.field === "content.src") {
        if (url) node.content!.src = url;
        else unresolved.add(`${node.id}:src`);
      } else if (url) {
        node.style.coverImage = url;
      } else {
        unresolved.add(`${node.id}:cover`);
      }
    }
  }

  walkDesignTree(tree, (node) => {
    const src = node.content?.src?.trim() ?? "";
    if (node.type === "image" && (unresolved.has(`${node.id}:src`) || !src || src.startsWith("photo:") || !(isHttpsUrl(src) || RENDERABLE_INLINE.test(src)))) {
      node.content = { ...(node.content ?? {}), src: fallbackImageSrc(accent, node.content?.alt || node.name) };
      if (!node.content.alt) node.content.alt = node.name || "Image";
      fallbacks++;
    } else if (node.type !== "image" && src.startsWith("photo:")) {
      delete node.content!.src;
    }
    const cover = node.style?.coverImage;
    if (cover !== undefined && (unresolved.has(`${node.id}:cover`) || !(isHttpsUrl(cover.trim()) || RENDERABLE_INLINE.test(cover.trim())))) {
      applyCoverFallback(node, accent);
      fallbacks++;
    }
  });
  if (fallbacks > 0) console.log(`[MEDIA-V6] ${fallbacks} image(s) use the fallback surface`);

  return tree;
}
