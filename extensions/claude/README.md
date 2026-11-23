# Studio OS plugin for Claude Code

Connects Claude Code to your Studio OS canvas and adds the `studio-canvas` skill. The plugin holds no token. Claude Code asks you to sign in the first time.

**Coding this repository?** Do not start here. Read [`SESSION.md`](../../SESSION.md) at the repo root.

## Install

```
/plugin marketplace add litterthanlit/studio-os
/plugin install studio-os@studio-os
```

The repository must be readable by you. To try a local checkout, run `/plugin marketplace add /path/to/studio-os` instead.

## Sign in

Run `/mcp`, choose `studio-os`, then Authenticate. Your browser opens; choose Allow.

## Uninstall

```
/plugin uninstall studio-os@studio-os
/plugin marketplace remove studio-os
```
