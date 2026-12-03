import * as vscode from "vscode";
import { AuthRequiredError, StudioOsAuthManager } from "./auth";
import { CanvasPanelManager } from "./canvas-panel";
import { promptProjectPicker, workspaceFoldersToLike } from "./project-picker";
import {
  DEFAULT_STUDIO_OS_ORIGIN,
  STUDIO_OS_CONFIG_FILENAME,
  resolveWorkspaceStudioOsConfig,
  validateStudioOsOrigin,
  type DiscoveredWorkspaceConfig,
} from "./workspace-config";

const PROJECT_NAME_CACHE_KEY = "studioOs.projectNames";

function getConfiguredOrigin(): string {
  const raw = vscode.workspace
    .getConfiguration("studioOs")
    .get<string>("origin", DEFAULT_STUDIO_OS_ORIGIN);
  return validateStudioOsOrigin(raw || DEFAULT_STUDIO_OS_ORIGIN);
}

export function activate(context: vscode.ExtensionContext): void {
  const authManager = new StudioOsAuthManager({
    secrets: context.secrets,
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
  });

  const projectNameCache = new Map<string, string>(
    Object.entries(context.globalState.get<Record<string, string>>(PROJECT_NAME_CACHE_KEY) ?? {}),
  );

  const rememberProjectName = async (projectId: string, name: string): Promise<void> => {
    projectNameCache.set(projectId, name);
    await context.globalState.update(
      PROJECT_NAME_CACHE_KEY,
      Object.fromEntries(projectNameCache.entries()),
    );
  };

  const runSignIn = async (originOverride?: string): Promise<boolean> => {
    let origin: string;
    try {
      origin = originOverride ? validateStudioOsOrigin(originOverride) : getConfiguredOrigin();
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Studio OS: Waiting for browser sign-in (${origin})...`,
          cancellable: false,
        },
        () => authManager.signIn(origin),
      );
      void vscode.window.showInformationMessage(`Signed in to Studio OS (${origin}).`);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Studio OS Sign In failed: ${message}`);
      return false;
    }
  };

  const ensureSignedIn = async (origin: string): Promise<boolean> => {
    const existing = await authManager.getValidAccessToken(origin);
    if (existing) return true;
    const choice = await vscode.window.showInformationMessage(
      `Sign in to Studio OS (${origin}) to continue.`,
      "Sign In",
    );
    if (choice !== "Sign In") return false;
    return runSignIn(origin);
  };

  const panelManager = new CanvasPanelManager(authManager, runSignIn);

  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBar.command = "studioOs.openCanvas";
  statusBar.name = "Studio OS Canvas";

  const refreshStatusBar = async (): Promise<void> => {
    const folders = workspaceFoldersToLike(vscode.workspace.workspaceFolders);
    const resolved = await resolveWorkspaceStudioOsConfig(folders);
    if (resolved.status === "found") {
      const label =
        projectNameCache.get(resolved.entry.config.projectId) ??
        resolved.entry.config.projectId;
      statusBar.text = `Studio OS · ${label}`;
      statusBar.tooltip = `Open Studio OS canvas (${resolved.entry.folder.name})`;
    } else if (resolved.status === "invalid") {
      statusBar.text = "Studio OS · Config Error";
      statusBar.tooltip = resolved.error;
    } else {
      statusBar.text = "Studio OS: Open Canvas";
      statusBar.tooltip = "Open or bind a Studio OS canvas";
    }
    statusBar.show();
  };

  const resolveMultiRootConfig = async (
    entries: readonly Required<Pick<DiscoveredWorkspaceConfig, "folder" | "configPath" | "config">>[],
  ) => {
    const picked = await vscode.window.showQuickPick(
      entries.map((entry) => ({
        label: entry.folder.name,
        description: projectNameCache.get(entry.config.projectId) ?? entry.config.projectId,
        detail: entry.configPath,
        entry,
      })),
      {
        title: "Studio OS Workspace",
        placeHolder: "Multiple .studio-os.json bindings found — pick one to open",
        ignoreFocusOut: true,
      },
    );
    return picked?.entry;
  };

  const openCanvasCmd = vscode.commands.registerCommand("studioOs.openCanvas", async () => {
    let defaultOrigin: string;
    try {
      defaultOrigin = getConfiguredOrigin();
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const folders = workspaceFoldersToLike(vscode.workspace.workspaceFolders);
    const resolved = await resolveWorkspaceStudioOsConfig(folders, resolveMultiRootConfig);

    if (resolved.status === "cancelled") {
      return;
    }

    if (resolved.status === "invalid") {
      void vscode.window.showErrorMessage(resolved.error);
      return;
    }

    if (resolved.status === "found") {
      const origin = resolved.entry.config.origin ?? defaultOrigin;
      const signedIn = await ensureSignedIn(origin);
      if (!signedIn) return;

      const projectId = resolved.entry.config.projectId;
      await panelManager.open({
        origin,
        projectId,
        projectLabel: projectNameCache.get(projectId) ?? resolved.entry.folder.name,
      });
      return;
    }

    const signedIn = await ensureSignedIn(defaultOrigin);
    if (!signedIn) return;

    try {
      const picked = await promptProjectPicker({
        origin: defaultOrigin,
        authManager,
        mode: "open-or-bind",
        onProjectResolved: (project) => {
          void rememberProjectName(project.id, project.name);
        },
      });
      if (!picked) return;

      await refreshStatusBar();
      await panelManager.open({
        origin: defaultOrigin,
        projectId: picked.project.id,
        projectLabel: picked.project.name,
      });
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        if (await runSignIn(defaultOrigin)) {
          await vscode.commands.executeCommand("studioOs.openCanvas");
        }
        return;
      }
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
    }
  });

  const bindProjectCmd = vscode.commands.registerCommand("studioOs.bindProject", async () => {
    let origin: string;
    try {
      origin = getConfiguredOrigin();
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const signedIn = await ensureSignedIn(origin);
    if (!signedIn) return;

    try {
      const picked = await promptProjectPicker({
        origin,
        authManager,
        mode: "bind",
        onProjectResolved: (project) => {
          void rememberProjectName(project.id, project.name);
        },
      });
      if (!picked) return;
      await refreshStatusBar();
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        if (await runSignIn(origin)) {
          await vscode.commands.executeCommand("studioOs.bindProject");
        }
        return;
      }
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
    }
  });

  const signInCmd = vscode.commands.registerCommand("studioOs.signIn", async () => {
    await runSignIn();
  });

  const signOutCmd = vscode.commands.registerCommand("studioOs.signOut", async () => {
    let origin: string;
    try {
      origin = getConfiguredOrigin();
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const [closedPanel, cleared] = await Promise.all([
      panelManager.signOutAndClose(origin),
      authManager.signOut(origin),
    ]);
    void vscode.window.showInformationMessage(
      cleared || closedPanel
        ? `Signed out of Studio OS (${origin}).`
        : `No active Studio OS session for ${origin}.`,
    );
  });

  const configWatcher = vscode.workspace.createFileSystemWatcher(
    `**/${STUDIO_OS_CONFIG_FILENAME}`,
  );

  context.subscriptions.push(
    panelManager,
    statusBar,
    openCanvasCmd,
    bindProjectCmd,
    signInCmd,
    signOutCmd,
    configWatcher,
    configWatcher.onDidCreate(() => void refreshStatusBar()),
    configWatcher.onDidChange(() => void refreshStatusBar()),
    configWatcher.onDidDelete(() => void refreshStatusBar()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void refreshStatusBar()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("studioOs.origin")) {
        void refreshStatusBar();
      }
    }),
  );

  void refreshStatusBar();
}

export function deactivate(): void {}
