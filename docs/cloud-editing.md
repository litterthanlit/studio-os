# Design in a cloud preview

Use a supported personal GitHub project on a deployment with cloud editing enabled. The app runs in a private workspace. You don't need a local checkout, a running desktop or a public deployment. The feature is off by default.

1. **Open your project.** Start from Home, follow your agent's session link, or use **Live** on the canvas. Choose **Resume preview** to continue existing work. For a new route, choose **Open a screen or artwork**. If the repo has several apps, check the folder. If Play can’t open the app, Studio gives the reason in place of the Play button, with a message for your agent that lets you try ideas on your own computer.
2. **Check the launch.** Look at the repo, revision, app folder and commands. If you trust them, choose **Install & run** or **Run app**. Studio runs those commands for you. This step leaves the repo alone.
3. **Choose what you want to do.** [Play](#play-with-the-app) to experiment on your own or [ask your coding agent for ideas](#redesign-a-screen). A session link locates work. It grants no permissions. Sign in with the account that owns the project.

## Play with the app

Already seeing the live app and sliders? Drag a detail in **Tune**. Where Studio has evidence of a match, the first drag selects nearby controls. Tap to see the selection before changing anything. Use the arrow keys and Enter on the preview to pick a point with the keyboard. Escape cancels a drag.

On supported layouts Studio measures the elements attached to controls. On drawings it estimates which controls changed nearby pixels in the starting frame. These hints can miss moving objects. Check the axis labels, choose your own or clear the point to start again. On a seekable artwork, pause to pin an instant. After rotating a camera, use **Restart view** before pointing again.

Choose **Ask** at a point and write what you want to explore. **Save & share** saves your edits and shares the note, location and relevant settings with your connected agent. Ask it to “try another version at my pin” in chat. You can keep tuning while it works.

- **Play** can appear on the first preview of a supported drawing. For some Vite apps Studio follows local imports from the home page to suggest a drawing file. Review it or select **Choose another file**. A suggestion alone shares nothing with your agent.
- **Play or redesign** opens the file picker when Studio needs help. Look for the code that draws what you see, or the stylesheet that controls it. Choose **Discover controls**. Leave the brief blank if you like.
- **Start playing** confirms the scope shown in the dialog. For discovered controls, your connected agent can read this screen and the selected files. The app's code runs in an isolated frame on your device. Studio tests which values visibly change the result. If no controls survive, try another source file with adjustable numbers or colors.

In a live app, check the mode above the preview before dragging. Available modes depend on what the app supports.

| Mode | Drag to… | Try this |
| --- | --- | --- |
| **Tune** | Adjust one or two controls. | Pick a different axis or move one slider. Hold **Original** to compare where available. |
| **Pan** | Move the preview without editing it. | Scroll or pinch to zoom. **Fit** recenters the preview. |
| **Orbit** | Rotate a scene that supports camera gestures. | Scroll or pinch to move closer. **Restart view** restarts the preview with your current settings. |

### Save a version

- **Capture** (C) saves your settings, point and axes as a moment while you keep playing. Wait for confirmation before refreshing. Supported previews remember pan and zoom. Orbit is temporary and motion may restart.
- **Save & exit** brings your adjustments back to the cloud idea. Your GitHub files stay untouched.
- Under **Captures**, choose **Restore** to return to a moment or **Make a copy** to explore separately.

## Redesign a screen

> Give the gallery more breathing room. Show three directions with the same images. Let me mix the heading and grid and adjust spacing myself.

1. Choose **Request ideas** or the screen redesign action. Select the files your agent may read and suggest changes to. Enter the brief and choose **Confirm & request 3 ideas**. For a specific change, use **Annotate** to drop a pin, box an area or draw a lasso. Add a note like “Keep these labels visible while I scroll.”
2. Ask your [connected agent](cloud-hosts.md) to continue this session. A saved note cannot wake an idle chat. The agent needs to read the current revision, including your hand edits, before proposing changes.
3. Use **Compare** to preview directions. **Take a section** combines matching, independent sections supplied by the agent into a new option. The originals stay available. Play responds on your device. Building other previews or checking a saved version may take longer.
4. Choose **Keep** to freeze a cloud draft. Review the edits and the visible capture. Undo Keep to continue editing. **Approve & run checks** is a dry run. It records a successful decision without changing GitHub. Only a separately enabled **Approve & open draft PR** can publish a branch and draft PR. Neither action merges code or verifies an implementation after it ships.

Return to the canvas to compare rendered ideas. The previews belong to the owner's session and stay out of the shared canvas document. Reopening the session starts no build. If the runner has expired, your saved settings and notes remain.

## What the preview covers

Play saves a picture at **1,520 ms** of animation time for apps with discovered controls. Loading data and code can pause that clock. Longer scripted intros may still be fading in. If the screen stays empty or requests stall, retry the capture. A motion preview is optional and may be omitted on slow renders.

- A screen can span several 1280 × 800 viewports, up to 40,000 pixels down. Compare the same route, scroll position, theme and motion setting. Approval checks the active viewport. Other sizes, offscreen elements and application behavior need separate tests.
- A session holds up to six preview thumbnails within its byte budget. The owner can build up to three missing previews in sequence. A whole-screen proposal can use up to eight confirmed files, eight exact replacements and eight numeric controls. Discovered Play controls use a separate path.
- The private browser doesn't inherit your app sign-in. For a state only you can reach, use the [local helper](../packages/connect/README.md#show-your-running-app-to-studio) or bring a screenshot to the canvas. A screenshot is a visual reference and has no live controls.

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

## Try it offline

Use Node 22.23 or newer, npm and Chromium. Run `npm ci` and `npm run test:cloud`. Set `CHROMIUM_PATH` to a system Chromium path when needed. For screenshots, set `STUDIO_CLOUD_EVIDENCE` and `STUDIO_VIEWER_OUT` to new local directories. The scripts use known fixtures, temporary folders and loopback traffic. Never point a local fixture runner at imported code.

- The browser journey uses the shipped editor and session service, Convex handlers in convex-test and a fresh React/Vite process for each frame. It drives a real control, closes the browser, resumes, submits a scripted refinement, keeps, undoes, keeps again and checks a frozen draft with a clean render. It denies agent approval and a stale branch. The approval is a dry run.
- Separate runner tests cover another Next.js project, launch validation, egress and cleanup with an SDK double. See [runner instructions](../scripts/cloud/runner/README.md) for private fixture testing and limits.
- A separate proof uses MCP, a real HTTP handler and a simulated host and authentication boundary. See [client test matrix](cloud-hosts.md). A tool call in a test cannot demonstrate spontaneous discovery in a real conversation.
- The worker interface accepts a previously authorized provider, a job ID and an expected revision. There is no default provider or paid subscription. The worker test simulates disconnect, retry and cancellation. The publisher test replaces GitHub with an in-memory service.

### Reproduce the full gallery journey

Run `STUDIO_LITT_CHECKOUT=/path/to/litt.md STUDIO_CLOUD_EVIDENCE=/tmp/studio-showcase npm run test:cloud:screen` with a clean copy of `litterthanlit/litt.md` at `4fdbcc358943a4b003deba6c25d24be96e7483a1`. The optional evidence directory receives private screenshots. The fixture checks the source digest before working in a temporary directory, installs public dependencies with scripts disabled, runs the known asset generators and permits only the prescribed inline style edits. This is a developer acceptance test. People using hosted Studio need no checkout.

The test uses the real gallery, Chromium, MCP SDK, Studio sessions and Convex handlers. It uses a test database, simulated identities, a scripted coding agent and a local test runner. It checks the suggested file, sections below the fold, three rendered directions, a mixed layout, hand adjustment, reopening from another browser and MCP client, and a fresh verification render. It never writes to the source repository.

## Delivery boundaries

1. A visual request can trigger discovery. Discovery never starts a sandbox. The agent reuses a task ID for retries and supplies a new ID for a different task. Explicit resume offers up to four recent sessions for the authorized project. With a capture name or route, Studio checks up to 48 recent project sessions and returns up to four matches. If older sessions remain unchecked, Studio asks you to confirm even a single match.
2. The owner inspects the startup plan and grants execution permission. Commit, repository ID, installation, branch, project, app root and startup digest bind the run. A changed link requires review. The private app runs in a disposable sandbox. Status reads cannot launch work.
3. The app supplies untrusted pixels, geometry and hints. The trusted editor captures the pointing gesture. The owner confirms exact files and scope. The coding agent submits bounded source replacements and numeric controls. The server requires one exact match per replacement against the pinned source. Outside Play, selecting an option or finishing a drag can request a measured render. A CSS active-state crop provides press feedback. In Play, the device handles supported gestures without sending each change to the server.
4. Saved revisions, edits, notes and the latest frame survive runner expiry in Convex. A lease expires after four minutes if a request dies. The owner can retry. A status read is passive. Only a confirmed owner choice produces a decision. A missing reason stays absent. The project approval history and `pastChoices` include approved cloud choices. The working session stays separate from the canvas document. Purging the project removes sessions, frames and preferences.
5. The owner reviews the exact replacements and capture. A fresh render must match, including the measured press when supplied. For instance edits, Studio compares visible non-overlapping sibling targets with the original frame. When testing a different theme, view Original there before approving. Automated verification cannot cover other pages, hidden siblings, arbitrary business behavior or all CSS states. A dry run performs no git writes. Publication requires an additional operator gate and explicit owner approval.

The runner checks a fixed viewport at an explicit path and vertical position in a fresh browser. It can reuse a warm dev server during editing. Final approval uses a new workspace. It does not stream arbitrary app input, preserve sign-in or execute JavaScript press handlers. The owner chooses files when the source match is uncertain. Dynamic pages may fail exact verification. A stored frame including metadata is limited to 940 KB. Edits to a kept draft require Undo. Cloud and local modes have separate storage.

## Staging checklist

Obtain explicit permission for a disposable staging project and provider spending first. Use a separate Convex deployment, test-only Studio accounts and a disposable personal GitHub test repo. Never copy production settings, secrets, customer data or sessions. Install the branch's Convex schema and functions there. Configure the normal isolated Studio authentication, read-only GitHub app and public HTTPS origin. Use separate OAuth grants for each supported host.

- Both server and backend need a matching `CONVEX_INTERNAL_API_SECRET`. Set `NEXT_PUBLIC_CONVEX_URL` to the isolated deployment. Keep `ALLOW_SERVICE_AGENT_ACCESS` off. Do not copy any token into the repository or a chat.
- Enable `STUDIO_CLOUD_ENABLED=1` on staging web only. Set `STUDIO_CLOUD_RUNNER=vercel` with Vercel Sandbox access via the staging project’s OIDC. Verify a 240-second route budget, node image, separate users, zero public ports, denied egress before source upload and confirmed shutdown. Leave the publisher off.
- For the first trial use one test owner, a single test repo and a proposed maximum of ten starts. At two vCPUs and a 180-second ceiling that is at most 60 allocated vCPU-minutes, plus memory, network and platform usage. Confirm current pricing and an acceptable provider limit before running. The app enforces 20 attempts per owner per clock hour. This is not a monetary cap. Review the first cold launch and shutdown before the next.
- Follow the natural-language and cross-host checks in [cloud-hosts.md](cloud-hosts.md) on a device with no local helper. Record click count, latency and how a host resumes. Require actual agent-supplied edits. Test the negative request, dismissal and revocation as well.
- To compare a consented staging session with a fresh agent read, provide only to the test process `STUDIO_TEST_AUTHORIZED=staging-only`, `STUDIO_TEST_ORIGIN`, `STUDIO_TEST_APPROVED_HOST`, `STUDIO_TEST_PROJECT_ID`, `STUDIO_TEST_SESSION_ID`, `STUDIO_TEST_BASE_SHA`, `STUDIO_TEST_OWNER_TOKEN` and `STUDIO_TEST_AGENT_TOKEN`. Run `npm run test:cloud:staging`. This is read-only unless `STUDIO_TEST_ALLOW_ONE_REBUILD=1` is also set. A rebuild can incur charges. It compares a new render to the saved preview. Neither mode approves or publishes.
- Publishing is off by default. After a successful dry run, the owner can choose **Draft PR with agent** and copy the verified replacements into a trusted coding agent with GitHub access. Copying sends nothing to the agent or GitHub. Pasting the request shares the changed source snippets and asks that agent to open one draft. An external draft will not automatically appear in Studio.
- For direct publishing in isolated staging use `STUDIO_CLOUD_PUBLISH_ENABLED=scoped`, `STUDIO_CLOUD_PUBLISH_PROJECT_ID` (exact Studio project ID) and `STUDIO_CLOUD_PUBLISH_ROOT` (exact app folder, or `.` for repository root). Configure server-only `STUDIO_CLOUD_PUBLISHER_TOKEN` (a short-lived fine-grained credential for this one repository with contents and pull requests write access), `STUDIO_CLOUD_PUBLISH_REPO` (lowercase owner/repo), `STUDIO_CLOUD_PUBLISH_REPO_ID` and `STUDIO_CLOUD_PUBLISH_INSTALLATION` (the read connection). Whole-repository mode `1` is incompatible with the scope fields. Keep a new draft after enabling publishing. Check that refusing approval and a changed base both prevent publication. Confirm the base, diff and one draft PR on retry. Never merge during the test.
- Remove the publisher gate and credential, disable the runner and feature flag, revoke grants, check for active VMs and review usage. Retain the isolated test artifacts only as long as needed. Shut down the staging backend after review. Local and existing canvas flows remain available.
