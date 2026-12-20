# Hosted component previews

Studio prepares one selected React export on demand. A signed-in owner can start it from the Studio drawer or from an owner-scoped MCP connection. Both use the same project and revision. A cached build can render different props, context dimensions, labels and CSS variables on the first frame.

## Rollout

1. Use a staging Convex deployment with the new schema, functions and indexes. The Studio server and Convex need matching `CONVEX_INTERNAL_API_SECRET` values. Keep the existing read-only GitHub App connection for private repositories.
2. Use Node 24 for Studio. Give the Vercel deployment access to its project's Sandbox service using Vercel OIDC. After approving metered usage, set the server-only variable `STUDIO_COMPONENT_SANDBOX=vercel` on that deployment. No client environment variables or GitHub credentials belong in the VM.
3. Import a repo into a test project or re-sync an older import once. Older versions could store a Git tree ID. Studio now pins the exact commit and its corresponding tree. Old decisions keep their original revision. Start a new decision on the re-synced revision.
4. Select **Edit live** on a supported component. Look for progress while Studio fetches the commit, discovers the component, downloads locked dependencies and builds the document. Open the same component in another tab or via MCP. Confirm that only one sandbox starts. Change a property, save and reopen the decision. Verify the selected context and the saved value on first paint.
5. Check sandbox shutdown and that no snapshot or public route remains. Verify the prior owner's cached result is inaccessible after disconnecting GitHub, re-linking the project or changing its revision.

To stop new hosted work, remove the opt-in flag and redeploy. On Vercel, a missing flag returns `NOT_CONFIGURED` and keeps the server-side fallback disabled. Local development with both provider variables absent continues to support the original local fixtures.

## API behavior

Use `open_component` with `projectId`, repository-relative `modulePath` and `exportName`. The project supplies the authorized repository, package root and commit. Providing a conflicting source revision fails. A pending result has code `COMPONENT_PREPARING`, a phase and `retryAfterMs`. Wait that long and repeat the same request. After success, use the returned `decisionId` to resume. After a retryable failure, send `retryPreparation: true` once. The browser handles this automatically after the user presses Retry.

The Next.js handlers schedule work with `after()`. Convex keeps a lease and status so requests and tabs share progress. A terminated function leaves an expired lease that the owner can retry after four minutes. This first version has no separate queue consumer. Successful artifacts and failures expire one hour after the attempt started. The application allows two concurrent preparations and twenty starts per owner per hour. Polling still counts toward the normal API request limits.

## Trust and limits

- A temporary Vercel VM has a three-minute timeout and no ports. During bootstrap, its only allowed domain is the public npm registry. Only Studio's locked tools are present. Studio requires a confirmed deny-all policy before uploading any project material. It stops the VM in a finally block.
- The Studio server downloads the authorized archive. The GitHub token stays on the server. It validates the redirect and requests canonical npm tarballs with exact SHA-512 digests. Both sides check integrity. No target lifecycle or build scripts run. The compiler runs in the isolated VM.
- The cached payload contains source excerpts and an untrusted HTML template, compressed to at most 850,000 bytes. It is read through the server after owner, link and installation checks. Render only in a sandboxed iframe with scripts allowed and no same-origin access. The host injects a restrictive CSP before the template content.
- Supports a subset of React projects with npm v3 or pnpm v9 lockfiles. The source archive limit is 128 MiB compressed and 256 MiB expanded. Up to 256 packages with one compatible resolution each can be used. Projects requiring private registries, symlinks, workspace links, generated code, framework providers or build-time transforms may need additional adapters.
- An inferred theme is labeled approximate. Fonts, external resources and runtime behavior may differ. The preview does not authorize implementation, issue verification evidence or publish a GitHub check. The independent approval and verification pipeline still requires its own prepared environment.

## Repeatable checks

`npm run proof:component-preparation` exercises the lockfile and archive guards, drawer polling, MCP resumption, Convex handlers, SDK lifecycle and both component routes with offline fixtures. It never starts a billable sandbox. Run `npm run proof:edit-live-component` with the existing pinned repository fixtures to check the editor and verifier.

For an offline replay of real outputs, pass fixture directories to `node_modules/.bin/tsx scripts/proof-hosted-component.ts`. Each directory contains the isolated worker's `plan.json`, `result.json` and numbered `packages/*.tgz`. Set `CHROMIUM_PATH` when using system Chromium. The proof writes screenshots to those directories. Keep private repository artifacts out of Git. This replay exercises the host's integrity checks, caching and Chromium with recorded worker output. It does not establish a live Vercel or Convex result.
