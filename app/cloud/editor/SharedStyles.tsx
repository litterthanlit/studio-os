import { useEffect, useRef } from "react";
import type { SharedConsent } from "@/lib/editor/cloud/session";
import { OmissionWarning } from "./Picker";
import styles from "./workshop.module.css";

/** Show the complete plan even when the new revision has no shared CSS. */
export function SharedStyles({ files, folder, commit, repo, workspaces, install, prepare, next, omitted, answer }: SharedConsent & {
  omitted?: string[]; answer(agreed: boolean): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={styles.shared} aria-labelledby="shared-title" aria-describedby="shared-about"
    onCancel={event => { event.preventDefault(); answer(false); }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="shared-title">Review the newer code</h2>
    <p id="shared-about">{repo}{folder && " / " + folder} · {commit.slice(0, 8)}</p>
    <p>Studio runs a private copy of this revision. Agents connected to this project can see the screen, its code and your edits.</p>
    <OmissionWarning paths={omitted} />
    {!!workspaces.length && <p>Included workspaces · {workspaces.join(", ")}</p>}
    {!!files.length && <>
      <p>Shared styles from outside the {folder} folder</p>
      <ul className={styles.files} aria-label="Shared styles" tabIndex={0}>
        {files.map(path => <li key={path}><bdi>{path}</bdi></li>)}
      </ul>
    </>}
    <p><code>{install}</code>{next && " (also used for Studio’s Vite and fonts)"}</p>
    <p>After network access is off</p>
    {prepare.map((script, i) => <div key={i}><code>node {script}</code></div>)}
    <code>vite build</code>
    <div className={styles.choices}>
      <button type="button" onClick={() => answer(false)}>Keep editing</button>
      <button type="button" onClick={() => answer(true)}>Run & share newer code</button>
    </div>
  </dialog>;
}
