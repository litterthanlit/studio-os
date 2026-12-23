# Private app preview

Studio starts a fresh, disposable environment for each committed preview and for the final rebuild. The browser sends the viewer a PNG, visible element bounds and source hints. Trying a selected press shows a second PNG cropped from Chromium with CSS `:active` forced on the element. The measured scale comes from its border in the browser’s layout engine. No pointer or click event is delivered to the app. A local drag can update the visible crop immediately while final values wait for a fresh render.

This first transport supports explicit route changes and inspection of visible targets at 1280 × 800. Each render starts with a fresh browser profile. Pass a vertical scroll position from 0 to 40,000 CSS pixels to inspect a lower viewport. Each frame reports the actual offset and document height after lazy content loads. App logins, internal scroll panes and arbitrary interaction state are not preserved. JS-only press handlers cannot be measured this way. Confirm the selected source because React development stacks and app-provided hints can be inaccurate. A matching image and scale only verify the observed state. Dynamic pages may require another comparison.

## Artwork and motion

Nested Vite apps can read JavaScript and CSS directly under the repository's `shared/` directory. Only literal relative module imports reachable from `src/main.js` qualify. The startup plan lists these files for review. They stay outside the editable app.

Two routes opt in to narrower previews. Start a new session to change modes.

- Use `/_studio/scene/<name>` for a named `GradientConfig` preset exported by a compatible TypeScript `GradientEngine` project. The sandbox compiles the selected runtime's TypeScript and GLSL sources with Studio's pinned compiler. Its workspace editor and package scripts never start. Only the runtime sources in the plan are available for selection.
- Use `/_studio/static/<path>.html` for one self-contained UTF-8 document up to 4 MB relative to the project root. Studio reads just that regular file from the pinned Git tree and serves it inside the sandbox. The page must include its assets inline. This mode installs no project dependencies.

The owner can replay a short sequence of 3–12 JPEG frames when Chromium detects motion. Busy surfaces can return a still. Verification compares the full PNG at the selected viewport. It does not measure animation timing or verify every frame.

## Offline proof

From the repository root, install locked dependencies and run `node_modules/.bin/tsx scripts/cloud/runner/proof.ts`. Set `CHROMIUM_PATH` for a custom browser. Otherwise the proof uses system Chromium or Playwright’s installed Chromium. The proof uses the checked-in React/Vite and Next.js examples with installed dependencies. It reconstructs a small allowed set of fixture variants from trusted inputs. Only the SDK boundary is simulated in the sandbox tests. Source patches and host requests in the demo are deterministic test data.

With an authorized copy of the exact three-file private fixture, run `node_modules/.bin/tsx scripts/cloud/runner/matte-proof.ts FIXTURE_DIR`. The proof checks pinned digests before touching the compiler. It works in temporary directories, tests an instance-level change in two color schemes, reloads from serialized edits, and verifies a sibling button. No fixture files are changed or included in the repository.

The full screen proof uses a clean, authorized checkout at `4fdbcc358943a4b003deba6c25d24be96e7483a1`. Set `STUDIO_LITT_CHECKOUT` to that directory and run `node_modules/.bin/tsx scripts/cloud/screen-journey.ts`. Unlike the small offline fixtures, this needs npm cache or registry access for the gallery's lockfile. It hashes every input before preparing a temporary copy. It runs the pinned app's reviewed asset generators on the original source only. The only approved test variants inject literal inline styles on existing elements. This helper must never handle arbitrary repositories or agent input.

## Hosted prerequisites and limits

Keep execution off pending separate staging authorization. The owner route needs its feature gate and a server-only `STUDIO_CLOUD_RUNNER=vercel` setting. The deployment needs Vercel Sandbox access via OIDC and enough request time for the source download, VM run and cleanup. No credential goes to the app. The runner follows the session pinning and network transition in PR #187. It uses a fresh Node 24 image with two vCPUs, a 180 second upper bound, no exposed ports and no persistent snapshot. The route and session layer must also limit launches and total spend. Each render can incur a new charge. Removing the gate stops new work. Confirm existing VMs have stopped or expired.

The standard app preview needs its own npm v3 lockfile, a standard `vite` or `next dev` script and public registry dependencies with SHA-512 integrity. Next's webpack and turbo switches are supported. Workspaces with shared root locks, package aliases, private registries, external data, sign-ins, custom dev commands and install scripts require separate support. Limits are 4,096 lock entries, 5,000 files, 4 MB per file and 32 MB total source. The containing session may impose a smaller frame size.

Nested apps may use CSS from another directory in the same repository when an app configuration explicitly names a relative stylesheet there. Studio lists the included CSS files for consent and restricts editing to the selected app. A `predev` consisting of up to six direct Node script paths or their single-level npm script aliases is displayed as individual commands. Studio invokes each command directly without a shell after network isolation, before starting the server. Lifecycle hooks during installation stay disabled. Dependencies distributed inside their parent's integrity-checked npm tarball must be listed as bundled by the parent and have no separate download.

During bootstrap only the public npm registry is allowed. Locked browser tools and stripped app dependency metadata go first. Both installs use `npm ci --ignore-scripts`. The runner checks deny-all egress before uploading app code or starting the dev server under a separate unprivileged user. The browser accepts the loopback origin only. It submits no Studio credentials, app input, service tokens or third-party requests. SDK commands use a single pinned session. Never use these offline fixture adapters with uploaded or user-controlled code.

After staging approval, exercise the two fixture repos separately on isolated staging infrastructure. Confirm the image's Node path, tools, Chromium libraries and Linux permissions, isolation between the app and browser users, private ingress, registry closure before upload and SDK cleanup after timeout and cancellation. Measure cold latency, transferred bytes, response size, billing and screenshot stability in the actual deployment. A local Chromium proof cannot verify any hosted guarantee.
