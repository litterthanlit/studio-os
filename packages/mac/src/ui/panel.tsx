import { ChevronRight, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { NOTICE, BAR, PANEL, type AgentId, type AgentStep, type Asks, type Bridge, type Focus, type PanelTab, type Shown } from "../shared";
import { Activity, Button, IconButton } from "./bits";
import { useTerminal } from "./terminals";
import { AGENT_NAMES } from "./words";

const TABS: PanelTab[] = ["agent", "app"];
const STEP = 16;

function Handle({ height, above, rest, ask }: { height: number; above: number; rest: number; ask: Asks }) {
  const wanted = useRef<number | null>(null);
  /** How far below the edge it was taken hold of. */
  const hold = useRef(0);
  const frame = useRef(0);
  const max = () => Math.max(PANEL.min, Math.floor(window.innerHeight - above - rest));
  const clamp = (value: number) => Math.round(Math.min(max(), Math.max(PANEL.min, value)));
  const send = () => {
    frame.current = 0;
    if (wanted.current !== null) ask.panel({ height: wanted.current });
    wanted.current = null;
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    wanted.current = clamp(window.innerHeight - event.clientY + hold.current);
    frame.current ||= requestAnimationFrame(send);
  };
  const key = (event: KeyboardEvent) => {
    const to = { ArrowUp: height + STEP, ArrowDown: height - STEP, Home: PANEL.min, End: max() }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    ask.panel({ height: clamp(to) });
  };
  return (
    <div role="separator" aria-orientation="horizontal" aria-label="Panel height" tabIndex={0}
      aria-valuenow={height} aria-valuemin={PANEL.min} aria-valuemax={Math.max(height, max())}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        hold.current = height - (window.innerHeight - event.clientY);
      }}
      onPointerMove={move} onKeyDown={key}
      // Taller than it looks: it reaches into the empty part of the row below, under that row's buttons.
      className="group absolute inset-x-0 top-0 flex h-6 cursor-row-resize touch-none items-start justify-center pt-[3px] -outline-offset-2">
      <span aria-hidden="true" className="h-[3px] w-8 rounded-full bg-second group-hover:bg-ink group-focus-visible:bg-accent" />
    </div>
  );
}

function Choose({ found, looking, ask }: { found: AgentId[]; looking: boolean; ask: Asks }) {
  const none = !found.length;
  return (
    <div className="arrive m-auto w-[420px] max-w-full flex-none py-3">
      <h2 className="m-0 text-base leading-6 font-medium tracking-[-0.01em]">Who makes your ideas?</h2>
      {none && looking ? (
        <div role="status" className="mt-3 flex items-center gap-3 text-[13px] text-second"><Activity />Looking for your agents…</div>
      ) : none ? (
        <>
          <p className="mt-1 mb-0 text-[13px] text-pretty text-second">Studio works with the coding agent you already use. Install one, then look again.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {(Object.keys(AGENT_NAMES) as AgentId[]).map((agent) => <Button key={agent} onClick={() => ask.getAgent(agent)}>Get {AGENT_NAMES[agent]}</Button>)}
          </div>
          <div className="mt-4"><Button look="primary" onClick={() => ask.lookForAgents()}>Look again</Button></div>
        </>
      ) : found.length === 1 ? (
        <>
          <p className="mt-1 mb-0 text-[13px] text-pretty text-second">Studio starts it here, in your app’s folder, with your own account. You can see everything it does.</p>
          <div className="mt-4"><Button look="primary" onClick={() => ask.useAgent(found[0]!)}>Use {AGENT_NAMES[found[0]!]}</Button></div>
        </>
      ) : (
        <>
          <p className="mt-1 mb-0 text-[13px] text-pretty text-second">Studio starts it here, in your app’s folder, with your own account. You can see everything it does.</p>
          <ul className="mt-3 mb-0 list-none border-t border-line p-0">
            {found.map((agent) => (
              <li key={agent} className="border-b border-line py-0.5">
                <button type="button" onClick={() => ask.useAgent(agent)} className="flex h-9 w-full items-center justify-between rounded-small px-2 text-left font-medium hover:bg-hover">
                  {AGENT_NAMES[agent]}<ChevronRight size={16} aria-hidden="true" className="text-second" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Above({ agent, ask }: { agent: AgentStep; ask: Asks }) {
  if (agent.step !== "needs-you" && agent.step !== "stopped") return null;
  const name = AGENT_NAMES[agent.agent];
  return (
    <div className="arrive mx-2 mb-1 flex min-h-9 flex-none items-center gap-2 rounded-small bg-field py-1 pr-1 pl-2.5 text-[13px]">
      {agent.step === "needs-you" ? (
        <>
          <TriangleAlert size={14} aria-hidden="true" className="flex-none text-warning" />
          <p className="m-0 truncate font-medium">Answer below.</p>
        </>
      ) : (
        <>
          <p className="m-0 flex-1 truncate font-medium" title={`${name} stopped.`}>{name} stopped.</p>
          <Button look={agent.unfinished ? "primary" : "quiet"} className="!h-7 flex-none !rounded-small !px-3" onClick={() => ask.startAgent()}>Start again</Button>
        </>
      )}
    </div>
  );
}

export function Panel({ shown, studio, wanted, agentButton }: { shown: Shown; studio: Bridge; wanted: { focus: Focus } | null; agentButton: () => HTMLButtonElement | null }) {
  const { ask } = studio;
  const { agent, app, panel, setup } = shown;
  const notice = setup ? null : shown.notice;
  const tabs = useRef<Partial<Record<PanelTab, HTMLButtonElement | null>>>({});
  const names: Record<PanelTab, string> = { agent: "agent" in agent ? AGENT_NAMES[agent.agent] : "Agent", app: "App" };
  const leave = () => tabs.current[panel.tab]?.focus();
  const label = (tab: PanelTab) => `${names[tab]} terminal. Press Control Shift Tab to leave it.`;
  const terminals = { agent: useTerminal(studio, "agent", label("agent"), leave), app: useTerminal(studio, "app", label("app"), leave) };
  const hasTerminal = panel.tab === "app" || !(agent.step === "none" || agent.step === "choose");

  const section = useRef<HTMLElement>(null);

  // The terminal shortcut: into the drawer, or out of it when the keyboard is already there.
  useEffect(() => {
    if (!wanted || wanted.focus === "middle" || !panel.open) return;
    const drawer = section.current!;
    if (wanted.focus === "toggle" && drawer.contains(document.activeElement)) return ask.panel({ open: false });
    if (hasTerminal) terminals[panel.tab].focus();
    else (drawer.querySelector<HTMLElement>("[role=tabpanel]:not([hidden]) button") ?? tabs.current[panel.tab])?.focus();
    // Once for each time it is asked, whatever else has changed since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  // In the first run there is nothing else to do than answer, unless Studio asks for the address at the same time.
  const answering = setup?.step === "ready" && app.step !== "address" && agent.step === "needs-you" && panel.open && panel.tab === "agent";
  useEffect(() => {
    if (answering) terminals.agent.focus();
    // Once, when it starts to ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answering]);

  const arrows = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const other = panel.tab === "agent" ? "app" : "agent";
    ask.panel({ tab: other });
    tabs.current[other]?.focus();
  };
  const close = () => { ask.panel({ open: false }); agentButton()?.focus(); };

  return (
    <section ref={section} id="panel" aria-label="Terminal panel" hidden={!panel.open} style={{ height: panel.height }}
      className="group/panel relative flex flex-none flex-col border-t border-line bg-surface [&[hidden]]:hidden">
      <Handle height={panel.height} above={BAR + (notice ? NOTICE : 0)} rest={PANEL.rest / shown.zoom} ask={ask} />
      <div className="mt-2 flex h-8 flex-none items-center gap-2 pr-2 pb-1 pl-2">
        <div role="tablist" aria-label="Terminals" className="relative flex gap-0.5" onKeyDown={arrows}>
          {TABS.map((tab) => (
            <button key={tab} ref={(element) => { tabs.current[tab] = element; }} type="button" role="tab" id={`tab-${tab}`} aria-controls={`view-${tab}`}
              aria-selected={panel.tab === tab} tabIndex={panel.tab === tab ? 0 : -1} onClick={() => ask.panel({ tab })}
              className={`h-7 rounded-small px-2.5 text-[13px] ${panel.tab === tab ? "bg-field font-medium text-ink" : "text-second hover:text-ink"}`}>
              {names[tab]}
            </button>
          ))}
        </div>
        <p aria-hidden="true" title="Control Shift Tab leaves the terminal" className={`relative m-0 ml-auto hidden truncate text-xs text-second ${hasTerminal ? "group-has-[textarea:focus]/panel:block" : ""}`}>Control Shift Tab leaves the terminal</p>
        <IconButton label="Close panel" onClick={close} className={`relative ml-auto ${hasTerminal ? "group-has-[textarea:focus]/panel:ml-0" : ""}`}><X size={14} aria-hidden="true" /></IconButton>
      </div>
      {TABS.map((tab) => (
        <div key={tab} role="tabpanel" id={`view-${tab}`} aria-labelledby={`tab-${tab}`} hidden={panel.tab !== tab} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
          {tab === "agent" && <Above agent={agent} ask={ask} />}
          {tab === "agent" && agent.step === "choose" && <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6"><Choose found={agent.found} looking={agent.looking} ask={ask} /></div>}
          {tab === "agent" && agent.step === "none" && <p className="m-auto px-6 text-[13px] text-second">Your agent starts when you ask for ideas.</p>}
          <div className={`term-view min-h-0 flex-1 overflow-hidden pt-1 pb-2 pl-3 focus-within:shadow-[inset_0_1px_0_var(--accent)] ${tab === "agent" && (agent.step === "none" || agent.step === "choose") ? "hidden" : ""}`}>
            <div ref={terminals[tab].home} className="h-full" />
          </div>
        </div>
      ))}
    </section>
  );
}
