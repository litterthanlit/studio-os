# Studio OS Canvas

Open and co-design your Studio OS canvas in a split pane right beside your code in **Cursor**, **Antigravity IDE**, and **VS Code**.

## Features

- **Split-pane live canvas** (`ViewColumn.Beside`) synced with your Studio OS project via short-lived, single-use embed tickets delivered over strict `postMessage` origin verification.
- **Automatic IDE theme sync** between Light and Dark editor themes.
- **Workspace project binding** via `.studio-os.json` (with multi-root workspace support and strict secret rejection).
- **Secure OAuth 2.1 + PKCE (`S256`)** authentication with tokens stored exclusively in your IDE's encrypted `SecretStorage`.

## Commands

- **Studio OS: Open Canvas** (`studioOs.openCanvas`) — Open the bound project's canvas beside your active editor.
- **Studio OS: Bind Project** (`studioOs.bindProject`) — Pick a Studio OS project and write `.studio-os.json` to your workspace root.
- **Studio OS: Sign In** (`studioOs.signIn`) — Authenticate with Studio OS via OAuth 2.1 + PKCE in your browser.
- **Studio OS: Sign Out** (`studioOs.signOut`) — Revoke and clear stored Studio OS tokens for the configured origin.

## Workspace Binding (`.studio-os.json`)

Bind a repository to a Studio OS project by placing `.studio-os.json` at your workspace root:

```json
{
  "projectId": "<your-project-id>",
  "origin": "https://studio-os.io"
}
```

`origin` is optional and defaults to the `studioOs.origin` setting (`https://studio-os.io`). Never commit tokens or secrets into `.studio-os.json` — any secret or token fields are refused.

## Configuration

- `studioOs.origin`: Studio OS server origin (`https://...`, or loopback `http://localhost:*` / `http://127.0.0.1:*` for local development). Default: `https://studio-os.io`.
