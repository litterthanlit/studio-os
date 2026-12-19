import { parseCanvasDeepLink } from "@/lib/agent/canvas-url";
import { isEmbedHostKind } from "@/lib/embed/embed-bridge";
import { EmbedCanvasShell } from "./EmbedCanvasShell";

export const metadata = {
  title: "Canvas — Studio OS",
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function EmbedCanvasPage({
  searchParams,
}: {
  searchParams: Promise<{
    project?: string | string[];
    item?: string | string[];
    node?: string | string[];
    direction?: string | string[];
    decision?: string | string[];
    host?: string | string[];
    theme?: string | string[];
  }>;
}) {
  const params = await Promise.resolve(searchParams);
  const rawProject = firstParam(params.project)?.trim();

  if (!rawProject) {
    const rawTheme = firstParam(params.theme);
    const themeAttr = rawTheme === "light" || rawTheme === "dark" ? rawTheme : undefined;
    return (
      <div
        data-theme={themeAttr}
        className="editor-shell flex h-full w-full items-center justify-center bg-[var(--canvas-workspace)] px-6 text-[var(--text-primary)]"
      >
        <div className="w-full max-w-[360px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-5">
          <div className="mb-2 flex items-center gap-2">
            <span className="inline-block size-2 rounded-full bg-[#4B57DB]" aria-hidden="true" />
            <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
              Studio OS Embed
            </span>
          </div>
          <h1 className="text-[15px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
            No project selected
          </h1>
          <p className="mt-1.5 text-[12.5px] leading-[1.45] text-[var(--text-muted)]">
            Pass a valid <code className="font-mono text-[11.5px]">project</code> query parameter to
            open the embedded canvas.
          </p>
        </div>
      </div>
    );
  }

  const query = new URLSearchParams();
  const rawItem = firstParam(params.item);
  const rawNode = firstParam(params.node);
  const rawDirection = firstParam(params.direction);
  const initialDecisionId = firstParam(params.decision)?.trim() || null;
  if (rawItem) query.set("item", rawItem);
  if (rawNode) query.set("node", rawNode);
  if (rawDirection) query.set("direction", rawDirection);

  const {
    itemId: initialFocusItemId,
    nodeId: initialFocusNodeId,
    directionId: initialFocusDirectionId,
  } = parseCanvasDeepLink(query);

  const rawHost = firstParam(params.host)?.trim();
  const initialHost = isEmbedHostKind(rawHost) ? rawHost : rawHost || "vscode";

  const rawTheme = firstParam(params.theme);
  const initialTheme = rawTheme === "light" || rawTheme === "dark" ? rawTheme : null;

  const devAuthBypass =
    process.env.NODE_ENV !== "production" && process.env.STUDIO_OS_DEV_AUTH_BYPASS !== "false";

  return (
    <EmbedCanvasShell
      key={JSON.stringify([rawProject, initialDecisionId])}
      projectId={rawProject}
      initialFocusItemId={initialFocusItemId}
      initialFocusNodeId={initialFocusNodeId}
      initialFocusDirectionId={initialFocusDirectionId}
      initialDecisionId={initialDecisionId}
      initialHost={initialHost}
      initialTheme={initialTheme}
      devAuthBypass={devAuthBypass}
    />
  );
}
