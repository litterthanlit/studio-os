import * as vscode from "vscode";
import { AuthRequiredError, type StudioOsAuthManager } from "./auth";
import {
  buildWebviewHtml,
  detectHostKind,
  parseWebviewBridgeMessage,
  type EmbedThemeMode,
} from "./webview-bridge";
import { validateStudioOsOrigin } from "./workspace-config";

export function mapColorThemeKind(kind: vscode.ColorThemeKind): EmbedThemeMode {
  if (
    kind === vscode.ColorThemeKind.Light ||
    kind === vscode.ColorThemeKind.HighContrastLight
  ) {
    return "light";
  }
  return "dark";
}

export class CanvasPanelManager implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private activeOrigin: string | undefined;
  private activeProjectId: string | undefined;
  private panelDisposables: vscode.Disposable[] = [];
  private pendingSignOutAck: { panel: vscode.WebviewPanel; resolve: () => void } | undefined;
  private readonly themeSubscription: vscode.Disposable;

  constructor(
    private readonly authManager: StudioOsAuthManager,
    private readonly onSignInRequested: (origin: string) => Promise<boolean>,
  ) {
    this.themeSubscription = vscode.window.onDidChangeActiveColorTheme((theme) => {
      if (!this.panel) return;
      void this.panel.webview.postMessage({
        __hostBridge: true,
        payload: {
          type: "studio-os:theme-change",
          theme: mapColorThemeKind(theme.kind),
        },
      });
    });
  }

  async open(params: {
    origin: string;
    projectId: string;
    projectLabel?: string;
  }): Promise<void> {
    const origin = validateStudioOsOrigin(params.origin);
    const projectId = params.projectId.trim();
    const hostKind = detectHostKind(vscode.env.appName);
    const title = `Studio OS · ${params.projectLabel?.trim() || projectId}`;

    if (this.panel) {
      this.panel.title = title;
      const targetChanged =
        this.activeOrigin !== origin || this.activeProjectId !== projectId;
      this.activeOrigin = origin;
      this.activeProjectId = projectId;
      if (targetChanged) {
        this.panel.webview.html = buildWebviewHtml({
          origin,
          projectId,
          hostKind,
        });
      }
      this.panel.reveal(vscode.ViewColumn.Beside, false);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "studioOs.canvas",
      title,
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      },
    );

    this.panel = panel;
    this.activeOrigin = origin;
    this.activeProjectId = projectId;

    this.panelDisposables.push(
      panel.webview.onDidReceiveMessage((rawMessage) => {
        void this.handleWebviewMessage(panel, rawMessage);
      }),
      panel.onDidDispose(() => {
        this.clearPanelState();
      }),
    );

    panel.webview.html = buildWebviewHtml({
      origin,
      projectId,
      hostKind,
    });
  }

  private async handleWebviewMessage(
    panel: vscode.WebviewPanel,
    rawMessage: unknown,
  ): Promise<void> {
    if (!this.activeOrigin || !this.activeProjectId || this.panel !== panel) {
      return;
    }

    const origin = this.activeOrigin;
    const projectId = this.activeProjectId;
    const parsed = parseWebviewBridgeMessage(rawMessage, origin);
    if (!parsed) {
      return;
    }

    if (parsed.type === "studio-os:open-external") {
      await vscode.env.openExternal(vscode.Uri.parse(parsed.url, true));
      return;
    }

    if (parsed.type === "studio-os:signed-out") {
      const pendingAck = this.pendingSignOutAck;
      if (pendingAck?.panel === panel) {
        this.pendingSignOutAck = undefined;
        pendingAck.resolve();
      }
      return;
    }

    if (parsed.type === "studio-os:embed-ready") {
      await this.sendEmbedInit(panel, origin, projectId);
    }
  }

  async signOutAndClose(origin: string, ackTimeoutMs = 1500): Promise<boolean> {
    const normalizedOrigin = validateStudioOsOrigin(origin);
    const panel = this.panel;
    if (!panel || this.activeOrigin !== normalizedOrigin) {
      return false;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        const currentAck = this.pendingSignOutAck;
        if (currentAck?.panel === panel && currentAck.resolve === finish) {
          this.pendingSignOutAck = undefined;
        }
        resolve();
      };

      if (this.pendingSignOutAck) {
        this.pendingSignOutAck.resolve();
      }
      this.pendingSignOutAck = { panel, resolve: finish };
      timer = setTimeout(finish, ackTimeoutMs);

      void Promise.resolve(
        panel.webview.postMessage({
          __hostBridge: true,
          payload: { type: "studio-os:sign-out" },
        }),
      ).then(
        (posted) => {
          if (posted === false) {
            finish();
          }
        },
        () => {
          finish();
        },
      );
    });

    if (this.panel === panel) {
      this.panel?.dispose();
      this.clearPanelState();
    }
    return true;
  }

  private async sendEmbedInit(
    panel: vscode.WebviewPanel,
    origin: string,
    projectId: string,
  ): Promise<void> {
    const hostKind = detectHostKind(vscode.env.appName);
    const theme = mapColorThemeKind(vscode.window.activeColorTheme.kind);

    try {
      const session = await this.authManager.mintEmbedSession(
        origin,
        projectId,
        hostKind,
      );

      if (this.panel !== panel || this.activeOrigin !== origin || this.activeProjectId !== projectId) {
        return;
      }

      await panel.webview.postMessage({
        __hostBridge: true,
        payload: {
          type: "studio-os:embed-init",
          ...(session.ticket ? { ticket: session.ticket } : {}),
          theme,
          hostKind,
        },
      });
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        const choice = await vscode.window.showWarningMessage(
          "Sign in to Studio OS to authorize the embedded canvas.",
          "Sign In",
        );
        if (choice === "Sign In") {
          const signedIn = await this.onSignInRequested(origin);
          if (signedIn && this.panel === panel) {
            await this.sendEmbedInit(panel, origin, projectId);
          }
        }
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Studio OS Canvas: ${message}`);
    }
  }

  private clearPanelState(): void {
    const pendingAck = this.pendingSignOutAck;
    this.pendingSignOutAck = undefined;
    pendingAck?.resolve();
    for (const disposable of this.panelDisposables) {
      disposable.dispose();
    }
    this.panelDisposables = [];
    this.panel = undefined;
    this.activeOrigin = undefined;
    this.activeProjectId = undefined;
  }

  dispose(): void {
    this.themeSubscription.dispose();
    this.panel?.dispose();
    this.clearPanelState();
  }
}
