import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NOTICE, type Bridge, type Shown } from "../shared";
import { Bar } from "./bar";
import { IconButton } from "./bits";
import { Panel } from "./panel";
import { Step } from "./steps";
import { AGENT_NAMES } from "./words";

/** The end of what the person's app has printed, for the line shown while it starts. */
function useAppOutput(studio: Bridge) {
  const [output, setOutput] = useState("");
  useEffect(() => studio.output("app", (text) => setOutput((before) => (text === null ? "" : (before + text).slice(-4000)))), [studio]);
  return output;
}

function Window({ studio, shown }: { studio: Bridge; shown: Shown }) {
  const { ask } = studio;
  const { app, agent, place, notice } = shown;
  const agentButton = useRef<HTMLButtonElement>(null);
  const output = useAppOutput(studio);
  return (
    <div className="flex h-full flex-col">
      <Bar shown={shown} ask={ask} agentButton={agentButton} />
      <div role="status" className="flex-none">
        {notice && (
          <div className="arrive flex items-center gap-3 border-b border-line bg-field pr-2 pl-3 text-[13px]" style={{ height: NOTICE }}>
            <p className="m-0 min-w-0 flex-1 truncate">{notice}</p>
            <IconButton label="Close notice" onClick={() => ask.closeNotice()}><X size={14} aria-hidden="true" /></IconButton>
          </div>
        )}
      </div>
      <main className="flex min-h-0 flex-1 flex-col overflow-auto px-6">
        {place === "app" && app.step !== "open" && <Step app={app} ask={ask} output={output} />}
      </main>
      <Panel shown={shown} studio={studio} agentButton={() => agentButton.current} />
      <p aria-live="polite" className="sr-only">{agent.step === "needs-you" ? `${AGENT_NAMES[agent.agent]} needs you.` : ""}</p>
    </div>
  );
}

export function App({ studio }: { studio: Bridge }) {
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => studio.shown(setShown), [studio]);
  return shown && <Window studio={studio} shown={shown} />;
}
