# Preview ↔ Editor Bridge

Live bidirectional editing bridge between a host editor and an opaque-origin sandboxed preview iframe (`sandbox="allow-scripts allow-forms"`, no `allow-same-origin`, `origin === "null"`).

## Sandbox boundary & `MessageChannel` protocol

- **Isolation:** The preview iframe never receives `allow-same-origin`. Host cookies, `localStorage`, and parent DOM stay unreachable.
- **Private channel:** On startup, [sandbox-client.ts](../lib/preview-bridge/sandbox-client.ts) adopts `window.__STUDIO_BRIDGE_PORT__` if present or creates a `MessageChannel` and transfers `port2` once via `window.parent.postMessage`. [protocol.ts](../lib/preview-bridge/protocol.ts) (`isBridgeHandshakeEvent`) verifies `event.origin === "null"`, `event.source === iframe.contentWindow`, `event.ports.length === 1`, and the handshake type/version.
- **Strict validation:** Every message from the sandbox passes through `parseSandboxMessage` (plain objects only, rejects `__proto__`/`constructor`/`prototype`, bounds string/array sizes and finite coordinates). Forged `window.postMessage` traffic is ignored.
- **Zero-reload live controls:**
  - `set-mode` (`interact` | `edit`): attaches capture-phase tap/click/submit/focus listeners (`touchstart`/`touchend` + `click`/`submit`/`focusin`) only in `edit` mode; zero capture listeners run in `interact` mode.
  - `set-theme` (`light` | `dark`): updates `data-theme`, `colorScheme`, `window.matchMedia("(prefers-color-scheme: ...)")` (including `change` events), and `@media (prefers-color-scheme)` stylesheet rules live without reloading the iframe.
  - `apply-edits`, `select-clear`, `highlight-scope`: update `<style data-studio-bridge-edits>` and selection outlines live while preserving form and React state.

## Fail-closed source mapping & JSX AST manifest

- **Build-time emitter ([jsx-source-manifest.ts](../lib/preview-bridge/jsx-source-manifest.ts)):** `instrumentJsxSource(filePath, source, options?)` uses repo-native `typescript` with reverse-offset splicing to preserve formatting and 1:1 line numbers.
  - Rejects empty, absolute, `..` traversal, and `node_modules/` paths (`skipped: "invalid-path" | "node-modules"`).
  - Instruments intrinsic lowercase HTML/SVG elements with `data-studio-source="file:line:col"` and records enclosing PascalCase `componentName` (e.g. `TransferRow · li`). Skips custom PascalCase components and `<Fragment>` / `<>`.
  - Marks `dangerouslySetInnerHTML` elements with `data-studio-dynamic-html="true"` and omits them from the manifest.
  - Inside `.map()` / `.flatMap()`, accepts only pure, reorder-safe `key` expressions (string literals, safe identifiers/property chains, stable template literals) and emits `data-studio-key={String(<keyExpr>)}` on the mapped root and its repeated intrinsic children (never leaking across a nested `.map()`). Index parameters, numeric literals, and calls (`Math.random()`, `Date.now()`, `crypto.randomUUID()`) emit no key.
- **Runtime resolver ([source-map.ts](../lib/preview-bridge/source-map.ts)):** `resolveSelectionToSource` fails closed on `shadow-dom`, `dynamic-html`, `unmapped-source`, `unverified-manifest`, and `ambiguous-source`. Decorative children (`span`, `svg`, `path`) bubble only to a mapped `button` or `a` with no interactive node in between. Repeated elements require a unique stable key for **Only this one** (otherwise locked with `missing-stable-key` / `duplicate-stable-key` while **All N** stays editable).
- **Injection-hardened CSS:** `buildScopedEditCss` validates manifest membership, editable properties, bounded numeric/color values, and safe attribute names (supporting both `data-studio-source`/`data-studio-key` and `data-src`/`data-copy`), emitting `all` rules before `only-this` rules. `describeSourceEdit` emits structured `file:line` handoff summaries.

## Integration points

- **Built-app sandbox (`#242`):**
  1. In `lib/cloud/built/BuildFrame.tsx`, remove `key={theme}` on `<iframe>`, keep the handshake `MessagePort` open instead of calling `port.close()`, pass it to `connectPreviewBridge(iframe, { port, onMessage })` from [index.ts](../lib/preview-bridge/index.ts), and drive theme changes via `controller.setTheme(theme)`.
  2. In `lib/cloud/built/runtime.ts`, keep `channel.port1` open, assign `window.__STUDIO_BRIDGE_PORT__ = channel.port1` after writing the document, and inject `buildSandboxBridgeScript({ initialTheme: theme })` before project modules run.
  3. Run `instrumentJsxSource` during the repo build step and pass the emitted `SourceManifest` to the parent host.
- **Inspector & scaled phone viewport (`#244`):**
  1. Connect the preview frame with `connectPreviewBridge`, resolve selections via `resolveSelectionToSource`, and render edit overlays using `mapIframeRectToHost(rect, iframeBox, scale)` so `transform: scale()` viewports stay aligned within sub-pixel accuracy.
  2. Wire `FullInspector.jsx` scope toggles (`All N` vs `Only this one`) to `resolved.scopes`, emit live CSS via `buildScopedEditCss(..., { sourceAttr, keyAttr })`, and hand off code patches with `describeSourceEdit`.

## Verification boundary

Run `npm run test:cloud:bridge` ([preview-bridge-proof.ts](../scripts/cloud/preview-bridge-proof.ts)):

- **Real:** TypeScript AST instrumentation & manifest generation on a React/TSX app bundled with `esbuild` + React 19; opaque-origin `srcdoc` iframe (`origin === "null"`) in headless Chromium Mobile (`390×844` and `360×740` scaled `360/390`) and Mobile WebKit (`390×844`) with real touch taps, form state survival, live `prefers-color-scheme` updates, React list reorder, fail-closed Shadow DOM / `dangerouslySetInnerHTML` / 3rd-party / tampered-source checks, and sandbox escape probes.
- **Simulated:** Local `127.0.0.1` test host shell instead of Next.js `BuildFrame.tsx` / `FullInspector.jsx` (tracked in `#242` and `#244`).
- **Untested:** Physical iOS Safari device touch gestures, multi-file Vite/Next bundler plugin wiring, and source-file AST write-back after approval.
