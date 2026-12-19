# Test a component handoff across hosts

Use a test project owned by the same Studio OS account in every host. Sync a GitHub repository containing a supported React export and lockfile. Point each host at the **same deployed revision** of Studio and Convex. The examples use `https://studio-os.io/api/mcp`. Substitute your public HTTPS deployment for staging. The shipped plugins use the production URL.

## Connect once per host

| Host | Setup |
| --- | --- |
| ChatGPT web | Where permitted, enable developer mode in **Settings → Apps → Advanced settings**. Create a custom app for the MCP URL with OAuth, connect it and select it in a new chat. |
| Claude web | In **Settings → Connectors**, add a custom connector with the MCP URL. Authenticate and enable it in the conversation. |
| Claude Code | Run `claude mcp add --transport http --scope user studio-os 'https://studio-os.io/api/mcp'`, then use `/mcp` to authenticate. |
| Antigravity | From a Studio OS checkout with dependencies, run `npx tsx packages/connect/src/cli.ts connect --client antigravity --oauth`. Restart the app, open **Customizations → Installed** or `/mcp` in the CLI and authenticate `studio-os`. The plugin alternative uses `studio-os_canvas`. |

For both local clients at once use `--client antigravity,claude --oauth`. Add `--url https://your-staging-host.example` for staging. Connect the web apps separately. If a cloud agent runs independently of the chat, check that it also has access to that connector. Give each host its own OAuth grant to the same project. Keep credentials and authorization codes out of chat.

## Read-only check

Ask each host to list recent component decisions. Verify its tool list contains `get_repo_index`, `list_component_decisions`, `open_component` and `save_experiment`. Refresh the host's tool list after a deployment. An empty `decisions` array is valid. OAuth metadata in `doctor` alone cannot prove a signed-in session.

## Exercise one save and resume

The first open of an uncached export can start a metered Vercel Sandbox. Check operator approval for usage, `STUDIO_COMPONENT_SANDBOX=vercel`, GitHub read access and the matching Convex deployment first. Use a disposable decision for this write test.

The following are MCP calls with JavaScript argument notation. Omit `projectId` when the grant is project-bound. Otherwise use the selected ID from `list_projects({})`.

1. In ChatGPT, call `get_repo_index({projectId, query: "Button"})`. Pick an actual row in `components` and call `open_component({projectId, modulePath: row.filePath, exportName: row.name, intent: "Tune the press feel", host: "chatgpt"})`. On `COMPONENT_PREPARING`, let the embedded app poll. In a tools-only host, wait `retryAfterMs` and repeat with the returned `baseSha`. For a retryable block, retry once with `retryPreparation: true`, then omit that flag on polls. Report persistent failures.
2. Let `d` be the returned `decision`. Select an editable binding `b` in `d.inventory.bindings` and choose a different valid native `value` with a supported `scope` from `b.scopes[].scope`. For example, 92% is `0.92` only if the binding scale is 100. If none fit, stop and record the missing control.
3. Save once with `save_experiment({projectId, decisionId: d.decisionId, expectedRevision: d.revision, inventoryHash: d.inventoryHash, values: { [b.id]: value }, scope, alternativeLabel: "Handoff", requestId, host: "chatgpt"})`. Use a fresh UUID as `requestId` and reuse it only for identical retries. Verify the saved revision increased and `decision.workingValues[b.id]` matches. On a conflict, reopen before deciding how to reconcile.
4. In a fresh Claude conversation, call `list_component_decisions({projectId})`. Match the selected export, path, context and ID in the ten recent decisions. Call `open_component({projectId, decisionId: d.decisionId, host: "claude"})`. A known ID also works outside the recent list. Repeat in Antigravity with `host: "antigravity"`. Confirm the same decision ID, commit, revision, scope and value without another save.
5. Record what each host actually displayed. If the component cannot load inline, use **Open in Studio OS** or the returned `resumeUrl` while signed in to Studio and test the interaction there. Record any approximate theme warning. Keep inline interaction and browser fallback as separate outcomes.

Offline proofs cover the plugin bundles and connection logic. Actual host OAuth, inline rendering, metered builds and cloud implementation require separate live evidence. A saved experiment does not approve changes, queue a job or edit code.

## What the local checks cover

Use Node 24, the locked project dependencies and Chromium. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` when using a system browser. Run the following in the Studio OS checkout.

```sh
npm run build:mcp-app
npm run proof:component-hosts
npm run proof:component-preparation
npm run proof:embed-auth
npm run proof:mcp-apps-canvas
```

The host suite exercises the shipped MCP App through the official SDK in Chromium. Separate cases test the login return path, project isolation, the drawer and an embedded session with browser storage blocked. The preparation suite runs the HTTP tools and Convex handlers against an in-memory database. It covers a cold open, one saved edit, a rejected stale write and fresh reads from two more sessions. Host labels in this suite are simulated. Record live connector results separately.

Refresh each connector after deployment. The widget and server must come from the same release because the one-use ticket travels only in the private tool result metadata. A host that omits it should offer the signed-in browser link. Approval and cloud job authorization require the project owner in Studio OS.
