import { useEffect, useRef } from "react";
import type { Runs } from "@/lib/editor/cloud/session";
import styles from "./what-runs.module.css";

/** Stands beside the button that says yes. */
export const runsLine = "Opening it runs a private copy of your code. Your GitHub stays as it is.";

/** Everything that yes covers, for whoever wants to read it. */
export function WhatRuns({ runs, open }: { runs: Runs; open?: boolean }) {
  const { repo, root, commit, install, prepare, next, workspaces, sharedFiles, omitted, skipped } = runs;
  return <details className={styles.runs} open={open}>
    <summary>What runs</summary>
    <div tabIndex={0} role="group" aria-label="What runs">
      <p>Studio copies {repo}{root && " / " + root} at {commit.slice(0, 8)} to a private machine and runs this, in order.</p>
      <ol>
        <li><code>{install}</code>This adds your packages without running their own scripts. Then the network goes off.</li>
        {prepare.map(script => <li key={script}><code>node {script}</code>Your app runs this before every build.</li>)}
        <li><code>vite build</code>This builds the page you open.{next && " It uses Studio’s own copy of Vite. Your server, its other routes and sign-in stay off."}</li>
      </ol>
      {!!(workspaces.length + sharedFiles.length) && <Files title="Also copied, for this app" paths={[...workspaces, ...sharedFiles]} />}
      {!!omitted.length && <Files title="Left out, because it may hold secrets" paths={omitted} />}
      {!!skipped.length && <Files title="Also in your dev script. Studio doesn’t run it, so a page that needs it may not open" paths={skipped} />}
      <p>Agents you connect to this project can see the pages you open, their code and your edits. Pages behind sign-in open signed out.</p>
      <p>Studio asks again only when these commands, the scripts they run or the folders and files copied along change.
        Other commits run without asking, including changes to Tailwind and PostCSS settings.{" "}
        <a href="/project-data" target="_blank" rel="noopener noreferrer">What Studio reads, runs and stores</a></p>
    </div>
  </details>;
}

function Files({ title, paths }: { title: string; paths: string[] }) {
  return <>
    <p>{title}</p>
    <ul aria-label={title}>{paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}</ul>
  </>;
}

/** The newer code runs something the owner hasn't said yes to. The page they have open waits behind the question. */
export function AskAgain({ runs, answer }: { runs: Runs; answer(yes: boolean): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={styles.again} aria-labelledby="runs-title" aria-describedby="runs-about"
    onCancel={event => { event.preventDefault(); answer(false); }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="runs-title">{runs.allowed === "changed" ? "What runs has changed" : "Open the newer code?"}</h2>
    <p id="runs-about">{runsLine}</p>
    <WhatRuns runs={runs} open />
    <div className={styles.choices}>
      <button type="button" onClick={() => answer(false)}>Keep editing</button>
      <button type="button" onClick={() => answer(true)}>Update</button>
    </div>
  </dialog>;
}
