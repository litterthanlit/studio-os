# Studio inside a chat

A design opens in the conversation. The person edits it by hand beside the chat, and their agent changes the same design in place.

| Where Studio runs | What it opens | How to start |
| --- | --- | --- |
| On the computer that has the code | A real component from that app, running. Keep turns the edits into a checked change to its source. | `npm run editor:chat -- <app folder>` prints the settings for Claude Desktop |
| Website with the editor alone | The “Send money” sample | Set `STUDIO_EDITOR_ENABLED=1` |
| Website with the editor and hosted runner | Components from the owner's linked GitHub project | Also set `STUDIO_CLOUD_ENABLED=1` and `STUDIO_CLOUD_RUNNER=vercel` |

## Open a linked component

The flags are off by default. Hosted components need the [cloud setup](cloud-hosts.md), the Convex functions and schema for `editorDesigns` and `editorPages`, and the owner's GitHub App installation. This version supports exported JSX and TSX components in a standalone Vite React app with a public npm v3 lockfile. It does not yet support Next.js apps or npm workspaces. A project with no JSX or TSX, such as an artwork drawn on a canvas, has no components to open here. Open it in Play.

1. Ask the agent to open the component by name. Follow **Open in Studio** and sign in as the project owner. Studio lists matching exports without running the app. Check the repository, commit, file and export. Fill in the values the component asks for. An agent can suggest them, and you see them before anything runs. Studio reads which values to ask for from the code. Lists and objects are written as JSON. Functions are left out.
2. **Run & share in Studio** starts a fresh sandbox. Installation permits the public npm registry and skips install scripts. Studio blocks sandbox networking before adding application files and running Vite. Treat the whole selected app as shared with agents authorized for the project. Its build can include private content in the resulting bundle. Private key files and dotfiles are left out, but a secret under another name, such as `secrets.json`, is not. With the app at the root of the repository, every folder in it is included. Do not select a project containing secrets.
3. Edit in Studio or ask a connected agent to reopen the same design by ID. Studio stores the design and compressed page together. The sandbox shuts down after the build. Direct edits run in the browser. The agent can resume the saved page and edit it. Only the owner can search the repository, start a build or Keep. Running the same component with the same values goes on with the same design. A project holds 100 designs. When it is full, a new one replaces the oldest component nobody has edited.
4. In Studio, **Keep** rebuilds a copy from pinned source and shows the draft patch. If the branch moved, re-sync the project. Then choose **Open it again** to rebuild the component and put your edits on the new code. Studio names any element whose edits no longer have a place. The agent can open the design once you have done this. Each build counts toward the shared Cloud Play limit. Hosted approval, GitHub writes and publishing are disabled for components.

## Try it on your own app

1. Run `npm run editor:chat -- <app folder>` in this repository. The folder is the one with the app’s `package.json`.
2. Paste what it prints into Claude Desktop’s config (Settings, Developer, Edit Config) and restart Claude.
3. Ask Claude to open one of your components in Studio.

There is no sign-in, website or database. Designs are kept in `~/.studio-os`. The component runs in a frame with no network. Opening one runs the app’s own Vite config and plugins, as `npm run build` would, so point it only at code you trust.

## The round

1. The agent calls `open_design_editor`. The chat shows a card with the live design and one button. Claude can open the full editor beside the conversation without a click.
2. The person drags, types or picks a color. The screen changes first. The edit is saved when the pointer lifts.
3. The panel tells the agent what is selected and what changed, with the revision. It replaces its earlier note, so the chat does not fill up.
4. The agent calls `edit_open_design`. The open panel picks the edit up, eases into it and shows the agent’s note. One undo takes it back.
5. In the local editor, the person presses **Keep**. Studio works out the exact change, builds a copy of the app with it and compares the two. **Approve** and **Write to my files** are separate presses, and the agent hears about each. Nothing in the project changes before the last one, and only if the files still say what they said at Keep.

## Tools

| Tool | Who calls it | What it does |
| --- | --- | --- |
| `open_design_editor` | Agent | Opens the project’s latest design, or a new one with `fresh`. The only tool with a page, because a chat opens a new view for each call to a tool that has one. |
| `read_open_design` | Agent | Selection, pins, part ids, current values and revision. Some chats drop the panel’s notes, so an agent must be able to ask. |
| `edit_open_design` | Agent | Changes named properties, words, layout, or adds a version. Returns the values that are now on screen. |
| `app_sync_design` | Panel only | Saves hand edits and picks up the agent’s. |
| `find_component` | Agent | Searches the local app. Hosted search checks the most recent shared component and links to the owner’s private search. |
| `app_load_design` | Panel only | Sends the running component in pieces, because Claude [drops a reply of more than about 150,000 characters](https://claude.com/docs/connectors/building/mcp-apps/troubleshooting.md). |
| `app_keep_design` | Panel only, local only | Keep, Approve and Write. It needs a key that only the panel is given, so an agent can’t approve even in a chat app that shows it this tool. |

## Rules

- **The person wins.** The server remembers when each property was last set by hand. If that was after the revision the agent read, the person’s value stays and the result names it in `keptHandEdits`. The rest of the agent’s edit still lands.
- **Nothing moves under a hand.** No request leaves during a drag. An agent edit that arrives then waits for the pointer to lift.
- **A lost connection loses no work.** The edit stays on screen, the panel says it is not saved, and it retries. Closing the panel before it reconnects does lose that edit.
- **Typed sample values stay on the device.** They are not saved or sent to the agent.
- **The code can’t be moved by an edit.** Which files are open and what is in them comes from the server. Neither the panel nor the agent can change that.
- **Saved work follows the code.** When the source changed, edits go back on the parts that are still there. The person is told about the rest.
- **The component is treated as a stranger.** It runs other people’s code, so every message from its frame is checked for shape and size.
- **The component can’t send anything out.** Its frame has no network, and the page around it refuses to let the frame go to another address. WebRTC, which no content policy covers, is taken away before any of its code runs. The build only supplies scripts, styles and attributes. Studio writes the page itself, outside the sandbox, and puts each script in a function of its own after a parser has checked that it can’t leave it. Only those scripts can start, so a component that writes its own `<script>` or `onclick=""` into the page won't run those here. See `lib/editor/lock.ts`.
- **One small way out is left.** Chrome looks up and connects to the host named in `<link rel="preconnect">` or `rel="dns-prefetch"`, whatever a page’s policy says. Hostile code could spell a little data into a host name. No request follows, but don’t open code you don’t trust.
- **A typed number shows as you type.** `40` and `40px` both work. Escape goes back. Another unit is ignored.
- **Styles are checked.** The agent can set known properties to numbers, colors and listed words. Anything else is refused with a reason.

The panel is one page with nothing to fetch, so it does not need a chat to allow other sites. It is about 1.95 MB, 0.56 MB compressed. After changing the editor, run `npm run build:mcp-app` and commit the result.

The panel asks for changes every 1.5 seconds for two minutes after the person leaves it to write, every 4 seconds while they edit, and every 15 seconds when it is idle. It stops when hidden. These calls have their own hourly limit, so they cannot use up the agent’s.

## What has been tested

`npm run test:editor:hosted` exercises the owner link, permissions, sandbox setup, live edits, Keep, a phone-sized reload, conflicting changes, components that need values, reopening on newer code and a component that tries to leave its frame. Chromium and Vite run locally with simulated accounts, chat, GitHub, Convex storage and the sandbox provider. A hosted run with real credentials is still required.

`npm run proof:editor-session` runs the saving rules on the real Convex functions in memory. `npm run test:editor` runs the full round in Chromium, inside a sandbox with no network that follows the published MCP Apps rules. It then opens a real component through the local server, started the way a desktop app starts it, and goes from the agent’s search to the written file, a restart, and code that changed in between. Set `STUDIO_MCP_URL`, `STUDIO_MCP_TOKEN` and `STUDIO_MCP_PROJECT` to run the same round against a running copy of Studio. `npm run demo:editor` writes the simulated chat as one file to try by hand.

**None of this is Claude or ChatGPT.** Check these in a real chat. The local server is enough for Claude Desktop:

- The component draws inside the panel. It is a frame inside a frame with its page written into it. Claude’s documentation covers [framing other sites](https://claude.com/docs/connectors/building/mcp-apps/embedded-sites.md), not this. If it is blocked the editor says so.
- Claude opens the panel by itself, and the page is not too large for it.
- The panel’s notes reach the agent. ChatGPT has an [open report](https://community.openai.com/t/1379700) of dropping them.
- An edit arrives in the open view while the agent is still answering.
- The editor works in Safari and in the phone apps.
- Downloads do nothing in a sandbox. The editor still shows its download buttons there.
- Codex may show no panel. The tools still answer in text.
