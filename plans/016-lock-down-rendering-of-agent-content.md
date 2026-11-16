# Plan 016: Agent-written and model-written designs cannot run script or reach private addresses when rendered or exported

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Chromium is required for this plan.** The render proofs skip when no
> browser is found, and a skipped proof proves nothing here. Before
> starting, make sure a Chromium or Chrome binary is available and set
> `PUPPETEER_EXECUTABLE_PATH` to it. If you cannot, STOP.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- lib/render/render.ts lib/render/browser.ts lib/canvas/design-node-to-html.ts lib/canvas/design-tree-validator.ts lib/agent/canvas-agent-ops.ts scripts/security-regression-check.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. `lib/render/render.ts` is also changed by
> open pull request #35, which moves the in-page measuring code to
> `lib/render/measure.ts` and leaves the lines this plan edits as they are.
> That difference is expected. Any other mismatch is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (touches the server renderer that generation depends on)
- **Depends on**: none. Milestone M2A tasks A.2 and A.4 depend on this plan.
- **Category**: security
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Studio OS turns a design tree into HTML in two places: when it exports, and
when the server renders a screenshot in headless Chromium. The tree can be
written by a model or sent in by an external coding agent. Three gaps let
content in that tree do things it should not:

1. **The export does not escape everything.** A node id is written raw into
   a `class` attribute and into a `<style>` block. Two style values are
   written into a `style` attribute without escaping. A crafted id or value
   can close the attribute or the style block and add markup. Link targets
   are not checked, so a `javascript:` link can be exported.
2. **Agent-written trees skip the style filter.** `patch_node` strips
   suspicious style values. `add_artboard` and `replace_artboard_tree` do
   not.
3. **The server browser loads whatever the page asks for.** It runs with
   scripts enabled and fetches any URL in the page, including addresses
   inside the hosting network.

Together these mean an agent's tree could run script inside the server's
browser or make it fetch internal addresses. Milestone M2A adds a tool that
renders agent-written trees on request, so this has to be closed first.
After this plan, the export escapes every value, link and image addresses
are limited to safe schemes, agent trees go through the same style filter as
patches, and the server browser blocks scripts and every request that is
not a font, a stylesheet from the font hosts, or an image from a public
https address.

## Current state

Line numbers are for commit `25127c3`.

### The exporter, `lib/canvas/design-node-to-html.ts`

```ts
// :77-83
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
```

```ts
// :95-103  (collectOverrides)
const mobileOverrides = node.responsiveOverrides?.mobile;
if (mobileOverrides && Object.keys(mobileOverrides).length > 0) {
  const overrideCss = designStyleToCSS(mobileOverrides as DesignNodeStyle);
  const serialized = serializeInlineStyle(overrideCss);
  if (serialized) {
    rules.push({ className: `dn-${node.id}`, css: serialized });
  }
}
```

```ts
// :148-151  (renderNode)
const classAttr =
  (ctx.hasOverrides(node.id) ? ` class="dn-${node.id}"` : "") +
  (ctx.nodeIdAttributes ? ` data-node-id="${escapeHtml(node.id)}" data-node-type="${node.type}"` : "");
const styleAttr = styleStr ? ` style="${escapeHtml(styleStr)}"` : "";
```

```ts
// :177-190  (cover image)
const coverStyle = serializeInlineStyle({
  position: "absolute",
  ...
  objectFit: node.style.coverSize || "cover",
  objectPosition: node.style.coverPosition || "center",
  zIndex: 0,
  pointerEvents: "none",
});
lines.push(`${indent(depth + 1)}<img src="${escapeHtml(node.style.coverImage!)}" alt="" style="${coverStyle}" />`);
```

Other `style="${serializeInlineStyle(...)}"` sites without `escapeHtml`:
lines 205, 212, 236, 240 and 244. Line 240 uses `textBlockStyle(node)`,
which is built from the node.

```ts
// :226-230  (text link)
const href = node.content?.href;
...
const openTag = href
  ? `<a href="${escapeHtml(href)}"${classAttr}${textStyleAttr}>`
  : `<p${classAttr}${textStyleAttr}>`;
```

The same unchecked `href` is used at lines 258-259 (image) and 269-271
(button). Image `src` is escaped and not scheme-checked (lines 252-256).

```ts
// :343-352  (designNodeToHTML)
if (overrideRules.length > 0) {
  const styleLines = [
    "<style>",
    `  @media (max-width: ${BREAKPOINT_WIDTHS.mobile}px) {`,
    ...overrideRules.map((r) => `    .${r.className} { ${r.css} }`),
    "  }",
    "</style>",
    "",
  ];
```

This file is imported by client components (the Export tab), so anything it
imports must run in a browser.

### The style filter, `lib/canvas/design-tree-validator.ts`

```ts
// :497-506
export function sanitizeUserStyle(style: Partial<DesignNodeStyle>): Partial<DesignNodeStyle> {
  const sanitized = { ...style };
  for (const [key, value] of Object.entries(sanitized)) {
    if (typeof value === "string" && /(?:url\(|expression\(|javascript:)/i.test(value)) {
      console.warn(`[VALIDATOR] Sanitized XSS attempt in ${key}`);
      delete (sanitized as Record<string, unknown>)[key];
    }
  }
  return sanitized;
}
```

### Agent writes, `lib/agent/canvas-agent-ops.ts`

```ts
// :248-253  (add_artboard)
if (operation.type === "add_artboard") {
  const validated = validateAndNormalizeDesignTree(operation.tree);
  if (!validated.ok) {
    errors.push(`add_artboard: ${validated.reason}`);
    continue;
  }
```

```ts
// :295-302  (replace_artboard_tree)
const validated = validateAndNormalizeDesignTree(operation.tree);
if (!validated.ok) {
  errors.push(`replace_artboard_tree: ${validated.reason}`);
  continue;
}

artboard.pageTree = validated.tree;
applied.push(`replace_artboard_tree:${operation.artboardId}`);
```

```ts
// :402-407  (patch_node, for comparison)
const nextTree = updateDesignNodeInTree(tree, target.id, (current) => ({
  ...current,
  ...(name ? { name } : {}),
  style: hasStyle
    ? { ...current.style, ...sanitizeUserStyle(operation.style!) }
    : current.style,
```

### The server renderer

`lib/render/render.ts`:

```ts
// :24-41  (buildRenderDocument)
export function buildRenderDocument(tree: DesignNode): string {
  const fragment = designNodeToHTML(tree, { outputMode: "fragment", nodeIdAttributes: true });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${designFontLinkTags(tree, [BASE_FONT_FAMILY])}
<style>
  html, body { margin: 0; padding: 0; background: #FAFAF8; }
  body { font-family: "${BASE_FONT_FAMILY}", system-ui, sans-serif; }
  ${DETERMINISM_CSS}
</style>
</head>
<body>
${fragment}
</body>
</html>`;
}
```

```ts
// :77-92  (renderDocument)
export async function renderDocument(args: {
  html: string;
  fontFamilies: string[];
  viewport?: Partial<RenderViewport>;
  clipSelector?: string;
}): Promise<DocumentRender> {
  const vp: RenderViewport = { ...DEFAULT_VIEWPORT, ...args.viewport };
  const started = Date.now();
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await page.emulateTimezone("UTC");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    await page.setContent(args.html, { waitUntil: "networkidle0", timeout: 20_000 });
```

After `setContent`, the function measures the page with three
`page.evaluate(...)` calls (fonts, image decode, node boxes) and takes a
screenshot. `renderDocument` has no option to restrict what the page loads.

`lib/render/browser.ts:56-81` exports `launchRenderBrowser()`. It launches
with `--no-sandbox`, which the serverless host requires. This plan does not
change the launch arguments.

Font stylesheets come from two hosts (`lib/canvas/font-links.ts:67`, `:71`):
`https://fonts.googleapis.com` and `https://api.fontshare.com`.

The published-page route already sends a content policy
(`app/published/[id]/route.ts:12-20`) with `script-src 'none'`,
`style-src 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com`,
`img-src https: data: blob:` and `font-src https: data:`. This plan uses the
same policy for server renders.

Callers of `renderDocument` on `main`: `renderDesignTree` in the same file,
and `scripts/render-parity-proof.ts` (lines 215, 221, 245, 259), which
renders static HTML with font links and images. Open pull request #36 adds
one more caller that renders a model's raw HTML after stripping scripts.

### The proofs

`scripts/security-regression-check.ts` is a list of `[name, () => void]`
checks that read source files as text. `scripts/render-parity-proof.ts` and
`scripts/render-fonts-proof.ts` run the renderer and skip without Chromium.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:render-lockdown` | exit 0, no `SKIP` line |
| Render proofs | `npm run proof:render-parity`, `npm run proof:render-fonts`, `npm run proof:verify-checks` | all pass, no `SKIP` line |
| Export proof | `npm run proof:code-export` | exit 0 |
| Security gate | `npm run security:regression` | exit 0 |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/security/safe-url.ts` (create; runs in browser and server)
- `lib/security/public-address.ts` (create; server only)
- `lib/canvas/design-node-to-html.ts`
- `lib/canvas/design-tree-validator.ts` (one new exported function)
- `lib/agent/canvas-agent-ops.ts` (two call sites)
- `lib/render/browser.ts` (one new exported function)
- `lib/render/render.ts`
- `scripts/render-lockdown-proof.ts` (create)
- `scripts/security-regression-check.ts` (add checks)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- The launch arguments in `launchRenderBrowser`, including `--no-sandbox`,
  and the Chromium pack download.
- `app/canvas-v1/components/ComposeDocumentViewV6.tsx`. The editor renders
  through React, which escapes text and attributes.
- `lib/canvas/export-formats.ts`. It has no importers.
- `lib/ai/tagger.ts` and `lib/intent/measure/image.ts`. Their server-side
  fetches are a separate finding (S-11). The helper this plan adds in
  `lib/security/public-address.ts` is written so that work can reuse it.
- Node ids in stored documents. This plan makes ids safe where they are
  written out. It does not rename them.
- `validateAndNormalizeDesignTree` itself.

## Git workflow

- Branch: `advisor/016-lock-down-rendering-of-agent-content`, from `main`.
- Commits, one per step group:
  `fix(export): escape every value and allow only safe link and image schemes`,
  `fix(agent): agent-written trees go through the style filter`,
  `fix(render): the server browser blocks scripts and non-public requests`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Baseline with Chromium

Run `npm run proof:render-parity`, `npm run proof:render-fonts` and
`npm run proof:verify-checks` on the unmodified checkout.

**Verify**: all three exit 0 and none prints a line containing `SKIP`. If a
proof skips, Chromium is not being found: fix `PUPPETEER_EXECUTABLE_PATH`
before continuing.

### Step 2: URL helpers that run anywhere

Create `lib/security/safe-url.ts` with no imports:

```ts
// lib/security/safe-url.ts
// Scheme allowlists for addresses that end up in exported or rendered HTML.
// No imports: this file is used by client and server code.

/** Browsers ignore control characters and whitespace inside a scheme, so remove them before testing. */
function withoutControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code > 32 && code !== 127) out += ch;
  }
  return out;
}

function scheme(value: string): string | null {
  const match = withoutControlChars(value).match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  return match ? match[1]!.toLowerCase() : null;
}

/** A link target safe to write into `href`, or null. Relative paths and fragments pass. */
export function safeLinkHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const found = scheme(trimmed);
  if (found === null) return trimmed.startsWith("//") ? null : trimmed;
  return found === "http" || found === "https" || found === "mailto" || found === "tel" ? trimmed : null;
}

/** An image address safe to write into `src`, or "". */
export function safeImageSrc(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const found = scheme(trimmed);
  if (found === null) return trimmed.startsWith("//") ? "" : trimmed;
  if (found === "http" || found === "https" || found === "blob") return trimmed;
  return found === "data" && /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(trimmed) ? trimmed : "";
}

/** A node id turned into a class name that cannot leave an attribute or a style block. */
export function safeClassToken(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_");
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: Escape every value in the exporter

In `lib/canvas/design-node-to-html.ts`:

1. Import `safeClassToken`, `safeImageSrc` and `safeLinkHref` from
   `@/lib/security/safe-url`. Check how this file imports its other modules
   (relative paths) and match that style.
2. Add `.replace(/'/g, "&#39;")` to `escapeHtml`.
3. Add a helper next to it and use it for every `style="..."` in the file:

   ```ts
   /** A serialized inline style, escaped for use inside `style="..."`. */
   function styleAttrValue(css: CSSProperties): string {
     return escapeHtml(serializeInlineStyle(css));
   }
   ```

   Four sites have the literal form `style="${serializeInlineStyle(X)}"`:
   the child wrapper (line 212) and the three text spans (236, 240, 244).
   Replace each with `style="${styleAttrValue(X)}"`.

   Two more sites interpolate a variable built earlier. Wrap both in
   `escapeHtml(...)` at the point of use:
   - line 190: `style="${coverStyle}"` becomes `style="${escapeHtml(coverStyle)}"`.
     This one matters most: `coverStyle` contains `coverSize` and
     `coverPosition` from the node.
   - line 205: `style="${scrimStyle}"` becomes `style="${escapeHtml(scrimStyle)}"`.

   Sites that already wrap with `escapeHtml(...)` stay as they are.
4. Class names. In `collectOverrides`, build the rule with
   `className: \`dn-${safeClassToken(node.id)}\``. In `renderNode`, write
   `class="dn-${safeClassToken(node.id)}"`. `designNodeToHTML` computes
   `overrideIds` by stripping the `dn-` prefix from class names and
   `hasOverrides(id)` looks an id up in that set (lines 336-337): change
   `hasOverrides` to `(id: string) => overrideIds.has(safeClassToken(id))` so
   both sides use the token.
5. The style block (lines 343-352). CSS text inside `<style>` cannot be
   HTML-escaped, so remove the characters that could close the rule or the
   block:

   ```ts
   ...overrideRules.map((r) => `    .${r.className} { ${r.css.replace(/[<>{}]/g, "")} }`),
   ```

6. Links. At each of the three `href` sites (text, image, button), compute
   `const href = safeLinkHref(node.content?.href);` and keep the existing
   `href ? ... : ...` branches. An unsafe link then renders as plain text,
   a plain image or a plain button.
7. Images. Use `safeImageSrc(node.content?.src)` for the image node's `src`
   and `safeImageSrc(node.style.coverImage)` for the cover image. When the
   cover address is unsafe, treat the frame as having no cover: compute
   `const coverSrc = safeImageSrc(node.style.coverImage);` and use
   `Boolean(coverSrc)` wherever the function currently tests
   `node.style.coverImage`.

**Verify**: `npm run typecheck` exits 0.
`grep -c 'style="${serializeInlineStyle' lib/canvas/design-node-to-html.ts`
prints `0`. `npm run proof:code-export` and `npm run proof:render-parity`
exit 0.

### Step 4: Filter styles on agent-written trees

In `lib/canvas/design-tree-validator.ts`, below `sanitizeUserStyle`, add:

```ts
/** `sanitizeUserStyle` applied to every node's style and mobile overrides. Returns a new tree. */
export function sanitizeTreeStyles<T extends { style?: unknown; responsiveOverrides?: { mobile?: unknown }; children?: T[] }>(node: T): T {
  const next: T = { ...node };
  if (next.style && typeof next.style === "object") {
    next.style = sanitizeUserStyle(next.style as Partial<DesignNodeStyle>);
  }
  if (next.responsiveOverrides?.mobile && typeof next.responsiveOverrides.mobile === "object") {
    next.responsiveOverrides = {
      ...next.responsiveOverrides,
      mobile: sanitizeUserStyle(next.responsiveOverrides.mobile as Partial<DesignNodeStyle>),
    };
  }
  if (Array.isArray(next.children)) next.children = next.children.map((child) => sanitizeTreeStyles(child));
  return next;
}
```

In `lib/agent/canvas-agent-ops.ts`, import it, and in both `add_artboard`
and `replace_artboard_tree` use the filtered tree after validation:

```ts
const tree = sanitizeTreeStyles(validated.tree);
```

then use `tree` where the code currently uses `validated.tree`
(`pageTree: validated.tree` in `add_artboard`,
`artboard.pageTree = validated.tree` in `replace_artboard_tree`).

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform` and
`npm run proof:code-on-canvas` exit 0.

### Step 5: Decide which addresses the server browser may load

Create `lib/security/public-address.ts` (server only):

```ts
// lib/security/public-address.ts
// Server-only: is an address safe for server-side code to fetch?

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/** True for loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(ip) === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("::ffff:")) return isPrivateAddress(ip.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(ip);
  }
  return true; // not an IP literal: callers resolve the name first
}

const BLOCKED_HOSTS = /(^|\.)(localhost|local|internal|localdomain)$|^metadata\.google\.internal$/i;

export type AddressLookup = (hostname: string) => Promise<string[]>;

const systemLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/**
 * True when `value` is an https URL without credentials whose host is public.
 * A name that cannot be resolved is allowed only behind an egress proxy
 * (HTTPS_PROXY), where the proxy does the resolving.
 */
export async function isPublicHttpsUrl(value: string, lookup: AddressLookup = systemLookup): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname;
  if (BLOCKED_HOSTS.test(host)) return false;
  if (isIP(host.replace(/^\[|\]$/g, ""))) return !isPrivateAddress(host);
  try {
    const addresses = await lookup(host);
    return addresses.length > 0 && addresses.every((address) => !isPrivateAddress(address));
  } catch {
    return Boolean(process.env.HTTPS_PROXY?.trim() || process.env.https_proxy?.trim());
  }
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 6: Lock down the page

In `lib/render/browser.ts`, add an exported function. `Page` and
`HTTPRequest` are types from `puppeteer-core`; import them as types next to
`Browser`.

```ts
/** "design": fonts and images only. "public-assets": also any public https stylesheet. */
export type RenderNetworkPolicy = "design" | "public-assets";

const FONT_STYLESHEET_HOSTS = new Set(["fonts.googleapis.com", "api.fontshare.com"]);

/**
 * Before any content is loaded: no page scripts, and no request except data: URLs,
 * font stylesheets, fonts, and images from public https addresses.
 */
export async function lockDownPage(page: Page, policy: RenderNetworkPolicy = "design"): Promise<void> {
  const { isPublicHttpsUrl } = await import("@/lib/security/public-address");
  const verdicts = new Map<string, Promise<boolean>>();
  const isPublic = (url: string) => {
    const origin = (() => { try { return new URL(url).origin; } catch { return url; } })();
    if (!verdicts.has(origin)) verdicts.set(origin, isPublicHttpsUrl(url));
    return verdicts.get(origin)!;
  };
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on("request", (request: HTTPRequest) => {
    void (async () => {
      const url = request.url();
      const type = request.resourceType();
      let allow = false;
      if (url.startsWith("data:") || url === "about:blank") allow = true;
      else if (type === "image" || type === "font") allow = await isPublic(url);
      else if (type === "stylesheet") {
        const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
        allow = (policy === "public-assets" || FONT_STYLESHEET_HOSTS.has(host)) && (await isPublic(url));
      }
      try {
        if (allow) await request.continue();
        else await request.abort("blockedbyclient");
      } catch {
        // The page closed while the verdict was pending.
      }
    })();
  });
}
```

In `lib/render/render.ts`:

1. Import `lockDownPage` and the `RenderNetworkPolicy` type from `./browser`.
2. Add `network?: RenderNetworkPolicy;` to the argument type of
   `renderDocument`.
3. Call `await lockDownPage(page, args.network ?? "design");` directly after
   `const page = await browser.newPage();`.
4. In `buildRenderDocument`, add this line after the viewport `<meta>`:

   ```html
   <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src https: data:; style-src 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com; font-src https: data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
   ```

**Verify**: `npm run typecheck` exits 0. Then
`npm run proof:render-parity`, `npm run proof:render-fonts` and
`npm run proof:verify-checks` exit 0 with no `SKIP` line. These proofs call
`page.evaluate` to measure the page. If they now fail with an evaluation
error, see the STOP conditions before changing anything.

### Step 7: Prove it

Create `scripts/render-lockdown-proof.ts` and register
`"proof:render-lockdown": "npx tsx scripts/render-lockdown-proof.ts",`.

Pure cases (always run):

1. `safeLinkHref`: `https://a.test/x`, `mailto:a@b.test`, `tel:+1`,
   `/pricing`, `#top` and `pricing` pass through. `javascript:alert(1)`,
   `JaVaScRiPt:alert(1)`, `java\nscript:alert(1)`, `data:text/html,x`,
   `vbscript:x` and `//evil.test/x` return `null`.
2. `safeImageSrc`: `https://a.test/x.png`, `/img/x.png` and
   `data:image/png;base64,AAAA` pass. `javascript:x`, `data:text/html,x` and
   `file:///etc/passwd` return `""`.
3. `safeClassToken`: `hero-1` is unchanged. An id containing a double quote,
   a space, `<`, `>`, `{` and `}` contains none of them afterwards.
4. `isPrivateAddress`: true for `127.0.0.1`, `10.1.2.3`, `172.16.0.1`,
   `192.168.1.1`, `169.254.169.254`, `100.64.0.1`, `0.0.0.0`, `::1`,
   `fd00::1`, `fe80::1` and `::ffff:127.0.0.1`. False for `8.8.8.8`,
   `1.1.1.1` and `2606:4700:4700::1111`.
5. `isPublicHttpsUrl` with a fake lookup: `https://a.test/x` resolving to
   `8.8.8.8` is true; resolving to `10.0.0.1` is false; resolving to both is
   false. `http://a.test/x`, `https://user:pw@a.test/x`,
   `https://localhost/x`, `https://127.0.0.1/x` and `https://svc.internal/x`
   are false without calling the lookup.
6. **Exporter.** Build a tree whose root frame has a text child with
   - `id` set to a string that contains `x" onmouseover="1` followed by
     `</style><b>`,
   - `responsiveOverrides.mobile` with a `fontSize`,
   - `content.href` set to `javascript:alert(1)`,

   and a frame child with `style.coverImage: "https://a.test/c.png"` and
   `style.coverPosition` set to a string containing a double quote followed
   by ` onerror="1`. Export it with `designNodeToHTML(tree, { outputMode: "document", nodeIdAttributes: true })`.
   Assert the output contains no `onmouseover="`, no `onerror="`, no
   `</style><b>`, no `javascript:`, exactly one `</style>` per `<style>`
   opened, and no `<a ` element for the text node.
7. **Agent trees.** Apply `add_artboard` through `applyCanvasAgentOperations`
   (model the call on `scripts/agent-platform-proof.ts`) with a tree in which
   one node has `style.background: "url(https://a.test/x)"` and another has
   `responsiveOverrides.mobile.background: "expression(1)"`. The stored tree
   has neither value. A normal `style.background: "#FFFFFF"` is kept.

Chromium cases (must run; fail the proof if no browser is found):

8. Start a local HTTP server on `127.0.0.1` with `node:http` that counts
   requests. Render this document with `renderDocument`:

   ```html
   <!DOCTYPE html><html><head>
   <link rel="stylesheet" href="http://127.0.0.1:PORT/a.css">
   </head><body>
   <div data-node-id="box" style="width:200px;height:50px">x</div>
   <img src="http://127.0.0.1:PORT/a.png">
   <script>document.querySelector('[data-node-id="box"]').style.width = '777px'</script>
   <script src="http://127.0.0.1:PORT/a.js"></script>
   </body></html>
   ```

   Assert the server received zero requests, `nodes.box.box.width` is 200,
   and a PNG data URL came back.
9. `renderDesignTree` on a small valid tree (copy `PROBE_TREE` from
   `app/api/render/probe/route.ts`) still returns boxes for every node id
   and a font check for each family.

End with `console.log("[proof:render-lockdown] ok");`.

Add entries to `scripts/security-regression-check.ts`:

- `lib/render/render.ts` matches `/lockDownPage\(page/`.
- `lib/canvas/design-node-to-html.ts` matches `/safeLinkHref\(/` and does not
  match `/style="\$\{serializeInlineStyle/`.
- `lib/agent/canvas-agent-ops.ts` matches `/sanitizeTreeStyles\(/` at least
  twice.

**Verify**: `npm run proof:render-lockdown` exits 0 with no `SKIP` line.
`npm run security:regression` exits 0.

### Step 8: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit
0. Run `npm run proof:all` with Chromium available, and confirm its summary
does not list `proof:render-lockdown`, `proof:render-parity` or
`proof:render-fonts` among proofs that skipped checks.

## Test plan

- New `scripts/render-lockdown-proof.ts`, nine cases.
- Regression with Chromium: `proof:render-parity`, `proof:render-fonts`,
  `proof:verify-checks`, `proof:visual-loop-mcp`, `proof:code-export`.
- Not testable here: the renderer on Vercel. Tell the operator to create a
  test copy and run the repository's smoke check, and say you did not run it:

  ```bash
  npm run qa:preview -- <test-copy-url> render-probe generate
  ```

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0 with Chromium, and no render proof skipped
- [ ] `grep -c 'style="${serializeInlineStyle' lib/canvas/design-node-to-html.ts` prints `0`
- [ ] `grep -c "sanitizeTreeStyles(" lib/agent/canvas-agent-ops.ts` prints at least `2`
- [ ] `grep -c "lockDownPage(page" lib/render/render.ts` prints `1`
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the test-copy check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- No Chromium binary is available.
- **Measurement stops working with scripts disabled.** If the render proofs
  fail at a `page.evaluate` call after Step 6, remove the single line
  `await page.setJavaScriptEnabled(false);`, re-run them, and report which
  happened. The content policy from Step 6 item 4 and the request filter
  still block scripts for design renders. Do not remove anything else.
- `proof:render-parity` fails because a stylesheet or image it needs is now
  blocked. Report the blocked URL. Do not widen the filter on your own.
- An existing proof asserts that an agent tree keeps a `url(` style value.
- The exporter change alters exported HTML for an ordinary tree in a way a
  proof flags (other than the added `&#39;` escaping).

## Maintenance notes

- **`--no-sandbox` stays.** The serverless host cannot run Chromium's
  sandbox. The request filter and the content policy are the containment.
- **The Chromium pack is not integrity-checked.** `lib/render/browser.ts`
  downloads it at cold start from a URL. Pinning its SHA-256 is a follow-up.
- **When pull request #36 lands**, its benchmark route renders a model's raw
  HTML through `renderDocument`. With this plan it gets the "design" policy,
  which blocks stylesheets from other hosts. If the raw arm relies on a
  hosted stylesheet, that route should pass `network: "public-assets"`.
  Decide it there, with the benchmark's fairness in mind.
- **Images from plain http are now blocked in server renders**, and so are
  images on private addresses. They still show in the editor.
- **Reuse.** `isPublicHttpsUrl` is the check the server-side image fetches
  in `lib/ai/tagger.ts` and `lib/intent/measure/image.ts` need (finding
  S-11).
- Reviewer: read the request handler in `lockDownPage` for a path that
  neither continues nor aborts a request. A request left pending hangs the
  render until its 20 second timeout.
