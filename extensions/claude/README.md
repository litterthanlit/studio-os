# Studio OS plugin for Claude Code

Connects Claude Code to your Studio OS canvas and adds the `studio-canvas` skill. The plugin holds no token. Claude Code asks you to sign in the first time.

**Coding this repository?** Do not start here. Read [`SESSION.md`](../../SESSION.md) at the repo root.

## Install

In your terminal:

```
claude plugin marketplace add litterthanlit/studio-os && claude plugin install studio-os@studio-os
```

Or inside Claude Code:

```
/plugin marketplace add litterthanlit/studio-os
/plugin install studio-os@studio-os
```

The repository must be readable by you. To try a local checkout, use its path instead of `litterthanlit/studio-os`.

If you already ran `claude mcp add ... studio-os`, Claude Code uses that entry. Run `claude mcp remove studio-os` to use the plugin's.

## Sign in

Run `/mcp`, choose `studio-os`, then Authenticate. Your browser opens; choose Allow.

## Commands

- `/studio-os:pull-canvas-changes [revision]` applies the designer's canvas edits to your code.
- `/studio-os:check-taste <target>` checks a page or component against your taste profile.

## Uninstall

```
/plugin uninstall studio-os@studio-os
/plugin marketplace remove studio-os
```
