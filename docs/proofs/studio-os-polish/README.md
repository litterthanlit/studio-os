# Studio OS polish verification

All 18 application commits build directly on [#191](https://github.com/litterthanlit/studio-os/pull/191). Both the branch and the pull request resolved to the same commit on December 21, 2026. The original patch still matches the application diff byte for byte. The follow-up commit contains only this report and six PNGs.

| Revision | Commit |
| --- | --- |
| Before · `codex/component-integration` | [`4641dadf9a05f6b900432cf15d96bffcf41676a8`](https://github.com/litterthanlit/studio-os/commit/4641dadf9a05f6b900432cf15d96bffcf41676a8) |
| After · `fix/studio-os-polish` application code | [`839a0426c6f266691ce395c8b2c4d016613a150d`](https://github.com/litterthanlit/studio-os/commit/839a0426c6f266691ce395c8b2c4d016613a150d) |

## Screenshots

These are unedited Chromium screenshots using the same fixture, theme, viewport and device scale of 1 in each pair. The first two pairs use local production builds without a configured sign-in provider. The third uses the Button acceptance fixture and each build’s compiled editor CSS.

### Starter canvas · 375 × 760

Open `/canvas?project=starter-canvas` with empty project storage. The desktop artboard originally started 673 pixels from the left edge, beyond the viewport. It now starts at 16 pixels and fits with the entire toolbar visible.

| Before | After |
| --- | --- |
| ![Starter canvas with the artboard offscreen and toolbar cut off](./starter-before.png) | ![Starter canvas with the complete desktop artboard and toolbar in view](./starter-after.png) |

### Local projects · 375 × 760

Open `/home` in a fresh local workspace. The empty state now offers folder import, a blank project and the starter canvas. The test folder stayed in the browser.

| Before | After |
| --- | --- |
| ![Empty project list offering a GitHub repository](./home-before.png) | ![Local project list offering folder import, a blank project and the starter](./home-after.png) |

### Live component inspector · 320 × 780

Reopen the saved Button experiment and select **All properties**. Horizontal overflow fell from 24 pixels to zero. Close and Save experiment B passed hit tests on three tabs at six widths in both web and embedded views.

| Before | After |
| --- | --- |
| ![Inspector with the Close button clipped at the right edge](./panel-before.png) | ![Inspector with the full Close button and context controls visible](./panel-after.png) |

## Verification

Local runs used Node.js 24.19.0 and Chromium 151 on Linux. Browser fixtures pinned [litt.md](https://github.com/litterthanlit/litt.md/commit/f38ac18be0f7d7d67cce10e22e9951c7c2022c8b) and [shadcn/ui](https://github.com/shadcn-ui/ui/commit/b19754fa65a9b47d361d1c4c3d4167505fdaf41c).

| Check | Result |
| --- | --- |
| Stack and test coverage | All 85 existing focused tests passed on both revisions. Two new tests for isolated fonts and button release brought the total to 87, with zero skipped. The narrower command documented in #191 also passed all 63 tests in its subset. All original proof commands remain registered. The live edit command now runs the button regression before the existing workflow. |
| CSS and preview integration | Both revisions returned identical contexts for spaced data selectors, dark mode and scoped CSS Modules. The production route manifests included all 15 required files for MCP and preview, and all 32 for the component handler. |
| Isolated fonts | On the first Button preview, #191 logged two blocked Geist font requests. The updated preview logged none. The `font-src data:` policy stayed in place. The isolated browser loaded both the nested stylesheet and CSS Module font fixtures with all network requests blocked. |
| `npm run verify` | Lint, TypeScript and production build passed. The build generated 73 static pages. Lint reported 189 warnings, zero errors and no new warnings in the 67 changed source and test files. |
| `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | 131 of 131 scripts passed. The runner flagged 22 scripts for skip messages. See the separate browser and service coverage below. |
| Screenshot-enabled checks | Onboarding and implementation review passed with Chromium. A matching page had zero drift. Review detected a missing approved button at 0.5% overall drift and returned inconclusive for a stale target. |
| HTML import and rendering | The six-document timing sample had a 784.5 ms median with zero screenshot retries on this machine. All eight render fixtures matched the canvas pixel for pixel using locally available fonts. Exported documents also matched the renderer. |
| Import and storage | A three-page import produced three nonblank screens and a gallery cover. Failed writes showed a retry, navigation could be cancelled, and cache cleanup preserved unique drafts. All seven protected entry routes stayed locked when sign-in was required. |
| Live components | One cold open started one preparation and one worker. Button press scale changed from 0.97 to 0.94 and resumed at 0.94 in two clean sessions. No implementation job started. All seven verifier regression groups and all 17 v1.3 checks passed locally. |
| Production browser checks | All 13 scenarios passed, including canvas controls at 11 viewport widths. The starter exported a 1440 × 1380 PNG and a 2880 × 2760 WebP. The ZIP passed its CRC check, the TSX matched the clipboard and transpiled, and the HTML rendered at 1440 × 1380. Inserting a section and undoing it restored the original layout. |
| Build and dependency checks | Six CI selection tests passed. The Connect CLI built, and rebuilding the embedded canvas left the tracked bundle unchanged. The production dependency audit found no critical issues. Both revisions produced the same 13 advisories, including 12 high and one moderate. |

## Coverage limits

- The screenshot-enabled pass covered 25 scripts, including all 16 Chromium suites from CI and all 22 scripts flagged by the full runner. One flag came from a test name about skipping unrelated build tools. The external Google Fonts check and the remote font and image check skipped because the hosts were unreachable locally.
- Live Convex and model checks require credentials that were unavailable. Email delivery was untested. The live code-export request returned HTTP 401. Browser downloads and local export generation were verified separately.
- Component checks used real Chromium and pinned repositories with simulated cloud storage and worker transport. Both first-open traces intentionally simulated a cache miss with HTTP 404. The hosted sandbox and signed-in external hosts remain unverified. Approval stayed blocked with `TRUSTED_WORKSPACE_UNAVAILABLE`.

## Reproduce the main checks

Use `npm ci`, set `CHROMIUM_PATH` to the Chromium executable, and configure the browser and fixture paths in the [component verifier guide](../../../tests/live-component-verifier/README.md). The focused analyzer tests also use `STUDIO_AUDIT_SCRATCH_DIR`. For complete coverage, place the pinned litt.md and shadcn/ui checkouts there as `litt-md` and `shadcn-ui`, alongside [`audit-185-188/sonner`](https://github.com/emilkowalski/sonner/commit/54696217303eb4ba3b14ff6abd9aa7d69e3a38ec) and [`audit-185-188/next-learn`](https://github.com/vercel/next-learn/commit/bb2558441a6673ab76c89914c25018bffa27a2ba).

```sh
npm --prefix packages/connect run build
npm run build:mcp-app
npm run verify
STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all
npm run proof:onboarding
npm run proof:impl-review
node --import tsx scripts/reconcile-screenshot-import-proof.ts
node --import tsx scripts/reconcile-drawer-cold-trace.ts
node --import tsx scripts/reconcile-litt-acceptance-proof.ts
node --import tsx --test --test-concurrency=2 scripts/cold-preview/*.test.mjs scripts/*.test.ts tests/component-analyzer/*.test.ts
```

With a local production server running on port 3000 and no sign-in provider, run `node --import tsx scripts/canvas-responsive-smoke.ts http://127.0.0.1:3000 --local-only` for the responsive canvas and export checks.
