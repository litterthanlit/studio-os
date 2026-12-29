# GitHub App setup (operators)

Designers connect GitHub from Settings and the New Project picker. They never create the GitHub App. This page is for whoever deploys Studio OS.

The import App uses read-only access to contents and metadata. Read-only access to deployments lets Studio find deployed pages. Keep these permissions read-only. The optional [cloud publisher](../cloud-editing.md#staging-checklist) uses a separate, narrowly scoped credential and requires explicit owner approval to open a draft PR. Connecting GitHub alone cannot publish changes.

Studio OS reads only installations on the connecting person's own GitHub account. An installation token can read every repo the installation covers, so organization installations and other people's accounts stay blocked until each person's access is checked per repo. The rule is in `lib/repo/installation-access.ts`. Accounts connected before this rule need one reconnect.

## Environment variables

Set all five. If any is missing, `getGithubAppConfig` returns null and private repository access is off. Public URL import and Upload Folder still work.

| Variable | Value |
|---|---|
| `GITHUB_APP_ID` | Numeric App ID |
| `GITHUB_APP_SLUG` | App slug, the last segment of `github.com/apps/<slug>` |
| `GITHUB_APP_PRIVATE_KEY` | PEM private key (newlines may be escaped as `\n`) |
| `GITHUB_CLIENT_ID` | App client ID |
| `GITHUB_CLIENT_SECRET` | App client secret |

Optionally, set `PROVIDER_TOKEN_ENCRYPTION_KEY` in your Convex deployment (`npx convex env set PROVIDER_TOKEN_ENCRYPTION_KEY "$(openssl rand -hex 32)" --prod`) to also persist encrypted GitHub user OAuth tokens. Repo listing and analysis use short-lived installation tokens minted from `GITHUB_APP_PRIVATE_KEY`, so connecting GitHub still works if `PROVIDER_TOKEN_ENCRYPTION_KEY` is unset.

Unconnected designers start on GitHub App OAuth (without requesting extra scopes) so anyone who already installed the App connects in one click; first-time users with zero installations are forwarded straight to the App install screen in the same popup.

## Create the App with the manifest flow

The manifest flow registers the App with the right permissions and callback URLs in one step.

1. Sign in to Studio OS on the deployment, with no GitHub variables set.
2. Open `/api/integrations/github/status` in the browser. While the App is unconfigured, the response includes a `manifest` object built by `buildGithubAppManifest` for your deployment origin.
3. Submit that object as the `manifest` form field with a POST to `https://github.com/settings/apps/new` (use `https://github.com/organizations/<org>/settings/apps/new` for an organization-owned App).
4. Approve the App on GitHub. GitHub redirects to `/api/auth/github/manifest-callback` with a one-time `code`. The route exchanges it and shows the App ID, slug, client ID, client secret and private key. They are shown once, so copy them now.
5. Put the five variables above into the deployment environment and redeploy.

The manifest sets `redirect_url` to `<origin>/api/auth/github/manifest-callback` and `callback_urls` to `<origin>/api/auth/github/callback`. The deployment origin must be the public one designers use.

## Create the App by hand

Create a GitHub App with repository permissions `Contents: Read-only`, `Metadata: Read-only` and `Deployments: Read-only`, no webhook events, and the callback URL `<origin>/api/auth/github/callback`. Enable "Request user authorization (OAuth) during installation". Generate a client secret and a private key, then set the five variables.

## Upgrade an App that already exists

New Project looks up a private repo's deployed site through its GitHub deployments, which needs `Deployments: Read-only`. The manifest asks for it, but an App registered before this build does not gain it by itself.

1. On GitHub, open Settings → Developer settings → GitHub Apps → your App → Permissions & events.
2. Under Repository permissions, set Deployments to Read-only, then save.
3. Each installation owner must accept the new permission. GitHub emails them a request, which they can also review under Settings → Applications → Installed GitHub Apps → Configure.

Until an installation accepts, its repos fall back to the repo's homepage URL, which is usually empty. Those projects then open with "No deployed site found" and no page captures. Nothing fails, so check this step after you deploy.

## Page capture

New Project and Re-sync use Chromium for screenshots. On a cold start, Studio downloads the matching [Chromium 158.0.1 release pack](https://github.com/Sparticuz/chromium/releases/tag/v158.0.1) by default.

**Upgrading from Chromium 133?** Clear `CHROMIUM_PACK_URL` or replace the old pack before rollout. To speed up cold starts, mirror the release file over HTTPS near the deployment. Choose by the server’s `process.arch` and keep the filename.

| Server | File |
| --- | --- |
| x64 | `chromium-v158.0.1-pack.x64.tar` |
| arm64 | `chromium-v158.0.1-pack.arm64.tar` |

Studio accepts a Vercel Blob suffix before `.tar`. If the URL or filename doesn’t match, Studio logs a warning and uses the release pack. Verify a page capture after changing the mirror.

Set `STUDIO_OS_DISABLE_SCREENSHOT=true` to create projects without page captures.

## Remove tokens from the old OAuth mode

Earlier builds could connect GitHub through a plain OAuth app that requested the `repo` scope, which includes write access. That mode is gone, but its encrypted tokens may still sit in the Convex `integrations` table (rows with provider `github` and `metadata.mode` `"oauth"`). Nothing reads them, and those users have no Disconnect button for them.

After deploying this build, run the cleanup once against the deployment:

```bash
npx convex run providerTokens:purgeLegacyGithubOAuthTokens
```

Add `--prod` to target the production deployment. It returns `{ "deleted": <count> }` and leaves GitHub App connections alone. Running it again is safe and deletes nothing. Affected users connect again through the GitHub App.

## Check it

Sign in and open Settings. The GitHub section shows "Not connected" with a Connect button when the App is configured, and "Unavailable" when it is not.
