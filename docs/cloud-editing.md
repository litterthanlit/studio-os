# Studio cloud editing

This branch is for isolated testing. Hosted editing is off by default. People can enter from a supported personal GitHub project on Home or use the agent’s session link. The web app needs an authenticated Studio owner. A session URL locates work and grants no permissions.

## Redesign a screen

On an enabled deployment, open a synced personal GitHub project. Select a current screen on the canvas and choose **Redesign screen**, or use **Live** to open a route or resume a design. The agent can also open a session and return an owner-only link. In a connected chat, try asking “Redesign /showcase. Give me three ways to lay out the header, navigation and gallery. Let me combine them and adjust the spacing.”

1. Inspect the startup plan and approve it. Choose the entire screen, check the suggested files and describe what to change. The connected agent can request the saved viewport image and the exact source for the files you confirm. Each read is pinned to the current session revision. The source is always the synced baseline. Existing changes are available separately from the selected options.
2. Keep the connected chat active. If it is idle, ask it to resume this session and submit three directions. The server cannot wake a closed chat. A chat connection needs the remote MCP tools, with project access granted to that host.
3. Choose **Compare** and build previews. Each preview runs the application again, including when you switch ideas, finish adjusting a control or page through the screen. The owner can build up to three missing previews in sequence. The server limits an owner to 20 starts per hour.
4. Choose one direction. Use **Take a section** to bring over a named section from a second direction. Studio keeps the originals and renders the combination as a new option. Agent edits need matching section labels and independently applicable changes. The server rejects overlapping or ambiguous replacements. Point at an area to ask for a refinement, or adjust the supplied controls yourself.
5. Choose **Keep** to freeze a draft. Review the actual edits and visible capture, then verify. On a dry run, the repository stays unchanged. Use the back arrow to return to the canvas. The latest rendered directions appear together below the designs. Images come from the owner’s session and stay out of the shared canvas document. Reopening the session starts no build.

A screen can span several visible areas. Paging requests a new 1280 × 800 render, up to 40,000 pixels down. Comparison previews are bound to the current route, position, theme and motion setting. Up to six thumbnails fit in a session, subject to its byte budget. Approval checks the active viewport. It cannot certify unvisited areas, every responsive size or application behavior. The owner can confirm up to eight files. Each option supports up to eight exact replacements and eight numeric controls. A section is a named group of source changes supplied by an agent. Arbitrary visual layers are not inferred from a screenshot.

## Try it offline

Use Node 22.12 or newer, npm and Chromium. Run `npm ci` and `npm run test:cloud`. Set `CHROMIUM_PATH` to a system Chromium path when needed. For screenshots, set `STUDIO_CLOUD_EVIDENCE` and `STUDIO_VIEWER_OUT` to new local directories. The scripts use known fixtures, temporary folders and loopback traffic. Never point a local fixture runner at imported code.

- The browser journey uses the shipped editor and session service, Convex handlers in convex-test and a fresh React/Vite process for each frame. It drives a real control, closes the browser, resumes, submits a scripted refinement, keeps, undoes, keeps again and checks a frozen draft with a clean render. It denies agent approval and a stale branch. The approval is a dry run.
- Separate runner tests cover another Next.js project, launch validation, egress and cleanup with an SDK double. See [runner instructions](../scripts/cloud/runner/README.md) for private fixture testing and limits.
- A separate proof uses MCP, a real HTTP handler and a simulated host and authentication boundary. See [client test matrix](cloud-hosts.md). A tool call in a test cannot demonstrate spontaneous discovery in a real conversation.
- The worker interface accepts a previously authorized provider, a job ID and an expected revision. There is no default provider or paid subscription. The worker test simulates disconnect, retry and cancellation. The publisher test replaces GitHub with an in-memory service.

### Reproduce the full gallery journey

Run `STUDIO_LITT_CHECKOUT=/path/to/litt.md STUDIO_CLOUD_EVIDENCE=/tmp/studio-showcase npm run test:cloud:screen` with a clean copy of `litterthanlit/litt.md` at `4fdbcc358943a4b003deba6c25d24be96e7483a1`. The optional evidence directory receives private screenshots. The fixture checks the source digest before working in a temporary directory, installs public dependencies with scripts disabled, runs the known asset generators and permits only the prescribed inline style edits. This is a developer acceptance test. People using hosted Studio need no checkout.

The test uses the real gallery, Chromium, MCP SDK, Studio sessions and Convex handlers. It uses a test database, simulated identities, a scripted coding agent and a local test runner. It checks the suggested file, sections below the fold, three rendered directions, a mixed layout, hand adjustment, reopening from another browser and MCP client, and a fresh verification render. It never writes to the source repository.

## Delivery boundaries

1. A visual request can trigger discovery. Discovery never starts a sandbox. The agent reuses a task ID for retries and supplies a new ID for a different task. Explicit resume can offer the four most recently updated authorized sessions for a project. No guessing between matches.
2. The owner inspects the startup plan and grants execution permission. Commit, repository ID, installation, branch, project, app root and startup digest bind the run. A changed link requires review. The private app runs in a disposable sandbox. Status reads cannot launch work.
3. The app supplies untrusted pixels, geometry and hints. The trusted editor captures the pointing gesture. The owner confirms exact files and scope. The coding agent submits bounded source replacements and numeric controls. The server requires one exact match per replacement against the pinned source. A preview is rebuilt when an option is selected or a drag finishes. A CSS active-state crop provides safe press feedback. A local drag approximates the result until the measured render arrives.
4. Saved revisions, edits, notes and the latest frame survive runner expiry in Convex. A lease expires after four minutes if a request dies. The owner can retry. A status read is passive. Only a confirmed owner choice produces a decision. A missing reason stays absent. The broader canvas history remains separate. Purging the project removes sessions, frames and preferences.
5. The owner reviews the exact replacements and capture. A fresh render must match, including the measured press when supplied. For instance edits, Studio compares visible non-overlapping sibling targets with the original frame. When testing a different theme, view Original there before approving. Automated verification cannot cover other pages, hidden siblings, arbitrary business behavior or all CSS states. A dry run performs no git writes. Publication requires an additional operator gate and explicit owner approval.

The renderer uses a fixed viewport, explicit path and vertical position, and a fresh browser on each render. It does not stream arbitrary app input, preserve sign-in or execute JavaScript press handlers. The owner chooses files when the source match is uncertain. Dynamic pages may fail exact verification. A stored frame including metadata is limited to 940 KB. Edits to a kept draft require Undo. Cloud and local modes have separate storage.

## Staging checklist

Obtain explicit permission for a disposable staging project and provider spending first. Use a separate Convex deployment, test-only Studio accounts and a disposable personal GitHub test repo. Never copy production settings, secrets, customer data or sessions. Install the branch's Convex schema and functions there. Configure the normal isolated Studio authentication, read-only GitHub app and public HTTPS origin. Use separate OAuth grants for each supported host.

- Both server and backend need a matching `CONVEX_INTERNAL_API_SECRET`. Set `NEXT_PUBLIC_CONVEX_URL` to the isolated deployment. Keep `ALLOW_SERVICE_AGENT_ACCESS` off. Do not copy any token into the repository or a chat.
- Enable `STUDIO_CLOUD_ENABLED=1` on staging web only. Set `STUDIO_CLOUD_RUNNER=vercel` with Vercel Sandbox access via the staging project’s OIDC. Verify a 240-second route budget, node image, separate users, zero public ports, denied egress before source upload and confirmed shutdown. Leave the publisher off.
- For the first trial use one test owner, a single test repo and a proposed maximum of ten starts. At two vCPUs and a 180-second ceiling that is at most 60 allocated vCPU-minutes, plus memory, network and platform usage. Confirm current pricing and an acceptable provider limit before running. The app enforces 20 attempts per owner per clock hour. This is not a monetary cap. Review the first cold launch and shutdown before the next.
- Follow the natural-language and cross-host checks in [cloud-hosts.md](cloud-hosts.md) on a device with no local helper. Record click count, latency and how a host resumes. Require actual agent-supplied edits. Test the negative request, dismissal and revocation as well.
- To compare a consented staging session with a fresh agent read, provide only to the test process `STUDIO_TEST_AUTHORIZED=staging-only`, `STUDIO_TEST_ORIGIN`, `STUDIO_TEST_APPROVED_HOST`, `STUDIO_TEST_PROJECT_ID`, `STUDIO_TEST_SESSION_ID`, `STUDIO_TEST_BASE_SHA`, `STUDIO_TEST_OWNER_TOKEN` and `STUDIO_TEST_AGENT_TOKEN`. Run `npm run test:cloud:staging`. This is read-only unless `STUDIO_TEST_ALLOW_ONE_REBUILD=1` is also set. A rebuild can incur charges. It compares a new render to the saved preview. Neither mode approves or publishes.
- To separately test publication, require explicit approval for that repository. Use a short-lived, separate fine-grained credential scoped to the one disposable repository with contents and pull requests write access. Configure server-only `STUDIO_CLOUD_PUBLISHER_TOKEN`, `STUDIO_CLOUD_PUBLISH_REPO` (lowercase owner/repo), `STUDIO_CLOUD_PUBLISH_REPO_ID`, `STUDIO_CLOUD_PUBLISH_INSTALLATION` (the read connection), and `STUDIO_CLOUD_PUBLISH_ENABLED=1`. Freeze a new draft in that mode. Confirm the branch, base, diff and one draft PR on retry. Do not merge. A separate staging test must exercise approval refusal and a changed base.
- Remove the publisher gate and credential, disable the runner and feature flag, revoke grants, check for active VMs and review usage. Retain the isolated test artifacts only as long as needed. Shut down the staging backend after review. Local and existing canvas flows remain available.

## Connect Codex from a remote terminal

If a normal OAuth callback would open on a different computer, use the
registered Studio OS server from the terminal that will run Codex.

```sh
codex mcp add studio-os --url https://YOUR-STUDIO-HOST/api/mcp
node scripts/cloud/pair-codex.mjs studio-os
```

Skip the registration command if the correct host is already configured.
Open the displayed Studio link in your own browser. Only continue for a
request you initiated. Check the host, enter the eight characters shown by
the terminal, pick one project and allow access. No remote desktop, inbound
port, pasted callback or shared token is needed. Approve within four minutes.
The terminal can time out before the server request expires. If the CLI
has stopped, discard the link and start a fresh request. Wait for the CLI
to confirm, then start a fresh MCP session if
your host caches tools. Revoke the grant in Studio Settings.

To open a project directly, use `/cloud?project=<project-slug>` on that
same host. Studio resolves it against the signed-in owner's active,
cloud-eligible projects. Opening the link doesn't itself grant agent access.
