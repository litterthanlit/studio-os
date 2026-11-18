# Plan 028 (finding S-24): The render browser has no network; the server fetches the few files a design may load

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 4f66896..HEAD -- lib/render/browser.ts lib/render/render.ts lib/security/public-address.ts scripts/render-lockdown-proof.ts scripts/render-fonts-proof.ts scripts/render-parity-proof.ts scripts/security-regression-check.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. A change to an excerpt quoted below is a
> STOP condition.

## Status

- **Priority**: P1. It must land before any feature loads raw HTML in the
  server's browser: the HTML import build (plan 023's result) and the judge
  route in pull request #36.
- **Effort**: M
- **Risk**: MEDIUM. Every server render goes through the changed code.
  Fonts or images that stop loading would change renders without an error.
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `4f66896` on `main`, 2026-11-17

## Why this matters

Studio OS renders designs in a headless Chromium on the server. Plan 016
locked that browser down with two layers: a request filter
(`lockDownPage`) and a content policy inserted into the page. The second
review of plan 023 found a way past both. A page containing

```html
<link rel="prerender" href="http://127.0.0.1:8080/internal">
```

makes the browser send a real `GET` to that address. The request is made
by the browser process, not the page, so the request filter never sees it,
the content policy does not apply to it, and it does not appear in
Puppeteer's request records. That is a blind request to any host the
server can reach, internal ones included.

It is not reachable on `main` today: the only caller that renders agent
content, `renderDesignTree`, builds its own document from an escaped tree,
and nothing passes raw HTML to `renderDocument`. It becomes reachable the
moment a feature does. Two are queued.

The fix in this plan removes the whole class instead of listing more
things to block. The browser is started with all of its traffic pointed at
a proxy address where nothing listens, so it cannot open a connection to
anything. The request filter still sees every load the page makes. For
the few it allows (images and fonts on public https addresses, font
stylesheets), the server fetches the file itself and hands the bytes to
the browser. Anything the filter does not see, such as prerender, simply
fails inside the browser.

Measured before writing this plan, with a listener on 127.0.0.1 and the
repo's own `lockDownPage` and `withRenderCsp`:

| Setup | `rel=prerender` in head | in body | `prefetch prerender` |
|---|---|---|---|
| Today's code | 1 GET | 1 GET | 1 GET |
| `--disable-features=NoStatePrefetch` or `Prerender2` | 1 GET | 1 GET | 1 GET |
| DevTools `Page.setPrerenderingAllowed(false)` | 1 GET | 1 GET | 1 GET |
| Browser traffic sent to a dead proxy | 0 | 0 | 0 |

With the dead proxy, an independent reviewer then tried 61 kinds of load
against three hosts, with and without the content policy: 0 requests and 0
connections in all 366 runs. Tracing the browser's system calls showed
every outbound connection went to the proxy address, with no direct
connection and no DNS lookup. A prototype of this plan's design rendered a
design with four web fonts and three images to a PNG identical, byte for
byte, to today's, at the same speed. One detail from that work is
required: a font handed to the page needs an
`access-control-allow-origin: *` header, or it fails to load.

## Current state

Line numbers are for commit `4f66896`.

`lib/render/browser.ts`, lines 50 to 53 and the launch at 56 to 81:

```ts
function proxyLaunchArgs(): string[] {
  const proxy = process.env.HTTPS_PROXY?.trim() || process.env.https_proxy?.trim();
  return proxy ? [`--proxy-server=${proxy}`] : [];
}
```

```ts
  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--font-render-hinting=none",
    "--lang=en-US",
    ...proxyLaunchArgs(),
  ];
```

`lockDownPage`, lines 118 to 154. The decision part, which stays:

```ts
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
```

`isPublic(url)` caches one verdict per origin from `isPublicHttpsUrl`
(`lib/security/public-address.ts`), with a 3 second limit
(`ADDRESS_CHECK_TIMEOUT_MS`).

Callers: `lib/render/render.ts:118` (`launchRenderBrowser`) and `:121`
(`lockDownPage(page, args.network ?? "design")`).
`scripts/security-regression-check.ts:98` asserts that call exists. `renderDocument` loads
the page with `page.setContent(withRenderCsp(...), { waitUntil: "networkidle0", timeout: 20_000 })`
at line 126. Nothing else launches the browser
(`grep -rn "launchRenderBrowser\|lockDownPage" lib app scripts`).

`scripts/render-lockdown-proof.ts`: `checkBrowserLockdown` (line 309) holds
cases 8b, 8c and 8d. They start a listener on loopback and assert on HTTP
requests and TCP connections. 8c covers `prefetch` with the content policy;
no case covers `prerender`. Cases 8b to 9 need Chromium and print one SKIP
line when `STUDIO_OS_DISABLE_SCREENSHOT=true`. `checkOrdinaryRender` (line
423, case 9) renders a design with real web fonts but only asserts that a
font check exists for each family, not that the font loaded.
`scripts/render-fonts-proof.ts` asserts that Playfair loaded, and only
when it can reach the font host; otherwise it prints SKIP. Nothing today
proves that an image or a Fontshare font loads in a server render.

`lib/canvas/design-media-resolver.ts` has `fetchPublicImage`, added by pull
request #39: a fetch with `redirect: "manual"` that checks every hop with
`isPublicHttpsUrl`. Read it; Step 2 needs the same shape.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | 0 errors |
| Lockdown proof | `npm run proof:render-lockdown` | exit 0, no SKIP line |
| Render proofs | `npm run proof:render-fonts`, `npm run proof:render-parity`, `npm run proof:impl-review`, `npm run proof:visual-loop-v3` | exit 0 |
| Security checks | `npm run security:regression` | exit 0 |
| All proofs | `npm run proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | `N/N passed` in both |
| Build | `npm run build` | exit 0 |

Chromium is required for this plan. If the render proofs print SKIP in the
default mode, STOP: nothing here can be verified without a browser.
`proof:render-parity` fails about one run in four on unrelated code
(finding T-22); re-run it alone three times before blaming this change.
Proof runs rewrite `docs/proofs/convex-canvas-limits.json`; restore it with
`git checkout -- docs/proofs/convex-canvas-limits.json` before committing.

## Scope

**In scope:**

- `lib/render/browser.ts`: launch arguments and `lockDownPage`
- `lib/render/public-fetch.ts` (new): the server-side fetch
- `scripts/render-lockdown-proof.ts`: cases 8e to 8i new, 8b, 8c and 9 tightened
- `scripts/security-regression-check.ts`: one assertion
- `plans/README.md`: mark S-24 closed, and adjust S-18 and S-21 as Step 5 says

**Out of scope:**

- `lib/render/render.ts`. The content policy stays as a second layer.
- Pinning the fetch to the checked address (finding S-18). Step 2 puts all
  fetching in one function so that is a contained follow-up.
- `lib/canvas/design-media-resolver.ts`. Do not merge its fetch helper with
  the new one in this plan.
- Any change to which requests are allowed.

## Git workflow

Branch from `main`. Commit messages:
`fix(security): the render browser has no network; the server fetches allowed files`
and `test(security): prerender, prefetch and preconnect reach nothing`.
One pull request for this plan. Do not merge it.

## Steps

### Step 1: The negative control, before changing anything

Add to `scripts/render-lockdown-proof.ts`, inside `checkBrowserLockdown`,
a case 8e that loads these raw documents through `renderDocument`, one at
a time, and records for each the HTTP requests and TCP connections seen at
the loopback listener, waiting 1,500 ms after each render before counting:

- `<link rel="prerender">` in the head, in the body, and with the listener
  addressed as `localhost` instead of `127.0.0.1`
- `<link rel="prefetch prerender">`
- `<link rel="preconnect">` and `<link rel="dns-prefetch">`
- `<meta http-equiv="refresh" content="0;url=LISTENER/refresh">`
- `<iframe src="LISTENER/frame">` and `<object data="LISTENER/obj">`

Count at the listener, never from Puppeteer's request events: these loads
do not produce them. Collect the result for every document first, print
one line per document (`label: http=N tcp=N`), and only then assert that
every document has 0 and 0. An assert inside the loop would stop at the
first document and hide the rest.

**Verify**: `npm run proof:render-lockdown` FAILS on case 8e. Expected on
the unchanged code, as measured twice: the prerender documents (head,
body, `localhost`, `prefetch prerender`) each report `http=1 tcp=1`;
preconnect, meta refresh and iframe report `http=0 tcp=1`. Record the
printed table for the pull request. If every prerender document reports
`http=0`, STOP: the browser build here differs from the one the finding
was measured on.

### Step 2: The server-side fetch

Create `lib/render/public-fetch.ts` exporting:

```ts
import type { AddressLookup } from "@/lib/security/public-address";

export type PublicFetchResult =
  | { ok: true; status: number; contentType: string; body: Buffer }
  | { ok: true; status: number; location: string }
  | { ok: false; reason: "refused" | "failed" | "too-large" };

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
  },
): Promise<PublicFetchResult>;
```

Rules:

- One request, no redirect following. `await isPublicHttpsUrl(url, options.lookup)`
  must be true first; otherwise return `refused` and make no request.
- Refuse a name the lookup cannot resolve. `isPublicHttpsUrl` treats an
  unresolvable name as public when `HTTPS_PROXY` is set
  (`lib/security/public-address.ts:96-98`), on the idea that the proxy
  will resolve and police it. That does not apply here: Node's `fetch`
  does not use the proxy. So resolve the name once more in this function
  with the same lookup (or the system resolver) and return `refused` when
  it yields no address.
- `fetch(url, { redirect: "manual", cache: "no-store", signal, headers })`.
  `cache: "no-store"` because Next patches `fetch` on the server. Send
  only `user-agent` and `accept` (the font host picks the font format from
  the user agent). Never send cookies, a referer or credentials.
- A 3xx response with a `Location` that parses against `url`: return
  `{ ok: true, status, location }` with the absolute location and read no
  body. The browser will follow it and the new request comes back through
  the filter, so every hop gets the full allow decision again, and
  relative URLs inside a redirected stylesheet resolve against the right
  address. A 3xx without a usable `Location` is `failed`.
- One deadline for the whole call (`timeoutMs ?? 8_000`): the address
  check, the request and reading the body all share one `AbortSignal`.
- Read `res.body` as a stream and count bytes as they arrive. These are
  decoded bytes (fetch decompresses), so a compressed bomb stops at the
  cap too. Past `maxBytes`, cancel the stream and return `too-large`. A
  `content-length` above the cap is `too-large` without reading.
- A thrown fetch or a timeout is `failed`.
- A comment stating the known limit: the name is resolved by the check and
  again by fetch (DNS rebinding, finding S-18). It is no worse than before
  this plan, when the browser did the second lookup. This function is the
  one place to pin the address later, with `https.request` and a `lookup`
  that returns only the checked address.

**Verify**: `npm run typecheck` exits 0.

### Step 3: The browser gets no network

In `lib/render/browser.ts`:

1. Delete `proxyLaunchArgs` and its use.
2. The dead proxy must be an address this process owns. A fixed port is
   not safe: a reviewer put a listener on 127.0.0.1:9 and the browser's
   prerender request, and Chromium's own background requests, arrived
   there. So in `launchRenderBrowser`, before launching:

```ts
  // Every connection the browser opens goes here and is dropped. The server owns the port.
  const sink = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    sink.once("error", reject);
    sink.listen(0, "127.0.0.1", resolve);
  });
  const sinkPort = (sink.address() as AddressInfo).port;
```

   Add to the launch arguments:

```ts
    `--proxy-server=http://127.0.0.1:${sinkPort}`,
    // Removes Chromium's default rule that loopback addresses skip the proxy.
    "--proxy-bypass-list=<-loopback>",
```

   Close the sink when the browser goes away
   (`browser.once("disconnected", () => sink.close())`), and close it if
   the launch throws. Import `net` and `AddressInfo` from `node:net`.
   `<-loopback>` is required: measured without it, prerender to 127.0.0.1
   and to `localhost` each still sent 1 GET.
3. Give `lockDownPage` an optional third argument,
   `options: { lookup?: AddressLookup } = {}`. Its own `isPublic` check and
   the fetch both use `options.lookup`. No production caller passes it.
4. In `lockDownPage`, keep the allow decision exactly as it is. Replace
   `await request.continue()` for an allowed request with:
   - `data:` and `about:blank`: still `await request.continue()`.
   - Anything else allowed goes through a small queue: at most 6 fetches
     in flight per page. Per-page budgets, both counted when the request
     is admitted, not when it finishes: 200 resources, and 40 MB reserved
     in total. Before each fetch reserve
     `maxBytes = Math.min(8 * 1024 * 1024, 40 * 1024 * 1024 - reserved)`;
     if nothing is left, or 200 were admitted, `request.abort("failed")`.
     Give back the unused part of a reservation when the fetch ends.
   - If `request.redirectChain().length >= 3`, `request.abort("failed")`.
   - Call `fetchPublicResource(url, { userAgent: request.headers()["user-agent"], accept: request.headers()["accept"], maxBytes, lookup: options.lookup })`.
     - Body result: `request.respond({ status, contentType, headers: { "access-control-allow-origin": "*" }, body })`.
     - Redirect result: `request.respond({ status, headers: { location } })`.
     - Otherwise `request.abort("failed")`.
   - Never pass an upstream response header to the page other than
     `content-type` and `location`. In particular not `content-encoding`:
     the body is already decoded.
   - Keep the `try`/`catch` around respond and abort: the page may have
     closed.
5. Rewrite the function's docstring. Remove the limits that no longer hold
   (the bare TCP connection for preconnect, iframe, object and meta
   refresh; the `HTTPS_PROXY` limit). Keep the DNS rebinding limit, now
   pointing at `fetchPublicResource`. Say that the content policy in
   `render.ts` is a second layer, not the boundary. Note one behaviour that
   is unchanged: an image with `crossorigin="use-credentials"` does not
   load (it did not before either).

About proxies, as measured by the reviewer: Node 22's `fetch` ignores
`HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set. On Vercel egress is
direct, so the new code works there. In the sandbox this plan was written
in, outbound traffic is intercepted transparently, so it works too. The
one place the old code worked and the new code does not is a network
where a proxy is the only way out and that variable is unset: fonts and
images are then missing from renders, without an error. Say so in the
docstring and in the pull request. Do not add a proxy library. If the font
proofs fail in your environment after this step and passed before it,
STOP and report what `fetch` does there.

**Verify**: `npm run proof:render-lockdown` exits 0 including case 8e, and
`npm run proof:render-fonts` exits 0 with its fonts loaded.

### Step 4: Tighten the proof

In `scripts/render-lockdown-proof.ts`:

- 8b and 8c log TCP connections without asserting on them. Make both
  assert 0. (8d already asserts 0.)
- 8f: launch with `launchRenderBrowser`, call
  `lockDownPage(page, "design", { lookup })` with a lookup that answers a
  public address for every name, and stub `globalThis.fetch` so that
  `https://img.invalid/a.png` answers `302` with
  `Location: http://127.0.0.1:LISTENER/x`. Load a page with that image.
  Assert the listener saw 0 requests and 0 connections, and the image did
  not load. Restore `fetch` in a `finally`.
- 8g: `fetchPublicResource` directly, with `globalThis.fetch` and the
  lookup stubbed:
  - a private address makes no request;
  - a name the lookup cannot resolve makes no request, with and without
    `HTTPS_PROXY` set in the environment for the duration of the case;
  - a 302 returns `{ status: 302, location }` and makes exactly one
    request;
  - a body over `maxBytes` returns `too-large`, and so does a
    `content-length` over it;
  - a response that never finishes returns `failed` at the deadline;
  - only `user-agent` and `accept` are sent, with `cache: "no-store"` and
    `redirect: "manual"`.
- 8h: a stylesheet redirect keeps the right base. With the `public-assets`
  policy and stubs, `https://site.invalid/style.css` answers 301 to
  `https://cdn.invalid/v2/style.css`, whose body is
  `.x{background:url(img.png)}`. Assert the next request the stub sees is
  `https://cdn.invalid/v2/img.png`, not `https://site.invalid/img.png`.
- 8i: budgets. A page with 12 images served by the stub with a delay:
  never more than 6 fetches in flight. A page whose images total more than
  40 MB: the ones past the budget do not load.
- 9 (`checkOrdinaryRender`, line 423): today it only asserts that a font
  check exists for each family. Make it the positive control it is meant
  to be: assert `result.fonts.every((font) => font.loaded)`, and add one
  image on a public host and assert it rendered (its box has the image's
  pixels, or `naturalWidth` is non-zero in a page evaluate). This case
  needs the internet; keep whatever skip it already has for no network,
  and print SKIP when it skips.
- One static check in `scripts/security-regression-check.ts`:
  `lib/render/browser.ts` contains `--proxy-bypass-list=<-loopback>` and
  `--proxy-server=http://127.0.0.1:`, does not contain `proxyLaunchArgs`,
  and contains `await request.continue()` exactly once. Keep that phrase
  out of comments in the file, or the count is wrong.

**Verify**: `npm run proof:render-lockdown` three times, exit 0 each, no
SKIP line. `npm run security:regression` exits 0.

### Step 5: Measure, document, gate

1. Time `npm run proof:render-parity` and `npm run proof:render-fonts`
   before and after (three runs each) and report the medians. The
   reviewer's prototype measured no slowdown (median 2,431 ms before,
   2,416 ms after, for a full render with four web fonts and three
   images, and a pixel-identical PNG). If yours is more than 1 second
   slower, report it and continue; do not optimise in this plan.
2. In `plans/README.md`: remove S-24 from "Findings not yet planned" and
   note it under this plan's row. Edit S-21 to say the render path no
   longer uses the proxy and refuses names it cannot resolve, so what is
   left of S-21 is `isPublicHttpsUrl`'s fallback for its other callers.
   Edit S-18 to say the one place to pin is `fetchPublicResource`.
3. Run every command in "Commands you will need".

## Test plan

- New: cases 8e to 8i in `scripts/render-lockdown-proof.ts`; 8e fails on
  the code before Step 3.
- Tightened: 8b and 8c assert 0 TCP connections; 9 asserts fonts and an
  image actually loaded.
- Regression: `proof:render-fonts`, `proof:render-parity`,
  `proof:impl-review`, `proof:visual-loop-v3`, `proof:code-export`.
- Not testable here: the serverless Chromium build on Vercel
  (`@sparticuz/chromium-min`). Say so in the pull request, and ask the
  owner to check one render on a preview: `npm run qa:preview -- <preview-url> render-probe`.

## Done criteria

- [ ] Case 8e failed before Step 3 and passes after; the output of both is in the pull request
- [ ] `grep -c "proxyLaunchArgs" lib/render/browser.ts` prints 0
- [ ] `grep -c "await request.continue()" lib/render/browser.ts` prints 1
- [ ] `grep -c "127.0.0.1:9" lib/render/browser.ts` prints 0 (the sink port is chosen at launch)
- [ ] `npm run proof:render-lockdown` exits 0 with no SKIP line, three runs
- [ ] `npm run proof:render-fonts` exits 0 with fonts loaded
- [ ] `npm run proof:all` exits 0 in both modes; `npm run build` exits 0
- [ ] The timing comparison is in the pull request

## STOP conditions

- An excerpt in "Current state" does not match the live code.
- Case 8e passes on the unchanged code (Step 1).
- With the dead proxy, `request.respond` does not deliver a file to the
  page (an image handed over has `naturalWidth` 0), on the Chromium build
  used here.
- Fonts that loaded before Step 3 do not load after it, and adding the
  `access-control-allow-origin` header does not fix it.
- The serverless launch path (`executablePath.startsWith("/tmp/")`, which
  prepends `chromium.default.args`) sets a `--proxy-server` argument. It
  did not when this plan was reviewed; two would conflict.
- Any gate needs the browser put back on the network.

## Maintenance notes

- **The rule.** The render browser never opens a connection. If a future
  feature needs a new kind of file (video, a script), it is added to the
  allow decision in `lockDownPage` and fetched by `fetchPublicResource`.
  Nobody removes the dead proxy.
- **Why not a list of blocked link types.** Stripping `<link rel=...>`
  from the HTML was tested and works today, but it depends on parsing HTML
  the same way the browser does, and it has to be extended each time the
  browser gains a new speculative load. Three browser switches were tested
  and none stopped prerender.
- **What stays open.** DNS rebinding (S-18): the fetch resolves the name
  again after the check. Closing it means `https.request` with a `lookup`
  that returns only the checked address, in `fetchPublicResource` only.
- **Proxy-only networks.** Renders there lose fonts and images unless
  `NODE_USE_ENV_PROXY=1` is set. Setting it sends the fetch through the
  proxy; `fetchPublicResource` refusing unresolvable names is what keeps
  that from reopening S-21.
- **Not verified by anyone yet:** the serverless Chromium build on Vercel
  (version 133; the tests here used 153), and IPv6 loopback.
- **Reviewer attention.** This plan needs a security review with live
  attacks, like plan 016 had: a loopback listener, every load type the
  reviewer can think of, counting at the listener.
