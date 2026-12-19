# Studio OS plugin for Claude Code

Connects Claude Code to your Studio OS canvas and adds the `studio-canvas` skill. The plugin holds no token. Claude Code asks you to sign in the first time.

**Coding this repository?** Do not start here. Read [`AGENTS.md`](../../AGENTS.md) at the repo root.

## Zero-checkout install (any repo)

Connect Claude Code directly to the hosted MCP server without cloning this repository:

```
claude mcp add --transport http --scope user studio-os 'https://studio-os.io/api/mcp'
```

## Plugin install (adds `/studio-os:*` commands & skills)

In your terminal (requires read access to `litterthanlit/studio-os` or a local checkout path):

```
claude plugin marketplace add litterthanlit/studio-os && claude plugin install studio-os@studio-os
```

Or inside Claude Code:

```
/plugin marketplace add litterthanlit/studio-os
/plugin install studio-os@studio-os
```

If you already ran `claude mcp add ... studio-os`, Claude Code uses that entry. Run `claude mcp remove studio-os` to use the plugin's.

## Sign in

Run `/mcp`, choose `studio-os`, then Authenticate. Your browser opens; choose Allow.

To create or switch projects, choose **All my projects** during OAuth sign-in. Ask the agent to show the project gallery (`open_canvas` with `mode: "gallery"`) or create a named project (`create_project`). If the host cannot display Studio OS inline, open the returned browser link.

## Try a real component

With the plugin, run `/studio-os:component Button`. You can also ask Claude directly.

> Open the Button from my linked repo in Studio OS and show me its press controls. Let me choose a change before saving it.

After a save, use `/studio-os:component resume` in a fresh conversation. The default MCP endpoint exposes `get_repo_index`, `list_component_decisions`, `open_component` and `save_experiment`. If the host only returns text, use the component’s `resumeUrl` in Studio. Saving leaves the repository unchanged.

For Claude on the web, add `https://studio-os.io/api/mcp` as a custom connector in **Settings → Connectors** if available in your workspace. Sign in to the same Studio account, grant access to the project and enable the connector in the conversation. Claude Code configuration applies only to Claude Code.

## Commands & surgical co-editing

- `/studio-os:pull-canvas-changes [revision]` applies the designer's canvas edits to your code.
- `/studio-os:check-taste <target>` checks a page or component against your taste profile.
- Surgical & MCP Apps tools include `open_canvas`, `create_project`, `get_workspace_context`, `get_references`, `present_visual_options`, `submit_design`, `patch_node` (desktop & mobile), `insert_node`, `delete_node`, `move_node`, `critique_design`, `check_taste`, `get_render`, `select_on_canvas`, `import_html`, `get_canvas_changes`, and `get_screen_design` (with `ui://studio-os/canvas` MCP App support for inline canvas viewing in compatible hosts).

## Uninstall

```
/plugin uninstall studio-os@studio-os
/plugin marketplace remove studio-os
```
