import * as vscode from "vscode";
import { AuthRequiredError, type StudioOsAuthManager } from "./auth";
import {
  DEFAULT_STUDIO_OS_ORIGIN,
  pickTargetWorkspaceFolder,
  validateStudioOsOrigin,
  writeStudioOsConfigFile,
  type WorkspaceFolderLike,
} from "./workspace-config";

export type StudioOsProjectSummary = {
  id: string;
  name: string;
  slug?: string;
  brief?: string | null;
  updatedAt?: number;
};

export async function fetchUserProjects(
  rawOrigin: string,
  authManager: StudioOsAuthManager,
  fetchImpl: typeof fetch = fetch,
): Promise<StudioOsProjectSummary[]> {
  const origin = validateStudioOsOrigin(rawOrigin);
  let token = await authManager.getValidAccessToken(origin);
  if (!token) {
    throw new AuthRequiredError();
  }

  const callProjects = (bearer: string) =>
    fetchImpl(`${origin}/api/agent/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });

  let res = await callProjects(token);
  if (res.status === 401) {
    const refreshed = await authManager.forceRefreshAccessToken(origin);
    if (!refreshed) {
      throw new AuthRequiredError("Your Studio OS session expired. Please sign in again.");
    }
    token = refreshed;
    res = await callProjects(token);
  }

  if (res.status === 401) {
    throw new AuthRequiredError("Your Studio OS session is no longer valid. Please sign in again.");
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as { error?: string };
      if (typeof errJson.error === "string") detail = `: ${errJson.error}`;
    } catch {
      // ignore parse failure
    }
    throw new Error(`Could not load Studio OS projects (${res.status})${detail}`);
  }

  const data = (await res.json()) as { projects?: unknown };
  if (!Array.isArray(data.projects)) {
    return [];
  }

  return data.projects
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null && typeof (item as { id?: unknown }).id === "string",
    )
    .map((item) => ({
      id: String(item.id),
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : String(item.id),
      ...(typeof item.slug === "string" ? { slug: item.slug } : {}),
      ...(item.brief === null || typeof item.brief === "string" ? { brief: item.brief } : {}),
      ...(typeof item.updatedAt === "number" ? { updatedAt: item.updatedAt } : {}),
    }));
}

export function workspaceFoldersToLike(
  folders: readonly vscode.WorkspaceFolder[] | undefined,
): WorkspaceFolderLike[] {
  return (folders ?? []).map((folder) => ({
    name: folder.name,
    fsPath: folder.uri.fsPath,
  }));
}

export async function pickWorkspaceFolderInIde(
  folders: readonly WorkspaceFolderLike[],
  placeHolder: string,
): Promise<WorkspaceFolderLike | undefined> {
  return pickTargetWorkspaceFolder(folders, async (candidates) => {
    const picked = await vscode.window.showQuickPick(
      candidates.map((folder) => ({
        label: folder.name,
        description: folder.fsPath,
        folder,
      })),
      { placeHolder, ignoreFocusOut: true },
    );
    return picked?.folder;
  });
}

export async function promptProjectPicker(options: {
  origin: string;
  authManager: StudioOsAuthManager;
  mode: "bind" | "open-or-bind";
  onProjectResolved?: (project: StudioOsProjectSummary) => void;
}): Promise<{ project: StudioOsProjectSummary; configPath?: string } | undefined> {
  const origin = validateStudioOsOrigin(options.origin);

  const projects = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: "Studio OS: Loading projects...",
    },
    () => fetchUserProjects(origin, options.authManager),
  );

  if (projects.length === 0) {
    const action = await vscode.window.showInformationMessage(
      "No Studio OS projects were found for this account.",
      "Open Studio OS",
    );
    if (action === "Open Studio OS") {
      await vscode.env.openExternal(vscode.Uri.parse(origin, true));
    }
    return undefined;
  }

  const picked = await vscode.window.showQuickPick(
    projects.map((project) => ({
      label: project.name,
      description: project.slug ? `/${project.slug}` : project.id,
      detail: project.brief ?? `Project ID: ${project.id}`,
      project,
    })),
    {
      title: "Studio OS Projects",
      placeHolder:
        options.mode === "bind"
          ? "Select a Studio OS project to bind to this workspace"
          : "Select a Studio OS project to open",
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
    },
  );

  if (!picked) return undefined;
  options.onProjectResolved?.(picked.project);

  const folders = workspaceFoldersToLike(vscode.workspace.workspaceFolders);
  if (folders.length === 0) {
    if (options.mode === "bind") {
      void vscode.window.showWarningMessage(
        "Open a workspace folder first to save .studio-os.json.",
      );
    }
    return { project: picked.project };
  }

  let shouldWrite = options.mode === "bind";
  if (options.mode === "open-or-bind") {
    const choice = await vscode.window.showInformationMessage(
      `Bind "${picked.project.name}" to .studio-os.json in this workspace?`,
      "Save .studio-os.json",
      "Open Without Saving",
    );
    if (!choice) return undefined;
    shouldWrite = choice === "Save .studio-os.json";
  }

  if (!shouldWrite) {
    return { project: picked.project };
  }

  const targetFolder = await pickWorkspaceFolderInIde(
    folders,
    "Select workspace folder for .studio-os.json",
  );
  if (!targetFolder) return undefined;

  const configPayload =
    origin !== DEFAULT_STUDIO_OS_ORIGIN
      ? { projectId: picked.project.id, origin }
      : { projectId: picked.project.id };

  const configPath = await writeStudioOsConfigFile(targetFolder.fsPath, configPayload);
  void vscode.window.showInformationMessage(
    `Bound workspace "${targetFolder.name}" to ${picked.project.name} (.studio-os.json).`,
  );

  return { project: picked.project, configPath };
}
