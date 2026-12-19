import type { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import {
  preparationDelay,
  preparationPhase,
  preparationPhases,
} from "../../../lib/components/component-preparation-client";
import { extractPayloadRecord, isEditorUrl } from "./types";

type Data = Record<string, unknown>;
type Bridge = Pick<App, "callServerTool">;

export type ComponentTarget = {
  projectId: string;
  decisionId: string;
  name: string;
  resumeUrl: string;
  revision?: number;
};

function record(value: unknown): value is Data {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function meta(value: unknown): Data {
  return record(value) && record(value._meta) ? value._meta : {};
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

// The resource server sets this value independently of tool output.
export function studioOrigin(): string {
  const value = document.querySelector<HTMLMetaElement>('meta[name="studio-os-origin"]')?.content;
  return isEditorUrl(value) && new URL(value).origin === value ? value : "";
}

export function isComponentResult(result: unknown): boolean {
  const { data } = extractPayloadRecord(result);
  return data.code === "COMPONENT_PREPARING" || data.code === "COMPONENT_PREPARATION_BLOCKED" ||
    data.decisionId != null || data.decision != null || meta(result).componentRequest != null ||
    (record(data.summary) && data.summary.decisionId != null);
}

// A tool result alone suffices on replay. If the host also supplied the
// user's selectors, a later result must agree with those selectors.
export function matchesComponentInput(result: unknown, input: Data): boolean {
  const { data } = extractPayloadRecord(result);
  const target = data.code === "COMPONENT_PREPARING" ? meta(result).componentRequest : data.decision;
  if (!record(target)) return false;
  return ["projectId", "decisionId", "modulePath", "exportName", "componentId", "exampleId", "baseSha"]
    .every(key => input[key] === undefined || (key === "baseSha" && input[key] === "HEAD") ||
      input[key] === target[key]);
}

function requestFromMeta(result: unknown, projectId: string): Data | null {
  const source = meta(result).componentRequest;
  if (!record(source) || source.projectId !== projectId) return null;
  const args: Data = { projectId };
  // Never replay inventory or retryPreparation, even if an older host returns them.
  for (const key of ["decisionId", "modulePath", "exportName", "repoKey", "baseSha", "packageRoot",
    "componentId", "exampleId", "host", "intent"]) {
    if (source[key] === undefined) continue;
    if (typeof source[key] !== "string") return null;
    args[key] = source[key];
  }
  if (source.context !== undefined) {
    if (!record(source.context) || !Object.values(source.context).every(v => typeof v === "string")) return null;
    args.context = source.context;
  }
  if (args.decisionId !== undefined && !id(args.decisionId)) return null;
  if (!args.decisionId && (!args.modulePath || !args.exportName)) return null;
  return args;
}

function targetFromResult(data: Data, origin: string, request: Data | null): ComponentTarget | null {
  const { projectId, decisionId, decision, resumeUrl, canvasUrl } = data;
  if (data.ok !== true || !id(projectId) || !id(decisionId) || !record(decision) ||
    decision.projectId !== projectId || decision.decisionId !== decisionId) return null;
  if (request) {
    for (const key of ["decisionId", "projectId", "modulePath", "exportName", "baseSha", "componentId", "exampleId"]) {
      if (request[key] !== undefined && request[key] !== decision[key]) return null;
    }
  }
  const exact = `${origin}/projects/${projectId}?decision=${decisionId}`;
  if (!isEditorUrl(resumeUrl) || resumeUrl !== exact || (canvasUrl !== undefined && canvasUrl !== exact)) return null;
  return {
    projectId, decisionId, resumeUrl,
    ...(revision(decision.revision) ? { revision: decision.revision } : {}),
    name: typeof decision.exportName === "string" && decision.exportName ? decision.exportName : "Component",
  };
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function resolveComponent(
  initial: unknown,
  origin: string,
  app: Bridge | null,
  signal: AbortSignal,
  onProgress: (note: string) => void,
): Promise<ComponentTarget | null> {
  let result = initial;
  let request: Data | null = null;
  for (let poll = 0; ; poll++) {
    signal.throwIfAborted();
    const { data } = extractPayloadRecord(result);
    if ((record(result) && result.isError) || !id(data.projectId)) return null;
    if (data.code !== "COMPONENT_PREPARING") return targetFromResult(data, origin, request);
    if (!app || poll >= 24) return null;
    request ??= requestFromMeta(initial, data.projectId);
    if (!request || data.projectId !== request.projectId ||
      (data.baseSha !== undefined && data.baseSha !== request.baseSha)) return null;
    const phase = preparationPhase(data.phase);
    onProgress(phase ? preparationPhases[phase] : "Preparing the component…");
    await wait(preparationDelay(data.retryAfterMs, poll), signal);
    signal.throwIfAborted();
    result = await app.callServerTool({ name: "open_component", arguments: request }, { signal });
  }
}

/** Tickets travel only in widget metadata and only to a validated Studio frame. */
export function parseEmbedTicket(
  result: unknown, origin: string, projectId: string, decisionId?: string,
) {
  if (!record(result) || result.isError || !origin) return null;
  const { data } = extractPayloadRecord(result);
  if (!isEditorUrl(data.embedUrl)) return null;
  const url = new URL(data.embedUrl);
  if (data.projectId !== projectId) return null;
  const project = data.projectSlug ?? projectId;
  const params = url.searchParams;
  if (url.origin !== origin || url.pathname !== "/embed/canvas" || url.hash ||
    params.has("ticket") || !id(project) || params.getAll("project").length !== 1 ||
    params.get("project") !== project || params.get("host") !== "mcp-app") return null;
  if (decisionId) {
    if (data.decisionId !== decisionId ||
      params.getAll("decision").length !== 1 || params.get("decision") !== decisionId ||
      params.getAll("host").length !== 1 ||
      [...params.keys()].some(key => !["project", "host", "decision"].includes(key))) return null;
  } else if (params.has("decision") || data.decisionId != null) return null;
  const ticket = meta(result).ticket;
  if (typeof data.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
  const secret = typeof ticket === "string" ? ticket.trim() : "";
  if (!secret && data.devBypass !== true) return null;
  return { embedUrl: url.href, project, ticket: secret };
}

// Only this fixed, minimal pointer crosses into the conversation. The model
// must re-read the authenticated decision before using its controls or values.
export function trackDecision(
  app: Pick<App, "getHostCapabilities" | "updateModelContext">,
  target: ComponentTarget,
) {
  const { projectId, decisionId } = target;
  let latest = target.revision;
  const publish = () => {
    if (!app.getHostCapabilities()?.updateModelContext) return;
    const text = `Studio OS projectId=${projectId} decisionId=${decisionId}` +
      (latest === undefined ? "" : ` revision=${latest}`) +
      ". Call open_component with these IDs to refresh the decision before editing.";
    void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
  };
  publish();
  return (message: unknown) => {
    if (!record(message) || message.type !== "studio-os:component-saved" ||
      message.projectId !== projectId || message.decisionId !== decisionId ||
      !revision(message.revision) || message.revision <= (latest ?? -1)) return;
    latest = message.revision;
    publish();
  };
}
