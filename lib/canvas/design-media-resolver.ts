import type { DesignNode } from "./design-node";
import { walkDesignTree } from "./design-node";
import { applyCoverFallback, fallbackImageSrc, treeAccent } from "./media-fallback";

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

/** Hosts whose images are known to serve: the stock provider and Convex file storage. */
const TRUSTED_IMAGE_HOST = /(^|\.)(lummi\.ai|convex\.cloud|convex\.site)$/i;
const PROBE_TIMEOUT_MS = 3000;
/** Sources that render without a request to a host we would have to trust. */
const RENDERABLE_INLINE = /^(data:image\/|blob:)/i;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** True when `url` answers with an image. Model-invented URLs (CR-1's hero) usually 404. */
async function imageUrlServes(url: string): Promise<boolean> {
  try {
    if (TRUSTED_IMAGE_HOST.test(new URL(url).hostname)) return true;
  } catch {
    return false;
  }
  for (const method of ["HEAD", "GET"] as const) {
    try {
      const res = await fetch(url, {
        method,
        redirect: "follow",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        ...(method === "GET" ? { headers: { Range: "bytes=0-1023" } } : {}),
      });
      void res.body?.cancel().catch(() => undefined);
      if (res.ok) return (res.headers.get("content-type") ?? "image/").startsWith("image/");
      // Some CDNs refuse HEAD; try a small GET before giving up.
      if (method === "HEAD" && (res.status === 403 || res.status === 405)) continue;
      return false;
    } catch {
      if (method === "GET") return false;
    }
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
 *   again from the node's alt text or name.
 * - Anything still unresolved, including image nodes with no src, gets a deliberate fallback:
 *   a tinted SVG surface for image nodes, a gradient chosen against the text on it for cover
 *   images (lib/canvas/media-fallback.ts). No image is ever left empty or broken.
 *
 * Without LUMMI_API_KEY every photo intent takes the fallback.
 */
export async function resolveDesignMediaUrls(tree: DesignNode): Promise<DesignNode> {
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
    const serving = await Promise.all(urls.map((url) => imageUrlServes(url)));
    urls.forEach((url, index) => {
      if (serving[index]) return;
      console.warn(`[MEDIA-V6] Image URL does not serve an image, searching again: ${url.slice(0, 80)}`);
      for (const target of external.get(url)!) addIntent(describeNode(byId.get(target.nodeId)!), target);
    });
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
    if (node.type === "image" && (unresolved.has(`${node.id}:src`) || !src || src.startsWith("photo:") || !(isHttpUrl(src) || RENDERABLE_INLINE.test(src)))) {
      node.content = { ...(node.content ?? {}), src: fallbackImageSrc(accent, node.content?.alt || node.name) };
      if (!node.content.alt) node.content.alt = node.name || "Image";
      fallbacks++;
    } else if (node.type !== "image" && src.startsWith("photo:")) {
      delete node.content!.src;
    }
    const cover = node.style?.coverImage;
    if (cover !== undefined && (unresolved.has(`${node.id}:cover`) || !(isHttpUrl(cover.trim()) || RENDERABLE_INLINE.test(cover.trim())))) {
      applyCoverFallback(node, accent);
      fallbacks++;
    }
  });
  if (fallbacks > 0) console.log(`[MEDIA-V6] ${fallbacks} image(s) use the fallback surface`);

  return tree;
}
