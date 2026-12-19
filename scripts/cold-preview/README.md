# Fresh repository component preview

This local diagnostic answers one question. Can Studio load a specific React component from a pinned GitHub commit in a fresh environment and apply an edit in Chromium? No existing target checkout, target dependencies or browser session is reused. The operator supplies a source file, an export and an authorized GitHub revision. Nothing is written to the target repository.

## Run locally

Use a trusted Studio OS checkout with its locked dev dependencies installed, Linux, Git, curl and local Docker with the Playwright image pinned in `run.mjs`. The container runs as UID 1000 and needs read access to the mounted files. Use a standard Git credential helper for private repos. Allow GitHub, the public npm registry and the container image registry on the host. Each output directory must be new.

```sh
node --test scripts/cold-preview/*.test.mjs

node scripts/cold-preview/run.mjs litterthanlit/litt.md f38ac18be0f7d7d67cce10e22e9951c7c2022c8b gallery/src/components/button.tsx Button proof-litt Save '{"material":"matte"}' '{"cssVars":{"--press-scale":"0.92"}}'
node scripts/cold-preview/run.mjs shadcn-ui/ui b19754fa65a9b47d361d1c4c3d4167505fdaf41c apps/v4/registry/new-york-v4/ui/badge.tsx Badge proof-badge Inbox '{}' '{"props":{"variant":"secondary"}}'
node scripts/cold-preview/run.mjs litterthanlit/studio-os 366bfe695b2d48655c8c875927105d88844fb57c components/ui/studio-button.tsx StudioButton proof-studio 'Create project' '{}' '{"props":{"variant":"secondary"}}'
```

Arguments after the output directory are a label, optional JSON for the discovered context and optional JSON for a change to props or CSS variables. Use only non-sensitive inputs. They appear in command arguments and reports.

## What to inspect

- `report.json` records the source revision, phases, lockfile identity, planned packages, discovered context, mount source and computed browser measurements. A blocked run exits nonzero and includes the failed phase.
- `preview.png` and `updated.png` show the initial render and the live edit. `pressed.png` and `updated-pressed.png` capture the same states during a mouse press. Transparent previews use a dark or light host background according to the selected theme. A pass requires the component to display the supplied text, signal readiness, accept an update, show the updated text and report no runtime errors. Compare the measured styles separately for the specific change of interest.
- A generated mount uses the selected export directly. A gallery match identifies an example in the inventory. Neither implies the whole surrounding page ran.
- If an entry stylesheet has one missing relative CSS import and the checkout has one matching Tailwind theme beside discovered tokens, the diagnostic tries that theme and marks `discovery.approximateTheme`. Generated CSS can have additional transformations. No screenshot here is an approval baseline.

## Scope and trust

This is a local experiment for authorized repositories. The host fetches a fresh bare Git repository and downloads only canonical public npm tarballs with matching locked SHA-512 digests. Source discovery and browser execution use separate disposable Docker containers with network disabled, a read-only root and mounts, a temporary working directory, and CPU, memory and process limits. The worker receives no host credential environment. It uses Studio's CSS toolchain and the target's React runtime. It skips target lifecycle scripts and build commands. Local Docker and mounted developer dependencies are unsuitable as a multi-tenant trust boundary.

The diagnostic covers a subset of npm v3 and pnpm v9 lockfiles with one compatible resolution per required package, supported source imports and simple text children. It cannot guarantee complete rendering for apps with providers, generated code, remote fonts, arbitrary CSS plugins, native packages, nested dependencies or workspace links. Its CSS check covers simple relative imports in entry files. Source size checks occur after Git fetch. The output is untrusted local evidence only.

The Studio app, authenticated API and agent tools are unchanged. Production still needs owner-scoped provisioning, durable progress and retry, an isolated hosted runner and independent verification.
