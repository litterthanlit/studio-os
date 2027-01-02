# Private package installs for the cloud editor

The owner still reviews the install plan and starts a fresh, nonpersistent sandbox. Reopening an unchanged saved page continues to skip the sandbox entirely.

## Enabling saved installs

Saved package installs are **off by default**. To enable them, set `STUDIO_EDITOR_SAVED_INSTALLS=1` on the Studio web server that handles `/api/cloud/editor`. Only the exact value `1` enables reuse for component builds, rebuilds and Keep. The existing [storage and cleanup requirements](#expiry-and-deletion) still apply.

Unset the variable or set it to `0` to turn reuse off. Each new build does an [ordinary install](#an-ordinary-install) with install scripts disabled and package protection intact. The editor skips storage reservations and never creates or mounts a Vercel Drive, even if a saved install exists. Existing installs still expire on schedule and are retired when the project is deleted.

## An ordinary install

A Next.js page seldom needs everything in its lockfile. [Studio chooses](../lib/cloud/runner/editor-packages.ts) the packages that the page, its layouts and its styles ask for, plus everything those packages need. [Its installer](../lib/cloud/runner/tools/editor/packages.mjs) unpacks the same public tarballs that npm would, checks each one against the lockfile’s SHA-512, runs no scripts and adds no `.bin` links. The lockfile is still validated in full first. The builder’s own packages arrive the same way.

It falls back in three steps:

- Code that Studio can’t follow, such as a computed import, a Sass file or an `@source` inside `node_modules`, gets every package in the lockfile.
- If the installer fails or takes more than 30 seconds, `npm ci --ignore-scripts` does the whole install on the same machine.
- If the build asks for a package that was left out, or fails while any was left out, Studio throws that result away. It starts once more on a new machine with `npm ci`. The person never sees the page without its layout for this reason.

Vite apps and apps with a `predev` step always use `npm ci`, because their own tools can look for anything.

On a stand-in app with 692 lockfile entries, two processor cores and an empty cache, a build with the simulated machine went from 24.4 to 6.0 seconds (two runs each, 31 December 2026). The page was the same byte for byte. A real Vercel Sandbox has not been measured. Run `npx tsx --conditions=import --test scripts/editor/quick-install-proof.ts` to check the fallbacks.

### pnpm, Yarn and Bun

An npm lockfile comes first when it covers the app. Without one, Studio reads `pnpm-lock.yaml` (versions 6 and 9), `yarn.lock` (Yarn 1 and 4) or `bun.lock`. It works out which package goes where and writes a `package.json` and `package-lock.json` with [exact versions](../lib/cloud/runner/locked.ts) for the install above. It never runs pnpm, Yarn or Bun. Every download address is built from the name and version, so a lockfile can't point Studio away from the public npm registry. Only the app and the repository folders it links go into the sandbox.

- **Checksums.** pnpm and Bun record the same checksums as npm. Yarn 1 records SHA-512 or, for some old packages, SHA-1. Yarn 4 records checksums of the zip it makes from each download. So [a fixed program](../lib/cloud/runner/tools/editor/yarn-packages.mjs) makes the same zip with Yarn's own library before the install, and compares. Yarn 4 has no checksum for most packages made for one kind of computer. For those, the program checks npm's signature. Studio only accepts them when a package with a checksum asks for them. A package that the repository's own `resolutions` or `packageExtensions` put there doesn't count. It then writes down the SHA-512 of each download it checked, and the installer accepts nothing else.
- **Private names.** Studio refuses a Yarn 4 package whose name belongs to a registry set in the repository’s `.yarnrc.yml`. When the registry is only set on a developer’s computer, the checksum of a private package doesn't match the public one, and the install stops.
- **Patches.** Studio installs the published package without the changes that a pnpm or Yarn patch makes.
- **Refused.** `bun.lockb`, lockfiles from Yarn 2 and 3, older pnpm lockfiles, and packages from GitHub, a URL or a private registry.

Play still needs an npm lockfile. Run `npx tsx --conditions=import --test scripts/editor/other-locks.test.ts` to install, open, edit and keep a small app with each tool.

## The dev script

The editor builds the page itself and never runs the `dev` script. [It reads the script](../lib/cloud/runner/start.ts) only to learn whether the app uses Vite or Next.js. So the script can set a port or an environment value, call another script, or start other commands beside the app, for example `concurrently "contentlayer dev" "next dev"`.

“What runs” lists the commands and settings that Studio leaves out. A command shows only the words before its first flag, quoted text or address, and a setting shows only its name, because the rest can hold a password. A secret written as a plain word right after the command would still show. The list isn't part of what the owner says yes to, because none of it runs. A page that needs one of those commands may not open.

Studio refuses a script that starts Vite with another config file, starts the app in another folder, or starts something other than Vite or Next.js, such as `turbo run dev`. A `predev` step still has to be one that Studio can run. Play runs the app's own tool, so it still needs a plain `vite` or `next dev`.

## Opening the editor

For Next.js with lucide-react and clsx, a new build with a saved install reached the screen in **4.22 seconds** at the median. Installing every time took **11.09 seconds**. Saving on the first build added **2.66 seconds**. Simply reopening a saved design already avoids the build, so that path gets no speedup from saving packages.

Times are **median / p90 in seconds**. The control uses the same runner, including file protection, with storage disabled. Medians average the middle two samples. p90 is the ninth of ten sorted samples. Percentages use unrounded medians.

| Fixture | Control | First + save | New build with reuse | Saved URL reload | Repeat saving vs control |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh Next.js | 2.21 / 2.46 | 2.89 / 3.24 | 1.27 / 1.49 | 0.24 / 0.27 | 42.4% |
| Next.js + lucide-react and clsx | 11.09 / 12.18 | 13.75 / 15.63 | 4.22 / 4.51 | 0.25 / 0.25 | 61.9% |
| Next.js workspace | 8.40 / 8.83 | 10.62 / 10.90 | 3.60 / 4.05 | 0.33 / 0.39 | 57.1% |

The [individual measurements](editor-install-samples.csv) cover ten runs per fixture. Each run has an independent control with storage disabled, a first open that saves packages and a second open with `fresh=1` that must rebuild from the saved install. The control alternates before and after the pair. Every build gets a new directory and empty npm caches. The second build must use zero npm installs and still run Vite. Reloading the first saved URL is a separate measurement with zero builds.

Open time starts when the page asks Studio for the build and ends on the first frame with the expected visible heading size and loaded fonts. It excludes the static catalog. Reload starts at navigation. Times include a simulated 40 ms per owner request. The benchmark checks the rendered icon and class in the package example, and the linked heading and final row of the large workspace.

The starter is the generated Next.js app including its ESLint config. The second app actually imports lucide-react 0.574.0 and clsx 2.1.1. The workspace selects `apps/shop` and two linked packages, omits an unrelated app and adds 800 editable spans to the card.

## What takes time

These are medians in seconds for ten independent profiles of each fixture on the same machine. The two npm jobs run in parallel.

| Fixture | Registry MB | Download alone | Empty-cache ci | Warm-cache ci | Warm app unpack | Warm tools unpack | Installed tree scan |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh Next.js | 46.3 | 0.59 | 1.44 | 0.73 | 0.28 | 0.42 | 0.14 |
| Next.js + lucide-react and clsx | 213.9 | 2.83 | 10.18 | 8.04 | 7.48 | 0.47 | 0.99 |
| Next.js workspace | 172.4 | 1.92 | 6.97 | 5.68 | 5.35 | 0.48 | 0.64 |

The download probe fetches the distinct public tarballs actually installed for this platform with up to 15 parallel curl transfers. It verifies their SHA-512 integrity off the clock. The npm probe installs the validated manifests and locks twice in clean trees, using independent app and tool caches. The second pass keeps the package downloads. npm overlaps extraction and transfer, so **do not add these columns**. Its warm `reify:unpack` timer estimates extraction and placement. Download caching still leaves most of the wait on the two larger apps.

Here are the individual stages of the timed opens, in median seconds. The lock count covers the validated app lock. The archive includes the builder. Installation time is the wall time for the two parallel jobs. Each repeat ran **zero npm installs** and built the component again. Independent medians need not sum to the open time.

| Fixture | Lock entries | First ci | Save | First protect | First build | Verify + extract | Repeat protect | Repeat build | Archive MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh Next.js | 51 | 1.49 | 0.63 | 0.04 | 0.38 | 0.59 | 0.04 | 0.37 | 47.7 |
| Next.js + lucide-react and clsx | 444 | 9.74 | 3.02 | 0.12 | 0.47 | 3.21 | 0.11 | 0.55 | 226.3 |
| Next.js workspace | 178 | 6.96 | 2.45 | 0.08 | 0.67 | 2.30 | 0.08 | 0.80 | 183.8 |

These are local files. The extra-package app saved 6.87 seconds on a repeat, the workspace 4.80 seconds and the starter 0.93 seconds. Additional provider overhead beyond those margins would erase the gain. For example, a fully sequential transfer of the extra-package archive would need more than 32.9 MB/s to fit that margin, even before any extra mount latency. The first save would also pay for the remote write.

The sixth workspace save was smaller than the other nine (147.5 MB vs 183.8 MB). npm succeeded, and both the initial render and the verified restore passed the workspace checks. That measurement is included. The benchmark did not retain the installed files to establish the cause.

## Why use a Vercel Drive

| Option | What the next build needs | Trade-off |
| --- | --- | --- |
| npm download cache | Another full `npm ci` | Cheap to populate. The two larger apps still spent 8.04 and 5.68 seconds installing in the warm-cache profile. |
| [Sandbox snapshot or fork](https://vercel.com/docs/sandbox/concepts/snapshots) | Boot a saved filesystem and verify its installed tree | A manual snapshot stops the source VM. The first build would need a second session to keep source out. A fork omits unsaved changes. The tree scan above is an optimistic local proxy, using tar and SHA-256 on existing files. It excludes snapshot creation, boot and provider I/O. |
| [Persistent or warm sandbox](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes) | Resume or keep the process and filesystem | A completed build leaves application files and output. Automatic persistence saves the filesystem on stop. Live reuse also retains billable resources. |
| [Custom image](https://vercel.com/docs/sandbox/concepts/images) | Publish and maintain a private image per dependency set | Adds image builds, registry access and OS patching for each project. |
| Uncompressed installed tree on a Drive | Verify the directory tree and expose it to module resolution | Avoids local extraction. Must read each file from the mount and preserve nested installs and relative workspace links. The extra-package tree measured about 737 MB as tar before compression. |
| [Drive with an ephemeral read-only snapshot](https://vercel.com/docs/sandbox/concepts/drives) | Check and extract one bounded archive | One sandbox on the first successful build. Explicit file selection, no image pipeline, separate readers and no new sandbox network destinations. Costs include the first write, storage, reads and a deletion callback. |

The Drive holds one compressed file. Reading a single file avoids issuing filesystem operations against the mount for every dependency. Extracting locally also preserves the original workspace layout, including nested packages and relative links.

## How reuse stays private

1. The existing browser owner checks, branch check, build budget, secret filter, workspace selection, lock validation and preparation checks run first. The web server derives the scope from the authenticated owner, Studio project, GitHub repository and installation, and app root. Convex checks the unscoped owner and current project link again on reservation and publication. A client cannot supply a drive name to the editor.
2. The fingerprint includes the original effective lockfile bytes, the exact validated install metadata, the packages chosen for the page, selected workspaces, framework, builder manifest and lock, image, npm arguments and clean environments. A source change that selects a different dependency tree also invalidates it. The VM separately compares Node version, ABI, platform, architecture, glibc and effective npm configuration including the npm version. Only a digest of those settings leaves the VM.
3. Convex reserves a random drive for one writer. Another opener during installation uses an independent normal install. A published entry supports concurrent read-only snapshot mounts. Late writers and failed readers can retire only their own generation.
4. On a miss, the two Next.js installs still use separate accounts and the [ordinary install](#an-ordinary-install). npm runs as `npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org`. Only stripped install metadata is present while the public registry is accessible. The runner confirms deny-all networking before archiving or uploading source. It archives only selected `node_modules` directories, skips hidden npm locks and never follows workspace links. Project files, npm download caches, credentials, generators and build output stay out.
5. The writer streams tar through Zstandard into a partial file, then renames it. SHA-256 covers the archive bytes and the generation-specific key. The server reads a small receipt before any component code runs and publishes it only after the SDK confirms a stopped VM. A reader checks size and verifies a local copy against the receipt before decompression. It stages the tree privately and removes partial results on failure. Bad data, missing storage, expiry and failed saves all allow ordinary installation or completion.
6. The runner shields any confirmed mount behind a root-only directory. It changes package ownership to root and removes write and set-ID bits. Root-owned sticky ancestors prevent the app from replacing the installed directories while leaving room for source and generated assets. Once the tree is protected, `studioapp` gets its own empty `node_modules/.cache` (0700) in each selected app or workspace, including on an ordinary install with storage disabled. The archive excludes those directories. Failure to establish permissions stops the build before any app files arrive. The build still runs offline as `studioapp`.

### Interrupted opens

- Cancelling an open or refusing a VM or command leaves a ready install intact. A reader retires its generation only if the restore helper exits unsuccessfully or a separate Drive lookup confirms a missing drive after a refused start. Successful starts need no extra lookup.
- The SDK must report exactly the requested mount path, drive name and mode. An omitted or unexpected report triggers a stop before any command or upload. Only after a confirmed stop can the runner try one fresh VM without storage, with all the usual isolation checks. This case can cost one additional sandbox start and its minimum memory charge.
- The runner waits up to 15 seconds for a confirmed stop. If the server already accepted the component, an unconfirmed stop preserves the checked page and discards the pending receipt. The VM retains its original 180-second deadline. Other work still fails closed on unconfirmed shutdown.

### Proposal only — return the checked page before saving

Keep the current synchronous save and stop for this PR. A later change could capture the runtime fingerprint and seal an immutable package tree **before** source arrives, then return the page once the server checks it and commits the owner-authorized result. A bounded Next.js `after()` callback could archive the packages and stop the VM within the remaining 180-second VM and 240-second route deadlines.

Today tar runs as the app user before app code exists. Once app code is running, use a separate unprivileged archive account with a read-only view of the sealed packages. Exclude every writable cache, never follow links, and keep source, build output and the Drive outside that view. A trusted writer alone would write the archive. Recheck ownership and the reservation before publication, require a confirmed stop, and let abandoned writes expire if time runs out. Keep the current synchronous failure path for rejected builds.

### Expiry and deletion

One active entry per project. The archive is capped at 384 MiB, expanded tar at 1 GiB and the Drive at 1 GiB. Publication starts a fixed 24-hour lifetime. Reads do not renew it. Abandoned writes expire after five minutes, beyond the three-minute sandbox deadline.

Changing the key or deleting the project retires the entry transactionally. Only the opaque drive name and retry time remain. A scheduled Convex action sends a short-lived, drive-specific signed deletion request to the site's `/api/cloud/editor/expire` route. The route uses the web project's Vercel identity. An absent drive counts as deleted. Busy writers, outages or interrupted cleanup leave a retry scheduled every 15 minutes. A pending creation gets the remainder of its five-minute window to settle. Physical storage remains billable until deletion succeeds.

Reuse requires the existing shared internal API secret, an HTTPS `SITE_URL` in Convex that reaches the same web deployment and a Vercel identity with Drive access. No provider credentials enter the VM. Without a configured cleanup URL the runner skips storage. A protected or misconfigured callback can delay physical deletion, so check the scheduled jobs and outstanding retired rows if storage grows.

## Expected cost and limits

Provider documentation checked December 30, 2026. [Vercel Sandbox pricing](https://vercel.com/docs/sandbox/pricing) for paid Pro in `iad1` lists $0.128 per active vCPU-hour, $0.0212 per provisioned GB-hour and $0.60 per million creations. Downloading from npm is free. The runner requests two vCPUs and therefore 4 GB of memory. Memory has a one-minute minimum, so a sub-minute build already costs about $0.001414 for memory and creation. A shorter build saves only active CPU within that minute.

[Drive pricing](https://vercel.com/docs/drives/pricing) in that region is $0.05 per logical GB-month, $0.004 per GB written and $0.0015 per GB read. Ephemeral read snapshots add no storage fee. Sandbox snapshots cost $0.08 per GB-month, default to 30 days since last use, and support custom expiry from one day to ten years or no expiry.

The estimate uses a 30-day month, decimal GB, one full archive write and 24 hours of storage on the first open, one full read on a hit and one sub-minute VM per build. Active CPU is estimated from Linux child user and system time during each build. It includes both npm processes, tar, the helper and the component builder. The estimate excludes credits, Convex, web functions, control plane delays, failed or extra starts and cleanup retries. Physical deletion delays extend storage charges.

Estimated **US dollars per 1,000 builds** of each kind. CPU is median active seconds per build. The totals include memory, creation, CPU and the indicated Drive charges. A hit assumes a previously saved archive and charges only for reading it.

| Fixture | CPU s (control / first / hit) | Write + one day | One read | Total control | Total first | Total hit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh Next.js | 3.54 / 4.46 / 1.27 | 0.270 | 0.072 | 1.54 | 1.84 | 1.53 |
| Next.js + lucide-react and clsx | 16.61 / 19.86 / 5.68 | 1.283 | 0.340 | 2.00 | 3.40 | 1.96 |
| Next.js workspace | 12.46 / 15.22 / 4.46 | 1.042 | 0.276 | 1.86 | 3.00 | 1.85 |

For example, 1,000 first opens of the extra-package app followed by one new build each would cost about $5.36 in total, versus $4.01 with storage disabled. Read charges offset some of the CPU savings. The primary reason to reuse packages is the shorter wait.

The [Drive limits](https://vercel.com/docs/drives/pricing#limits) allow a 1 GiB minimum, 16 TiB standard maximum on paid Pro and 15 GiB total provisioned on Hobby or Pro trial. Hobby includes 30 GB of reads and writes each per month. A sandbox can mount four drives. The [primary regions must match](https://vercel.com/docs/sandbox/concepts/regions#regions-and-drives). Only one sandbox can mount a drive read-write. The VM has 64 GB of ephemeral disk. Hobby allows 10 concurrent sandboxes for up to 45 minutes each and paid Pro allows 10,000 for up to 24 hours. Studio keeps the existing 180-second VM deadline and 20 starts per owner per hour, including hits.

## What ran locally

One Linux x86-64 machine, AMD EPYC 9V74, four-CPU quota, 16 GiB memory, temporary local files, Chromium 151.0.7922.173, Node 22.24.0 host, Node 24.19.0 build and helper processes, npm 11.9.0. The browser, editor, real npm packages, compression, checksums, file modes, Vite builds and saved pages ran locally. Identity, the GitHub checkout, SDK, Drive mounts, separate users, teardown and provider firewall were simulated. File cleanup ran outside the timed span.

An independent disposable Convex backend also processed concurrent HTTP reservations with test identities and a simulated receipt. Twenty requests produced a single writer. After publication all 20 readers saw the same generation. Project deletion detached it and enqueued cleanup. The focused tests advance the scheduler clock and simulate the signed web callback and provider deletion.

The timing samples predate the shutdown, cache and mount recovery fixes. A separate Linux CI test runs the trusted helper as root and the Vite app as the unprivileged runner with storage off, on save and on restore. It checks cache writes and denies package writes, permission changes and replacement of the installed directory.

There was no deployed test. Vercel Sandbox boot, account and firewall enforcement, Drive latency, persistence after stop, real expiry and physical deletion, end-to-end production timings and billing remain unverified.

## Reproduce locally

Use the checked-in fixtures, Linux, GNU tar, curl, Chromium and `npm ci`. Build the [offline wrapper](editor-performance.md#cloud-component-editor-measurements) and export `STUDIO_EDITOR_BUILD_WRAPPER` as shown there. The wrapper denies socket and connect in the actual build subprocess. Run the following separately on an otherwise idle machine.

```sh
# Use Node 24 and npm 11 on PATH for the simulated VM.
npm run --silent profile:editor:installs -- --runs=10 > build/install-profile.jsonl
export STUDIO_EDITOR_TEST_NODE="$(command -v node)"
export PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
# NODE22 is the absolute path to the Node 22 host executable.
"$NODE22" --conditions=import --import tsx scripts/editor/benchmark-installs.ts \
  --runs=10 --rtt=40 > build/install-opens.jsonl
```

The benchmark also runs with `npm run benchmark:editor:installs` on Node 22.15+ using that Node for both roles. Run `npm run test:editor:installs` for the focused regression tests.
