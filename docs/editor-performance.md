# Cloud component editor measurements

Use Node 22, `npm ci` and Chromium. Run from the repository root with the machine otherwise idle.

```sh
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium npm run benchmark:editor -- --runs=5 --rtt=40 --out=build/editor-stats.json
```

Omit the executable path to use Playwright's installed Chromium. One run is a smoke test. With multiple runs the first complete journey per fixture warms the npm cache and the process, then the script reports the median of each column over the requested runs. Use an odd run count. Set `--rtt=0` for local calls without the 40 ms simulated round trip. Compare the same browser, hardware, cache conditions and settings. The JSON contains the raw samples, medians, machine and bundle sizes.

## What runs

The fixtures are the [Vite checkout](../scripts/cloud/runner/vite), the [generated standalone Next.js starter](../scripts/editor/fresh-next) and a generated Vite report with 806 editable parts and over 5,300 DOM elements. Each run gets a fresh store, browser context and build directories. Both the initial build and Keep use the packed runner, the fixture's lockfile, real npm installs with scripts disabled, a Vite build and the sealed component page. Reload uses the saved design. The browser also checks the draft and the font size in both review frames.

The harness bundles the owner Workshop in production mode with esbuild and exercises the real session controller and Convex functions in memory. It simulates sign-in, a pinned GitHub checkout, the sandbox SDK, users, permissions and the network policy transition. It uses only these trusted fixtures. `STUDIO_EDITOR_BUILD_WRAPPER` can name an executable that runs the supplied Node command with additional local isolation. The owner endpoint has a fixed per-call delay. No real host, network bandwidth, VM provisioning, cloud database latency or cold registry is measured. The timers include local adapter overhead such as cleaning up the build directories.

- **First open** runs from the consent click to the first animation frame with a visible heading of the expected size and loaded fonts. It excludes the static catalog search.
- **Repeat open** runs from the saved URL's reload navigation start to the same point. It includes the editor bundle. The browser must do this without a build.
- **Drag** moves the type-size slider 120 steps in three passes. FPS counts distinct computed heading sizes observed in the component at animation frames during the gesture. Frame p95 measures the gaps between those changes. The test rejects editor calls or Web Storage writes while dragging.
- **Typing** measures the final digit's input event to the animation frame with that computed size, before Enter. Each of the 50 edits must save. Browser timestamps share a time origin across frames. These are rendering opportunities, not a physical display measurement.
- **Memory** is the retained JavaScript heap after forced garbage collection just before and after the 50 edits. Chromium's separate frame heap is included when present. This excludes native, GPU and server memory.
- **Keep** runs from the click through saving, a new build, the editor's visual check and both visible review headings.
- **Bytes** count raw and gzip-compressed owner HTML, CSS and JavaScript loaded at open, the complete owner build, the committed offline chat page and each sealed component. The owner bundle is a repeatable comparison of the editor itself. The rest of the Next.js site and authentication shell are outside the measurement. Run `npm run build:mcp-app` after changing shared editor code so the chat measurement uses the new page.

## Before at d33a261e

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

Each median is computed separately, including growth within a run. Baseline bottlenecks worth addressing are the standalone Next.js install on both open and Keep, repeated frame work for a large document, and loading all 1.05 MB of the owner editor and fetching sequential page pieces on the critical path.
