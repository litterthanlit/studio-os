export type WelcomeRepoSnapshot = {
  repoName: string;
  components: number;
  tokens: number;
  pages: number;
  screens?: number;
  routes: string[];
};

export type ClaudePanelWelcome = {
  text: string;
  asks: [string, string, string];
};

function plural(count: number, singular: string, pluralWord: string): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function normalizeRoute(route: string): string | null {
  const trimmed = route.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function isStaticRoute(route: string): boolean {
  return !route.includes("[") && !route.includes(":") && !route.includes("*");
}

function pickWelcomeRoutes(routes: string[]): [string, string] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of routes) {
    const normalized = normalizeRoute(raw);
    if (!normalized || !isStaticRoute(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
  }

  const staticNonRoot = unique.filter((r) => r !== "/");
  const nonHomeNonRoot = staticNonRoot.filter(
    (r) => r.toLowerCase() !== "/home" && r.toLowerCase() !== "/index",
  );

  const firstRoute = nonHomeNonRoot[0] ?? staticNonRoot[0] ?? unique[0] ?? "this screen";
  const remainingNonRoot = staticNonRoot.filter((r) => r !== firstRoute);
  const secondRoute =
    remainingNonRoot[0] ??
    unique.find((r) => r !== firstRoute) ??
    firstRoute;

  return [firstRoute, secondRoute];
}

export function buildWelcome(
  snapshot: WelcomeRepoSnapshot | null,
): ClaudePanelWelcome {
  if (!snapshot) {
    return {
      text: "What do you want to design? Select a frame or tell me what to change — I can edit layers, explore directions, and check taste rules right on this canvas.",
      asks: [
        "Redesign the hero section",
        "Do a dark-mode pass on this screen",
        "Explore 3 directions for the hero",
      ],
    };
  }

  const shortName = snapshot.repoName.includes("/")
    ? snapshot.repoName.split("/").pop() || snapshot.repoName
    : snapshot.repoName;

  const [firstRoute, secondRoute] = pickWelcomeRoutes(snapshot.routes);

  const summary = snapshot.screens !== undefined
    ? [
        `I found ${plural(snapshot.pages, "route", "routes")} and captured ${plural(snapshot.screens, "screen", "screens")}.`,
        snapshot.components && `Browse ${plural(snapshot.components, "indexed component", "indexed components")} in Sources.`,
        snapshot.tokens && `Explore ${plural(snapshot.tokens, "design variable", "design variables")} in Tokens.`,
      ].filter(Boolean).join(" ")
    : `I read ${plural(snapshot.components, "component", "components")}, ${plural(snapshot.tokens, "token", "tokens")} and ${plural(snapshot.pages, "page", "pages")}.`;
  return {
    text: `${shortName} is ready. ${summary}\n\nWhat do you want to work on?`,
    asks: [
      `Redesign ${firstRoute}`,
      `Do a dark-mode pass on ${secondRoute}`,
      "Explore 3 directions for the hero",
    ],
  };
}

const TOOL_LABELS: Record<string, string> = {
  get_workspace_context: "Loading project context",
  get_canvas: "Reading canvas",
  get_node: "Inspecting layers",
  get_code: "Reading code preview",
  get_design_brief: "Reading design brief",
  get_references: "Inspecting references",
  get_selection: "Checking selection",
  get_canvas_changes: "Checking recent edits",
  get_repo_index: "Indexing repo components",
  get_repo_file: "Reading repo file",
  get_screen_design: "Reading screen structure",
  get_render: "Inspecting render",
  patch_node: "Editing canvas",
  insert_node: "Adding element",
  delete_node: "Removing element",
  move_node: "Reordering layers",
  write_canvas: "Updating canvas",
  submit_design: "Creating screen design",
  import_html: "Importing HTML design",
  generate_screen: "Generating screen",
  get_run: "Waiting for generation",
  present_visual_options: "Adding visual directions",
  check_taste: "Checking taste rules",
  critique_design: "Reviewing design",
  review_implementation: "Verifying implementation",
  get_directions: "Reading directions",
  update_direction: "Updating direction",
  open_canvas: "Opening canvas view",
  create_project: "Creating project",
};

export function formatToolEventLabel(
  name: string,
  status: "start" | "done" | "error",
  activeItemLabel?: string | null,
): string {
  const base = TOOL_LABELS[name] ?? name.replace(/_/g, " ");
  const withTarget =
    activeItemLabel &&
    (name === "patch_node" ||
      name === "insert_node" ||
      name === "delete_node" ||
      name === "move_node")
      ? `Editing ${activeItemLabel}`
      : base;

  if (status === "start") return `${withTarget}…`;
  if (status === "error") return `${withTarget} (failed)`;
  return withTarget;
}
