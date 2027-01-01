# Private app preview

During editing, Studio can reuse a disposable VM and its private dev server for up to 180 seconds from startup. Final approval always rebuilds in a new VM. The browser sends the viewer a PNG, visible element bounds and source hints. Trying a selected press shows a second PNG cropped from Chromium with CSS `:active` forced on the element. The measured scale comes from its border in the browser’s layout engine. The press check sends no pointer or click event to the app.

## Play and Capture

See [Play with the app](../../../docs/cloud-editing.md#play-with-the-app) for the controls and consent steps. A supported preset or an [opt-in drawing](../../../lib/cloud/instrument/README.md) can start from the original once the owner confirms the source file. A default proposal alone cannot be kept as a code change.

Play opens one private runner preview. Supported controls then update on the device without a request per gesture.

- A layout view replays a restricted copy of the page with no app scripts. Fonts, external resources and dynamics can differ.
- Supported self-contained drawings run in an isolated offscreen worker with requests blocked.
- A supported Vite app can use [discovered controls](../../../lib/cloud/runner/adaptive-plan.ts) in an isolated frame. [Pan](../../../app/cloud/PreviewNavigation.tsx) changes the view locally. For compatible canvases, [Orbit](../../../app/cloud/adaptive-host.ts) translates movement into bounded synthetic gestures inside the frame. The camera and pan position are temporary. Keep the actual pointer, clicks and keyboard outside the app. Only the scripts and `onload`-style handlers already in the page can run, and each first takes WebRTC away from its window. Ones the app writes into the page later don't run. See [adaptive-lock.ts](../../../app/cloud/adaptive-lock.ts). One way out stays open. When a script points a frame or its own page at an address, Chrome can look up the name and connect before the policy refuses to load it. Safari's engine does this for a preconnect link. No page or reply gets through, but the owner of that address learns the name, and a script can put data in it. No page rule stops this, so treat a preview's code as able to send short messages.

No program, layout mirror or live handle is saved or handed to the agent. Outside Play, releasing a slider can request a render and take seconds.

Press **Capture** or C to save a named moment. You can keep tuning while Studio checks it. An unchanged capture reuses the saved frame. Changed settings require one source render. Each of the 12 slots per session holds the source identity, settings, view, private thumbnail, original cloud PNG and frame digest. Seekable art also saves integer milliseconds. History-dependent simulations can restore settings only when the new render matches. The connected agent can inspect named settings in an active shared session. It cannot fetch archived pixels, capture for the owner, restore, remove or approve.

Open a saved moment to download its PNG and settings without starting a renderer or changing the active idea. Repeated captures of identical frames share one copy in the session. The last removal frees the archived pixels. Ordinary status polls never read these images. The JSON describes the controls and source revision and contains no source code or credentials.

**Apply & exit** applies the adjustments to the option. **Restore** checks a saved configuration against the image again. **Make a copy** creates another idea without changing the original. A mismatch leaves the saved work intact. Annotations and approvals refer to checked runner frames. Capture does not approve, publish, or write a taste memory.

Run `npm run test:cloud:play` for the local browser, isolation and persistence proofs. An explicitly authorized Vercel Preview may run `STUDIO_TEST_AUTHORIZED=staging-only npm run test:cloud:staging-runtime` with publishing off. That separate check can incur sandbox charges. It uses two built-in fixtures, warm edits including a high-entropy PNG, and one fresh verification. It requires no GitHub account or user project.

The private session record carries a signed ticket bound to the owner, project, session, repository link, revision of the source and consented plan. Only one request can take it. The runner reconnects to the pinned sandbox session only if it is still running, private, ephemeral and closed to outbound traffic. It replaces the changed files and restores files from the previous direction using pinned bytes and an unprivileged process. Static and scene previews reread their inputs. Each capture has a fresh browser profile. A failed refresh drops the ticket. Retry starts clean. Cancellation, dismissal, invalidated consent and verification request shutdown. An independent provider timeout bounds orphaned sessions. Set `STUDIO_CLOUD_WARM=0` to always start fresh.

This first transport supports explicit route changes and inspection of visible targets at 1280 × 800. Each render starts with a fresh browser profile. Pass a vertical scroll position from 0 to 40,000 CSS pixels to inspect a lower viewport. Each frame reports the actual offset and document height after lazy content loads. App logins, internal scroll panes and arbitrary interaction state are not preserved. JS-only press handlers cannot be measured this way. Confirm the selected source because React development stacks and app-provided hints can be inaccurate. A matching image and scale only verify the observed state. Dynamic pages may require another comparison.

## Artwork and motion

Nested Vite apps can read JavaScript and CSS directly under the repository's `shared/` directory. Only literal relative module imports reachable from `src/main.js` qualify. The startup plan lists these files for review. They stay outside the editable app.

Two routes opt in to narrower previews. Start a new session to change modes.

- Use `/_studio/scene/<name>` for a named `GradientConfig` preset exported by a compatible TypeScript `GradientEngine` project. The sandbox compiles the selected runtime's TypeScript and GLSL sources with Studio's pinned compiler. Its workspace editor and package scripts never start. Only the runtime sources in the plan are available for selection.
- Use `/_studio/static/<path>.html` for one self-contained UTF-8 document up to 4 MB relative to the project root. Studio reads just that regular file from the pinned Git tree and serves it inside the sandbox. The page must include its assets inline. This mode installs no project dependencies.

The owner can replay a short sequence of 3–12 JPEG frames when Chromium detects motion. Busy surfaces can return a still. Verification compares the full PNG at the selected viewport. It does not measure animation timing or verify every frame.

When project code references instanced WebGL drawing, the startup plan discloses a reduced-motion default. With reduced motion on, Studio advances a paused animation clock to a fixed sample to keep software rendering bounded. A motion-enabled rebuild can still be slow.

## Finding controls in Vite apps

Play can also inspect approved source files in a Vite app without a drawing adapter. It scans pinned files for numbers and colors, then checks up to twelve candidates in a fresh sandbox. Vite builds the app as the unprivileged project user after network isolation. The browser freezes time and random input and compares screenshots at both ends of each control, after reset and after restarting at the high value. Studio offers up to five controls that pass. This shortlist can miss useful controls or reject apps with unstable rendering.

The app needs a single HTML entry and a self-contained client build. The preview includes bundled scripts, styles and inline assets. String GET requests for local JSON and binary files under `public/data/` read pinned bytes (up to 100 files and 2 MB combined). Remote services and external assets are unavailable. Keep server secrets and private files out of the public directory. The ephemeral app bundle goes only to the owner's isolated browser frame. Reopening uses the saved control definitions and builds a new bundle from the same revision. Verification still renders the source edits separately.

## Component editor on real Vercel

`npm run test:editor:vercel` opens, edits, keeps and reopens components from two Next.js and two Vite apps in real sandboxes. Run it only in the build command of an authorized Vercel Preview: `STUDIO_TEST_AUTHORIZED=staging-only STUDIO_PROOF_OUTPUT=public/share/editor-proof npm run test:editor:vercel && npm run build`. It starts at most 12 sandboxes, which can incur charges. Convex runs in memory and GitHub is a pinned checkout, so it changes no project, database or repository. Real sign-in and GitHub access stay untested.

The build saves every returned page as `/share/editor-proof/<app>.json.gz` on that protected Preview. Download the four files into a folder, then run `npm run test:editor:vercel:replay -- FOLDER` to repeat the journey in the real editor with those pages. A browser edit that produces different source from the Vercel run fails. Add `-- --rehearse` to the first command to try both steps without Vercel.

## Offline proof

From the repository root, install locked dependencies and run `node_modules/.bin/tsx scripts/cloud/runner/proof.ts`. Set `CHROMIUM_PATH` for a custom browser. Otherwise the proof uses system Chromium or Playwright’s installed Chromium. The proof uses the checked-in React/Vite and Next.js examples with installed dependencies. It reconstructs a small allowed set of fixture variants from trusted inputs. Only the SDK boundary is simulated in the sandbox tests. Source patches and host requests in the demo are deterministic test data.

Run `node_modules/.bin/tsx scripts/cloud/runner/adaptive-proof.ts` to build a reviewed synthetic Vite canvas, check the controls in Chromium, validate the saved recipe and simulate isolation at the sandbox SDK boundary. The local adapter refuses other app bytes.

With an authorized copy of the exact three-file private fixture, run `node_modules/.bin/tsx scripts/cloud/runner/matte-proof.ts FIXTURE_DIR`. The proof checks pinned digests before touching the compiler. It works in temporary directories, tests an instance-level change in two color schemes, reloads from serialized edits, and verifies a sibling button. No fixture files are changed or included in the repository.

The full screen proof uses a clean, authorized checkout at `4fdbcc358943a4b003deba6c25d24be96e7483a1`. Set `STUDIO_LITT_CHECKOUT` to that directory and run `node_modules/.bin/tsx scripts/cloud/screen-journey.ts`. Unlike the small offline fixtures, this needs npm cache or registry access for the gallery's lockfile. It hashes every input before preparing a temporary copy. It runs the pinned app's reviewed asset generators on the original source only. The only approved test variants inject literal inline styles on existing elements. This helper must never handle arbitrary repositories or agent input.

## Hosted prerequisites and limits

Keep execution off pending separate staging authorization. The owner route needs its feature gate and a server-only `STUDIO_CLOUD_RUNNER=vercel` setting. The deployment needs Vercel Sandbox access via OIDC and enough request time for the source download, VM run and cleanup. No credential goes to the app. The runner follows the session pinning and network transition in PR #187. It uses a fresh Node 24 image with two vCPUs, a 180 second upper bound, no exposed ports and no persistent snapshot. The route and session layer must also limit launches and total spend. Each render can incur a new charge. Removing the gate stops new work. Confirm existing VMs have stopped or expired.

The standard app preview needs an npm v3 lockfile, a standard `vite` or `next dev` script and public registry dependencies with SHA-512 integrity. The lockfile can sit in the app folder or at the top of an npm workspace that lists the app. An app's own lockfile wins. For a workspace, Studio uploads only the app, the packages it links to and any shared files named in the plan. It leaves out files that may hold keys and lists them in the startup commands. Next's webpack and turbo switches are supported. pnpm, Yarn and Bun projects, package aliases, private registries, external data, sign-ins, custom dev commands and install scripts require separate support. Limits are 4,096 lock entries, 5,000 files, 4 MB per file and 32 MB total source. The containing session may impose a smaller frame size.

Nested apps may use CSS from another directory in the same repository when an app configuration explicitly names a relative stylesheet there. Studio lists the included CSS files for consent and restricts editing to the selected app. A `predev` consisting of up to six direct Node script paths or their single-level npm script aliases is displayed as individual commands. Studio invokes each command directly without a shell after network isolation, before starting the server. Lifecycle hooks during installation stay disabled. Dependencies distributed inside their parent's integrity-checked npm tarball must be listed as bundled by the parent and have no separate download.

During bootstrap only the public npm registry is allowed. Locked browser tools and stripped app dependency metadata go first. Both installs use `npm ci --ignore-scripts`. The runner checks deny-all egress before uploading app code or starting the dev server under a separate unprivileged user. The browser accepts the loopback origin only. It submits no Studio credentials, app input, service tokens or third-party requests. SDK commands use a single pinned session. Never use these offline fixture adapters with uploaded or user-controlled code.

After staging approval, exercise the two fixture repos separately on isolated staging infrastructure. Confirm the image's Node path, tools, Chromium libraries and Linux permissions, isolation between the app and browser users, private ingress, registry closure before upload and SDK cleanup after timeout and cancellation. Measure cold latency, transferred bytes, response size, billing and screenshot stability in the actual deployment. A local Chromium proof cannot verify any hosted guarantee.
