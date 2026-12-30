# Cloud component editor measurements

See [private package installs](editor-installs.md) for the current ten-run comparison of first opens, fresh builds with saved packages and saved-page reloads. The older comparisons below ran without saved installs.

Use Node 22, `npm ci` and Chromium. Run from the repository root with the machine otherwise idle.

```sh
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium npm run benchmark:editor -- --runs=5 --rtt=40 --out=build/editor-stats.json
```

Omit the executable path to use Playwright's installed Chromium. One run is a smoke test. With multiple runs the first complete journey per fixture warms the npm cache and the process, then the script reports the median of each column over the requested runs. Use an odd run count to get the middle observation. Set `--rtt=0` for local calls without the 40 ms simulated round trip. Compare the same browser, hardware, cache conditions and settings. The JSON contains the raw samples, medians, machine and bundle sizes.

<details>
<summary>Match the optional network restriction on Linux</summary>

The measurements used this local wrapper with libseccomp 2. It denies `socket` and `connect` in the build subprocess and its children. The npm install happens separately. This extra check only applies to the trusted fixtures and cannot replace sandbox isolation.

```sh
mkdir -p build
cc -x c - -o build/editor-offline -l:libseccomp.so.2 <<'C'
#include <stdint.h>
#include <unistd.h>
#include <errno.h>
#include <sys/syscall.h>
extern void *seccomp_init(uint32_t);
extern int seccomp_rule_add(void *, uint32_t, int, unsigned int, ...);
extern int seccomp_load(void *);
int main(int argc, char **argv) {
  void *filter=seccomp_init(0x7fff0000U);
  if (!filter || argc < 2) return 98;
  if (seccomp_rule_add(filter,0x50000U|EPERM,SYS_socket,0) || seccomp_rule_add(filter,0x50000U|EPERM,SYS_connect,0) || seccomp_load(filter)) return 99;
  execv(argv[1], argv+1);
  return 100;
}
C
export STUDIO_EDITOR_BUILD_WRAPPER="$PWD/build/editor-offline"
```

Run the benchmark command above in the same shell. Set the variable again if switching checkouts.

</details>

## What runs

The four fixtures are the [Vite checkout](../scripts/cloud/runner/vite), the [generated standalone Next.js starter](../scripts/editor/fresh-next), that starter with [two additional packages](../scripts/editor/next-common.json) and a generated Vite report with 806 editable parts and over 5,300 DOM elements. Both Next.js apps include the generated `eslint.config.mjs`. The second adds the exact lock entries from installing `lucide-react@0.574.0` and `clsx@2.1.1`. Chromium checks the rendered icon and both class names.

Each run gets a fresh store, browser context and build directories. Both the initial build and Keep use the packed runner, the fixture's lockfile, real npm installs with scripts disabled, a Vite build and the sealed component page. The harness counts lock entries, including the root, in the app metadata sent to npm. It verifies the same count on Keep. Reload uses the saved design. The browser also checks the draft and the font size in both review frames.

The harness bundles the owner Workshop in production mode with esbuild and exercises the real session controller and Convex functions in memory. It simulates sign-in, a pinned GitHub checkout, the sandbox SDK, users, permissions and the network policy transition. It uses only these trusted fixtures. `STUDIO_EDITOR_BUILD_WRAPPER` can name an executable that runs the supplied Node command with additional local isolation. The owner endpoint has a fixed per-call delay. No real host, network bandwidth, VM provisioning, cloud database latency or cold registry is measured. The timers include local adapter overhead such as cleaning up the build directories.

- **First open** runs from the consent click to the first animation frame with a visible heading of the expected size and loaded fonts. It excludes the static catalog search.
- **Repeat open** runs from the saved URL's reload navigation start to the same point. It includes the editor bundle. The browser must do this without a build.
- **Drag** moves the type-size slider 120 steps in three passes across the middle of its track. FPS counts distinct computed heading sizes observed in the component at animation frames during the gesture. Frame p95 measures the gaps between those changes. The test rejects editor calls or Web Storage writes while dragging.
- **Typing** measures the final digit's input event to the animation frame with that computed size, before Enter. Each of the 50 edits must save. Browser timestamps share a time origin across frames. The endpoint is a rendering opportunity. Physical display latency is outside the measurement.
- **Memory** is the retained JavaScript heap after forced garbage collection just before and after the 50 edits. Chromium's separate frame heap is included when present. This excludes native, GPU and server memory.
- **Keep** runs from the click through saving, a new build, the editor's visual check and both visible review headings.
- **Bytes** count raw and gzip-compressed owner HTML, CSS and JavaScript loaded at open, the complete owner build, the committed offline chat page and each sealed component. The owner bundle is a repeatable comparison of the editor itself. The rest of the Next.js site and authentication shell are outside the measurement. Run `npm run build:mcp-app` after changing shared editor code so the chat measurement uses the new page.

## Review measurements from a63e74b3

The original starter omitted the generated ESLint configuration. Adding it to the old code made the editor install all 442 entries. Lint and formatter configuration files now stay in the snapshot and are skipped when checking which imports the preview needs. All entries in the original lock still undergo validation. Build configuration, unknown dependencies and workspaces still trigger the conservative install.

Medians for `a63e74b3` → this branch with `2385005a` merged. The same machine ran each fixture ten times per version in two blocks of five. The first block ran the reviewed code first and the second ran it last. Each version had a fresh warm-up per fixture in each block. The [80 raw samples](editor-review-samples.csv) exclude warm-ups. Each column uses the midpoint of the fifth and sixth sorted observations, rounded to one decimal place.

The machine used Linux, an AMD EPYC 9V74 with a four-CPU quota, Node v22.24.0, npm 11.9.0, Chromium 151.0.7922.173, a shared local npm cache and the offline wrapper above. Each request added 40 ms.

| Fixture | Lock entries | First open ms | Repeat ms | Drag fps | Type p95 ms | Keep ms | Heap after 50 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Vite | 46 → 46 | 1329.7 → 1327.7 | 210.8 → 204.2 | 59.6 → 59 | 16.5 → 16.5 | 1607 → 1660.9 | 7 → 7 |
| Fresh Next.js | 442 → 51 | 8698.4 → 1637.9 | 259.2 → 242.1 | 52.6 → 56.1 | 16.4 → 16.8 | 9985.1 → 1780.1 | 7.2 → 7.2 |
| Next.js with lucide-react + clsx | 444 → 444 | 8641.8 → 10115.5 | 234.6 → 247.1 | 54.8 → 52.8 | 16.4 → 16.8 | 9308.9 → 10437.4 | 7.3 → 7.3 |
| Large (806 parts) | 46 → 46 | 1463 → 1640.9 | 312 → 310.7 | 56.6 → 56.5 | 16.7 → 16.3 | 2052.8 → 2172.8 | 8.9 → 8.9 |

| Fixture | Install ms | Keep install ms | Frame p95 ms | Type p50 ms | Heap growth MiB | Component gzip B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Vite | 754.5 → 773.1 | 867 → 864.3 | 17.7 → 18.6 | 7.7 → 6.6 | 0.4 → 0.4 | 65129 → 65129 |
| Fresh Next.js | 7667.8 → 794.2 | 8666.6 → 852 | 25.2 → 17.8 | 7.6 → 7.2 | 0.4 → 0.4 | 135527 → 135579 |
| Next.js with lucide-react + clsx | 7503.1 → 8652.8 | 8089 → 8981 | 24.5 → 18.5 | 7.3 → 7.5 | 0.4 → 0.4 | 136298 → 136347 |
| Large (806 parts) | 729.7 → 854.3 | 846.2 → 778.5 | 22.8 → 20.7 | 12.3 → 12.3 | 0.7 → 0.7 | 69805 → 69805 |

- **Generated starter.** First open took 81.2% less time and Keep took 82.2% less. All ten opens finished in 1.43–1.94 seconds, compared with 8.09–10.83 seconds on the reviewed code. The install step shrank in both blocks.
- **Two extra packages.** The app still needs the full 444-entry install under the current dependency rules. First open took 17.1% longer and Keep took 12.1% longer. Installation alone took 8.65 and 8.98 seconds respectively. The npm arguments, app manifests, lockfiles and builder metadata matched byte for byte between versions. Installation took longer in both blocks. The data does not establish why. Median Vite build time on first open also rose from 524 to 660 ms.
- **Vite and interaction.** First open on small Vite changed by 2 ms and Keep took 54 ms longer. The large component took 178 ms longer to open and 120 ms longer to Keep. Its median drag rate was 56.5 visible changes per second, with individual runs from 47.6 to 59.4. Every drag completed without an editor request or Web Storage write. All saved opens used one page request. The 50-edit heap medians stayed the same across versions.

| Payload | Bytes | Gzip bytes |
| --- | ---: | ---: |
| Workshop on open | 432862 → 434173 | 134097 → 134529 |
| Workshop including deferred code | 1059268 → 1060579 | 313728 → 314160 |
| Offline chat | 1958906 → 1960099 | 566326 → 566710 |

In separate production builds, the initial owner JavaScript stayed at nine chunks and grew from 502,991 to 504,031 raw bytes, or 160,742 to 161,072 bytes gzipped (+330). See the [production measurement](#original-nextjs-production-build) below for the command.

### Reproduce the comparison

Use the benchmark command above on the current checkout. To run the same four fixtures against the reviewed code, copy only the harness and the two new fixture files into an isolated copy of that revision.

```sh
before=$(mktemp -d)
git archive a63e74b3 | tar -x -C "$before"
git archive HEAD scripts/editor/benchmark.ts scripts/editor/test-build.ts \
  scripts/editor/fresh-next/eslint.config.mjs scripts/editor/next-common.json | tar -x -C "$before"
(
  cd "$before" && npm ci --ignore-scripts &&
  PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium npm run benchmark:editor -- --runs=5 --rtt=40 --out=before.json
)
```

## Original comparison from d33a261e to a63e74b3

The three-fixture results below belong to the initial draft. Its Next.js starter omitted `eslint.config.mjs`. Use the four-fixture comparison above for the current branch.

### Before at d33a261e

Medians of 5 measured runs after one warm-up per fixture. AMD EPYC 9V74 80-Core Processor, Linux, four CPU quota, Node v22.24.0, Chromium 151.0.7922.173, npm 11.9, 40 ms per request. A local seccomp wrapper also denied socket creation and connections during the offline build.

| Fixture | First ms | Repeat ms | Drag fps | Frame p95 ms | Type p50 ms | Type p95 ms | Keep ms | Heap start MiB | After 50 MiB | Growth MiB | Component gzip B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| vite | 1269.5 | 252.7 | 59.5 | 16.9 | 6.2 | 15.4 | 1472.1 | 7.2 | 7.6 | 0.4 | 64955 |
| fresh-next | 9419.6 | 313.4 | 55.9 | 31.7 | 10.6 | 19.7 | 9932.3 | 7.4 | 7.7 | 0.3 | 135343 |
| large | 1569.4 | 345.3 | 17 | 106.9 | 25 | 38.5 | 2219.8 | 8.8 | 9.4 | 0.7 | 69627 |

| Fixture | First install ms | App ms | Studio tools ms | Vite ms | Keep install ms | Keep Vite ms | Page requests on repeat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| vite | 689.7 | 689.7 | 0 | 273.8 | 812.3 | 304.3 | 1 |
| fresh-next | 8201.9 | 7294.7 | 943.5 | 411 | 8732.1 | 422.3 | 2 |
| large | 689.2 | 689.2 | 0 | 363.3 | 778.1 | 375.5 | 1 |

| Bundle | Bytes | Gzip bytes |
| --- | ---: | ---: |
| Workshop on open | 1050408 | 309974 |
| Workshop including deferred code | 1050408 | 309974 |
| Offline chat | 1955565 | 565379 |

Each median is computed separately, including growth within a run. The baseline was measured and committed in `928df1e2` before making any editor changes. To compare the original behavior again, run that commit with the same options.

### What changed

1. **Building Next.js components.** Installation took 8.2 of 9.4 seconds on first open and 8.7 of 9.9 seconds on Keep. A standalone client preview with known imports can skip the Next compiler, linter and type checker. The starter needs 51 of the original 442 lock entries, counting the root. Studio validates the full lock first and preserves the exact versions, tarball URLs and integrity checks for retained packages. Workspaces, unfamiliar packages, generators and uncertain imports keep the full applicable install. The app and Studio tool installs overlap in separate directories and accounts. Both must finish before the sandbox confirms networking is off and receives any source.
2. **Dragging and typing.** The large component went over 100 ms between visible changes at p95. Updating a declaration in place avoids recreating the CSS layer and making the whole document lay out again. The owner sends live edits straight to the frame, holds its height steady during the gesture and commits once on release. The tests also hold an agent response across a gesture and check the full inspector separately.
3. **Opening the owner editor.** The full inspector now loads on demand. A successful build returns the sealed page with the saved design. An owner reopening a saved design gets the bounded page in one response. Chat still reads smaller pieces and includes all inspector code for offline use.

### After the performance, recovery and file-filter changes

Medians of 5 measured runs after one warm-up per fixture. AMD EPYC 9V74 80-Core Processor, Linux, four CPU quota, Node v22.24.0, Chromium 151.0.7922.173, npm 11.9, 40 ms per request. A local seccomp wrapper also denied socket creation and connections during the offline build.

| Fixture | First ms | Repeat ms | Drag fps | Frame p95 ms | Type p50 ms | Type p95 ms | Keep ms | Heap start MiB | After 50 MiB | Growth MiB | Component gzip B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| vite | 1392.5 | 274.1 | 57.5 | 17.5 | 6.8 | 15.1 | 1634.9 | 6.6 | 7 | 0.4 | 65129 |
| fresh-next | 1687.9 | 251 | 57.1 | 18.2 | 7.1 | 16.7 | 1885.5 | 6.8 | 7.2 | 0.4 | 135527 |
| large | 1706.7 | 363.6 | 53.4 | 24.4 | 11.8 | 16.2 | 2412.2 | 8.2 | 8.9 | 0.7 | 69805 |

| Fixture | First install ms | App ms | Studio tools ms | Vite ms | Keep install ms | Keep Vite ms | Page requests on repeat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| vite | 839.4 | 839.4 | 0 | 296.4 | 854.6 | 294.8 | 1 |
| fresh-next | 906.9 | 619.2 | 906.9 | 418.5 | 900.6 | 439.4 | 1 |
| large | 910.8 | 910.8 | 0 | 430.3 | 877.5 | 570.1 | 1 |

| Bundle | Bytes | Gzip bytes |
| --- | ---: | ---: |
| Workshop on open | 432862 | 134097 |
| Workshop including deferred code | 1059268 | 313728 |
| Offline chat | 1958906 | 566326 |

The [60 individual samples](editor-performance-samples.csv) exclude warm-ups. Each run counts its own 50 edits. In this first comparison, the median Next.js time fell by 82% on open and 81% on Keep. On the large component, drag throughput rose from 17 to 53.4 fps. Its p95 time between changes went from 106.9 to 24.4 ms. The two Next.js install durations now overlap, so adding them overstates elapsed time.

### Reverse-order check

The first comparison showed substantial variation in npm install times. The second comparison ran both versions in reverse order on the same machine. Each version had a fresh warm-up and five more measured runs per fixture. The second baseline used the original editor with the benchmark files from `928df1e2`. In the CSV, block 1 ran before then after and block 2 ran after then before. Both versions used the same lockfile, Chromium binary, local npm cache and offline build wrapper. The tables always show before → after.

| Fixture | First open ms | Repeat ms | Drag fps | Type p95 ms | Keep ms | Heap after 50 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Vite | 1520.5 → 1311.6 | 257 → 237.5 | 58.2 → 57.8 | 16.5 → 15.2 | 1668.6 → 1601.9 | 7.6 → 7 |
| Fresh Next.js | 9591.1 → 1506.7 | 303.4 → 237.3 | 51 → 56.4 | 20.3 → 17 | 10146.9 → 1814 | 7.7 → 7.2 |
| Large (806 parts) | 1834.7 → 1502.4 | 365.3 → 312.8 | 16.2 → 56.4 | 40.4 → 16 | 2605 → 2203.3 | 9.4 → 8.9 |

### Combined results

Each cell below is the median of ten measured runs per version, rounded to one decimal place. For ten values, the median averages the fifth and sixth sorted observations. The first five baseline runs above were recorded before changing any editor code.

| Fixture | First open ms | Repeat ms | Drag fps | Type p95 ms | Keep ms | Heap after 50 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Vite | 1332.2 → 1336.4 | 254.9 → 241.8 | 58.8 → 57.7 | 16 → 15.2 | 1615.5 → 1609 | 7.6 → 7 |
| Fresh Next.js | 9505.4 → 1567.6 | 308.4 → 247.1 | 53.5 → 57 | 20 → 16.8 | 10038.6 → 1849.8 | 7.7 → 7.2 |
| Large (806 parts) | 1613 → 1550.5 | 349.4 → 313.8 | 16.6 → 55.6 | 39.5 → 16.1 | 2283.6 → 2327.9 | 9.4 → 8.9 |

#### What held up across both comparisons

- On the fresh Next.js starter, first open took 83.5% less time and Keep took 81.6% less time across the ten runs. Median elapsed installation time fell from 8,378 to 834.5 ms on first open and from 8,715.1 to 869.9 ms on Keep. Reopening went from two page requests to one. Workspaces and apps that use other dependencies can still need the larger install.
- The large component went from 15.4–17.8 to 49.5–57.2 visible changes per second across individual runs. The median p95 gap fell from 107.4 to 22.9 ms. Typing p95 fell by 59.2%. A steady 60 fps remains out of reach on this fixture. Every measured drag completed without an editor request or Web Storage write.
- First open and Keep on both Vite fixtures were 9–11% slower in the first comparison and faster in the second. npm timings varied substantially. Across both comparisons, small Vite first open changed by +4.2 ms and Keep by −6.5 ms. Small Vite drag fell by 1.1 fps. Large Keep took 44.3 ms longer and still needs a fresh install and build. These runs give little evidence of a consistent first-open or Keep improvement on Vite.
- Retained heap after 50 edits fell by 0.5–0.6 MiB. Growth during the edits was 0.4 MiB on the small fixtures and 0.7 MiB on the large fixture after the changes. This short run cannot establish long-term memory behavior.
- The initial Workshop payload shrank 56.7% gzipped. Including the deferred inspector, the full Workshop grew by 3,754 gzip bytes. Offline chat grew by 947 gzip bytes. The table below checks the initial owner JavaScript separately in the actual Studio production build.

### Original Next.js production build

The local Studio builds at `d33a261e` and after the changes used the same dependencies and environment. These are the unique JavaScript chunks listed for `Owner.tsx` in the App Router client reference manifest, including shared chunks. Gzip is calculated per file. This measures the initial owner module and its dependencies. The site's HTML, preloaded fonts, CSS, runtime and HTTP caching are separate.

| Build | Chunks | Bytes | Gzip bytes |
| --- | ---: | ---: | ---: |
| Before | 14 | 1245465 | 364778 |
| After | 9 | 502991 | 160742 |

The initial owner JavaScript is 56% smaller gzipped. Opening **All properties** loads the deferred inspector. Reproduce the measurement with `npm run build` and then run the following command at the repository root.

The [new look](editor-look.md) was measured the same way on 30 December 2026, against `2c5d7120`. The initial owner JavaScript grew from 179,766 to 189,442 bytes gzipped. The slider and the Layout block, with the motion code they share, load after that, while the component opens. Once a component is open, everything the page has loaded grew from 153,336 to 269,995 bytes gzipped in the benchmark. That figure counts HTML, CSS and JavaScript. About 22 KB of it is site CSS that the benchmark page left out before and now includes, so the real growth is about 95 KB. One run of `npm run benchmark:editor -- --runs 1` for each build gave these drags:

| Fixture | Before fps | After fps | Before p95 ms | After p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Vite | 60.1 | 59.7 | 17.4 | 17.3 |
| Fresh Next.js | 59.5 | 59.4 | 17.2 | 17.1 |
| Common Next.js | 59.5 | 59.6 | 17.1 | 17.2 |
| Large (806 parts) | 59.7 | 59.9 | 19.1 | 18.4 |

A second set of single runs, on a machine about three times slower, stayed at 59 fps for the three small fixtures. The large one fell to between 41 and 46 fps with the new look and between 37 and 54 before it, so a component of that size has little room to spare.

The new handle stops short of each end of the track, so the benchmark now drags across the middle of it. At the ends the value rests, which would count as lost frames.

To measure the owner JavaScript:

```sh
node <<'NODE'
const fs = require("node:fs"), zlib = require("node:zlib");
require(process.cwd() + "/.next/server/app/cloud/editor/page_client-reference-manifest.js");
const modules = globalThis.__RSC_MANIFEST["/cloud/editor/page"].clientModules;
const chunks = new Set(modules["[project]/app/cloud/editor/Owner.tsx"].chunks);
let raw = 0, gzip = 0;
for (const chunk of chunks) {
  const js = fs.readFileSync(chunk.replace("/_next/", ".next/"));
  raw += js.length;
  gzip += zlib.gzipSync(js).length;
}
console.log({ chunks: chunks.size, raw, gzip });
NODE
```
