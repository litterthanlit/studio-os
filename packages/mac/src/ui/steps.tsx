import { X } from "lucide-react";
import { use, useEffect, useRef, useState, type FormEvent, type HTMLAttributes, type ReactNode } from "react";
import type { AppStep, Asks, Recent } from "../shared";
import { Activity, Button, Framed, IconButton, Path, Run } from "./bits";
import { installs, lastLine, runs } from "./words";

type Of<S extends AppStep["step"]> = Extract<AppStep, { step: S }>;

export function Title({ children, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  const size = use(Framed) ? "text-[28px] leading-[34px] tracking-[-0.022em] text-balance" : "text-[22px] leading-7 tracking-[-0.015em]";
  return <h1 className={`m-0 font-medium break-words outline-none ${size}`} {...rest}>{children}</h1>;
}
export function Text({ children, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={`mt-2 mb-0 text-pretty text-second ${use(Framed) ? "text-[15px] leading-6" : ""}`} {...rest}>{children}</p>;
}
export const Actions = ({ children }: { children: ReactNode }) => <div className={`flex flex-wrap items-center gap-2 ${use(Framed) ? "mt-7" : "mt-6"}`}>{children}</div>;

const ShowOutput = ({ ask }: { ask: Asks }) => <Button look="plain" onClick={() => ask.panel({ open: true, tab: "app" })}>See what it printed</Button>;

function RecentApps({ recent, ask }: { recent: Recent[]; ask: Asks }) {
  if (!recent.length) return null;
  return (
    <section aria-labelledby="recent" className="mt-10">
      <h2 id="recent" className="m-0 mb-2 text-[13px] font-normal text-second">Recent</h2>
      <ul className="m-0 list-none border-t border-line p-0">
        {recent.map(({ folder, name }) => (
          <li key={folder} className="flex items-center gap-1 border-b border-line py-1">
            <button type="button" onClick={() => ask.openRecent(folder)} className="flex h-9 min-w-0 flex-1 items-center justify-between gap-4 rounded-small px-2 text-left hover:bg-hover">
              <span className="max-w-[60%] truncate font-medium" title={name}>{name}</span>
              <Path path={folder} className="text-[13px] text-second" />
            </button>
            <IconButton label={`Remove ${name} from recent apps`} onClick={() => ask.forgetRecent(folder)}><X size={14} aria-hidden="true" /></IconButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Ask({ app, ask }: { app: Of<"ask">; ask: Asks }) {
  return (
    <>
      <Title>{runs(app.name, app.command)}?</Title>
      <Text>{app.changed ? "What it runs has changed since you last said yes." : installs(app.command) ? "Its packages are missing. Installing them also runs their own scripts." : "Studio runs this in your folder. Only run folders you trust."}</Text>
      <div className="mt-5 rounded-panel border border-line bg-surface px-3 py-2.5">
        <code className="block max-h-24 overflow-auto font-mono text-[13px] break-all whitespace-pre-wrap select-text" tabIndex={0} aria-label="Command">{app.command}</code>
        <p className="mt-1 mb-0 flex min-w-0 gap-1 text-[13px] text-second">in <Path path={app.folder} /></p>
        {app.scripts.length > 0 && (
          <dl tabIndex={0} aria-label="Scripts it runs" className="mt-2.5 mb-0 max-h-28 overflow-auto border-t border-line pt-2 font-mono text-xs leading-5 text-second select-text">
            {app.scripts.map(([name, text]) => (
              <div key={name}><dt className="inline text-ink">{name}</dt> <dd className="ml-0 inline break-all whitespace-pre-wrap">{text}</dd></div>
            ))}
          </dl>
        )}
      </div>
      <p className="mt-3 mb-0 text-[13px] text-pretty text-second">Studio remembers this, and asks again if it changes.</p>
      <Actions>
        <Run name={app.name} command={app.command} onClick={() => ask.run()} />
        <Button onClick={() => ask.chooseFolder()}>Choose another folder</Button>
      </Actions>
    </>
  );
}

function Starting({ app, ask, output }: { app: Of<"starting">; ask: Asks; output: string }) {
  return (
    <>
      {app.installing ? (
        <>
          <Title>Installing what {app.name} needs</Title>
          <Text>This can take a few minutes.</Text>
        </>
      ) : <Title>Starting {app.name}</Title>}
      <div className="mt-4"><Activity /></div>
      <p className="mt-4 mb-0 h-5 truncate font-mono text-xs leading-5 text-second" title={lastLine(output)}>{lastLine(output)}</p>
      {app.command && <div className="mt-4 -ml-2"><ShowOutput ask={ask} /></div>}
    </>
  );
}

export function Address({ app, ask }: { app: Of<"address">; ask: Asks }) {
  const [address, setAddress] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // Only when nothing else has the focus: the person may be typing in the terminal.
  useEffect(() => { if (document.activeElement === document.body) field.current?.focus(); }, []);
  const submit = (event: FormEvent) => { event.preventDefault(); ask.useAddress(address.trim()); };
  return (
    <form onSubmit={submit}>
      <Title>Where does {app.name} run?</Title>
      {!app.ran && <Text>Studio found nothing to start here. Start it yourself, then paste its address.</Text>}
      <label htmlFor="address" className="mt-5 mb-1.5 block text-[13px] text-second">Address in your browser</label>
      <input id="address" data-first ref={field} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="http://localhost:3000"
        spellCheck={false} autoComplete="off" aria-invalid={app.wrong ? true : undefined} aria-describedby={app.wrong ? "wrong" : undefined}
        className={`h-10 w-full rounded-panel border bg-surface px-3 text-sm text-ink placeholder:text-second focus-visible:-outline-offset-1 ${app.wrong ? "border-error focus-visible:outline-error" : "border-second"}`} />
      {app.wrong && <p id="wrong" role="alert" className="mt-2 mb-0 text-[13px] break-words text-error">{app.wrong}</p>}
      <Actions>
        <Button look="primary" type="submit">Open</Button>
        {app.ran && <ShowOutput ask={ask} />}
      </Actions>
    </form>
  );
}

export function Failed({ app, ask }: { app: Of<"problem">; ask: Asks }) {
  const what = useRef<HTMLPreElement>(null);
  // The error is at the end of what was printed.
  useEffect(() => { what.current!.scrollTop = what.current!.scrollHeight; }, [app.detail]);
  return (
    <>
      <Title>{app.title}</Title>
      <pre ref={what} tabIndex={0} aria-label="What happened" className="mt-4 mb-0 max-h-40 overflow-auto rounded-panel border border-line bg-surface p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap select-text">{app.detail}</pre>
      <Actions>
        <Button look="primary" data-first onClick={() => ask.tryAgain()}>Try again</Button>
        <Button onClick={() => ask.chooseFolder()}>Choose another folder</Button>
        {app.ran && <ShowOutput ask={ask} />}
      </Actions>
    </>
  );
}

/** What fills the middle while there is no app to show. */
export function Step({ app, ask, output }: { app: Exclude<AppStep, { step: "open" }>; ask: Asks; output: string }) {
  return (
    <div key={app.step} className="arrive m-auto w-[420px] max-w-full flex-none px-0 py-8">
      {app.step === "none" && (
        <>
          <Title>Open your app</Title>
          <Text>Choose your app’s folder. Studio runs it here, then you point at what you want to change.</Text>
          <Actions><Button look="primary" onClick={() => ask.chooseFolder()}>Choose folder</Button></Actions>
          <RecentApps recent={app.recent} ask={ask} />
        </>
      )}
      {app.step === "ask" && <Ask app={app} ask={ask} />}
      {app.step === "starting" && <Starting app={app} ask={ask} output={output} />}
      {app.step === "address" && <Address app={app} ask={ask} />}
      {app.step === "problem" && <Failed app={app} ask={ask} />}
    </div>
  );
}
