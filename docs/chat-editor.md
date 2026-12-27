# Studio inside a chat

A design opens in the conversation. The person edits it by hand beside the chat, and their agent changes the same design in place. Set `STUDIO_EDITOR_ENABLED=1` to turn it on. It is off by default.

**Today it opens one sample, the “Send money” screen.** It does not open a project’s own code yet.

## The round

1. The agent calls `open_design_editor`. The chat shows a card with the live design and one button. Claude can open the full editor beside the conversation without a click.
2. The person drags, types or picks a color. The screen changes first. The edit is saved when the pointer lifts.
3. The panel tells the agent what is selected and what changed, with the revision. It replaces its earlier note, so the chat does not fill up.
4. The agent calls `edit_open_design`. The open panel picks the edit up, eases into it and shows the agent’s note. One undo takes it back.

## Tools

| Tool | Who calls it | What it does |
| --- | --- | --- |
| `open_design_editor` | Agent | Opens the project’s latest design, or a new one with `fresh`. The only tool with a page, because a chat opens a new view for each call to a tool that has one. |
| `read_open_design` | Agent | Selection, pins, part ids, current values and revision. Some chats drop the panel’s notes, so an agent must be able to ask. |
| `edit_open_design` | Agent | Changes named properties, words, layout, or adds a version. Returns the values that are now on screen. |
| `app_sync_design` | Panel only | Saves hand edits and picks up the agent’s. |

## Rules

- **The person wins.** The server remembers when each property was last set by hand. If that was after the revision the agent read, the person’s value stays and the result names it in `keptHandEdits`. The rest of the agent’s edit still lands.
- **Nothing moves under a hand.** No request leaves during a drag. An agent edit that arrives then waits for the pointer to lift.
- **A lost connection loses no work.** The edit stays on screen, the panel says it is not saved, and it retries. Closing the panel before it reconnects does lose that edit.
- **Typed sample values stay on the device.** They are not saved or sent to the agent.
- **Styles are checked.** The agent can set known properties to numbers, colors and listed words. Anything else is refused with a reason.

The panel is one page with nothing to fetch, so it does not need a chat to allow other sites. It is about 1.9 MB, 0.54 MB compressed. After changing the editor, run `npm run build:mcp-app` and commit the result.

The panel asks for changes every 1.5 seconds for two minutes after the person leaves it to write, every 4 seconds while they edit, and every 15 seconds when it is idle. It stops when hidden. These calls have their own hourly limit, so they cannot use up the agent’s.

## What has been tested

`npm run proof:editor-session` runs the saving rules on the real Convex functions in memory. `npm run test:editor` runs the full round in Chromium, inside a sandbox with no network that follows the published MCP Apps rules. Set `STUDIO_MCP_URL`, `STUDIO_MCP_TOKEN` and `STUDIO_MCP_PROJECT` to run the same round against a running copy of Studio. `npm run demo:editor` writes the simulated chat as one file to try by hand.

**None of this is Claude or ChatGPT.** Check these in a signed-in chat on a staging deployment:

- Claude opens the panel by itself, and the page is not too large for it.
- The panel’s notes reach the agent. ChatGPT has an [open report](https://community.openai.com/t/1379700) of dropping them.
- An edit arrives in the open view while the agent is still answering.
- The editor works in Safari and in the phone apps.
- Downloads do nothing in a sandbox. The editor still shows its download buttons there.
- Codex may show no panel. The tools still answer in text.
