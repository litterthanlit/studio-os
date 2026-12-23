import { ArrowUpRight, Check, ChevronLeft } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { BAR, type AgentId, type AgentStep, type AppStep, type Asks, type Found, type Setup, type Shown } from "../shared";
import { Button, Framed, IconButton, Path } from "./bits";
import { Actions, Address, Failed, Text, Title } from "./steps";
import { AGENT_NAMES } from "./words";

type Of<S extends Setup["step"]> = Extract<Setup, { step: S }>;
/** A step that has something on it. */
type Live = Exclude<Setup, { step: "done" }>;
type Scene = { setup: Live; app: AppStep; agent: AgentStep };

const ORDER: Record<Live["step"], number> = { hello: 0, app: 1, agent: 2, ready: 3 };
/** How strong the light behind each step is. */
const LIGHT: Record<Setup["step"], number> = { hello: 1, app: 0.5, agent: 0.5, ready: 0.4, done: 0 };
const EVERY_AGENT = Object.keys(AGENT_NAMES) as AgentId[];

const appName = (app: AppStep) => (app.step === "none" ? "your app" : app.name);
const noApps = (setup: Of<"app">) => !setup.apps.length && !setup.looking;

function titleOf(setup: Live, app: AppStep) {
  if (setup.step === "hello") return "Hello.";
  if (setup.step === "app") return noApps(setup) ? "Choose your app’s folder" : "Which app are you working on?";
  if (setup.step === "agent") return "Who makes your ideas?";
  if (app.step === "address") return `Where does ${app.name} run?`;
  return app.step === "problem" ? app.title : `Getting ${appName(app)} ready`;
}

/** What to say aloud during the first run. The greeting is read with its button, which has the focus. */
export function setupSays(setup: Setup, app: AppStep, agent: string) {
  if (setup.step === "done" || setup.step === "hello") return [];
  if (setup.step !== "ready") return [titleOf(setup, app)];
  const installing = app.step === "starting" && app.installing ? "Installing what it needs. This can take a few minutes." : "";
  return [titleOf(setup, app), installing, agent];
}

/** The step showing, and the one still leaving. */
function useScenes(live: Scene | null) {
  const [held, setHeld] = useState<{ now: Scene | null; gone: Scene | null; back: boolean }>({ now: live, gone: null, back: false });
  const { now, gone } = held;
  if (live && (!now || live.setup !== now.setup || live.app !== now.app || live.agent !== now.agent)) {
    const moved = now && now.setup.step !== live.setup.step;
    setHeld({ now: live, gone: moved ? now : gone, back: moved ? ORDER[live.setup.step] < ORDER[now.setup.step] : held.back });
  }
  const leaving = gone?.setup.step;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setHeld((held) => ({ ...held, gone: null })), 200);
    return () => clearTimeout(timer);
  }, [leaving]);
  return held;
}

/** Each step starts on its likely answer, and follows it if it arrives later, unless the person has moved on. */
function useStartingPoint(live: boolean, quietly: () => boolean) {
  const scene = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!live) return;
    const target = scene.current!.querySelector<HTMLElement>("[data-first]");
    const before = last.current;
    if (!target || target === before) return;
    last.current = target;
    const at = document.activeElement;
    if (!before || !at || at === document.body || at === before) target.focus({ focusVisible: !quietly() } as FocusOptions);
  });
  return scene;
}

type Choice<T> = { value: T; name: string; detail?: ReactNode };

const ROW = "relative flex h-11 items-center gap-4 rounded-panel border px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent";

/** The list fades only at an edge that has more beyond it. */
function markEdges(list: HTMLElement) {
  list.style.setProperty("--above", list.scrollTop > 1 ? "28px" : "0px");
  list.style.setProperty("--below", list.scrollTop + list.clientHeight < list.scrollHeight - 1 ? "28px" : "0px");
}

function Choices<T extends string>({ labelledBy, choices, chosen, onChoose }: { labelledBy: string; choices: Choice<T>[]; chosen: string | null; onChoose: (value: T) => void }) {
  const group = useId();
  const many = choices.length > 5;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (many) markEdges(list.current!); });
  return (
    <fieldset aria-labelledby={labelledBy} className="m-0 mt-7 min-w-0 border-0 p-0">
      {/* Five rows and part of the next, so it is plain that there are more. */}
      <div ref={list} onScroll={many ? (event) => markEdges(event.currentTarget) : undefined}
        className={`flex flex-col gap-1 ${many ? "soft-edges max-h-[262px] overflow-y-auto" : ""}`}>
        {choices.map(({ value, name, detail }) => {
          const checked = value === chosen;
          return (
            <label key={value} data-chosen={checked} className={`fades-in flex-none cursor-pointer ${ROW} ${checked ? "border-edge bg-surface shadow-row" : "border-transparent hover:bg-hover"}`}>
              <input type="radio" name={group} value={value} checked={checked} onChange={() => onChoose(value)} data-first={checked ? true : undefined} className="sr-only" />
              <span className="max-w-[55%] flex-none truncate font-medium" title={name}>{name}</span>
              <span className="flex min-w-0 flex-1 justify-end text-second">{detail}</span>
              <Check size={16} strokeWidth={2.25} aria-hidden="true" className={`flex-none text-accent ${checked ? "" : "invisible"}`} />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const Dot = ({ className }: { className: string }) => <span className={`size-[7px] rounded-full ${className}`} />;

const Looking = ({ children }: { children: ReactNode }) => (
  <div role="status" className="mt-7 flex h-11 items-center gap-3 px-3 text-[13px] text-second">
    <span aria-hidden="true" className="grid size-4 place-items-center"><Dot className="pulse bg-accent" /></span>
    {children}
  </div>
);

const submits = (act: () => void) => (event: FormEvent) => { event.preventDefault(); act(); };

const Continue = () => <Button look="primary" type="submit">Continue</Button>;

function Back({ ask }: { ask: Asks }) {
  return <div className="mb-3 -ml-1.5 flex h-7"><IconButton label="Back" onClick={() => ask.back()}><ChevronLeft size={18} aria-hidden="true" /></IconButton></div>;
}

function Hello({ ask }: { ask: Asks }) {
  const title = useId();
  const line = useId();
  return (
    <>
      <h1 id={title} className="m-0 text-[72px] leading-[76px] font-medium tracking-[-0.045em]">Hello.</h1>
      <p id={line} className="mt-3 mb-0 text-[15px] leading-6 text-second">Let’s get you working.</p>
      <div className="mt-10"><Button look="primary" data-first aria-describedby={`${title} ${line}`} onClick={() => ask.begin()}>Continue</Button></div>
    </>
  );
}

function WhatRuns({ app }: { app: Found }) {
  return (
    <p className="mt-5 mb-0 px-3 text-[13px] leading-5 text-pretty text-second">
      {app.command === null ? "Studio found nothing to start here. You can start it yourself and paste its address next." : (
        <>Continue runs <code className="font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap text-ink select-text">{app.command}</code> in this folder. Only open folders you trust.</>
      )}
    </p>
  );
}

function Apps({ setup, ask }: { setup: Of<"app">; ask: Asks }) {
  const title = useId();
  const chosen = setup.apps.find((app) => app.folder === setup.chosen);
  const wrong = setup.wrong && <p role="alert" className="mt-4 mb-0 px-3 text-[13px] break-words text-error">{setup.wrong}</p>;
  const another = (label: string, look: "primary" | "quiet") => (
    <Button look={look} data-first={chosen ? undefined : true} onClick={() => ask.chooseFolder()}>{label}</Button>
  );
  if (noApps(setup)) {
    return (
      <>
        <Back ask={ask} />
        <Title id={title}>{titleOf(setup, { step: "none", recent: [] })}</Title>
        <Text>Studio starts it for you, right here.</Text>
        {wrong}
        <Actions>{another("Choose folder", "primary")}</Actions>
      </>
    );
  }
  return (
    <>
      <Back ask={ask} />
      <Title id={title}>Which app are you working on?</Title>
      {!setup.apps.length ? (
        <>
          <Looking>Looking for your apps…</Looking>
          {wrong}
          <Actions><div className="-ml-2">{another("Choose a folder", "quiet")}</div></Actions>
        </>
      ) : (
        <form onSubmit={submits(() => ask.startApp())}>
          <Choices labelledBy={title} chosen={setup.chosen} onChoose={(folder) => ask.chooseApp(folder)}
            choices={setup.apps.map(({ folder, name }) => ({ value: folder, name, detail: <Path path={folder} /> }))} />
          {wrong}
          {chosen && <WhatRuns app={chosen} />}
          <Actions>
            {chosen && <Continue />}
            {another("Choose another folder", "quiet")}
          </Actions>
        </form>
      )}
    </>
  );
}

function Agents({ setup, ask, pick, onPick }: { setup: Of<"agent">; ask: Asks; pick: AgentId | null; onPick: (agent: AgentId) => void }) {
  const title = useId();
  const { found, looking } = setup;
  const chosen = pick && found.includes(pick) ? pick : found[0];
  const later = <Button look="quiet" data-first={chosen || (!looking && !found.length) ? undefined : true} onClick={() => ask.skipAgent()}>Set up later</Button>;
  const none = !found.length && !looking;
  return (
    <>
      <Back ask={ask} />
      <Title id={title}>Who makes your ideas?</Title>
      <Text>{none ? "Studio works with the coding agent you already use. Install one, then look again." : "Your own coding agent, with your own account. You can watch everything it does."}</Text>
      {chosen ? (
        <form onSubmit={submits(() => ask.useAgent(chosen))}>
          <Choices labelledBy={title} chosen={chosen} onChoose={onPick} choices={found.map((agent) => ({ value: agent, name: AGENT_NAMES[agent] }))} />
          <Actions><Continue />{later}</Actions>
        </form>
      ) : none ? (
        <>
          <ul className="m-0 mt-7 flex list-none flex-col gap-1 p-0">
            {EVERY_AGENT.map((agent) => (
              <li key={agent}>
                <button type="button" aria-label={`Get ${AGENT_NAMES[agent]}`} onClick={() => ask.getAgent(agent)}
                  className="flex h-11 w-full items-center justify-between rounded-panel border border-edge px-3 text-left text-[13px] font-medium hover:bg-hover">
                  {AGENT_NAMES[agent]}<ArrowUpRight size={16} aria-hidden="true" className="text-second" />
                </button>
              </li>
            ))}
          </ul>
          <Actions><Button look="primary" data-first onClick={() => ask.lookForAgents()}>Look again</Button>{later}</Actions>
        </>
      ) : (
        <>
          <Looking>Looking for your agents…</Looking>
          <Actions><div className="-ml-2">{later}</div></Actions>
        </>
      )}
    </>
  );
}

type Doing = "busy" | "ready" | "asks" | "stopped";

function Row({ name, doing, says, children }: { name: string; doing: Doing; says: string; children?: ReactNode }) {
  return (
    <li className="flex min-h-13 items-center gap-3 border-b border-edge px-3 py-2 text-[13px]">
      <span aria-hidden="true" className="grid size-4 flex-none place-items-center">
        {doing === "ready" ? <Check size={16} strokeWidth={2.25} className="fades-in text-success" /> : (
          <Dot className={doing === "busy" ? "pulse bg-accent" : doing === "asks" ? "bg-warning" : "border-[1.5px] border-second"} />
        )}
      </span>
      <span className="max-w-[45%] flex-none truncate font-medium" title={name}>{name}</span>
      <span className={`min-w-0 flex-1 text-right text-balance ${doing === "asks" ? "text-warning" : "text-second"}`}>{says}</span>
      {children}
    </li>
  );
}

const hidden = (drawer: Shown["panel"]) => !drawer.open || drawer.tab !== "agent";

function AgentRow({ agent, drawer, ask }: { agent: AgentStep; drawer: Shown["panel"]; ask: Asks }) {
  if (agent.step === "none" || agent.step === "choose") return null;
  const name = AGENT_NAMES[agent.agent];
  if (agent.step === "needs-you") {
    return (
      <Row name={name} doing="asks" says="Needs your answer below">
        {hidden(drawer) && <Button look="quiet" className="!h-7 flex-none !rounded-small" onClick={() => ask.panel({ open: true, tab: "agent" })}>Show</Button>}
      </Row>
    );
  }
  if (agent.step === "stopped") {
    return (
      <Row name={name} doing="stopped" says="Stopped">
        <Button look="quiet" className="!h-7 flex-none !rounded-small" onClick={() => ask.startAgent()}>Start again</Button>
      </Row>
    );
  }
  return <Row name={name} doing={agent.step === "ready" ? "ready" : "busy"} says={agent.step === "ready" ? "Ready" : "Starting…"} />;
}

const ROWS = "m-0 list-none border-t border-edge p-0";

function Ready({ app, agent, drawer, ask }: { app: AppStep; agent: AgentStep; drawer: Shown["panel"]; ask: Asks }) {
  if (app.step === "address" || app.step === "problem") {
    // The drawer's own line says when the agent asks or stops. With the drawer closed, this is the only sign.
    const waits = agent.step === "needs-you" || agent.step === "stopped";
    return (
      <>
        <Back ask={ask} />
        <div>{app.step === "address" ? <Address app={app} ask={ask} /> : <Failed app={app} ask={ask} />}</div>
        {waits && <ul className={`mt-7 ${ROWS}`}><AgentRow agent={agent} drawer={drawer} ask={ask} /></ul>}
      </>
    );
  }
  const name = appName(app);
  const open = app.step === "open";
  const enter = open && agent.step !== "ready";
  // The question is what to do next, and the drawer has the keyboard for it.
  const asked = agent.step === "needs-you" && !hidden(drawer);
  const installing = app.step === "starting" && app.installing;
  return (
    <>
      <Back ask={ask} />
      <Title tabIndex={-1} data-first={enter || asked ? undefined : true}>Getting {name} ready</Title>
      <ul className={`mt-7 ${ROWS}`}>
        <Row name={name} doing={open ? "ready" : "busy"} says={open ? "Ready" : installing ? "Installing what it needs. This can take a few minutes." : "Starting…"} />
        <AgentRow agent={agent} drawer={drawer} ask={ask} />
      </ul>
      {/* Its room is kept, so nothing moves when the button comes. */}
      <div className="mt-7 flex h-10">
        {enter && <Button look={asked ? "quiet" : "primary"} data-first={asked ? undefined : true} className={`fades-in max-w-full truncate ${asked ? "-ml-2" : ""}`} onClick={() => ask.enter()}>Open {name}</Button>}
      </div>
    </>
  );
}

function SceneView({ scene, leaving, back, quietly, children }: { scene: Scene; leaving: boolean; back: boolean; quietly: () => boolean; children: ReactNode }) {
  const { step } = scene.setup;
  const hello = step === "hello";
  const element = useStartingPoint(!leaving, quietly);
  const motion = leaving ? "scene-leaves" : hello && !back ? "scene-greets" : "scene-enters";
  return (
    <div ref={element} data-scene={step} inert={leaving} aria-hidden={leaving || undefined}
      className={`scene absolute inset-0 flex flex-col overflow-auto px-6 ${motion} ${back ? "scene-back" : ""}`}>
      <div aria-hidden="true" className={hello ? "flex-[2_1_0]" : "scene-top"} />
      <div className={`column mx-auto w-full max-w-[440px] flex-none ${hello ? "py-4 text-center" : "pb-8"}`}>{children}</div>
      {hello && <div aria-hidden="true" className="flex-[3_1_0]" />}
    </div>
  );
}

/** A key held down would answer the next step before it has been read, and one of those answers runs a command. */
const oneAtATime = (event: KeyboardEvent) => { if (event.key === "Enter" && event.repeat) event.preventDefault(); };

/** The whole window, until the person's app is in it. */
export function FirstRun({ setup, app, agent, panel, ask }: { setup: Setup; app: AppStep; agent: AgentStep; panel: Shown["panel"]; ask: Asks }) {
  const [pick, setPick] = useState<AgentId | null>(null);
  const { now, gone, back } = useScenes(setup.step === "done" ? null : { setup, app, agent });
  const done = setup.step === "done";
  // Where Studio puts the focus it shows a ring only to someone using keys, so a click through stays calm.
  const byKeys = useRef(false);
  const quietly = () => !byKeys.current;
  const content = ({ setup, app, agent }: Scene) => {
    if (setup.step === "hello") return <Hello ask={ask} />;
    if (setup.step === "app") return <Apps setup={setup} ask={ask} />;
    if (setup.step === "agent") return <Agents setup={setup} ask={ask} pick={pick} onPick={setPick} />;
    return <Ready app={app} agent={agent} drawer={panel} ask={ask} />;
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onPointerDownCapture={() => { byKeys.current = false; }}
      onKeyDownCapture={(event) => { byKeys.current = true; oneAtATime(event); }}>
      <div aria-hidden="true" className="glow" style={{ opacity: LIGHT[setup.step] }} />
      <div className="drag flex-none" style={{ height: BAR }} />
      <main inert={done} className={`relative min-h-0 flex-1 ${done ? "leaves-for-good" : ""}`}>
        <Framed value>
          {[gone, now].map((scene) => scene && (
            <SceneView key={scene.setup.step} scene={scene} leaving={scene === gone} back={back} quietly={quietly}>{content(scene)}</SceneView>
          ))}
        </Framed>
      </main>
    </div>
  );
}
