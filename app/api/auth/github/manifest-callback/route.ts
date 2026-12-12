import { NextRequest, NextResponse } from "next/server";
import { exchangeGithubAppManifestCode } from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlResponse(html: string, status = 200): NextResponse {
  return new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  });
}

function renderManifestErrorHtml(origin: string, message: string): string {
  const settingsUrl = escapeHtml(`${origin}/home`);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>GitHub App Setup Error — Studio OS</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; background: #141416; color: #f0f0f2; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
      .card { width: 100%; max-width: 520px; border: 1px solid #2b2b31; border-radius: 6px; background: #1c1c20; padding: 24px; }
      h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
      p { margin: 0 0 18px; font-size: 13px; line-height: 1.5; color: #a1a1aa; }
      a { display: inline-block; border-radius: 4px; background: #4B57DB; color: #ffffff; text-decoration: none; font-size: 12.5px; font-weight: 500; padding: 8px 14px; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>Could not complete GitHub App registration</h1>
      <p>${escapeHtml(message)}</p>
      <a href="${settingsUrl}">Back to Studio OS</a>
    </main>
  </body>
</html>`;
}

export async function GET(req: NextRequest) {
  const origin = canonicalOriginFromRequest(req);
  const guarded = await guardRequest(req, {
    requireAuth: false,
    rateLimit: {
      namespace: "github-manifest-callback",
      limit: 20,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

  const code = req.nextUrl.searchParams.get("code") ?? "";
  if (!code.trim()) {
    return htmlResponse(
      renderManifestErrorHtml(
        origin,
        "Missing GitHub manifest conversion code. Start again from the manifest in docs/deploy/github.md.",
      ),
      400,
    );
  }

  try {
    const app = await exchangeGithubAppManifestCode(code);
    const settingsUrl = escapeHtml(`${origin}/home`);
    const appHtmlUrl = escapeHtml(app.htmlUrl);
    const escapedPemForVercel = escapeHtml(app.privateKey.replace(/\r\n/g, "\n").trim());
    const envBlock = [
      `GITHUB_APP_ID=${app.appId}`,
      `GITHUB_APP_SLUG=${app.appSlug}`,
      `GITHUB_CLIENT_ID=${app.clientId}`,
      `GITHUB_CLIENT_SECRET=${app.clientSecret}`,
      `GITHUB_APP_PRIVATE_KEY=${app.privateKey.replace(/\r\n/g, "\n").trim().replace(/\n/g, "\\n")}`,
    ].join("\n");

    return htmlResponse(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>GitHub App Created — Studio OS</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; background: #141416; color: #f0f0f2; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
      .card { width: 100%; max-width: 660px; border: 1px solid #2b2b31; border-radius: 6px; background: #1c1c20; padding: 24px; }
      .kicker { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; text-transform: uppercase; letter-spacing: 0.14em; color: #8c95f2; margin-bottom: 6px; }
      h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
      p { margin: 0 0 16px; font-size: 13px; line-height: 1.5; color: #a1a1aa; }
      .grid { display: grid; gap: 10px; margin-bottom: 16px; }
      .field { border: 1px solid #2b2b31; border-radius: 4px; background: #141416; padding: 10px 12px; }
      .label { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #a1a1aa; margin-bottom: 4px; }
      pre, textarea { width: 100%; box-sizing: border-box; margin: 0; border: 0; background: transparent; color: #f0f0f2; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-all; resize: vertical; }
      .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
      button, a.btn { border-radius: 4px; font-size: 12.5px; font-weight: 500; padding: 8px 14px; cursor: pointer; text-decoration: none; border: 1px solid transparent; }
      .primary { background: #4B57DB; color: #ffffff; }
      .secondary { background: #141416; border-color: #2b2b31; color: #e4e4e7; }
      .status { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #34d399; }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="kicker">GitHub App Registered (Read-only)</div>
      <h1>${escapeHtml(app.name)} (@${escapeHtml(app.appSlug)}) is created</h1>
      <p>
        Add these 5 environment variables in Vercel (Production) and redeploy. Your private key and client secret are shown once here and are not saved on the server.
      </p>
      <div class="grid">
        <div class="field"><div class="label">GITHUB_APP_ID</div><pre>${escapeHtml(app.appId)}</pre></div>
        <div class="field"><div class="label">GITHUB_APP_SLUG</div><pre>${escapeHtml(app.appSlug)}</pre></div>
        <div class="field"><div class="label">GITHUB_CLIENT_ID</div><pre>${escapeHtml(app.clientId)}</pre></div>
        <div class="field"><div class="label">GITHUB_CLIENT_SECRET</div><pre>${escapeHtml(app.clientSecret)}</pre></div>
        <div class="field"><div class="label">GITHUB_APP_PRIVATE_KEY</div><textarea rows="5" readonly>${escapedPemForVercel}</textarea></div>
      </div>
      <div class="actions">
        <button type="button" id="copy-all" class="primary">Copy all env vars (.env format)</button>
        <a href="${appHtmlUrl}" target="_blank" rel="noopener noreferrer" class="btn secondary">Open App on GitHub</a>
        <a href="${settingsUrl}" class="btn secondary">Back to Studio OS</a>
        <span id="copy-status" class="status" aria-live="polite"></span>
      </div>
    </main>
    <script>
      (function () {
        var btn = document.getElementById("copy-all");
        var status = document.getElementById("copy-status");
        var payload = ${JSON.stringify(envBlock).replace(/</g, "\\u003c")};
        if (btn) {
          btn.addEventListener("click", function () {
            if (!navigator.clipboard) {
              status.textContent = "Select and copy the values above.";
              return;
            }
            navigator.clipboard.writeText(payload).then(function () {
              status.textContent = "Copied 5 env vars to clipboard.";
            }, function () {
              status.textContent = "Copy failed — select values above.";
            });
          });
        }
      })();
    </script>
  </body>
</html>`);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message === "INVALID_MANIFEST_CODE"
          ? "The GitHub registration code was invalid or malformed."
          : "GitHub rejected or expired this registration code. Create a new app from the manifest in docs/deploy/github.md."
        : "Unexpected error exchanging manifest code.";
    return htmlResponse(renderManifestErrorHtml(origin, message), 400);
  }
}
