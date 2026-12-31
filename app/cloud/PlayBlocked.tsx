import { CopyText } from "@/app/canvas-v1/components/CopyText";
import { tryIdeasCommand, tryIdeasMessage } from "@/lib/verify/helper";

export const playBlocked = "Play can’t open this app yet";

/** The reason, and the way to try ideas that needs no cloud workspace. */
export function PlayBlocked({ projectId, reason, button }: { projectId: string; reason: string; button: string }) {
  return <>
    <p>{reason}</p>
    <p>You can still try ideas with the app running on your computer. Your coding agent sets it up.</p>
    <CopyText className={button} label="Copy message for your agent"
      text={tryIdeasMessage(tryIdeasCommand(window.location.origin, projectId))} />
  </>;
}
