import crypto from "node:crypto";
import type { EmbedHostKind } from "./auth";
import { validateStudioOsOrigin } from "./workspace-config";

export type EmbedThemeMode = "light" | "dark";

export type EmbedChildPayload =
  | { type: "studio-os:embed-ready"; projectId?: string }
  | {
      type: "studio-os:selection-changed";
      activeItemId: string | null;
      selectedNodeId: string | null;
      selectedNodeIds: string[];
      selectedItemIds: string[];
    }
  | { type: "studio-os:open-external"; url: string }
  | { type: "studio-os:signed-out" };

export type EmbedHostPayload =
  | {
      type: "studio-os:embed-init";
      ticket?: string;
      theme?: EmbedThemeMode;
      hostKind?: EmbedHostKind;
    }
  | {
      type: "studio-os:theme-change";
      theme: EmbedThemeMode;
    }
  | {
      type: "studio-os:navigate";
      itemId?: string;
      nodeId?: string;
      directionId?: string;
    }
  | {
      type: "studio-os:sign-out";
    };

export function detectHostKind(appName: string | undefined): EmbedHostKind {
  const normalized = (appName ?? "").toLowerCase();
  if (normalized.includes("cursor")) return "cursor";
  if (normalized.includes("antigravity")) return "antigravity";
  return "vscode";
}

export function createCspNonce(): string {
  return crypto.randomBytes(16).toString("base64url");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildEmbedIframeSrc(
  rawOrigin: string,
  projectId: string,
  hostKind: EmbedHostKind,
): string {
  const origin = validateStudioOsOrigin(rawOrigin);
  const trimmedProject = projectId.trim();
  if (!trimmedProject || /[\s\u0000-\u001F\u007F]/.test(trimmedProject)) {
    throw new Error("Invalid projectId for embed iframe URL.");
  }
  const url = new URL("/embed/canvas", origin);
  url.searchParams.set("project", trimmedProject);
  url.searchParams.set("host", hostKind);
  if (url.searchParams.has("ticket")) {
    throw new Error("Embed iframe URL must never contain a ticket parameter.");
  }
  return url.toString();
}

export function buildStrictCsp(rawOrigin: string, nonce: string): string {
  const origin = validateStudioOsOrigin(rawOrigin);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
    throw new Error("Invalid CSP nonce.");
  }
  return `default-src 'none'; frame-src ${origin}; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';`;
}

export function buildWebviewHtml(params: {
  origin: string;
  projectId: string;
  hostKind: EmbedHostKind;
  nonce?: string;
}): string {
  const origin = validateStudioOsOrigin(params.origin);
  const nonce = params.nonce ?? createCspNonce();
  const csp = buildStrictCsp(origin, nonce);
  const iframeSrc = buildEmbedIframeSrc(origin, params.projectId, params.hostKind);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}" />
  <title>Studio OS Canvas</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: transparent;
    }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
    }
  </style>
</head>
<body>
  <iframe
    id="studio-os-frame"
    src="${escapeHtmlAttr(iframeSrc)}"
    allow="clipboard-read; clipboard-write"
    title="Studio OS Canvas"
  ></iframe>
  <script nonce="${escapeHtmlAttr(nonce)}">
    (function () {
      var vscode = acquireVsCodeApi();
      var expectedOrigin = ${JSON.stringify(origin)};
      var frame = document.getElementById("studio-os-frame");
      var allowedChildTypes = {
        "studio-os:embed-ready": true,
        "studio-os:selection-changed": true,
        "studio-os:open-external": true,
        "studio-os:signed-out": true
      };

      window.addEventListener("message", function (event) {
        if (frame && frame.contentWindow && event.source === frame.contentWindow) {
          if (event.origin !== expectedOrigin) {
            return;
          }
          var data = event.data;
          if (!data || typeof data !== "object" || Array.isArray(data)) {
            return;
          }
          if (!allowedChildTypes[data.type]) {
            return;
          }
          vscode.postMessage({
            sourceOrigin: event.origin,
            payload: data
          });
          return;
        }

        var envelope = event.data;
        if (
          envelope &&
          typeof envelope === "object" &&
          envelope.__hostBridge === true &&
          envelope.payload &&
          frame &&
          frame.contentWindow
        ) {
          frame.contentWindow.postMessage(envelope.payload, expectedOrigin);
        }
      });
    })();
  </script>
</body>
</html>`;
}

export function isValidExternalHttpsUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

export function parseWebviewBridgeMessage(
  raw: unknown,
  expectedOrigin: string,
): EmbedChildPayload | null {
  let normalizedExpected: string;
  try {
    normalizedExpected = validateStudioOsOrigin(expectedOrigin);
  } catch {
    return null;
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const envelope = raw as Record<string, unknown>;
  if (envelope.sourceOrigin !== normalizedExpected) {
    return null;
  }

  const payload = envelope.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const msg = payload as Record<string, unknown>;

  if (msg.type === "studio-os:embed-ready") {
    if (msg.projectId !== undefined && typeof msg.projectId !== "string") {
      return null;
    }
    return {
      type: "studio-os:embed-ready",
      ...(typeof msg.projectId === "string" ? { projectId: msg.projectId } : {}),
    };
  }

  if (msg.type === "studio-os:signed-out") {
    return { type: "studio-os:signed-out" };
  }

  if (msg.type === "studio-os:open-external") {
    if (typeof msg.url !== "string") return null;
    const safeUrl = isValidExternalHttpsUrl(msg.url);
    if (!safeUrl) return null;
    return {
      type: "studio-os:open-external",
      url: safeUrl,
    };
  }

  if (msg.type === "studio-os:selection-changed") {
    const activeItemId =
      msg.activeItemId === null || typeof msg.activeItemId === "string"
        ? msg.activeItemId
        : null;
    const selectedNodeId =
      msg.selectedNodeId === null || typeof msg.selectedNodeId === "string"
        ? msg.selectedNodeId
        : null;
    const selectedNodeIds = Array.isArray(msg.selectedNodeIds)
      ? msg.selectedNodeIds.filter((id): id is string => typeof id === "string")
      : [];
    const selectedItemIds = Array.isArray(msg.selectedItemIds)
      ? msg.selectedItemIds.filter((id): id is string => typeof id === "string")
      : [];
    return {
      type: "studio-os:selection-changed",
      activeItemId,
      selectedNodeId,
      selectedNodeIds,
      selectedItemIds,
    };
  }

  return null;
}
