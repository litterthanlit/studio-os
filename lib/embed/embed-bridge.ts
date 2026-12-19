/**
 * Typed postMessage bridge and strict origin validation for `/embed/canvas`.
 * Shared between the embedded canvas shell, UnifiedCanvasView, and tests.
 */

export type EmbedHostKind = "vscode" | "cursor" | "antigravity" | "mcp-app";

export type EmbedThemeMode = "light" | "dark";

export type EmbedSelectionSnapshot = {
  activeItemId: string | null;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  selectedItemIds: string[];
};

export type CanvasEmbedConfig = {
  host: EmbedHostKind | string;
  forcedTheme?: EmbedThemeMode | null;
  hideHomeLink?: boolean;
  hideAgentConnect?: boolean;
  compactBreakpoints?: boolean;
  parentOrigin?: string | null;
  navigateSeq?: number;
  decisionSeq?: number;
};

export type EmbedOptionPick = {
  directionId: string;
  pickedOptionMessageId: string;
  optionId: string;
};

export type SavedEmbedOptionPick = EmbedOptionPick & {
  revision: number;
  label: string;
  title: string;
};

export type EmbedChildToHostMessage =
  | {
      type: "studio-os:embed-ready";
      projectId?: string;
      decisionId?: string;
    }
  | {
      type: "studio-os:canvas-ready";
      projectId?: string;
      decisionId?: string;
    }
  | {
      type: "studio-os:component-saved";
      projectId: string;
      decisionId: string;
      revision: number;
    }
  | {
      type: "studio-os:embed-error";
      error?: string;
    }
  | ({
      type: "studio-os:selection-changed";
    } & EmbedSelectionSnapshot)
  | ({ type: "studio-os:option-picked" } & SavedEmbedOptionPick)
  | {
      type: "studio-os:open-external";
      url: string;
    }
  | {
      type: "studio-os:signed-out";
    };

export type EmbedHostToChildMessage =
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
      decisionId?: string | null;
    }
  | {
      type: "studio-os:sign-out";
    };

export type EmbedBridgeMessage = EmbedChildToHostMessage | EmbedHostToChildMessage;

const VALID_EMBED_HOST_KINDS = new Set<EmbedHostKind>([
  "vscode",
  "cursor",
  "antigravity",
  "mcp-app",
]);

const ALLOWED_HTTPS_EXACT_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const ALLOWED_HTTPS_SUBDOMAIN_PARENTS = [
  "vscode-cdn.net",
  "cursor.sh",
  "antigravity.google",
  "claudemcpcontent.com",
  "web-sandbox.oaiusercontent.com",
] as const;

const VSCODE_WEBVIEW_HOST_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_NAV_ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

export function isEmbedHostKind(value: unknown): value is EmbedHostKind {
  return typeof value === "string" && VALID_EMBED_HOST_KINDS.has(value as EmbedHostKind);
}

function isEmbedThemeMode(value: unknown): value is EmbedThemeMode {
  return value === "light" || value === "dark";
}

function isSubdomainOf(hostname: string, parentDomain: string): boolean {
  const lowerHost = hostname.toLowerCase();
  const suffix = `.${parentDomain}`;
  return lowerHost.endsWith(suffix) && lowerHost.length > suffix.length && !lowerHost.startsWith(".");
}

export type EmbedOriginValidationOptions = {
  isDev?: boolean;
  windowOrigin?: string | null;
};

/**
 * Strictly validates parent origins allowed to communicate with `/embed/canvas`.
 * Matches the `frame-ancestors` CSP allowlist (plus optional same-origin windowOrigin).
 */
export function isAllowedEmbedParentOrigin(
  origin: string,
  isDevOrOptions?: boolean | EmbedOriginValidationOptions,
  windowOriginArg?: string | null,
): boolean {
  if (typeof origin !== "string" || !origin || origin === "null" || origin.endsWith("/")) {
    return false;
  }

  const opts: EmbedOriginValidationOptions =
    typeof isDevOrOptions === "boolean"
      ? { isDev: isDevOrOptions, windowOrigin: windowOriginArg }
      : { ...(isDevOrOptions ?? {}), windowOrigin: isDevOrOptions?.windowOrigin ?? windowOriginArg };

  const isDev = opts.isDev ?? process.env.NODE_ENV !== "production";
  const windowOrigin = opts.windowOrigin;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return false;
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    return false;
  }

  if (parsed.protocol === "vscode-webview:") {
    return (
      origin === `vscode-webview://${parsed.host}` &&
      parsed.hostname.length > 0 &&
      !parsed.port &&
      VSCODE_WEBVIEW_HOST_RE.test(parsed.hostname)
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }

  if (parsed.origin !== origin) {
    return false;
  }

  if (
    typeof windowOrigin === "string" &&
    windowOrigin.length > 0 &&
    windowOrigin !== "null" &&
    origin === windowOrigin
  ) {
    return true;
  }

  const hostname = parsed.hostname.toLowerCase();

  if (parsed.protocol === "https:") {
    if (ALLOWED_HTTPS_EXACT_HOSTS.has(hostname) && parsed.port === "") {
      return true;
    }
    if (
      parsed.port === "" &&
      ALLOWED_HTTPS_SUBDOMAIN_PARENTS.some((parent) => isSubdomainOf(hostname, parent))
    ) {
      return true;
    }
    return false;
  }

  if (isDev && parsed.protocol === "http:") {
    return hostname === "localhost" || hostname === "127.0.0.1";
  }

  return false;
}

/**
 * Validates and narrows an incoming `postMessage` payload from an embed host.
 * Returns `null` for malformed, unknown, or unsafe messages.
 */
export function parseEmbedHostMessage(data: unknown): EmbedHostToChildMessage | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const type = record.type;

  if (type === "studio-os:embed-init") {
    let ticket: string | undefined;
    if (record.ticket !== undefined) {
      if (typeof record.ticket !== "string") return null;
      const trimmed = record.ticket.trim();
      if (!trimmed || trimmed.length > 512) return null;
      ticket = trimmed;
    }

    let theme: EmbedThemeMode | undefined;
    if (record.theme !== undefined) {
      if (!isEmbedThemeMode(record.theme)) return null;
      theme = record.theme;
    }

    let hostKind: EmbedHostKind | undefined;
    if (record.hostKind !== undefined) {
      if (!isEmbedHostKind(record.hostKind)) return null;
      hostKind = record.hostKind;
    }

    return {
      type: "studio-os:embed-init",
      ...(ticket !== undefined ? { ticket } : {}),
      ...(theme !== undefined ? { theme } : {}),
      ...(hostKind !== undefined ? { hostKind } : {}),
    };
  }

  if (type === "studio-os:theme-change") {
    if (!isEmbedThemeMode(record.theme)) return null;
    return {
      type: "studio-os:theme-change",
      theme: record.theme,
    };
  }

  if (type === "studio-os:sign-out") {
    return {
      type: "studio-os:sign-out",
    };
  }

  if (type === "studio-os:navigate") {
    let itemId: string | undefined;
    let nodeId: string | undefined;
    let directionId: string | undefined;

    if (record.itemId !== undefined) {
      if (typeof record.itemId !== "string" || !SAFE_NAV_ID_RE.test(record.itemId)) return null;
      itemId = record.itemId;
    }
    if (record.nodeId !== undefined) {
      if (typeof record.nodeId !== "string" || !SAFE_NAV_ID_RE.test(record.nodeId)) return null;
      nodeId = record.nodeId;
    }
    if (record.directionId !== undefined) {
      if (typeof record.directionId !== "string" || !SAFE_NAV_ID_RE.test(record.directionId)) {
        return null;
      }
      directionId = record.directionId;
    }

    const decisionId = record.decisionId;
    if (decisionId !== undefined && decisionId !== null &&
        (typeof decisionId !== "string" || !SAFE_NAV_ID_RE.test(decisionId))) return null;

    return {
      type: "studio-os:navigate",
      ...(decisionId !== undefined ? { decisionId } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(directionId !== undefined ? { directionId } : {}),
    };
  }

  return null;
}

/**
 * Best-effort extraction of the embedding parent origin from `document.referrer`
 * or `location.ancestorOrigins`, filtered by `isAllowedEmbedParentOrigin`.
 */
export function inferEmbedParentOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const currentOrigin = window.location?.origin;

  const ancestorOrigins = (window.location as Location & { ancestorOrigins?: DOMStringList })
    ?.ancestorOrigins;
  if (ancestorOrigins && ancestorOrigins.length > 0) {
    const candidate = ancestorOrigins[0];
    if (candidate && isAllowedEmbedParentOrigin(candidate, undefined, currentOrigin)) {
      return candidate;
    }
  }

  if (typeof document !== "undefined" && document.referrer) {
    try {
      const parsed = new URL(document.referrer);
      const origin =
        parsed.protocol === "vscode-webview:"
          ? `vscode-webview://${parsed.host}`
          : parsed.origin;
      if (isAllowedEmbedParentOrigin(origin, undefined, currentOrigin)) {
        return origin;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Posts a typed child->host bridge message to `window.parent`.
 * Non-wildcard `targetOrigin` values are strictly checked with `isAllowedEmbedParentOrigin`.
 */
export function postToEmbedHost(
  msg: EmbedChildToHostMessage,
  targetOrigin?: string | null,
): boolean {
  if (typeof window === "undefined" || !window.parent || window.parent === window) {
    return false;
  }

  // A decision may include private project text. Require the exact initialized host.
  if ((msg.type === "studio-os:option-picked" || msg.type === "studio-os:component-saved") &&
      (!targetOrigin || targetOrigin === "*")) {
    return false;
  }
  const currentOrigin = window.location?.origin;
  let resolvedTarget: string | null = null;

  if (targetOrigin === "*") {
    resolvedTarget = "*";
  } else if (typeof targetOrigin === "string" && targetOrigin.length > 0) {
    if (!isAllowedEmbedParentOrigin(targetOrigin, undefined, currentOrigin)) {
      return false;
    }
    resolvedTarget = targetOrigin;
  } else {
    resolvedTarget = inferEmbedParentOrigin() ?? "*";
  }

  try {
    window.parent.postMessage(msg, resolvedTarget);
    return true;
  } catch {
    return false;
  }
}
