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

And with the dead proxy, a prototype of Step 2 loaded a real web font:
the server fetched the Google Fonts stylesheet (1,710 bytes) and the font
file (23,224 bytes) and handed them to the page, and
`document.fonts.check` returned true. Without an
`access-control-allow-origin: *` header on the handed-over response the
font failed to load, so that header is required.

## Current state

Line numbers are for commit `4f66896`.

`lib/render/browser.ts`, lines 50 to 53 and the launch at 56 to 82:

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
(`lockDownPage(page, args.network ?? "design")`). `renderDocument` loads
the page with `page.setContent(withRenderCsp(...), { waitUntil: "networkidle0", timeout: 20_000 })`
at line 126. Nothing else launches the browser
(`grep -rn "launchRenderBrowser\|lockDownPage" lib app scripts`).

`scripts/render-lockdown-proof.ts`: `checkBrowserLockdown` (line 309) holds
cases 8b, 8c and 8d. They start a listener on loopback and assert on HTTP
requests and TCP connections. 8c covers `prefetch` with the content policy;
no case covers `prerender`. Cases 8b to 9 need Chromium and print one SKIP
line when `STUDIO_OS_DISABLE_SCREENSHOT=true`. `checkOrdinaryRender` (line
423, case 9) renders a design with real web fonts and checks they loaded.
`scripts/render-fonts-proof.ts` loads Playfair, Inter and Bespoke Serif
from the font hosts.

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
- `scripts/render-lockdown-proof.ts`: new and tightened cases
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
a case 8e that loads these raw documents through `renderDocument` and
asserts 0 HTTP requests AND 0 TCP connections at the loopback listener,
waiting 1,500 ms after each render before counting:

- `<link rel="prerender">` in the head
- `<link rel="prerender">` in the body
- `<link rel="prefetch prerender">`
- `<link rel="preconnect">` and `<link rel="dns-prefetch">`
- `<meta http-equiv="refresh" content="0;url=LISTENER/refresh">`
- `<iframe src="LISTENER/frame">` and `<object data="LISTENER/obj">`

Count at the listener, never from Puppeteer's request events: these loads
do not produce them.

**Verify**: `npm run proof:render-lockdown` FAILS on case 8e, with at
least the three prerender documents reporting 1 HTTP request. Record the
output for the pull request. If prerender reports 0 on the unchanged code,
STOP: the browser build here differs from the one the finding was
measured on, and the plan's premise needs re-checking.

### Step 2: The server-side fetch

Create `lib/render/public-fetch.ts` exporting:

```ts
export type PublicFetchResult =
  | { ok: true; status: number; contentType: string; body: Buffer }
  | { ok: false; reason: "refused" | "failed" | "too-large" };

export async function fetchPublicResource(
  url: string,
  options: { userAgent?: string; accept?: string; maxBytes?: number; timeoutMs?: number },
): Promise<PublicFetchResult>;
```

Rules:

- Before every request, including each redirect hop,
  `await isPublicHttpsUrl(current)` must be true, raced against a 3 second
  timer. Otherwise return `refused` and make no request for that address.
- `fetch(current, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs ?? 8_000), headers })`.
  Send only `user-agent` and `accept` (the font host picks the font format
  from the user agent). Never send cookies, a referer or credentials.
- Follow at most 3 redirects, resolving `Location` against the current
  URL. A fourth, or a `Location` that does not parse, is `refused`.
- Read the body with a byte cap (`maxBytes ?? 8 * 1024 * 1024`). Stop
  reading and return `too-large` when it is exceeded; do not buffer first
  and check after. A `content-length` above the cap is `too-large` without
  reading.
- A thrown fetch or a timeout is `failed`.
- A comment stating the known limit: the name is resolved once by the
  check and again by fetch (DNS rebinding, finding S-18). This function is
  the one place to pin the address later.

**Verify**: `npm run typecheck` exits 0.

### Step 3: The browser gets no network

In `lib/render/browser.ts`:

1. Delete `proxyLaunchArgs` and its use. Add to the launch arguments:

```ts
    // The browser itself reaches nothing: every connection goes to a proxy address where
    // nothing listens, loopback included. lockDownPage hands allowed files to the page.
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
```

   `<-loopback>` removes Chromium's default rule that loopback addresses
   skip the proxy. Without it the browser could still reach 127.0.0.1.
2. In `lockDownPage`, keep the allow decision exactly as it is. Replace
   `await request.continue()` for an allowed request with:
   - `data:` and `about:blank`: still `request.continue()`.
   - Anything else allowed: `fetchPublicResource(url, { userAgent: request.headers()["user-agent"], accept: request.headers()["accept"] })`.
     On `ok`, `request.respond({ status, contentType, headers: { "access-control-allow-origin": "*" }, body })`.
     Otherwise `request.abort("failed")`.
   - Keep the `try`/`catch` around respond and abort: the page may have
     closed.
3. Add two per-page budgets, to bound what one render can pull: at most
   200 fetched resources and 40 MB in total. Past either, abort the rest.
4. Rewrite the function's docstring. Remove the limits that no longer hold
   (the bare TCP connection for preconnect, iframe, object and meta
   refresh; the `HTTPS_PROXY` limit, since the browser no longer uses a
   proxy for real traffic). Keep the DNS rebinding limit, now pointing at
   `fetchPublicResource`. Say that the content policy in `render.ts` is a
   second layer, not the boundary.

About `HTTPS_PROXY`: the browser used to be told to use it. Now the server
fetches, with Node's `fetch`. In the sandbox this plan was written in,
`HTTPS_PROXY` was set and Node's `fetch` reached the font host (HTTP 200).
If the render proofs that need fonts fail in your environment after this
step and passed before it, STOP and report what `fetch` does there: do not
add a proxy library or put the browser back on the network.

**Verify**: `npm run proof:render-lockdown` exits 0 including case 8e, and
`npm run proof:render-fonts` exits 0 with its fonts loaded.

### Step 4: Tighten the proof

In `scripts/render-lockdown-proof.ts`:

- Cases 8b, 8c and 8d currently allow some TCP connections. With no
  network they must all assert 0 TCP connections. Update the assertions
  and the log lines.
- 8f: a design whose image is on a public https host that redirects to the
  loopback listener (stub the lookup or use the proof's existing way of
  making a name "public"; read how case 5 does it) renders with the image
  missing and the listener sees 0 requests.
- 8g: `fetchPublicResource` directly, with `fetch` and the lookup stubbed:
  a private address makes no request; a redirect to a private address
  stops after the first hop; a body over the cap returns `too-large`; a
  fourth redirect is `refused`; only `user-agent` and `accept` are sent.
- 9: keep. It is the positive control that real fonts still load.
- One static check in `scripts/security-regression-check.ts`:
  `lib/render/browser.ts` contains `--proxy-server=http://127.0.0.1:9` and
  `--proxy-bypass-list=<-loopback>`, and does not contain `request.continue()`
  outside the `data:` branch (assert the source has exactly one
  `request.continue(`).

**Verify**: `npm run proof:render-lockdown` three times, exit 0 each, no
SKIP line. `npm run security:regression` exits 0.

### Step 5: Measure, document, gate

1. Time `npm run proof:render-parity` and `npm run proof:render-fonts`
   before and after (three runs each) and report the medians. A render
   that used to take about 2.3 s should not get more than a few hundred
   milliseconds slower. If it is more than 1 second slower, report it and
   continue; do not optimise in this plan.
2. In `plans/README.md`: remove S-24 from "Findings not yet planned" and
   note it under this plan's row. Edit S-21 to say the browser no longer
   uses the proxy, so the remaining question is only what
   `isPublicHttpsUrl` does with names it cannot resolve. Edit S-18 to say
   the one place to pin is `fetchPublicResource`.
3. Run every command in "Commands you will need".

## Test plan

- New: cases 8e, 8f, 8g in `scripts/render-lockdown-proof.ts`; 8e fails on
  the code before Step 3.
- Tightened: 8b, 8c, 8d assert 0 TCP connections.
- Regression: `proof:render-fonts`, `proof:render-parity`,
  `proof:impl-review`, `proof:visual-loop-v3`, `proof:code-export`.
- Not testable here: the serverless Chromium build on Vercel
  (`@sparticuz/chromium-min`). Say so in the pull request, and ask the
  owner to check one render on a preview: `npm run qa:preview -- <preview-url> render-probe`.

## Done criteria

- [ ] Case 8e failed before Step 3 and passes after; the output of both is in the pull request
- [ ] `grep -c "proxyLaunchArgs" lib/render/browser.ts` prints 0
- [ ] `grep -c "request.continue(" lib/render/browser.ts` prints 1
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
  prepends `chromium.default.args`) already sets a `--proxy-server`
  argument. Two would conflict.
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
  again after the check. Closing it means giving `fetch` a connection
  pinned to the checked address, in `fetchPublicResource` only.
- **Reviewer attention.** This plan needs a security review with live
  attacks, like plan 016 had: a loopback listener, every load type the
  reviewer can think of, counting at the listener.
