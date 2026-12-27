import {
  isBridgeHandshakeEvent,
  parseSandboxMessage,
  type BridgeRect,
  type EditScope,
  type ParentToSandboxMessage,
  type PreviewMode,
  type PreviewTheme,
  type SandboxToParentMessage,
} from "./protocol";

export * from "./protocol";
export * from "./source-map";
export * from "./sandbox-client";
export * from "./jsx-source-manifest";

const MIN_BRIDGE_SCALE = 0.05;
const MAX_BRIDGE_SCALE = 8;

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Maps an iframe-local element rect into host viewport coordinates when the
 * preview iframe is rendered inside a CSS-scaled container (`transform: scale(s)`).
 *
 * Clamps non-positive / extreme scales to a safe positive range so overlay
 * alignment never explodes or turns negative.
 */
export function mapIframeRectToHost(
  rect: BridgeRect,
  iframeBox: { x: number; y: number },
  scale: number,
): BridgeRect {
  const safeScale = Number.isFinite(scale)
    ? Math.min(MAX_BRIDGE_SCALE, Math.max(MIN_BRIDGE_SCALE, scale))
    : 1;
  const originX = Number.isFinite(iframeBox.x) ? iframeBox.x : 0;
  const originY = Number.isFinite(iframeBox.y) ? iframeBox.y : 0;

  return {
    x: roundCoord(originX + rect.x * safeScale),
    y: roundCoord(originY + rect.y * safeScale),
    width: roundCoord(Math.max(0, rect.width) * safeScale),
    height: roundCoord(Math.max(0, rect.height) * safeScale),
  };
}

export interface PreviewBridgeHandlers {
  onMessage: (message: SandboxToParentMessage) => void;
  onRejectedMessage?: (raw: unknown) => void;
  onHandshake?: (port: MessagePort) => void;
  /**
   * Optional pre-established `MessagePort` (for example from a host bootstrap
   * handshake like `BuildFrame.tsx` keeping its initial port open).
   */
  port?: MessagePort;
}

export interface PreviewBridgeController {
  isReady: () => boolean;
  setMode: (mode: PreviewMode) => void;
  setTheme: (theme: PreviewTheme) => void;
  applyEdits: (css: string, revision: number) => void;
  clearSelection: () => void;
  highlightScope: (
    scope: EditScope,
    sourceId: string,
    instanceKey?: string | null,
  ) => void;
  attachPort: (port: MessagePort) => void;
  send: (message: ParentToSandboxMessage) => void;
  destroy: () => void;
}

/**
 * Parent-side controller that completes the private MessageChannel handshake
 * with an opaque-origin sandboxed preview iframe (`origin === "null"`).
 *
 * All subsequent traffic travels exclusively over the private MessagePort and
 * is validated by `parseSandboxMessage` before reaching caller callbacks.
 * Forged `window.postMessage` attempts from scripts inside the iframe are ignored.
 */
export function connectPreviewBridge(
  iframe: HTMLIFrameElement,
  handlers: PreviewBridgeHandlers,
): PreviewBridgeController {
  let port: MessagePort | null = null;
  let destroyed = false;
  const queued: ParentToSandboxMessage[] = [];

  function flushQueue() {
    if (!port || destroyed) return;
    while (queued.length > 0) {
      const next = queued.shift();
      if (next) port.postMessage(next);
    }
  }

  function bindPort(nextPort: MessagePort) {
    if (destroyed || port) return;
    port = nextPort;
    port.onmessage = (portEvent: MessageEvent) => {
      if (destroyed) return;
      const parsed = parseSandboxMessage(portEvent.data);
      if (!parsed) {
        handlers.onRejectedMessage?.(portEvent.data);
        return;
      }
      handlers.onMessage(parsed);
    };
    handlers.onHandshake?.(port);
    flushQueue();
  }

  function send(message: ParentToSandboxMessage) {
    if (destroyed) return;
    if (!port) {
      queued.push(message);
      return;
    }
    port.postMessage(message);
  }

  function handleWindowMessage(event: MessageEvent) {
    if (destroyed) return;
    if (!isBridgeHandshakeEvent(event, iframe.contentWindow)) {
      if (event.source === iframe.contentWindow) {
        handlers.onRejectedMessage?.(event.data);
      }
      return;
    }

    // Accept only the first verified handshake for this bridge instance.
    if (port) {
      handlers.onRejectedMessage?.(event.data);
      return;
    }

    const [receivedPort] = event.ports;
    bindPort(receivedPort);
  }

  if (handlers.port) {
    bindPort(handlers.port);
  }

  window.addEventListener("message", handleWindowMessage);

  return {
    isReady: () => port !== null && !destroyed,
    setMode: (mode) => send({ type: "set-mode", mode }),
    setTheme: (theme) => send({ type: "set-theme", theme }),
    applyEdits: (css, revision) => send({ type: "apply-edits", css, revision }),
    clearSelection: () => send({ type: "select-clear" }),
    highlightScope: (scope, sourceId, instanceKey = null) =>
      send({ type: "highlight-scope", scope, sourceId, instanceKey }),
    attachPort: (nextPort) => bindPort(nextPort),
    send,
    destroy: () => {
      destroyed = true;
      window.removeEventListener("message", handleWindowMessage);
      if (port) {
        port.onmessage = null;
        port.close();
        port = null;
      }
      queued.length = 0;
    },
  };
}
