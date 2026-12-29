# Studio OS Connect CLI

One command connects **Gemini CLI**, **Antigravity**, **Cursor**, **Claude Code**, and **OpenAI Codex** to the live Studio OS MCP server, verifies the connection, and uninstalls cleanly without touching unrelated servers.

## Commands

```bash
# Connect Antigravity / Claude Code with browser OAuth (no token required)
npx tsx packages/connect/src/cli.ts connect --client antigravity --oauth

# Connect detected tools with a personal access token (or pass --client gemini,antigravity,cursor,claude,codex,all)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN"

# Also write a project-scoped .mcp.json (never writes a plaintext token)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN" --project .

# Check configured tools, OAuth/token validity, and live MCP tool discovery
npx tsx packages/connect/src/cli.ts doctor

# Remove only Studio OS entries added by connect
npx tsx packages/connect/src/cli.ts uninstall
```

## Show your running app to Studio

Studio shows the command for your project when you choose **Show the result**, and your agent gets the same one. It needs Node 20+ and Google Chrome or Microsoft Edge on the computer where you use Studio. There is nothing to install.

```bash
npx --allow-remote=root -y https://<your Studio>/helper/<build>.tgz look "http://localhost:3000" --project <project ID> --url https://<your Studio>
```

1. Your app opens in its own window. Sign in if you need to, open the screen and leave the window open. The command finishes and the window stays.
2. In Studio, choose **Show the result**. Studio takes the picture at the size and scroll position you approved, then asks **Does this look right?**
3. Run the command again to load the latest version or another address in the same window. Close the window when you are done.

The picture shows what is in the window, with the account, filters and dialogs you left there. Studio doesn’t reload the page. For a moment it uses the approved size and scroll position, holds endless animations at their start, and hides scrollbars, the text cursor and the Next.js development badge. Then it puts everything back. Keep one tab open in that window and its zoom at 100%.

- **What leaves your computer.** Nothing until you choose **Looks right** or approve the picture. Then Studio saves it privately in your project. Studio never receives the address of your app, your sign-in or anything else from the window.
- **Who can ask for a picture.** The only website that can is the Studio address in the command, from a tab on the same computer. The helper listens on this computer only and stops when you close the window. Other programs on the computer can reach it while it is open, including from another person’s account. Don’t use it on a computer you share.
- **Where sign-in is kept.** In `~/.studio-os/browser/<project ID>`, apart from your own browser. Delete that folder to forget it. Some sign-in providers refuse a window that a program opened. Sign in another way there, such as with a test account.

### Try ideas in the running app

Your agent runs one command in your app’s repo. Get it in Studio when you start a new thread, or let the agent read `tryIdeasCommand` from `get_workspace_context`. It opens the same window and waits for you.

```bash
npx --allow-remote=root -y https://<your Studio>/helper/<build>.tgz ideas "http://localhost:3000" --project <project ID> --url https://<your Studio>
```

1. Choose **Change something** in the window and click any part of your app. Say what you would like to see differently.
2. The command prints what you asked for, the file it comes from and how to make three ideas. The agent writes each one in a folder of its own. It shows up in the window as soon as it is ready.
3. Pick an idea to see it in your app. If it has something to shape, hold the part and drag, or use the sliders. Once Studio shows its hint, letting go doesn’t click the part. A quick click still does. A part that answers as soon as it is pressed does that before Studio can tell what you mean, so try those with the sliders and **Press it**. When the ideas would lie over the part, they show in one row. Say what to change in words when a number is not enough.
4. Choose **Keep** and the idea is in your code, with your numbers written in. Changed your mind? **Undo** takes you back to choosing. The agent hears what you kept and what you passed over once you choose **Done**. The cross puts everything back, and **Undo** is there for a few seconds after that too.

The agent runs the command again without the address to hear what comes next. It waits 100 seconds unless you add `--wait` with up to 3600.

- **Your code.** Studio changes the files of the app only while an idea is showing, and puts them back byte for byte. That also happens when you close the window. If the program is killed, it happens the next time the command runs. Studio replaces only what it wrote itself. If anything else is in a file, even one changed letter, it leaves the file alone, saves what was there before in `.studio-os/before/` and asks you in the window which version to keep. The other files of the same idea stay too, because half an idea can break the app. The message names the files someone edited apart from the ones nobody did. The version you don’t keep stays in that folder. A formatter that runs right after an idea goes in is no reason to ask, as long as the file still says exactly the same. Studio can tell that in stylesheets, JavaScript and TypeScript. The formatted version it replaces is kept in `.studio-os/before/replaced/`. If you save work while the agent is still writing, an idea that would undo it is sent back to the agent, however often it is saved. When you keep an idea that changes such a file, your version of it is also in `.studio-os/before/replaced/`. Commit after you have kept an idea or put it back. If a commit caught one you were only trying, Studio tells your agent to show you.
- **Where ideas live.** In `.studio-os/ideas/` in your repo. Studio removes them when you are done. The `.studio-os` folder stays, and Git ignores it. One window at a time can try ideas in a folder.
- **What it can’t change.** Files outside the repo, `.git`, `node_modules`, links, `package.json` and lockfiles. Ideas can’t add packages.
- **Which apps.** Studio names the file and line for React apps in development, such as Next.js and Vite. In other apps it tells the agent what you pointed at and the agent finds the file. The dev server has to reload changes by itself.
- **What leaves your computer.** Nothing goes to Studio. The agent gets what you wrote and pictures of the page as files on your computer, and it may send them to the company that runs its model.
- **Who can ask.** Only a program that can read a private key in `~/.studio-os/browser/`. Websites can’t. Your app’s own scripts can’t either, and they don’t see what you type to Studio. They can still say untrue things about the page, so your agent gets names and texts from it as quotes.

### Save the picture as files

Use this when the app runs on another computer, or when you want to check a picture before Studio sees it. Studio shows the full command under **Use files instead**.

```bash
npx --allow-remote=root -y https://<your Studio>/helper/<build>.tgz capture --viewport 1440x900
```

1. Navigate in the original browser tab, sign in, and stage your screen. Type `preview` in the terminal.
2. Check the offline preview for private data. Press Enter to discard it or type `export` to save `screen.png` and `screen.json` in a new private folder under `~/.studio-os/captures/`. Keep the terminal open.
3. In Studio, open the intended project. On supported browsers, click **Choose ~/.studio-os/captures**, select that folder and use **Preview latest** for the relevant screen. The latest export can come from any project. Check the image before sharing. You can also select both files from one export manually. Use **Forget folder** to clear the folder selection.
4. After the code changes, type `recapture` at the main prompt. The CLI checks the original tab’s URL locally, restores the viewport and reloads. Restore the same account, data, filters and modal, then type `ready`. The CLI restores the scroll position and opens a new offline preview.
5. Type `same` only if the intended state matches, then `export` to save the new pair. Press Enter at either prompt to discard. In Studio, open the approved idea, choose **Show the result**, then **Use files instead**, and select the new export.
6. Press Enter at the main prompt to close the temporary browser. Delete local exports when you no longer need them.

To continue later, add `--resume /path/to/screen.json` in place of `--viewport`. For a rendered design, add `--state-key <UUID>` with the approved key. In either case you must manually recreate the original route and confirm the state. The manifest contains no URL or credentials. Visible screen content remains in the PNG. The CLI makes no upload.

Supported viewports are 320–2560 CSS pixels wide and 240–2000 high at DPR 1. PNGs are limited to 8 MiB.

### Working with a coding agent

Choose **Share picture** after approving to let one connection read only the approved target. You can change this later under **Details**. Use a dedicated token if you want to limit access to one tool. Every tool using that credential can read the image. Revoking access blocks new reads and leaves existing copies with the recipient.

Ask the agent to read the approval via `get_directions`, fetch its exact target with `get_screen_design` and acknowledge it. `get_directions` also returns `openAppCommand`, which the agent runs on your computer once the screen is running. After you upload the running result, the agent can refresh `get_directions` and link the pending capture to the code revision without asking you to paste an ID. Unlinked uploads expire after 24 hours. Studio compares the two images on your device and asks **Does this look right?** Hold the picture to see your pick. **Looks right** saves the running result privately. **Fix it** sends your note and where the pictures differ, and keeps the picture on your device.

## Configuration files managed

| Client | File |
| --- | --- |
| Gemini CLI (`gemini`) | `~/.gemini/settings.json` (`mcpServers["studio-os"].httpUrl`) |
| Antigravity (`antigravity`) | `~/.gemini/config/mcp_config.json` (`mcpServers["studio-os"].serverUrl`) |
| Cursor (`cursor`) | `~/.cursor/mcp.json` (`mcpServers["studio-os"].url`) |
| Claude Code (`claude`) | `~/.claude.json` (and `<project>/.mcp.json` with `--project`) |
| OpenAI Codex (`codex`) | `~/.codex/config.toml` (managed `[mcp_servers.studio-os]` block) |

State (never the plaintext token) is tracked in `~/.studio-os/connect-state.json`.

## Token modes and git safety

- **Browser OAuth (`--oauth`):** writes token-free server entries for Antigravity and Claude Code so the client signs in through the browser (CIMD/DCR) with auto-refreshing tokens.
- **Default (`file` mode):** writes the token into each tool's config file (`0600` if newly created) so tools work immediately after restart.
- **`--token-in-env` (`env` mode):** writes an environment variable reference (`${STUDIO_OS_API_TOKEN}`, `${env:STUDIO_OS_API_TOKEN}`, or `bearer_token_env_var = "STUDIO_OS_API_TOKEN"`). Use this when your dotfiles live in a git repository.
- **Git guard:** in `file` mode, `connect` refuses to write a token into any file located inside a directory tree containing `.git`. A home folder tracked by an external bare repository is not detected; pass `--token-in-env` in that setup.

## What `uninstall` leaves behind

`uninstall` removes only matching `studio-os` server entries and deletes `~/.studio-os/connect-state.json` when no managed entries remain. It preserves all unrelated MCP servers, settings, TOML sections, one-time `.studio-os-backup` files, emptied JSON shells (`{ "mcpServers": {} }`), and directories created during install. Revoke the token itself in Studio OS → Settings → Agent connections.
