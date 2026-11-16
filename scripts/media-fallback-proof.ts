/**
 * Proof — harness fix 2: generated designs never ship missing media.
 *
 * Before: an unresolved `photo:` intent was deleted, so image nodes rendered nothing (or a
 * broken <img> with its alt text, CR-1's "Feature 1 Image") and frames lost their cover photo
 * while keeping white text: white on white.
 *
 * 1. Without a stock key: every image node gets a src (tinted SVG surface), every cover image
 *    becomes a gradient, and the text on it reaches 4.5:1 on both gradient stops.
 * 2. Model-written URLs are probed: one that serves an image stays; a 404 and a relative path
 *    are searched again from the node's alt text (stubbed Lummi) and resolve.
 * 3. Dark text on an unresolved cover gets a light surface; light text gets a dark one.
 * 4. The HTML export of the result has no empty or broken image sources.
 * 5. The probe reaches only public https addresses: loopback, localhost, private and http:
 *    URLs get the fallback with no request made, a redirect to loopback is not followed, and
 *    a redirect to a public https host still is. DNS and fetch are stubbed; no real network.
 *
 * Run: npm run proof:media-fallback
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { resolveDesignMediaUrls } from "../lib/canvas/design-media-resolver";
import { fallbackStops, isFallbackSrc, treeAccent } from "../lib/canvas/media-fallback";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import type { DesignNode } from "../lib/canvas/design-node";
import { contrastRatio, parseColor } from "../lib/verify/color";
import type { AddressLookup } from "../lib/security/public-address";

const lummiQueries: string[] = [];
const probed: string[] = [];
/** Every request the resolver made to a model-written image URL, in order. */
const requests: string[] = [];
const imageResponse = () => new Response(new Uint8Array([137, 80]), { status: 200, headers: { "content-type": "image/png" } });

/** Answers like the network would. Nothing here reaches a real host. */
function answer(url: string): Response {
  if (url.startsWith("https://img.example/")) {
    if (url.endsWith("ok.png")) return imageResponse();
    if (url.endsWith("to-loopback.png")) return new Response(null, { status: 302, headers: { location: "https://127.0.0.1/internal/admin.png?secret=1" } });
    if (url.endsWith("moved.png")) return new Response(null, { status: 301, headers: { location: "https://cdn.example/ok.png" } });
    return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  }
  // Internal services and the public http host all answer with an image, so a resolver that
  // reached them would keep the URL.
  return imageResponse();
}

globalThis.fetch = (async (input: any, init?: any) => {
  let url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.lummi.ai/")) {
    const query = new URL(url).searchParams.get("query") ?? "";
    lummiQueries.push(query);
    return new Response(JSON.stringify({ data: [{ id: "1", urls: { regular: `https://assets.lummi.ai/assets/${encodeURIComponent(query)}.jpg` } }] }), { status: 200 });
  }
  // Emulate fetch's redirect handling: "follow" (the default) requests each Location in turn.
  for (let hop = 0; hop < 5; hop++) {
    probed.push(`${init?.method ?? "GET"} ${url}`);
    requests.push(url);
    const res = answer(url);
    const location = res.headers.get("location");
    if (!location || init?.redirect === "manual") return res;
    url = new URL(location, url).href;
  }
  throw new Error("too many redirects");
}) as typeof fetch;

/** Stub DNS: every name in the proof is public, so only literal addresses and blocked names are refused. */
const publicLookup: AddressLookup = async () => ["93.184.216.34"];

function page(): DesignNode {
  return {
    id: "root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 1440, background: "#FFFFFF" },
    children: [
      {
        id: "hero",
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", coverImage: "photo:children exploring a science museum", foreground: "#FFFFFF", padding: { top: 120, right: 80, bottom: 120, left: 80 } },
        children: [
          { id: "hero-title", type: "text", name: "Title", style: { fontSize: 72 }, content: { text: "Touch everything." } },
          { id: "hero-sub", type: "text", name: "Sub", style: { fontSize: 20, foreground: "#F2F2F2" }, content: { text: "A museum built for curious kids." } },
          { id: "hero-cta", type: "button", name: "Tickets", style: { background: "#3D5AFE", foreground: "#FFFFFF" }, content: { text: "Get tickets" } },
        ],
      },
      {
        id: "band",
        type: "frame",
        name: "Quote Band",
        style: { display: "flex", coverImage: "photo:", padding: { top: 80, right: 80, bottom: 80, left: 80 } },
        children: [{ id: "band-quote", type: "text", name: "Quote", style: { fontSize: 32, foreground: "#1A1A1A" }, content: { text: "Science is something you do." } }],
      },
      { id: "img-intent", type: "image", name: "Feature 1 Image", style: { width: 640, height: 400 }, content: { src: "photo:kids building a robot", alt: "Kids building a robot" } },
      { id: "img-empty", type: "image", name: "Feature 2 Image", style: { width: 640, height: 400 }, content: { alt: "Planetarium dome" } },
      { id: "img-relative", type: "image", name: "Gallery Photo", style: { width: 640, height: 400 }, content: { src: "/images/gallery.jpg", alt: "Gallery of fossils" } },
      { id: "img-404", type: "image", name: "Exhibit", style: { width: 640, height: 400 }, content: { src: "https://img.example/missing.png", alt: "Dinosaur skeleton" } },
      { id: "img-ok", type: "image", name: "Map", style: { width: 640, height: 400 }, content: { src: "https://img.example/ok.png", alt: "Museum map" } },
    ],
  };
}

function find(tree: DesignNode, id: string): DesignNode {
  let found: DesignNode | null = null;
  const visit = (node: DesignNode) => {
    if (node.id === id) found = node;
    node.children?.forEach(visit);
  };
  visit(tree);
  assert.ok(found, id);
  return found!;
}

function assertReadableOnCover(tree: DesignNode, frameId: string, textIds: string[]) {
  const frame = find(tree, frameId);
  assert.equal(frame.style.coverImage, undefined, `${frameId}: unresolved cover removed`);
  const stops = frame.style.gradient?.stops ?? [];
  assert.equal(stops.length, 2, `${frameId}: a gradient replaces the photo`);
  for (const id of textIds) {
    const color = parseColor(find(tree, id).style.foreground ?? frame.style.foreground);
    assert.ok(color, `${id}: text has a color`);
    for (const stop of stops) {
      const ratio = contrastRatio(color!, parseColor(stop.color)!);
      assert.ok(ratio >= 4.5, `${id} on ${stop.color}: ${ratio.toFixed(2)} ≥ 4.5`);
    }
  }
  return stops;
}

async function testWithoutKey() {
  delete process.env.LUMMI_API_KEY;
  const tree = await resolveDesignMediaUrls(page(), { lookup: publicLookup });
  for (const id of ["img-intent", "img-empty", "img-relative", "img-404"]) {
    const node = find(tree, id);
    assert.ok(isFallbackSrc(node.content?.src), `${id}: fallback surface`);
    assert.ok(node.content?.alt, `${id}: keeps alt text`);
  }
  assert.equal(find(tree, "img-ok").content?.src, "https://img.example/ok.png", "a URL that serves an image stays");
  const heroStops = assertReadableOnCover(tree, "hero", ["hero-title", "hero-sub"]);
  const bandStops = assertReadableOnCover(tree, "band", ["band-quote"]);
  const dark = (hex: string) => contrastRatio(parseColor(hex)!, { r: 255, g: 255, b: 255, a: 1 }) > 4.5;
  assert.ok(heroStops.every((stop) => dark(stop.color)), "white text → dark surface");
  assert.ok(bandStops.every((stop) => !dark(stop.color)), "dark text → light surface");
  assert.deepEqual(fallbackStops("dark", treeAccent(page())).length, 2);

  const doc = designNodeToHTML(tree, { outputMode: "document" });
  assert.ok(!/src=""/.test(doc), "export has no empty image sources");
  assert.ok(!/photo:/.test(doc), "export has no unresolved photo intents");
  assert.ok(!/\/images\/gallery\.jpg/.test(doc), "export has no relative image paths");
  console.log("[proof] 1, 3, 4. no key: 4 images → fallback surfaces, map URL kept, hero (white text) on a dark gradient, quote (dark text) on a light one, export clean");
}

async function testWithKey() {
  process.env.LUMMI_API_KEY = "proof-key";
  lummiQueries.length = 0;
  probed.length = 0;
  const tree = await resolveDesignMediaUrls(page(), { lookup: publicLookup });
  assert.match(find(tree, "img-intent").content!.src!, /^https:\/\/assets\.lummi\.ai\//, "photo intent resolves");
  assert.match(find(tree, "img-404").content!.src!, /Dinosaur%20skeleton/, "a 404 URL is searched again from its alt text");
  assert.match(find(tree, "img-relative").content!.src!, /Gallery%20of%20fossils/, "a relative path is searched from its alt text");
  assert.match(find(tree, "img-empty").content!.src!, /^data:image\/svg/, "an image with no src or intent gets the fallback");
  assert.match(find(tree, "hero").style.coverImage!, /^https:\/\/assets\.lummi\.ai\//, "cover intent resolves");
  assert.ok(probed.some((entry) => entry.includes("missing.png")), "model-written URLs are probed");
  assert.ok(!probed.some((entry) => entry.includes("lummi.ai")), "stock URLs are not probed");
  console.log(`[proof] 2. with a stock key: intents resolve; 404 and relative srcs re-searched (${lummiQueries.length} queries)`);
}

function imageTree(src: string): DesignNode {
  return {
    id: "root",
    type: "frame",
    name: "Page",
    style: { display: "flex", width: 1440 },
    children: [{ id: "img", type: "image", name: "Photo", style: { width: 640, height: 400 }, content: { src, alt: "Photo" } }],
  };
}

async function testProbeAddresses() {
  delete process.env.LUMMI_API_KEY;
  const refused = [
    "http://127.0.0.1:8080/internal/admin?secret=1",
    "https://localhost/internal.png",
    "https://10.0.0.5/x.png",
    "https://169.254.169.254/latest/meta-data.png",
    "http://img.example/ok.png",
  ];
  for (const src of refused) {
    requests.length = 0;
    const tree = await resolveDesignMediaUrls(imageTree(src), { lookup: publicLookup });
    assert.deepEqual(requests, [], `${src}: no request is made`);
    assert.ok(isFallbackSrc(find(tree, "img").content?.src), `${src}: fallback surface`);
  }

  requests.length = 0;
  const redirected = await resolveDesignMediaUrls(imageTree("https://img.example/to-loopback.png"), { lookup: publicLookup });
  assert.deepEqual(requests, ["https://img.example/to-loopback.png"], "only the first hop is requested; the loopback Location is not");
  assert.ok(isFallbackSrc(find(redirected, "img").content?.src), "a redirect to loopback gets the fallback");

  requests.length = 0;
  const moved = await resolveDesignMediaUrls(imageTree("https://img.example/moved.png"), { lookup: publicLookup });
  assert.deepEqual(requests, ["https://img.example/moved.png", "https://cdn.example/ok.png"], "a redirect to a public https host is followed");
  assert.equal(find(moved, "img").content?.src, "https://img.example/moved.png", "a URL that redirects to a public image stays");
  console.log(`[proof] 5. probe: ${refused.length} loopback/localhost/private/http URLs → fallback with 0 requests; redirect to loopback stops at hop 1; redirect to public https followed`);
}

async function main() {
  await testWithoutKey();
  await testWithKey();
  await testProbeAddresses();
  console.log("media-fallback proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
