import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NOTICE, type AgentStep, type AppStep, type Asks, type Bridge, type Focus, type Shown } from "../shared";
import { Bar } from "./bar";
import { IconButton } from "./bits";
import { Panel } from "./panel";
import { FirstRun, setupSays } from "./setup";
import { Step } from "./steps";
import { AGENT_NAMES } from "./words";

/** The end of what the person's app has printed, for the line shown while it starts. */
function useAppOutput(studio: Bridge) {
  const [output, setOutput] = useState("");
  useEffect(() => studio.output("app", (text) => setOutput((before) => (text === null ? "" : (before + text).slice(-4000)))), [studio]);
  return output;
}

const appSays = (app: AppStep) => {
  if (app.step === "none") return "Open your app";
  if (app.step === "ask") return `Run ${app.name}?`;
  if (app.step === "starting") return app.installing ? `Installing what ${app.name} needs. This can take a few minutes.` : `Starting ${app.name}`;
  if (app.step === "address") return `Where does ${app.name} run?`;
  return app.step === "problem" ? app.title : "";
};

const agentSays = (agent: AgentStep) => {
  if (agent.step === "choose") return "Who makes your ideas?";
  if (agent.step === "needs-you") return `${AGENT_NAMES[agent.agent]} needs you.`;
  return agent.step === "stopped" ? `${AGENT_NAMES[agent.agent]} stopped.` : "";
};

/** What to say aloud: only what has changed since, so nothing on the first render. */
function useSaid({ setup, app, agent }: Shown) {
  const now = setup ? setupSays(setup, app, agentSays(agent)) : [appSays(app), agentSays(agent)];
  const [first = "", second = "", third = ""] = now;
  const before = useRef([first, second, third]);
  const [said, setSaid] = useState("");
  useEffect(() => {
    const changed = [first, second, third].filter((each, index) => each !== before.current[index]);
    if (!changed.length) return;
    before.current = [first, second, third];
    setSaid(changed.filter(Boolean).join(" "));
  }, [first, second, third]);
  return said;
}

const reachable = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).find((each) => !each.closest("[inert]"));
const firstControl = () => (reachable("main [data-first]") ?? reachable("main input, main button") ?? reachable("header button"))?.focus();

/** When what had the keyboard goes away, it goes to the page, or to the first control when there is no page. */
function useKeptFocus(page: boolean, ask: Asks) {
  const held = useRef<Element | null>(null);
  useEffect(() => {
    const note = (event: FocusEvent) => { held.current = event.target as Element; };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, []);
  useLayoutEffect(() => {
    if (!held.current || held.current.checkVisibility()) return;
    held.current = null;
    // Every view's document believes it has the focus, so only the main process knows whether this one has the keyboard.
    if (page) ask.toPage();
    else firstControl();
  });
}

function Window({ studio, shown, wanted }: { studio: Bridge; shown: Shown; wanted: { focus: Focus } | null }) {
  const { ask } = studio;
  const { setup, app, place, notice } = shown;
  const agentButton = useRef<HTMLButtonElement>(null);
  const output = useAppOutput(studio);
  const said = useSaid(shown);
  useKeptFocus(!setup && (place === "canvas" || app.step === "open"), ask);
  // The window fades in only after a first run, never on an ordinary start.
  const [met, setMet] = useState(false);
  if (setup && !met) setMet(true);
  useEffect(() => { if (wanted?.focus === "middle") firstControl(); }, [wanted]);
  return (
    <div className="flex h-full flex-col">
      <p aria-live="polite" className="sr-only">{said}</p>
      {setup ? <FirstRun setup={setup} app={app} agent={shown.agent} panel={shown.panel} ask={ask} /> : (
        <div className={`flex min-h-0 flex-1 flex-col ${met ? "came" : ""}`}>
          <Bar shown={shown} ask={ask} agentButton={agentButton} />
          <div role="status" className="flex-none">
            {notice && (
              <div className="arrive flex items-center gap-3 border-b border-line bg-field pr-2 pl-3 text-[13px]" style={{ height: NOTICE }}>
                <p className="m-0 line-clamp-2 min-w-0 flex-1 leading-[18px]" title={notice}>{notice}</p>
                <IconButton label="Close notice" onClick={() => ask.closeNotice()}><X size={14} aria-hidden="true" /></IconButton>
              </div>
            )}
          </div>
          <main className="flex min-h-0 flex-1 flex-col overflow-auto px-6">
            {place === "app" && app.step !== "open" && <Step app={app} ask={ask} output={output} />}
          </main>
        </div>
      )}
      <Panel shown={shown} studio={studio} wanted={wanted} agentButton={() => agentButton.current} />
    </div>
  );
}

export function App({ studio }: { studio: Bridge }) {
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => studio.shown(setShown), [studio]);
  // A new object each time, so asking twice for the same thing counts twice.
  const [wanted, setWanted] = useState<{ focus: Focus } | null>(null);
  useEffect(() => studio.focus((focus) => setWanted({ focus })), [studio]);
  return shown && <Window studio={studio} shown={shown} wanted={wanted} />;
}
