/** Both the project card and find_component open the owner's editor by database ID. */
export function editorPath(projectId: string, params: Record<string, string> = {}) {
  return "/cloud/editor?" + new URLSearchParams({ projectId, ...params });
}

export function projectAnchor(projectId: string) {
  return "project-" + encodeURIComponent(projectId);
}
