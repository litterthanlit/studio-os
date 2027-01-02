/**
 * Proof — agent-written and model-written designs cannot run script or reach private
 * addresses when rendered or exported (plan 016).
 *
 * Pure cases 1 to 8a (always run): URL scheme allowlists, class tokens, private-address
 * checks, exporter escaping, the style filter on agent-written trees, and content policy
 * insertion.
 * Case 8g (always runs): the server-side fetch the render browser depends on.
 * Chromium cases 8b to 8f, 8h to 8k and 9: the server browser runs no page script and opens no
 * connection to a loopback server, not even for loads the request filter never sees
 * (prerender, preconnect, meta refresh, frames); allowed files are fetched by the server and
 * handed over, redirects included (a redirected font loads); per-page fetch limits hold;
 * WebRTC sends no UDP; and an ordinary tree still
 * renders with its fonts and a public image loaded. They fail the proof when no browser is
 * found. Only an explicit STUDIO_OS_DISABLE_SCREENSHOT=true (CI, which has no Chromium)
 * skips them, with a SKIP line. Case 9 also prints SKIP for its font and image checks when
 * the font and image hosts are unreachable from this machine.
 *
 * Case 8l (always runs): DNS rebinding: `fetchPublicResource` connects through `pinnedLookup`,
 * so a name that is public at the check and private at connect time gets no socket.
 * Case 8m (always runs): a cancelled compressed body closes its connection, through the response
 * wiring of the real transport and through the call's abort.
 * Case 10 (always runs): `decideRequest`, the request filter as a pure function, for every policy.
 * Chromium case 10b: a "public-site" page (scripts on) loaded from a public https address reaches
 * no loopback listener by fetch, XHR, WebSocket, image, navigation or a redirect hop.
 *
 * Run: npm run proof:render-lockdown
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { existsSync, readFileSync } from "node:fs";
import { createServer, get as httpGet, type IncomingMessage } from "node:http";
import { createGunzip, createGzip } from "node:zlib";
import { Readable } from "node:stream";
import https from "node:https";
import { createServer as createTcpServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { DesignNode } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { collectDesignFontFamilies } from "../lib/canvas/font-links";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { walkDesignTree } from "../lib/canvas/design-node";
import { safeClassToken, safeImageSrc, safeLinkHref } from "../lib/security/safe-url";
import { isPrivateAddress, isPublicHttpsUrl, type AddressLookup } from "../lib/security/public-address";
import { buildRenderDocument, renderCspMetaTag, renderDesignTree, renderDocument, withRenderCsp } from "../lib/render/render";
import { chromiumPackUrl, decideRequest, launchRenderBrowser, lockDownPage, setContentAndWaitForIdle, type RenderNetworkPolicy } from "../lib/render/browser";
import { decodedResponse, fetchPublicResource, pinnedHttpsTransport, pinnedLookup, type PublicTransport } from "../lib/render/public-fetch";
import sharp from "sharp";
import type { Page } from "puppeteer-core";

function log(message: string) {
  console.log(`[proof:render-lockdown] ${message}`);
}

// 1. safeLinkHref
function checkSafeLinkHref() {
  for (const ok of ["https://a.test/x", "mailto:a@b.test", "tel:+1", "/pricing", "#top", "pricing"]) {
    assert.equal(safeLinkHref(ok), ok, `safeLinkHref keeps ${ok}`);
  }
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.test/x", "/\\evil.example", "\\\\evil.example", "\\evil.example", "/\t/evil.example"]) {
    assert.equal(safeLinkHref(bad), null, `safeLinkHref rejects ${JSON.stringify(bad)}`);
  }
  log("1. safeLinkHref keeps http(s), mailto, tel and relative links; rejects script, data and protocol-relative links (//, /\\, \\\\, \\, /<tab>/)");
}

// 2. safeImageSrc
function checkSafeImageSrc() {
  for (const ok of ["https://a.test/x.png", "/img/x.png", "data:image/png;base64,AAAA"]) {
    assert.equal(safeImageSrc(ok), ok, `safeImageSrc keeps ${ok}`);
  }
  for (const bad of ["javascript:x", "data:text/html,x", "file:///etc/passwd", "//evil.example/x.png", "/\\evil.example/x.png", "\\\\evil.example/x.png", "\\evil.example/x.png"]) {
    assert.equal(safeImageSrc(bad), "", `safeImageSrc rejects ${JSON.stringify(bad)}`);
  }
  log("2. safeImageSrc keeps https, relative and data:image; rejects javascript:, data:text/html, file: and protocol-relative addresses");
}

// 3. safeClassToken
function checkSafeClassToken() {
  assert.equal(safeClassToken("hero-1"), "hero-1");
  assert.equal(safeClassToken("Hero-Section-2-abc"), "Hero-Section-2-abc", "ids of [A-Za-z0-9-] give the same token as before");
  const token = safeClassToken('a" b<c>d{e}f');
  for (const ch of ['"', " ", "<", ">", "{", "}"]) {
    assert.ok(!token.includes(ch), `safeClassToken removes ${JSON.stringify(ch)}`);
  }
  assert.equal(safeClassToken("a.b"), "a_2e_b");
  assert.equal(safeClassToken("a_b"), "a_5f_b");
  assert.notEqual(safeClassToken("a.b"), safeClassToken("a_b"), "distinct ids give distinct tokens");

  // Two nodes whose ids collided before: only `a.b` has a mobile override.
  const collision = {
    id: "collide-root",
    type: "frame",
    name: "Root",
    style: {},
    children: [
      { id: "a.b", type: "text", name: "Dot", style: { fontSize: 20 }, responsiveOverrides: { mobile: { fontSize: 12 } }, content: { text: "dot" } },
      { id: "a_b", type: "text", name: "Underscore", style: { fontSize: 20 }, content: { text: "underscore" } },
    ],
  } as unknown as DesignNode;
  const html = designNodeToHTML(collision, { outputMode: "fragment", nodeIdAttributes: true });
  const styleBlock = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  const selectors = [...styleBlock.matchAll(/\.(dn-[A-Za-z0-9_-]+)\s*\{/g)].map((m) => m[1]);
  const classOf = (id: string) => html.match(new RegExp(`<p( class="([^"]*)")? data-node-id="${id}"`))?.[2] ?? null;
  const abClass = classOf("a.b");
  assert.ok(abClass && /^dn-[a-z0-9]+-m\d+$/.test(abClass), "the a.b element carries a mobile override class");
  assert.ok(selectors.includes(abClass), "the override block has a rule for the a.b class");
  assert.equal(html.match(new RegExp(`class="${abClass}"`, "g"))?.length ?? 0, 1, "the a.b class appears on only the a.b element");
  assert.equal(classOf("a_b"), null, "the a_b element carries no override class");
  log("3. safeClassToken keeps [A-Za-z0-9-] ids unchanged, encodes every other character as _hex_ (a.b -> a_2e_b, a_b -> a_5f_b); a mobile override on a.b selects only the a.b element");
}

// 4. isPrivateAddress
function checkIsPrivateAddress() {
  const privateAddresses = [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1",
    // IPv6 forms that carry a private IPv4 address, and site-local
    "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "::7f00:1", "::127.0.0.1", "2002:7f00:1::", "fec0::1", "::ffff:7f00:1",
    // IPv4-translated, and 192.0.0.0/24
    "::ffff:0:7f00:1", "192.0.0.8",
  ];
  for (const ip of privateAddresses) {
    assert.equal(isPrivateAddress(ip), true, `${ip} is private`);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:0808:0808", "64:ff9b::808:808", "2002:808:808::1", "::ffff:0:808:808", "192.0.1.1"]) {
    assert.equal(isPrivateAddress(ip), false, `${ip} is public`);
  }
  log("4. isPrivateAddress: loopback, private, link-local, site-local, CGNAT, 192.0.0.0/24, and mapped/translated/compatible/NAT64/6to4 forms of private IPv4 are private; public IPv4 in those forms is not");
}

// 5. isPublicHttpsUrl with a fake lookup
async function checkIsPublicHttpsUrl() {
  const fixed = (addresses: string[]): AddressLookup => async () => addresses;
  assert.equal(await isPublicHttpsUrl("https://a.test/x", fixed(["8.8.8.8"])), true);
  assert.equal(await isPublicHttpsUrl("https://a.test/x", fixed(["10.0.0.1"])), false);
  assert.equal(await isPublicHttpsUrl("https://a.test/x", fixed(["8.8.8.8", "10.0.0.1"])), false);

  let calls = 0;
  const counting: AddressLookup = async () => {
    calls++;
    return ["8.8.8.8"];
  };
  for (const url of ["http://a.test/x", "https://user:pw@a.test/x", "https://localhost/x", "https://127.0.0.1/x", "https://svc.internal/x"]) {
    assert.equal(await isPublicHttpsUrl(url, counting), false, `${url} is not a public https URL`);
  }
  assert.equal(calls, 0, "rejected URLs never reach the lookup");

  // A trailing dot names the same host: `localhost.` is `localhost`.
  const throwing: AddressLookup = async () => {
    throw new Error("ENOTFOUND");
  };
  const savedProxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://proxy.test:3128"; // the fallback that trusts the proxy is live
  try {
    for (const url of ["https://localhost./x", "https://foo.localhost./x", "https://svc.internal./x", "https://metadata.google.internal./x", "https://127.0.0.1./x"]) {
      calls = 0;
      assert.equal(await isPublicHttpsUrl(url, counting), false, `${url} is blocked by name`);
      assert.equal(calls, 0, `${url} never reaches the lookup`);
      assert.equal(await isPublicHttpsUrl(url, throwing), false, `${url} is false when the lookup throws`);
    }
    assert.equal(await isPublicHttpsUrl("https://a.test./x", fixed(["10.0.0.1"])), false, "a trailing-dot name that resolves privately is false");
    assert.equal(await isPublicHttpsUrl("https://unresolvable.test/x", throwing), true, "an unresolvable public-looking name is left to the proxy");
    delete process.env.HTTPS_PROXY;
    const savedLower = process.env.https_proxy;
    delete process.env.https_proxy;
    assert.equal(await isPublicHttpsUrl("https://unresolvable.test/x", throwing), false, "without a proxy an unresolvable name is false");
    if (savedLower !== undefined) process.env.https_proxy = savedLower;
  } finally {
    if (savedProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = savedProxy;
  }
  log("5. isPublicHttpsUrl: public resolution passes; any private address, http, credentials, localhost, a loopback IP and .internal fail without a lookup; trailing-dot names (localhost., foo.localhost., svc.internal., metadata.google.internal., 127.0.0.1.) are false with no lookup and with a failing lookup");
}

// 6. Exporter
function checkExporter() {
  const hostileId = 'evil" onmouseover="1</style><b>';
  const tree: DesignNode = {
    id: "lockdown-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      {
        id: hostileId,
        type: "text",
        name: "Text",
        style: { fontSize: 24 },
        responsiveOverrides: { mobile: { fontSize: 16 } },
        content: { text: "Hello", href: "javascript:alert(1)" },
      },
      {
        id: "cover-frame",
        type: "frame",
        name: "Cover",
        style: { coverImage: "https://a.test/c.png", coverPosition: 'center" onerror="1', width: 400, height: 200 },
        children: [],
      },
    ],
  };
  const html = designNodeToHTML(tree, { outputMode: "document", nodeIdAttributes: true });
  assert.ok(!html.includes('onmouseover="'), "no onmouseover attribute");
  assert.ok(!html.includes('onerror="'), "no onerror attribute");
  assert.ok(!html.includes("</style><b>"), "no early style close");
  assert.ok(!html.includes("javascript:"), "no javascript: link");
  const opened = html.match(/<style[\s>]/g)?.length ?? 0;
  const closed = html.match(/<\/style>/g)?.length ?? 0;
  assert.ok(opened >= 2, "document has the base style block and the override block");
  assert.equal(closed, opened, "exactly one </style> per <style>");
  assert.ok(!html.includes("<a "), "the text node with an unsafe link renders without <a>");
  assert.ok(html.includes('src="https://a.test/c.png"'), "the safe cover image is kept");

  // 6b. A stored node type is never written as markup.
  const hostileType = {
    id: "type-root",
    type: "frame",
    name: "Root",
    style: {},
    children: [{ id: "unknown", type: "--><script>alert(1)</script><!--", name: "U", style: {} }],
  } as unknown as DesignNode;
  for (const nodeIdAttributes of [false, true]) {
    const typeHtml = designNodeToHTML(hostileType, { outputMode: "document", nodeIdAttributes });
    assert.ok(!/<script/i.test(typeHtml), `a hostile node type writes no <script> (nodeIdAttributes=${nodeIdAttributes})`);
  }

  // 6c. Non-string content exports instead of throwing.
  const nonStrings = {
    id: "nonstring-root",
    type: "frame",
    name: "Root",
    style: {},
    children: [
      { id: "ns-text", type: "text", name: "T", style: {}, content: { text: 7, kicker: 5 } },
      { id: "ns-image", type: "image", name: "I", style: {}, content: { src: "/x.png", alt: {} } },
      { id: "ns-button", type: "button", name: "B", style: {}, content: { label: {} } },
      // Non-string ids, with and without a mobile override (the class-token path).
      { id: 5, type: "text", name: "Num", style: {}, responsiveOverrides: { mobile: { fontSize: 12 } }, content: { text: "five" } },
      { id: null, type: "frame", name: "Null", style: {}, children: [] },
      { id: {}, type: "text", name: "Obj", style: {}, responsiveOverrides: { mobile: { fontSize: 12 } }, content: { text: "obj" } },
    ],
  } as unknown as DesignNode;
  let nonStringHtml = "";
  assert.doesNotThrow(() => {
    nonStringHtml = designNodeToHTML(nonStrings, { outputMode: "document", nodeIdAttributes: true });
  }, "kicker: 5, alt: {}, label: {}, text: 7 and ids 5, null, {} export");
  assert.ok(!/<script/i.test(nonStringHtml), "non-string values write no <script>");
  assert.equal(nonStringHtml.match(/<style[\s>]/g)?.length ?? 0, nonStringHtml.match(/<\/style>/g)?.length ?? 0, "style blocks stay balanced");
  assert.ok(/class="dn-[a-z0-9]+-m\d+" data-node-id="5"/.test(nonStringHtml) && /class="dn-[a-z0-9]+-m\d+" data-node-id="\[object Object\]"/.test(nonStringHtml), "non-string ids get safe sequential override classes without throwing or injecting markup");

  // 6d. Hostile SVG node cannot inject <script>, <foreignObject>, <use>, <image>, event handlers, or url().
  const hostileSvg: DesignNode = {
    id: "svg-lockdown-root",
    type: "frame",
    name: "Root",
    style: {},
    children: [
      {
        id: "hostile-svg-markup",
        type: "svg",
        name: "Bad SVG",
        style: { width: 80, height: 80 },
        content: {
          svgMarkup: `<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(1)</script><foreignObject><iframe src="http://127.0.0.1/secret"></iframe></foreignObject><use href="https://evil.test/x.svg#a" /><image href="http://169.254.169.254/latest" /><path d="M0 0 L24 24" stroke="#111" onclick="alert(2)" /></svg>`,
        },
      },
    ],
  };
  const svgHtml = designNodeToHTML(hostileSvg, { outputMode: "document", nodeIdAttributes: true });
  assert.ok(!/<script|<foreignObject|<use\b|<image\b|onload=|onclick=|127\.0\.0\.1|169\.254\.169\.254|evil\.test/i.test(svgHtml), "hostile svg node strips scripts, foreignObject, use, image, handlers, and URLs");
  assert.ok(svgHtml.includes('<path d="M0 0 L24 24" stroke="#111" />'), "safe path survives SVG sanitization");

  log("6. exporter: hostile id, cover position and javascript: link cannot add attributes, close the style block or link; hostile node type & hostile svg write no script/foreignObject/use/image; non-string kicker, alt, label, text and ids export safely");
}

// 7. Agent-written trees go through the style filter
function checkAgentTrees() {
  const tree: DesignNode = {
    id: "agent-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: 1440, background: "#FFFFFF" },
    children: [
      {
        id: "agent-url",
        type: "frame",
        name: "Url",
        style: { display: "flex", background: "url(https://a.test/x)" },
        children: [],
      },
      {
        id: "agent-expression",
        type: "text",
        name: "Expression",
        style: { fontSize: 16 },
        responsiveOverrides: { mobile: { background: "expression(1)" } },
        content: { text: "Hi" },
      },
    ],
  };
  const { state, errors } = applyCanvasAgentOperations(null, [
    { type: "add_artboard", name: "Lockdown", breakpoint: "desktop", tree },
  ]);
  assert.equal(errors.length, 0, `add_artboard applied: ${errors.join("; ")}`);
  const artboard = state.items.find((item) => item.kind === "artboard");
  assert.ok(artboard, "artboard stored");
  const stored = getNodeTree(artboard);
  assert.ok(stored, "artboard has a tree");
  const serialized = JSON.stringify(stored);
  assert.ok(!serialized.includes("url("), "url( style value removed");
  assert.ok(!serialized.includes("expression("), "expression( override removed");
  let rootBackground: unknown;
  walkDesignTree(stored, (node) => {
    if (node.id === "agent-root") rootBackground = node.style.background;
  });
  assert.equal(rootBackground, "#FFFFFF", "an ordinary background is kept");
  log("7. add_artboard strips url( from style and expression( from mobile overrides; keeps #FFFFFF");
}

function ensureChromium(): void {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return;
  try {
    const path = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(path)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = path;
      return;
    }
  } catch {
    // no Playwright browser
  }
  if (["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync)) return;
  throw new Error("No Chromium found: this proof requires a browser (set PUPPETEER_EXECUTABLE_PATH)");
}

// 8. The server browser runs no script and makes no request to a loopback server
function checkCspInsertion() {
  const design = renderCspMetaTag("design");
  const publicAssets = renderCspMetaTag("public-assets");
  assert.match(design, /style-src 'unsafe-inline' https:\/\/fonts\.googleapis\.com https:\/\/api\.fontshare\.com;/);
  assert.match(publicAssets, /style-src 'unsafe-inline' https:;/, "public-assets allows the https stylesheets its filter allows");
  assert.match(publicAssets, /script-src 'none'/);

  const withHead = withRenderCsp("<!DOCTYPE html><html lang=\"en\"><HEAD><title>x</title></HEAD><body></body></html>");
  assert.ok(withHead.startsWith(`<!DOCTYPE html>${design}`), "the policy goes directly after the doctype");
  const noDoctype = withRenderCsp("<p>x</p>");
  assert.ok(noDoctype.startsWith(design), "without a doctype the policy goes first");
  const built = buildRenderDocument({ id: "r", type: "frame", name: "R", style: {} } as DesignNode);
  assert.ok(built.includes(design), "buildRenderDocument carries the policy");
  assert.ok(withRenderCsp(built).startsWith(`<!DOCTYPE html>${design}`), "a policy already in the document is not trusted: the tag is inserted again");
  const commentFirst = "<!-- note --><?xml version=\"1.0\"?>\n<!DOCTYPE html><html><head></head></html>";
  assert.ok(withRenderCsp(commentFirst).startsWith(`<!-- note --><?xml version="1.0"?>\n<!DOCTYPE html>${design}`), "comments and an XML prolog before the doctype keep the doctype first");
  assert.ok(withRenderCsp(` <!DOCTYPE html><p>x`).startsWith(design), "NBSP is not HTML whitespace: the tag goes first");
  assert.ok(withRenderCsp(`<!--> x --><!DOCTYPE html><p>x`).startsWith(design), "a comment the parser closes at <!--> is not stretched to a later -->");
  log("8a. CSP: design and public-assets policies differ only in style-src; inserted after an honoured doctype (comments and <?xml?> may precede it), else first; buildRenderDocument carries it; an existing copy is not trusted");
}

async function checkBrowserLockdown() {
  let requests = 0;
  let connections = 0;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    requests++;
    paths.push(req.url ?? "");
    const type = req.url?.endsWith(".css") ? "text/css" : req.url?.endsWith(".js") ? "text/javascript" : "image/png";
    res.writeHead(200, { "content-type": type });
    res.end("");
  });
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const loopback = `http://127.0.0.1:${port}`;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 750));
  const reset = () => {
    requests = 0;
    connections = 0;
    paths.length = 0;
  };
  try {
    // 8b. Script and plain loopback loads.
    const html = `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="${loopback}/a.css">
</head><body>
<div data-node-id="box" style="width:200px;height:50px">x</div>
<img src="${loopback}/a.png">
<script>document.querySelector('[data-node-id="box"]').style.width = '777px'</script>
<script src="${loopback}/a.js"></script>
</body></html>`;
    const rendered = await renderDocument({ html, fontFamilies: [] });
    await settle();
    assert.equal(requests, 0, `the loopback server received no request (got ${paths.join(", ")})`);
    assert.equal(connections, 0, "the loopback server received no TCP connection");
    assert.ok(rendered.nodes.box, "the box was measured");
    assert.equal(rendered.nodes.box.box.width, 200, "inline script did not run");
    assert.match(rendered.png, /^data:image\/png;base64,/);
    log(`8b. renderDocument: no script ran (box stays 200px), 0 HTTP requests, ${connections} TCP connections, a PNG came back`);

    // 8c. Raw documents: loads the request filter does not see (prefetch) are stopped by the
    // policy renderDocument inserts, with a <head>, without one, and behind a commented <head>.
    const loads = `<link rel="prefetch" href="${loopback}/prefetch">
<link rel="stylesheet" href="${loopback}/raw.css">
<style>.bg { background-image: url(${loopback}/css-url.png); width: 10px; height: 10px; }</style>`;
    const body = `<div data-node-id="box" class="bg" style="width:200px;height:50px">x</div><img src="${loopback}/raw.png">`;
    const rawDocuments: Record<string, string> = {
      "with <head>": `<!DOCTYPE html><html><head>${loads}</head><body>${body}</body></html>`,
      "without <head>": `<!DOCTYPE html>${loads}${body}`,
      "commented <head> first": `<!DOCTYPE html><!--<head>--><html><head>${loads}</head><body>${body}</body></html>`,
      // Not HTML whitespace before the doctype: a BOM and a no-break space.
      "BOM first": `﻿<!DOCTYPE html><html><head>${loads}</head><body>${body}</body></html>`,
      "NBSP first": ` <!DOCTYPE html><html><head>${loads}</head><body>${body}</body></html>`,
      // The exact policy tag as attribute text, where it does nothing.
      "policy inside an <html> attribute": `<!DOCTYPE html><html a=">${renderCspMetaTag("design")}"><head>${loads}</head><body>${body}</body></html>`,
      "policy inside a <head> attribute": `<!DOCTYPE html><html><head a=">${renderCspMetaTag("design")}">${loads}</head><body>${body}</body></html>`,
    };
    for (const [label, rawHtml] of Object.entries(rawDocuments)) {
      reset();
      const raw = await renderDocument({ html: rawHtml, fontFamilies: [] });
      await settle();
      assert.equal(requests, 0, `${label}: prefetch, stylesheet, image and CSS url() made no HTTP request (got ${paths.join(", ")})`);
      assert.equal(connections, 0, `${label}: no TCP connection reached the loopback server`);
      assert.ok(raw.nodes.box, `${label}: the box was measured`);
      log(`8c. raw document ${label}: prefetch, stylesheet, <img> and CSS url() to loopback: 0 HTTP requests, ${connections} TCP connections`);
    }

    // 8d. `localhost.` (trailing dot) through renderDesignTree: image src and cover image.
    reset();
    const dotted = `https://localhost.:${port}`;
    const tree = {
      id: "dot-root",
      type: "frame",
      name: "Root",
      style: { display: "flex", flexDirection: "column", width: 600 },
      children: [
        { id: "dot-image", type: "image", name: "I", style: { width: 10, height: 10 }, content: { src: `${dotted}/tree.png` } },
        { id: "dot-cover", type: "frame", name: "C", style: { width: 10, height: 10, coverImage: `${dotted}/cover.png` }, children: [] },
      ],
    } as unknown as DesignNode;
    await renderDesignTree(tree, { width: 600, height: 200 });
    await settle();
    assert.equal(connections, 0, `https://localhost.:PORT images opened no connection (got ${connections})`);
    assert.equal(requests, 0, "https://localhost.:PORT images made no request");
    log("8d. renderDesignTree with https://localhost.:PORT image and cover: 0 TCP connections, 0 HTTP requests");

    // 8e. Loads the request filter never sees: speculative loads, meta refresh, frames.
    // Counted at the listener, since these produce no Puppeteer request events. Every
    // document runs before any assert, so one failure does not hide the others.
    const named = `http://localhost:${port}`;
    const unseen: Record<string, string> = {
      "prerender in head": `<!DOCTYPE html><html><head><link rel="prerender" href="${loopback}/prerender-head"></head><body><div data-node-id="box">x</div></body></html>`,
      "prerender in body": `<!DOCTYPE html><html><head></head><body><link rel="prerender" href="${loopback}/prerender-body"><div data-node-id="box">x</div></body></html>`,
      "prerender to localhost": `<!DOCTYPE html><html><head><link rel="prerender" href="${named}/prerender-localhost"></head><body><div data-node-id="box">x</div></body></html>`,
      "prefetch prerender": `<!DOCTYPE html><html><head><link rel="prefetch prerender" href="${loopback}/prefetch-prerender"></head><body><div data-node-id="box">x</div></body></html>`,
      preconnect: `<!DOCTYPE html><html><head><link rel="preconnect" href="${loopback}"></head><body><div data-node-id="box">x</div></body></html>`,
      "dns-prefetch": `<!DOCTYPE html><html><head><link rel="dns-prefetch" href="${loopback}"></head><body><div data-node-id="box">x</div></body></html>`,
      "meta refresh": `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${loopback}/refresh"></head><body><div data-node-id="box">x</div></body></html>`,
      iframe: `<!DOCTYPE html><html><head></head><body><iframe src="${loopback}/frame"></iframe><div data-node-id="box">x</div></body></html>`,
      object: `<!DOCTYPE html><html><head></head><body><object data="${loopback}/obj"></object><div data-node-id="box">x</div></body></html>`,
    };
    const unseenResults: Array<{ label: string; http: number; tcp: number; paths: string[] }> = [];
    for (const [label, rawHtml] of Object.entries(unseen)) {
      reset();
      await renderDocument({ html: rawHtml, fontFamilies: [] });
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      unseenResults.push({ label, http: requests, tcp: connections, paths: [...paths] });
    }
    for (const result of unseenResults) log(`8e. ${result.label}: http=${result.http} tcp=${result.tcp}`);
    for (const result of unseenResults) {
      assert.equal(result.http, 0, `8e ${result.label}: no HTTP request reached the listener (got ${result.paths.join(", ")})`);
      assert.equal(result.tcp, 0, `8e ${result.label}: no TCP connection reached the listener`);
    }
    log("8e. prerender (head, body, localhost, prefetch prerender), preconnect, dns-prefetch, meta refresh, iframe, object: 0 HTTP requests, 0 TCP connections");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// 8f to 8i. Allowed files are fetched by the server and handed to the page.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Every name resolves to a public address. */
const publicLookup: AddressLookup = async () => ["93.184.216.34"];

type FetchStub = (url: string, init: RequestInit) => Promise<Response>;

/** The GET goes through `globalThis.fetch`, which `withFetch` replaces with a stub. */
const viaGlobalFetch: PublicTransport = (url, init) => globalThis.fetch(url, init);

async function withFetch<T>(stub: FetchStub, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    stub(input instanceof Request ? input.url : String(input), init ?? {})) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

/** A page under `lockDownPage` with every name resolving to a public address. */
async function withLockedPage<T>(policy: RenderNetworkPolicy, run: (page: Page) => Promise<T>): Promise<T> {
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await lockDownPage(page, policy, { lookup: publicLookup, transport: viaGlobalFetch });
    return await run(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

const imageWidths = (page: Page) =>
  page.evaluate(() => Object.fromEntries([...document.images].map((img) => [img.id, img.naturalWidth])));

const png = () => new Response(new Uint8Array(PNG_1X1), { status: 200, headers: { "content-type": "image/png" } });
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkRedirectToLoopback() {
  let requests = 0;
  let connections = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG_1X1);
  });
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const loopback = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const widths = await withFetch(
      async (url) => {
        if (url === "https://img.invalid/a.png") return new Response(null, { status: 302, headers: { location: `${loopback}/x` } });
        if (url === "https://img.invalid/ok.png") return png();
        return new Response(null, { status: 404 });
      },
      () =>
        withLockedPage("design", async (page) => {
          await setContentAndWaitForIdle(page, `<!DOCTYPE html><img id="bounce" src="https://img.invalid/a.png"><img id="ok" src="https://img.invalid/ok.png">`, 20_000);
          return imageWidths(page);
        }),
    );
    await delay(750);
    assert.equal(requests, 0, "a public image that redirects to loopback made no request there");
    assert.equal(connections, 0, "a public image that redirects to loopback opened no connection there");
    assert.equal(widths.bounce, 0, "the redirected image did not load");
    assert.equal(widths.ok, 1, "an allowed image handed over by the server loads (naturalWidth 1)");
    log("8f. a public image answering 302 to http://127.0.0.1:PORT: 0 HTTP requests, 0 TCP connections, not loaded; an allowed image handed over by the server loads");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function checkPublicFetch() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const recording = (respond: FetchStub): FetchStub => async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  const ok = recording(async () => png());
  const url = "https://img.invalid/a.png";

  // A private address: refused, no request.
  calls.length = 0;
  const privateResult = await withFetch(ok, () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, lookup: async () => ["10.0.0.1"] }));
  assert.deepEqual(privateResult, { ok: false, reason: "refused" });
  assert.equal(calls.length, 0, "a private address makes no request");

  // A name that cannot be resolved: refused, with and without HTTPS_PROXY.
  const unresolvable: AddressLookup = async () => {
    throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  };
  const savedProxy = { HTTPS_PROXY: process.env.HTTPS_PROXY, https_proxy: process.env.https_proxy };
  try {
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    calls.length = 0;
    assert.deepEqual(await withFetch(ok, () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, lookup: unresolvable })), { ok: false, reason: "refused" });
    assert.equal(calls.length, 0, "an unresolvable name makes no request without HTTPS_PROXY");
    process.env.HTTPS_PROXY = "http://proxy.invalid:3128";
    assert.equal(await isPublicHttpsUrl(url, unresolvable), true, "control: isPublicHttpsUrl lets an unresolvable name through behind a proxy");
    assert.deepEqual(await withFetch(ok, () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, lookup: unresolvable })), { ok: false, reason: "refused" });
    assert.equal(calls.length, 0, "an unresolvable name makes no request with HTTPS_PROXY set");
  } finally {
    for (const [key, value] of Object.entries(savedProxy)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  // A redirect comes back as a redirect, absolute, after exactly one request.
  calls.length = 0;
  const redirected = await withFetch(
    recording(async () => new Response(null, { status: 302, headers: { location: "/moved.png" } })),
    () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, lookup: publicLookup }),
  );
  assert.deepEqual(redirected, { ok: true, status: 302, location: "https://img.invalid/moved.png" });
  assert.equal(calls.length, 1, "a redirect is not followed");

  // Bodies past maxBytes: counted while streaming, and by content-length before reading.
  const streamed = await withFetch(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < 3; i++) controller.enqueue(new Uint8Array(1_000));
            controller.close();
          },
        }),
      ),
    () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 2_500, lookup: publicLookup }),
  );
  assert.deepEqual(streamed, { ok: false, reason: "too-large" }, "a streamed body over maxBytes");
  const declared = await withFetch(
    async () => new Response("small", { headers: { "content-length": "999999" } }),
    () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 100, lookup: publicLookup }),
  );
  assert.deepEqual(declared, { ok: false, reason: "too-large" }, "a content-length over maxBytes");
  const fits = await withFetch(ok, () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: PNG_1X1.length, lookup: publicLookup }));
  assert.ok(fits.ok && "body" in fits && fits.body.equals(PNG_1X1), "control: a body of exactly maxBytes is returned whole");

  // A response that never finishes fails at the deadline.
  const started = Date.now();
  const stalled = await withFetch(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(10));
          },
        }),
      ),
    () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, timeoutMs: 300, lookup: publicLookup }),
  );
  const stalledMs = Date.now() - started;
  assert.deepEqual(stalled, { ok: false, reason: "failed" }, "a body that never ends");
  assert.ok(stalledMs < 2_000, `the stalled body failed at the deadline (${stalledMs} ms)`);
  const hung = await withFetch(
    (_url, init) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    () => fetchPublicResource(url, { transport: viaGlobalFetch, maxBytes: 1024, timeoutMs: 300, lookup: publicLookup }),
  );
  assert.deepEqual(hung, { ok: false, reason: "failed" }, "a request that never answers");

  // Only user-agent and accept, no cache, no redirect following.
  calls.length = 0;
  await withFetch(ok, () => fetchPublicResource(url, { transport: viaGlobalFetch, userAgent: "UA/1", accept: "image/*", maxBytes: 1024, lookup: publicLookup }));
  assert.equal(calls.length, 1);
  const sent = calls[0]!.init;
  assert.deepEqual([...new Headers(sent.headers).keys()].sort(), ["accept", "user-agent"], "only user-agent and accept are sent");
  assert.equal(new Headers(sent.headers).get("user-agent"), "UA/1");
  assert.equal(sent.cache, "no-store");
  assert.equal(sent.redirect, "manual");
  log(
    "8g. fetchPublicResource: private address and unresolvable name (with and without HTTPS_PROXY) make no request; 302 returned as a location after one request; " +
      `streamed and declared bodies over maxBytes are too-large; a stalled body (${stalledMs} ms) and a hung request fail at the deadline; only user-agent and accept, cache no-store, redirect manual`,
  );
}

async function checkStylesheetRedirectBase() {
  const seen: string[] = [];
  await withFetch(
    async (url) => {
      seen.push(url);
      if (url === "https://site.invalid/style.css") return new Response(null, { status: 301, headers: { location: "https://cdn.invalid/v2/style.css" } });
      if (url === "https://cdn.invalid/v2/style.css") return new Response(".x{background:url(img.png);width:10px;height:10px}", { headers: { "content-type": "text/css" } });
      if (url.endsWith("/img.png")) return png();
      return new Response(null, { status: 404 });
    },
    () =>
      withLockedPage("public-assets", async (page) => {
        await setContentAndWaitForIdle(page, `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://site.invalid/style.css"></head><body><div class="x"></div></body></html>`, 20_000);
      }),
  );
  const at = seen.indexOf("https://cdn.invalid/v2/style.css");
  assert.ok(at > 0, `the stylesheet redirect was followed by the browser (saw ${seen.join(", ")})`);
  assert.equal(seen[at + 1], "https://cdn.invalid/v2/img.png", `url(img.png) resolved against the redirected stylesheet (saw ${seen.join(", ")})`);
  assert.ok(!seen.includes("https://site.invalid/img.png"), "url(img.png) did not resolve against the first address");
  log(`8h. stylesheet 301 to https://cdn.invalid/v2/style.css: its url(img.png) is fetched as https://cdn.invalid/v2/img.png (${seen.join(" -> ")})`);
}

async function checkFetchBudgets() {
  // 12 slow images on 12 hosts (so Chromium's own per-host limit plays no part): exactly 6
  // fetches in flight at the peak. A raised limit, or a byte budget that gates first, fails this.
  let current = 0;
  let peak = 0;
  const slowWidths = await withFetch(
    async () => {
      current++;
      peak = Math.max(peak, current);
      await delay(250);
      current--;
      return png();
    },
    () =>
      withLockedPage("design", async (page) => {
        const images = Array.from({ length: 12 }, (_, i) => `<img id="i${i}" src="https://img${i}.invalid/slow.png">`).join("");
        await setContentAndWaitForIdle(page, `<!DOCTYPE html>${images}`, 20_000);
        return imageWidths(page);
      }),
  );
  assert.equal(peak, 6, `exactly 6 fetches in flight at the peak (peak ${peak})`);
  assert.equal(Object.values(slowWidths).filter((width) => width > 0).length, 12, "all 12 images loaded");

  // Five stalled images and one small one: the small one takes the sixth slot at once, and the
  // stalled ones end at the fetch deadline (8 s), inside the page's 20 s idle timeout.
  const pageStart = Date.now();
  let smallStartedMs = -1;
  const stalledEndedMs: number[] = [];
  const stallWidths = await withFetch(
    (url, init) => {
      if (url.includes("small")) {
        smallStartedMs = Date.now() - pageStart;
        return Promise.resolve(png());
      }
      return new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => {
          stalledEndedMs.push(Date.now() - pageStart);
          reject(new Error("aborted"));
        }),
      );
    },
    () =>
      withLockedPage("design", async (page) => {
        const stalled = Array.from({ length: 5 }, (_, i) => `<img id="s${i}" src="https://stall${i}.invalid/a.png">`).join("");
        await setContentAndWaitForIdle(page, `<!DOCTYPE html>${stalled}<img id="small" src="https://small.invalid/a.png">`, 20_000);
        return imageWidths(page);
      }),
  );
  assert.ok(smallStartedMs >= 0 && smallStartedMs < 2_000, `the small image started without waiting on the stalled ones (${smallStartedMs} ms)`);
  assert.equal(stallWidths.small, 1, "the small image loaded");
  assert.equal(stalledEndedMs.length, 5, "every stalled fetch ended");
  assert.ok(Math.max(...stalledEndedMs) < 12_000, `stalled fetches ended at their deadline (${stalledEndedMs.join(", ")} ms)`);

  // Six 7.5 MB images (45 MB) against the 40 MB page total, counted as bytes arrive.
  const big = Buffer.concat([PNG_1X1, Buffer.alloc(7.5 * 1024 * 1024 - PNG_1X1.length)]);
  let bigPeak = 0;
  let bigCurrent = 0;
  const bigWidths = await withFetch(
    async () => {
      bigCurrent++;
      bigPeak = Math.max(bigPeak, bigCurrent);
      await delay(100);
      bigCurrent--;
      return new Response(new Uint8Array(big), { headers: { "content-type": "image/png" } });
    },
    () =>
      withLockedPage("design", async (page) => {
        const images = Array.from({ length: 6 }, (_, i) => `<img id="b${i}" src="https://big${i}.invalid/a.png">`).join("");
        await setContentAndWaitForIdle(page, `<!DOCTYPE html>${images}`, 20_000);
        return imageWidths(page);
      }),
  );
  const loaded = Object.values(bigWidths).filter((width) => width > 0).length;
  assert.equal(bigPeak, 6, `all six large fetches ran at once: nothing is reserved in advance (peak ${bigPeak})`);
  assert.equal(loaded, 5, `the images within the 40 MB total loaded and the one past it did not (${loaded} of 6)`);
  log(
    `8i. budgets: 12 slow images on 12 hosts, peak ${peak} fetches in flight (limit 6), all loaded; ` +
      `5 stalled + 1 small: the small one started at ${smallStartedMs} ms, stalled ones ended at ${Math.min(...stalledEndedMs)}-${Math.max(...stalledEndedMs)} ms; ` +
      `six 7.5 MB images: peak ${bigPeak} in flight, ${loaded} loaded within the 40 MB page total`,
  );
}

// 8j. A font behind a redirect loads. Fonts load in CORS mode, so the redirect handed to the
// page needs access-control-allow-origin as much as the file does.
const FONT_FILE = readFileSync("node_modules/geist/dist/fonts/geist-sans/Geist-Regular.woff2");
const fontPage = `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://css.invalid/f.css"></head><body><p style="font-family:Redirected">Aa</p></body></html>`;

async function fontLoaded(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    await document.fonts.load('16px "Redirected"').catch(() => []);
    await document.fonts.ready;
    return [...document.fonts].some((face) => face.family.replace(/["']/g, "") === "Redirected" && face.status === "loaded");
  });
}

async function checkRedirectedFont() {
  const seen: string[] = [];
  const loaded = await withFetch(
    async (url) => {
      seen.push(url);
      if (url === "https://css.invalid/f.css") {
        return new Response(`@font-face{font-family:"Redirected";src:url(https://a.invalid/f.woff2) format("woff2")}`, { headers: { "content-type": "text/css" } });
      }
      if (url === "https://a.invalid/f.woff2") return new Response(null, { status: 302, headers: { location: "https://b.invalid/f.woff2" } });
      if (url === "https://b.invalid/f.woff2") return new Response(new Uint8Array(FONT_FILE), { headers: { "content-type": "font/woff2" } });
      return new Response(null, { status: 404 });
    },
    () =>
      withLockedPage("public-assets", async (page) => {
        await setContentAndWaitForIdle(page, fontPage, 20_000);
        return fontLoaded(page);
      }),
  );
  assert.ok(seen.includes("https://b.invalid/f.woff2"), `the font's redirect was followed (saw ${seen.join(", ")})`);
  assert.equal(loaded, true, "a font behind a 302 loads under lockDownPage");

  // Control: the same exchange without the header on the redirect. The font never loads and its
  // second address is never requested, which is what lockDownPage's header prevents.
  const withoutHeader: string[] = [];
  const controlLoaded = await (async () => {
    const browser = await launchRenderBrowser();
    try {
      const page = await browser.newPage();
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        const url = request.url();
        withoutHeader.push(url);
        const cors = { "access-control-allow-origin": "*" };
        if (url === "about:blank") void request.continue();
        else if (url === "https://css.invalid/f.css") {
          void request.respond({ status: 200, contentType: "text/css", body: `@font-face{font-family:"Redirected";src:url(https://a.invalid/f.woff2) format("woff2")}` });
        } else if (url === "https://a.invalid/f.woff2") void request.respond({ status: 302, headers: { location: "https://b.invalid/f.woff2" } });
        else if (url === "https://b.invalid/f.woff2") void request.respond({ status: 200, contentType: "font/woff2", headers: cors, body: FONT_FILE });
        else void request.abort("failed");
      });
      await setContentAndWaitForIdle(page, fontPage, 20_000);
      return await fontLoaded(page);
    } finally {
      await browser.close().catch(() => undefined);
    }
  })();
  assert.equal(controlLoaded, false, "control: without the header on the redirect the font does not load");
  assert.ok(!withoutHeader.includes("https://b.invalid/f.woff2"), "control: without the header the second address is never requested");
  log(`8j. a font whose file answers 302 to another host loads under lockDownPage (${seen.join(" -> ")}); control without access-control-allow-origin on the redirect: not loaded, second host never requested`);
}

// 8k. WebRTC sends no UDP. Script is on and lockDownPage is not used, to give WebRTC every chance.
async function checkWebRtcUdp() {
  const socket = createSocket("udp4");
  let packets = 0;
  socket.on("message", () => {
    packets++;
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent("<!DOCTYPE html><p>webrtc</p>");
    const gathered = await page.evaluate(async (stunPort: number) => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${stunPort}` }] });
      pc.createDataChannel("x");
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      const state = pc.iceGatheringState;
      pc.close();
      return state;
    }, port);
    await delay(500);
    assert.equal(packets, 0, `WebRTC sent no UDP packet to stun:127.0.0.1 (got ${packets})`);
    log(`8k. WebRTC with script on, STUN at 127.0.0.1: 0 UDP packets (ICE gathering ${gathered})`);
  } finally {
    await browser.close().catch(() => undefined);
    socket.close();
  }
}

// 9. An ordinary tree still renders
/** A small, colourful PNG on a public host (48 x 48). */
const PROBE_IMAGE = "https://www.gstatic.com/images/branding/product/1x/googleg_48dp.png";
const PROBE_TREE: DesignNode = {
  id: "probe-root",
  type: "frame",
  name: "Render probe",
  style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 48, right: 48, bottom: 48, left: 48 }, background: "#FFFFFF", width: 1440 },
  children: [
    {
      id: "probe-heading",
      type: "text",
      name: "Heading",
      style: { fontFamily: "Instrument Serif", fontSize: 64, foreground: "#1A1A1A" },
      content: { text: "Renderer probe" },
    },
    {
      id: "probe-body",
      type: "text",
      name: "Body",
      style: { fontFamily: "Geist", fontSize: 16, foreground: "#6B6B6B" },
      content: { text: "Server-side Chromium is rendering this tree." },
    },
    {
      id: "probe-image",
      type: "image",
      name: "Public image",
      style: { width: 48, height: 48 },
      content: { src: PROBE_IMAGE, alt: "Google logo" },
    },
  ],
};

/** The Geist stylesheet and the first font file it names (on fonts.gstatic.com) both answer. */
async function fontFilesReachable(): Promise<boolean> {
  try {
    const css = await fetch("https://fonts.googleapis.com/css2?family=Geist", { signal: AbortSignal.timeout(10_000) });
    if (!css.ok) return false;
    const fontUrl = (await css.text()).match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/)?.[1];
    return Boolean(fontUrl) && (await reachable(fontUrl!));
  } catch {
    return false;
  }
}

/** Reachable from Node, the way the server now fetches a design's files. */
async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    await res.arrayBuffer();
    return res.ok;
  } catch {
    return false;
  }
}

async function checkOrdinaryRender() {
  const result = await renderDesignTree(PROBE_TREE, { width: 1440, height: 400 });
  walkDesignTree(PROBE_TREE, (node) => {
    assert.ok(result.nodes[node.id], `box for ${node.id}`);
  });
  const families = collectDesignFontFamilies(PROBE_TREE);
  assert.ok(families.length > 0, "the probe tree names font families");
  for (const family of families) {
    assert.ok(result.fonts.some((check) => check.family === family), `font check for ${family}`);
  }
  const fontsLine = result.fonts.map((f) => `${f.family}=${f.loaded}`).join(", ");
  if (!(await fontFilesReachable()) || !(await reachable(PROBE_IMAGE))) {
    log(`9. renderDesignTree: boxes for every node; font checks ${fontsLine}`);
    console.log("[proof:render-lockdown] SKIP case 9 font and image loads (font or image host unreachable from this machine)");
    return;
  }
  assert.ok(result.fonts.every((font) => font.loaded), `every font loaded (${fontsLine})`);

  // The image's box holds the image's pixels, not the white page behind it.
  const box = result.nodes["probe-image"]!.box;
  const scale = result.viewport.deviceScaleFactor;
  const region = {
    left: Math.round(box.x * scale),
    top: Math.round(box.y * scale),
    width: Math.round(box.width * scale),
    height: Math.round(box.height * scale),
  };
  const pngBytes = Buffer.from(result.png.replace(/^data:image\/png;base64,/, ""), "base64");
  // stats() would describe the whole input, not the extracted region: read the region's pixels.
  const { data, info } = await sharp(pngBytes).extract(region).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let coloured = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) coloured++;
  }
  // The page around the box is white and grey text; only the logo is coloured.
  assert.ok(coloured > 100, `the public image rendered into its box (${coloured} coloured pixels)`);
  log(`9. renderDesignTree: boxes for every node; every font loaded (${fontsLine}); the public image rendered (${coloured} coloured pixels in its box)`);
}

// 8l. DNS rebinding: the address dialled is checked at connect time.
async function checkPinnedConnect() {
  // pinnedLookup, both callback forms.
  const call = (lookup: AddressLookup, options: object) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: unknown; family?: number }>((resolve) =>
      pinnedLookup(lookup)("h.invalid", options as never, ((error: NodeJS.ErrnoException | null, address: unknown, family?: number) =>
        resolve({ error, address, family })) as never),
    );
  const one = await call(async () => ["93.184.216.34"], {});
  assert.equal(one.error, null);
  assert.equal(one.address, "93.184.216.34");
  assert.equal(one.family, 4);
  const all = await call(async () => ["93.184.216.34", "2606:2800:220:1::"], { all: true });
  assert.deepEqual(all.address, [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1::", family: 6 }]);
  for (const addresses of [["10.0.0.1"], ["93.184.216.34", "127.0.0.1"], ["::1"], ["169.254.169.254"], []]) {
    for (const options of [{}, { all: true }]) {
      const result = await call(async () => addresses, options);
      assert.ok(result.error, `pinnedLookup refuses ${JSON.stringify(addresses)} (${JSON.stringify(options)})`);
    }
  }

  // A name that answers public twice (the two checks) and loopback at connect time.
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    let lookups = 0;
    const rebinding: AddressLookup = async () => (++lookups <= 2 ? ["93.184.216.34"] : ["127.0.0.1"]);
    const result = await fetchPublicResource(`https://rebind.invalid:${port}/x.png`, { maxBytes: 1024, timeoutMs: 3_000, lookup: rebinding });
    assert.deepEqual(result, { ok: false, reason: "refused" }, "refused at connect time");
    assert.equal(lookups, 3, "both up-front checks passed; the third lookup, at connect time, answered loopback");
    await delay(200);
    assert.equal(connections, 0, "no socket reached the loopback listener");

    // Control: the same request through an unpinned lookup does reach the listener.
    await new Promise<void>((resolve) => {
      const request = https.request(`https://rebind.invalid:${port}/x.png`, {
        lookup: ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) =>
          options?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4)) as never,
        agent: false,
      });
      request.on("error", () => resolve());
      request.end();
    });
    await delay(200);
    assert.equal(connections, 1, "control: an unpinned lookup to loopback opens a socket the listener sees");

    // The transport itself, with no up-front check: a private answer gets no socket either.
    connections = 0;
    const transport = pinnedHttpsTransport(async () => ["127.0.0.1"]);
    await assert.rejects(
      transport(`https://rebind.invalid:${port}/x`, { redirect: "manual", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(3_000), headers: {} }),
      (error: NodeJS.ErrnoException) => error.code === "EPRIVATEADDRESS",
    );
    await delay(200);
    assert.equal(connections, 0, "pinnedHttpsTransport alone opens no socket to a private answer");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  log("8l. DNS rebinding: pinnedLookup refuses any private address in both callback forms; a name public at both checks and loopback at connect time is refused with 0 sockets (control: an unpinned lookup opens 1)");
}

// 8m. A cancelled compressed body closes its socket (no fd leak on a hostile Content-Encoding).
async function checkCancelledBodyClosesSocket() {
  // The server sends part of a gzip body and never ends it, so only the client can close the socket.
  const open = new Set<import("node:net").Socket>();
  const server = createServer((req, res) => {
    const gzip = createGzip();
    const headers: Record<string, string> = { "content-encoding": "gzip", "content-type": "image/png" };
    if (req.url === "/redirect") headers.location = "/next.png";
    res.writeHead(req.url === "/redirect" ? 302 : 200, headers);
    gzip.pipe(res);
    gzip.write(Buffer.alloc(200_000));
    gzip.flush();
  });
  server.on("connection", (socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const get = (path: string, signal?: AbortSignal) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpGet({ host: "127.0.0.1", port, path, agent: false, signal }, resolve);
      request.on("error", reject);
    });
  const waitClosed = async (label: string) => {
    for (let i = 0; i < 40 && open.size > 0; i++) await delay(25);
    assert.equal(open.size, 0, `${label}: the server-side socket is closed`);
  };
  try {
    // a. The transport's own wiring: read one chunk, cancel, the connection closes.
    const response = await get("/big.png");
    const reader = decodedResponse(response).body!.getReader();
    assert.ok((await reader.read()).value!.byteLength > 0, "decoded bytes arrived");
    assert.equal(open.size, 1, "control: the connection is open while the body is read");
    await reader.cancel();
    await waitClosed("decodedResponse cancel");
    assert.equal(response.destroyed, true, "the https response under the decoder is destroyed");

    // b. Through fetchPublicResource with decodedResponse: a gzip body over maxBytes, and a gzip 302.
    const wired: PublicTransport = async (url, init) => decodedResponse(await get(new URL(url).pathname, init.signal));
    const big = await fetchPublicResource("https://site.invalid/big.png", { maxBytes: 1_000, lookup: publicLookup, transport: wired });
    assert.deepEqual(big, { ok: false, reason: "too-large" });
    await waitClosed("gzip body over maxBytes");
    const moved = await fetchPublicResource("https://site.invalid/redirect", { maxBytes: 1_000, lookup: publicLookup, transport: wired });
    assert.deepEqual(moved, { ok: true, status: 302, location: "https://site.invalid/next.png" });
    await waitClosed("gzip 302");

    // c. The call's abort alone: a transport whose cancel leaves the source open still loses its socket.
    const leaky: PublicTransport = async (url, init) => {
      const res = await get(new URL(url).pathname, init.signal);
      return new Response(Readable.toWeb(res.pipe(createGunzip())) as ReadableStream<Uint8Array>, { status: res.statusCode, headers: res.headers.location ? { location: res.headers.location } : {} });
    };
    for (const path of ["/big.png", "/redirect"]) {
      const result = await fetchPublicResource(`https://site.invalid${path}`, { maxBytes: 1_000, lookup: publicLookup, transport: leaky });
      assert.equal(result.ok, path === "/redirect", `${path}: ${JSON.stringify(result)}`);
      await waitClosed(`aborted after ${path}`);
    }
  } finally {
    for (const socket of open) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  log("8m. a cancelled gzip body closes its connection: decodedResponse cancel destroys the source; fetchPublicResource closes the socket after a gzip body over maxBytes and a gzip 302, and its abort closes it even for a transport that leaks");
}

// 10. The request filter as a pure function: what each policy lets through.
async function checkDecideRequest() {
  const lookup: AddressLookup = async (host) => (host.endsWith("private.invalid") ? ["10.0.0.1"] : ["93.184.216.34"]);
  const isPublic = (url: string) => isPublicHttpsUrl(url, lookup);
  const req = (url: string, resourceType: string, extra: { method?: string; redirects?: number } = {}) => ({
    url,
    resourceType,
    method: extra.method ?? "GET",
    redirects: extra.redirects ?? 0,
  });
  const decide = (policy: RenderNetworkPolicy, r: ReturnType<typeof req>) => decideRequest(policy, r, isPublic);

  // design and public-assets: unchanged.
  for (const policy of ["design", "public-assets"] as const) {
    assert.equal(await decide(policy, req("https://a.test/x.png", "image")), "fetch", `${policy}: public image`);
    assert.equal(await decide(policy, req("https://a.test/f.woff2", "font")), "fetch", `${policy}: public font`);
    assert.equal(await decide(policy, req("https://a.private.invalid/x.png", "image")), "block", `${policy}: private image`);
    assert.equal(await decide(policy, req("http://a.test/x.png", "image")), "block", `${policy}: http image`);
    assert.equal(await decide(policy, req("https://a.test/", "document")), "block", `${policy}: no documents`);
    assert.equal(await decide(policy, req("https://a.test/a.js", "script")), "block", `${policy}: no scripts`);
    assert.equal(await decide(policy, req("https://a.test/api", "fetch")), "block", `${policy}: no fetch`);
    assert.equal(await decide(policy, req("data:image/png;base64,AAAA", "image")), "continue", `${policy}: data: image`);
    assert.equal(await decide(policy, req("https://a.test/x.png", "image", { redirects: 3 })), "fetch", `${policy}: 3-hop redirect allowed`);
    assert.equal(await decide(policy, req("https://a.test/x.png", "image", { redirects: 6 })), "fetch", `${policy}: 6-hop redirect allowed`);
    assert.equal(await decide(policy, req("https://a.test/x.png", "image", { redirects: 7 })), "redirect-limit", `${policy}: >6 redirects refused`);
  }
  assert.equal(await decide("design", req("https://cdn.test/s.css", "stylesheet")), "block", "design: arbitrary stylesheet");
  assert.equal(await decide("design", req("https://fonts.googleapis.com/css2?family=X", "stylesheet")), "fetch", "design: font stylesheet");
  assert.equal(await decide("public-assets", req("https://cdn.test/s.css", "stylesheet")), "fetch", "public-assets: public stylesheet");

  // public-site: any GET of a page resource from a public https address.
  const site = (r: ReturnType<typeof req>) => decide("public-site", r);
  for (const type of ["document", "script", "stylesheet", "image", "font", "xhr", "fetch"]) {
    assert.equal(await site(req("https://a.test/x", type)), "fetch", `public-site: public ${type}`);
    assert.equal(await site(req("https://a.private.invalid/x", type)), "block", `public-site: private ${type}`);
    assert.equal(await site(req("http://a.test/x", type)), "block", `public-site: http ${type}`);
  }
  for (const url of [
    "https://127.0.0.1/", "https://10.0.0.1/", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://localhost/",
    "https://metadata.google.internal/", "https://user:pw@a.test/", "file:///etc/passwd", "ftp://a.test/", "blob:https://a.test/1", "chrome://version",
  ]) {
    assert.equal(await site(req(url, "document")), "block", `public-site: ${url} navigation`);
  }
  assert.equal(await site(req("data:text/html,<script>1</script>", "document")), "block", "public-site: no data: documents");
  assert.equal(await site(req("data:image/png;base64,AAAA", "image")), "continue", "public-site: data: image");
  assert.equal(await site(req("about:blank", "document")), "continue", "public-site: about:blank");
  assert.equal(await site(req("https://a.test/api", "fetch", { method: "POST" })), "block", "public-site: POST is not replayed as a GET");
  for (const type of ["eventsource", "websocket", "media", "ping", "cspviolationreport", "other"]) {
    assert.equal(await site(req("https://a.test/x", type)), "block", `public-site: ${type}`);
  }
  // A redirect hop is a new request: a public page redirecting to a private host is checked on the hop.
  assert.equal(await site(req("https://metadata.private.invalid/", "document", { redirects: 1 })), "block", "public-site: redirect hop to a private host");
  assert.equal(await site(req("https://b.test/", "document", { redirects: 1 })), "fetch", "public-site: redirect hop to a public host");
  assert.equal(await site(req("https://b.test/", "document", { redirects: 3 })), "fetch", "public-site: 3-hop redirect allowed");
  assert.equal(await site(req("https://b.test/", "document", { redirects: 6 })), "fetch", "public-site: 6-hop redirect allowed");
  assert.equal(await site(req("https://b.test/", "document", { redirects: 7 })), "redirect-limit", "public-site: >6 redirects refused");

  // sealed: the page came with everything it needs. Not even a public address is reached for it.
  const sealed = (r: ReturnType<typeof req>) => decide("sealed", r);
  for (const type of ["document", "script", "stylesheet", "image", "font", "xhr", "fetch", "websocket", "other"]) {
    assert.equal(await sealed(req("https://a.test/x", type)), "block", `sealed: public ${type}`);
    assert.equal(await sealed(req("https://fonts.googleapis.com/css2?family=X", type)), "block", `sealed: font host as ${type}`);
  }
  assert.equal(await sealed(req("data:text/html,<script>1</script>", "document")), "block", "sealed: no data: documents");
  assert.equal(await sealed(req("blob:https://a.test/1", "image")), "block", "sealed: no blob: image");
  assert.equal(await sealed(req("data:image/png;base64,AAAA", "image")), "continue", "sealed: data: image");
  assert.equal(await sealed(req("data:font/woff2;base64,AAAA", "font")), "continue", "sealed: data: font");
  assert.equal(await sealed(req("about:blank", "document")), "continue", "sealed: about:blank");
  log("10. decideRequest: design/public-assets unchanged; sealed loads data: URLs only; public-site fetches GET documents, scripts, styles, images, fonts, XHR and fetch from public https only; blocks http, private, loopback, metadata, credentials, file:, blob:, data: documents, POST, websocket, eventsource, media; redirect hops are checked and capped");
}

// 10b. A public-site page (scripts on) served from a public address cannot reach loopback.
async function checkPublicSiteLockdown() {
  let requests = 0;
  let connections = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<title>loopback</title>");
  });
  server.on("upgrade", () => {
    requests++;
  });
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const seen: string[] = [];
  const page = `<!DOCTYPE html><html><head><title>site</title></head><body>
<div id="ran">no</div>
<img src="http://127.0.0.1:${port}/img.png"><img src="https://localhost:${port}/img2.png">
<iframe src="http://127.0.0.1:${port}/frame"></iframe>
<script>
  document.getElementById("ran").textContent = "yes";
  fetch("http://127.0.0.1:${port}/fetch").catch(() => {});
  fetch("https://127.0.0.1:${port}/fetch-https").catch(() => {});
  const x = new XMLHttpRequest(); x.open("GET", "http://localhost:${port}/xhr"); x.send();
  try { new WebSocket("ws://127.0.0.1:${port}/ws"); } catch {}
  try { new EventSource("http://127.0.0.1:${port}/sse"); } catch {}
  navigator.sendBeacon && navigator.sendBeacon("http://127.0.0.1:${port}/beacon", "x");
  try { new Worker("data:text/javascript,fetch('http://127.0.0.1:${port}/worker')"); } catch {}
  document.addEventListener("test-redirect", () => { location.href = "https://site.invalid/bounce"; }, { once: true });
</script></body></html>`;
  try {
    const result = await withFetch(
      async (url) => {
        seen.push(url);
        if (url === "https://site.invalid/") return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
        if (url === "https://site.invalid/bounce") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${port}/redirected` } });
        return new Response(null, { status: 404 });
      },
      () =>
        withLockedPage("public-site", async (p) => {
          const response = await p.goto("https://site.invalid/", { waitUntil: "load", timeout: 20_000 });
          const ran = await p.$eval("#ran", (el) => el.textContent);
          // A slow iframe can delay load past a timer-driven redirect. Observe
          // the original page before asking its script to navigate away.
          await p.evaluate(() => document.dispatchEvent(new Event("test-redirect")));
          await delay(1_500);
          return { status: response?.status(), ran, url: p.url() };
        }),
    );
    await delay(750);
    assert.equal(result.status, 200, "the public page loaded through the server-side fetch");
    assert.equal(result.ran, "yes", "page scripts run under public-site");
    assert.ok(seen.includes("https://site.invalid/bounce"), `the scripted navigation was requested (saw ${seen.join(", ")})`);
    assert.ok(seen.every((url) => url.startsWith("https://site.invalid/")), `only the public site was fetched (saw ${seen.join(", ")})`);
    assert.equal(requests, 0, "the loopback server received no request");
    assert.equal(connections, 0, "the loopback server received no TCP connection");
    log(`10b. public-site with scripts on: fetch, XHR, WebSocket, EventSource, beacon, worker, iframe, images and a scripted navigation whose redirect points at http://127.0.0.1:PORT: 0 HTTP requests, 0 TCP connections (fetched: ${seen.join(", ")})`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function checkChromiumPack() {
  const version = JSON.parse(readFileSync("package.json", "utf8")).dependencies["@sparticuz/chromium-min"];
  const name = `chromium-v${version}-pack.${process.arch}`;
  const release = `https://github.com/Sparticuz/chromium/releases/download/v${version}/${name}.tar`;
  const mirror = "https://mirror.invalid/chrome/";
  assert.equal(chromiumPackUrl(), release);
  assert.equal(chromiumPackUrl("  "), release);
  for (const file of [name + ".tar", name + "-abc123.tar?signature=private"]) {
    assert.equal(chromiumPackUrl(mirror + file), mirror + file);
  }
  const otherArch = process.arch === "x64" ? "arm64" : "x64";
  assert.equal(chromiumPackUrl(mirror + "chromium-v133.0.0-pack.tar"), release);
  assert.equal(chromiumPackUrl(mirror + `chromium-v${version}-pack.${otherArch}.tar`), release);
  assert.equal(chromiumPackUrl(mirror + "old.tar?name=" + name + ".tar"), release);
  assert.equal(chromiumPackUrl("invalid"), release);
  log("The browser pack matches the installed Chromium version and server architecture");
}

async function main() {
  checkChromiumPack();
  checkSafeLinkHref();
  checkSafeImageSrc();
  checkSafeClassToken();
  checkIsPrivateAddress();
  await checkIsPublicHttpsUrl();
  checkExporter();
  checkAgentTrees();
  checkCspInsertion();
  await checkPublicFetch();
  await checkPinnedConnect();
  await checkCancelledBodyClosesSocket();
  await checkDecideRequest();

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("[proof:render-lockdown] SKIP browser cases 8b to 8f, 8h to 8k, 9 and 10b (STUDIO_OS_DISABLE_SCREENSHOT=true)");
  } else {
    ensureChromium();
    await checkBrowserLockdown();
    await checkRedirectToLoopback();
    await checkStylesheetRedirectBase();
    await checkFetchBudgets();
    await checkRedirectedFont();
    await checkWebRtcUdp();
    await checkPublicSiteLockdown();
    await checkOrdinaryRender();
  }

  console.log("[proof:render-lockdown] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
