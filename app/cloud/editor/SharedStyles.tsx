import { useEffect, useRef } from "react";
import type { SharedConsent } from "@/lib/editor/cloud/session";
import styles from "./workshop.module.css";

/** Newer code can read other styles above the app. The owner sees the list before Studio sends any of it. */
export function SharedStyles({ files, folder, answer }: SharedConsent & { answer(agreed: boolean): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={styles.shared} aria-labelledby="shared-title" aria-describedby="shared-about"
    onCancel={event => { event.preventDefault(); answer(false); }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="shared-title">The newer code uses shared styles</h2>
    <p id="shared-about">They are outside the {folder} folder. Studio adds them to the sandbox. Agents with access to this project can see styles that end up in the built component.</p>
    <ul className={styles.files} aria-label="Shared styles" tabIndex={0}>
      {files.map(path => <li key={path}><bdi>{path}</bdi></li>)}
    </ul>
    <div className={styles.choices}>
      <button type="button" onClick={() => answer(false)}>Keep editing</button>
      <button type="button" onClick={() => answer(true)}>Open with these styles</button>
    </div>
  </dialog>;
}
