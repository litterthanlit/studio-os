import { RotateCw } from "lucide-react";
import type { Ref } from "react";
import { BAR, type AgentStep, type Asks, type Shown } from "../shared";
import { IconButton } from "./bits";
import { AGENT_NAMES, shortAddress } from "./words";

/** The port is what tells two local apps apart, so it is never cut. */
function Address({ url }: { url: string }) {
  const { host, hostname, port } = new URL(url);
  const short = shortAddress(url);
  return (
    <span title={short} className="flex min-w-0 text-second">
      <span className="truncate">{hostname}</span>
      {port && <span className="flex-none">:{port}</span>}
      <span className="min-w-0 shrink-[1000] truncate">{short.slice(host.length)}</span>
    </span>
  );
}

const DOTS = {
  choose: "bg-accent",
  ready: "bg-second",
  working: "bg-accent pulse",
  "needs-you": "bg-warning",
  stopped: "border-[1.5px] border-second",
};

const agentWord = (agent: Exclude<AgentStep, { step: "none" }>) => {
  if (agent.step === "choose") return "Choose agent";
  if (agent.step === "ready") return AGENT_NAMES[agent.agent];
  if (agent.step === "working" && agent.starting) return `Starting ${AGENT_NAMES[agent.agent]}`;
  return { working: "Working", "needs-you": "Needs you", stopped: "Stopped" }[agent.step];
};

export function Bar({ shown, ask, agentButton }: { shown: Shown; ask: Asks; agentButton: Ref<HTMLButtonElement> }) {
  const { app, agent, panel, place, inset } = shown;
  const showingAgent = panel.open && panel.tab === "agent";
  return (
    <header className="drag grid flex-none grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] items-center gap-3 border-b border-line bg-surface pr-2 text-[13px]" style={{ height: BAR }}>
      <div className="flex min-w-0 items-baseline gap-2" style={{ paddingLeft: Math.max(inset, 12) }}>
        {app.step !== "none" && <span title={app.name} className="min-w-0 shrink-[1000] truncate font-medium">{app.name}</span>}
        {app.step === "open" && <Address url={app.url} />}
      </div>
      <div role="group" aria-label="View" className="no-drag flex rounded-[8px] bg-field p-0.5">
        {(["app", "canvas"] as const).map((each) => (
          <button key={each} type="button" aria-pressed={place === each} onClick={() => ask.goTo(each)}
            className={`h-6 w-16 rounded-small ${place === each ? "bg-raised font-medium text-ink shadow-row" : "text-second hover:text-ink"}`}>
            {each === "app" ? "App" : "Canvas"}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 items-center justify-end gap-1">
        {app.step === "open" && place === "app" && <IconButton label="Reload" onClick={() => ask.reload()}><RotateCw size={14} aria-hidden="true" /></IconButton>}
        {agent.step !== "none" && (
          <button ref={agentButton} type="button" aria-expanded={showingAgent} aria-controls="panel"
            onClick={() => ask.panel(showingAgent ? { open: false } : { open: true, tab: "agent" })}
            className={`no-drag flex h-7 items-center gap-2 rounded-small px-2.5 font-medium hover:bg-hover ${showingAgent ? "bg-hover" : ""} ${agent.step === "needs-you" ? "text-warning" : "text-ink"}`}>
            <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${DOTS[agent.step]}`} />
            {((agent.step === "working" && !agent.starting) || agent.step === "needs-you" || agent.step === "stopped") && <span className="sr-only">{AGENT_NAMES[agent.agent]}: </span>}
            {agent.step === "choose" && showingAgent ? "Agent" : agentWord(agent)}
          </button>
        )}
      </div>
    </header>
  );
}
